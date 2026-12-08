package study

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"ericscastle/internal/store"
)

// chap is one chapter of a Lichess study, with its own Lichess id.
func chap(ref, name string) string {
	return game("1. e4 e5 2. Nf3 *", "Event", "Fund: "+name, "StudyName", "Fund", "ChapterName", name,
		"ChapterURL", "https://lichess.org/study/ABCDEFGH/"+ref, "Annotator", "https://lichess.org/@/Some_One")
}

// remapShelf is a Lichess study of the chapters (by ref, named by it), with a note in each ("note-<ref>"), the
// place in chapter placeAt and chapters 1..read read.
func remapShelf(t *testing.T, refs []string, placeAt int, read ...int) (*Shelf, *store.Store, string) {
	t.Helper()
	s, st := newShelf(t)
	var text strings.Builder
	for _, r := range refs {
		text.WriteString(chap(r, "C-"+r))
	}
	res, err := s.AddLichess("ABCDEFGH", text.String(), time.Time{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	id := res.Study.ID
	start := chapterOf(t, s, id, 1).StartKey
	for i, r := range refs {
		if _, err := s.SetNote(id, i+1, start, "", "note-"+r); err != nil {
			t.Fatal(err)
		}
	}
	for _, n := range read {
		if _, err := s.SetPlace(id, n, ""); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.SetPlace(id, placeAt, "0.1"); err != nil {
		t.Fatal(err)
	}
	return s, st, id
}

// notesByChapter is the notes of every chapter of the study, as chapter number → text (the position is the start's).
func notesByChapter(t *testing.T, s *Shelf, id string) map[int]string {
	t.Helper()
	d, err := s.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	out := map[int]string{}
	for _, c := range d.Chapters {
		for _, n := range chapterOf(t, s, id, c.Number).Notes {
			out[c.Number] = n.Text
		}
	}
	return out
}

func sideField[T any](t *testing.T, st *store.Store, id, field string) T {
	t.Helper()
	var side map[string]json.RawMessage
	raw, _ := st.StudySide(id)
	_ = json.Unmarshal(raw, &side)
	var v T
	if b, ok := side[field]; ok {
		if err := json.Unmarshal(b, &v); err != nil {
			t.Fatal(err)
		}
	}
	return v
}

func refresh(t *testing.T, s *Shelf, id string, refs ...string) Info {
	t.Helper()
	var text strings.Builder
	for _, r := range refs {
		text.WriteString(chap(r, "C-"+r))
	}
	in, changed, err := s.Refresh(id, text.String(), time.Time{}, nil)
	if err != nil || !changed {
		t.Fatalf("Refresh = %v, %v", changed, err)
	}
	return in
}

func TestRefreshInsertedChapterMovesNotesPlaceAndRead(t *testing.T) {
	s, st, id := remapShelf(t, []string{"aaaaaaaa", "bbbbbbbb", "cccccccc"}, 3, 1, 3)
	in := refresh(t, s, id, "aaaaaaaa", "nnnnnnnn", "bbbbbbbb", "cccccccc") // a new chapter at 2
	want := map[int]string{1: "note-aaaaaaaa", 3: "note-bbbbbbbb", 4: "note-cccccccc"}
	got := notesByChapter(t, s, id)
	if len(got) != 3 || got[1] != want[1] || got[3] != want[3] || got[4] != want[4] {
		t.Errorf("notes = %v, want %v", got, want)
	}
	if in.Place == nil || in.Place.Chapter != 4 || in.Place.Path != "0.1" {
		t.Errorf("place = %+v", in.Place)
	}
	if r := sideField[[]int](t, st, id, "read"); !slices.Equal(r, []int{1, 4}) || in.Read != 2 {
		t.Errorf("read = %v (%d)", r, in.Read)
	}
	if sideField[map[string]string](t, st, id, "orphans") != nil {
		t.Error("orphans for a study that lost nothing")
	}
	// the export puts the note in the game it belongs to: the chapter that was 3rd is now 4th
	out, err := s.PGN(id)
	if err != nil {
		t.Fatal(err)
	}
	games := strings.Split(string(out), "[Event ")
	if len(games) != 5 || !strings.Contains(games[4], "note-cccccccc") || strings.Contains(games[3], "note-cccccccc") {
		t.Errorf("export:\n%s", out)
	}
}

func TestRefreshDeletedChapterKeepsItsNotesAsOrphans(t *testing.T) {
	s, st, id := remapShelf(t, []string{"aaaaaaaa", "bbbbbbbb", "cccccccc"}, 2, 2, 3)
	in := refresh(t, s, id, "aaaaaaaa", "cccccccc") // the second is gone
	got := notesByChapter(t, s, id)
	if len(got) != 2 || got[1] != "note-aaaaaaaa" || got[2] != "note-cccccccc" {
		t.Errorf("notes = %v", got)
	}
	orphans := sideField[map[string]string](t, st, id, "orphans")
	if len(orphans) != 1 {
		t.Fatalf("orphans = %v", orphans)
	}
	for k, v := range orphans {
		if !strings.HasPrefix(k, "bbbbbbbb|") || v != "note-bbbbbbbb" {
			t.Errorf("orphan %q = %q", k, v)
		}
	}
	// the place was in the chapter that is gone: dropped; the read mark of chapter 3 moved to 2
	if in.Place != nil {
		t.Errorf("place = %+v", in.Place)
	}
	if r := sideField[[]int](t, st, id, "read"); !slices.Equal(r, []int{2}) {
		t.Errorf("read = %v", r)
	}
	if _, ok := sideField[map[string]json.RawMessage](t, st, id, "place")["chapter"]; ok {
		t.Error("place still in the side file")
	}
	// the reader doesn't get the orphans, only the file keeps them
	if c := chapterOf(t, s, id, 1); strings.Contains(string(c.Side), "orphans") || strings.Contains(string(c.Side), "notes") {
		t.Errorf("side = %s", c.Side)
	}
	// the chapter comes back in a later refresh: its note comes back with it, under its new number
	refresh(t, s, id, "bbbbbbbb", "aaaaaaaa", "cccccccc")
	got = notesByChapter(t, s, id)
	if len(got) != 3 || got[1] != "note-bbbbbbbb" || got[2] != "note-aaaaaaaa" || got[3] != "note-cccccccc" {
		t.Errorf("after it came back: %v", got)
	}
	if sideField[map[string]string](t, st, id, "orphans") != nil {
		t.Error("orphans left after the chapter came back")
	}
}

func TestRefreshReorderedChapters(t *testing.T) {
	s, _, id := remapShelf(t, []string{"aaaaaaaa", "bbbbbbbb", "cccccccc"}, 1, 2)
	in := refresh(t, s, id, "cccccccc", "bbbbbbbb", "aaaaaaaa")
	got := notesByChapter(t, s, id)
	if got[1] != "note-cccccccc" || got[2] != "note-bbbbbbbb" || got[3] != "note-aaaaaaaa" {
		t.Errorf("notes = %v", got)
	}
	if in.Place == nil || in.Place.Chapter != 3 {
		t.Errorf("place = %+v", in.Place)
	}
}

func TestRefreshAppendedChapterLeavesTheSideFileAlone(t *testing.T) {
	s, st, id := remapShelf(t, []string{"aaaaaaaa", "bbbbbbbb"}, 2)
	before, _ := st.StudySide(id)
	refresh(t, s, id, "aaaaaaaa", "bbbbbbbb", "cccccccc")
	if after, _ := st.StudySide(id); string(after) != string(before) {
		t.Errorf("side file changed:\n%s\nwas\n%s", after, before)
	}
}

func TestRefreshWithoutRefsKeepsNumbers(t *testing.T) {
	// a chapter with no ChapterURL: the chapters can't be told apart, so nothing moves
	s, st := newShelf(t)
	text := game("1. e4 *", "Event", "Fund: One", "StudyName", "Fund", "ChapterName", "One", "ChapterURL", "https://lichess.org/study/ABCDEFGH/aaaaaaaa") +
		game("1. d4 *", "Event", "Fund: Two", "StudyName", "Fund", "ChapterName", "Two")
	res, err := s.AddLichess("ABCDEFGH", text, time.Time{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	id := res.Study.ID
	if _, err := s.SetNote(id, 2, chapterOf(t, s, id, 2).StartKey, "", "two"); err != nil {
		t.Fatal(err)
	}
	before, _ := st.StudySide(id)
	fresh := game("1. c4 *", "Event", "Fund: New", "StudyName", "Fund", "ChapterName", "New", "ChapterURL", "https://lichess.org/study/ABCDEFGH/zzzzzzzz") + text
	if _, _, err := s.Refresh(id, fresh, time.Time{}, nil); err != nil {
		t.Fatal(err)
	}
	if after, _ := st.StudySide(id); string(after) != string(before) {
		t.Errorf("side file changed:\n%s\nwas\n%s", after, before)
	}
}

func TestChapterMapUnits(t *testing.T) {
	num := func(cs ...ChapterInfo) []ChapterInfo {
		for i := range cs {
			cs[i].Number = i + 1
		}
		return cs
	}
	old := num(ChapterInfo{ref: "a"}, ChapterInfo{ref: "b"}, ChapterInfo{ref: "c"})
	m := mapChapters(old, num(ChapterInfo{ref: "c"}, ChapterInfo{ref: "a"}))
	if m == nil || m.to[1] != 2 || m.to[3] != 1 || m.same {
		t.Errorf("map = %+v", m)
	} else if _, ok := m.to[2]; ok {
		t.Error("b maps")
	}
	if mapChapters(num(ChapterInfo{ref: "a"}, ChapterInfo{ref: "a"}), nil) != nil || mapChapters(num(ChapterInfo{ref: "a"}, ChapterInfo{}), nil) != nil {
		t.Error("a map for chapters that can't be told apart")
	}
	if m := mapChapters(old, num(ChapterInfo{ref: "a"}, ChapterInfo{ref: "b"}, ChapterInfo{ref: "c"}, ChapterInfo{ref: "d"})); m == nil || !m.same {
		t.Errorf("same = %+v", m)
	}
	// notes it didn't write, and notes of a number the old study didn't have, are not lost
	side := map[string]json.RawMessage{"notes": json.RawMessage(`{"x":"odd","9|k|":"far","1|k|":"one"}`)}
	m = mapChapters(old, num(ChapterInfo{ref: "b"}, ChapterInfo{ref: "a"}))
	m.remapSide(side)
	if string(side["notes"]) != `{"2|k|":"one","x":"odd"}` || string(side["orphans"]) != `{"?9|k|":"far"}` {
		t.Errorf("side = %s / %s", side["notes"], side["orphans"])
	}
}

// Get lists the orphaned notes' texts in a stable order, and ClearOrphans removes them and nothing else.
func TestOrphansListedAndCleared(t *testing.T) {
	s, st, id := remapShelf(t, []string{"aaaaaaaa", "bbbbbbbb", "cccccccc", "dddddddd"}, 1, 1)
	if d, err := s.Get(id); err != nil || d.Orphans != nil {
		t.Fatalf("Get before any refresh: %v, orphans %v", err, d.Orphans)
	}
	if b, _ := json.Marshal(mustGet(t, s, id)); strings.Contains(string(b), "orphans") {
		t.Errorf("a study with no orphans says %s", b)
	}
	refresh(t, s, id, "aaaaaaaa", "cccccccc") // the second and the fourth are gone
	for range 3 {                             // the same order every time (a map's isn't)
		if d := mustGet(t, s, id); len(d.Orphans) != 2 || d.Orphans[0].Text != "note-bbbbbbbb" || d.Orphans[1].Text != "note-dddddddd" {
			t.Fatalf("orphans = %+v", d.Orphans)
		}
	}
	if err := s.ClearOrphans(id); err != nil {
		t.Fatal(err)
	}
	if d := mustGet(t, s, id); d.Orphans != nil || len(d.Chapters) != 2 {
		t.Errorf("after clearing: %+v", d.Orphans)
	}
	if got := notesByChapter(t, s, id); len(got) != 2 || got[1] != "note-aaaaaaaa" || got[2] != "note-cccccccc" {
		t.Errorf("the notes of the chapters still there: %v", got)
	}
	if r := sideField[[]int](t, st, id, "read"); !slices.Equal(r, []int{1}) {
		t.Errorf("read = %v", r)
	}
	if o := sideField[map[string]string](t, st, id, "orphans"); o != nil {
		t.Errorf("orphans left in the file: %v", o)
	}
	// clearing none is fine, and a study that isn't there is refused
	if err := s.ClearOrphans(id); err != nil {
		t.Error(err)
	}
	if err := s.ClearOrphans("st-li-NOTTHERE"); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("a missing study: %v", err)
	}
	if err := s.ClearOrphans("../x"); !errors.Is(err, store.ErrInvalid) {
		t.Errorf("a bad id: %v", err)
	}
}

func mustGet(t *testing.T, s *Shelf, id string) Detail {
	t.Helper()
	d, err := s.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

// Have says which ids are on the shelf.
func TestShelfHave(t *testing.T) {
	s, _, id := remapShelf(t, []string{"aaaaaaaa"}, 1)
	got, err := s.Have([]string{id, LichessID("ZZZZZZZZ")})
	if err != nil || !got[id] || got[LichessID("ZZZZZZZZ")] || len(got) != 2 {
		t.Errorf("Have = %v, %v", got, err)
	}
}
