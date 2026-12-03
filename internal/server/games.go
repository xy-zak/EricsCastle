package server

import (
	"cmp"
	"errors"
	"net/http"
	"slices"

	"ericscastle/internal/index"
	"ericscastle/internal/openings"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// maxImport is the largest body POST /api/games/import accepts: room for
// tens of thousands of games pasted or dropped at once.
const maxImport = 32 << 20

func (s *Server) apiLibrary(w http.ResponseWriter, r *http.Request) {
	q, err := index.ParseQuery(r.URL.Query())
	if err != nil {
		jsonError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, s.index.Query(q))
}

// game is the GET /api/games/{id} payload: the mainline with what the board
// and the move list need at every ply.
type game struct {
	ID      string            `json:"id"`
	Headers map[string]string `json:"headers"`
	Tags    [][2]string       `json:"tags"` // the same tags, in file order
	Start   string            `json:"start"`
	Comment string            `json:"comment"` // before the first move
	Result  string            `json:"result"`
	Source  string            `json:"source"`
	Plies   []ply             `json:"plies"`
	Opening *openings.Opening `json:"opening"` // the deepest named position reached
	Row     index.Row         `json:"row"`
}

type ply struct {
	Ply     int               `json:"ply"`
	SAN     string            `json:"san"`
	UCI     string            `json:"uci"`
	FEN     string            `json:"fen"` // after the move
	Clock   *int64            `json:"clock"`
	Comment string            `json:"comment"`
	Eval    *string           `json:"eval"`
	Book    bool              `json:"book"`    // this position is in the openings list, and so was every one before it
	Opening *openings.Opening `json:"opening"` // the deepest named position so far
}

func (s *Server) apiGetGame(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	b, err := s.store.ReadGame(id)
	if err != nil {
		storeError(w, err)
		return
	}
	games, errs := pgn.Parse(string(b))
	if len(games) == 0 {
		msg := "This game's file has no game in it."
		if len(errs) > 0 {
			msg = "This game's file can't be read: " + errs[0].Error() + "."
		}
		jsonError(w, http.StatusUnprocessableEntity, msg)
		return
	}
	g := games[0]
	row, ok := s.index.Get(id)
	if !ok {
		row = index.BuildRow(id, g)
	}
	out := game{
		ID: id, Headers: map[string]string{}, Tags: [][2]string{},
		Start: g.Start, Comment: g.Comment, Result: g.Result, Source: row.Source,
		Plies: make([]ply, len(g.Plies)), Row: row,
	}
	for _, t := range g.Tags {
		if _, dup := out.Headers[t.Name]; !dup {
			out.Headers[t.Name] = t.Value
		}
		out.Tags = append(out.Tags, [2]string{t.Name, t.Value})
	}
	inBook := true
	for i, p := range g.Plies {
		o, named, book := openings.LookupKey(p.Key)
		inBook = inBook && book
		if named {
			out.Opening = &o
		}
		out.Plies[i] = ply{
			Ply: i + 1, SAN: p.SAN, UCI: p.UCI, FEN: p.FEN,
			Clock: p.Clock, Comment: p.Comment, Book: inBook, Opening: out.Opening,
		}
		if p.Eval != "" {
			out.Plies[i].Eval = &p.Eval
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) apiDeleteGame(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.store.DeleteGame(id); err != nil {
		storeError(w, err)
		return
	}
	s.index.Forget(id)
	w.WriteHeader(http.StatusNoContent)
}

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
		bodyError(w, err, `{"pgn": "<one or more games>"}`)
		return
	}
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
			res.Errors = append(res.Errors, importError{g.Number, g.Line, "couldn't be saved: " + err.Error()})
		default:
			res.Added = append(res.Added, id)
			s.index.Refresh(id)
		}
	})
	if found == 0 && len(errs) == 0 {
		jsonError(w, http.StatusBadRequest, "There are no games in that text.")
		return
	}
	for _, e := range errs {
		res.Errors = append(res.Errors, importError{e.Game, e.Line, e.Message})
	}
	slices.SortStableFunc(res.Errors, func(a, b importError) int { return cmp.Compare(a.Game, b.Game) })
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) apiOpenings(w http.ResponseWriter, r *http.Request) {
	fen := r.URL.Query().Get("fen")
	if fen == "" {
		jsonError(w, http.StatusBadRequest, "Give a position, e.g. /api/openings?fen=<FEN>.")
		return
	}
	key, err := pgn.KeyFromFEN(fen)
	if err != nil {
		jsonError(w, http.StatusBadRequest, "That isn't a valid FEN.")
		return
	}
	o, _, book := openings.LookupKey(key)
	if !book {
		writeJSON(w, http.StatusOK, map[string]bool{"book": false})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"eco": o.ECO, "name": o.Name, "book": true})
}
