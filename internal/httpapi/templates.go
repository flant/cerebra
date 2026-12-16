package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"slices"
	"sort"
	"strings"

	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/models"
)

type indexTemplateEntry struct {
	Name     string           `json:"name"`
	Template rawIndexTemplate `json:"index_template"`
}

type indexTemplateList = struct {
	IndexTemplates []indexTemplateEntry `json:"index_templates"`
}

type rawIndexTemplate struct {
	IndexPatterns []string        `json:"index_patterns"`
	Priority      int64           `json:"priority"`
	ComposedOf    []string        `json:"composed_of,omitempty"`
	Version       *int64          `json:"version,omitempty"`
	Template      rawTemplateBody `json:"template"`
	Meta          map[string]any  `json:"_meta,omitempty"`
	Extra         map[string]any  `json:"-"`
}

type rawTemplateBody struct {
	Settings map[string]any `json:"settings,omitempty"`
	Mappings map[string]any `json:"mappings,omitempty"`
	Aliases  map[string]any `json:"aliases,omitempty"`
	Extra    map[string]any `json:"-"`
}

var indexTemplateFields = []string{"index_patterns", "priority", "composed_of", "version", "template", "_meta"}
var templateBodyFields = []string{"settings", "mappings", "aliases"}

func (t *rawIndexTemplate) UnmarshalJSON(data []byte) error {
	type plain rawIndexTemplate
	return decodeTemplate(data, (*plain)(t), &t.Extra, indexTemplateFields)
}

func (t *rawTemplateBody) UnmarshalJSON(data []byte) error {
	type plain rawTemplateBody
	return decodeTemplate(data, (*plain)(t), &t.Extra, templateBodyFields)
}

type templateAPI struct {
	label  string
	get    func(*elastic.Client, context.Context, string) (*elastic.Response, error)
	put    func(*elastic.Client, context.Context, string, map[string]any, bool) (*elastic.Response, error)
	delete func(*elastic.Client, context.Context, string) (*elastic.Response, error)
	body   func(http.ResponseWriter, *http.Request) (map[string]any, bool)
}

var indexTemplates = templateAPI{
	label:  "index template",
	get:    (*elastic.Client).IndexTemplate,
	put:    (*elastic.Client).PutIndexTemplate,
	delete: (*elastic.Client).DeleteIndexTemplate,
	body:   indexTemplateBody,
}

// Elasticsearch and OpenSearch lack conditional updates, so check the revision under the write lease.
func (s *Server) checkTemplateRevision(w http.ResponseWriter, r *http.Request, client *elastic.Client, name string, api templateAPI, expected string) bool {
	resp, err := api.get(client, r.Context(), name)
	if err != nil {
		s.upstreamFailed(w, "could not verify template revision", err, "template", name)
		return false
	}
	if resp.Status == http.StatusNotFound {
		writeError(w, http.StatusConflict, "Template was deleted. Close the editor and reload the template list.")
		return false
	}
	if !resp.OK() {
		writeRaw(w, resp)
		return false
	}
	current, err := jsonRevision(resp.Body)
	if err != nil {
		s.upstreamFailed(w, "could not verify template revision", err, "template", name)
		return false
	}
	if current != expected {
		writeError(w, http.StatusConflict, "Template changed after the editor opened. Close and reopen it to load the latest version.")
		return false
	}
	return true
}

// Keep backend fields the editor does not model, so replacing a template
// does not erase options added by a backend version or plugin.
func decodeTemplate(data []byte, target any, extra *map[string]any, fields []string) error {
	if err := decodeJSONWithNumbers(bytes.NewReader(data), target); err != nil {
		return err
	}
	if err := decodeJSONWithNumbers(bytes.NewReader(data), extra); err != nil {
		return err
	}
	for _, key := range fields {
		delete(*extra, key)
	}
	return nil
}

func flattenTemplateSettings(prefix string, v any, out map[string]any) {
	m, ok := v.(map[string]any)
	if !ok {
		out[prefix] = v
		return
	}
	if len(m) == 0 {
		if prefix != "" {
			out[prefix] = m
		}
		return
	}
	for k, child := range m {
		key := k
		if prefix != "" {
			key = prefix + "." + k
		}
		flattenTemplateSettings(key, child, out)
	}
}

func flatTemplateSettings(settings map[string]any) map[string]any {
	if len(settings) == 0 {
		return nil
	}
	flat := map[string]any{}
	flattenTemplateSettings("", settings, flat)
	return flat
}

func (t rawTemplateBody) detail() models.IndexTemplateBody {
	t.Settings = flatTemplateSettings(t.Settings)
	return models.IndexTemplateBody(t)
}

