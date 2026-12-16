package httpapi

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestTemplateWritesDistinguishCreateAndRevisionCheckedEdit(t *testing.T) {
	for _, tc := range []struct{ api, upstream, stored string }{
		{"index-templates", "_index_template", `{"index_templates":[{"name":"example","index_template":{"index_patterns":["test-*"]}}]}`},
		{"component-templates", "_component_template", `{"component_templates":[{"name":"example","component_template":{"template":{}}}]}`},
	} {
		t.Run(tc.api, func(t *testing.T) {
			var deleted atomic.Bool
			puts := make(chan string, 3)
			registry := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/"+tc.upstream+"/example" {
					t.Errorf("unexpected upstream path %s", r.URL.Path)
				}
				if r.Method == http.MethodGet {
					if deleted.Load() {
						w.WriteHeader(http.StatusNotFound)
						return
					}
					_, _ = io.WriteString(w, tc.stored)
					return
				}
				puts <- r.URL.RawQuery
				if r.URL.Query().Get("create") == "true" {
					w.WriteHeader(http.StatusBadRequest)
					_, _ = io.WriteString(w, `{"error":{"reason":"template already exists"}}`)
					return
				}
				_, _ = io.WriteString(w, `{"acknowledged":true}`)
			}))
			routes := newTestServer(registry).Routes()
			path := tc.api + "/example"
			body := adminCall(t, routes, http.MethodGet, path, "", http.StatusOK)
			var detail struct{ Revision string }
			if err := json.Unmarshal(body, &detail); err != nil || detail.Revision == "" {
				t.Fatalf("GET template revision: %s (%v)", body, err)
			}
			for _, query := range []string{"", "?create=false", "?revision=", "?create=true&create=false", "?revision=one&revision=two", "?create=true&revision=" + detail.Revision} {
				adminCall(t, routes, http.MethodPut, path+query, string(body), 400)
				if len(puts) > 0 {
					t.Fatal("unconditional write was forwarded")
				}
			}
			for _, mutation := range []struct {
				query, forwarded string
				status           int
			}{
				{"?create=true", "create=true", http.StatusBadRequest},
				{"?revision=stale", "", http.StatusConflict},
				{"?revision=" + detail.Revision, "", http.StatusOK},
			} {
				adminCall(t, routes, http.MethodPut, path+mutation.query, string(body), mutation.status)
				select {
				case query := <-puts:
					if mutation.status == http.StatusConflict || query != mutation.forwarded {
						t.Fatalf("unexpected upstream write for %s: %q", mutation.query, query)
					}
				default:
					if mutation.status != http.StatusConflict {
						t.Fatalf("PUT %s did not reach the backend", mutation.query)
					}
				}
			}

			deleted.Store(true)
			msg := adminCall(t, routes, http.MethodPut, path+"?revision="+detail.Revision, string(body), http.StatusConflict)
			if !strings.Contains(string(msg), "deleted") || len(puts) != 0 {
				t.Fatalf("expected deletion conflict without a write, got %s (%d writes)", msg, len(puts))
			}
		})
	}
}

