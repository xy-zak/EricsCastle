package pgn

import (
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// treesOK reads text as trees, refusing any error or warning.
func treesOK(t *testing.T, text string) []*Tree {
	t.Helper()
	trees, errs := ParseTree(text)
	for _, e := range errs {
		t.Errorf("unexpected error: %v", e)
	}
	for _, tr := range trees {
		for _, w := range tr.Warnings {
			t.Errorf("unexpected warning: %v", w)
		}
	}
	return trees
}

func treeOK(t *testing.T, text string) *Tree {
	t.Helper()
	trees := treesOK(t, text)
	if len(trees) != 1 {
		t.Fatalf("got %d trees, want 1", len(trees))
	}
	return trees[0]
}

// outline writes a list of alternative moves the way PGN does: the first
// move, its variations in brackets, then what follows the first move.
func outline(kids []*Node) string {
	var parts []string
	for len(kids) > 0 {
		parts = append(parts, kids[0].SAN)
		for _, v := range kids[1:] {
			parts = append(parts, "("+outline([]*Node{v})+")")
		}
		kids = kids[0].Children
	}
	return strings.Join(parts, " ")
}

func nodeCount(kids []*Node) int {
	n := len(kids)
	for _, k := range kids {
		n += nodeCount(k.Children)
	}
	return n
}

func TestTreeMainlineEqualsParse(t *testing.T) {
	for _, name := range []string{"lichess.pgn", "rav.pgn", "study.pgn"} {
		t.Run(name, func(t *testing.T) {
			text := readFixture(t, name)
			games := parseOK(t, text)
			trees := treesOK(t, text)
			if len(trees) != len(games) {
				t.Fatalf("got %d trees for %d games", len(trees), len(games))
			}
			for i, g := range games {
				tr := trees[i]
				if tr.Number != g.Number || tr.Line != g.Line || tr.Start != g.Start || tr.Result != g.Result || tr.Raw != g.Raw || !reflect.DeepEqual(tr.Tags, g.Tags) {
					t.Errorf("game %d: header differs: %d %d %s %s", g.Number, tr.Number, tr.Line, tr.Start, tr.Result)
				}
				kids := tr.Moves
				for j, p := range g.Plies {
					if len(kids) == 0 {
						t.Fatalf("game %d: the tree's mainline stops after %d of %d moves", g.Number, j, len(g.Plies))
					}
					n := kids[0]
					if n.SAN != p.SAN || n.UCI != p.UCI || n.FEN != p.FEN || n.Key != p.Key || n.Eval != p.Eval || !reflect.DeepEqual(n.Clock, p.Clock) {
						t.Errorf("game %d, ply %d: tree %+v, Parse %+v", g.Number, j+1, n, p)
					}
					if n.Comment == "" && p.Comment != "" || n.Comment != "" && p.Comment == "" {
						t.Errorf("game %d, ply %d: comment %q against %q", g.Number, j+1, n.Comment, p.Comment)
					}
					kids = n.Children
				}
				if len(kids) != 0 {
					t.Errorf("game %d: the tree's mainline goes on past Parse's", g.Number)
				}
			}
		})
	}
}

func TestTreeVariations(t *testing.T) {
	cases := []struct {
		name, text, want string
	}{
		{"no variations", "1. e4 e5 2. Nf3 *", "e4 e5 Nf3"},
		{"one level", "1. e4 e5 2. Nf3 (2. Bc4) Nc6 *", "e4 e5 Nf3 (Bc4) Nc6"},
		{"several levels deep",
			"1. e4 e5 2. Nf3 (2. Bc4 Nf6 (2... Nc6 3. Nf3 (3. d3) Bc5) 3. d3) 2... Nc6 *",
			"e4 e5 Nf3 (Bc4 Nf6 (Nc6 Nf3 (d3) Bc5) d3) Nc6"},
		{"four levels",
			"1. e4 (1. d4 d5 (1... Nf6 2. c4 (2. Nf3 e6 (2... g6 3. g3 (3. Bf4))))) e5 *",
			"e4 (d4 d5 (Nf6 c4 (Nf3 e6 (g6 g3 (Bf4))))) e5"},
		{"alternatives to the first move", "1. e4 (1. d4 d5) (1. c4) e5 *", "e4 (d4 d5) (c4) e5"},
		{"a variation at the end", "1. e4 e5 2. Nf3 (2. f4) *", "e4 e5 Nf3 (f4)"},
		{"two variations on one move", "1. e4 e5 (1... c5) (1... e6 2. d4) 2. Nf3 *", "e4 e5 (c5) (e6 d4) Nf3"},
		{"a variation after a variation", "1. e4 e5 2. Nf3 (2. f4 exf4) (2. Bc4 Nf6) Nc6 *", "e4 e5 Nf3 (f4 exf4) (Bc4 Nf6) Nc6"},
		{"a variation repeating the mainline move", "1. e4 e5 (1... e5 2. Nf3 (2. Bc4)) 2. Nf3 Nc6 *", "e4 e5 Nf3 (Bc4) Nc6"},
		{"a repeated first move", "1. e4 (1. e4 e5 (1... c5)) e5 2. Nf3 *", "e4 e5 (c5) Nf3"},
		{"a variation with the same moves twice", "1. e4 e5 (1... c5 2. Nf3) (1... c5 2. c3) *", "e4 e5 (c5 Nf3 (c3))"},
		{"empty parentheses", "1. e4 () e5 *", "e4 e5"},
		{"move numbers as written", "1.e4 e5 2.Nf3 (2.Bc4 Nf6 3.d3) 2...Nc6 *", "e4 e5 Nf3 (Bc4 Nf6 d3) Nc6"},
		{"e.p. and a result in a variation", "1. e4 a6 2. e5 d5 3. exd6 e.p. (3. Nf3 1-0) *", "e4 a6 e5 d5 exd6 (Nf3)"},
		{"annotations don't make moves", "1. e4 ! e5 ?! (1... c5 $1) 2. Nf3 =+ *", "e4 e5 (c5) Nf3"},
		{"castling", "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. O-O (4. d3) Nf6 5. d3 (5. h3 O-O) *", "e4 e5 Nf3 Nc6 Bc4 Bc5 O-O (d3) Nf6 d3 (h3 O-O)"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			tr := treeOK(t, c.text)
			if got := outline(tr.Moves); got != c.want {
				t.Errorf("tree = %s\nwant   %s", got, c.want)
			}
			var dup func([]*Node)
			dup = func(kids []*Node) {
				seen := map[string]bool{}
				for _, k := range kids {
					if seen[k.UCI] {
						t.Errorf("two children play %s", k.UCI)
					}
					seen[k.UCI] = true
					dup(k.Children)
				}
			}
			dup(tr.Moves)
		})
	}
}

