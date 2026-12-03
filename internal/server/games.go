package server

import (
	"cmp"
	"errors"
	"net/http"
	"slices"
	"strings"

	"ericscastle/internal/analysis"
	"ericscastle/internal/index"
	"ericscastle/internal/msg"
	"ericscastle/internal/openings"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

var (
	errNoGameInFile = msg.New("server.games.empty", "This game's file has no game in it.")
	errUnreadable   = msg.New("server.games.unreadable", "This game's file can't be read: {why}.")
	errNotSaved     = msg.New("server.games.notSaved", "couldn't be saved: {why}") // in the import report, after the game and line
	errNoGames      = msg.New("server.games.none", "There are no games in that text.")
	errNoFEN        = msg.New("server.games.noFEN", "Give a position, e.g. /api/openings?fen=<FEN>.")
	errBadFEN       = msg.New("server.games.badFEN", "That isn't a valid FEN.")
	errWantImport   = errExpected.With("example", `{"pgn": "<one or more games>"}`)
)

// maxImport is the largest body POST /api/games/import accepts: room for
// tens of thousands of games pasted or dropped at once.
const maxImport = 32 << 20

func (s *Server) apiLibrary(w http.ResponseWriter, r *http.Request) {
	q, err := index.ParseQuery(r.URL.Query())
	if err != nil {
		s.fail(w, http.StatusBadRequest, err)
		return
	}
	q.Names = s.store.Settings().Names
	writeJSON(w, http.StatusOK, s.index.Query(q))
}

var errSuggestField = msg.New("server.games.suggestField", "Ask for players or openings, e.g. /api/library/suggest?field=player&q=eric.")

// apiSuggest is what the library's Player and Opening fields offer as you type: ?field=player|opening&q=…
func (s *Server) apiSuggest(w http.ResponseWriter, r *http.Request) {
	v := r.URL.Query()
	q := strings.TrimSpace(v.Get("q"))
	switch v.Get("field") {
	case "player":
		writeJSON(w, http.StatusOK, s.index.SuggestPlayers(q, s.store.Settings().Names, index.MaxSuggestions))
	case "opening":
		writeJSON(w, http.StatusOK, s.index.SuggestOpenings(q, index.MaxSuggestions))
	default:
		s.fail(w, http.StatusBadRequest, errSuggestField.With())
	}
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
	// The game's analysis (analysis/<id>.json) when it is of this mainline; stale when there is one of another.
	Analysis      *analysis.Analysis `json:"analysis"`
	AnalysisStale bool               `json:"analysisStale"`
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
		s.storeError(w, err)
		return
	}
	games, errs := pgn.Parse(string(b))
	if len(games) == 0 {
		why := errNoGameInFile.With()
		if len(errs) > 0 {
			why = errUnreadable.With("why", errs[0])
		}
		s.fail(w, http.StatusUnprocessableEntity, why)
		return
	}
	g := games[0]
	row, ok := s.index.Get(id)
	if !ok {
		row = index.BuildRow(id, g)
	}
	row.Mine = index.IsMine(row, s.store.Settings().Names)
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
	out.Analysis, out.AnalysisStale = s.gameAnalysis(id, g)
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) apiDeleteGame(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.store.DeleteGame(id); err != nil {
		s.storeError(w, err)
		return
	}
	s.queue.Cancel(id) // a pass that ends anyway can't save: the store refuses an analysis without its game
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
			s.index.Refresh(id)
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
