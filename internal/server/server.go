// Package server is Eric's Castle's HTTP side: the embedded UI, the JSON API
// and the checks every request goes through.
package server

import (
	"net/http"
	"runtime"

	"ericscastle/internal/engine"
	"ericscastle/internal/index"
	"ericscastle/internal/store"
)

// Server serves the app. It asks the store for anything on disk, the index
// for the library list and the engine manager for anything Stockfish does.
type Server struct {
	store   *store.Store
	index   *index.Index
	engine  *engine.Manager
	hub     *hub
	version string
	handler http.Handler
}

// New makes the server for st, its index idx and the engine eng. version is
// shown in the app and the banner. The engine's status changes should be
// passed to EngineStatus, which tells every open window.
func New(st *store.Store, idx *index.Index, eng *engine.Manager, version string) *Server {
	s := &Server{store: st, index: idx, engine: eng, hub: newHub(eng), version: version}
	s.handler = s.guard(s.routes())
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) { s.handler.ServeHTTP(w, r) }

// EngineStatus tells every open window the engine's new status (engine.Options.OnStatus).
func (s *Server) EngineStatus(st engine.Status) { s.hub.broadcast(st) }

func (s *Server) broadcastEngine(st engine.Status) { s.hub.broadcast(st) }

// Close ends the WebSocket connections and their live analyses. http.Server.Shutdown doesn't know about them
// (they've left HTTP behind), so the program calls this when it stops.
func (s *Server) Close() { s.hub.close() }

func (s *Server) routes() *http.ServeMux {
	m := http.NewServeMux()
	m.HandleFunc("GET /{$}", s.serveIndex)
	m.Handle("GET /static/", http.StripPrefix("/static/", staticHandler()))

	m.HandleFunc("GET /api/info", s.apiInfo)
	m.HandleFunc("GET /api/settings", s.apiGetSettings)
	m.HandleFunc("PATCH /api/settings", s.apiPatchSettings)
	m.HandleFunc("POST /api/data/reveal", s.apiRevealData)

	m.HandleFunc("GET /api/library", s.apiLibrary)
	m.HandleFunc("POST /api/games/import", s.apiImport)
	m.HandleFunc("GET /api/games/{id}", s.apiGetGame)
	m.HandleFunc("DELETE /api/games/{id}", s.apiDeleteGame)
	m.HandleFunc("GET /api/openings", s.apiOpenings)

	m.HandleFunc("GET /api/play/current", s.apiGetPlay)
	m.HandleFunc("PUT /api/play/current", s.apiPutPlay)
	m.HandleFunc("DELETE /api/play/current", s.apiDeletePlay)
	m.HandleFunc("POST /api/play/finish", s.apiFinishPlay)
	m.HandleFunc("POST /api/play/bot-move", s.apiBotMove)
	m.HandleFunc("POST /api/play/hint", s.apiHint)

	m.HandleFunc("GET /api/engine", s.apiEngine)
	m.HandleFunc("POST /api/engine/install", s.apiEngineInstall)
	m.HandleFunc("POST /api/engine/custom", s.apiEngineCustom)
	m.HandleFunc("DELETE /api/engine/custom", s.apiEngineReset)

	m.HandleFunc("GET /ws", s.serveWS)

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
	if p.EngineThreads != nil || p.EngineHash != nil {
		s.engine.Configure(set.EngineThreads, set.EngineHash)
		s.broadcastEngine(s.engine.Status()) // threads and hash in use are part of the status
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
