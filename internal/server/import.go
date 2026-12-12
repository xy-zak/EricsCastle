package server

import (
	"cmp"
	"errors"
	"net/http"
	"slices"

	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// Importing games: POST /api/games/import and its report.

var (
	errNotSaved   = msg.New("server.games.notSaved", "couldn't be saved: {why}") // in the import report, after the game and line
	errNoGames    = msg.New("server.games.none", "There are no games in that text.")
	errWantImport = errExpected.With("example", `{"pgn": "<one or more games>"}`)
)

// maxImport is the largest body POST /api/games/import accepts: room for
// tens of thousands of games pasted or dropped at once.
const maxImport = 32 << 20

type importError struct {
	Game    int    `json:"game"`
	Line    int    `json:"line"`
	Message string `json:"message"`
}

type importResult struct {
	Added      []string      `json:"added"`
	Duplicates []string      `json:"duplicates"`
	Errors     []importError `json:"errors"`
}

// apiImport adds every game in a PGN text. Each game is stored as its own
// text (variations and comments kept), under an id made from the game, so
// importing the same game again finds the copy already there.
func (s *Server) apiImport(w http.ResponseWriter, r *http.Request) {
	var body struct {
		PGN string `json:"pgn"`
	}
	if err := decodeBodyLimit(w, r, &body, maxImport); err != nil {
		s.bodyError(w, err, errWantImport)
		return
	}
	words := s.words() // the report's messages are fragments, shown beside the game and line: not capitalised
	res := importResult{Added: []string{}, Duplicates: []string{}, Errors: []importError{}}
	found := 0
	// Each game is saved as soon as it is read and then let go, so a big
	// file never holds every game's plies at once.
	errs := pgn.Each(body.PGN, func(g *pgn.Game) {
		found++
		id := g.ID()
		err := s.store.AddGame(id, []byte(g.Raw+"\n"))
		switch {
		case errors.Is(err, store.ErrExists):
			res.Duplicates = append(res.Duplicates, id)
		case err != nil:
			res.Errors = append(res.Errors, importError{g.Number, g.Line, errNotSaved.With("why", err).In(words)})
		default:
			res.Added = append(res.Added, id)
			s.index.RefreshGame(id, g)
		}
	})
	if found == 0 && len(errs) == 0 {
		s.fail(w, http.StatusBadRequest, errNoGames.With())
		return
	}
	for _, e := range errs {
		why := e.Err
		if why == nil {
			why = errors.New(e.Message)
		}
		res.Errors = append(res.Errors, importError{e.Game, e.Line, msg.Say(why, words)})
	}
	slices.SortStableFunc(res.Errors, func(a, b importError) int { return cmp.Compare(a.Game, b.Game) })
	s.autoAnalyse(res.Added)
	writeJSON(w, http.StatusOK, res)
}
