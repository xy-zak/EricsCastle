package pgn

import (
	"strconv"
	"strings"

	"github.com/corentings/chess/v2"

	"ericscastle/internal/msg"
)

// Tree is one game read as a tree of moves: the mainline and every variation
// to any depth, each move replayed from the start position, with the
// comments, annotation glyphs and shapes the text carries. Parse reads the
// same games as a mainline only.
type Tree struct {
	Number   int     // as Game.Number
	Line     int     // as Game.Line
	Tags     Tags    // in file order
	Start    string  // the start position's FEN, as Game.Start
	Comment  string  // the comment before the first move, paragraphs kept
	Shapes   []Shape // the shapes in that comment
	Moves    []*Node // the alternatives for the first move; Moves[0] is the mainline
	Result   string  // as Game.Result
	Raw      string  // as Game.Raw
	Warnings []*Error
}

// Node is one move in a Tree. The position it is played from is its
// parent's FEN (the tree's Start for a first move).
type Node struct {
	SAN      string  `json:"san"`                // as the library writes it, without !? marks
	UCI      string  `json:"uci"`                // e.g. "e7e8q"
	FEN      string  `json:"fen"`                // the position after the move
	Key      string  `json:"key"`                // the same position as an EPD key (see Key): a note on the next move is filed under it
	Number   int     `json:"n"`                  // the full-move number of this move
	Black    bool    `json:"black,omitempty"`    // Black made this move
	NAGs     []int   `json:"nags,omitempty"`     // annotation glyphs: $n, and the marks !? ± … written as NAGs
	Before   string  `json:"before,omitempty"`   // the comment before the move, at the start of a variation
	Comment  string  `json:"comment,omitempty"`  // the comment after the move
	Shapes   []Shape `json:"shapes,omitempty"`   // from [%csl] and [%cal] in its comments
	Clock    *int64  `json:"clock,omitempty"`    // milliseconds left for the mover, from [%clk]
	Eval     string  `json:"eval,omitempty"`     // from [%eval], as Ply.Eval
	RAV      int     `json:"rav,omitempty"`      // the first move of a top-level variation: its place among the game's top-level RAVs (Variation.N), 0 otherwise
	Children []*Node `json:"children,omitempty"` // the moves that can follow: [0] the main continuation, then the variations in file order
}

// Shape is an arrow or a marked square drawn on the board, from a [%cal] or
// [%csl] command.
type Shape struct {
	From   string `json:"from"`         // "e2"
	To     string `json:"to,omitempty"` // "e4" for an arrow, "" for a marked square
	Colour string `json:"colour"`       // "green", "red", "yellow" or "blue"
}

// A variation that can't be read to its end is cut short: fragments, shown after the game and line (Error).
var (
	errVariationCut    = msg.New("server.pgn.variationCut", "the variation is cut short at {label}: {why}") // "12...: Qxh7 isn't a legal move here"
	errVariationNoMove = msg.New("server.pgn.variationNoMove", "a ( with no move before it to vary is skipped, with its moves")
)

// ParseTree reads every game in text as a tree of moves. Parse splits and
// checks the games, so a game Parse refuses is refused here with the same
// error. A variation that can't be replayed (an illegal or null move, or a
// ( before any move of its own) ends where it breaks, and the game's
// Warnings say so; the game and its other variations are still read.
func ParseTree(text string) ([]*Tree, []*Error) {
	games, errs := Parse(text)
	trees := make([]*Tree, 0, len(games))
	for _, g := range games {
		t, err := buildTree(g)
		if err != nil {
			errs = append(errs, err) // not expected: Parse has replayed the mainline already
			continue
		}
		trees = append(trees, t)
	}
	return trees, errs
}

// level is the line being read: the game itself, or one variation.
type level struct {
	parent *Node           // the node before the level's first move; nil at the start
	owner  *Node           // the node before cur (parent until cur is played)
	pos    *chess.Position // the position after cur; the level's start before its first move
	prev   *chess.Position // the position before cur
	cur    *Node           // the last move played here
	before string          // comments seen before the first move of a variation
	rav    int             // a top-level variation: its place among the game's top-level RAVs (Variation.N)
	shapes []Shape         // shapes in them
}