func toDetail(t rawIndexTemplate) models.IndexTemplateDetail {
	return models.IndexTemplateDetail{
		IndexPatterns: t.IndexPatterns,
		Priority:      t.Priority,
		ComposedOf:    t.ComposedOf,
		Version:       t.Version,
		Meta:          t.Meta,
		Extra:         t.Extra,
		Template:      t.Template.detail(),
	}
}

// protectedSystemTargets are dot-prefixed internal indices that index templates
// must not target directly (plain "*" does not match hidden dot indices).
var protectedSystemTargets = []string{
	".cerebra",
	".cerebra-v1",
	".cerebra-v2",
	".opendistro_security",
	".security",
	".security-7",
}

func matchesProtectedSystemPattern(pattern string) bool {
	if !strings.HasPrefix(pattern, ".") {
		return false
	}
	for _, target := range protectedSystemTargets {
		if ok, err := path.Match(pattern, target); err == nil && ok {
			return true
		}
	}
	return false
}

func indexTemplateBody(w http.ResponseWriter, r *http.Request) (map[string]any, bool) {
	var d models.IndexTemplateDetail
	if err := decodeJSONWithNumbers(r.Body, &d); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return nil, false
	}
	for _, pattern := range d.IndexPatterns {
		if matchesProtectedSystemPattern(pattern) {
			writeError(w, http.StatusForbidden, fmt.Sprintf("index pattern %q cannot target protected service or security indices", pattern))
			return nil, false
		}
	}
	raw := rawIndexTemplate{
		IndexPatterns: d.IndexPatterns,
		Priority:      d.Priority,
		ComposedOf:    d.ComposedOf,
		Version:       d.Version,
		Meta:          d.Meta,
		Extra:         d.Extra,
		Template:      rawTemplateBody(d.Template),
	}
	return templateAsMap(w, raw, raw.Extra, indexTemplateFields, raw.Template.Extra)
}

func (s *Server) handleListIndexTemplates(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}

	resp, err := client.IndexTemplates(r.Context())
	if err != nil {
		s.upstreamFailed(w, "list index templates failed", err)
		return
	}
	if !resp.OK() {
		writeRaw(w, resp)
		return
	}

	var parsed indexTemplateList
	if !decodeUpstream(w, resp, "index templates", &parsed) {
		return
	}

	out := make([]models.IndexTemplateSummary, 0, len(parsed.IndexTemplates))
	for _, entry := range parsed.IndexTemplates {
		out = append(out, models.IndexTemplateSummary{
			Name:          entry.Name,
			IndexPatterns: entry.Template.IndexPatterns,
			Priority:      entry.Template.Priority,
			ComposedOf:    entry.Template.ComposedOf,
			Version:       entry.Template.Version,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })

	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleGetIndexTemplate(w http.ResponseWriter, r *http.Request) {
	var parsed indexTemplateList
	resp, name := s.getTemplate(w, r, indexTemplates, &parsed)
	if resp == nil {
		return
	}
	if len(parsed.IndexTemplates) == 0 {
		writeError(w, http.StatusNotFound, "template not found")
		return
	}

	detail := toDetail(parsed.IndexTemplates[0].Template)
	revision, err := jsonRevision(resp.Body)
	if err != nil {
		s.upstreamFailed(w, "could not compute template revision", err, "template", name)
		return
	}
	detail.Revision = revision
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handlePutIndexTemplate(w http.ResponseWriter, r *http.Request) {
	s.putTemplate(w, r, indexTemplates)
}

func (s *Server) handleDeleteIndexTemplate(w http.ResponseWriter, r *http.Request) {
	s.deleteTemplate(w, r, indexTemplates)
}

func (s *Server) templateClient(w http.ResponseWriter, r *http.Request) (*elastic.Client, string, bool) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return nil, "", false
	}
	name, ok := pathTemplateName(w, r)
	return client, name, ok
}

func (s *Server) getTemplate(w http.ResponseWriter, r *http.Request, api templateAPI, dst any) (*elastic.Response, string) {
	client, name, ok := s.templateClient(w, r)
	if !ok {
		return nil, ""
	}
	resp, err := api.get(client, r.Context(), name)
	if err != nil {
		s.upstreamFailed(w, "get "+api.label+" failed", err, "template", name)
		return nil, ""
	}
	if !resp.OK() {
		writeRaw(w, resp)
		return nil, ""
	}
	if !decodeUpstream(w, resp, api.label, dst) {
		return nil, ""
	}
	return resp, name
}

