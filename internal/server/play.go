package server

import (
	"net/http"

	"ericscastle/internal/store"
)

// The local game in progress lives in play/current.json, saved after every
// move. Finishing it turns it into a PGN in the library.

func (s *Server) apiGetPlay(w http.ResponseWriter, r *http.Request) {
	ps, err := s.store.Play()
	if err != nil {
		storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, ps)
}

func (s *Server) apiPutPlay(w http.ResponseWriter, r *http.Request) {
	var ps store.PlayState
	if err := decodeBody(w, r, &ps); err != nil {
		bodyError(w, err, `the game in progress, e.g. {"white": "Eric", "black": "Zak", "moves": ["e2e4"]}`)
		return
	}
	saved, err := s.store.SavePlay(ps)
	if err != nil {
		storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (s *Server) apiDeletePlay(w http.ResponseWriter, r *http.Request) {
	if err := s.store.ClearPlay(); err != nil {
		storeError(w, err)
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
		bodyError(w, err, `{"state": {…}, "result": "1-0", "termination": "checkmate"}`)
		return
	}
	id, err := s.store.FinishPlay(body.State, body.Result, body.Termination)
	if err != nil {
		storeError(w, err)
		return
	}
	s.index.Refresh(id)
	writeJSON(w, http.StatusOK, map[string]string{"id": id})
}
