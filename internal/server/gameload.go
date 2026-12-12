package server

import (
	"net/http"

	"ericscastle/internal/analysis"
	"ericscastle/internal/index"
	"ericscastle/internal/openings"
	"ericscastle/internal/pgn"
)

// The game payload: the GET /api/games/{id} answer and the types it is made of.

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
