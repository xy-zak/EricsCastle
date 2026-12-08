package wikibooks

import (
	"slices"
	"strings"
	"testing"
)

func TestPlainText(t *testing.T) {
	for _, c := range []struct {
		name, in string
		want     []string
	}{
		{"links and marks", "The '''Ruy López''' is [[/3...a6|'''3...a6''']] or [[Chess/Tempo|tempi]] and [[w:Wilhelm Steinitz]].\n\nSecond ''one''.",
			[]string{"The Ruy López is 3...a6 or tempi and Wilhelm Steinitz.", "Second one."}},
		{"link with no label", "See [[Chess Opening Theory/1. e4/1...e5|]] and [[../|]].", []string{"See 1...e5 and ."}},
		{"external links", "A [https://example.org/x a site] and a bare [https://example.org] one.", []string{"A a site and a bare one."}},
		{"references go", "Fischer said it.<ref name=\"a\">{{cite book |title=X}}</ref> Then more.<ref name=\"b\" /> Done.", []string{"Fischer said it. Then more. Done."}},
		{"templates go, nested too", "Before {{Chess/board|moves=1. e4 e5|caption=Open {{x|y}} game}} after.\n{{clear}}\n{{ChessMid}}", []string{"Before after."}},
		{"a template that is never closed", "Before {{unclosed after.", []string{"Before unclosed after."}},
		{"comments", "One <!-- hidden\nacross lines --> two.", []string{"One two."}},
		{"html tags", "<div style=\"x\">Some <b>bold</b> text<br>second line<br/>third</div>\n<blockquote>Quoted.</blockquote>", []string{"Some bold text second line third", "Quoted."}},
		{"tables go", "Text.\n<table><tr><td>cell</td></tr></table>\n{| class=\"wikitable\"\n|-\n| a || b\n|}\nMore.", []string{"Text.", "More."}},
		{"files go, captions with links too", "A [[File:X.png|thumb|A [[link]] caption]] B [[Category:Chess]].", []string{"A B ."}},
		{"lists", "Intro:\n* first [[a|one]]\n*second\n# third\n:indented\nEnd.", []string{"Intro:", "• first one", "• second", "• third", "indented", "End."}},
		{"headings", "== Page heading ==\nProse.\n=== Sub ===\nMore prose.\n=== Empty ===\n=== Another ===\nLast.\n== References ==\n{{reflist}}\nNot shown.",
			[]string{"Prose.", "Sub", "More prose.", "Another", "Last."}},
		{"first level-3 heading is kept", "=== Control d4 ===\nIf Black can.", []string{"Control d4", "If Black can."}},
		{"entities and spaces", "Black&nbsp;&amp;&nbsp;White &lt;b&gt; 1.  e4", []string{"Black & White <b> 1. e4"}},
		{"markup in the output is text, not tags", "x &lt;script&gt;alert(1)&lt;/script&gt; <script>alert(2)</script> y", []string{"x <script>alert(1)</script> y"}},
		{"magic words and rules", "__NOTOC__\nText.\n----\nMore.", []string{"Text.", "More."}},
		{"a line of marks only", "'''\n\n[[Category:X]]\nText.", []string{"Text."}},
		{"CRLF", "One.\r\n\r\nTwo.", []string{"One.", "Two."}},
		{"nothing", "{{only|a template}}", []string{}},
	} {
		got := PlainText(c.in)
		if !slices.Equal(got, c.want) {
			t.Errorf("%s:\n got  %q\n want %q", c.name, got, c.want)
		}
	}
}

func TestPlainTextBounds(t *testing.T) {
	long := strings.Repeat("word ", 5000)
	got := PlainText(long)
	if len(got) != 1 || len([]rune(got[0])) > maxParagraph+1 {
		t.Errorf("a paragraph of %d runes is kept whole", len([]rune(long)))
	}
	many := strings.Repeat("Paragraph.\n\n", 1000)
	if got := PlainText(many); len(got) != maxParagraphs {
		t.Errorf("%d paragraphs kept", len(got))
	}
}

// The real pages in testdata/ come out as plain text: no markup left, the diagram and the tables gone, and the
// sections after the prose not in it.
func TestRealPagesArePlain(t *testing.T) {
	for _, name := range []string{"root", "e4", "ruylopez", "najdorf", "evans", "qgd"} {
		p := testPage(t, name)
		if len(p.Paragraphs) == 0 {
			t.Errorf("%s: no paragraphs", name)
		}
		for _, para := range p.Paragraphs {
			for _, bad := range []string{"[[", "]]", "{{", "}}", "<", ">", "'''", "''", "&nbsp;", "&amp;", "|}", "{|", "<ref", "File:"} {
				if strings.Contains(para, bad) {
					t.Errorf("%s: %q in %.120q", name, bad, para)
				}
			}
			if strings.TrimSpace(para) != para || strings.Contains(para, "  ") || strings.Contains(para, "\n") {
				t.Errorf("%s: untidy paragraph %.120q", name, para)
			}
		}
		joined := strings.Join(p.Paragraphs, "\n")
		for _, gone := range []string{"Theory table", "Morphy Defence", "reflist", "Chess/board", "caption="} {
			if strings.Contains(joined, gone) {
				t.Errorf("%s: %q should not be in the text", name, gone)
			}
		}
	}
}

