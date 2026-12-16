package authn

import (
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"

	"github.com/flant/cerebra/internal/config"
)

// apiError mirrors models.APIError's JSON shape without importing
// internal/models, to keep authn free of a dependency on httpapi's models.
type apiError struct {
	Error string `json:"error"`
}

// writeUnauthorized returns 401 for fetch/curl requests (not browser navigation).
func writeUnauthorized(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusUnauthorized)
	_ = json.NewEncoder(w).Encode(apiError{Error: "unauthorized"})
}

// wantsHTML reports whether the request is a top-level browser navigation (as
// opposed to fetch()/XHR/curl), the only case where redirecting to a login
// page makes sense instead of returning a plain 401.
func wantsHTML(r *http.Request) bool {
	return strings.Contains(r.Header.Get("Accept"), "text/html")
}

// Gate bundles middleware and auth routes (login/callback/logout).
type Gate struct {
	// Middleware gates everything it wraps (SPA + /api/*), so "/" is gated
	// exactly like a direct "/api/..." call.
	Middleware func(http.Handler) http.Handler
	// Routes serves /auth/* (login/callback/logout), the only ungated paths.
	Routes http.Handler
}

// Wrap routes /auth/ to Routes and everything else through Middleware to app.
// The split is by mux pattern, not by a path prefix check in the middleware:
// ServeMux matches unescaped segments, so "/auth%2F..%2Findex.html" is one
// segment that lands on the gated side instead of slipping past it.
func (g *Gate) Wrap(app http.Handler) http.Handler {
	root := http.NewServeMux()
	root.Handle("/auth/", g.Routes)
	root.Handle("/", g.Middleware(app))
	return root
}

// NewGate offers each configured sign-in method and shares one session manager.
func NewGate(auth config.AuthConfig, hosts []config.Host, logger Logger, version string) (*Gate, error) {
	page := loginPage{basic: len(auth.BasicUsers) > 0, providers: configuredOIDCProviders(auth), version: version}
	if !page.basic && len(page.providers) == 0 {
		return nil, errors.New("authn: no sign-in method configured")
	}
	sm, err := newSessionManager(auth.Session)
	if err != nil {
		return nil, err
	}

	policy := newRolePolicy(auth, hosts)
	var basic *basicAuthenticator
	if page.basic {
		basic = newBasicAuthenticator(auth.BasicUsers, policy, sm, logger, page)
	}
	providers := make([]*oidcAuthenticator, 0, len(page.providers))
	for _, provider := range page.providers {
		providers = append(providers, newOIDCAuthenticator(provider, policy, sm, logger))
	}
	return &Gate{
		Middleware: sessionMiddleware(sm, policy),
		Routes:     authRoutes(sm, page, basic, providers...),
	}, nil
}

func authRoutes(sm *sessionManager, page loginPage, basic *basicAuthenticator, providers ...*oidcAuthenticator) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /auth/login", page.handleLogin)
	if basic != nil {
		mux.HandleFunc("POST /auth/login", basic.handleLogin)
	}
	for _, provider := range providers {
		mux.HandleFunc("GET "+provider.provider.loginPath(), func(w http.ResponseWriter, r *http.Request) {
			provider.handleLogin(w, r, page)
		})
		mux.HandleFunc("GET "+provider.provider.callbackPath, provider.handleCallback)
	}
	mux.HandleFunc("GET /auth/logout", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		sm.clearCookie(w, sessionCookieName)
		sm.clearCookie(w, bindingCookieName)
		sm.clearOIDCAttempts(w, r)
		http.Redirect(w, r, "/auth/login", http.StatusFound)
	})
	return mux
}

// Logger is the subset of *slog.Logger authn needs, to avoid forcing a
// specific logging package on callers.
type Logger interface {
	Info(msg string, args ...any)
	Warn(msg string, args ...any)
	Error(msg string, args ...any)
}

// ClientIP is the caller's address for logs: X-Real-IP from the ingress, or
// the peer address. Spoofable by anyone reaching the pod around the ingress,
// so never use it for access decisions.
func ClientIP(r *http.Request) string {
	if ip := strings.TrimSpace(r.Header.Get("X-Real-IP")); ip != "" {
		return ip
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}

// sessionMiddleware gates every request behind a valid session cookie; /auth/
// never reaches it (see Gate.Wrap). For /api/* and non-browser requests a
// missing or invalid session is a plain 401, never a redirect, so curl and
// fetch() get a clean signal instead of silently following one into an HTML
// login page. Both methods return to the same login page.
func sessionMiddleware(sm *sessionManager, policy rolePolicy) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			claims, ok := sm.principalFromRequest(r)
			principal, allowed := policy.resolve(claims)
			if !ok || !allowed {
				if strings.HasPrefix(r.URL.Path, "/api/") || !wantsHTML(r) {
					writeUnauthorized(w)
					return
				}
				http.Redirect(w, r, "/auth/login?returnTo="+url.QueryEscape(r.URL.RequestURI()), http.StatusFound)
				return
			}

			sm.refreshIfNeeded(w, claims)
			ctx := WithPrincipal(r.Context(), principal)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}
