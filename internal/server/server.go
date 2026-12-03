// Package server is Eric's Castle's HTTP side: the embedded UI, the JSON API
// and the checks every request goes through.
package server

import (
	"net/http"
	"runtime"

	"ericscastle/internal/store"
)

// Server serves the app. It asks the store for anything on disk.
type Server struct {
	store   *store.Store
	version string
	handler http.Handler
}

// New makes the server for st. version is shown in the app and the banner.
func New(st *store.Store, version string) *Server {
	s := &Server{store: st, version: version}
	s.handler = s.guard(s.routes())
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) { s.handler.ServeHTTP(w, r) }

func (s *Server) routes() *http.ServeMux {
	m := http.NewServeMux()
	m.HandleFunc("GET /{$}", s.serveIndex)
	m.Handle("GET /static/", http.StripPrefix("/static/", staticHandler()))

	m.HandleFunc("GET /api/info", s.apiInfo)
	m.HandleFunc("GET /api/settings", s.apiGetSettings)
	m.HandleFunc("PATCH /api/settings", s.apiPatchSettings)
	m.HandleFunc("POST /api/data/reveal", s.apiRevealData)

	m.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { notFound(w, r) })
	return m
}

func (s *Server) apiInfo(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{
		"version": s.version,
		"data":    s.store.Root(),
		"os":      runtime.GOOS,
		"arch":    runtime.GOARCH,
	})
}

func (s *Server) apiGetSettings(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.store.Settings())
}

func (s *Server) apiPatchSettings(w http.ResponseWriter, r *http.Request) {
	var p store.SettingsPatch
	if err := decodeBody(w, r, &p); err != nil {
		bodyError(w, err, `settings, e.g. {"theme": "dark"}`)
		return
	}
	set, err := s.store.UpdateSettings(p)
	if err != nil {
		storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, set)
}

// apiRevealData opens the data folder in the computer's file manager.
func (s *Server) apiRevealData(w http.ResponseWriter, r *http.Request) {
	if err := OpenInOS(s.store.Root()); err != nil {
		jsonError(w, http.StatusInternalServerError, "Couldn't open the data folder: "+err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