func TestTreeVariationPositions(t *testing.T) {
	tr := treeOK(t, "1. e4 e5 (1... c5 2. Nf3 d6) 2. Nf3 *")
	e4 := tr.Moves[0]
	if len(e4.Children) != 2 {
		t.Fatalf("e4 has %d children", len(e4.Children))
	}
	c5 := e4.Children[1]
	if c5.SAN != "c5" || c5.UCI != "c7c5" || c5.FEN != "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2" {
		t.Errorf("c5 = %+v", c5)
	}
	if want, _ := KeyFromFEN(c5.FEN); c5.Key != want {
		t.Errorf("c5 key = %s, want %s", c5.Key, want)
	}
	if d6 := c5.Children[0].Children[0]; d6.SAN != "d6" || d6.FEN != "rnbqkbnr/pp2pppp/3p4/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3" {
		t.Errorf("d6 = %+v", d6)
	}
}

func TestTreeComments(t *testing.T) {
	tr := treeOK(t, "{Game note.} 1. e4 {After e4.} {Again.} e5 ; line comment\n"+
		"2. Nf3 ( {Start of the variation.} 2. Bc4 {After Bc4.} Nf6 { [%clk 0:01:00] } ) ( {a} {b} 2. d4 ) *")
	if tr.Comment != "Game note." {
		t.Errorf("game comment = %q", tr.Comment)
	}
	e4 := tr.Moves[0]
	if e4.Comment != "After e4.\n\nAgain." || e4.Before != "" {
		t.Errorf("e4: %+v", e4)
	}
	e5 := e4.Children[0]
	if e5.Comment != "line comment" {
		t.Errorf("e5 comment = %q", e5.Comment)
	}
	nf3 := e5.Children[0]
	bc4, d4 := e5.Children[1], e5.Children[2]
	if nf3.SAN != "Nf3" || nf3.Comment != "" || nf3.Before != "" {
		t.Errorf("Nf3: %+v", nf3)
	}
	if bc4.SAN != "Bc4" || bc4.Before != "Start of the variation." || bc4.Comment != "After Bc4." {
		t.Errorf("Bc4: %+v", bc4)
	}
	if nf6 := bc4.Children[0]; nf6.Comment != "" || nf6.Clock == nil || *nf6.Clock != 60000 {
		t.Errorf("Nf6: %+v", nf6)
	}
	if d4.SAN != "d4" || d4.Before != "a\n\nb" {
		t.Errorf("d4: %+v", d4)
	}
}

