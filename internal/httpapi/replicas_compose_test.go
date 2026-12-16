package httpapi

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/flant/cerebra/internal/models"
)

// Run from the host with a second Compose instance listening on loopback.
// Preserve the public Host as a load balancer would, switching pods per request.
func TestComposeReplicas(t *testing.T) {
	if os.Getenv("E2E_COMPOSE_REPLICAS") != "1" {
		t.Skip("requires two local Cerebra containers on ports 5173 and 5174")
	}
	const first = "http://127.0.0.1:5173"
	const second = "http://127.0.0.1:5174"
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	client := http.Client{Timeout: 30 * time.Second, Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	login, err := client.PostForm(first+"/auth/login", url.Values{
		"username": {os.Getenv("E2E_COMPOSE_USER")},
		"password": {os.Getenv("E2E_COMPOSE_PASSWORD")},
	})
	if err != nil {
		t.Fatal(err)
	}
	login.Body.Close()
	if login.StatusCode != 302 && login.StatusCode != 303 {
		t.Fatalf("login status %d", login.StatusCode)
	}

	path := "/api/dev/component-templates/cerebra-test-" + strings.ToLower(rand.Text())
	call := func(pod, method, query, body string, out any) int {
		req, err := http.NewRequest(method, pod+path+query, strings.NewReader(body))
		if err != nil {
			t.Error(err)
			return 0
		}
		req.Host = "127.0.0.1:5173"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", first)
		resp, err := client.Do(req)
		if err != nil {
			t.Error(err)
			return 0
		}
		defer resp.Body.Close()
		if resp.StatusCode == 200 && out != nil {
			if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
				t.Error(err)
			}
		}
		return resp.StatusCode
	}
	draft := func(value int) string {
		return fmt.Sprintf(`{"template":{},"meta":{"marker":"edit-%d"}}`, value)
	}
	if status := call(first, "PUT", "?create=true", draft(0), nil); status != 200 {
		t.Fatalf("create status %d", status)
	}
	t.Cleanup(func() {
		if status := call(first, "DELETE", "", "", nil); status != 200 {
			t.Errorf("cleanup %s status %d", path, status)
		}
	})
	var initial models.ComponentTemplateDetail
	if status := call(second, "GET", "", "", &initial); status != 200 || initial.Revision == "" {
		t.Fatalf("second replica read status %d or missing revision", status)
	}

	var writes [2]int
	start := make(chan struct{})
	var requests sync.WaitGroup
	for i, pod := range []string{first, second} {
		requests.Go(func() {
			<-start
			writes[i] = call(pod, "PUT", "?revision="+url.QueryEscape(initial.Revision), draft(i+1), nil)
		})
	}
	close(start)
	requests.Wait()
	winner := 1
	switch writes {
	case [2]int{200, 409}:
	case [2]int{409, 200}:
		winner = 2
	default:
		t.Fatalf("expected one save and one conflict, got %v", writes)
	}
	for _, pod := range []string{first, second} {
		var saved models.ComponentTemplateDetail
		if status := call(pod, "GET", "", "", &saved); status != 200 || saved.Revision == initial.Revision || saved.Meta["marker"] != fmt.Sprintf("edit-%d", winner) {
			t.Fatalf("%s read status %d, missing winning change %d", pod, status, winner)
		}
	}
}
