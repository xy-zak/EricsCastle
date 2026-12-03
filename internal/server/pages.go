package server

import (
	"bytes"
	"io/fs"
	"net/http"
	"strings"

	"ericscastle/web"
)

func staticHandler() http.Handler {
	fsrv := http.FileServerFS(web.FS)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/") {
			notFound(w, r) // no folder listings
			return
		}
		// Fonts never change; everything else is checked on each load, so a
		// new version of the program is picked up at once.
		if strings.HasPrefix(r.URL.Path, "fonts/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		if strings.HasSuffix(r.URL.Path, ".js") {
			// Module scripts refuse any other type, and Windows' registry
			// doesn't always know .js.
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		}
		fsrv.ServeHTTP(w, r)
	})
}

// serveIndex serves the app's one page with the theme and motion settings
// already on <html>, so the first paint is in the right theme: no flash of
// light before dark, and no animation the user turned off.
func (s *Server) serveIndex(w http.ResponseWriter, r *http.Request) {
	b, err := fs.ReadFile(web.FS, "index.html")
	if err != nil {
		http.Error(w, "missing page", http.StatusInternalServerError)
		return
	}
	set := s.store.Settings() // values are from a fixed list, so they're safe in an attribute
	b = bytes.Replace(b, []byte(`data-theme="system"`), []byte(`data-theme="`+set.Theme+`"`), 1)
	b = bytes.Replace(b, []byte(`data-motion="expressive"`), []byte(`data-motion="`+set.Motion+`"`), 1)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Write(b)
}