func TestTreeCommentParagraphs(t *testing.T) {
	cases := []struct{ name, comment, want string }{
		{"paragraphs", "Para one.\n\nPara two.", "Para one.\n\nPara two."},
		{"line breaks stay", "Line one\nline two.\nLine three.", "Line one\nline two.\nLine three."},
		{"blank lines collapse to one", "One.\n\n\n\n\nTwo.", "One.\n\nTwo."},
		{"spaces and tabs inside a line", "A   lot\t of \t space.", "A lot of space."},
		{"lines are trimmed", "  One.  \n   Two.   ", "One.\nTwo."},
		{"whitespace-only lines are blank", "One.\n \t \n  \nTwo.", "One.\n\nTwo."},
		{"the whole is trimmed", "\n\n  Text.  \n\n", "Text."},
		{"commands go", "Before [%clk 0:00:10] after [%emt 0:00:02] [%foo bar] end.", "Before after end."},
		{"only commands", "[%clk 0:00:10] [%eval 1.0]", ""},
	}
	for _, c := range cases {
		for _, ending := range []string{"\n", "\r\n"} {
			t.Run(c.name, func(t *testing.T) {
				comment := strings.ReplaceAll(c.comment, "\n", ending)
				tr := treeOK(t, "1. e4 {"+comment+"} e5 *")
				if got := tr.Moves[0].Comment; got != c.want {
					t.Errorf("comment = %q, want %q", got, c.want)
				}
			})
		}
	}
	tr := treeOK(t, "{ First paragraph.\n\nSecond. [%csl Ge4] } { Another. } 1. e4 *")
	if tr.Comment != "First paragraph.\n\nSecond.\n\nAnother." {
		t.Errorf("game comment = %q", tr.Comment)
	}
}

func TestTreeMergedVariationComments(t *testing.T) {
	tr := treeOK(t, "1. e4 e5 (1... e5 {from the variation} $1) {from the mainline} *")
	e5 := tr.Moves[0].Children[0]
	if len(tr.Moves[0].Children) != 1 || e5.Comment != "from the variation\n\nfrom the mainline" || !slices.Equal(e5.NAGs, []int{1}) {
		t.Errorf("e5 = %+v", e5)
	}
	tr = treeOK(t, "1. e4 ({before} 1. e4 {x}) e5 *")
	if e4 := tr.Moves[0]; len(tr.Moves) != 1 || e4.Before != "before" || e4.Comment != "x" {
		t.Errorf("e4 = %+v", e4)
	}
	tr = treeOK(t, "1. e4 (1. e4 {x}) e5 {y} *")
	if e4 := tr.Moves[0]; e4.Comment != "x" || e4.Children[0].Comment != "y" {
		t.Errorf("e4 = %+v", e4)
	}
}

func TestTreeNAGs(t *testing.T) {
	tr := treeOK(t, "1. e4 $1 e5!? $5 2. Nf3 ! ?! $6 Nc6 ± +- $16 3. Bb5 $1 $1 a6 *")
	var got [][]int
	for kids := tr.Moves; len(kids) > 0; kids = kids[0].Children {
		got = append(got, kids[0].NAGs)
	}
	want := [][]int{{1}, {5}, {1, 6}, {16, 18}, {1}, nil}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("NAGs = %v, want %v", got, want)
	}
	if tr.Moves[0].Children[0].SAN != "e5" {
		t.Errorf("SAN kept its mark: %s", tr.Moves[0].Children[0].SAN)
	}
}

func TestTreeAnnotationSymbols(t *testing.T) {
	for sym, nag := range glyphNAG {
		for _, form := range []string{"1. e4 %s *", "1. e4 %s e5 *"} {
			tr := treeOK(t, fmt.Sprintf(form, sym))
			if got := tr.Moves[0].NAGs; !slices.Equal(got, []int{nag}) || tr.Moves[0].SAN != "e4" {
				t.Errorf("e4 %s: NAGs %v, SAN %s, want [%d]", sym, got, tr.Moves[0].SAN, nag)
			}
		}
	}
	for suffix, nag := range map[string]int{"!": 1, "?": 2, "!!": 3, "??": 4, "!?": 5, "?!": 6} {
		tr := treeOK(t, "1. e4"+suffix+" e5 *")
		if got := tr.Moves[0].NAGs; !slices.Equal(got, []int{nag}) || tr.Moves[0].SAN != "e4" {
			t.Errorf("e4%s: NAGs %v, SAN %s, want [%d]", suffix, got, tr.Moves[0].SAN, nag)
		}
	}
	// the table is the one the brief lists
	for sym, nag := range map[string]int{"□": 7, "=": 10, "∞": 13, "+=": 14, "⩲": 14, "+/=": 14, "=+": 15, "⩱": 15, "=/+": 15,
		"±": 16, "+/-": 16, "∓": 17, "-/+": 17, "+-": 18, "-+": 19} {
		if glyphNAG[sym] != nag {
			t.Errorf("%s = %d, want %d", sym, glyphNAG[sym], nag)
		}
	}
	// a mark before any move of a variation has nothing to mark
	tr := treeOK(t, "1. e4 e5 ( $1 ! 1... c5 ) *")
	if got := tr.Moves[0].Children[1].NAGs; got != nil {
		t.Errorf("c5 NAGs = %v", got)
	}
	// check and mate signs aren't glyphs
	tr = treeOK(t, "1. e4 f5 2. Qh5+ g6 3. Qxg6# *")
	if tr.Moves[0].Children[0].Children[0].NAGs != nil {
		t.Error("Qh5+ got NAGs")
	}
}