func buildTree(g *Game) (*Tree, *Error) {
	pos, err := Position(g.Start)
	if err != nil {
		return nil, &Error{Game: g.Number, Line: g.Line, Message: err.Error(), Err: err}
	}
	t := &Tree{Number: g.Number, Line: g.Line, Tags: g.Tags, Start: g.Start, Result: g.Result, Raw: g.Raw}
	levels := []*level{{pos: pos}}
	lex := newLexer(g.Raw)
	skip := 0 // inside a variation being skipped: the ( still to be closed
	ravs := 0 // the top-level RAVs begun so far, as Parse counts them

	// cut ends the variation being read here, and says why.
	cut := func(line int, label string, why error) {
		err := errVariationCut.With("label", label, "why", why)
		t.Warnings = append(t.Warnings, &Error{Game: g.Number, Line: line, Message: err.Error(), Err: err})
		skip = 1
	}

	for {
		tok := lex.next()
		if tok.kind == tEOF {
			break
		}
		if tok.kind == tTag || tok.kind == tError {
			continue
		}
		line := g.Line + tok.line - 1 // lines of Raw count from the game's first line
		if skip > 0 {
			switch tok.kind {
			case tOpen:
				skip++
			case tClose:
				if skip--; skip == 0 {
					levels = levels[:len(levels)-1]
				}
			}
			continue
		}
		l := levels[len(levels)-1]
		switch tok.kind {
		case tOpen:
			if l.cur == nil {
				levels = append(levels, &level{})
				if len(levels) > 2 { // inside a variation; Parse has refused a ( before the first move
					err := errVariationNoMove.With()
					t.Warnings = append(t.Warnings, &Error{Game: g.Number, Line: line, Message: err.Error(), Err: err})
				}
				skip = 1
				continue
			}
			nl := &level{parent: l.owner, owner: l.owner, pos: l.prev}
			if len(levels) == 1 {
				ravs++
				nl.rav = ravs
			}
			levels = append(levels, nl)
		case tClose:
			if len(levels) > 1 {
				levels = levels[:len(levels)-1]
			}
		case tComment:
			c := readComment(tok.val)
			switch {
			case l.cur != nil:
				l.cur.addNote(c)
			case len(levels) == 1:
				t.Comment = joinParagraphs(t.Comment, c.text)
				t.Shapes = append(t.Shapes, c.shapes...)
			default:
				l.before = joinParagraphs(l.before, c.text)
				l.shapes = append(l.shapes, c.shapes...)
			}
		case tNAG:
			if n, err := strconv.Atoi(tok.val); err == nil && l.cur != nil {
				l.cur.addNAG(n)
			}
		case tSymbol:
			s := tok.val
			if moveNumber.MatchString(s) {
				continue
			}
			if m := numberedMove.FindStringSubmatch(s); m != nil {
				s = m[1]
			}
			if len(levels) == 1 && isResult(s) {
				return t, nil // the game's result ends it, as in Parse
			}
			if isResult(s) {
				continue
			}
			if s == "--" || s == "Z0" {
				cut(line, moveLabel(l.pos), errNullMove.With())
				continue
			}
			if annotation.MatchString(s) {
				if n, ok := glyphNAG[s]; ok && l.cur != nil {
					l.cur.addNAG(n)
				}
				continue
			}
			if s == "e.p." || s == "ep" {
				continue
			}
			san := strings.TrimRight(s, "!?")
			m, err := DecodeSAN(l.pos, san)
			if err != nil {
				if len(levels) == 1 {
					return nil, &Error{Game: g.Number, Line: line, Message: err.Error(), Err: err}
				}
				cut(line, moveLabel(l.pos), err)
				continue
			}
			n := t.play(l, m)
			if nag, ok := glyphNAG[s[len(san):]]; ok {
				n.addNAG(nag)
			}
		}
	}
	return t, nil
}

// play adds m, a legal move at the end of l, to the tree, or finds it when
// the node's parent already has it as a child, and moves l on to it.
func (t *Tree) play(l *level, m *chess.Move) *Node {
	siblings, owner := &t.Moves, l.parent
	if l.cur != nil {
		siblings, owner = &l.cur.Children, l.cur
	} else if l.parent != nil {
		siblings = &l.parent.Children
	}
	before := l.pos
	after := before.Update(m)
	uci := UCI(m)
	var n *Node
	for _, s := range *siblings {
		if s.UCI == uci {
			n = s
			break
		}
	}
	if n == nil {
		number, black := moveCount(before)
		n = &Node{SAN: SAN(before, m), UCI: uci, FEN: FEN(after), Key: Key(after), Number: number, Black: black}
		if l.cur == nil {
			n.RAV = l.rav // a variation repeating a move already there keeps that move's (0 on the mainline)
		}
		*siblings = append(*siblings, n)
	}
	if l.cur == nil && (l.before != "" || len(l.shapes) > 0) {
		n.Before = joinParagraphs(n.Before, l.before)
		n.Shapes = append(n.Shapes, l.shapes...)
	}
	l.owner, l.prev, l.pos, l.cur = owner, before, after, n
	return n
}

