package server

import (
	"cmp"
	"errors"
	"net/http"
	"slices"
	"strconv"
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
	// The game's PGN variations (RAVs) that replay, each with the plies it leaves from and its moves.
	Variations []variation       `json:"variations"`
	Opening    *openings.Opening `json:"opening"` // the deepest named position reached
	Row        index.Row         `json:"row"`
	// The game's analysis (analysis/<id>.json) when it is of this mainline; stale when there is one of another.
	Analysis      *analysis.Analysis `json:"analysis"`
	AnalysisStale bool               `json:"analysisStale"`
	// The game as a tree of moves (variations to any depth, comments, glyphs), only for an imported or local game with
	// something the move list can't show (pgn.Game.Annotated); omitted for a plain game, one with only saved variations,
	// and a game synced from Lichess or Chess.com (whose comments are the site's own analysis, said under the move list
	// as before). A top-level
	// variation's first node carries its n (the node's rav), so Remove can name it.
	Tree *gameTree `json:"tree,omitempty"`
}

// gameTree is the part of a pgn.Tree the payload sends: the chapter route's shape (study.ChapterView's comment and
// moves), which web/analysis/movetree.js reads.
type gameTree struct {
	Comment string      `json:"comment"` // before the first move, paragraphs kept
	Moves   []*gameNode `json:"moves"`   // the alternatives for the first move; [0] is the mainline
}

// gameNode is a pgn.Node as the game payload sends it: the same fields but its position's key, which only a study's
// notes are filed under (the chapter route sends it; Analyse reads none, and it is some 55 bytes a node). The
// outer Key and Children shadow the node's own for encoding/json, an empty Key being left out.
type gameNode struct {
	*pgn.Node
	Key      string      `json:"key,omitempty"`
	Children []*gameNode `json:"children,omitempty"`
}

// gameNodes is nodes (a tree's alternatives) as the payload sends them.
func gameNodes(nodes []*pgn.Node) []*gameNode {
	if nodes == nil {
		return nil
	}
	out := make([]*gameNode, len(nodes))
	for i, n := range nodes {
		out[i] = &gameNode{Node: n, Children: gameNodes(n.Children)}
	}
	return out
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

// variation is a saved variation in the game payload: At is the mainline ply it leaves from (0 before the first
// move), and its plies are shaped as the mainline's, numbered from the game's start.
type variation struct {
	At    int   `json:"at"`
	N     int   `json:"n"` // its place among the game's RAVs in the file, from 1: DELETE …/variations/{n}
	Plies []ply `json:"plies"`
}

func (s *Server) apiGetGame(w http.ResponseWriter, r *http.Request) {
	s.answerGame(w, r.PathValue("id"))
}

// answerGame sends game id's GET /api/games/{id} payload: the game as its file reads now, with its row.
func (s *Server) answerGame(w http.ResponseWriter, id string) {
	b, err := s.store.ReadGame(id)
	if err != nil {
		s.storeError(w, err)
		return
	}
	g, ok := s.parseGameFile(w, b)
	if !ok {
		return
	}
	row, ok := s.index.Get(id)
	if !ok {
		row = index.BuildRow(id, g)
	}
	writeJSON(w, http.StatusOK, s.gamePayload(id, g, row))
}

// parseGameFile is the first game of a game's text, or false once it has answered why there's none (422).
func (s *Server) parseGameFile(w http.ResponseWriter, b []byte) (*pgn.Game, bool) {
	g, err := parseFirst(b)
	if err != nil {
		s.fail(w, http.StatusUnprocessableEntity, err)
		return nil, false
	}
	return g, true
}

// gamePayload is game id's GET /api/games/{id} payload from its parsed PGN g and its row: for a library game, and
// for a game a search found (GET /api/search/games/{id}).
func (s *Server) gamePayload(id string, g *pgn.Game, row index.Row) game {
	index.Mark(&row, s.store.Settings().Names)
	out := game{
		ID: id, Headers: map[string]string{}, Tags: [][2]string{},
		Start: g.Start, Comment: g.Comment, Result: g.Result, Source: row.Source,
		Plies: make([]ply, len(g.Plies)), Variations: []variation{}, Row: row,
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
		out.Plies[i] = makePly(i+1, p, inBook, out.Opening)
	}
	// A variation continues the mainline's book and opening from the ply it leaves from.
	for _, v := range g.Variations {
		inBook, opening := true, (*openings.Opening)(nil)
		if v.At > 0 {
			inBook, opening = out.Plies[v.At-1].Book, out.Plies[v.At-1].Opening
		}
		vp := variation{At: v.At, N: v.N, Plies: make([]ply, len(v.Plies))}
		for i, p := range v.Plies {
			o, named, book := openings.LookupKey(p.Key)
			inBook = inBook && book
			if named {
				opening = &o
			}
			vp.Plies[i] = makePly(v.At+i+1, p, inBook, opening)
		}
		out.Variations = append(out.Variations, vp)
	}
	out.Analysis, out.AnalysisStale = s.gameAnalysis(id, g)
	if row.Source != "lichess" && row.Source != "chesscom" && g.Annotated() {
		if t, err := pgn.TreeOf(g); err == nil {
			out.Tree = &gameTree{Comment: t.Comment, Moves: gameNodes(t.Moves)}
		}
	}
	return out
}

// makePly is one ply of the payload, mainline or in a variation: n is its half-move number from the game's start.
func makePly(n int, p pgn.Ply, book bool, opening *openings.Opening) ply {
	out := ply{Ply: n, SAN: p.SAN, UCI: p.UCI, FEN: p.FEN, Clock: p.Clock, Comment: p.Comment, Book: book, Opening: opening}
	if p.Eval != "" {
		e := p.Eval
		out.Eval = &e
	}
	return out
}

func (s *Server) apiDeleteGame(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := store.CheckID(id); err != nil {
		s.storeError(w, err)
		return
	}
	accounts, err := s.liveAccounts()
	if err != nil {
		s.storeError(w, err)
		return
	}
	if p, ok := accounts[s.accountOf(id)]; ok {
		s.fail(w, http.StatusConflict, errSyncedGame.With("name", p.Name, "site", store.SiteName(p.Site)))
		return
	}
	trash, err := s.deleteGame(id)
	if err != nil {
		s.storeError(w, err)
		return
	}
	if err := s.store.GamesDeleted([]string{id}); err != nil {
		s.storeError(w, err)
		return
	}
	if err := s.index.LoadMeta(); err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"trash": trash})
}

