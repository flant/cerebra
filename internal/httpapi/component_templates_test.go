package httpapi

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func TestListComponentTemplatesParsesAndSorts(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"GET /_component_template": {200, `{"component_templates":[
			{"name":"zeta","component_template":{"template":{}}},
			{"name":"alpha","component_template":{"template":{},"version":3}}
		]}`},
		"GET /_index_template": {200, `{"index_templates":[]}`},
	})
	s := newTestServer(reg)

	r := adminRequest(http.MethodGet, "/api/test/component-templates", "", nil)
	w := httptest.NewRecorder()
	s.handleListComponentTemplates(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	var got []struct {
		Name    string `json:"name"`
		Version *int64 `json:"version"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("got %d templates, want 2", len(got))
	}
	// Verify sorted by name.
	if got[0].Name != "alpha" || got[1].Name != "zeta" {
		t.Errorf("got order %q, %q; want alpha, zeta", got[0].Name, got[1].Name)
	}
	if got[0].Version == nil || *got[0].Version != 3 {
		t.Errorf("alpha version = %v, want 3", got[0].Version)
	}
}

func TestListComponentTemplatesUsedBy(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"GET /_component_template": {200, `{"component_templates":[
			{"name":"logs-mappings","component_template":{"template":{}}},
			{"name":"unused","component_template":{"template":{}}}
		]}`},
		"GET /_index_template": {200, `{"index_templates":[
			{"name":"logs","index_template":{"index_patterns":["logs-*"],"priority":1,"composed_of":["logs-mappings"]}},
			{"name":"logs-archive","index_template":{"index_patterns":["logs-archive-*"],"priority":1,"composed_of":["logs-mappings"]}}
		]}`},
	})
	s := newTestServer(reg)

	r := adminRequest(http.MethodGet, "/api/test/component-templates", "", nil)
	w := httptest.NewRecorder()
	s.handleListComponentTemplates(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	var got []struct {
		Name   string   `json:"name"`
		UsedBy []string `json:"usedBy"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	byName := map[string][]string{}
	for _, c := range got {
		byName[c.Name] = c.UsedBy
	}
	if want := []string{"logs", "logs-archive"}; !slices.Equal(byName["logs-mappings"], want) {
		t.Errorf("logs-mappings usedBy = %v, want %v", byName["logs-mappings"], want)
	}
	if len(byName["unused"]) != 0 {
		t.Errorf("unused usedBy = %v, want empty", byName["unused"])
	}
}

func TestGetComponentTemplateNotFound(t *testing.T) {
	reg := stubRegistry(t, stubRoutes{
		"GET /_component_template/missing": {200, `{"component_templates":[]}`},
	})
	s := newTestServer(reg)

	r := adminRequest(http.MethodGet, "/api/test/component-templates/missing", "", map[string]string{"template": "missing"})
	w := httptest.NewRecorder()
	s.handleGetComponentTemplate(w, r)

	if w.Code != http.StatusNotFound {
		t.Errorf("status = %d, want 404", w.Code)
	}
}

func TestGetComponentTemplateParsesNestedBody(t *testing.T) {
	// ES nests settings in component template responses; test flattening.
	reg := stubRegistry(t, stubRoutes{
		"GET /_component_template/logs-mappings": {200, `{"component_templates":[
			{"name":"logs-mappings","component_template":{
				"template":{
					"settings":{"index":{"refresh_interval":"30s"}},
					"mappings":{"properties":{"message":{"type":"text"}}}
				},
				"_meta":{"owner":"logs-team"}
			}}
		]}`},
	})
	s := newTestServer(reg)

	r := adminRequest(http.MethodGet, "/api/test/component-templates/logs-mappings", "", map[string]string{"template": "logs-mappings"})
	w := httptest.NewRecorder()
	s.handleGetComponentTemplate(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	var got struct {
		Template struct {
			Settings map[string]any `json:"settings"`
			Mappings map[string]any `json:"mappings"`
		} `json:"template"`
		Meta map[string]any `json:"meta"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if got.Template.Settings["index.refresh_interval"] != "30s" {
		t.Errorf("settings missing refresh_interval: %v", got.Template.Settings)
	}
	if got.Template.Mappings == nil {
		t.Errorf("mappings missing from response")
	}
	if got.Meta["owner"] != "logs-team" {
		t.Errorf("meta missing owner: %v", got.Meta)
	}
}

func TestPutComponentTemplateRoundTripsBodyToSnakeCase(t *testing.T) {
	var capturedBody string
	reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPut && r.URL.Path == "/_component_template/my-component" {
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
		"template": {
			"settings": {"index.refresh_interval": "30s"},
			"mappings": {"properties": {"message": {"type": "text"}}}
		}
	}`
	r := adminRequest(http.MethodPut, "/api/test/component-templates/my-component?create=true", body, map[string]string{"template": "my-component"})
	w := httptest.NewRecorder()
	s.handlePutComponentTemplate(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	if !strings.Contains(capturedBody, `"index.refresh_interval":"30s"`) {
		t.Errorf("backend body missing settings: %s", capturedBody)
	}
}

func TestDeleteComponentTemplate(t *testing.T) {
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

	r := adminRequest(http.MethodDelete, "/api/test/component-templates/my-component", "", map[string]string{"template": "my-component"})
	w := httptest.NewRecorder()
	s.handleDeleteComponentTemplate(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	if deletedPath != "/_component_template/my-component" {
		t.Errorf("deleted path = %q, want /_component_template/my-component", deletedPath)
	}
}

func TestDeleteComponentTemplateRejectsWildcardName(t *testing.T) {
	// Reject patterns that could widen to multiple templates.
	reg := testRegistry(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected request to backend: %s %s", r.Method, r.URL.Path)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	s := newTestServer(reg)

	r := adminRequest(http.MethodDelete, "/api/test/component-templates/*", "", map[string]string{"template": "*"})
	w := httptest.NewRecorder()
	s.handleDeleteComponentTemplate(w, r)

	if w.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", w.Code)
	}
}
