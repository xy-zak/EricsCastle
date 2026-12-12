package server

import (
	"context"
	"net/http"
	"runtime"
	"time"

	"ericscastle/internal/update"
)

// Updates from the app (docs/UPDATES.md). The state is in memory (internal/update); the routes and the socket say it.
//
//	GET  /api/update          the state now (updateView)
//	POST /api/update/check    asks GitHub for the latest release and answers the state when that ends
//	POST /api/update/install  starts the install and answers 202 with the state; refused with 409 while a Lichess game is
//	                          in progress, for a development build or a packaged one, with no update to install, or one already installing
//	server → client  {t:"update", …the state}   on every change (also the install's progress), and to a new connection
//
// When the new file is in place the app closes as Ctrl+C closes it and main starts the new one (Restarting).

// UseUpdater replaces the updater with one made from o (main gives it the API address and key that tests point at a
// fake; the server adds the version and its socket). Call it before serving.
func (s *Server) UseUpdater(o update.Options) {
	o.Version, o.OnChange = s.version, s.updateEvent
	s.updater = update.New(o)
}

// Updater is the server's updater: main cleans up after an update with it and restarts through it.
func (s *Server) Updater() *update.Updater { return s.updater }

// newUpdater makes the updater every server starts with: the real GitHub and the compiled-in key.
func (s *Server) newUpdater() *update.Updater {
	return update.New(update.Options{Version: s.version, OnChange: s.updateEvent})
}

// updateView is the state as the browser reads it.
func (s *Server) updateView() map[string]any {
	st := s.updater.State()
	m := map[string]any{
		"current": st.Current, "release": st.Release, "latest": st.Latest, "url": st.URL,
		"available": st.Available, "noFile": st.NoFile, "checking": st.Checking, "canWrite": st.CanWrite, "packaged": st.Packaged,
		"os": runtime.GOOS, "arch": runtime.GOARCH,
	}
	if !st.CheckedAt.IsZero() {
		m["checkedAt"] = st.CheckedAt.UTC().Format(time.RFC3339)
	}
	if st.Err != nil {
		m["error"] = s.say(st.Err)
	}
	if st.Stage != "" {
		m["install"] = map[string]any{"stage": st.Stage, "done": st.Done, "total": st.Total}
	}
	if st.Failed != nil {
		m["installError"] = s.say(st.Failed)
	}
	if st.UpdatedFrom != "" && st.UpdatedFrom != st.Current { // started by an update to a different version
		m["updatedFrom"] = st.UpdatedFrom
	}
	return m
}

// updateMessage is the socket's message for the state.
func (s *Server) updateMessage() map[string]any {
	m := s.updateView()
	m["t"] = "update"
	return m
}

// updateEvent tells every window the state changed (the updater calls it without its lock).
func (s *Server) updateEvent() { s.hub.broadcastJSON(s.updateMessage()) }

func (s *Server) apiUpdate(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.updateView())
}

func (s *Server) apiUpdateCheck(w http.ResponseWriter, r *http.Request) {
	s.updater.Check(s.updateCtx)
	writeJSON(w, http.StatusOK, s.updateView())
}

func (s *Server) apiUpdateInstall(w http.ResponseWriter, r *http.Request) {
	if err := s.fairPlay(); err != nil { // the restart would cut a Lichess game short
		s.fail(w, http.StatusConflict, err)
		return
	}
	if err := s.updater.CanInstall(); err != nil {
		s.fail(w, http.StatusConflict, err)
		return
	}
	go func() {
		if err := s.updater.Install(s.updateCtx, s.fairPlay); err != nil {
			return // the state says why (Failed), to every window
		}
		s.restartOnce.Do(func() { close(s.restart) })
	}()
	writeJSON(w, http.StatusAccepted, s.updateView())
}

// Restarting is closed once an update is in place and the app should close and start the new file (main does both).
func (s *Server) Restarting() <-chan struct{} { return s.restart }

// StartUpdateCheck asks for the latest release once, after delay, if "check for updates on start" is on then.
// Nothing else checks by itself.
func (s *Server) StartUpdateCheck(delay time.Duration) {
	t := time.AfterFunc(delay, func() {
		if s.updateCtx.Err() == nil && s.settings().CheckUpdates {
			s.updater.Check(s.updateCtx)
		}
	})
	context.AfterFunc(s.updateCtx, func() { t.Stop() })
}
