package wikibooks

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"

	"ericscastle/internal/pgn"
)

// mapSource is a PageSource over parsed pages; a title it hasn't got is a page the wiki doesn't have.
type mapSource struct {
	pages map[string]*Page
	asked []string
	fail  map[string]error
}

func (m *mapSource) Page(ctx context.Context, title string) (*Page, error) {
	m.asked = append(m.asked, title)
	if err := m.fail[title]; err != nil {
		return nil, err
	}
	if p := m.pages[title]; p != nil {
		return p, nil
	}
	return nil, errMissing.Wrap(ErrMissing, "title", title)
}

// stub is a small page of its own at title, with the responses given as "SAN:name".
func stub(t testing.TB, title, name string, responses ...string) *Page {
	var list strings.Builder
	for _, r := range responses {
		san, nm, _ := strings.Cut(r, ":")
		fmt.Fprintf(&list, "* [[/%s|%s]]\n", "x", san+" · "+nm) // the link target is ignored: the label says the move
	}
	text := "{{Chess Opening Theory/Position|" + name + "\n|responses=\n" + list.String() + "}}\n== Heading ==\nText of " + title + ".\n\nSecond {paragraph} here.\n"
	return ParsePage("", title, 1, text)
}

const (
	tRuy   = "Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5"
	tMorph = tRuy + "/3...a6"
	tBerl  = tRuy + "/3...Nf6"
	tStein = tRuy + "/3...d6"
	tBa4   = tMorph + "/4. Ba4"
)

func ruyBuilder(t *testing.T) (*Builder, *mapSource) {
	idx := NewIndex([]string{tRuy, tMorph, tBerl, tStein, tBa4, "Chess Opening Theory/1. e4", "Chess Opening Theory/1. d4"})
	src := &mapSource{pages: map[string]*Page{
		tRuy:   testPage(t, "ruylopez"),
		tMorph: stub(t, tMorph, "Morphy defence", "Ba4:main line", "Bxc6:exchange"),
		tBerl:  stub(t, tBerl, "Berlin defence", "O-O:castle"),
		tBa4:   stub(t, tBa4, "", "Nf6:Open"),
	}}
	return &Builder{Pages: src, Index: idx}, src
}

