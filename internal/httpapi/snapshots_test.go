package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/flant/cerebra/internal/authn"
	"github.com/flant/cerebra/internal/config"
	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/models"
)

func TestTagRestoredIndicesWaitsForTargetsAndChecksAliasResponse(t *testing.T) {
	var lists atomic.Int32
	var requests = make(chan string, 3)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/_cat/indices":
			if lists.Add(1) == 1 {
				_, _ = io.WriteString(w, `[{"index":"fast"}]`)
			} else {
				_, _ = io.WriteString(w, `[{"index":"fast"},{"index":"slow"}]`)
			}
		case "/_aliases":
			var req struct {
				Actions []struct {
					Add struct{ Index string } `json:"add"`
				} `json:"actions"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Error(err)
			}
			for _, action := range req.Actions {
				requests <- action.Add.Index
			}
			if lists.Load() > 2 {
				w.WriteHeader(http.StatusForbidden)
				_, _ = io.WriteString(w, `{"error":"alias update forbidden"}`)
				return
			}
			_, _ = io.WriteString(w, `{"acknowledged":true}`)
		default:
			t.Errorf("unexpected upstream route %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer backend.Close()
	client, err := elastic.New(config.Host{URL: backend.URL})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if err := tagRestoredIndices(ctx, client, []string{"slow", "fast", "fast"}, "restored"); err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for len(requests) > 0 {
		got = append(got, <-requests)
	}
	if !slices.Equal(got, []string{"fast", "slow"}) {
		t.Fatalf("tagged indices = %v, want fast then slow", got)
	}
	if err := tagRestoredIndices(ctx, client, []string{"fast"}, "restored"); err == nil || !strings.Contains(err.Error(), "HTTP 403") {
		t.Fatalf("tagging forbidden: got %v, want upstream HTTP 403", err)
	}
}

func TestUpdateSnapshotRateSettingsAllowList(t *testing.T) {
	cases := []struct {
		name       string
		body       string
		wantStatus int
		wantErr    string
	}{
		{"allowed key", `{"indices.recovery.max_bytes_per_sec":"40mb"}`, http.StatusOK, ""},
		{"foreign key", `{"bucket":"x"}`, http.StatusBadRequest, "not a snapshot rate setting: bucket"},
		{"empty body", `{}`, http.StatusBadRequest, "no settings given"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			called := false
			reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				called = true
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{"acknowledged":true}`))
			}))
			s := newTestServer(reg)

			r := adminRequest(http.MethodPut, "/api/test/snapshot-rate-settings", tc.body, nil)
			w := httptest.NewRecorder()
			s.handleUpdateSnapshotRateSettings(w, r)

			if w.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d (body %s)", w.Code, tc.wantStatus, w.Body.String())
			}
			if tc.wantErr != "" && !strings.Contains(w.Body.String(), tc.wantErr) {
				t.Errorf("body = %s, want to contain %q", w.Body.String(), tc.wantErr)
			}
			if tc.wantStatus != http.StatusOK && called {
				t.Error("backend was called despite a rejected request")
			}
		})
	}
}