// deleteGame moves game id to the trash (its trash key is returned), and stops its analysis and drops it from the
// index. Its metadata in library.json is the caller's (store.GamesDeleted, once for many games).
func (s *Server) deleteGame(id string) (string, error) {
	key, err := s.store.DeleteGame(id)
	if err != nil {
		return "", err
	}
	s.queue.Cancel(id) // a pass that ends anyway can't save: the store refuses an analysis without its game
	s.index.Forget(id)
	return key, nil
}

var errSyncedGame = msg.New("server.games.synced",
	"{name}'s games are synced from {site}: remove {name} from Live sync on the Explorer tab first, then their games can be deleted.")

// liveAccounts are the players in Live sync, by their games' account (index.Row.Account: "lichess:z_sl"). Their
// games can't be deleted: the next sync would bring them back.
func (s *Server) liveAccounts() (map[string]store.Player, error) {
	players, err := s.store.Players()
	if err != nil {
		return nil, err
	}
	out := make(map[string]store.Player, len(players))
	for _, p := range players {
		out[p.Site+":"+strings.ToLower(p.Name)] = p
	}
	return out, nil
}

// accountOf is game id's account (index.Row.Account), from the index, or from its file when the index hasn't got
// it yet; "" for none, or no such game.
func (s *Server) accountOf(id string) string {
	if row, ok := s.index.Get(id); ok {
		return row.Account
	}
	b, err := s.store.ReadGame(id)
	if err != nil {
		return ""
	}
	if games, _ := pgn.ParseHeaders(string(b)); len(games) > 0 {
		return index.BuildRow(id, games[0]).Account
	}
	return ""
}

// maxIDs is how many game ids one call of the routes that take many accepts; maxIDsBody is room for them.
const (
	maxIDs     = 100000
	maxIDsBody = 8 << 20
)

var (
	errIDs        = msg.New("server.games.ids", "Give from 1 to {max} game ids.").With("max", maxIDs)
	errWantIDs    = errExpected.With("example", `{"ids": ["li-abcdEFGH"]}`)
	errWantFavour = errExpected.With("example", `{"ids": ["li-abcdEFGH"], "favourite": true}`)
)