func TestStudy(t *testing.T) {
	b, src := ruyBuilder(t)
	res, err := b.Study(context.Background(), tRuy, 2, 64)
	if err != nil {
		t.Fatal(err)
	}
	if res.Name != "Chess Opening Theory: Ruy López / Spanish game" || res.ECO != "C60" || res.URL != testPage(t, "ruylopez").URL {
		t.Errorf("result: %q %q %q", res.Name, res.ECO, res.URL)
	}
	// breadth first: the page, then the three at one move down, then the one at two; the missing one is named
	wantAsked := []string{tRuy, tBerl, tMorph, tStein, tBa4}
	if !slices.Equal(src.asked, wantAsked) {
		t.Errorf("asked %v, want %v", src.asked, wantAsked)
	}
	if res.Chapters != 4 || res.Left != 0 || !slices.Equal(res.Failed, []string{tStein}) {
		t.Errorf("chapters %d, left %d, failed %v", res.Chapters, res.Left, res.Failed)
	}

	// the PGN is read back by the app's own parser, one game per chapter
	trees, errs := pgn.ParseTree(res.PGN)
	if len(errs) != 0 || len(trees) != 4 {
		t.Fatalf("%d games, errors %v\n%s", len(trees), errs, res.PGN)
	}
	for _, tr := range trees {
		if len(tr.Warnings) != 0 {
			t.Errorf("warnings: %v", tr.Warnings)
		}
		for tag, want := range map[string]string{
			"StudyName": res.Name, "Orientation": "white", "Annotator": "Wikibooks contributors", "License": "CC BY-SA 4.0", "Result": "*",
		} {
			if tr.Tags.Get(tag) != want {
				t.Errorf("%s = %q, want %q", tag, tr.Tags.Get(tag), want)
			}
		}
		if !strings.HasPrefix(tr.Tags.Get("Event"), res.Name+": ") || tr.Tags.Get("Source") == "" || tr.Tags.Get("Site") != tr.Tags.Get("Source") {
			t.Errorf("Event %q Source %q", tr.Tags.Get("Event"), tr.Tags.Get("Source"))
		}
	}

	first := trees[0]
	if got := first.Tags.Get("ChapterName"); got != "1. e4 e5 2. Nf3 Nc6 3. Bb5 · Ruy López / Spanish game" {
		t.Errorf("ChapterName = %q", got)
	}
	if first.Tags.Get("ECO") != "C60" || first.Tags.Get("Opening") != "Ruy López / Spanish game" {
		t.Errorf("ECO %q Opening %q", first.Tags.Get("ECO"), first.Tags.Get("Opening"))
	}
	if first.Tags.Get("Source") != "https://en.wikibooks.org/wiki/Chess_Opening_Theory/1._e4/1...e5/2._Nf3/2...Nc6/3._Bb5" {
		t.Errorf("Source %q", first.Tags.Get("Source"))
	}
	// the mainline is the page's moves, then the first response; the others are variations of it
	var main []string
	n := first.Moves[0]
	var at *pgn.Node
	for ; n != nil; n = nextOf(n) {
		main = append(main, n.SAN)
		if len(main) == 5 {
			at = n
		}
	}
	if !slices.Equal(main[:5], []string{"e4", "e5", "Nf3", "Nc6", "Bb5"}) || main[5] != "a6" {
		t.Errorf("mainline %v", main)
	}
	// the comment where the page's position is: its paragraphs, then the attribution
	if !strings.Contains(at.Comment, "3. Bb5 is known as the Ruy López opening") ||
		!strings.Contains(at.Comment, "\n\n") ||
		!strings.HasSuffix(at.Comment, `Wikibooks, "`+tRuy+`" (https://en.wikibooks.org/wiki/Chess_Opening_Theory/1._e4/1...e5/2._Nf3/2...Nc6/3._Bb5), by Wikibooks contributors, CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/).`) {
		t.Errorf("comment:\n%s", at.Comment)
	}
	// the responses: nine, the first the mainline, each commented with its name; then the two table lines that
	// start with another move (3...g6, 3...Qe7), named by the table; the table's Morphy line goes on from a6
	if len(at.Children) != 11 || at.Children[9].Comment != "Smyslov Defence" || at.Children[10].SAN != "Qe7" || at.Children[0].SAN != "a6" || at.Children[0].Comment != "Morphy's defence" || at.Children[1].SAN != "Nf6" {
		t.Fatalf("children: %d", len(at.Children))
	}
	a6 := at.Children[0]
	var line []string
	for n := a6; n != nil; n = nextOf(n) {
		line = append(line, n.SAN)
		if len(nextChildren(n)) == 0 {
			if len(n.NAGs) != 1 || n.NAGs[0] != 10 { // the table says "=" for Morphy's line
				t.Errorf("last move %s has NAGs %v", n.SAN, n.NAGs)
			}
		}
	}
	if !slices.Equal(line, []string{"a6", "Ba4", "Nf6", "O-O", "Be7", "Re1", "b5", "Bb3", "O-O"}) {
		t.Errorf("Morphy line %v", line)
	}
	// the others' chapters
	if got := trees[1].Tags.Get("ChapterName"); got != "1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6 · Berlin defence" {
		t.Errorf("chapter 2 %q", got)
	}
	// a brace in a page's text can't end the comment
	if c := atPly(trees[2], 6).Comment; !strings.Contains(c, "Second (paragraph) here.") {
		t.Errorf("comment %q", c)
	}
}

func nextChildren(n *pgn.Node) []*pgn.Node { return n.Children }
func nextOf(n *pgn.Node) *pgn.Node {
	if len(n.Children) == 0 {
		return nil
	}
	return n.Children[0]
}

// atPly is the mainline's node n half-moves in.
func atPly(t *pgn.Tree, n int) *pgn.Node {
	node := t.Moves[0]
	for i := 1; i < n; i++ {
		node = node.Children[0]
	}
	return node
}

