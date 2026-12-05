package server

// A game's variations: the RAVs saved into its PGN from Analyse. The mainline never changes, so the game's analysis
// stays as it is.
//
//	POST   /api/games/{id}/variations       {at, moves: [uci…]} → the game payload (as GET /api/games/{id})
//	DELETE /api/games/{id}/variations/{n}   → the game payload

import (
	"net/http"
	"strconv"

	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
)

var (
	errWantVariation    = errExpected.With("example", `{"at": 4, "moves": ["e7e5", "g1f3"]}`)
	errVariationAt      = msg.New("server.variations.at", "There's no move {at} in this game.")
	errVariationEmpty   = msg.New("server.variations.empty", "A variation needs at least one move.")
	errVariationIllegal = msg.New("server.variations.illegal", "That variation can't be played: {why}.")
	errVariationMain    = msg.New("server.variations.mainline", "That's the game's own move, not a variation.")
	errVariationExists  = msg.New("server.variations.exists", "That variation is already saved.")
	errVariationN       = msg.New("server.variations.n", "There's no variation {n} in this game.")
	errVariationNumber  = msg.New("server.variations.number", "The variation must be a number, from 1.")
)

// apiAddVariation saves a variation into the game's PGN: its moves, legal from the position after mainline ply at,
// as a RAV after that move. The same variation twice is a conflict, and one that starts with the mainline's move
// isn't a variation at all.
func (s *Server) apiAddVariation(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		At    *int     `json:"at"`
		Moves []string `json:"moves"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errWantVariation)
		return
	}
	if body.At == nil {
		s.fail(w, http.StatusBadRequest, errWantVariation)
		return
	}
	b, err := s.store.ReadGame(id)
	if err != nil {
		s.storeError(w, err)
		return
	}
	g, ok := s.parseGameFile(w, b)
	if !ok {
		return
	}
	s.saveVariation(w, id, string(b), g, *body.At, body.Moves)
}

// saveVariation is the rest of apiAddVariation, with the game's text and parsed PGN.
func (s *Server) saveVariation(w http.ResponseWriter, id, text string, g *pgn.Game, at int, moves []string) {
	if at < 0 || at >= len(g.Plies) {
		s.fail(w, http.StatusBadRequest, errVariationAt.With("at", at))
		return
	}
	if len(moves) == 0 {
		s.fail(w, http.StatusBadRequest, errVariationEmpty.With())
		return
	}
	line := make([]string, 0, at+len(moves))
	for _, p := range g.Plies[:at] {
		line = append(line, p.UCI)
	}
	if _, err := pgn.Replay(g.Start, append(line, moves...)); err != nil {
		s.fail(w, http.StatusBadRequest, errVariationIllegal.With("why", err))
		return
	}
	if moves[0] == g.Plies[at].UCI {
		s.fail(w, http.StatusBadRequest, errVariationMain.With())
		return
	}
	for _, v := range g.Variations {
		if v.At == at && sameMoves(v.Plies, moves) {
			s.fail(w, http.StatusConflict, errVariationExists.With())
			return
		}
	}
	edited, err := pgn.AddVariation(text, at, moves)
	if err != nil {
		s.fail(w, http.StatusBadRequest, errVariationIllegal.With("why", err))
		return
	}
	s.writeGame(w, id, edited)
}

// apiRemoveVariation takes a saved variation out of the game's PGN. n is its place among the game's RAVs in the
// file, from 1 (the payload's n: a RAV that doesn't replay isn't listed, but still counts).
func (s *Server) apiRemoveVariation(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	n, err := strconv.Atoi(r.PathValue("n"))
	if err != nil || n < 1 {
		s.fail(w, http.StatusBadRequest, errVariationNumber.With())
		return
	}
	b, err := s.store.ReadGame(id)
	if err != nil {
		s.storeError(w, err)
		return
	}
	g, ok := s.parseGameFile(w, b)
	if !ok {
		return
	}
	listed := false
	for _, v := range g.Variations {
		listed = listed || v.N == n
	}
	if !listed {
		s.fail(w, http.StatusNotFound, errVariationN.With("n", n))
		return
	}
	edited, err := pgn.RemoveVariation(string(b), n)
	if err != nil {
		s.fail(w, http.StatusNotFound, errVariationN.With("n", n))
		return
	}
	s.writeGame(w, id, edited)
}

// writeGame saves a game's edited PGN, tells the index, and answers the game payload.
func (s *Server) writeGame(w http.ResponseWriter, id, text string) {
	if err := s.store.ReplaceGame(id, []byte(text)); err != nil {
		s.storeError(w, err)
		return
	}
	if err := s.index.Refresh(id); err != nil {
		s.storeError(w, err)
		return
	}
	s.answerGame(w, id)
}

// sameMoves reports whether a variation's plies are exactly uci.
func sameMoves(plies []pgn.Ply, uci []string) bool {
	if len(plies) != len(uci) {
		return false
	}
	for i, p := range plies {
		if p.UCI != uci[i] {
			return false
		}
	}
	return true
}
