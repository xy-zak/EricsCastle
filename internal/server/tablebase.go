package server

import (
	"errors"
	"net/http"

	"ericscastle/internal/msg"
	"ericscastle/internal/tablebase"
)

// The endgame tablebase (docs/STUDY.md, step 5): Lichess's Syzygy tablebase for positions of 7 pieces or fewer,
// proxied so the app's User-Agent goes with every request, and cached for good.
//
//	GET /api/tablebase?fen=<FEN>
//	→ {category, dtz, dtm, checkmate, stalemate, insufficient, moves: [{uci, san, category, dtz, dtm, zeroing}]}
//
// Everything is from the side to move's point of view, the moves' values too (the tablebase gives those from the
// opponent's: tablebase.Result says how they are turned), best move first. dtz and dtm are null when the tablebase
// has none. Errors: no or bad FEN, more than 7 pieces, castling rights: 400; the tablebase's 429: 503 with
// Retry-After (the cache then leaves it alone for a minute); unreachable: 502; a Lichess game in progress: 403 (fairPlay).
//
// The tablebase's answers are public data; nothing of the person but the User-Agent goes to the site.

var (
	errTablebasePieces   = msg.New("server.tablebase.pieces", "The tablebase covers positions of 7 pieces or fewer, kings included.")
	errTablebaseCastling = msg.New("server.tablebase.castling", "The tablebase has no positions with castling rights.")
	errTablebaseBusy     = msg.New("server.tablebase.busy", "The tablebase is busy: try again in a minute.")
	errTablebaseFailed   = msg.New("server.tablebase.failed", "The tablebase couldn't be reached.")
)

// unlessLocked is h behind the fair-play lock: while a Lichess game is in progress it is refused with 403 and the
// lock's sentence, as the explorer is (explorerAllowed). Study's reading routes and the tablebase are aids.
func (s *Server) unlessLocked(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := s.fairPlay(); err != nil {
			s.fail(w, http.StatusForbidden, err)
			return
		}
		h(w, r)
	}
}

func (s *Server) apiTablebase(w http.ResponseWriter, r *http.Request) {
	fen := r.URL.Query().Get("fen")
	if fen == "" {
		s.fail(w, http.StatusBadRequest, errNoFEN.With())
		return
	}
	cl := &tablebase.Client{Base: s.sites.Tablebase, UserAgent: s.userAgent()}
	res, err := s.tablebase.Get(r.Context(), fen, cl)
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, res)
	case errors.Is(err, tablebase.ErrBadFEN):
		s.fail(w, http.StatusBadRequest, errBadFEN.With())
	case errors.Is(err, tablebase.ErrTooMany):
		s.fail(w, http.StatusBadRequest, errTablebasePieces.With())
	case errors.Is(err, tablebase.ErrCastling):
		s.fail(w, http.StatusBadRequest, errTablebaseCastling.With())
	case errors.Is(err, tablebase.ErrBusy):
		s.failBusy(w, errTablebaseBusy.With(), s.tablebase.RetryAfter())
	default:
		s.fail(w, http.StatusBadGateway, errTablebaseFailed.With())
	}
}