func TestUpdateSnapshotRateSettingsClearsWithNull(t *testing.T) {
	var capturedBody string
	reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		capturedBody = string(data)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"acknowledged":true}`))
	}))
	s := newTestServer(reg)

	r := adminRequest(http.MethodPut, "/api/test/snapshot-rate-settings", `{"indices.recovery.max_bytes_per_sec":null}`, nil)
	w := httptest.NewRecorder()
	s.handleUpdateSnapshotRateSettings(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	if !strings.Contains(capturedBody, `"indices.recovery.max_bytes_per_sec":null`) {
		t.Errorf("backend body = %s, want the key cleared with a literal null", capturedBody)
	}
}

func TestUpdateRepositorySettingsAllowList(t *testing.T) {
	cases := []struct {
		name       string
		repo       string
		body       string
		wantStatus int
		wantErr    string
	}{
		{"foreign key", "backup", `{"bucket":"x"}`, http.StatusBadRequest, "setting is not editable: bucket"},
		{"allowed key", "backup", `{"max_snapshot_bytes_per_sec":"40mb"}`, http.StatusOK, ""},
		{"empty body", "backup", `{}`, http.StatusBadRequest, "no settings given"},
		{"unknown repo", "missing", `{"max_snapshot_bytes_per_sec":"40mb"}`, http.StatusNotFound, "no such repository: missing"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			reg := stubRegistry(t, stubRoutes{
				"GET /_snapshot":        {200, `{"backup":{"type":"s3","settings":{"bucket":"prod"}}}`},
				"PUT /_snapshot/backup": {200, `{"acknowledged":true}`},
			})
			s := newTestServer(reg)

			r := adminRequest(http.MethodPut, "/api/test/snapshot-repositories/"+tc.repo+"/settings", tc.body, map[string]string{"repo": tc.repo})
			w := httptest.NewRecorder()
			s.handleUpdateRepositorySettings(w, r)

			if w.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d (body %s)", w.Code, tc.wantStatus, w.Body.String())
			}
			if tc.wantErr != "" && !strings.Contains(w.Body.String(), tc.wantErr) {
				t.Errorf("body = %s, want to contain %q", w.Body.String(), tc.wantErr)
			}
		})
	}
}

func TestUpdateRepositorySettingsOverlaysExisting(t *testing.T) {
	var capturedBody string
	reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/_snapshot":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"backup":{"type":"s3","settings":{
				"bucket":"prod-bucket","endpoint":"s3.example.com","max_snapshot_bytes_per_sec":"20mb"
			}}}`))
		case r.Method == http.MethodPut && r.URL.Path == "/_snapshot/backup":
			data, _ := io.ReadAll(r.Body)
			capturedBody = string(data)
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"acknowledged":true}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	s := newTestServer(reg)

	r := adminRequest(http.MethodPut, "/api/test/snapshot-repositories/backup/settings", `{"max_snapshot_bytes_per_sec":"80mb"}`, map[string]string{"repo": "backup"})
	w := httptest.NewRecorder()
	s.handleUpdateRepositorySettings(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	// A PUT replaces a repository's settings wholesale; untouched keys must
	// still be in the body the backend sees, or they'd be wiped.
	for _, want := range []string{`"bucket":"prod-bucket"`, `"endpoint":"s3.example.com"`, `"max_snapshot_bytes_per_sec":"80mb"`} {
		if !strings.Contains(capturedBody, want) {
			t.Errorf("backend body = %s, want to contain %q", capturedBody, want)
		}
	}
}

func TestListRepositoriesFiltersNullSettings(t *testing.T) {
	// Clearing a repository setting leaves it present-but-null in ES's answer.
	reg := stubRegistry(t, stubRoutes{
		"GET /_snapshot": {200, `{
			"zeta":{"type":"fs","settings":{"location":"/mnt/backups"}},
			"alpha":{"type":"s3","settings":{"bucket":"prod","max_retries":null}}
		}`},
	})
	s := newTestServer(reg)

	r := adminRequest(http.MethodGet, "/api/test/snapshot-repositories", "", nil)
	w := httptest.NewRecorder()
	s.handleListRepositories(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	var got []struct {
		Name     string         `json:"name"`
		Type     string         `json:"type"`
		Settings map[string]any `json:"settings"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("got %d repositories, want 2", len(got))
	}
	if got[0].Name != "alpha" || got[1].Name != "zeta" {
		t.Errorf("order = %q, %q; want alpha, zeta", got[0].Name, got[1].Name)
	}
	if got[0].Type != "s3" {
		t.Errorf("alpha type = %q, want s3", got[0].Type)
	}
	if _, present := got[0].Settings["max_retries"]; present {
		t.Error("a cleared (null) setting is reported as configured")
	}
	if got[0].Settings["bucket"] != "prod" {
		t.Errorf("alpha bucket = %v, want prod", got[0].Settings["bucket"])
	}
	if got[1].Settings["location"] != "/mnt/backups" {
		t.Errorf("zeta location = %v, want /mnt/backups", got[1].Settings["location"])
	}
}

func TestCreateSnapshotBuildsBackendBody(t *testing.T) {
	cases := []struct {
		name       string
		body       string
		wantKeys   map[string]any
		wantAbsent []string
	}{
		{
			name:     "selected indices go as a CSV string",
			body:     `{"indices":["orders","logs"],"includeGlobalState":false}`,
			wantKeys: map[string]any{"indices": "orders,logs", "include_global_state": false},
		},
		{
			name:       "no index selected omits indices so the backend takes all",
			body:       `{"indices":[],"includeGlobalState":false}`,
			wantKeys:   map[string]any{"include_global_state": false},
			wantAbsent: []string{"indices"},
		},
		{
			name:       "flags left out are not invented",
			body:       `{"indices":["orders"]}`,
			wantKeys:   map[string]any{"indices": "orders"},
			wantAbsent: []string{"include_global_state", "ignore_unavailable", "partial"},
		},
		{
			name: "every flag forwarded when given",
			body: `{"indices":["orders"],"includeGlobalState":true,"ignoreUnavailable":true,"partial":false}`,
			wantKeys: map[string]any{
				"include_global_state": true, "ignore_unavailable": true, "partial": false,
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var captured string
			reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodPut && r.URL.Path == "/_snapshot/backup/snap-1" {
					data, _ := io.ReadAll(r.Body)
					captured = string(data)
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{"accepted":true}`))
			}))
			s := newTestServer(reg)

			r := adminRequest(http.MethodPut, "/api/test/snapshots/backup/snap-1", tc.body,
				map[string]string{"repo": "backup", "snapshot": "snap-1"})
			w := httptest.NewRecorder()
			s.handleCreateSnapshot(w, r)

			if w.Code != http.StatusOK {
				t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
			}
			var sent map[string]any
			if err := json.Unmarshal([]byte(captured), &sent); err != nil {
				t.Fatalf("unmarshal captured body %q: %v", captured, err)
			}
			for key, want := range tc.wantKeys {
				if got, ok := sent[key]; !ok || got != want {
					t.Errorf("backend body[%q] = %v (present %v), want %v", key, got, ok, want)
				}
			}
			for _, key := range tc.wantAbsent {
				if _, ok := sent[key]; ok {
					t.Errorf("backend body carries %q = %v, want it omitted", key, sent[key])
				}
			}
		})
	}
}

