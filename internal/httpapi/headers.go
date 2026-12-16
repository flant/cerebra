package httpapi

import (
	"context"
	"crypto/rand"
	"net/http"
	"time"

	"github.com/flant/cerebra/internal/elastic"
)

type requestIDKey struct{}

func requestID(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey{}).(string)
	return id
}

// contentSecurityPolicy allows only cerebra's own scripts: the SPA bundle has
// no inline scripts or eval. Inline styles stay allowed for the Go-rendered
// login page and React's style props; frame-ancestors stops clickjacking of
// the destructive buttons.
const contentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; " +
	"base-uri 'self'; form-action 'self'; frame-ancestors 'none'"

// SecurityHeaders sets browser hardening headers on every response.
func SecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", contentSecurityPolicy)
		h.Set("X-Frame-Options", "DENY")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "same-origin")
		next.ServeHTTP(w, r)
	})
}

const maxRequestBodyBytes = 1 << 20

type apiMux struct {
	routes   http.ServeMux
	registry *elastic.Registry
}

func (m *apiMux) HandleFunc(pattern string, h http.HandlerFunc) {
	m.routes.Handle(pattern, http.MaxBytesHandler(h, maxRequestBodyBytes))
}

func (m *apiMux) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	id := rand.Text()
	w.Header().Set("X-Request-ID", id)
	r = r.WithContext(context.WithValue(r.Context(), requestIDKey{}, id))
	if m.registry == nil || !m.registry.MetricsEnabled() {
		m.routes.ServeHTTP(w, r)
		return
	}
	start := time.Now()
	rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
	m.routes.ServeHTTP(rec, r)
	if host := r.PathValue("host"); host != "" {
		if client, err := m.registry.Get(host); err == nil {
			client.Metrics().API(start, rec.status)
		}
	}
}
