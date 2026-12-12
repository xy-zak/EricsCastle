package study

import (
	"encoding/json"
	"errors"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

func fixture(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile("../pgn/testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func newShelf(t *testing.T) (*Shelf, *store.Store) {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s := New(st)
	s.Now = func() time.Time { return time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC) }
	return s, st
}

// game is a one-game PGN: tags as name, value pairs, then the movetext.
func game(movetext string, tags ...string) string {
	var b strings.Builder
	for i := 0; i+1 < len(tags); i += 2 {
		b.WriteString("[" + tags[i] + " \"" + tags[i+1] + "\"]\n")
	}
	return b.String() + "\n" + movetext + "\n\n"
}

func mustImport(t *testing.T, s *Shelf, req ImportRequest) Result {
	t.Helper()
	res, err := s.Import(req, nil)
	if err != nil {
		t.Fatalf("Import: %v", err)
	}
	return res
}

func TestImportStudyFile(t *testing.T) {
	s, st := newShelf(t)
	res := mustImport(t, s, ImportRequest{PGN: fixture(t, "study.pgn"), Name: "my study.pgn", Language: "en", Topics: []string{"endgame"}})
	if res.Existing || len(res.Problems) != 0 {
		t.Fatalf("result = %+v", res)
	}
	m := res.Study
	if !strings.HasPrefix(m.ID, "st-im-") || len(m.ID) != len("st-im-")+12 {
		t.Errorf("id = %q", m.ID)
	}
	// the title is the StudyName; the Annotator is an address, which an import doesn't take as an author
	if m.Title != "My Study" || m.Author != "" || m.Language != "en" || m.Chapters != 3 || !m.Local {
		t.Errorf("study = %+v", m)
	}
	if m.Source.Kind != "import" || !m.Added.Equal(s.Now()) || !slices.Equal(m.Topics, []string{"endgame"}) || len(m.ECO) != 0 {
		t.Errorf("study = %+v", m)
	}
	d, err := s.Get(m.ID)
	if err != nil || len(d.Chapters) != 3 {
		t.Fatalf("Get = %+v, %v", d, err)
	}
	for i, want := range []ChapterInfo{
		{Number: 1, Name: "Chapter one", Orientation: "white", Start: "7k/8/8/8/8/8/8/R6K w - - 0 1", Plies: 3},
		{Number: 2, Name: "Chapter two", Orientation: "black", Start: "8/8/4k3/8/8/4K3/4P3/8 w - - 0 1", Plies: 0},
		{Number: 3, Name: "Chapter three", Orientation: "white", Start: pgn.StartFEN, Plies: 7},
	} {
		got := d.Chapters[i]
		got.ref = ""
		if want.game = i + 1; got != want { // each chapter's own game, in file order
			t.Errorf("chapter %d = %+v, want %+v", i+1, got, want)
		}
	}
	if b, err := st.ReadStudyPGN(m.ID); err != nil || !strings.Contains(string(b), "Chapter three") {
		t.Errorf("stored pgn: %v", err)
	}
	// the file is on the shelf for the store too
	if sm, err := st.Study(m.ID); err != nil || sm.Chapters != 3 || sm.Title != "My Study" {
		t.Errorf("store: %+v, %v", sm, err)
	}
}

func TestImportEcoAndAuthor(t *testing.T) {
	s, _ := newShelf(t)
	text := game("1. e4 e5 2. Nf3 Nc6 3. Bb5 *", "Event", "Ruy", "ECO", "C60", "Opening", "Ruy Lopez", "Annotator", "Some Author") +
		game("1. d4 d5 *", "Event", "QGD", "ECO", "D00", "Opening", "?") +
		game("1. e4 c5 *", "Event", "Sicilian", "ECO", "B20") +
		game("1. c4 *", "Event", "English", "ECO", "?")
	res := mustImport(t, s, ImportRequest{PGN: text, Name: "x.pgn"})
	if !slices.Equal(res.Study.ECO, []string{"B20", "C60", "D00"}) {
		t.Errorf("eco = %v", res.Study.ECO)
	}
	if res.Study.Author != "Some Author" {
		t.Errorf("author = %q", res.Study.Author)
	}
	d, _ := s.Get(res.Study.ID)
	if c := d.Chapters[0]; c.ECO != "C60" || c.Opening != "Ruy Lopez" {
		t.Errorf("chapter 1 = %+v", c)
	}
	if c := d.Chapters[1]; c.ECO != "D00" || c.Opening != "" {
		t.Errorf("chapter 2: ? is none: %+v", c)
	}
	if c := d.Chapters[3]; c.ECO != "" {
		t.Errorf("chapter 4: ? is none: %+v", c)
	}
	// a given author wins over the tag
	res2 := mustImport(t, s, ImportRequest{PGN: text, Name: "x.pgn", Author: " Eric "})
	if res2.Study.Author != "Some Author" || !res2.Existing {
		t.Errorf("the same text with an author: %+v", res2)
	}
	res3 := mustImport(t, s, ImportRequest{PGN: text + "\n", Name: "y.pgn", Author: " Eric ", Title: "Mine"})
	if res3.Study.Author != "Eric" || res3.Study.Title != "Mine" || res3.Existing {
		t.Errorf("a changed text with an author: %+v", res3)
	}
}

func TestImportTwiceIsTheSameStudy(t *testing.T) {
	s, st := newShelf(t)
	text := fixture(t, "study.pgn")
	first := mustImport(t, s, ImportRequest{PGN: text, Title: "First title", Topics: []string{"tactics"}})
	if _, err := s.Patch(first.Study.ID, nil, ptr("de"), nil); err != nil {
		t.Fatal(err)
	}
	// CRLF endings and a byte-order mark are the same text
	again := mustImport(t, s, ImportRequest{PGN: "\ufeff" + strings.ReplaceAll(text, "\n", "\r\n"), Title: "Another", Language: "fr"})
	if !again.Existing || again.Study.ID != first.Study.ID {
		t.Fatalf("again = %+v", again)
	}
	if again.Study.Title != "First title" || again.Study.Language != "de" || !slices.Equal(again.Study.Topics, []string{"tactics"}) {
		t.Errorf("the study changed: %+v", again.Study)
	}
	if all, _ := st.Studies(); len(all) != 1 {
		t.Errorf("%d studies", len(all))
	}
	if list, _ := s.List(Filter{}); len(list) != 1 {
		t.Errorf("%d listed", len(list))
	}
}

func TestImportBrokenGame(t *testing.T) {
	s, _ := newShelf(t)
	text := game("1. e4 e5 *", "Event", "good one") +
		game("1. e4 e5 2. Qxh7 *", "Event", "broken") +
		game("1. d4 d5 *", "Event", "good two")
	res := mustImport(t, s, ImportRequest{PGN: text, Name: "f.pgn"})
	if res.Study.Chapters != 2 {
		t.Fatalf("chapters = %d", res.Study.Chapters)
	}
	if len(res.Problems) != 1 || res.Problems[0].Game != 2 || res.Problems[0].Line < 5 || !strings.Contains(res.Problems[0].Error, "Qxh7") {
		t.Errorf("problems = %+v", res.Problems)
	}
	d, _ := s.Get(res.Study.ID)
	// numbers count the games that could be read
	if d.Chapters[0].Name != "good one" || d.Chapters[1].Name != "good two" || d.Chapters[1].Number != 2 {
		t.Errorf("chapters = %+v", d.Chapters)
	}
	c, err := s.Chapter(res.Study.ID, 2, nil)
	if err != nil || c.Name != "good two" || c.Moves[0].SAN != "d4" {
		t.Errorf("Chapter 2 = %+v, %v", c, err)
	}
}

// A variation that breaks is cut with a warning: the chapter is read, and the report says so.
func TestImportWarnings(t *testing.T) {
	s, _ := newShelf(t)
	text := game("1. e4 e5 (1... c5 2. Qxh7) 2. Nf3 *", "Event", "one")
	res := mustImport(t, s, ImportRequest{PGN: text})
	if res.Study.Chapters != 1 || len(res.Problems) != 1 || res.Problems[0].Game != 1 || res.Problems[0].Line != 3 {
		t.Fatalf("result = %+v", res)
	}
	c, err := s.Chapter(res.Study.ID, 1, nil)
	if err != nil || len(c.Warnings) != 1 || c.Warnings[0].Game != 1 || c.Warnings[0].Line != 3 {
		t.Errorf("chapter warnings = %+v, %v", c.Warnings, err)
	}
	// the chapter's line counts in the file, not in the game: after a first game, the second's warning is further down
	two := game("1. d4 *", "Event", "zero") + text
	res = mustImport(t, s, ImportRequest{PGN: two})
	c, _ = s.Chapter(res.Study.ID, 2, nil)
	if len(c.Warnings) != 1 || c.Warnings[0].Game != 2 || c.Warnings[0].Line != res.Problems[0].Line {
		t.Errorf("chapter warnings = %+v, report %+v", c.Warnings, res.Problems)
	}
}

func TestImportNothing(t *testing.T) {
	s, st := newShelf(t)
	for name, text := range map[string]string{
		"empty":      "",
		"blank":      "  \n\n \n",
		"junk":       "hello, this is not a game\n",
		"all broken": game("1. e4 e5 2. Qxh7 *", "Event", "broken"),
	} {
		res, err := s.Import(ImportRequest{PGN: text, Name: "x.pgn"}, nil)
		if err == nil {
			t.Errorf("%s: imported %+v", name, res)
		}
	}
	// the sentence for the broken one says why
	_, err := s.Import(ImportRequest{PGN: game("1. e4 e5 2. Qxh7 *", "Event", "broken")}, nil)
	if err == nil || !strings.Contains(err.Error(), "Qxh7") {
		t.Errorf("error = %v", err)
	}
	if all, _ := st.Studies(); len(all) != 0 {
		t.Errorf("%d studies were kept", len(all))
	}
}

func TestImportChecksLanguageAndTopics(t *testing.T) {
	s, st := newShelf(t)
	text := game("1. e4 *", "Event", "x")
	for _, req := range []ImportRequest{
		{PGN: text, Language: "english"},
		{PGN: text, Language: "pt_BR"},
		{PGN: text, Topics: []string{"cooking"}},
	} {
		if _, err := s.Import(req, nil); !errors.Is(err, store.ErrInvalid) {
			t.Errorf("Import(%+v) = %v", req, err)
		}
	}
	if all, _ := st.Studies(); len(all) != 0 {
		t.Errorf("%d studies were kept", len(all))
	}
	// a region subtag is a language too (store.ValidLang, the app's own rule)
	if res := mustImport(t, s, ImportRequest{PGN: text, Language: "pt-BR"}); res.Study.Language != "pt-BR" {
		t.Errorf("pt-BR: %+v", res.Study)
	}
}

func TestTitles(t *testing.T) {
	words := func(key string) (string, bool) {
		if key == "server.study.untitled" {
			return "Importierte Studie", true
		}
		return "", false
	}
	long := strings.Repeat("ä", store.MaxStudyTitle+50)
	for _, c := range []struct {
		name, text string
		req        ImportRequest
		want       string
	}{
		{"given", game("1. e4 *", "StudyName", "From tag"), ImportRequest{Title: "  Given  ", Name: "f.pgn"}, "Given"},
		{"StudyName", game("1. e4 *", "StudyName", "From tag", "Event", "Other: x"), ImportRequest{Name: "f.pgn"}, "From tag"},
		{"Event before the colon", game("1. e4 *", "Event", "Linares 1994: round 3"), ImportRequest{Name: "f.pgn"}, "Linares 1994"},
		{"Event without one", game("1. e4 *", "Event", "Casual game"), ImportRequest{Name: "f.pgn"}, "Casual game"},
		{"Event ?", game("1. e4 *", "Event", "?"), ImportRequest{Name: "C:\\books\\Endgames I.pgn"}, "Endgames I"},
		{"file name", game("1. e4 *"), ImportRequest{Name: "/home/eric/My Book.v2.pgn"}, "My Book.v2"},
		{"no name at all", game("1. e4 *"), ImportRequest{}, "Importierte Studie"},
		{"a long title", game("1. e4 *", "StudyName", long), ImportRequest{}, strings.Repeat("ä", store.MaxStudyTitle)},
	} {
		s, _ := newShelf(t)
		res, err := s.Import(c.req.with(c.text), words)
		if err != nil || res.Study.Title != c.want {
			t.Errorf("%s: title %q, %v; want %q", c.name, res.Study.Title, err, c.want)
		}
	}
	// without words, the sentence is English
	s, _ := newShelf(t)
	if res := mustImport(t, s, ImportRequest{PGN: game("1. e4 *")}); res.Study.Title != "Imported study" {
		t.Errorf("title = %q", res.Study.Title)
	}
}

func (r ImportRequest) with(text string) ImportRequest { r.PGN = text; return r }

func TestChapterNames(t *testing.T) {
	text := game("1. e4 *", "Event", "Book: Chapter A", "StudyName", "Book", "ChapterName", "Named") +
		game("1. e4 *", "Event", "Book: Event name", "StudyName", "Book") +
		game("1. e4 *", "Event", "London 1851", "White", "Anderssen", "Black", "Kieseritzky") +
		game("1. e4 *", "Event", "Casual", "White", "?", "Black", "?") +
		game("1. e4 *", "Event", "?", "White", "Anderssen", "Black", "?") +
		game("1. e4 *", "Event", "?", "White", "Anderssen", "Black", "Dufresne") +
		game("1. e4 *") +
		game("1. e4 *", "Event", "Book: ", "StudyName", "Book", "White", "A", "Black", "B") +
		game("1. e4 *", "Event", "Book: ", "StudyName", "Book")
	s, _ := newShelf(t)
	res := mustImport(t, s, ImportRequest{PGN: text})
	d, _ := s.Get(res.Study.ID)
	var got []string
	for _, c := range d.Chapters {
		got = append(got, c.Name)
	}
	want := []string{"Named", "Event name", "Anderssen – Kieseritzky", "Casual", "", "Anderssen – Dufresne", "", "A – B", ""}
	if !slices.Equal(got, want) {
		t.Errorf("names = %q\nwant    %q", got, want)
	}
}

func TestOrientation(t *testing.T) {
	text := game("1. e4 *", "Orientation", "black") + game("1. e4 *", "Orientation", "White") + game("1. e4 *", "Orientation", "sideways") + game("1. e4 *")
	s, _ := newShelf(t)
	d, _ := s.Get(mustImport(t, s, ImportRequest{PGN: text}).Study.ID)
	var got []string
	for _, c := range d.Chapters {
		got = append(got, c.Orientation)
	}
	if !slices.Equal(got, []string{"black", "white", "white", "white"}) {
		t.Errorf("orientations = %v", got)
	}
}

func TestChapterView(t *testing.T) {
	s, st := newShelf(t)
	res := mustImport(t, s, ImportRequest{PGN: fixture(t, "study.pgn")})
	id := res.Study.ID

	c, err := s.Chapter(id, 3, nil)
	if err != nil {
		t.Fatal(err)
	}
	if c.Number != 3 || c.Name != "Chapter three" || c.Orientation != "white" || c.Start != pgn.StartFEN || c.Result != "*" {
		t.Errorf("chapter = %+v", c)
	}
	if !strings.HasPrefix(c.Comment, "Open with a central pawn.") || !strings.Contains(c.Comment, "A second paragraph,\nover two lines.") ||
		len(c.Shapes) != 2 {
		t.Errorf("comment %q, shapes %+v", c.Comment, c.Shapes)
	}
	// the tree: 1. e4 e5 (1... c5 …) 2. Nf3 …
	if len(c.Moves) != 1 || c.Moves[0].SAN != "e4" || len(c.Moves[0].NAGs) != 1 || c.Moves[0].Comment != "Best by test." {
		t.Fatalf("moves = %+v", c.Moves)
	}
	reply := c.Moves[0].Children
	if len(reply) != 2 || reply[0].SAN != "e5" || reply[1].SAN != "c5" || len(reply[0].Children) != 1 || reply[0].Children[0].SAN != "Nf3" {
		t.Errorf("e4's replies = %+v", reply)
	}
	if len(c.Tags) < 10 || c.Tags[0] != (TagView{"Event", "My Study: Chapter three"}) {
		t.Errorf("tags = %+v", c.Tags)
	}
	if string(c.Side) != "{}" || len(c.Warnings) != 0 {
		t.Errorf("side %s, warnings %+v", c.Side, c.Warnings)
	}
	// the JSON the route sends
	b, err := json.Marshal(c)
	if err != nil || !strings.Contains(string(b), `"moves":[{"san":"e4"`) || !strings.Contains(string(b), `"tags":[{"name":"Event"`) {
		t.Errorf("json = %s, %v", b, err)
	}

	// a bare position: no moves, as an empty list
	c2, err := s.Chapter(id, 2, nil)
	if err != nil || c2.Moves == nil || len(c2.Moves) != 0 || c2.Orientation != "black" || c2.Shapes == nil {
		t.Errorf("chapter 2 = %+v, %v", c2, err)
	}
	// the set-up position's impossible castling right was dropped
	if c1, _ := s.Chapter(id, 1, nil); c1.Start != "7k/8/8/8/8/8/8/R6K w - - 0 1" || len(c1.Shapes) != 1 {
		t.Errorf("chapter 1 = %+v", c1)
	}

	// out of range, and no such study
	for _, n := range []int{0, 4, -1, 99} {
		if _, err := s.Chapter(id, n, nil); !errors.Is(err, store.ErrNotFound) {
			t.Errorf("Chapter(%d) = %v", n, err)
		}
	}
	if _, err := s.Chapter("st-li-zzzzzzzz", 1, nil); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("a missing study: %v", err)
	}
	if _, err := s.Chapter("../x", 1, nil); !errors.Is(err, store.ErrInvalid) {
		t.Errorf("a bad id: %v", err)
	}

	// Eric's side file comes with it
	if err := os.WriteFile(st.Root()+"/studies/"+id+".json", []byte(`{"read":[1]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if c, _ := s.Chapter(id, 1, nil); string(c.Side) != `{"read":[1]}` {
		t.Errorf("side = %s", c.Side)
	}
}

func TestIndexFindsSideLinesAndOtherStudies(t *testing.T) {
	s, _ := newShelf(t)
	a := mustImport(t, s, ImportRequest{PGN: fixture(t, "study.pgn")}).Study.ID
	other := game("1. e4 c5 2. c3 d5 *", "Event", "Alapin", "ChapterName", "The Alapin") +
		game("1. d4 d5 *", "Event", "QGD", "ChapterName", "The QGD")
	b := mustImport(t, s, ImportRequest{PGN: other, Title: "Anti-Sicilians"}).Study.ID

	// 1. e4 c5: a side line in study one's third chapter, and the mainline in study two's first
	key, _ := pgn.KeyFromFEN("rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2")
	hits, err := s.At(key)
	if err != nil {
		t.Fatal(err)
	}
	want := []Hit{
		{ID: b, Title: "Anti-Sicilians", Chapter: 1, Name: "The Alapin", Path: "2", Source: store.SourceImport},
		{ID: a, Title: "My Study", Chapter: 3, Name: "Chapter three", Path: "1.v1", Source: store.SourceImport},
	}
	if !slices.Equal(hits, want) {
		t.Errorf("hits = %+v\nwant   %+v", hits, want)
	}
	// deeper in the side line: 1. e4 c5 2. Nf3 d6 3. d4 — study one only, the path through the side line
	key, _ = pgn.KeyFromFEN("rnbqkbnr/pp2pppp/3p4/2p5/3PP3/5N2/PPP2PPP/RNBQKB1R b KQkq - 0 3")
	hits, _ = s.At(key)
	if len(hits) != 1 || hits[0].ID != a || hits[0].Path != "1.v1.3" {
		t.Errorf("hits = %+v", hits)
	}
	// the path leads to a node with that position
	c, _ := s.Chapter(a, 3, nil)
	tree, _ := pgn.ParseTree(game("1. e4 e5 (1... c5 2. Nf3 d6 (2... Nc6 3. d4) 3. d4) *"))
	if n, ok := tree[0].At("1.v1.3"); !ok || n.Key != key || c.Moves[0].SAN != "e4" {
		t.Errorf("At(1.v1.3) = %v %v", n, ok)
	}
	// a position reached twice in one chapter is listed once, at its first node
	twice := game("1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 *", "Event", "Loop")
	l := mustImport(t, s, ImportRequest{PGN: twice, Title: "Loop"}).Study.ID
	key, _ = pgn.KeyFromFEN("rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1")
	hits, _ = s.At(key)
	if len(hits) != 1 || hits[0].ID != l || hits[0].Path != "1" {
		t.Errorf("hits = %+v", hits)
	}
	// the usual start position isn't every chapter's: only the chapter that comes back to it has it, at its fourth move
	startKey, _ := pgn.KeyFromFEN(pgn.StartFEN)
	if hits, _ := s.At(startKey); len(hits) != 1 || hits[0].ID != l || hits[0].Path != "4" {
		t.Errorf("the start position: %+v", hits)
	}
	setup, _ := pgn.KeyFromFEN("8/8/4k3/8/8/4K3/4P3/8 w - - 0 1")
	if hits, _ := s.At(setup); len(hits) != 1 || hits[0].ID != a || hits[0].Chapter != 2 || hits[0].Path != "" {
		t.Errorf("a set-up position: %+v", hits)
	}
	if hits, _ := s.At("nonsense"); hits == nil || len(hits) != 0 {
		t.Errorf("nothing: %#v", hits)
	}
}

func TestIndexFollowsDeleteAndRestore(t *testing.T) {
	s, _ := newShelf(t)
	a := mustImport(t, s, ImportRequest{PGN: fixture(t, "study.pgn")}).Study.ID
	b := mustImport(t, s, ImportRequest{PGN: game("1. e4 c5 *", "Event", "Sicilian"), Title: "Sicilian"}).Study.ID
	key, _ := pgn.KeyFromFEN("rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2")
	if hits, _ := s.At(key); len(hits) != 2 {
		t.Fatalf("hits = %+v", hits)
	}
	trash, err := s.Delete(a)
	if err != nil || trash == "" {
		t.Fatal(trash, err)
	}
	if hits, _ := s.At(key); len(hits) != 1 || hits[0].ID != b {
		t.Errorf("after delete: %+v", hits)
	}
	if _, err := s.Get(a); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("Get after delete: %v", err)
	}
	if list, _ := s.List(Filter{}); len(list) != 1 || list[0].ID != b {
		t.Errorf("list after delete: %+v", list)
	}
	back, err := s.Restore(trash)
	if err != nil || back.ID != a || back.Title != "My Study" {
		t.Fatalf("Restore = %+v, %v", back, err)
	}
	hits, _ := s.At(key)
	if len(hits) != 2 || hits[0].ID != a || hits[0].Path != "1.v1" || hits[0].Name != "Chapter three" {
		t.Errorf("after restore: %+v", hits)
	}
	if d, err := s.Get(a); err != nil || len(d.Chapters) != 3 {
		t.Errorf("Get after restore: %+v, %v", d, err)
	}
	if _, err := s.Restore(trash); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("restoring twice: %v", err)
	}
	// restore over the study when it is back: 409's cause
	t2, _ := s.Delete(b)
	mustImport(t, s, ImportRequest{PGN: game("1. e4 c5 *", "Event", "Sicilian"), Title: "Sicilian"})
	if _, err := s.Restore(t2); !errors.Is(err, store.ErrExists) {
		t.Errorf("restore over: %v", err)
	}
}

// A shelf made after a restart reads the same studies from disk, and loads only when asked.
func TestShelfLoadsLazilyFromDisk(t *testing.T) {
	s, st := newShelf(t)
	id := mustImport(t, s, ImportRequest{PGN: fixture(t, "study.pgn")}).Study.ID

	counting := &countingStore{Store: st}
	fresh := New(counting)
	if counting.reads != 0 {
		t.Fatalf("New read the store %d times", counting.reads)
	}
	// adding to a shelf that isn't loaded doesn't load it
	fresh.Import(ImportRequest{PGN: game("1. d4 *", "Event", "Later")}, nil)
	if counting.reads != 0 {
		t.Fatalf("Import loaded the shelf: %d reads", counting.reads)
	}
	d, err := fresh.Get(id)
	if err != nil || len(d.Chapters) != 3 {
		t.Fatalf("Get = %+v, %v", d, err)
	}
	if list, _ := fresh.List(Filter{}); len(list) != 2 { // the first study and "Later"
		t.Errorf("%d studies", len(list))
	}
	key, _ := pgn.KeyFromFEN("rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2")
	if hits, _ := fresh.At(key); len(hits) != 1 {
		t.Errorf("hits = %+v", hits)
	}
	if n := fresh.ChapterNumber(id, "YzAbCdEf"); n != 3 {
		t.Errorf("ChapterNumber = %d", n)
	}
	if n := fresh.ChapterNumber(id, "nothere1"); n != 0 || fresh.ChapterNumber(id, "") != 0 {
		t.Errorf("ChapterNumber of none = %d", n)
	}
}

type countingStore struct {
	*store.Store
	mu    sync.Mutex
	reads int
}

func (c *countingStore) Studies() (map[string]store.StudyMeta, error) {
	c.mu.Lock()
	c.reads++
	c.mu.Unlock()
	return c.Store.Studies()
}

func TestPatch(t *testing.T) {
	s, st := newShelf(t)
	id := mustImport(t, s, ImportRequest{PGN: fixture(t, "study.pgn")}).Study.ID
	got, err := s.Patch(id, ptr("  New title "), ptr("de"), &[]string{"opening", "endgame"})
	if err != nil || got.Title != "New title" || got.Language != "de" || !slices.Equal(got.Topics, []string{"opening", "endgame"}) || got.Chapters != 3 {
		t.Fatalf("Patch = %+v, %v", got, err)
	}
	if m, _ := st.Study(id); m.Title != "New title" || m.Language != "de" {
		t.Errorf("store = %+v", m)
	}
	if d, _ := s.Get(id); d.Title != "New title" || len(d.Chapters) != 3 {
		t.Errorf("shelf = %+v", d)
	}
	// only what is given changes; a blank language is unknown
	got, err = s.Patch(id, nil, ptr(""), nil)
	if err != nil || got.Title != "New title" || got.Language != "" || len(got.Topics) != 2 {
		t.Errorf("Patch = %+v, %v", got, err)
	}
	for name, args := range map[string][3]any{
		"blank title":   {ptr("  "), nil, nil},
		"bad language":  {nil, ptr("German"), nil},
		"unknown topic": {nil, nil, &[]string{"stuff"}},
	} {
		title, _ := args[0].(*string)
		lang, _ := args[1].(*string)
		topics, _ := args[2].(*[]string)
		if _, err := s.Patch(id, title, lang, topics); !errors.Is(err, store.ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if d, _ := s.Get(id); d.Title != "New title" {
		t.Errorf("a refused change was kept: %+v", d)
	}
	if _, err := s.Patch("st-li-zzzzzzzz", ptr("x"), nil, nil); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("Patch of none: %v", err)
	}
	// a search finds the new title
	if list, _ := s.List(Filter{Q: "new TITLE"}); len(list) != 1 {
		t.Errorf("list = %+v", list)
	}
	if list, _ := s.List(Filter{Q: "my study"}); len(list) != 0 {
		t.Errorf("the old title still finds it: %+v", list)
	}
}

func ptr[T any](v T) *T { return &v }

func TestList(t *testing.T) {
	s, _ := newShelf(t)
	mk := func(title, author, lang string, topics []string, chapters ...string) string {
		var text string
		for _, c := range chapters {
			text += game("1. e4 *", "ChapterName", c)
		}
		res := mustImport(t, s, ImportRequest{PGN: text, Title: title, Author: author, Language: lang, Topics: topics})
		return res.Study.ID
	}
	zebra := mk("Zebra openings", "", "en", []string{"opening"}, "Intro")
	muller := mk("Endspiel-Technik", "Hans Müller", "de", []string{"endgame"}, "Der Turm", "Läufer")
	apple := mk("apple tactics", "A. Person", "", []string{"tactics", "middlegame"}, "Pins", "Forks")
	lichess, err := s.AddLichess("ABCDEFGH", game("1. e4 *", "StudyName", "From Lichess", "Annotator", "https://lichess.org/@/someone"), time.Time{}, nil)
	if err != nil {
		t.Fatal(err)
	}

	ids := func(f Filter) []string {
		list, err := s.List(f)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, i := range list {
			out = append(out, i.ID)
		}
		return out
	}
	all := ids(Filter{})
	if !slices.Equal(all, []string{apple, muller, lichess.Study.ID, zebra}) { // sorted by title, ignoring case
		t.Errorf("all = %v", all)
	}
	for name, c := range map[string]struct {
		f    Filter
		want []string
	}{
		"title":           {Filter{Q: "ZEBRA"}, []string{zebra}},
		"author":          {Filter{Q: "hans"}, []string{muller}},
		"accent folded":   {Filter{Q: "muller"}, []string{muller}},
		"accent typed":    {Filter{Q: "MÜLLER läufer"}, []string{muller}},
		"chapter name":    {Filter{Q: "forks"}, []string{apple}},
		"umlaut in name":  {Filter{Q: "laufer"}, []string{muller}},
		"two words":       {Filter{Q: "apple pins"}, []string{apple}},
		"words not there": {Filter{Q: "apple zebra"}, nil},
		"nothing":         {Filter{Q: "xyzzy"}, nil},
		"language de":     {Filter{Language: "de"}, []string{muller}},
		"language en":     {Filter{Language: "en"}, []string{zebra}},
		"language none":   {Filter{Language: "none"}, []string{apple, lichess.Study.ID}},
		"topic":           {Filter{Topic: "tactics"}, []string{apple}},
		"second topic":    {Filter{Topic: "middlegame"}, []string{apple}},
		"source":          {Filter{Source: "lichess"}, []string{lichess.Study.ID}},
		"source import":   {Filter{Source: "import"}, []string{apple, muller, zebra}},
		"combined":        {Filter{Language: "none", Source: "import"}, []string{apple}},
	} {
		if got := ids(c.f); !slices.Equal(got, c.want) {
			t.Errorf("%s: %v, want %v", name, got, c.want)
		}
	}
}

func TestFold(t *testing.T) {
	for in, want := range map[string]string{
		"Müller": "muller", "Eröffnung": "eroffnung", "Straße": "strasse", "Ça va": "ca va", "ŁÓDŹ": "lodz", "plain": "plain", "": "",
	} {
		if got := fold(in); got != want {
			t.Errorf("fold(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestAddLichess(t *testing.T) {
	s, st := newShelf(t)
	text := game("1. e4 e5 *", "Event", "Fundamentals: Intro", "StudyName", "Fundamentals", "ChapterName", "Intro",
		"ChapterURL", "https://lichess.org/study/ABCDEFGH/chAPtEr1", "Annotator", "https://lichess.org/@/Some_One", "ECO", "C20") +
		game("1. d4 d5 *", "Event", "Fundamentals: Two", "StudyName", "Fundamentals", "ChapterName", "Two",
			"ChapterURL", "https://lichess.org/study/ABCDEFGH/chAPtEr2", "Annotator", "https://lichess.org/@/Some_One", "Orientation", "black")
	mod := time.Date(2026, 11, 20, 8, 0, 0, 0, time.UTC)
	res, err := s.AddLichess("ABCDEFGH", text, mod, nil)
	if err != nil || res.Existing {
		t.Fatal(res, err)
	}
	m := res.Study
	if m.ID != "st-li-ABCDEFGH" || m.Title != "Fundamentals" || m.Author != "Some_One" || m.Chapters != 2 || m.Language != "" ||
		!slices.Equal(m.ECO, []string{"C20"}) || !slices.Equal(m.Topics, []string{}) {
		t.Errorf("study = %+v", m)
	}
	if src := m.Source; src.Kind != "lichess" || src.URL != "https://lichess.org/study/ABCDEFGH" || src.Study != "ABCDEFGH" ||
		!src.Fetched.Equal(s.Now()) || !src.Modified.Equal(mod) {
		t.Errorf("source = %+v", src)
	}
	if n := s.ChapterNumber(m.ID, "chAPtEr2"); n != 2 {
		t.Errorf("ChapterNumber = %d", n)
	}
	d, _ := s.Get(m.ID)
	if d.Chapters[1].Orientation != "black" || d.Chapters[0].Name != "Intro" {
		t.Errorf("chapters = %+v", d.Chapters)
	}
	// the same study again is the one here, unchanged
	again, err := s.AddLichess("ABCDEFGH", text+"\n\n"+game("1. c4 *"), time.Time{}, nil)
	if err != nil || !again.Existing || again.Study.Chapters != 2 || !again.Study.Source.Modified.Equal(mod) {
		t.Errorf("again = %+v, %v", again, err)
	}
	if b, _ := st.ReadStudyPGN(m.ID); strings.Contains(string(b), "c4") {
		t.Error("the stored study was rewritten")
	}
	// a bad id for a file name never gets here, but the store checks all the same
	if _, err := s.AddLichess("../x", text, mod, nil); !errors.Is(err, store.ErrInvalid) {
		t.Errorf("a bad id: %v", err)
	}
	if _, err := s.AddLichess("ZZZZZZZZ", "nothing", mod, nil); err == nil {
		t.Error("a text with no game was added")
	}
}

func TestPGNIsTheFile(t *testing.T) {
	s, _ := newShelf(t)
	text := game("1. e4 e5 ( 1... c5 ) *", "Event", "x")
	id := mustImport(t, s, ImportRequest{PGN: strings.TrimRight(text, "\n")}).Study.ID
	b, err := s.PGN(id)
	if err != nil || string(b) != strings.TrimRight(text, "\n")+"\n" {
		t.Errorf("PGN = %q, %v", b, err)
	}
	if _, err := s.PGN("st-li-zzzzzzzz"); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("PGN of none: %v", err)
	}
}

// A study whose file has gone from the folder is still listed, so it can be deleted.
func TestStudyWithoutItsFile(t *testing.T) {
	s, st := newShelf(t)
	id := mustImport(t, s, ImportRequest{PGN: game("1. e4 *", "Event", "x")}).Study.ID
	os.Remove(st.Root() + "/studies/" + id + ".pgn")
	fresh := New(st)
	d, err := fresh.Get(id)
	if err != nil || len(d.Chapters) != 0 {
		t.Fatalf("Get = %+v, %v", d, err)
	}
	if _, err := fresh.Chapter(id, 1, nil); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("Chapter = %v", err)
	}
	if key, err := fresh.Delete(id); err != nil || key == "" {
		t.Errorf("Delete = %q, %v", key, err)
	}
}

// Importing at the same time from several goroutines is safe.
func TestShelfConcurrent(t *testing.T) {
	s, _ := newShelf(t)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			text := game("1. e4 e5 *", "Event", "Shared") + game("1. d4 *", "Event", strings.Repeat("x", i+1))
			if _, err := s.Import(ImportRequest{PGN: text}, nil); err != nil {
				t.Error(err)
			}
			s.List(Filter{})
			s.At("x")
		}()
	}
	wg.Wait()
	if list, _ := s.List(Filter{}); len(list) != 8 {
		t.Errorf("%d studies", len(list))
	}
}

// A game that can't be read has no chapter: the chapters after it open their own games, and a note on one is
// exported into its own game.
func TestChapterAfterAnUnreadableGame(t *testing.T) {
	s, _ := newShelf(t)
	text := game("1. e4 e5 *", "Event", "one") + game("1. e4 Qxh7 *", "Event", "two") + game("1. d4 d5 2. c4 *", "Event", "three", "ChapterName", "Third")
	res := mustImport(t, s, ImportRequest{PGN: text})
	if res.Study.Chapters != 2 {
		t.Fatalf("chapters = %d, want 2 (game 2 can't be read)", res.Study.Chapters)
	}
	c, err := s.Chapter(res.Study.ID, 2, nil)
	if err != nil || c.Name != "Third" || len(c.Moves) == 0 || c.Moves[0].SAN != "d4" {
		t.Fatalf("chapter 2 = %+v, %v; want game three", c, err)
	}
	d5 := c.Moves[0].Children[0]
	if _, err := s.SetNote(res.Study.ID, 2, d5.Key, "c2c4", "The Queen's Gambit."); err != nil {
		t.Fatal(err)
	}
	out, err := s.PGN(res.Study.ID)
	if err != nil {
		t.Fatal(err)
	}
	three := string(out)[strings.Index(string(out), `[Event "three"]`):]
	if !strings.Contains(three, "The Queen's Gambit.") || strings.Count(string(out), "The Queen's Gambit.") != 1 {
		t.Errorf("the note isn't in game three alone:\n%s", out)
	}
}