func TestCreateSnapshotRejectsInvalidBody(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{})
	s := newTestServer(reg)

	r := adminRequest(http.MethodPut, "/api/test/snapshots/backup/snap-1", `{"indices":`,
		map[string]string{"repo": "backup", "snapshot": "snap-1"})
	w := httptest.NewRecorder()
	s.handleCreateSnapshot(w, r)

	if w.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400 (body %s)", w.Code, w.Body.String())
	}
}

func TestRestoreSnapshotGlobalStatePermission(t *testing.T) {
	captured := make(chan map[string]any, 1)
	tagged := make(chan struct{}, 1)
	var accepted atomic.Bool
	reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/_snapshot/backup/daily":
			_, _ = io.WriteString(w, `{"snapshots":[{"snapshot":"daily","indices":["logs"]}]}`)
			return
		case "/_cat/indices":
			if accepted.Swap(false) {
				_, _ = io.WriteString(w, `[{"index":"logs"}]`)
			} else {
				_, _ = io.WriteString(w, `[]`)
			}
			return
		case "/_aliases":
			tagged <- struct{}{}
			_, _ = io.WriteString(w, `{"acknowledged":true}`)
			return
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		captured <- body
		accepted.Store(true)
		_, _ = io.WriteString(w, `{"accepted":true}`)
	}))
	roles, err := config.BuildRoles(map[string][]config.Permission{
		"operator":    {config.PermSnapshotWrite},
		"global-only": {config.PermSnapshotRestoreGlobalState},
	})
	if err != nil {
		t.Fatal(err)
	}
	routes := newTestServer(reg).Routes()
	for _, tc := range []struct {
		name, role, body   string
		status             int
		includeGlobalState bool
	}{
		{"disabled by default", "operator", `{}`, http.StatusOK, false},
		{"explicit false", "operator", `{"includeGlobalState":false}`, http.StatusOK, false},
		{"operator denied", "operator", `{"includeGlobalState":true}`, http.StatusForbidden, false},
		{"base restore permission is required", "global-only", `{"includeGlobalState":true}`, http.StatusForbidden, false},
		{"admin allowed", config.RoleAdmin, `{"includeGlobalState":true}`, http.StatusOK, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/api/test/snapshot-repositories/backup/snapshots/daily/restore", strings.NewReader(tc.body))
			req = req.WithContext(authn.WithPrincipal(req.Context(), authn.NewPrincipal("tester", tc.role, roles)))
			rec := httptest.NewRecorder()
			routes.ServeHTTP(rec, req)
			if rec.Code != tc.status {
				t.Fatalf("status = %d, want %d, body %s", rec.Code, tc.status, rec.Body.String())
			}
			select {
			case body := <-captured:
				if tc.status != http.StatusOK {
					t.Fatal("denied restore reached the backend")
				}
				if value, ok := body["include_global_state"]; !ok || value != tc.includeGlobalState {
					t.Errorf("backend body = %v, want include_global_state=%t", body, tc.includeGlobalState)
				}
				if body["indices"] != "logs" {
					t.Errorf("restore all must forward the verified manifest, got %v", body)
				}
				select {
				case <-tagged:
				case <-time.After(2 * time.Second):
					t.Fatal("restored index was not tagged")
				}
			default:
				if tc.status == http.StatusOK {
					t.Error("authorized restore did not reach the backend")
				}
			}
		})
	}
}