func TestTreeShapes(t *testing.T) {
	tr := treeOK(t, "{ [%csl Gd6,Re4] [%cal Ge2e4,Rd1d8] Hello [%clk 0:00:30] } 1. e4 { [%clk 0:03:00] Good [%cal Yd2d4,Bg1f3,Xa1a2,Gz9a1,Ge2] "+
		"[%csl Yd4,Qa1,G,Gd44] [%emt 0:00:05] [%eval 0.3] } e5 *")
	wantGame := []Shape{{"d6", "", "green"}, {"e4", "", "red"}, {"e2", "e4", "green"}, {"d1", "d8", "red"}}
	if tr.Comment != "Hello" || !reflect.DeepEqual(tr.Shapes, wantGame) {
		t.Errorf("game: %q %v", tr.Comment, tr.Shapes)
	}
	n := tr.Moves[0]
	wantNode := []Shape{{"d2", "d4", "yellow"}, {"g1", "f3", "blue"}, {"d4", "", "yellow"}}
	if n.Comment != "Good" || !reflect.DeepEqual(n.Shapes, wantNode) {
		t.Errorf("node: %q %v", n.Comment, n.Shapes)
	}
	if n.Clock == nil || *n.Clock != 180000 || n.Eval != "0.3" {
		t.Errorf("clock and eval: %v %q", n.Clock, n.Eval)
	}
	// more than one command of a kind, and in a variation
	tr = treeOK(t, "1. e4 e5 ( 1... c5 { [%csl Rc5] [%csl Gd4] [%cal Gg1f3] } 2. Nf3 { [%eval -0.4] [%clk 0:10:00.5] } ) *")
	c5 := tr.Moves[0].Children[1]
	if want := []Shape{{"c5", "", "red"}, {"d4", "", "green"}, {"g1", "f3", "green"}}; !reflect.DeepEqual(c5.Shapes, want) || c5.Comment != "" {
		t.Errorf("c5: %+v", c5)
	}
	if nf3 := c5.Children[0]; nf3.Eval != "-0.4" || nf3.Clock == nil || *nf3.Clock != 600500 {
		t.Errorf("Nf3: %+v", nf3)
	}
	// shapes in a comment before a variation's first move go to that move
	tr = treeOK(t, "1. e4 e5 ( { [%csl Gd4] } 1... c5 ) *")
	if got := tr.Moves[0].Children[1].Shapes; !reflect.DeepEqual(got, []Shape{{"d4", "", "green"}}) {
		t.Errorf("c5 shapes = %v", got)
	}
}

func TestTreeStudyFixture(t *testing.T) {
	trees := treesOK(t, readFixture(t, "study.pgn"))
	if len(trees) != 3 {
		t.Fatalf("got %d chapters, want 3", len(trees))
	}
	for i, name := range []string{"Chapter one", "Chapter two", "Chapter three"} {
		tr := trees[i]
		if tr.Number != i+1 || tr.Tags.Get("Event") != "My Study: "+name || tr.Tags.Get("ChapterName") != name ||
			tr.Tags.Get("StudyName") != "My Study" || tr.Tags.Get("Annotator") != "https://lichess.org/@/someone" ||
			!strings.HasPrefix(tr.Tags.Get("ChapterURL"), "https://lichess.org/study/AbCdEfGh/") || tr.Tags.Get("ECO") != "?" {
			t.Errorf("chapter %d tags: %v", i+1, tr.Tags)
		}
	}

	// a set position, the impossible castling right dropped, notes in paragraphs
	one := trees[0]
	if one.Start != "7k/8/8/8/8/8/8/R6K w - - 0 1" || one.Tags.Get("FEN") != "7k/8/8/8/8/8/8/R6K w Q - 0 1" || trees[0].Tags.Get("Orientation") != "white" {
		t.Errorf("chapter one start = %q", one.Start)
	}
	if one.Comment != "Para one line.\n\nPara two." || !reflect.DeepEqual(one.Shapes, []Shape{{"d6", "", "green"}}) {
		t.Errorf("chapter one comment %q, shapes %v", one.Comment, one.Shapes)
	}
	if got := outline(one.Moves); got != "Ra8+ Kg7 Ra7+" {
		t.Errorf("chapter one = %s", got)
	}
	if kg7 := one.Moves[0].Children[0]; kg7.Comment != "Forced." || kg7.Number != 1 || !kg7.Black {
		t.Errorf("Kg7 = %+v", kg7)
	}

	// a bare position
	two := trees[1]
	if len(two.Moves) != 0 || two.Result != "*" || two.Start != "8/8/4k3/8/8/4K3/4P3/8 w - - 0 1" || two.Comment != "" || two.Tags.Get("Orientation") != "black" {
		t.Errorf("chapter two: %+v", two)
	}

	// variations, NAGs, shapes
	three := trees[2]
	if got := outline(three.Moves); got != "e4 e5 (c5 Nf3 d6 (Nc6 d4) d4) Nf3 Nc6 Bb5 a6 (Nf6 O-O) Ba4" {
		t.Errorf("chapter three = %s", got)
	}
	if three.Comment != "Open with a central pawn.\n\nA second paragraph,\nover two lines." ||
		!reflect.DeepEqual(three.Shapes, []Shape{{"e2", "e4", "green"}, {"d1", "d8", "red"}}) {
		t.Errorf("chapter three comment %q, shapes %v", three.Comment, three.Shapes)
	}
	e4 := three.Moves[0]
	if !slices.Equal(e4.NAGs, []int{1}) || e4.Comment != "Best by test." {
		t.Errorf("e4 = %+v", e4)
	}
	if sic := e4.Children[1]; sic.SAN != "c5" || sic.Comment != "The Sicilian." {
		t.Errorf("c5 = %+v", sic)
	}
	bb5 := e4.Children[0].Children[0].Children[0].Children[0]
	if bb5.SAN != "Bb5" || bb5.Comment != "The Ruy Lopez." || !reflect.DeepEqual(bb5.Shapes, []Shape{{"b5", "", "green"}, {"e4", "", "red"}}) {
		t.Errorf("Bb5 = %+v", bb5)
	}
	if a6 := bb5.Children[0]; !slices.Equal(a6.NAGs, []int{6}) || a6.SAN != "a6" || a6.Number != 3 || !a6.Black {
		t.Errorf("a6 = %+v", a6)
	}
}

