// Package web embeds the built React frontend (web/frontend/dist) and
// serves it as a single-page application.
package web

import (
	"embed"
	"io/fs"
	"net/http"
)

//go:embed all:frontend/dist
var distFS embed.FS

// FrontendHandler serves the embedded frontend (SPA fallback to index.html).
func FrontendHandler() http.Handler {
	sub, err := fs.Sub(distFS, "frontend/dist")
	if err != nil {
		panic(err)
	}
	fileServer := http.FileServer(http.FS(sub))

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := fs.Stat(sub, r.URL.Path[1:]); err != nil {
			r.URL.Path = "/"
		}
		fileServer.ServeHTTP(w, r)
	})
}