func TestRestoreRejectsProtectedIndices(t *testing.T) {
	h := newTestServer(stubRegistry(t, nil)).Routes()
	for _, body := range []string{
		`{"indices":["logs",".cerebra"]}`,
		`{"indices":["logs",".opendistro_security"]}`,
		`{"indices":["logs",".security-7"]}`,
		`{"indices":["logs"],"restoredIndexNames":["logs-copy",".cerebra-v12"]}`,
		`{"indices":["v12"],"renamePattern":"(.+)","renameReplacement":".cerebra-$1"}`,
	} {
		adminCall(t, h, "POST", "snapshot-repositories/backup/snapshots/nightly/restore", body, 403)
	}
}

func TestRestoreVerifiesTargets(t *testing.T) {
	const path = "snapshot-repositories/backup/snapshots/nightly/restore"
	h := newTestServer(stubRegistry(t, stubRoutes{
		"GET /_snapshot/backup/nightly": {200, `{"snapshots":[{"snapshot":"nightly","indices":["logs",".cerebra-v1"]}]}`},
		"GET /_cat/indices":             {200, `[{"index":"restored-logs"}]`},
	})).Routes()
	for _, body := range []string{
		`{"indices":["*"]}`, `{"indices":["a,b"]}`, `{"indices":["logs","logs"]}`,
		`{"indices":["+logs"]}`, `{"indices":["+.cerebra-v1"]}`, `{"indices":["-logs"]}`,
		`{"indices":["logs"],"restoredIndexNames":["other"]}`,
		`{"indices":["logs"],"renamePattern":"(.+)","renameReplacement":"$1-$1"}`,
		`{"indices":["logs"],"renamePattern":".*","renameReplacement":"copy-$1"}`,
	} {
		adminCall(t, h, "POST", path, body, 400)
	}
	adminCall(t, h, "POST", path, `{}`, 403)
	adminCall(t, h, "POST", path, `{"indices":["missing"],"ignoreUnavailable":true}`, 409)
	adminCall(t, h, "POST", path, `{"indices":["logs"],"renamePattern":"(.+)","renameReplacement":"restored-$1"}`, 409)

	var accepted atomic.Bool
	tagged := make(chan string, 1)
	h = newTestServer(testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /_cat/indices":
			if accepted.Load() {
				io.WriteString(w, `[{"index":"logs"},{"index":"copy-logs"}]`)
			} else {
				io.WriteString(w, `[{"index":"logs"}]`)
			}
		case "POST /_snapshot/backup/nightly/_restore":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body["indices"] != "logs" || body["rename_replacement"] != "copy-$1" || body["include_aliases"] != false {
				t.Errorf("unexpected restore: %v, %v", body, err)
			}
			accepted.Store(true)
			io.WriteString(w, `{"accepted":true}`)
		case "POST /_aliases":
			body, _ := io.ReadAll(r.Body)
			tagged <- string(body)
			io.WriteString(w, `{"acknowledged":true}`)
		default:
			t.Errorf("unexpected request %s", r.URL)
			w.WriteHeader(404)
		}
	}))).Routes()
	resp := adminCall(t, h, "POST", path, `{"indices":["logs"],"renamePattern":"(.+)","renameReplacement":"copy-$1"}`, 200)
	if !strings.Contains(string(resp), `"restoredIndexNames":["copy-logs"]`) {
		t.Fatal(string(resp))
	}
	select {
	case body := <-tagged:
		if !strings.Contains(body, `"index":"copy-logs"`) || strings.Contains(body, `"index":"logs"`) {
			t.Fatal(body)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("alias request missing")
	}
}