func TestListIndexTemplatesParsesAndSorts(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"GET /_index_template": {200, `{"index_templates":[
			{"name":"zeta","index_template":{"index_patterns":["z-*"],"priority":50,"template":{}}},
			{"name":"alpha","index_template":{"index_patterns":["a-*"],"priority":100,"composed_of":["c1"],"template":{}}}
		]}`},
	})
	s := newTestServer(reg)

	r := adminRequest(http.MethodGet, "/api/test/index-templates", "", nil)
	w := httptest.NewRecorder()
	s.handleListIndexTemplates(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	var got []struct {
		Name          string   `json:"name"`
		IndexPatterns []string `json:"indexPatterns"`
		Priority      int64    `json:"priority"`
		ComposedOf    []string `json:"composedOf"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("got %d templates, want 2", len(got))
	}
	// Sorted by name, not by priority or input order.
	if got[0].Name != "alpha" || got[1].Name != "zeta" {
		t.Errorf("got order %q, %q; want alpha, zeta", got[0].Name, got[1].Name)
	}
	if got[0].Priority != 100 {
		t.Errorf("alpha priority = %d, want 100", got[0].Priority)
	}
	if len(got[0].ComposedOf) != 1 || got[0].ComposedOf[0] != "c1" {
		t.Errorf("alpha composedOf = %v, want [c1]", got[0].ComposedOf)
	}
}

func TestGetIndexTemplateNotFound(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"GET /_index_template/missing": {200, `{"index_templates":[]}`},
	})
	s := newTestServer(reg)

	r := adminRequest(http.MethodGet, "/api/test/index-templates/missing", "", map[string]string{"template": "missing"})
	w := httptest.NewRecorder()
	s.handleGetIndexTemplate(w, r)

	if w.Code != http.StatusNotFound {
		t.Errorf("status = %d, want 404", w.Code)
	}
}

func TestGetIndexTemplateParsesNestedBody(t *testing.T) {
	// _index_template has no flat_settings=true, so ES always nests settings
	// like this - exactly what a live cluster returned when this test was
	// written against one (see templates.go's toDetail comment).
	reg := stubRegistry(t, stubRoutes{
		"GET /_index_template/logs": {200, `{"index_templates":[
			{"name":"logs","index_template":{
				"index_patterns":["logs-*"],
				"priority":100,
				"template":{
					"settings":{"index":{"number_of_shards":"1"}},
					"mappings":{"properties":{"ts":{"type":"date"}}}
				}
			}}
		]}`},
	})
	s := newTestServer(reg)

	r := adminRequest(http.MethodGet, "/api/test/index-templates/logs", "", map[string]string{"template": "logs"})
	w := httptest.NewRecorder()
	s.handleGetIndexTemplate(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	var got struct {
		IndexPatterns []string `json:"indexPatterns"`
		Template      struct {
			Settings map[string]any `json:"settings"`
			Mappings map[string]any `json:"mappings"`
		} `json:"template"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if len(got.IndexPatterns) != 1 || got.IndexPatterns[0] != "logs-*" {
		t.Errorf("indexPatterns = %v, want [logs-*]", got.IndexPatterns)
	}
	if got.Template.Settings["index.number_of_shards"] != "1" {
		t.Errorf("settings missing number_of_shards: %v", got.Template.Settings)
	}
	if got.Template.Mappings == nil {
		t.Errorf("mappings missing from response")
	}
}

func TestPutIndexTemplateRoundTripsBodyToSnakeCase(t *testing.T) {
	var capturedBody string
	reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPut && r.URL.Path == "/_index_template/my-template" {
			data, _ := io.ReadAll(r.Body)
			capturedBody = string(data)
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"acknowledged":true}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	s := newTestServer(reg)

	body := `{
		"indexPatterns": ["logs-*"],
		"priority": 200,
		"template": {
			"settings": {"index.number_of_shards": "2"},
			"mappings": {"properties": {"ts": {"type": "date"}}}
		}
	}`
	r := adminRequest(http.MethodPut, "/api/test/index-templates/my-template?create=true", body, map[string]string{"template": "my-template"})
	w := httptest.NewRecorder()
	s.handlePutIndexTemplate(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	if !strings.Contains(capturedBody, `"index_patterns":["logs-*"]`) {
		t.Errorf("backend body missing index_patterns in snake_case: %s", capturedBody)
	}
	if !strings.Contains(capturedBody, `"index.number_of_shards":"2"`) {
		t.Errorf("backend body missing settings: %s", capturedBody)
	}
}

func TestDeleteIndexTemplate(t *testing.T) {
	var deletedPath string
	reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			deletedPath = r.URL.Path
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"acknowledged":true}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	s := newTestServer(reg)

	r := adminRequest(http.MethodDelete, "/api/test/index-templates/my-template", "", map[string]string{"template": "my-template"})
	w := httptest.NewRecorder()
	s.handleDeleteIndexTemplate(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	if deletedPath != "/_index_template/my-template" {
		t.Errorf("deleted path = %q, want /_index_template/my-template", deletedPath)
	}
}

func TestDeleteIndexTemplateRejectsWildcardName(t *testing.T) {
	// Reject globs before a backend can expand them to every template.
	reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected request to backend: %s %s", r.Method, r.URL.Path)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	s := newTestServer(reg)

	r := adminRequest(http.MethodDelete, "/api/test/index-templates/*", "", map[string]string{"template": "*"})
	w := httptest.NewRecorder()
	s.handleDeleteIndexTemplate(w, r)

	if w.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", w.Code)
	}
}

func TestSimulateIndexTemplateFlattensSettingsAndMapsOverlapping(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"POST /_index_template/_simulate/draft": {200, `{
			"template": {
				"settings": {"index": {"number_of_replicas": "2", "refresh_interval": "30s"}},
				"mappings": {"_meta":{"id":9223372036854775807},"properties": {"message": {"type": "text"}}}
			},
			"overlapping": [{"name": "app-events-template", "index_patterns": ["app-events-*"]}]
		}`},
	})
	s := newTestServer(reg)

	body := `{"indexPatterns":["app-events-*"],"priority":150,"template":{"settings":{"index.number_of_replicas":"2"}}}`
	r := adminRequest(http.MethodPost, "/api/test/index-templates/draft/_simulate", body, map[string]string{"template": "draft"})
	w := httptest.NewRecorder()
	s.handleSimulateIndexTemplate(w, r)
	if !strings.Contains(w.Body.String(), "9223372036854775807") {
		t.Errorf("lost numeric precision: %s", w.Body.String())
	}

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	var got struct {
		Template struct {
			Settings map[string]string `json:"settings"`
			Mappings map[string]any    `json:"mappings"`
		} `json:"template"`
		Overlapping []struct {
			Name          string   `json:"name"`
			IndexPatterns []string `json:"indexPatterns"`
		} `json:"overlapping"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	// Flattened to dotted keys, same shape toDetail already uses elsewhere -
	// not left nested the way ES's own response has it.
	if got.Template.Settings["index.number_of_replicas"] != "2" {
		t.Errorf("settings[index.number_of_replicas] = %q, want 2", got.Template.Settings["index.number_of_replicas"])
	}
	if got.Template.Settings["index.refresh_interval"] != "30s" {
		t.Errorf("settings[index.refresh_interval] = %q, want 30s", got.Template.Settings["index.refresh_interval"])
	}
	if len(got.Overlapping) != 1 || got.Overlapping[0].Name != "app-events-template" {
		t.Fatalf("overlapping = %+v, want one entry named app-events-template", got.Overlapping)
	}
	if len(got.Overlapping[0].IndexPatterns) != 1 || got.Overlapping[0].IndexPatterns[0] != "app-events-*" {
		t.Errorf("overlapping[0].indexPatterns = %v, want [app-events-*]", got.Overlapping[0].IndexPatterns)
	}
}

func TestPathTemplateNameRejectsWildcardsAndMultiNames(t *testing.T) {
	cases := []struct {
		name string
		ok   bool
	}{
		{"my-template", true},
		{"logs-*", false},
		{"_all", false},
		{"a,b", false},
		{"", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, "/", nil)
			r.SetPathValue("template", tc.name)
			w := httptest.NewRecorder()
			_, ok := pathTemplateName(w, r)
			if ok != tc.ok {
				t.Errorf("pathTemplateName(%q) ok = %v, want %v", tc.name, ok, tc.ok)
			}
		})
	}
}

func TestIndexTemplateKeepsAdditionalFields(t *testing.T) {
	const upstream = `{"index_templates":[{"name":"logs","index_template":{
  "index_patterns":["logs-*"],"version":2,"_meta":{"owner":"platform"},
  "data_stream":{},"allow_auto_create":false,
  "template":{"mappings":{"dynamic":"strict"},"aliases":{"logs-current":{}},"lifecycle":{"enabled":true}}
 }}]}`
	written := make(chan string, 1)
	reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			_, _ = io.WriteString(w, upstream)
			return
		}
		body, _ := io.ReadAll(r.Body)
		written <- string(body)
		_, _ = io.WriteString(w, `{"acknowledged":true}`)
	}))
	routes := newTestServer(reg).Routes()
	const path = "/api/test/index-templates/logs"
	get := httptest.NewRecorder()
	routes.ServeHTTP(get, adminRequest(http.MethodGet, path, "", nil))
	if get.Code != http.StatusOK {
		t.Fatalf("GET: %d %s", get.Code, get.Body.String())
	}
	put := httptest.NewRecorder()
	revision, err := jsonRevision([]byte(upstream))
	if err != nil {
		t.Fatal(err)
	}
	routes.ServeHTTP(put, adminRequest(http.MethodPut, path+"?revision="+revision, get.Body.String(), nil))
	if put.Code != http.StatusOK {
		t.Fatalf("PUT: %d %s", put.Code, put.Body.String())
	}
	body := <-written
	for _, keep := range []string{
		`"version":2`, `"_meta":{"owner":"platform"}`, `"data_stream":{}`, `"allow_auto_create":false`,
		`"mappings":{"dynamic":"strict"}`, `"aliases":{"logs-current":{}}`, `"lifecycle":{"enabled":true}`,
	} {
		if !strings.Contains(body, keep) {
			t.Errorf("backend PUT lost %s: %s", keep, body)
		}
	}
}

func TestPutIndexTemplateRejectsProtectedPatterns(t *testing.T) {
	h := newTestServer(stubRegistry(t, stubRoutes{
		"PUT /_index_template/default-template": {200, `{"acknowledged":true}`},
	})).Routes()
	for _, pattern := range []string{".cerebra", ".cerebra*", ".cerebra-v1", ".*", ".opendistro_security", ".security-*"} {
		body := `{"indexPatterns":[` + `"` + pattern + `"` + `]}`
		adminCall(t, h, http.MethodPut, "index-templates/hijack?create=true", body, http.StatusForbidden)
	}
	adminCall(t, h, http.MethodPut, "index-templates/default-template?create=true", `{"indexPatterns":["*"]}`, http.StatusOK)
}

func TestTemplatePreservesEmptyObjectSettings(t *testing.T) {
	const upstream = `{"index_templates":[{"name":"analysis","index_template":{
		"index_patterns":["logs-*"],
		"template":{"settings":{"index":{"analysis":{"filter":{"my_empty":{}}},"number_of_shards":"1"}}}
	}}]}`
	h := newTestServer(stubRegistry(t, stubRoutes{
		"GET /_index_template/analysis": {200, upstream},
	})).Routes()
	body := string(adminCall(t, h, http.MethodGet, "index-templates/analysis", "", http.StatusOK))
	if !strings.Contains(body, `"index.analysis.filter.my_empty":{}`) {
		t.Fatalf("empty object setting was stripped: %s", body)
	}
}