func TestTreeNumbers(t *testing.T) {
	tr := treeOK(t, "[FEN \"r1bq1rk1/ppp2ppp/2n2n2/3p4/3P4/2N1PN2/PPP2PPP/R1BQ1RK1 b - - 5 30\"]\n[SetUp \"1\"]\n\n"+
		"30... Be6 31. Bd2 (31. Ne5 Nxe5 32. dxe5) 31... Rc8 *")
	type nb struct {
		n     int
		black bool
	}
	want := map[string]nb{"1": {30, true}, "2": {31, false}, "3": {31, true}, "1.v1": {31, false}, "1.v1.1": {31, true}, "1.v1.2": {32, false}}
	for path, w := range want {
		n, ok := tr.At(path)
		if !ok || n == nil || n.Number != w.n || n.Black != w.black {
			t.Errorf("%s: %+v, want %+v", path, n, w)
		}
	}
	if tr.Start != "r1bq1rk1/ppp2ppp/2n2n2/3p4/3P4/2N1PN2/PPP2PPP/R1BQ1RK1 b - - 5 30" {
		t.Errorf("start = %s", tr.Start)
	}
	if n, _ := tr.At("1"); n.FEN != "r2q1rk1/ppp2ppp/2n1bn2/3p4/3P4/2N1PN2/PPP2PPP/R1BQ1RK1 w - - 6 31" {
		t.Errorf("Be6 FEN = %s", n.FEN)
	}
	// a standard game
	tr = treeOK(t, "1. e4 e5 2. Nf3 *")
	if n := tr.Moves[0]; n.Number != 1 || n.Black {
		t.Errorf("e4 = %+v", n)
	}
	if n := tr.Moves[0].Children[0].Children[0]; n.Number != 2 || n.Black {
		t.Errorf("Nf3 = %+v", n)
	}
}

func TestTreeVariationCutShort(t *testing.T) {
	text := strings.Join([]string{
		`[Event "Cuts"]`,
		``,
		`1. e4 e5`,
		`(1... c5 2. Ke3 (2. Nf3) Nc6)`,
		`(1... d5 2. exd5 -- 3. d4)`,
		`(1... e6 2. d4 d5)`,
		`2. Nf3 (2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# Z0 5. a4) Nc6 3. Bb5 {Ruy.} (3. Bc4 {Italian.} Nf6 4. hello Bc5) a6 *`,
	}, "\n")
	trees, errs := ParseTree(text)
	if len(errs) != 0 || len(trees) != 1 {
		t.Fatalf("errors %v, trees %d", errs, len(trees))
	}
	tr := trees[0]
	want := "e4 e5 (c5) (d5 exd5) (e6 d4 d5) Nf3 (Qh5 Nc6 Bc4 Nf6 Qxf7#) Nc6 Bb5 (Bc4 Nf6) a6"
	if got := outline(tr.Moves); got != want {
		t.Errorf("tree = %s\nwant   %s", got, want)
	}
	if bb5, _ := tr.At("5"); bb5.SAN != "Bb5" || bb5.Comment != "Ruy." || len(bb5.Children) != 1 {
		t.Errorf("Bb5 = %+v", bb5)
	}
	if c4, ok := tr.At("4.v1"); !ok || c4.SAN != "Bc4" || c4.Comment != "Italian." {
		t.Errorf("Bc4 = %+v", c4)
	}
	type warn struct {
		line int
		text string
	}
	wants := []warn{ // in file order
		{4, "the variation is cut short at 2.: Ke3 isn't a legal move here"},
		{5, "the variation is cut short at 2...: null moves (--) aren't supported"},
		{7, "the variation is cut short at 4...: null moves (--) aren't supported"},
		{7, `the variation is cut short at 4.: "hello" isn't a move`},
	}
	if len(tr.Warnings) != len(wants) {
		t.Fatalf("warnings = %v", tr.Warnings)
	}
	for i, w := range tr.Warnings {
		if w.Game != 1 || w.Line != wants[i].line || w.Message != wants[i].text {
			t.Errorf("warning %d = %+v, want %+v", i, w, wants[i])
		}
	}
	if got := tr.Warnings[0].Error(); got != "game 1, line 4: the variation is cut short at 2.: Ke3 isn't a legal move here" {
		t.Errorf("warning text = %q", got)
	}
}

