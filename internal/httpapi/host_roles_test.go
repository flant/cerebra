package httpapi

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"golang.org/x/crypto/bcrypt"

	"github.com/flant/cerebra/internal/authn"
	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/models"
)

func TestBasicClusterRoleMapping(t *testing.T) {
	var calls atomic.Int32
	var restored atomic.Bool
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/_cat/indices":
			if restored.Load() {
				_, _ = io.WriteString(w, `[{"index":"logs"}]`)
				return
			}
			_, _ = io.WriteString(w, `[]`)
			return
		case "/_aliases":
			_, _ = io.WriteString(w, `{"acknowledged":true}`)
			return
		case "/_snapshot/backup/daily/_restore":
			restored.Store(true)
			calls.Add(1)
			_, _ = io.WriteString(w, `{"accepted":true}`)
			return
		}
		calls.Add(1)
		_, _ = io.WriteString(w, `{"ok":true}`)
	}))
	defer backend.Close()

	roles, err := config.BuildRoles(map[string][]config.Permission{
		"backup": {config.PermSnapshotRead, config.PermSnapshotWrite},
	})
	if err != nil {
		t.Fatal(err)
	}
	hash, err := bcrypt.GenerateFromPassword([]byte("fixture-password"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	auth := config.AuthConfig{
		Roles:   roles,
		Session: config.SessionConfig{Secret: "test-secret-0123456789"},
		BasicUsers: []config.BasicUser{
			{Username: "alice", PasswordHash: string(hash)},
			{Username: "bob", PasswordHash: string(hash)},
			{Username: "charlie", PasswordHash: string(hash)},
		},
	}
	hosts := []config.Host{
		{Name: "unmapped", URL: backend.URL},
		{Name: "dev", URL: backend.URL, RoleMapping: config.HostRoleMapping{BasicUsers: map[string]string{"alice": "admin", "bob": "viewer"}}},
		{Name: "prod", URL: backend.URL, RoleMapping: config.HostRoleMapping{BasicUsers: map[string]string{"alice": "backup"}}},
		{Name: "hidden", URL: backend.URL, RoleMapping: config.HostRoleMapping{DexGroups: map[string]string{"alice": "admin"}}},
		{Name: "locked", URL: backend.URL, RoleMapping: config.HostRoleMapping{}},
	}
	gate, err := authn.NewGate(auth, hosts, slog.New(slog.DiscardHandler), "test")
	if err != nil {
		t.Fatal(err)
	}
	reg, err := elastic.NewRegistry(hosts)
	if err != nil {
		t.Fatal(err)
	}
	handler := gate.Wrap(newTestServer(reg).Routes())

	login := func(t *testing.T, username string, status int) []*http.Cookie {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/auth/login", strings.NewReader("username="+username+"&password=fixture-password"))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != status {
			t.Fatalf("login %s = %d, want %d", username, rec.Code, status)
		}
		return rec.Result().Cookies()
	}
	request := func(method, path, body string, cookies []*http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		for _, cookie := range cookies {
			req.AddCookie(cookie)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}
	checkHosts := func(t *testing.T, cookies []*http.Cookie, want map[string]string) {
		t.Helper()
		rec := request(http.MethodGet, "/api/hosts", "", cookies)
		var got []models.HostInfo
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &got) != nil {
			t.Fatalf("GET /api/hosts = %d %s", rec.Code, rec.Body.String())
		}
		if len(got) != len(want) {
			t.Fatalf("listed hosts = %+v, want %v", got, want)
		}
		for _, h := range got {
			if h.Role != want[h.Name] || h.Role == "" || len(h.Permissions) == 0 {
				t.Errorf("host = %+v, want role %q and its permissions", h, want[h.Name])
			}
		}
	}

	alice := login(t, "alice", http.StatusFound)
	checkHosts(t, alice, map[string]string{"dev": "admin", "prod": "backup"})
	bob := login(t, "bob", http.StatusFound)
	checkHosts(t, bob, map[string]string{"dev": "viewer"})
	if cookies := login(t, "charlie", http.StatusForbidden); len(cookies) != 0 {
		t.Fatalf("login without an assignment issued a cookie: %v", cookies)
	}

	for _, tt := range []struct {
		path, body string
		wantStatus int
	}{
		{"/api/unmapped/indices/orders/refresh", "", http.StatusForbidden},
		{"/api/dev/indices/orders/refresh", "", http.StatusOK},
		{"/api/prod/indices/orders/refresh", "", http.StatusForbidden},
		{"/api/hidden/indices/orders/refresh", "", http.StatusForbidden},
		{"/api/locked/indices/orders/refresh", "", http.StatusForbidden},
		{"/api/prod/snapshot-repositories/backup/snapshots/daily/restore", `{"indices":["logs"]}`, http.StatusOK},
		{"/api/prod/snapshot-repositories/backup/snapshots/daily/restore", `{"includeGlobalState":true}`, http.StatusForbidden},
	} {
		before := calls.Load()
		rec := request(http.MethodPost, tt.path, tt.body, alice)
		if rec.Code != tt.wantStatus {
			t.Errorf("POST %s with %q = %d, want %d", tt.path, tt.body, rec.Code, tt.wantStatus)
		}
		if tt.wantStatus == http.StatusForbidden && calls.Load() != before {
			t.Errorf("denied POST %s reached the backend", tt.path)
		}
	}
}