func TestRuyLopezPage(t *testing.T) {
	p := testPage(t, "ruylopez")
	if p.Title != "Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5" || p.Revision != 4671585 {
		t.Errorf("title %q, revision %d", p.Title, p.Revision)
	}
	if p.URL != "https://en.wikibooks.org/wiki/Chess_Opening_Theory/1._e4/1...e5/2._Nf3/2...Nc6/3._Bb5" {
		t.Errorf("URL %q", p.URL)
	}
	if p.Name != "Ruy López / Spanish game" || p.ECO != "C60—99" || p.ECOCode() != "C60" {
		t.Errorf("name %q, eco %q (%q)", p.Name, p.ECO, p.ECOCode())
	}
	// the first paragraph is the one under the page's heading; the heading itself (the title again) isn't there
	if want := "3. Bb5 is known as the Ruy López opening or Spanish game."; !strings.HasPrefix(p.Paragraphs[0], want) {
		t.Errorf("first paragraph %.100q", p.Paragraphs[0])
	}
	if !slices.Contains(p.Paragraphs, "Morphy defence") {
		t.Errorf("a sub-heading is a short paragraph of its own: %q", p.Paragraphs[:6])
	}
	// the nine responses, in the header's order, with UCI and the names after the "·"
	var got []string
	for _, r := range p.Responses {
		got = append(got, r.SAN+" "+r.UCI+" "+r.Name)
	}
	want := []string{"a6 a7a6 Morphy's defence", "Nf6 g8f6 Berlin defence", "d6 d7d6 Steinitz defence", "Bc5 f8c5 Classical defence",
		"f5 f7f5 Schliemann (Jaenisch) defence", "Nd4 c6d4 Bird's defence", "Nge7 g8e7 Cozio defence", "Qf6 d8f6 Frankfurt defence", "Bb4 f8b4 Alapin defence"}
	if !slices.Equal(got, want) {
		t.Errorf("responses:\n got  %q\n want %q", got, want)
	}
	// the theory table: nine rows, each from the page's position (Black to move)
	if len(p.Table) != 9 {
		t.Fatalf("%d table rows", len(p.Table))
	}
	row := p.Table[0]
	if row.Name != "Morphy Defence" || row.Eval != "=" || !slices.Equal(row.Line, []string{"a6", "Ba4", "Nf6", "O-O", "Be7", "Re1", "b5", "Bb3", "O-O"}) {
		t.Errorf("first row: %+v", row)
	}
	if got := FormatLine(5, row.Line[:4]); got != "3...a6 4. Ba4 Nf6 5. O-O" {
		t.Errorf("FormatLine = %q", got)
	}
	if got := FormatLine(4, []string{"Bb5", "a6", "Ba4"}); got != "3. Bb5 a6 4. Ba4" {
		t.Errorf("FormatLine = %q", got)
	}
}

func TestResponsesFromLinksWhenThereIsNoList(t *testing.T) {
	p := testPage(t, "evans") // no responses= in its header: the links to its subpages, in order
	var got []string
	for _, r := range p.Responses {
		got = append(got, r.SAN)
	}
	if !slices.Equal(got, []string{"Bxb4", "Bb6", "d5"}) {
		t.Errorf("responses %v", got)
	}
	if p.Name != "Evans gambit" || p.ECOCode() != "C51" {
		t.Errorf("%q %q", p.Name, p.ECO)
	}
	// the table is an HTML <table>; its third row has empty cells, an evaluation of ∞
	if len(p.Table) != 3 || p.Table[2].Name != "Hein Countergambit" || !slices.Equal(p.Table[2].Line, []string{"d5", "exd5", "Nxb4"}) || p.Table[2].Eval != "∞" {
		t.Errorf("table: %+v", p.Table)
	}
}