func TestTreeVariationWithoutMove(t *testing.T) {
	trees, errs := ParseTree("[Event \"x\"]\n\n1. e4 e5\n( ( 1... c5 ) 1... d5 ( ( 2. exd5 ) ) 2. exd5 ) 2. Nf3 *")
	if len(errs) != 0 || len(trees) != 1 {
		t.Fatalf("errors %v, trees %d", errs, len(trees))
	}
	tr := trees[0]
	if got := outline(tr.Moves); got != "e4 e5 (d5 exd5) Nf3" {
		t.Errorf("tree = %s", got)
	}
	if len(tr.Warnings) != 2 {
		t.Fatalf("warnings = %v", tr.Warnings)
	}
	for _, w := range tr.Warnings {
		if w.Game != 1 || !strings.Contains(w.Message, "a ( with no move before it") {
			t.Errorf("warning = %+v", w)
		}
	}
	if tr.Warnings[0].Line != 4 || tr.Warnings[1].Line != 4 {
		t.Errorf("lines = %d, %d", tr.Warnings[0].Line, tr.Warnings[1].Line)
	}
}

func TestTreeRefusedGames(t *testing.T) {
	text := "[Event \"good\"]\n\n1. e4 e5 *\n\n[Event \"bad\"]\n\n1. e4 e5\n2. Ke3 *\n\n[Event \"also good\"]\n\n1. d4 (1. c4) d5 *\n\n" +
		"[Event \"nulls\"]\n\n1. e4 -- *\n\n[Event \"unclosed\"]\n\n1. e4 (1. d4 *\n"
	games, perrs := Parse(text)
	trees, errs := ParseTree(text)
	if len(trees) != len(games) || len(trees) != 2 || trees[0].Number != 1 || trees[1].Number != 3 {
		t.Fatalf("trees %d, games %d", len(trees), len(games))
	}
	if len(errs) != len(perrs) || len(errs) != 3 {
		t.Fatalf("errors = %v", errs)
	}
	for i := range errs {
		if errs[i].Error() != perrs[i].Error() || errs[i].Game != perrs[i].Game || errs[i].Line != perrs[i].Line {
			t.Errorf("error %d = %v, Parse says %v", i, errs[i], perrs[i])
		}
	}
	if errs[0].Game != 2 || errs[0].Line != 8 || errs[0].Message != "2. Ke3 isn't a legal move here" {
		t.Errorf("error = %+v", errs[0])
	}
	if got := outline(trees[1].Moves); got != "d4 (c4) d5" {
		t.Errorf("tree 3 = %s", got)
	}
	// an unreadable FEN is refused too
	if trees, errs := ParseTree("[FEN \"nonsense\"]\n\n1. e4 *"); len(trees) != 0 || len(errs) != 1 {
		t.Errorf("trees %d, errors %v", len(trees), errs)
	}
}

func TestTreeEmpty(t *testing.T) {
	if trees, errs := ParseTree(""); len(trees) != 0 || len(errs) != 0 {
		t.Errorf("trees %d, errors %v", len(trees), errs)
	}
	tr := treeOK(t, "[Event \"x\"]\n[Result \"1-0\"]\n\n1-0")
	if len(tr.Moves) != 0 || tr.Result != "1-0" || tr.Start != StartFEN {
		t.Errorf("tree = %+v", tr)
	}
	if n, ok := tr.At(""); n != nil || !ok {
		t.Errorf("At(\"\") = %v, %v", n, ok)
	}
	if _, ok := tr.At("1"); ok {
		t.Error("At(1) found a move in an empty tree")
	}
}

// pathTree is a mainline of 30 moves (knights out and back) with variations
// at several depths.
func pathTree(t *testing.T) *Tree {
	t.Helper()
	text := "1. Nf3 (1. d4 d5) Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 5. Nf3 Nf6 6. Ng1 Ng8 (6... d5 7. e4 (7. c4 dxc4) dxe4 8. d3 exd3)"
	for n := 7; n <= 15; n++ {
		if n%2 == 1 {
			text += fmt.Sprintf(" %d. Nf3 Nf6", n)
		} else {
			text += fmt.Sprintf(" %d. Ng1 Ng8", n)
		}
	}
	return treeOK(t, text+" *")
}

