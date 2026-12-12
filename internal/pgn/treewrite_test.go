package pgn

import (
	"os"
	"reflect"
	"strings"
	"testing"
)

// sameTree compares two trees as the reader sees them: everything but where in the text they came from.
func sameTree(t *testing.T, name string, a, b *Tree) {
	t.Helper()
	if !reflect.DeepEqual(a.Tags, b.Tags) || a.Start != b.Start || a.Comment != b.Comment || a.Result != b.Result {
		t.Errorf("%s: tags %v / %v, start %q / %q, comment %q / %q, result %q / %q",
			name, a.Tags, b.Tags, a.Start, b.Start, a.Comment, b.Comment, a.Result, b.Result)
	}
	if !reflect.DeepEqual(a.Shapes, b.Shapes) {
		t.Errorf("%s: shapes %v / %v", name, a.Shapes, b.Shapes)
	}
	if !reflect.DeepEqual(a.Moves, b.Moves) {
		t.Errorf("%s: the moves differ:\n%s\n%s", name, outline(a.Moves), outline(b.Moves))
	}
}

func TestTreePGNRoundTrip(t *testing.T) {
	var files []string
	for _, dir := range []string{"testdata/", "../../test/e2e/fixtures/"} {
		entries, err := os.ReadDir(dir)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range entries {
			if strings.HasSuffix(e.Name(), ".pgn") {
				files = append(files, dir+e.Name())
			}
		}
	}
	games := 0
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		trees, _ := ParseTree(string(b)) // some fixtures are meant to have games that fail: those are not trees
		for i, tr := range trees {
			text := tr.PGN(nil)
			again, errs := ParseTree(text)
			if len(errs) != 0 || len(again) != 1 {
				t.Errorf("%s game %d written as\n%s\nreads as %d trees, errors %v", f, i+1, text, len(again), errs)
				continue
			}
			if len(again[0].Warnings) != len(tr.Warnings) && len(tr.Warnings) == 0 {
				t.Errorf("%s game %d: writing it made warnings: %v", f, i+1, again[0].Warnings)
			}
			sameTree(t, f, tr, again[0])
			// written again, the same text: nothing drifts
			if tr2 := again[0].PGN(nil); tr2 != text {
				t.Errorf("%s game %d: written twice differently:\n%s\n%s", f, i+1, text, tr2)
			}
			games++
		}
	}
	if games < 30 {
		t.Errorf("only %d games were round-tripped", games)
	}
}

const everything = `[Event "Everything"]
[White "A \"quoted\" name"]
[Black "B"]
[Result "1-0"]
[ECO "C50"]

{ The start.

Two paragraphs. [%csl Gd6,Re4][%cal Ge2e4,Rd1d8][%csl Yb2] } 1. e4 $1 { [%eval 0.3] [%clk 0:05:00] Good. } 1... e5 $10 { Equal.

A second paragraph. } ( 1... c5 { The Sicilian. [%cal Gc7c5] } 2. Nf3 ( 2. c3 { The Alapin. } 2... d5 ( 2... Nf6 3. e5 ( 3. d3 ) 3... Nd5 ) ) 2... d6 )
( { Before the line. } 1... e6 ) 2. Nf3 Nc6 3. Bb5 $6 ( 3. Bc4 Bc5 ( 3... Nf6 4. d3 ) ) 3... a6 4. Ba4 1-0
`