// moveCount is the full-move number of the move about to be played in pos,
// and whether Black plays it.
func moveCount(pos *chess.Position) (int, bool) {
	f := strings.Fields(pos.String())
	n, _ := strconv.Atoi(f[5])
	return n, f[1] == "b"
}

// moveLabel numbers the move about to be played in pos: "12." or "12...".
func moveLabel(pos *chess.Position) string {
	n, black := moveCount(pos)
	if black {
		return strconv.Itoa(n) + "..."
	}
	return strconv.Itoa(n) + "."
}

func (n *Node) addNAG(nag int) {
	for _, have := range n.NAGs {
		if have == nag {
			return
		}
	}
	n.NAGs = append(n.NAGs, nag)
}

// addNote takes the text, shapes, clock and evaluation of a comment that came
// after n's move into n.
func (n *Node) addNote(c note) {
	n.Comment = joinParagraphs(n.Comment, c.text)
	n.Shapes = append(n.Shapes, c.shapes...)
	if c.clock != nil {
		n.Clock = c.clock
	}
	if c.eval != "" {
		n.Eval = c.eval
	}
}

// glyphNAG maps the annotation marks to their NAG numbers.
var glyphNAG = map[string]int{
	"!": 1, "?": 2, "!!": 3, "??": 4, "!?": 5, "?!": 6, "□": 7, "=": 10, "∞": 13,
	"+=": 14, "⩲": 14, "+/=": 14, "=+": 15, "⩱": 15, "=/+": 15,
	"±": 16, "+/-": 16, "∓": 17, "-/+": 17, "+-": 18, "-+": 19,
}

// note is what a comment holds besides its text.
type note struct {
	text   string
	shapes []Shape
	clock  *int64
	eval   string
}

// readComment takes the [%…] commands out of a comment: [%clk] and [%eval]
// as parse.go reads them, [%csl] and [%cal] as shapes, any other dropped.
// What is left keeps its paragraphs and line breaks.
func readComment(text string) note {
	var c note
	for _, m := range command.FindAllStringSubmatch(text, -1) {
		arg := strings.TrimSpace(m[2])
		switch m[1] {
		case "clk":
			if ms, ok := parseClock(arg); ok {
				c.clock = &ms
			}
		case "eval":
			arg, _, _ = strings.Cut(arg, ",")
			arg = strings.TrimPrefix(arg, "+")
			if evalForm.MatchString(arg) {
				c.eval = arg
			}
		case "csl", "cal":
			c.shapes = append(c.shapes, readShapes(arg, m[1] == "cal")...)
		}
	}
	text = strings.ReplaceAll(command.ReplaceAllString(text, " "), "\r", "")
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		lines[i] = strings.Join(strings.Fields(line), " ")
	}
	text = strings.Join(lines, "\n")
	for strings.Contains(text, "\n\n\n") {
		text = strings.ReplaceAll(text, "\n\n\n", "\n\n")
	}
	c.text = strings.TrimSpace(text)
	return c
}

var shapeColours = map[byte]string{'G': "green", 'R': "red", 'Y': "yellow", 'B': "blue"}

// readShapes reads "Gd6,Re4" (marks) or "Ge2e4,Rd1d8" (arrows), leaving out
// any item that isn't one.
func readShapes(arg string, arrows bool) []Shape {
	var out []Shape
	for _, item := range strings.Split(arg, ",") {
		item = strings.TrimSpace(item)
		want := 3
		if arrows {
			want = 5
		}
		if len(item) != want {
			continue
		}
		colour, ok := shapeColours[item[0]]
		if !ok || !isSquare(item[1:3]) || arrows && !isSquare(item[3:5]) {
			continue
		}
		s := Shape{From: item[1:3], Colour: colour}
		if arrows {
			s.To = item[3:5]
		}
		out = append(out, s)
	}
	return out
}