func TestStudyLimits(t *testing.T) {
	ctx := context.Background()
	b, src := ruyBuilder(t)

	// max chapters: the page and the first of the others; the rest are counted
	res, err := b.Study(ctx, tRuy, 2, 2)
	if err != nil || res.Chapters != 2 || res.Left != 3 || len(src.asked) != 2 {
		t.Errorf("max 2: %+v %v asked %v", res, err, src.asked)
	}
	// depth 0 is the page alone; a depth over MaxDepth is MaxDepth
	res, err = b.Study(ctx, tRuy, 0, 64)
	if err != nil || res.Chapters != 1 || res.Left != 0 {
		t.Errorf("depth 0: %+v %v", res, err)
	}
	res, err = b.Study(ctx, tRuy, 99, 0)
	if err != nil || res.Chapters != 4 {
		t.Errorf("depth 99: %+v %v", res, err)
	}
	deep := NewIndex([]string{"Chess Opening Theory/1. e4", "Chess Opening Theory/1. e4/1...e5", "Chess Opening Theory/1. e4/1...e5/2. Nf3", "Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6", "Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5"})
	pages := map[string]*Page{}
	for _, tt := range deep.Titles() {
		pages[tt] = stub(t, tt, "")
	}
	res, err = (&Builder{Pages: &mapSource{pages: pages}, Index: deep}).Study(ctx, Root, 99, 0)
	if err != nil || res.Chapters != 1+MaxDepth {
		t.Errorf("from the root, depth 99: %d chapters, %v", res.Chapters, err)
	}
	// a title that isn't in the index
	if _, err := b.Study(ctx, "Chess Opening Theory/1. h4", 1, 64); !errors.Is(err, ErrNotPosition) {
		t.Errorf("not in the index: %v", err)
	}
	// the first page failing is an error; so is the site being busy later; so is the context ending
	b.Pages.(*mapSource).fail = map[string]error{tRuy: errFailed.Wrap(ErrUnreachable)}
	if _, err := b.Study(ctx, tRuy, 1, 64); !errors.Is(err, ErrUnreachable) {
		t.Errorf("first page: %v", err)
	}
	b.Pages.(*mapSource).fail = map[string]error{tMorph: errBusy.Wrap(ErrBusy)}
	if _, err := b.Study(ctx, tRuy, 1, 64); !errors.Is(err, ErrBusy) {
		t.Errorf("busy: %v", err)
	}
	b.Pages.(*mapSource).fail = map[string]error{tBerl: context.Canceled}
	cctx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := b.Study(cctx, tRuy, 1, 64); err == nil {
		t.Error("a finished context should fail the study")
	}
	// another page failing is only named
	b.Pages.(*mapSource).fail = map[string]error{tMorph: errFailed.Wrap(ErrUnreachable)}
	if res, err := b.Study(ctx, tRuy, 1, 64); err != nil || !slices.Equal(res.Failed, []string{tStein, tMorph}) && !slices.Equal(res.Failed, []string{tMorph, tStein}) {
		t.Errorf("failed: %+v %v", res, err)
	}
}

