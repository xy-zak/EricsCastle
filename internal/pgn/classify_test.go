package pgn

import (
	"fmt"
	"testing"
)

func TestClassify(t *testing.T) {
	sym := func(s string) token { return token{kind: tSymbol, val: s} }
	for _, c := range []struct {
		tok  token
		want class
	}{
		{sym("12."), class{kind: clsNumber, text: "12."}},
		{sym("12..."), class{kind: clsNumber, text: "12..."}},
		{sym("..."), class{kind: clsNumber, text: "..."}},
		{sym("12"), class{kind: clsNumber, text: "12"}},
		{sym("1-0"), class{kind: clsResult, text: "1-0"}},
		{sym("½-½"), class{kind: clsResult, text: "½-½"}},
		{sym("*"), class{kind: clsResult, text: "*"}},
		{sym("12.1-0"), class{kind: clsResult, text: "1-0", numbered: true}},
		{sym("--"), class{kind: clsNull, text: "--"}},
		{sym("12.--"), class{kind: clsNull, text: "--", numbered: true}},
		{sym("Z0"), class{kind: clsNull, text: "Z0"}},
		{sym("e.p."), class{kind: clsEP, text: "e.p."}},
		{sym("ep"), class{kind: clsEP, text: "ep"}},
		{sym("!"), class{kind: clsGlyph, text: "!", nag: 1, isNAG: true}},
		{sym("?!"), class{kind: clsGlyph, text: "?!", nag: 6, isNAG: true}},
		{sym("+-"), class{kind: clsGlyph, text: "+-", nag: 18, isNAG: true}},
		{sym("±"), class{kind: clsGlyph, text: "±", nag: 16, isNAG: true}},
		{sym("+"), class{kind: clsGlyph, text: "+"}},
		{sym("!!!"), class{kind: clsGlyph, text: "!!!"}},
		{sym("12.!"), class{kind: clsGlyph, text: "!", nag: 1, isNAG: true, numbered: true}},
		{sym("Nf3"), class{kind: clsMove, text: "Nf3", san: "Nf3"}},
		{sym("Nf3!?"), class{kind: clsMove, text: "Nf3!?", san: "Nf3", nag: 5, isNAG: true}},
		{sym("12...Qxh7+??"), class{kind: clsMove, text: "Qxh7+??", san: "Qxh7+", nag: 4, isNAG: true, numbered: true}},
		{sym("e4!!!"), class{kind: clsMove, text: "e4!!!", san: "e4"}},
		{sym("O-O"), class{kind: clsMove, text: "O-O", san: "O-O"}},
		{sym("exd6e.p."), class{kind: clsMove, text: "exd6e.p.", san: "exd6e.p."}},
		{token{kind: tNAG, val: "18"}, class{kind: clsGlyph, text: "$18", nag: 18, isNAG: true}},
		{token{kind: tNAG, val: "0"}, class{kind: clsGlyph, text: "$0", nag: 0, isNAG: true}},
		{token{kind: tNAG, val: "99999999999999999999"}, class{kind: clsGlyph, text: "$99999999999999999999"}},
		{token{kind: tComment, val: "e4"}, class{}},
		{token{kind: tOpen}, class{}},
	} {
		if got := classify(c.tok); got != c.want {
			t.Errorf("classify(%+v) = %+v, want %+v", c.tok, got, c.want)
		}
	}
}

// treeShowsMore is what Annotated says of the text, said of the tree built from it: a NAG, a comment (after a move, or
// before the first move of a variation), or a variation of a variation.
func treeShowsMore(tr *Tree) bool {
	var walk func(nodes []*Node) bool
	walk = func(nodes []*Node) bool {
		for i, n := range nodes {
			// a later child is a variation; one that isn't a top-level variation's first move (RAV) is nested
			if i > 0 && n.RAV == 0 || n.Comment != "" || n.Before != "" || len(n.NAGs) > 0 || walk(n.Children) {
				return true
			}
		}
		return false
	}
	return walk(tr.Moves)
}