func isSquare(s string) bool {
	return len(s) == 2 && s[0] >= 'a' && s[0] <= 'h' && s[1] >= '1' && s[1] <= '8'
}

// joinParagraphs puts b after a as a new paragraph; either may be empty.
func joinParagraphs(a, b string) string {
	switch {
	case a == "":
		return b
	case b == "":
		return a
	}
	return a + "\n\n" + b
}

// Paths name a node by the steps from the start position, as text of
// dot-separated tokens: a number n follows the first child n times, and vN
// takes child N (N ≥ 1) of the current node, or of Tree.Moves at the start.
// "24" is the 24th mainline move; "11.v1.4" is 11 mainline moves, the first
// variation's first move, then 4 more moves along it. The empty path is the
// start position. A variation's own first move is one step, so "v1.2" is its
// third move.
//
// Walk and PathOf give each node's canonical path: adjacent numbers merged,
// no 0 and no v0. At also takes a 0 (no steps).

// At finds the node a path leads to. The start position (the empty path) is
// a nil node and true; a path that is badly formed or leaves the tree is
// false.
func (t *Tree) At(path string) (*Node, bool) {
	if path == "" {
		return nil, true
	}
	var cur *Node
	kids := t.Moves
	for _, tok := range strings.Split(path, ".") {
		if tok != "" && tok[0] == 'v' {
			i, ok := stepCount(tok[1:])
			if !ok || i < 1 || i >= len(kids) {
				return nil, false
			}
			cur = kids[i]
			kids = cur.Children
			continue
		}
		n, ok := stepCount(tok)
		if !ok {
			return nil, false
		}
		for ; n > 0; n-- {
			if len(kids) == 0 {
				return nil, false
			}
			cur = kids[0]
			kids = cur.Children
		}
	}
	return cur, true
}

// ValidPath reports whether path is well formed: the empty path, or dot-separated tokens that are each a number or
// "v" and a number from 1. It says nothing of whether the path leads to a node (At does that, with a tree).
func ValidPath(path string) bool {
	if path == "" {
		return true
	}
	for _, tok := range strings.Split(path, ".") {
		if tok != "" && tok[0] == 'v' {
			if i, ok := stepCount(tok[1:]); !ok || i < 1 {
				return false
			}
		} else if _, ok := stepCount(tok); !ok {
			return false
		}
	}
	return true
}

// stepCount reads a token's digits, refusing anything else (a sign, a blank).
func stepCount(s string) (int, bool) {
	if s == "" || len(s) > 6 {
		return 0, false
	}
	n := 0
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, false
		}
		n = n*10 + int(s[i]-'0')
	}
	return n, true
}

// Walk calls fn for every node in file order (depth first, the main
// continuation before the variations), with the node's canonical path and
// its parent (nil for a first move).
func (t *Tree) Walk(fn func(path string, n *Node, parent *Node)) {
	walk(t.Moves, nil, "", 0, func(path string, n, parent *Node) bool {
		fn(path, n, parent)
		return true
	})
}

// PathOf is n's canonical path. It is false when n isn't in the tree; a nil
// n is the start position, the empty path.
func (t *Tree) PathOf(n *Node) (string, bool) {
	if n == nil {
		return "", true
	}
	var found string
	ok := !walk(t.Moves, nil, "", 0, func(path string, m, _ *Node) bool {
		if m == n {
			found = path
			return false
		}
		return true
	})
	return found, ok
}

// walk visits nodes, which are the children of parent, reached by the path
// prefix followed by run first-child steps. It stops, returning false, when
// fn does.
func walk(nodes []*Node, parent *Node, prefix string, run int, fn func(path string, n, parent *Node) bool) bool {
	for i, n := range nodes {
		p, r := prefix, run
		if i == 0 {
			r++
		} else {
			if run > 0 {
				p = joinPath(p, strconv.Itoa(run))
			}
			p, r = joinPath(p, "v"+strconv.Itoa(i)), 0
		}
		path := p
		if r > 0 {
			path = joinPath(p, strconv.Itoa(r))
		}
		if !fn(path, n, parent) || !walk(n.Children, n, p, r, fn) {
			return false
		}
	}
	return true
}

func joinPath(path, tok string) string {
	if path == "" {
		return tok
	}
	return path + "." + tok
}
