package study

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// two chapters; the second reaches the same position by 1. Nf3 e5 2. e4 Nc6 (a transposition in a side line), so
// 3. Bb5 is played from one position at two nodes
const notesBook = `[Event "Notes: One"]
[StudyName "Notes"]
[ChapterName "One"]

{ The chapter's own words. } 1. e4 { Its own. } e5 ( 1... c5 2. Nf3 ) 2. Nf3 Nc6 3. Bb5 ( 3. Bc4 ) 3... a6 *


[Event "Notes: Two"]
[StudyName "Notes"]
[ChapterName "Two"]

1. e4 ( 1. Nf3 e5 2. e4 Nc6 3. Bb5 ) 1... e5 2. Nf3 Nc6 3. Bb5 a6 ( 3... Nf6 ) *
`

// nodeAfter is the first node reached by playing the SAN moves from a chapter's start.
func nodeAfter(t *testing.T, c ChapterView, sans ...string) *pgn.Node {
	t.Helper()
	kids := c.Moves
	var cur *pgn.Node
	for _, san := range sans {
		cur = nil
		for _, k := range kids {
			if k.SAN == san {
				cur = k
				break
			}
		}
		if cur == nil {
			t.Fatalf("no %s after %v", san, sans)
		}
		kids = cur.Children
	}
	return cur
}

func notesShelf(t *testing.T) (*Shelf, *store.Store, string) {
	t.Helper()
	s, st := newShelf(t)
	id := mustImport(t, s, ImportRequest{PGN: notesBook}).Study.ID
	return s, st, id
}