// The same movetext through both paths: Game.Annotated, which reads the tokens, and the tree builder, which replays
// them, must agree on whether the game holds anything the move list can't show, whatever token comes where.
func TestAnnotatedAgreesWithTree(t *testing.T) {
	tokens := []string{
		"12.", "12...", "...", "3", "1-0", "0-1", "1/2-1/2", "½-½", "*", "12.1-0", "--", "12.--", "Z0", "e.p.", "ep",
		"!", "?", "!!", "??", "!?", "?!", "□", "=", "∞", "+=", "=+", "±", "∓", "+-", "-+", "+/-", "+", "-", "!!!", "12.!",
		"$0", "$1", "$18", "$99999999999999999999",
		"Nf3", "Nf3!", "Nf3?!", "Nf3!!!", "Nf3+", "12.Nf3", "12.Nf3!?", "Nf3e.p.", "Nc3", "Nc3??", "O-O", "Ke2", "Ke2+!",
		"{a comment}", "{[%clk 0:01:00]}", "(", "(2. d4)", "(2. d4 (2. c4))",
	}
	contexts := []struct{ name, before, after string }{
		{"before the first move", "", " 1. e4 e5 *"},
		{"on the mainline", "1. e4 e5 ", " 2. Nf3 Nc6 *"},
		{"at the end", "1. e4 e5 2. Nf3 ", " *"},
		{"at the start of a variation", "1. e4 e5 (", " 1... c5 2. Nf3) 2. Nf3 *"},
		{"in a variation", "1. e4 e5 (1... c5 ", " 2. Nf3) 2. Nf3 *"},
		{"at the end of a variation", "1. e4 e5 (1... c5 2. Nf3 ", ") 2. Nf3 *"},
		{"in a variation with a NAG after", "1. e4 e5 (1... c5 ", " $1 2. Nf3) *"},
		{"in a variation with a nested one after", "1. e4 e5 (1... c5 ", " (1... e6) 2. Nf3) *"},
	}
	checked := 0
	for _, ctx := range contexts {
		for _, tok := range tokens {
			text := "[Event \"x\"]\n\n" + ctx.before + tok + ctx.after + "\n"
			games, errs := Parse(text)
			if len(errs) > 0 || len(games) != 1 {
				continue // not a game: a null move on the mainline, an illegal move, an unclosed bracket
			}
			g := games[0]
			tr, err := TreeOf(g)
			if err != nil {
				t.Errorf("%s, %q: %v", ctx.name, tok, err)
				continue
			}
			if len(tr.Warnings) > 0 && classify(token{kind: tSymbol, val: tok}).kind != clsNull {
				continue // a variation the tree cut at an illegal move: Annotated reads text and can't know
			}
			checked++
			want := treeShowsMore(tr)
			if got := g.Annotated(); got != want {
				t.Errorf("%s, %q: Annotated = %v, but the tree says %v\n%s", ctx.name, tok, got, want, g.Raw)
			}
			// and the plain parser's mainline is the tree's
			var line []string
			for n := tr.Moves; len(n) > 0; n = n[0].Children {
				line = append(line, n[0].SAN)
			}
			var plies []string
			for _, p := range g.Plies {
				plies = append(plies, p.SAN)
			}
			if fmt.Sprint(line) != fmt.Sprint(plies) {
				t.Errorf("%s, %q: Parse's mainline %v, the tree's %v", ctx.name, tok, plies, line)
			}
		}
	}
	if checked < 150 {
		t.Errorf("only %d token placements were checked: the lists no longer produce games", checked)
	}
}

// Where the two readers once disagreed, and the side kept (the tree's, for all but the last).
func TestAnnotatedAndTreeDisagreementsSettled(t *testing.T) {
	for _, c := range []struct {
		name, text string
		want       bool
		nags       int // the NAGs the tree has on its first move
	}{
		{"a glyph before the first move has no move to stand on", `! 1. e4 e5 *`, false, 0},
		{"a NAG before the first move has no move to stand on", `$1 1. e4 e5 *`, false, 0},
		{"a glyph at the start of a variation has no move to stand on", `1. e4 e5 (1... ! c5) *`, false, 0},
		{"a NAG at the start of a variation has no move to stand on", `1. e4 e5 ($1 1... c5) *`, false, 0},
		{"a NAG too big for a number is no NAG", `1. e4 $99999999999999999999 e5 *`, false, 0},
		{"a glyph after a move stands on it", `1. e4 ! e5 *`, true, 1},
		{"a NAG after a move stands on it", `1. e4 $4 e5 *`, true, 1},
		{"a mark with no NAG is nothing", `1. e4 + e5 *`, false, 0},
		{"a NAG after a null move in a variation is in the cut part", `1. e4 e5 (1... c5 -- $1 2. Nf3) *`, false, 0},
		{"a variation after a null move in a variation is in the cut part", `1. e4 e5 (1... c5 -- (1... e6) 2. Nf3) *`, false, 0},
		{"a null move in Z0's form cuts the same", `1. e4 e5 (1... c5 Z0 $1) *`, false, 0},
		{"a NAG before a null move in a variation is kept", `1. e4 e5 (1... c5 $1 -- 2. Nf3) *`, true, 0},
	} {
		games, errs := Parse("[Event \"x\"]\n\n" + c.text + "\n")
		if len(errs) > 0 || len(games) != 1 {
			t.Fatalf("%s: %v %v", c.name, games, errs)
		}
		tr, err := TreeOf(games[0])
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if got := games[0].Annotated(); got != c.want {
			t.Errorf("%s: Annotated = %v, want %v", c.name, got, c.want)
		}
		if got := treeShowsMore(tr); got != c.want {
			t.Errorf("%s: the tree shows more = %v, want %v", c.name, got, c.want)
		}
		if got := len(tr.Moves[0].NAGs); got != c.nags {
			t.Errorf("%s: the first move's NAGs = %v, want %d", c.name, tr.Moves[0].NAGs, c.nags)
		}
	}
}

// A move number glued to a result isn't one for the plain parser: it is read as a move and refused, as it always was.
func TestParseRefusesNumberedResult(t *testing.T) {
	if games, errs := Parse("[Event \"x\"]\n\n1. e4 e5 2.1-0\n"); len(errs) != 1 || len(games) != 0 {
		t.Errorf("games %v, errors %v", games, errs)
	}
}
