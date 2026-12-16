package metrics

import (
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestLeaseMetricsAndRegistryIsolation(t *testing.T) {
	scrape := func(r *Registry) string {
		t.Helper()
		w := httptest.NewRecorder()
		r.Handler().ServeHTTP(w, httptest.NewRequest("GET", "/metrics", nil))
		if w.Code != 200 {
			t.Fatal(w.Code)
		}
		return w.Body.String()
	}
	reg := New()
	host := reg.Host("test")
	end := host.LeaseAcquired("settings-writes")
	host.LeaseEvent("dynamic-key", "conflict")
	active := scrape(reg)
	if strings.Contains(active, "dynamic-key") || !strings.Contains(active, `cerebra_leases_in_use{cerebra_host="test",lease="settings-writes"} 1`) ||
		!strings.Contains(active, `cerebra_lease_events_total{cerebra_host="test",event="conflict",lease="other"} 1`) {
		t.Error("active lease or bounded conflict labels missing")
	}
	end()
	host.StartUpstream()
	host.FinishUpstream(time.Now(), "_cat", "timeout")
	host.CacheRefresh("success")
	text := scrape(reg)
	for _, line := range []string{
		`cerebra_leases_in_use{cerebra_host="test",lease="settings-writes"} 0`,
		`cerebra_lease_hold_duration_seconds_count{cerebra_host="test",lease="settings-writes"} 1`,
		`cerebra_upstream_requests_total{cerebra_host="test",operation="_cat",result="timeout"} 1`,
		`cerebra_snapshot_cache_refreshes_total{cerebra_host="test",result="success"} 1`,
	} {
		if !strings.Contains(text, line+"\n") {
			t.Errorf("missing metric %s", line)
		}
	}
	if strings.Contains(scrape(New()), `cerebra_host="test"`) {
		t.Error("shared process-global registry")
	}
}