func TestTreePGNKeepsEverything(t *testing.T) {
	tr := treeOK(t, everything)
	again := treeOK(t, tr.PGN(nil))
	sameTree(t, "everything", tr, again)
	// spot checks that the first tree really has what the writer must keep
	n := tr.Moves[0]
	if n.Clock == nil || n.Eval != "0.3" || len(n.NAGs) != 1 || tr.Comment == "" || len(tr.Shapes) != 5 {
		t.Fatalf("the fixture lost something already: %+v", n)
	}
	if !strings.Contains(tr.Comment, "\n\n") {
		t.Errorf("start comment = %q", tr.Comment)
	}
	if got, want := outline(again.Moves), outline(tr.Moves); got != want {
		t.Errorf("outline %s, want %s", got, want)
	}
	text := tr.PGN(nil)
	for _, line := range strings.Split(text, "\n") {
		if len(line) > 80 && !strings.HasPrefix(line, "{") && !strings.HasPrefix(line, "[") && !strings.Contains(line, "{") {
			t.Errorf("a line of %d columns: %q", len(line), line)
		}
	}
}

func TestTreePGNBlackToMoveAndBare(t *testing.T) {
	for name, text := range map[string]string{
		"black first": "[FEN \"7k/8/8/8/8/8/4p3/5K2 b - - 0 7\"]\n[SetUp \"1\"]\n\n7... e1=Q+ 8. Kxe1 *\n",
		"bare":        "[FEN \"7k/8/8/8/8/8/8/R6K w Q - 0 1\"]\n[SetUp \"1\"]\n\n{ Mate in one. [%csl Ga8] } *\n",
		"no result":   "[Event \"x\"]\n\n1. d4 d5\n",
	} {
		tr := treeOK(t, text)
		sameTree(t, name, tr, treeOK(t, tr.PGN(nil)))
	}
}

func TestCommentSafe(t *testing.T) {
	text := "A { brace } and [%eval 0.3] read back as text.\r\nSecond line."
	safe := CommentSafe(text)
	if strings.ContainsAny(safe, "{}") || strings.Contains(safe, "[%") || strings.Contains(safe, "\r") {
		t.Fatalf("CommentSafe(%q) = %q", text, safe)
	}
	tr := treeOK(t, "[Event \"x\"]\n\n1. e4 { "+safe+" } e5 *\n")
	n := tr.Moves[0]
	if n.Eval != "" || n.Clock != nil || len(n.Shapes) != 0 {
		t.Errorf("the text came back as a command: eval %q, clock %v, shapes %v", n.Eval, n.Clock, n.Shapes)
	}
	if !strings.Contains(n.Comment, "[ %eval 0.3]") || !strings.Contains(n.Comment, "A ( brace )") || !strings.Contains(n.Comment, "\nSecond line.") {
		t.Errorf("comment = %q", n.Comment)
	}
}

func TestTreePGNExtras(t *testing.T) {
	tr := treeOK(t, "[Event \"x\"]\n\n{ The study's own. } 1. e4 { Its note. } e5 ( 1... c5 2. Nf3 ) 2. Nf3 *\n")
	e4Key, _ := KeyFromFEN(tr.Start)
	notes := map[string]string{
		e4Key + "|":               "Start: a note.\n\nTwo paragraphs, a } brace and [%clk 1:00].",
		e4Key + "|e2e4":           "On e4.",
		tr.Moves[0].Key + "|c7c5": "On the Sicilian.",
	}
	x := &Extras{
		Start: notes[e4Key+"|"],
		After: func(key, uci string) string { return notes[key+"|"+uci] },
	}
	out := treeOK(t, tr.PGN(x))
	if want := "The study's own.\n\nStart: a note.\n\nTwo paragraphs, a ) brace and [ %clk 1:00]."; out.Comment != want {
		t.Errorf("start comment = %q, want %q", out.Comment, want)
	}
	if got := out.Moves[0].Comment; got != "Its note.\n\nOn e4." {
		t.Errorf("e4 comment = %q", got)
	}
	if got := out.Moves[0].Children[1].Comment; got != "On the Sicilian." {
		t.Errorf("Sicilian comment = %q", got)
	}
	if out.Moves[0].Children[0].Comment != "" || out.Moves[0].Clock != nil {
		t.Errorf("a note ended up where it doesn't belong: %+v", out.Moves[0].Children[0])
	}
}