// readIDs reads a body with a list of game ids into v, whose ids are got with ids, or answers why it can't (false).
func (s *Server) readIDs(w http.ResponseWriter, r *http.Request, v any, ids func() []string, want error) bool {
	if err := decodeBodyLimit(w, r, v, maxIDsBody); err != nil {
		s.bodyError(w, err, want)
		return false
	}
	if n := len(ids()); n == 0 || n > maxIDs {
		s.fail(w, http.StatusBadRequest, errIDs)
		return false
	}
	return true
}

// known are the ids among ids that are games in the library, each once.
func (s *Server) known(ids []string) []string {
	var out []string
	seen := map[string]bool{}
	for _, id := range ids {
		if seen[id] || !store.ValidID(id) {
			continue
		}
		seen[id] = true
		if _, ok := s.index.Get(id); ok {
			out = append(out, id)
		} else if _, err := s.store.StatGame(id); err == nil {
			out = append(out, id)
		}
	}
	return out
}

// apiDeleteGames deletes many games at once (the library's selection), as DELETE /api/games/{id} does each, but
// keeps the games of accounts in Live sync, and says whose they are. Unknown ids are passed over.
func (s *Server) apiDeleteGames(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDs []string `json:"ids"`
	}
	if !s.readIDs(w, r, &body, func() []string { return body.IDs }, errWantIDs) {
		return
	}
	accounts, err := s.liveAccounts()
	if err != nil {
		s.storeError(w, err)
		return
	}
	type account struct {
		Site string `json:"site"`
		Name string `json:"name"`
	}
	keeping := map[string]bool{}
	deleted, trash := []string{}, []string{}
	kept := 0
	var failed error
	for _, id := range s.known(body.IDs) {
		if a := s.accountOf(id); accounts[a].Name != "" {
			keeping[a] = true
			kept++
			continue
		}
		key, err := s.deleteGame(id)
		if errors.Is(err, store.ErrNotFound) {
			continue // gone meanwhile
		} else if err != nil {
			failed = err
			break
		}
		deleted = append(deleted, id)
		trash = append(trash, key)
	}
	if err := s.store.GamesDeleted(deleted); err != nil && failed == nil {
		failed = err
	}
	if err := s.index.LoadMeta(); err != nil && failed == nil {
		failed = err
	}
	if failed != nil {
		s.storeError(w, failed)
		return
	}
	out := []account{}
	players, err := s.store.Players()
	if err != nil {
		s.storeError(w, err)
		return
	}
	for _, p := range players { // in the list's order and spelling
		if keeping[p.Site+":"+strings.ToLower(p.Name)] {
			out = append(out, account{p.Site, p.Name})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": len(deleted), "kept": kept, "accounts": out, "trash": trash})
}

// apiFavourite marks games favourite, or not. Unknown ids are passed over; changed counts the games whose mark
// changed.
func (s *Server) apiFavourite(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDs       []string `json:"ids"`
		Favourite *bool    `json:"favourite"`
	}
	if !s.readIDs(w, r, &body, func() []string { return body.IDs }, errWantFavour) {
		return
	}
	if body.Favourite == nil {
		s.fail(w, http.StatusBadRequest, errWantFavour)
		return
	}
	on := *body.Favourite
	favs, err := s.store.Favourites()
	if err != nil {
		s.storeError(w, err)
		return
	}
	var change []string
	for _, id := range s.known(body.IDs) {
		if favs[id] != on {
			change = append(change, id)
		}
	}
	if len(change) > 0 {
		if err := s.store.SetFavourite(change, on); err != nil {
			s.storeError(w, err)
			return
		}
		if err := s.index.LoadMeta(); err != nil {
			s.storeError(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]int{"changed": len(change)})
}

// apiLibraryIDs is every game matching the library's filters, in its sort, for "select all"; synced is how many
// of them can't be deleted (their account is in Live sync).
func (s *Server) apiLibraryIDs(w http.ResponseWriter, r *http.Request) {
	q, err := index.ParseQuery(r.URL.Query())
	if err != nil {
		s.fail(w, http.StatusBadRequest, err)
		return
	}
	q.Names = s.store.Settings().Names
	rows := s.index.Match(q)
	ids := make([]string, len(rows))
	synced := 0
	for i, row := range rows {
		ids[i] = row.ID
		if row.Synced {
			synced++
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ids": ids, "synced": synced})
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