func TestTreeAt(t *testing.T) {
	tr := pathTree(t)
	if got := nodeCount(tr.Moves); got != 30+2+2+3+2 {
		t.Fatalf("nodes = %d", got)
	}
	good := []struct{ path, san, uci string }{
		{"1", "Nf3", "g1f3"},
		{"24", "Ng8", "f6g8"},
		{"30", "Nf6", "g8f6"},
		{"v1", "d4", "d2d4"},
		{"v1.1", "d5", "d7d5"},
		{"11.v1", "d5", "d7d5"},
		{"11.v1.4", "exd3", "e4d3"},
		{"11.v1.1", "e4", "e2e4"},
		{"11.v1.v1", "c4", "c2c4"},
		{"11.v1.v1.1", "dxc4", "d5c4"},
		{"12", "Ng8", "f6g8"},
		{"1.0.1", "Nf6", "g8f6"},
	}
	for _, c := range good {
		n, ok := tr.At(c.path)
		if !ok || n == nil || n.SAN != c.san || n.UCI != c.uci {
			t.Errorf("At(%q) = %+v, %v; want %s", c.path, n, ok, c.san)
		}
	}
	for _, path := range []string{"", "0"} {
		if n, ok := tr.At(path); n != nil || !ok {
			t.Errorf("At(%q) = %v, %v; want the start position", path, n, ok)
		}
	}
	for _, path := range []string{"x", "v0", "999", "v5", "31", "v", "v1x", "vv1", "-1", "+1", "1.", ".1", "1..2", " ", "1 ", "v1.v1", "1.v1", "11.v2", "1.2.x", "99999999999"} {
		if n, ok := tr.At(path); ok || n != nil {
			t.Errorf("At(%q) = %v, %v; want false", path, n, ok)
		}
	}
}

func TestTreeWalkAndPathOf(t *testing.T) {
	tr := pathTree(t)
	type visit struct {
		path         string
		node, parent *Node
	}
	var visits []visit
	tr.Walk(func(path string, n, parent *Node) { visits = append(visits, visit{path, n, parent}) })
	if len(visits) != nodeCount(tr.Moves) {
		t.Fatalf("walked %d nodes of %d", len(visits), nodeCount(tr.Moves))
	}
	parents := map[*Node]*Node{}
	var link func(kids []*Node, parent *Node)
	link = func(kids []*Node, parent *Node) {
		for _, k := range kids {
			parents[k] = parent
			link(k.Children, k)
		}
	}
	link(tr.Moves, nil)
	seen := map[string]bool{}
	for _, v := range visits {
		if seen[v.path] {
			t.Errorf("path %q seen twice", v.path)
		}
		seen[v.path] = true
		if strings.Contains(v.path, "..") || strings.Contains(v.path, "v0") || strings.HasPrefix(v.path, "0") || strings.Contains(v.path, ".0") {
			t.Errorf("path %q isn't canonical", v.path)
		}
		if n, ok := tr.At(v.path); !ok || n != v.node {
			t.Errorf("At(%q) isn't the node walked", v.path)
		}
		if p, ok := tr.PathOf(v.node); !ok || p != v.path {
			t.Errorf("PathOf = %q, %v; walked as %q", p, ok, v.path)
		}
		if v.parent != parents[v.node] {
			t.Errorf("%q: parent differs from the tree's own", v.path)
		}
	}
	// the parent is the node the move was played from
	for _, v := range visits {
		var from string
		if v.parent == nil {
			from = StartFEN
		} else {
			from = v.parent.FEN
		}
		pos, err := Position(from)
		if err != nil {
			t.Fatal(err)
		}
		m, err := DecodeUCI(pos, v.node.UCI)
		if err != nil || SAN(pos, m) != v.node.SAN || FEN(pos.Update(m)) != v.node.FEN {
			t.Errorf("%q: %s isn't played from its parent", v.path, v.node.SAN)
		}
	}
	// file order: the main continuation first, the variations after it
	var first []string
	for _, v := range visits[:12] {
		first = append(first, v.path)
	}
	if want := "1 2 3 4 5 6 7 8 9 10 11 12"; strings.Join(first, " ") != want {
		t.Errorf("first paths = %v", first)
	}
	if last := visits[len(visits)-1]; last.path != "v1.1" || last.node.SAN != "d5" {
		t.Errorf("last = %q %s", last.path, last.node.SAN)
	}
	order := map[string]int{}
	for i, v := range visits {
		order[v.path] = i
	}
	if !(order["30"] < order["11.v1"] && order["11.v1.1"] < order["11.v1.v1"] && order["11.v1.4"] < order["11.v1.v1"] && order["11.v1.v1"] < order["v1"]) {
		t.Errorf("order: %v", order)
	}
	// PathOf
	if p, ok := tr.PathOf(nil); p != "" || !ok {
		t.Errorf("PathOf(nil) = %q, %v", p, ok)
	}
	if p, ok := tr.PathOf(&Node{SAN: "e4"}); p != "" || ok {
		t.Errorf("PathOf(stranger) = %q, %v", p, ok)
	}
	if n, _ := tr.At("11.v1.4"); n != nil {
		if p, _ := tr.PathOf(n); p != "11.v1.4" {
			t.Errorf("PathOf = %q", p)
		}
	}
}

