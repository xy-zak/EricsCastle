package study

import (
	"encoding/json"

	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
)

// TagView is one PGN tag, as the chapter's JSON gives the tags: an array in file order, so a repeated tag isn't lost.
type TagView struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// ChapterView is GET /api/studies/{id}/chapters/{n}: one chapter as a tree of moves.
type ChapterView struct {
	Number      int             `json:"number"`
	Name        string          `json:"name"`        // "" when the chapter has none
	Orientation string          `json:"orientation"` // "white" or "black"
	Start       string          `json:"start"`       // the start position's FEN
	StartKey    string          `json:"startKey"`    // the same as a position key: the key of a note on the start (uci "")
	Comment     string          `json:"comment"`     // before the first move, paragraphs kept
	Shapes      []pgn.Shape     `json:"shapes"`      // the shapes in that comment
	Moves       []*pgn.Node     `json:"moves"`       // the alternatives for the first move; [0] is the mainline (none: a bare position)
	Result      string          `json:"result"`
	Tags        []TagView       `json:"tags"`
	Warnings    []Problem       `json:"warnings"` // variations cut short, with the chapter's game number and the line in the file
	Notes       []Note          `json:"notes"`    // Eric's notes in this chapter, by the position and move they belong to (notes.go); [] when none
	Side        json.RawMessage `json:"side"`     // Eric's side of the study (studies/<id>.json) without its notes, or {}
}

func chapterView(info ChapterInfo, t *pgn.Tree, g *pgn.Game, side json.RawMessage, words msg.Words) ChapterView {
	v := ChapterView{
		Number: info.Number, Name: info.Name, Orientation: info.Orientation, Start: t.Start, Comment: t.Comment,
		Shapes: t.Shapes, Moves: t.Moves, Result: t.Result, Tags: make([]TagView, 0, len(t.Tags)),
		Warnings: []Problem{}, Notes: chapterNotes(side, info.Number), Side: withoutNotes(side),
	}
	if key, err := pgn.KeyFromFEN(t.Start); err == nil {
		v.StartKey = key
	}
	if v.Shapes == nil {
		v.Shapes = []pgn.Shape{}
	}
	if v.Moves == nil {
		v.Moves = []*pgn.Node{}
	}
	if v.Side == nil {
		v.Side = json.RawMessage(`{}`)
	}
	for _, tag := range t.Tags {
		v.Tags = append(v.Tags, TagView{tag.Name, tag.Value})
	}
	for _, w := range t.Warnings { // the tree was read from this game's text alone: its lines count from the game's first
		why := w.Err
		if why == nil {
			why = errPlain(w.Message)
		}
		v.Warnings = append(v.Warnings, Problem{Game: g.Number, Line: g.Line + w.Line - 1, Error: msg.Say(why, words)})
	}
	return v
}