func TestCancelRestore(t *testing.T) {
	const path = "indices/logs/cancel-restore"
	h := newTestServer(stubRegistry(t, nil)).Routes()
	adminCall(t, h, "POST", "indices/.cerebra-v1/cancel-restore", "", 403)
	adminCall(t, h, "POST", "indices/logs,orders/cancel-restore", "", 400)
	roles, err := config.BuildRoles(map[string][]config.Permission{
		"delete-only": {config.PermIndexDelete},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, role := range []string{"delete-only", config.RoleViewer} {
		req := httptest.NewRequest("POST", "/api/test/"+path, nil)
		req = req.WithContext(authn.WithPrincipal(req.Context(), authn.NewPrincipal("tester", role, roles)))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != 403 {
			t.Errorf("role %s got %d", role, rec.Code)
		}
	}
	for _, tc := range []struct {
		status int
		body   string
		want   int
	}{
		{404, `{}`, 409},
		{503, `{}`, 502},
		{200, `[]`, 409},
		{200, `[{"index":"orders","type":"snapshot","stage":"index"}]`, 409},
		{200, `[{"index":"logs","type":"peer","stage":"index"}]`, 409},
		{200, `[{"index":"logs","type":"snapshot","stage":"done"}]`, 409},
		{200, `[{"index":"logs","type":"SNAPSHOT","stage":"index"}]`, 200},
	} {
		routes := stubRoutes{"GET /_cat/recovery/logs": {tc.status, tc.body}}
		if tc.want == 200 {
			routes["DELETE /logs"] = stubResponse{200, `{"acknowledged":true}`}
		}
		adminCall(t, newTestServer(stubRegistry(t, routes)).Routes(), "POST", path, "", tc.want)
	}
}

func TestRestoreProgressRejectsMalformedCounters(t *testing.T) {
	for _, field := range []string{"shard", "bytes_total", "bytes_recovered"} {
		row := map[string]string{"index": "logs", "type": "snapshot", "shard": "0", "bytes_total": "10", "bytes_recovered": "3"}
		row[field] = "unknown"
		data, err := json.Marshal([]map[string]string{row})
		if err != nil {
			t.Fatal(err)
		}
		h := newTestServer(stubRegistry(t, stubRoutes{"GET /_cat/recovery/logs": {200, string(data)}})).Routes()
		adminCall(t, h, "GET", "restore-progress?indices=logs", "", 502)
	}
}

func TestRestoreTracking(t *testing.T) {
	const rows = `[
		{"index":"orders","type":"SNAPSHOT","shard":"2","stage":"index","bytes_recovered":"30","bytes_total":"100"},
		{"index":"logs","type":"snapshot","shard":"0","stage":"index","bytes_recovered":"10","bytes_total":"50"},
		{"index":"orders","type":"snapshot","shard":"1","stage":"index","bytes_recovered":"10","bytes_total":"50"},
		{"index":"other","type":"peer","shard":"0","bytes_recovered":"80","bytes_total":"80"}
	]`
	h := newTestServer(stubRegistry(t, stubRoutes{
		"GET /_cat/recovery":             {200, rows},
		"GET /_cat/recovery/logs,orders": {200, rows},
		"GET /_cat/recovery/pending":     {404, `{}`},
		"GET /_cat/recovery/finished":    {200, `[]`},
		"GET /_alias": {200, `{
			"logs":{"aliases":{"cerebra-restored-20261215-030405":{},"prod":{}}},
			"other":{"aliases":{"cerebra-restored-invalid":{},"20261215-030405":{}}}
		}`},
	})).Routes()

	active := adminCall(t, h, "GET", "active-restores", "", 200)
	if strings.TrimSpace(string(active)) != `["logs","orders"]` {
		t.Errorf("expected sorted distinct snapshot targets, got %s", active)
	}
	body := adminCall(t, h, "GET", "restored-indices", "", 200)
	var restored []models.RestoredIndex
	want := models.RestoredIndex{Index: "logs", Alias: "cerebra-restored-20261215-030405", RestoredAt: "2026-12-15T03:04:05Z"}
	if err := json.Unmarshal(body, &restored); err != nil || len(restored) != 1 || restored[0] != want {
		t.Errorf("unexpected restored indices: %s (%v)", body, err)
	}

	adminCall(t, h, "GET", "restore-progress", "", 400)
	for _, bad := range []string{"..", "*", "+logs", "-logs", "logs," + strings.Repeat("a,", 32) + "b"} {
		body := adminCall(t, h, "GET", "restore-progress?indices="+bad, "", 400)
		if strings.Count(bad, ",") >= 32 && !strings.Contains(string(body), "max 32") {
			t.Errorf("expected limit message for 33 indices, got %s", body)
		}
	}
	// Custom configured RestoreProgressLimit overrides the default 32-index cap.
	customNames := make([]string, 40)
	for i := range customNames {
		customNames[i] = fmt.Sprintf("idx-%d", i)
	}
	customQuery := strings.Join(customNames, ",")
	custom := New(stubRegistry(t, stubRoutes{
		"GET /_cat/recovery/" + customQuery: {200, `[]`},
	}), discardLogger(), elastic.Thresholds{}, models.PollingConfig{RestoreProgressLimit: 40}, "test").Routes()
	adminCall(t, custom, "GET", "restore-progress?indices="+customQuery, "", 200)
	over := adminCall(t, custom, "GET", "restore-progress?indices="+customQuery+",extra", "", 400)
	if !strings.Contains(string(over), "max 40") {
		t.Errorf("expected custom limit message (max 40), got %s", over)
	}
	for _, tc := range []struct {
		indices          string
		done             bool
		shards           int
		recovered, total int64
		percent          float64
	}{
		{"logs,orders", false, 3, 50, 200, 25},
		{"pending", false, 0, 0, 0, 0},
		{"finished", true, 0, 0, 0, 0},
	} {
		body := adminCall(t, h, "GET", "restore-progress?indices="+tc.indices, "", 200)
		var got models.RestoreProgress
		if err := json.Unmarshal(body, &got); err != nil || got.Done != tc.done || got.Shards == nil ||
			len(got.Shards) != tc.shards || got.BytesRecovered != tc.recovered || got.BytesTotal != tc.total || got.Percent != tc.percent {
			t.Errorf("%s: unexpected progress: %s (%v)", tc.indices, body, err)
		}
	}
}

func TestSnapshotCompletionRefreshesOnlyRunningRepository(t *testing.T) {
	var listings, otherListings atomic.Int32
	reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/_snapshot":
			io.WriteString(w, `{"backup":{},"other":{}}`)
		case "/_snapshot/other/_all":
			otherListings.Add(1)
			io.WriteString(w, `{"snapshots":[]}`)
		case "/_snapshot/backup/_all":
			state := "IN_PROGRESS"
			if listings.Add(1) > 1 {
				state = "SUCCESS"
			}
			fmt.Fprintf(w, `{"snapshots":[{"snapshot":"daily","uuid":"one","state":"%s","indices":["logs"]}]}`, state)
		case "/_snapshot/_status":
			io.WriteString(w, `{"snapshots":[]}`)
		case "/_snapshot/backup/daily/_status":
			io.WriteString(w, `{"snapshots":[{"stats":{"total":{"size_in_bytes":4096}}}]}`)
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	warmSnapshotCache(t, reg)
	routes := newTestServer(reg).Routes()
	roles, err := config.BuildRoles(map[string][]config.Permission{"reader": {config.PermSnapshotRead}})
	if err != nil {
		t.Fatal(err)
	}
	reader := authn.NewPrincipal("tester", "reader", roles)
	get := func(path string, target any) {
		t.Helper()
		r := httptest.NewRequest(http.MethodGet, "/api/test/"+path, nil)
		w := httptest.NewRecorder()
		routes.ServeHTTP(w, r.WithContext(authn.WithPrincipal(r.Context(), reader)))
		if w.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
		if err := json.Unmarshal(w.Body.Bytes(), target); err != nil {
			t.Fatal(err)
		}
	}

	const list = "snapshot-repositories/backup/snapshots"
	var records []models.SnapshotInfo
	get(list, &records)
	if len(records) != 1 || records[0].State != "IN_PROGRESS" {
		t.Fatalf("expected a cached running snapshot, got %+v", records)
	}
	var active []models.ActiveSnapshot
	get("active-snapshots", &active)
	if len(active) != 0 {
		t.Fatalf("expected no active snapshots, got %+v", active)
	}
	for _, path := range []string{list + "?recheck=true", list, list + "?recheck=true"} {
		get(path, &records)
		if len(records) != 1 || records[0].State != "SUCCESS" || records[0].TotalBytes == nil || *records[0].TotalBytes != 4096 {
			t.Fatalf("%s: expected completed snapshot with size, got %+v", path, records)
		}
	}
	if listings.Load() != 2 || otherListings.Load() != 1 {
		t.Fatalf("listings: backup=%d other=%d, want 2 and 1", listings.Load(), otherListings.Load())
	}
}
