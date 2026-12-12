package pgn

import (
	"regexp"
	"strconv"
	"strings"
)

// classify is the one place that says what a movetext token is. The parser (parse.go), the tree builder (tree.go) and
// Game.Annotated (annotated.go) each walk the text their own way, but all three ask this, so a game that Annotated says
// needs a tree is read by the tree as Annotated read it.

// A token's class.
type clsKind int

const (
	clsOther  clsKind = iota // not movetext: a comment, a bracket, a tag, an error
	clsNumber                // a move number on its own: 12. or 12... or 12
	clsResult                // 1-0, 0-1, 1/2-1/2, ½-½ or *
	clsNull                  // a null move: -- or Z0
	clsEP                    // "e.p." or "ep" on its own: the capture before it is already the move
	clsGlyph                 // a $n NAG, or a mark standing alone: ! ?! +- = …
	clsMove                  // a move in SAN, with or without a mark after it (Nf3!?)
)

type class struct {
	kind     clsKind
	text     string // a symbol: the token without its move number ("12.Nf3!" is "Nf3!")
	numbered bool   // a symbol that began with a move number: "12.Nf3"
	san      string // a move: the text without its trailing ! and ?
	nag      int    // a glyph, or a move's trailing mark, as a NAG number: valid when isNAG
	isNAG    bool   // false for a glyph that has no NAG number ("+", "-", a number too big) and a move with no mark
}

var (
	moveNumber   = regexp.MustCompile(`^\d*\.+$|^\d+$`)
	numberedMove = regexp.MustCompile(`^\d+\.+(.+)$`)
	annotation   = regexp.MustCompile(`^[!?+\-=/∞±∓⩲⩱□]+$`)
)

func isResult(s string) bool {
	switch s {
	case "1-0", "0-1", "1/2-1/2", "½-½", "*":
		return true
	}
	return false
}

// GlyphNAG is the NAG number of an annotation mark ("!", "?!", "⩲", "+/-"), and whether it has one.
func GlyphNAG(mark string) (int, bool) {
	n, ok := glyphNAG[mark]
	return n, ok
}

// glyphNAG maps the annotation marks to their NAG numbers.
var glyphNAG = map[string]int{
	"!": 1, "?": 2, "!!": 3, "??": 4, "!?": 5, "?!": 6, "□": 7, "=": 10, "∞": 13,
	"+=": 14, "⩲": 14, "+/=": 14, "=+": 15, "⩱": 15, "=/+": 15,
	"±": 16, "+/-": 16, "∓": 17, "-/+": 17, "+-": 18, "-+": 19,
}

// classify says what tok is. The order of the rules is the format's: a bare number, then a number in front of the
// rest is set aside, then a result, a null move, a mark, "e.p.", and last a move.
func classify(tok token) class {
	switch tok.kind {
	case tNAG:
		n, err := strconv.Atoi(tok.val)
		if err != nil {
			return class{kind: clsGlyph, text: "$" + tok.val} // too big for a number: no NAG
		}
		return class{kind: clsGlyph, text: "$" + tok.val, nag: n, isNAG: true}
	case tSymbol:
	default:
		return class{}
	}
	s := tok.val
	if moveNumber.MatchString(s) {
		return class{kind: clsNumber, text: s}
	}
	c := class{}
	if m := numberedMove.FindStringSubmatch(s); m != nil {
		s, c.numbered = m[1], true
	}
	c.text = s
	switch {
	case isResult(s):
		c.kind = clsResult
	case s == "--" || s == "Z0":
		c.kind = clsNull
	case annotation.MatchString(s):
		c.kind = clsGlyph
		c.nag, c.isNAG = glyphNAG[s]
	case s == "e.p." || s == "ep":
		c.kind = clsEP
	default:
		c.kind = clsMove
		c.san = strings.TrimRight(s, "!?")
		c.nag, c.isNAG = glyphNAG[s[len(c.san):]]
	}
	return c
}
