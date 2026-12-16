//go:build linux

package metrics

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"
)

// Check the shipped dashboard against the same exposition format Prometheus scrapes.
// process_resident_memory_bytes depends on the Linux process collector.
func TestDashboardMetrics(t *testing.T) {
	data, err := os.ReadFile("../../monitoring/cerebra.json")
	if err != nil {
		t.Fatal(err)
	}
	var dashboard struct {
		Templating struct{ List []struct{ Name string } }
		Panels     []struct {
			Title   string
			Targets []struct{ Expr string }
		}
	}
	if err := json.Unmarshal(data, &dashboard); err != nil {
		t.Fatal(err)
	}
	variables := make(map[string]bool)
	for _, v := range dashboard.Templating.List {
		variables[v.Name] = true
	}
	for _, name := range []string{"datasource", "job", "instance", "host"} {
		if !variables[name] {
			t.Errorf("missing dashboard variable %s", name)
		}
	}
	reg := New()
	host := reg.Host("fixture")
	host.StartUpstream()
	host.FinishUpstream(time.Now(), "_cat", "timeout")
	host.API(time.Now(), 502)
	host.EnableCache()
	host.CacheRefresh("success")
	host.CacheLookup(true)
	release := host.LeaseAcquired("settings-writes")
	release()
	rec := httptest.NewRecorder()
	reg.Handler().ServeHTTP(rec, httptest.NewRequest("GET", "/metrics", nil))
	series := make(map[string]bool)
	for line := range strings.SplitSeq(rec.Body.String(), "\n") {
		if i := strings.IndexAny(line, "{ "); i > 0 && line[0] != '#' {
			series[line[:i]] = true
		}
	}
	if len(dashboard.Panels) == 0 {
		t.Fatal("empty dashboard")
	}
	selector := regexp.MustCompile(`\b(\w+)\{([^}]*)\}`)
	for _, panel := range dashboard.Panels {
		if len(panel.Targets) == 0 {
			t.Errorf("%s has no queries", panel.Title)
		}
		for _, query := range panel.Targets {
			matches := selector.FindAllStringSubmatch(query.Expr, -1)
			if len(matches) == 0 {
				t.Errorf("%s has no scoped selector", panel.Title)
			}
			for _, m := range matches {
				if !series[m[1]] {
					t.Errorf("%s references missing metric %s", panel.Title, m[1])
				}
				if !strings.Contains(m[2], `job=~"$job"`) || !strings.Contains(m[2], `instance=~"$instance"`) ||
					(strings.HasPrefix(m[1], "cerebra_") && !strings.Contains(m[2], `cerebra_host=~"$host"`)) {
					t.Errorf("%s ignores dashboard filters in %s", panel.Title, m[0])
				}
			}
		}
	}
}