func (s *Server) putTemplate(w http.ResponseWriter, r *http.Request, api templateAPI) {
	client, name, ok := s.templateClient(w, r)
	if !ok {
		return
	}
	query := r.URL.Query()
	create := query.Get("create") == "true" && len(query["create"]) == 1 && !query.Has("revision")
	expected := query.Get("revision")
	edit := expected != "" && len(query["revision"]) == 1 && !query.Has("create")
	if !create && !edit {
		writeError(w, http.StatusBadRequest, "use either create=true or a non-empty revision")
		return
	}
	body, ok := api.body(w, r)
	if !ok {
		return
	}
	s.writesFor(client).changeTemplates(w, r, func(w http.ResponseWriter, r *http.Request, check func() bool) {
		if edit && !s.checkTemplateRevision(w, r, client, name, api, expected) {
			return
		}

		flat := map[string]any{}
		if template, ok := body["template"].(map[string]any); ok {
			if settings, ok := template["settings"].(map[string]any); ok {
				flattenSettings("template.settings", settings, flat)
			}
		}
		if !check() {
			return
		}
		s.auditSettings(r, api.label, flat)
		resp, err := api.put(client, r.Context(), name, body, create)
		if err != nil {
			s.upstreamFailed(w, "put "+api.label+" failed", err, "template", name)
			return
		}
		writeAcknowledged(w, resp)
	})
}

func (s *Server) deleteTemplate(w http.ResponseWriter, r *http.Request, api templateAPI) {
	client, name, ok := s.templateClient(w, r)
	if !ok {
		return
	}
	s.writesFor(client).changeTemplates(w, r, func(w http.ResponseWriter, r *http.Request, check func() bool) {
		if !check() {
			return
		}
		resp, err := api.delete(client, r.Context(), name)
		if err != nil {
			s.upstreamFailed(w, "delete "+api.label+" failed", err, "template", name)
			return
		}
		writeAcknowledged(w, resp)
	})
}

func (s *Server) handleSimulateIndexTemplate(w http.ResponseWriter, r *http.Request) {
	client, name, ok := s.templateClient(w, r)
	if !ok {
		return
	}
	body, ok := indexTemplateBody(w, r)
	if !ok {
		return
	}
	resp, err := client.SimulateIndexTemplate(r.Context(), name, body)
	if err != nil {
		s.upstreamFailed(w, "simulate index template failed", err, "template", name)
		return
	}
	if !resp.OK() {
		writeRaw(w, resp)
		return
	}

	var parsed struct {
		Template struct {
			Settings map[string]any `json:"settings,omitempty"`
			Mappings map[string]any `json:"mappings,omitempty"`
			Aliases  map[string]any `json:"aliases,omitempty"`
		} `json:"template"`
		Overlapping []struct {
			Name          string   `json:"name"`
			IndexPatterns []string `json:"index_patterns"`
		} `json:"overlapping"`
	}
	if err := decodeJSONWithNumbers(bytes.NewReader(resp.Body), &parsed); err != nil {
		s.upstreamFailed(w, "decode template simulation", err)
		return
	}

	overlapping := make([]models.OverlappingTemplate, 0, len(parsed.Overlapping))
	for _, o := range parsed.Overlapping {
		overlapping = append(overlapping, models.OverlappingTemplate(o))
	}

	writeJSON(w, http.StatusOK, models.SimulateIndexTemplateResult{
		Template: models.IndexTemplateBody{
			Settings: flatTemplateSettings(parsed.Template.Settings),
			Mappings: parsed.Template.Mappings,
			Aliases:  parsed.Template.Aliases,
		},
		Overlapping: overlapping,
	})
}

func templateAsMap(w http.ResponseWriter, raw any, extra map[string]any, fields []string, bodyExtra map[string]any) (map[string]any, bool) {
	data, err := json.Marshal(raw)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return nil, false
	}
	var m map[string]any
	if err := decodeJSONWithNumbers(bytes.NewReader(data), &m); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return nil, false
	}
	mergeTemplateExtra(m, extra, fields)
	if body, ok := m["template"].(map[string]any); ok {
		mergeTemplateExtra(body, bodyExtra, templateBodyFields)
	}
	return m, true
}

func mergeTemplateExtra(body map[string]any, extra map[string]any, fields []string) {
	for key, value := range extra {
		if !slices.Contains(fields, key) {
			body[key] = value
		}
	}
}

func pathTemplateName(w http.ResponseWriter, r *http.Request) (string, bool) {
	name := r.PathValue("template")
	if !isSingleName(name) {
		writeError(w, http.StatusBadRequest, "invalid template name")
		return "", false
	}
	return name, true
}