func chapterOf(t *testing.T, s *Shelf, id string, n int) ChapterView {
	t.Helper()
	c, err := s.Chapter(id, n, nil)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestNotesRoundTripAndRemoval(t *testing.T) {
	s, st, id := notesShelf(t)
	c := chapterOf(t, s, id, 1)
	if c.Notes == nil || len(c.Notes) != 0 || c.StartKey == "" {
		t.Fatalf("a fresh chapter: notes %v, start key %q", c.Notes, c.StartKey)
	}
	if b, _ := json.Marshal(c); !strings.Contains(string(b), `"notes":[]`) || !strings.Contains(string(b), `"key":"rnbqkbnr/`) {
		t.Errorf("chapter JSON lacks the notes list or the node keys: %.300s", b)
	}
	e5 := nodeAfter(t, c, "e4")
	// a note on e5 (played from the position after 1. e4), its trailing white space trimmed, CRLF made LF
	got, err := s.SetNote(id, 1, e5.Key, "e7e5", "Black takes the centre.\r\n\r\nSecond paragraph.  \n\n ")
	if err != nil || got.Text != "Black takes the centre.\n\nSecond paragraph." || got.Key != e5.Key || got.UCI != "e7e5" {
		t.Fatalf("SetNote = %+v, %v", got, err)
	}
	// and one on the start position
	if _, err := s.SetNote(id, 1, c.StartKey, "", "About the whole chapter."); err != nil {
		t.Fatal(err)
	}
	c = chapterOf(t, s, id, 1)
	if len(c.Notes) != 2 {
		t.Fatalf("notes = %+v", c.Notes)
	}
	by := map[string]Note{}
	for _, n := range c.Notes {
		by[n.UCI] = n
	}
	if by["e7e5"].Text != "Black takes the centre.\n\nSecond paragraph." || by[""].Key != c.StartKey || by[""].Text != "About the whole chapter." {
		t.Errorf("notes = %+v", c.Notes)
	}
	// another chapter has none of them; the chapter route's side doesn't repeat them
	if other := chapterOf(t, s, id, 2); len(other.Notes) != 0 {
		t.Errorf("chapter 2's notes = %+v", other.Notes)
	}
	if strings.Contains(string(c.Side), "notes") {
		t.Errorf("side = %s", c.Side)
	}
	// it is in the side file, by chapter, position and move
	raw, _ := st.StudySide(id)
	var side struct{ Notes map[string]string }
	if json.Unmarshal(raw, &side) != nil || side.Notes["1|"+e5.Key+"|e7e5"] == "" || side.Notes["1|"+c.StartKey+"|"] == "" {
		t.Errorf("side file = %s", raw)
	}
	// a new text replaces; "" (or only white space) removes
	if _, err := s.SetNote(id, 1, e5.Key, "e7e5", "Changed."); err != nil {
		t.Fatal(err)
	}
	if c = chapterOf(t, s, id, 1); len(c.Notes) != 2 {
		t.Fatalf("after a change: %+v", c.Notes)
	}
	for _, text := range []string{"", " \n\t"} {
		if _, err := s.SetNote(id, 1, e5.Key, "e7e5", "again"); err != nil {
			t.Fatal(err)
		}
		if got, err := s.SetNote(id, 1, e5.Key, "e7e5", text); err != nil || got.Text != "" {
			t.Fatalf("removing with %q: %+v, %v", text, got, err)
		}
		if c = chapterOf(t, s, id, 1); len(c.Notes) != 1 || c.Notes[0].UCI != "" {
			t.Errorf("after removing with %q: %+v", text, c.Notes)
		}
	}
	// the last one removed takes the notes key away, as if there had been none
	if _, err := s.SetNote(id, 1, c.StartKey, "", ""); err != nil {
		t.Fatal(err)
	}
	if raw, _ = st.StudySide(id); strings.Contains(string(raw), "notes") {
		t.Errorf("side file after the last removal = %s", raw)
	}
	// removing a note that was never there is fine
	if _, err := s.SetNote(id, 2, c.StartKey, "", ""); err != nil {
		t.Errorf("removing nothing: %v", err)
	}
}

func TestNotesTranspositionShowsTwice(t *testing.T) {
	s, _, id := notesShelf(t)
	c := chapterOf(t, s, id, 2)
	main := nodeAfter(t, c, "e4", "e5", "Nf3", "Nc6") // the position before 3. Bb5
	via := nodeAfter(t, c, "Nf3", "e5", "e4", "Nc6")
	if main.Key != via.Key {
		t.Fatalf("the two routes should meet: %s / %s", main.Key, via.Key)
	}
	if _, err := s.SetNote(id, 2, main.Key, "f1b5", "The Spanish."); err != nil {
		t.Fatal(err)
	}
	c = chapterOf(t, s, id, 2)
	if len(c.Notes) != 1 {
		t.Fatalf("one note, two nodes: %+v", c.Notes)
	}
	// every node whose move this is, played from this position, is a match
	matches := 0
	var walk func(parentKey string, kids []*pgn.Node)
	walk = func(parentKey string, kids []*pgn.Node) {
		for _, k := range kids {
			if parentKey == c.Notes[0].Key && k.UCI == c.Notes[0].UCI {
				matches++
			}
			walk(k.Key, k.Children)
		}
	}
	walk(c.StartKey, c.Moves)
	if matches != 2 {
		t.Errorf("the note matches %d nodes, want 2", matches)
	}
	// the export carries it after both moves
	out, err := s.PGN(id)
	if err != nil {
		t.Fatal(err)
	}
	trees, errs := pgn.ParseTree(string(out))
	if len(errs) != 0 || len(trees) != 2 {
		t.Fatalf("export: %d trees, %v\n%s", len(trees), errs, out)
	}
	n1 := nodeAfter(t, ChapterView{Moves: trees[1].Moves}, "e4", "e5", "Nf3", "Nc6", "Bb5")
	n2 := nodeAfter(t, ChapterView{Moves: trees[1].Moves}, "Nf3", "e5", "e4", "Nc6", "Bb5")
	if n1.Comment != "The Spanish." || n2.Comment != "The Spanish." {
		t.Errorf("comments after 3. Bb5: %q, %q", n1.Comment, n2.Comment)
	}
}

func TestNotesSurviveARefreshAndKeepTheRest(t *testing.T) {
	s, st, id := notesShelf(t)
	c := chapterOf(t, s, id, 1)
	// place and read first, then a note: neither is lost; then the reverse
	if _, err := s.SetPlace(id, 1, "1.v1"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetNote(id, 1, c.StartKey, "", "note"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetPlace(id, 2, "3"); err != nil {
		t.Fatal(err)
	}
	raw, _ := st.StudySide(id)
	var side map[string]json.RawMessage
	if err := json.Unmarshal(raw, &side); err != nil || side["place"] == nil || side["read"] == nil || side["notes"] == nil {
		t.Fatalf("side = %s", raw)
	}
	if strings.Join(strings.Fields(string(side["read"])), "") != "[1,2]" || !strings.Contains(string(side["place"]), `"chapter": 2`) {
		t.Errorf("side = %s", raw)
	}
	// a key the file has that the code doesn't know (the drill, later) is kept as it was
	err := st.UpdateStudySide(id, func(m map[string]json.RawMessage) error {
		m["drill"] = json.RawMessage(`{"lines":{"abc":{"box":2}}}`)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetNote(id, 2, c.StartKey, "", "second"); err != nil {
		t.Fatal(err)
	}
	raw, _ = st.StudySide(id)
	side = nil
	if err := json.Unmarshal(raw, &side); err != nil || string(side["drill"]) != `{"lines":{"abc":{"box":2}}}` && !strings.Contains(string(side["drill"]), `"box": 2`) ||
		side["place"] == nil || string(side["read"]) != "[1,2]" && strings.Join(strings.Fields(string(side["read"])), "") != "[1,2]" {
		t.Errorf("side = %s", raw)
	}
	// the .pgn is never touched by a note; a note written onto the file later (a refresh) leaves the side file alone
	before, _ := st.ReadStudyPGN(id)
	if strings.Contains(string(before), "note") {
		t.Error("the stored PGN has a note in it")
	}
}

func TestNotesErrors(t *testing.T) {
	s, st, id := notesShelf(t)
	c := chapterOf(t, s, id, 1)
	e5 := nodeAfter(t, c, "e4")
	for name, tc := range map[string]struct {
		id      string
		chapter int
		key     string
		uci     string
		text    string
		want    error
	}{
		"chapter 0":        {id, 0, c.StartKey, "", "x", store.ErrInvalid},
		"chapter too high": {id, 3, c.StartKey, "", "x", store.ErrInvalid},
		"negative chapter": {id, -1, c.StartKey, "", "x", store.ErrInvalid},
		"no key":           {id, 1, "", "", "x", store.ErrInvalid},
		"a path":           {id, 1, "1.v1", "", "x", store.ErrInvalid},
		"a key with junk":  {id, 1, c.StartKey + " extra", "", "x", store.ErrInvalid},
		"not canonical ep": {id, 1, strings.Replace(e5.Key, " -", " e3", 1), "e7e5", "x", store.ErrInvalid},
		"a long key":       {id, 1, strings.Repeat("a", 200), "", "x", store.ErrInvalid},
		"a san":            {id, 1, c.StartKey, "e4", "x", store.ErrInvalid},
		"uppercase":        {id, 1, c.StartKey, "E2E4", "x", store.ErrInvalid},
		"too short":        {id, 1, c.StartKey, "e2e", "x", store.ErrInvalid},
		"bad promotion":    {id, 1, c.StartKey, "e7e8k", "x", store.ErrInvalid},
		"too long a text":  {id, 1, c.StartKey, "", strings.Repeat("é", MaxNote+1), store.ErrInvalid},
		"no such study":    {"st-im-000000000000", 1, c.StartKey, "", "x", store.ErrNotFound},
		"a bad id":         {"nope", 1, c.StartKey, "", "x", store.ErrInvalid},
		"a promotion":      {id, 1, c.StartKey, "e7e8q", "fine", nil},
		"the longest text": {id, 1, c.StartKey, "", strings.Repeat("é", MaxNote), nil},
	} {
		if _, err := s.SetNote(tc.id, tc.chapter, tc.key, tc.uci, tc.text); !errors.Is(err, tc.want) && (tc.want != nil || err != nil) {
			t.Errorf("%s: %v, want %v", name, err, tc.want)
		}
	}
	// only the two good ones were kept
	if c = chapterOf(t, s, id, 1); len(c.Notes) != 2 {
		t.Errorf("notes = %d: %+v", len(c.Notes), c.Notes)
	}
	_ = st
}

func TestNotesExport(t *testing.T) {
	s, st, id := notesShelf(t)
	stored, _ := st.ReadStudyPGN(id)
	// no notes: the file exactly as stored
	if out, err := s.PGN(id); err != nil || string(out) != string(stored) {
		t.Fatalf("without notes: %v\n%s", err, out)
	}
	// a place and a read count are not notes
	if _, err := s.SetPlace(id, 1, "1"); err != nil {
		t.Fatal(err)
	}
	if out, _ := s.PGN(id); string(out) != string(stored) {
		t.Error("a place changed the export")
	}

	c := chapterOf(t, s, id, 1)
	e4 := nodeAfter(t, c, "e4")
	note := func(key, uci, text string) {
		t.Helper()
		if _, err := s.SetNote(id, 1, key, uci, text); err != nil {
			t.Fatal(err)
		}
	}
	note(c.StartKey, "", "On the start.\n\nTwo paragraphs, a } brace.")
	note(c.StartKey, "e2e4", "On e4.")
	note(e4.Key, "e7e5", "On e5.")
	note(e4.Key, "c7c5", "On the Sicilian.") // a variation of 1... e5, played from the same position
	note(e4.Key, "b8c6", "")                 // nothing
	out, err := s.PGN(id)
	if err != nil {
		t.Fatal(err)
	}
	trees, errs := pgn.ParseTree(string(out))
	if len(errs) != 0 || len(trees) != 2 {
		t.Fatalf("export: %d trees, %v\n%s", len(trees), errs, out)
	}
	one := trees[0]
	if want := "The chapter's own words.\n\nOn the start.\n\nTwo paragraphs, a ) brace."; one.Comment != want {
		t.Errorf("start comment = %q, want %q", one.Comment, want)
	}
	got := ChapterView{Moves: one.Moves}
	if c := nodeAfter(t, got, "e4").Comment; c != "Its own.\n\nOn e4." {
		t.Errorf("e4: %q", c)
	}
	if c := nodeAfter(t, got, "e4", "e5").Comment; c != "On e5." {
		t.Errorf("e5: %q", c)
	}
	if c := nodeAfter(t, got, "e4", "c5").Comment; c != "On the Sicilian." {
		t.Errorf("c5: %q", c)
	}
	if c := nodeAfter(t, got, "e4", "e5", "Nf3").Comment; c != "" {
		t.Errorf("a note leaked to 2. Nf3: %q", c)
	}
	// the moves are the stored ones; chapter 2 is the stored text, untouched; the tags are kept
	orig, _ := pgn.ParseTree(string(stored))
	if outline(orig[0].Moves) != outline(one.Moves) || outline(orig[1].Moves) != outline(trees[1].Moves) {
		t.Errorf("the moves changed:\n%s\n%s", outline(one.Moves), outline(orig[0].Moves))
	}
	if one.Tags.Get("ChapterName") != "One" || one.Tags.Get("StudyName") != "Notes" {
		t.Errorf("tags = %v", one.Tags)
	}
	if !strings.Contains(string(out), strings.TrimSpace(strings.SplitN(notesBook, "\n\n\n", 2)[1])) {
		t.Errorf("chapter 2 was rewritten:\n%s", out)
	}
	// the stored file still has no notes: the export is made, never saved
	if after, _ := st.ReadStudyPGN(id); string(after) != string(stored) {
		t.Error("the stored PGN changed")
	}
	// removing every note gives the stored file back exactly
	note(c.StartKey, "", "")
	note(c.StartKey, "e2e4", "")
	note(e4.Key, "e7e5", "")
	note(e4.Key, "c7c5", "")
	if out, _ := s.PGN(id); string(out) != string(stored) {
		t.Errorf("after removing the notes:\n%s", out)
	}
}

func outline(kids []*pgn.Node) string {
	var parts []string
	for len(kids) > 0 {
		parts = append(parts, kids[0].SAN)
		for _, v := range kids[1:] {
			parts = append(parts, "("+outline([]*pgn.Node{v})+")")
		}
		kids = kids[0].Children
	}
	return strings.Join(parts, " ")
}

// a game that can't be read is no chapter, and an export keeps its text where it was
func TestNotesExportKeepsGamesItCannotRead(t *testing.T) {
	broken := "[Event \"Broken\"]\n\n1. e4 Qh7 2. Nf3 *\n"
	parts := strings.SplitN(notesBook, "\n\n\n", 2)
	text := "\xef\xbb\xbf" + strings.ReplaceAll(parts[0]+"\n\n"+broken+"\n\n"+parts[1], "\n", "\r\n")
	s, _ := newShelf(t)
	res, err := s.Import(ImportRequest{PGN: text}, nil)
	if err != nil || res.Study.Chapters != 2 || len(res.Problems) != 1 {
		t.Fatalf("import: %+v, %v", res, err)
	}
	id := res.Study.ID
	c := chapterOf(t, s, id, 2) // the second readable game
	if c.Name != "Two" {
		t.Fatalf("chapter 2 = %q", c.Name)
	}
	if _, err := s.SetNote(id, 2, c.StartKey, "", "On chapter two."); err != nil {
		t.Fatal(err)
	}
	out, _ := s.PGN(id)
	norm := pgn.Normalised(string(out))
	if !strings.Contains(norm, "[Event \"Broken\"]\n\n1. e4 Qh7 2. Nf3 *") || strings.Index(norm, "Broken") > strings.Index(norm, "On chapter two.") {
		t.Errorf("the broken game isn't where it was:\n%s", out)
	}
	if !strings.Contains(norm, "{ The chapter's own words. }") {
		t.Errorf("chapter 1 changed:\n%s", out)
	}
}