func TestTheoryTableTemplateAndWikitable(t *testing.T) {
	// {{Chess/theory table |line1=4...Be7 …}}: lines with numbers, from the page's own position
	q := testPage(t, "qgd")
	if q.Name != "Queen's Gambit Declined" || q.ECO != "D50-D69" {
		t.Errorf("%q %q", q.Name, q.ECO)
	}
	if len(q.Table) != 2 || !slices.Equal(q.Table[0].Line, []string{"Be7"}) || !slices.Equal(q.Table[1].Line, []string{"Nbd7"}) {
		t.Errorf("template table: %+v", q.Table)
	}
	if len(q.Responses) != 0 {
		t.Errorf("responses %v", q.Responses)
	}
	// a wikitable ({| … |}) with links in its cells
	e := testPage(t, "e4")
	if len(e.Table) < 5 {
		t.Fatalf("wikitable: %d rows", len(e.Table))
	}
	if r := e.Table[1]; r.Name != "Ruy Lopez" || r.Line[0] != "e5" || r.Line[3] != "Bb5" || r.Eval != "+/-" {
		t.Errorf("row: %+v", r)
	}
	// the root's template lines run from the start position; ones with "..." for a move already played can't be placed
	r := testPage(t, "root")
	if len(r.Table) == 0 || r.Table[0].Line[0] != "e4" || r.Table[0].Name != "Open game (Spanish game)" {
		t.Errorf("root table: %+v", r.Table)
	}
	if len(r.Responses) != 5 || r.Responses[0].SAN != "e4" || r.Responses[0].Name != "King's Pawn opening" || r.Responses[4].Name != "Bird Opening" {
		t.Errorf("root responses: %+v", r.Responses)
	}
	// the odd header: {{…Position|=\n|Najdorf variation …}}
	n := testPage(t, "najdorf")
	if n.Name != "Najdorf variation" || n.ECO != "B90" || len(n.Responses) != 4 {
		t.Errorf("najdorf: %q %q %v", n.Name, n.ECO, n.Responses)
	}
}

func TestParsePageWithoutAPosition(t *testing.T) {
	// a title that isn't moves (a page that can't be checked) still gives its text, and its responses as written
	p := ParsePage("", "Chess Opening Theory/ECO index", 1, "{{Chess Opening Theory/Position|Name here\n|responses=\n* [[/1. e4|1. e4 · King's Pawn]]\n}}\nText here.\n")
	if p.Name != "Name here" || len(p.Paragraphs) != 1 || p.Paragraphs[0] != "Text here." {
		t.Errorf("%+v", p)
	}
	if len(p.Responses) != 1 || p.Responses[0].SAN != "e4" || p.Responses[0].UCI != "" || p.Responses[0].Name != "King's Pawn" {
		t.Errorf("%+v", p.Responses)
	}
	if p.Table == nil || p.Responses == nil || p.Paragraphs == nil {
		t.Error("lists are never nil: they are JSON arrays")
	}
}

func TestIllegalResponsesAndTableMovesAreDropped(t *testing.T) {
	text := "{{Chess Opening Theory/Position|Test\n|responses=\n* [[/1...e5|1...e5 · fine]]\n* [[/1...Ke4|1...Ke4 · illegal]]\n* 1...e6 - written, not linked\n}}\nText.\n" +
		"{{Chess/theory table\n|line1=1. e4 e5 2. Nf3 Nc6 3. Ke4 d6\n|name1=cut at the illegal move\n|line2=1. Ke4\n|name2=nothing legal\n|line3=1. ... e5 2. Nf3\n|eval3=+=\n}}"
	p := ParsePage("", "Chess Opening Theory/1. e4", 1, text)
	var got []string
	for _, r := range p.Responses {
		got = append(got, r.SAN)
	}
	if !slices.Equal(got, []string{"e5", "e6"}) {
		t.Errorf("responses %v", got)
	}
	if len(p.Table) != 2 || !slices.Equal(p.Table[0].Line, []string{"e5", "Nf3", "Nc6"}) || !slices.Equal(p.Table[1].Line, []string{"e5", "Nf3"}) || p.Table[1].Eval != "+=" {
		t.Errorf("table: %+v", p.Table)
	}
}

func TestResolveLink(t *testing.T) {
	cur := "Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5"
	for target, want := range map[string]string{
		"/3...a6":                            cur + "/3...a6",
		"/3...a6/":                           cur + "/3...a6",
		"../":                                "Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6",
		"../../2...d6":                       "Chess Opening Theory/1. e4/1...e5/2. Nf3/2...d6",
		"../3. Bc4":                          "Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bc4",
		"Chess_Opening_Theory/1._e4#History": "Chess Opening Theory/1. e4",
	} {
		if got := resolveLink(cur, target); got != want {
			t.Errorf("resolveLink(%q) = %q, want %q", target, got, want)
		}
	}
	if got := childSAN("A/1. e4", "A/1. e4/1...c5"); got != "c5" {
		t.Errorf("childSAN = %q", got)
	}
	if got := childSAN("A/1. e4", "A/1. e4/1...c5/2. Nf3"); got != "" {
		t.Errorf("a grandchild: %q", got)
	}
}
