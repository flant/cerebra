//go:build integration

package integration

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"

	"github.com/flant/cerebra/internal/models"
)

type testSession struct {
	binary, password, hash, secret string
	cookies                        http.CookieJar
}

func newSession(t *testing.T) testSession {
	t.Helper()
	binary := os.Getenv("CEREBRA_TEST_BINARY")
	if binary == "" {
		binary = "/tmp/cerebra-integration"
	}
	password := rand.Text()
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	return testSession{binary: binary, password: password, hash: string(hash), secret: rand.Text() + rand.Text(), cookies: jar}
}

type replica struct {
	endpoint
	probes endpoint
	cmd    *exec.Cmd
}

// Reserve both ports together so the OS cannot reuse the first port for health.
func listenerPorts(t *testing.T) (int, int) {
	t.Helper()
	var ports [2]int
	for i := range ports {
		listener, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		ports[i] = listener.Addr().(*net.TCPAddr).Port
	}
	return ports[0], ports[1]
}

func (s testSession) start(t *testing.T, backend string) replica {
	t.Helper()
	port, healthPort := listenerPorts(t)
	cfg := fmt.Sprintf(`host: 127.0.0.1
port: %d
healthPort: %d
hosts:
  - name: test
    url: %q
    roleMapping:
      basicUsers:
        operator: admin
auth:
  session:
    secret: %q
    cookieSecure: false
  basicUsers:
    - username: operator
      passwordHash: %q
`, port, healthPort, backend, s.secret, s.hash)
	file := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(file, []byte(cfg), 0600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), s.binary, "-config", file)
	// Keep host/CI overrides and credentials out of the disposable process.
	cmd.Env = []string{}
	var logs bytes.Buffer
	cmd.Stdout, cmd.Stderr = &logs, &logs
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
		if t.Failed() {
			t.Logf("Cerebra pid %d:\n%s", cmd.Process.Pid, logs.String())
		}
	})
	local := func(port int) endpoint {
		return newEndpoint(t, fmt.Sprintf("http://127.0.0.1:%d", port))
	}
	probes := local(healthPort)
	probes.waitReady(t, "/healthz", 15*time.Second, nil)
	app := local(port)
	app.client.Jar = s.cookies
	t.Logf("Cerebra pid %d ready on %s", cmd.Process.Pid, app.base)
	return replica{endpoint: app, probes: probes, cmd: cmd}
}

func (p replica) checkSession(t *testing.T) {
	t.Helper()
	var me models.Me
	p.call(t, "GET", "/api/me", "", 200, &me)
	if me.Username != "operator" {
		t.Fatalf("unexpected identity: %q", me.Username)
	}
}

func (p replica) kill(t *testing.T) {
	t.Helper()
	if err := p.cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	err := p.cmd.Wait()
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.Sys().(syscall.WaitStatus).Signal() != syscall.SIGKILL {
		t.Fatalf("unexpected exit for pid %d: %v", p.cmd.Process.Pid, err)
	}
	t.Logf("killed pid %d during a leased write", p.cmd.Process.Pid)
}

// Forward all traffic to the actual node except one in-flight PUT. At this
// point Cerebra has already checked the revision and the persisted lease.
func stopBeforePut(t *testing.T, backend endpoint, path string) (string, <-chan struct{}) {
	t.Helper()
	target, err := url.Parse(backend.base)
	if err != nil {
		t.Fatal(err)
	}
	forward := httputil.NewSingleHostReverseProxy(target)
	forward.Transport = backend.client.Transport
	blocked := make(chan struct{}, 1)
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "PUT" || r.URL.Path != path {
			forward.ServeHTTP(w, r)
			return
		}
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			t.Errorf("reading intercepted request: %v", err)
			return
		}
		select {
		case blocked <- struct{}{}:
		case <-t.Context().Done():
			return
		}
		select {
		case <-r.Context().Done():
		case <-t.Context().Done():
		}
	}))
	t.Cleanup(proxy.Close)
	return proxy.URL, blocked
}

func componentDraft(marker string) string {
	return fmt.Sprintf(`{"template":{},"meta":{"marker":%q}}`, marker)
}

