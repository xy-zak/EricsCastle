package server

import (
	"errors"
	"net/http"

	"ericscastle/internal/msg"
	"ericscastle/internal/store"
)

var errWantPlay = msg.New("server.body.play", "expected the game in progress, e.g. {example}").With("example", `{"white": "Eric", "black": "Zak", "moves": ["e2e4"]}`)

// The local game in progress lives in play/current.json, saved after every
// move. Finishing it turns it into a PGN in the library.

// apiGetPlay answers 204 when no game is in progress: that's the usual state,
// not an error (a 404 would show as a failed request in the browser's console
// on every visit to Play).
func (s *Server) apiGetPlay(w http.ResponseWriter, r *http.Request) {
	ps, err := s.store.Play()
	if errors.Is(err, store.ErrNotFound) {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, ps)
}

func (s *Server) apiPutPlay(w http.ResponseWriter, r *http.Request) {
	var ps store.PlayState
	if err := decodeBody(w, r, &ps); err != nil {
		s.bodyError(w, err, errWantPlay)
		return
	}
	saved, err := s.store.SavePlay(ps)
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (s *Server) apiDeletePlay(w http.ResponseWriter, r *http.Request) {
	if err := s.store.ClearPlay(); err != nil {
		s.storeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) apiFinishPlay(w http.ResponseWriter, r *http.Request) {
	var body struct {
		State       store.PlayState `json:"state"`
		Result      string          `json:"result"`
		Termination string          `json:"termination"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errExpected.With("example", `{"state": {…}, "result": "1-0", "termination": "checkmate"}`))
		return
	}
	id, err := s.store.FinishPlayBy(body.State, body.Result, body.Termination, s.engineName())
	if err != nil {
		s.storeError(w, err)
		return
	}
	s.index.Refresh(id)
	s.autoAnalyse([]string{id})
	writeJSON(w, http.StatusOK, map[string]string{"id": id})
}
