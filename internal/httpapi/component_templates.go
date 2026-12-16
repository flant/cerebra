package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"sort"

	"github.com/flant/cerebra/internal/elastic"
	"github.com/flant/cerebra/internal/models"
)

type componentTemplateEntry struct {
	Name     string               `json:"name"`
	Template rawComponentTemplate `json:"component_template"`
}

type componentTemplateList = struct {
	ComponentTemplates []componentTemplateEntry `json:"component_templates"`
}

type rawComponentTemplate struct {
	Version  *int64          `json:"version,omitempty"`
	Template rawTemplateBody `json:"template"`
	Meta     map[string]any  `json:"_meta,omitempty"`
	Extra    map[string]any  `json:"-"`
}

var componentTemplateFields = []string{"version", "template", "_meta"}

func (t *rawComponentTemplate) UnmarshalJSON(data []byte) error {
	type plain rawComponentTemplate
	return decodeTemplate(data, (*plain)(t), &t.Extra, componentTemplateFields)
}

var componentTemplates = templateAPI{
	label:  "component template",
	get:    (*elastic.Client).ComponentTemplate,
	put:    (*elastic.Client).PutComponentTemplate,
	delete: (*elastic.Client).DeleteComponentTemplate,
	body:   componentTemplateBody,
}

func componentToDetail(t rawComponentTemplate) models.ComponentTemplateDetail {
	return models.ComponentTemplateDetail{
		Version:  t.Version,
		Meta:     t.Meta,
		Extra:    t.Extra,
		Template: t.Template.detail(),
	}
}

func componentTemplateBody(w http.ResponseWriter, r *http.Request) (map[string]any, bool) {
	var d models.ComponentTemplateDetail
	if err := decodeJSONWithNumbers(r.Body, &d); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return nil, false
	}
	raw := rawComponentTemplate{
		Version:  d.Version,
		Meta:     d.Meta,
		Extra:    d.Extra,
		Template: rawTemplateBody(d.Template),
	}
	return templateAsMap(w, raw, raw.Extra, componentTemplateFields, raw.Template.Extra)
}

func (s *Server) handleListComponentTemplates(w http.ResponseWriter, r *http.Request) {
	client, ok := s.clientFor(w, r)
	if !ok {
		return
	}

	resp, err := client.ComponentTemplates(r.Context())
	if err != nil {
		s.upstreamFailed(w, "list component templates failed", err)
		return
	}
	if !resp.OK() {
		writeRaw(w, resp)
		return
	}

	var parsed componentTemplateList
	if !decodeUpstream(w, resp, "component templates", &parsed) {
		return
	}

	usedBy, err := s.componentTemplateUsedBy(r.Context(), client)
	if err != nil {
		// An unavailable reverse lookup must not hide the component list.
		s.logger.Error("list index templates for used-by failed", "request_id", requestID(r.Context()), "error", err)
	}

	out := make([]models.ComponentTemplateSummary, 0, len(parsed.ComponentTemplates))
	for _, entry := range parsed.ComponentTemplates {
		out = append(out, models.ComponentTemplateSummary{
			Name:    entry.Name,
			Version: entry.Template.Version,
			UsedBy:  usedBy[entry.Name],
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })

	writeJSON(w, http.StatusOK, out)
}

func (s *Server) componentTemplateUsedBy(ctx context.Context, client *elastic.Client) (map[string][]string, error) {
	resp, err := client.IndexTemplates(ctx)
	if err != nil {
		return nil, err
	}
	if !resp.OK() {
		return nil, fmt.Errorf("listing index templates: status %d", resp.Status)
	}

	var parsed indexTemplateList
	if err := resp.JSON(&parsed); err != nil {
		return nil, err
	}

	out := map[string][]string{}
	for _, entry := range parsed.IndexTemplates {
		for _, componentName := range entry.Template.ComposedOf {
			out[componentName] = append(out[componentName], entry.Name)
		}
	}
	for _, names := range out {
		sort.Strings(names)
	}
	return out, nil
}

func (s *Server) handleGetComponentTemplate(w http.ResponseWriter, r *http.Request) {
	var parsed componentTemplateList
	resp, name := s.getTemplate(w, r, componentTemplates, &parsed)
	if resp == nil {
		return
	}
	if len(parsed.ComponentTemplates) == 0 {
		writeError(w, http.StatusNotFound, "component template not found")
		return
	}

	detail := componentToDetail(parsed.ComponentTemplates[0].Template)
	revision, err := jsonRevision(resp.Body)
	if err != nil {
		s.upstreamFailed(w, "could not compute component template revision", err, "template", name)
		return
	}
	detail.Revision = revision
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handlePutComponentTemplate(w http.ResponseWriter, r *http.Request) {
	s.putTemplate(w, r, componentTemplates)
}

func (s *Server) handleDeleteComponentTemplate(w http.ResponseWriter, r *http.Request) {
	s.deleteTemplate(w, r, componentTemplates)
}