func TestTreeJSON(t *testing.T) {
	tr := treeOK(t, "1. e4 { Hi [%csl Gd6] [%clk 0:00:05] [%eval 0.2] } $1 e5 (1... c5) *")
	b, err := json.Marshal(tr.Moves)
	if err != nil {
		t.Fatal(err)
	}
	var out []map[string]any
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatal(err)
	}
	if len(out) != 1 {
		t.Fatalf("json = %s", b)
	}
	keys := func(m map[string]any) []string {
		var k []string
		for key := range m {
			k = append(k, key)
		}
		slices.Sort(k)
		return k
	}
	e4 := out[0]
	if got := strings.Join(keys(e4), " "); got != "children clock comment eval fen key n nags san shapes uci" {
		t.Errorf("e4 keys = %s", got)
	}
	if e4["san"] != "e4" || e4["uci"] != "e2e4" || e4["fen"] != "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1" ||
		e4["n"] != 1.0 || e4["comment"] != "Hi" || e4["clock"] != 5000.0 || e4["eval"] != "0.2" || !reflect.DeepEqual(e4["nags"], []any{1.0}) {
		t.Errorf("e4 = %v", e4)
	}
	if !reflect.DeepEqual(e4["shapes"], []any{map[string]any{"from": "d6", "colour": "green"}}) {
		t.Errorf("shapes = %v", e4["shapes"])
	}
	kids := e4["children"].([]any)
	if len(kids) != 2 {
		t.Fatalf("children = %v", kids)
	}
	e5, c5 := kids[0].(map[string]any), kids[1].(map[string]any)
	if got := strings.Join(keys(e5), " "); got != "black fen key n san uci" || e5["black"] != true || e5["san"] != "e5" {
		t.Errorf("e5 = %v", e5)
	}
	if got := strings.Join(keys(c5), " "); got != "black fen key n rav san uci" || c5["uci"] != "c7c5" || c5["rav"] != 1.0 {
		t.Errorf("c5 = %v", c5)
	}
	// the key is the position after the move: a note on the next move is filed under it
	if e4["key"] != "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -" || e5["key"] != "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -" {
		t.Errorf("keys = %v, %v", e4["key"], e5["key"])
	}
	// an arrow carries its target
	arrow := Shape{From: "e2", To: "e4", Colour: "red"}
	if b, _ := json.Marshal(arrow); string(b) != `{"from":"e2","to":"e4","colour":"red"}` {
		t.Errorf("arrow = %s", b)
	}
}

// Every variation Parse finds (M7's saved variations) is the tree's node with the same RAV number, leaving from the
// same mainline move, so a view of the tree can offer Remove on it (RemoveVariation takes Variation.N).
func TestTreeRAVMatchesParseVariations(t *testing.T) {
	for _, name := range []string{"rav.pgn", "variations.pgn", "study.pgn"} {
		text := readFixture(t, name)
		games, _ := Parse(text)
		trees, _ := ParseTree(text)
		if len(games) != len(trees) {
			t.Fatalf("%s: %d games, %d trees", name, len(games), len(trees))
		}
		for gi, g := range games {
			tr := trees[gi]
			for _, v := range g.Variations {
				siblings := tr.Moves
				if v.At > 0 {
					n, ok := tr.At(strconv.Itoa(v.At))
					if !ok || n == nil {
						t.Fatalf("%s game %d: no mainline move %d", name, g.Number, v.At)
					}
					siblings = n.Children
				}
				var found *Node
				for _, s := range siblings {
					if s.RAV == v.N {
						found = s
					}
				}
				if found == nil || found.UCI != v.Plies[0].UCI {
					t.Errorf("%s game %d: variation %d (at %d, %s): no node with RAV %d there", name, g.Number, v.N, v.At, v.Plies[0].SAN, v.N)
				}
			}
			seen := map[int]bool{}
			tr.Walk(func(path string, n, _ *Node) {
				if n.RAV > 0 && seen[n.RAV] {
					t.Errorf("%s game %d: RAV %d twice (at %s)", name, g.Number, n.RAV, path)
				}
				seen[n.RAV] = true
			})
		}
	}
}

func TestValidPath(t *testing.T) {
	for _, p := range []string{"", "0", "1", "24", "11.v1.4", "v1", "v1.2", "3.v2.v1.10", "0.v1"} {
		if !ValidPath(p) {
			t.Errorf("ValidPath(%q) = false", p)
		}
	}
	for _, p := range []string{".", "1.", ".1", "1..2", "v", "v0", "v-1", "-1", "+1", "e4", "1.v", "1 ", " 1", "1234567", "v1234567", "V1"} {
		if ValidPath(p) {
			t.Errorf("ValidPath(%q) = true", p)
		}
	}
}
