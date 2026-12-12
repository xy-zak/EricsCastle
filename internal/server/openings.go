package server

import (
	"net/http"
	"strconv"

	"ericscastle/internal/msg"
	"ericscastle/internal/openings"
	"ericscastle/internal/pgn"
)

// The openings routes: /api/openings and its suggestion list.

var (
	errNoFEN  = msg.New("server.games.noFEN", "Give a position, e.g. /api/openings?fen=<FEN>.")
	errBadFEN = msg.New("server.games.badFEN", "That isn't a valid FEN.")
)

// apiOpeningsSuggest offers names from the whole openings list as you type (the search's Opening field):
// ?q=sicil&limit=20 (at most 100).
func (s *Server) apiOpeningsSuggest(w http.ResponseWriter, r *http.Request) {
	v := r.URL.Query()
	limit := 20
	if n, err := strconv.Atoi(v.Get("limit")); err == nil && n > 0 {
		limit = min(n, 100)
	}
	writeJSON(w, http.StatusOK, map[string]any{"openings": openings.Suggest(v.Get("q"), limit)})
}

func (s *Server) apiOpenings(w http.ResponseWriter, r *http.Request) {
	fen := r.URL.Query().Get("fen")
	if fen == "" {
		s.fail(w, http.StatusBadRequest, errNoFEN.With())
		return
	}
	key, err := pgn.KeyFromFEN(fen)
	if err != nil {
		s.fail(w, http.StatusBadRequest, errBadFEN.With())
		return
	}
	o, _, book := openings.LookupKey(key)
	if !book {
		writeJSON(w, http.StatusOK, map[string]bool{"book": false})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"eco": o.ECO, "name": o.Name, "book": true})
}