func readComponent(t *testing.T, app endpoint, path, want string) string {
	t.Helper()
	var detail models.ComponentTemplateDetail
	app.call(t, "GET", path, "", 200, &detail)
	if detail.Revision == "" || detail.Meta["marker"] != want {
		t.Fatalf("expected component template %q and its revision, got %+v", want, detail)
	}
	return detail.Revision
}

func checkReplicaRestart(t *testing.T, backend, survivor endpoint, session testSession) {
	name := "cerebra-it-" + strings.ToLower(rand.Text())
	resource := "/_component_template/" + name
	path := api + "component-templates/" + name
	backend.cleanup(t, resource)
	survivor.call(t, "PUT", path+"?create=true", componentDraft("initial"), 200, nil)
	initial := readComponent(t, survivor, path, "initial")
	update := path + "?revision=" + url.QueryEscape(initial)

	proxy, blocked := stopBeforePut(t, backend, resource)
	owner := session.start(t, proxy)
	owner.checkSession(t)
	if readComponent(t, owner.endpoint, path, "initial") != initial {
		t.Fatal("replicas disagree on the initial component template revision")
	}

	interruptWrite(t, owner, blocked, update, componentDraft("interrupted"))
	expires := leaseExpiry(t, backend, "template-writes")
	survivor.call(t, "PUT", update, componentDraft("too-early"), 409, nil)
	replacement := session.start(t, backend.base)
	replacement.checkSession(t)
	if readComponent(t, replacement.endpoint, path, "initial") != initial {
		t.Fatal("interrupted write changed the component template")
	}
	replacement.call(t, "PUT", update, componentDraft("too-early"), 409, nil)

	waitForExpiry(t, expires)
	survivor.call(t, "PUT", update, componentDraft("recovered"), 200, nil)
	revision := readComponent(t, survivor, path, "recovered")
	if revision == initial || readComponent(t, replacement.endpoint, path, "recovered") != revision {
		t.Fatal("replicas do not agree on the new revision after lease takeover")
	}
	replacement.call(t, "PUT", update, componentDraft("stale"), 409, nil)
	readComponent(t, survivor, path, "recovered")
	replacement.call(t, "DELETE", path, "", 200, nil)
	survivor.call(t, "GET", path, "", 404, nil)
}

func interruptWrite(t *testing.T, owner replica, blocked <-chan struct{}, path, body string) {
	t.Helper()
	type result struct {
		status int
		body   []byte
		err    error
	}
	finished := make(chan result, 1)
	go func(ctx context.Context) {
		status, response, err := owner.request(ctx, "PUT", path, body)
		finished <- result{status, response, err}
	}(t.Context())
	select {
	case <-blocked:
	case response := <-finished:
		t.Fatalf("owner exited before reaching the upstream PUT: HTTP %d, %v: %.500s", response.status, response.err, response.body)
	case <-time.After(35 * time.Second):
		t.Fatal("owner never reached the upstream PUT")
	}
	owner.kill(t)
	select {
	case response := <-finished:
		if response.err == nil || response.status != 0 {
			t.Fatalf("expected a dropped connection, got HTTP %d, %v: %.500s", response.status, response.err, response.body)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("killed replica left the request open")
	}
}

func leaseExpiry(t *testing.T, backend endpoint, key string) time.Time {
	t.Helper()
	var lock struct {
		Source struct {
			Lease struct {
				Owner   string
				Expires time.Time
			} `json:"payload_v1"`
		} `json:"_source"`
	}
	backend.call(t, "GET", "/.cerebra/_doc/lock:"+key, "", 200, &lock)
	lease := lock.Source.Lease
	if lease.Owner == "" || !time.Now().Before(lease.Expires) {
		t.Fatalf("missing unexpired lease after SIGKILL: %+v", lease)
	}
	return lease.Expires
}

func waitForExpiry(t *testing.T, expires time.Time) {
	t.Helper()
	// Wait for the persisted deadline with a small buffer for monotonic vs
	// wall-clock rounding, without changing the production TTL.
	remaining := time.Until(expires) + 250*time.Millisecond
	if remaining > 2*time.Minute {
		t.Fatalf("unexpected lease expiry: %s", expires)
	}
	t.Logf("waiting %s for the crashed owner's lease to expire", remaining.Round(time.Second))
	select {
	case <-t.Context().Done():
		t.Fatal(t.Context().Err())
	case <-time.After(remaining):
	}
}
