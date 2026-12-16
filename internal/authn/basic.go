package authn

import (
	"net/http"
	"strconv"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"

	"github.com/flant/cerebra/internal/config"
)

// basicVerifier checks credentials against bcrypt hashes.
type basicVerifier struct {
	users map[string]config.BasicUser
	// dummyHash is compared against for unknown usernames, so a miss costs
	// as much as a wrong password and response time doesn't reveal which
	// usernames exist.
	dummyHash []byte
}

func newBasicVerifier(users []config.BasicUser) *basicVerifier {
	byName := make(map[string]config.BasicUser, len(users))
	cost := bcrypt.DefaultCost
	for _, u := range users {
		byName[u.Username] = u
		if c, err := bcrypt.Cost([]byte(u.PasswordHash)); err == nil {
			cost = c
		}
	}
	dummyHash, err := bcrypt.GenerateFromPassword([]byte("cerebra-dummy-password"), cost)
	if err != nil {
		dummyHash = nil
	}
	return &basicVerifier{users: byName, dummyHash: dummyHash}
}

func (v *basicVerifier) verify(username, password string) bool {
	u, ok := v.users[username]
	if !ok {
		_ = bcrypt.CompareHashAndPassword(v.dummyHash, []byte(password))
		return false
	}
	return bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(password)) == nil
}

const (
	loginWindow       = time.Minute
	loginUserAttempts = 10
	loginAllAttempts  = 120
	loginConcurrency  = 4
)

type loginLimits struct {
	mu       sync.Mutex
	resetAt  time.Time
	attempts int
	byUser   map[string]int
	active   int
}

// reserve limits guesses across clients without trusting IP headers or counting
// users behind the same ingress peer as one account.
func (l *loginLimits) reserve(username string, now time.Time) time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !now.Before(l.resetAt) {
		l.resetAt = now.Add(loginWindow)
		l.attempts = 0
		l.byUser = make(map[string]int)
	}
	if l.attempts >= loginAllAttempts || l.byUser[username] >= loginUserAttempts {
		return l.resetAt.Sub(now)
	}
	if l.active >= loginConcurrency {
		return time.Second
	}
	l.active++
	l.attempts++
	l.byUser[username]++
	return 0
}

func (l *loginLimits) release() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.active--
}

type basicAuthenticator struct {
	verifier *basicVerifier
	policy   rolePolicy
	limits   loginLimits
	session  *sessionManager
	logger   Logger
	page     loginPage
}

func newBasicAuthenticator(users []config.BasicUser, policy rolePolicy, sm *sessionManager, logger Logger, page loginPage) *basicAuthenticator {
	return &basicAuthenticator{
		verifier: newBasicVerifier(users),
		policy:   policy,
		session:  sm,
		logger:   logger,
		page:     page,
	}
}

func (a *basicAuthenticator) handleLogin(w http.ResponseWriter, r *http.Request) {
	returnTo := sanitizeReturnTo(r.URL.Query().Get("returnTo"))

	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	if err := r.ParseForm(); err != nil {
		a.page.render(w, http.StatusBadRequest, returnTo, loginPageData{Error: "Invalid form submission."})
		return
	}
	username := r.PostForm.Get("username")
	password := r.PostForm.Get("password")
	showError := func(status int, message string) {
		a.page.render(w, status, returnTo, loginPageData{Error: message, Username: username})
	}

	if wait := a.limits.reserve(username, time.Now()); wait > 0 {
		seconds := (wait + time.Second - 1) / time.Second
		w.Header().Set("Retry-After", strconv.FormatInt(int64(seconds), 10))
		showError(http.StatusTooManyRequests, "Too many sign-in attempts. Try again shortly.")
		return
	}
	ok := a.verifier.verify(username, password)
	a.limits.release()
	if !ok {
		a.logger.Warn("login failed", "component", "audit", "user", username, "remote", ClientIP(r))
		showError(http.StatusUnauthorized, "Incorrect username or password.")
		return
	}

	claims := sessionClaims{Username: username, Method: methodBasic}
	principal, allowed := a.policy.resolve(claims)
	if !allowed {
		a.logger.Warn("login denied: no matching role", "component", "audit", "user", username, "remote", ClientIP(r))
		showError(http.StatusForbidden, "Your account has no assigned cluster roles.")
		return
	}

	if err := a.session.mint(w, r, claims); err != nil {
		showError(http.StatusInternalServerError, "Internal error, please try again.")
		return
	}
	a.session.clearOIDCAttempts(w, r)
	a.logger.Info("login", "component", "audit", "user", principal.Username, "cluster_roles", principal.hostRoles, "remote", ClientIP(r))
	http.Redirect(w, r, returnTo, http.StatusFound)
}