func TestStudyOrientationAndTheStartPosition(t *testing.T) {
	ctx := context.Background()
	idx := NewIndex([]string{"Chess Opening Theory/1. e4", "Chess Opening Theory/1. e4/1...c5", "Chess Opening Theory/1. e4/1...c5/2. Nf3"})
	src := &mapSource{pages: map[string]*Page{
		Root:                                testPage(t, "root"),
		"Chess Opening Theory/1. e4":        testPage(t, "e4"),
		"Chess Opening Theory/1. e4/1...c5": stub(t, "Chess Opening Theory/1. e4/1...c5", "Sicilian", "Nf3:Open"),
		"Chess Opening Theory/1. e4/1...c5/2. Nf3": stub(t, "Chess Opening Theory/1. e4/1...c5/2. Nf3", "", "d6:x"),
	}}
	b := &Builder{Pages: src, Index: idx}
	orient := func(title string) string {
		res, err := b.Study(ctx, title, 0, 1)
		if err != nil {
			t.Fatal(err)
		}
		return regexp.MustCompile(`\[Orientation "(\w+)"\]`).FindStringSubmatch(res.PGN)[1]
	}
	// the side that made the page's last move: 1. e4 White, 1...c5 Black, 2. Nf3 White, the start White
	if a, b2, c, d := orient(Root), orient("Chess Opening Theory/1. e4"), orient("Chess Opening Theory/1. e4/1...c5"), orient("Chess Opening Theory/1. e4/1...c5/2. Nf3"); a != "white" || b2 != "white" || c != "black" || d != "white" {
		t.Errorf("orientations %s %s %s %s", a, b2, c, d)
	}
	// every chapter of one study has the study's orientation, the first page's: from 1...c5, White's chapter too
	res, err := b.Study(ctx, "Chess Opening Theory/1. e4/1...c5", 1, 64)
	if err != nil || strings.Count(res.PGN, `[Orientation "black"]`) != 2 {
		t.Errorf("%v\n%s", err, res.PGN)
	}

	// the start position: no moves, so the page's text is the comment before the first move, and the replies follow
	res, err = b.Study(ctx, Root, 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	trees, errs := pgn.ParseTree(res.PGN)
	if len(errs) != 0 || len(trees) != 1 {
		t.Fatalf("%v %d", errs, len(trees))
	}
	tr := trees[0]
	if !strings.Contains(tr.Comment, "The opening—roughly the first dozen moves") || !strings.Contains(tr.Comment, "Wikibooks contributors, CC BY-SA 4.0") {
		t.Errorf("comment: %s", tr.Comment)
	}
	if tr.Tags.Get("ChapterName") != "Starting position" || res.Name != "Chess Opening Theory: Starting position" || tr.Tags.Get("ECO") != "" {
		t.Errorf("chapter %q, study %q, eco %q", tr.Tags.Get("ChapterName"), res.Name, tr.Tags.Get("ECO"))
	}
	if len(tr.Moves) != 5 || tr.Moves[0].SAN != "e4" || tr.Moves[1].SAN != "d4" || tr.Moves[0].Comment != "King's Pawn opening" {
		t.Errorf("first moves: %d", len(tr.Moves))
	}
	// the table's line from the start: e4 e5 Nf3 … continues the first response
	if len(tr.Moves[0].Children) == 0 || tr.Moves[0].Children[0].SAN != "e5" {
		t.Errorf("the table's line after 1. e4")
	}
}

func TestStudyID(t *testing.T) {
	a, b := StudyID(tRuy), StudyID(tMorph)
	if !regexp.MustCompile(`^st-wb-[0-9a-f]{12}$`).MatchString(a) || a == b || a != StudyID(tRuy) {
		t.Errorf("ids %q %q", a, b)
	}
}

// cancelAfter is a page source that ends the request's context once it has given n pages, and still answers, as
// Cache.Get does (the fetch outlives the request, for the cache).
type cancelAfter struct {
	*mapSource
	n      int
	cancel context.CancelFunc
}

func (c *cancelAfter) Page(ctx context.Context, title string) (*Page, error) {
	p, err := c.mapSource.Page(ctx, title)
	if c.n--; c.n <= 0 {
		c.cancel()
	}
	return p, err
}

// A study whose request ends (the tab closed, the time limit) asks for no more pages and isn't made.
func TestStudyStopsWhenTheRequestEnds(t *testing.T) {
	b, src := ruyBuilder(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	b.Pages = &cancelAfter{mapSource: src, n: 2, cancel: cancel}
	if res, err := b.Study(ctx, tRuy, 2, 64); !errors.Is(err, context.Canceled) || res != nil {
		t.Errorf("Study = %+v, %v; want context.Canceled", res, err)
	}
	if len(src.asked) != 2 {
		t.Errorf("asked %v after the request ended; want the 2 pages before it", src.asked)
	}
}
