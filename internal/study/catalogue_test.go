package study

import (
	"bytes"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// The embedded catalogue parses and holds what the plan promises: 20 to 50 entries, a few German ones, every slug
// and Lichess id once, and every language, topic and level from the allowed sets (ParseCatalogue checks them all).
// It never asks Lichess: that every id exists was checked by hand (docs/AS-BUILT.md, step 9).
func TestEmbeddedCatalogue(t *testing.T) {
	entries, err := ParseCatalogue(catalogueJSON)
	if err != nil {
		t.Fatal(err)
	}
	if n := len(entries); n < 20 || n > 50 {
		t.Errorf("%d entries, want about 20 to 40", n)
	}
	german := 0
	for _, e := range entries {
		if e.Language == "de" {
			german++
		}
		if e.Description == "" || e.ECO == nil || e.Topics == nil {
			t.Errorf("entry %s: description %q, eco %v, topics %v", e.ID, e.Description, e.ECO, e.Topics)
		}
	}
	if german < 3 {
		t.Errorf("%d German entries", german)
	}
	if got := Catalogue(); len(got) != len(entries) {
		t.Errorf("Catalogue() has %d entries, the file %d", len(got), len(entries))
	}
	var f struct{ Checked string }
	if json.Unmarshal(catalogueJSON, &f); f.Checked == "" {
		t.Error(`the file says no day its ids were checked ("checked")`)
	}
}

func TestParseCatalogueRefuses(t *testing.T) {
	ok := `{"id":"a-b","study":"ABCDEFGH","title":"T","author":"someone","language":"en","topics":["endgame"],"eco":["C60"],"level":"beginner"}`
	with := func(old, new string) string { return `{"entries":[` + strings.Replace(ok, old, new, 1) + `]}` }
	if _, err := ParseCatalogue([]byte(`{"entries":[` + ok + `]}`)); err != nil {
		t.Fatal(err)
	}
	for name, text := range map[string]string{
		"not json":         `{"entries": [`,
		"a bad slug":       with(`"a-b"`, `"A b"`),
		"an empty slug":    with(`"a-b"`, `""`),
		"a short study id": with(`ABCDEFGH`, `ABCDEFG`),
		"a path as an id":  with(`ABCDEFGH`, `../ABCDEF`),
		"no title":         with(`"T"`, `" "`),
		"no author":        with(`"someone"`, `""`),
		"a bad language":   with(`"en"`, `"English"`),
		"no language":      with(`"en"`, `""`),
		"a bad topic":      with(`"endgame"`, `"chess"`),
		"no topic":         with(`["endgame"]`, `[]`),
		"a bad eco":        with(`"C60"`, `"Z99"`),
		"a bad level":      with(`"beginner"`, `"expert"`),
		"the same slug":    `{"entries":[` + ok + `,` + strings.Replace(ok, "ABCDEFGH", "ZZZZZZZZ", 1) + `]}`,
		"the same study":   `{"entries":[` + ok + `,` + strings.Replace(ok, "a-b", "c-d", 1) + `]}`,
	} {
		if _, err := ParseCatalogue([]byte(text)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

// a shelf with a small catalogue of its own
func catalogueShelf(t *testing.T) (*Shelf, *store.Store) {
	s, st := newShelf(t)
	s.Catalogue = []Entry{
		{ID: "ruy", Study: "RuyLopez", Title: "Ruy Lopez", Author: "ann", Language: "en", Topics: []string{"opening"}, ECO: []string{"C60", "C65"}, Level: "beginner", Description: "The Spanish game"},
		{ID: "pawns", Study: "PawnsEnd", Title: "Bauernendspiele", Author: "bob", Language: "de", Topics: []string{"endgame"}, ECO: []string{}, Level: "intermediate"},
		{ID: "tactics", Study: "Tactics1", Title: "Tactics Primer", Author: "cy", Language: "en", Topics: []string{"tactics", "games"}, ECO: []string{}, Level: "beginner"},
	}
	return s, st
}

func ids(list []Info) []string {
	out := []string{}
	for _, i := range list {
		out = append(out, i.ID)
	}
	return out
}

func TestListCatalogue(t *testing.T) {
	s, _ := catalogueShelf(t)
	mustImport(t, s, ImportRequest{PGN: game("1. e4 *", "Event", "Own study"), Title: "Own study", Language: "en", Topics: []string{"opening"}})

	all, err := s.List(Filter{})
	if err != nil || len(all) != 4 {
		t.Fatalf("List = %v, %v", ids(all), err)
	}
	// the local study first, then the catalogue's by title, as entries that are not local yet
	if !all[0].Local || all[0].Title != "Own study" {
		t.Errorf("first = %+v", all[0])
	}
	got := all[1:]
	if got[0].Title != "Bauernendspiele" || got[1].Title != "Ruy Lopez" || got[2].Title != "Tactics Primer" {
		t.Errorf("catalogue order = %v", ids(got))
	}
	ruy := got[1]
	if ruy.Local || ruy.Catalogue != "ruy" || ruy.ID != "st-li-RuyLopez" || ruy.Level != "beginner" || ruy.Description != "The Spanish game" || ruy.Author != "ann" ||
		ruy.Language != "en" || !slices.Equal(ruy.ECO, []string{"C60", "C65"}) || ruy.Chapters != 0 || ruy.Place != nil {
		t.Errorf("entry = %+v", ruy)
	}
	if src := ruy.Source; src.Kind != "catalogue" || src.Catalogue != "ruy" || src.Study != "RuyLopez" || src.URL != "https://lichess.org/study/RuyLopez" || !src.Fetched.IsZero() {
		t.Errorf("source = %+v", src)
	}
	// a local study has no catalogue words in its JSON
	if b, _ := json.Marshal(all[0]); strings.Contains(string(b), "catalogue") || strings.Contains(string(b), "level") {
		t.Errorf("a local study's JSON = %s", b)
	}

	for _, c := range []struct {
		name string
		f    Filter
		want []string
	}{
		{"source catalogue alone", Filter{Source: "catalogue"}, []string{"st-li-PawnsEnd", "st-li-RuyLopez", "st-li-Tactics1"}},
		{"source import", Filter{Source: "import"}, []string{all[0].ID}},
		{"source lichess", Filter{Source: "lichess"}, []string{}},
		{"German", Filter{Language: "de"}, []string{"st-li-PawnsEnd"}},
		{"no language set", Filter{Language: "none"}, []string{}},
		{"topic tactics", Filter{Topic: "tactics"}, []string{"st-li-Tactics1"}},
		{"topic opening", Filter{Topic: "opening"}, []string{all[0].ID, "st-li-RuyLopez"}},
		{"words in the title", Filter{Q: "spanish"}, []string{"st-li-RuyLopez"}}, // the description counts for a catalogue entry
		{"the author", Filter{Q: "BOB"}, []string{"st-li-PawnsEnd"}},
		{"accents", Filter{Q: "bauernendspiéle"}, []string{"st-li-PawnsEnd"}},
		{"two words", Filter{Q: "tactics primer"}, []string{"st-li-Tactics1"}},
		{"words that are nowhere", Filter{Q: "tactics lopez"}, []string{}},
		{"all three filters", Filter{Source: "catalogue", Language: "en", Topic: "games"}, []string{"st-li-Tactics1"}},
	} {
		list, err := s.List(c.f)
		if err != nil || !slices.Equal(ids(list), c.want) {
			t.Errorf("%s: %v, %v; want %v", c.name, ids(list), err, c.want)
		}
	}
}

// An entry whose Lichess study is on the shelf, however it got there, is listed once: as the local study.
func TestListCatalogueDedupes(t *testing.T) {
	s, _ := catalogueShelf(t)
	text := game("1. e4 e5 *", "Event", "Ruy: Intro", "StudyName", "Ruy", "ChapterName", "Intro")
	// added by a plain link (kind lichess), not through the catalogue
	if _, err := s.AddLichess("RuyLopez", text, time.Time{}, nil); err != nil {
		t.Fatal(err)
	}
	list, _ := s.List(Filter{})
	if !slices.Equal(ids(list), []string{"st-li-RuyLopez", "st-li-PawnsEnd", "st-li-Tactics1"}) {
		t.Fatalf("List = %v", ids(list))
	}
	if !list[0].Local || list[0].Catalogue != "" || list[0].Source.Kind != "lichess" {
		t.Errorf("the local one = %+v", list[0])
	}
	if list, _ := s.List(Filter{Source: "catalogue"}); !slices.Equal(ids(list), []string{"st-li-PawnsEnd", "st-li-Tactics1"}) {
		t.Errorf("source=catalogue = %v", ids(list))
	}
	// deleting the study brings the entry back
	key, err := s.Delete("st-li-RuyLopez")
	if err != nil {
		t.Fatal(err)
	}
	if list, _ := s.List(Filter{}); len(list) != 3 || list[1].Local && list[1].ID == "st-li-RuyLopez" || list[1].Catalogue != "ruy" {
		t.Errorf("after delete: %v", ids(list))
	}
	if _, err := s.Restore(key); err != nil {
		t.Fatal(err)
	}
	if list, _ := s.List(Filter{}); len(list) != 3 || !list[0].Local {
		t.Errorf("after restore: %v", ids(list))
	}
}

func TestAddCatalogue(t *testing.T) {
	s, st := catalogueShelf(t)
	text := game("1. e4 e5 2. Nf3 Nc6 3. Bb5 *", "Event", "Ruy: Main line", "StudyName", "Ruy Lopez (Lichess's name)", "ChapterName", "Main line",
		"ChapterURL", "https://lichess.org/study/RuyLopez/aaaaaaaa", "Annotator", "https://lichess.org/@/ann", "ECO", "C70")
	mod := time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
	entry, _ := CatalogueEntry(s.Catalogue, "ruy")
	res, err := s.AddCatalogue(entry, text, mod, nil)
	if err != nil || res.Existing {
		t.Fatal(res, err)
	}
	m := res.Study
	// the entry's own title, author, language and topics; its ECO codes joined to the chapters'
	if m.ID != "st-li-RuyLopez" || m.Title != "Ruy Lopez" || m.Author != "ann" || m.Language != "en" || !slices.Equal(m.Topics, []string{"opening"}) ||
		!slices.Equal(m.ECO, []string{"C60", "C65", "C70"}) || m.Chapters != 1 || !m.Local {
		t.Errorf("study = %+v", m)
	}
	if src := m.Source; src.Kind != "catalogue" || src.Catalogue != "ruy" || src.Study != "RuyLopez" || src.URL != "https://lichess.org/study/RuyLopez" ||
		!src.Fetched.Equal(s.Now()) || !src.Modified.Equal(mod) {
		t.Errorf("source = %+v", src)
	}
	// it is on the shelf as a local study and no longer listed twice
	if list, _ := s.List(Filter{Source: "catalogue"}); len(list) != 3 || !list[0].Local && list[0].ID == "st-li-RuyLopez" {
		t.Errorf("List = %v", ids(list))
	}
	got, err := st.Study("st-li-RuyLopez")
	if err != nil || got.Source.Catalogue != "ruy" {
		t.Errorf("stored = %+v, %v", got, err)
	}
	// the same again is the study that is here
	again, err := s.AddCatalogue(entry, text+game("1. c4 *"), time.Time{}, nil)
	if err != nil || !again.Existing || again.Study.Chapters != 1 {
		t.Errorf("again = %+v, %v", again, err)
	}
	if _, err := s.AddCatalogue(Entry{ID: "x", Study: "ZZZZZZZZ", Title: "Nothing", Topics: []string{"other"}}, "no games here", mod, nil); err == nil {
		t.Error("a text with no game was added")
	}
}

func lichessSource(t *testing.T, s *Shelf) string {
	t.Helper()
	text := game("1. e4 e5 2. Nf3 *", "Event", "Fund: One", "StudyName", "Fund", "ChapterName", "One", "ChapterURL", "https://lichess.org/study/ABCDEFGH/aaaaaaaa",
		"Annotator", "https://lichess.org/@/Some_One", "ECO", "C20") +
		game("1. d4 d5 *", "Event", "Fund: Two", "StudyName", "Fund", "ChapterName", "Two", "ChapterURL", "https://lichess.org/study/ABCDEFGH/bbbbbbbb", "Annotator", "https://lichess.org/@/Some_One") +
		game("1. c4 *", "Event", "Fund: Three", "StudyName", "Fund", "ChapterName", "Three", "ChapterURL", "https://lichess.org/study/ABCDEFGH/cccccccc", "Annotator", "https://lichess.org/@/Some_One")
	res, err := s.AddLichess("ABCDEFGH", text, time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC), nil)
	if err != nil {
		t.Fatal(err)
	}
	return res.Study.ID
}

func TestRefresh(t *testing.T) {
	s, st := newShelf(t)
	id := lichessSource(t, s)
	// Eric's own changes: a title, a language, topics; and his side file: a place on chapter 3, chapters read, a note
	if _, err := s.Patch(id, ptr("My own title"), ptr("de"), &[]string{"endgame"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetPlace(id, 3, "0"); err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateStudySide(id, func(side map[string]json.RawMessage) error {
		side["notes"] = json.RawMessage(`{"1|key|e2e4":"my note"}`)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	sideBefore, _ := st.StudySide(id)

	// the new copy has one chapter (the third is gone) and a new one first
	fresh := game("1. e4 e5 2. Nf3 Nc6 *", "Event", "Fund: One", "StudyName", "Fund", "ChapterName", "One", "ChapterURL", "https://lichess.org/study/ABCDEFGH/aaaaaaaa",
		"Annotator", "https://lichess.org/@/Some_One", "ECO", "C44")
	mod := time.Date(2026, 12, 5, 7, 0, 0, 0, time.UTC)
	s.Now = func() time.Time { return time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC) }
	got, changed, err := s.Refresh(id, fresh, mod, nil)
	if err != nil || !changed {
		t.Fatalf("Refresh = %+v, %v, %v", got, changed, err)
	}
	// what he edited stays; the chapters, ECO codes, fetched and modified are new
	if got.Title != "My own title" || got.Language != "de" || !slices.Equal(got.Topics, []string{"endgame"}) || got.Chapters != 1 || !slices.Equal(got.ECO, []string{"C44"}) {
		t.Errorf("study = %+v", got)
	}
	if src := got.Source; src.Kind != "lichess" || src.Study != "ABCDEFGH" || !src.Fetched.Equal(s.Now()) || !src.Modified.Equal(mod) {
		t.Errorf("source = %+v", src)
	}
	// chapter 1 is still chapter 1, so its note stays as it was; the place and the read mark were in chapter 3, which
	// is gone, so they are dropped (and chapter 3 had no notes, so there are no orphans)
	sideAfter, _ := st.StudySide(id)
	if !strings.Contains(compactJSON(sideAfter), `"notes":{"1|key|e2e4":"my note"}`) || strings.Contains(string(sideAfter), "orphans") {
		t.Errorf("side file changed:\n%s\nwas\n%s", sideAfter, sideBefore)
	}
	if got.Place != nil || got.Read != 0 {
		t.Errorf("place = %+v, read %d", got.Place, got.Read)
	}
	// the file, the shelf in memory and the cache hold the new copy
	if b, _ := st.ReadStudyPGN(id); string(b) != strings.TrimRight(fresh, "\n")+"\n" {
		t.Errorf("file = %q", b)
	}
	d, err := s.Get(id)
	if err != nil || len(d.Chapters) != 1 || d.Chapters[0].Plies != 4 || d.Title != "My own title" || d.Place != nil {
		t.Fatalf("Get = %+v, %v", d, err)
	}
	if _, err := s.Chapter(id, 3, nil); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("chapter 3: %v", err)
	}
	if _, err := s.Chapter(id, 1, nil); err != nil {
		t.Errorf("chapter 1: %v", err)
	}
	key, _ := pgn.KeyFromFEN("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")
	if hits, _ := s.At(key); len(hits) != 1 || hits[0].Chapter != 1 {
		t.Errorf("1.e4 reached by %v", hits)
	}
	// the d4 of the chapter that is gone is not on the shelf any more
	key, _ = pgn.KeyFromFEN("rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1")
	if hits, _ := s.At(key); len(hits) != 0 {
		t.Errorf("1.d4 reached by %v", hits)
	}
	// the cache was written: a new shelf over the same folder parses nothing
	s2 := New(st)
	if _, err := s2.List(Filter{}); err != nil || s2.parses.Load() != 0 {
		t.Errorf("a shelf after the refresh parsed %d texts: %v", s2.parses.Load(), err)
	}
	if list, _ := s2.List(Filter{}); len(list) != 1 || list[0].Chapters != 1 {
		t.Errorf("reloaded: %+v", list)
	}
}

func TestRefreshUnchanged(t *testing.T) {
	s, st := newShelf(t)
	id := lichessSource(t, s)
	text, _ := st.ReadStudyPGN(id)
	statBefore, mtimeBefore, _ := st.StudyFileStat(id)
	s.Now = func() time.Time { return time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC) }
	mod := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	got, changed, err := s.Refresh(id, string(text), mod, nil)
	if err != nil || changed {
		t.Fatalf("Refresh = %v, %v", changed, err)
	}
	// only when it was fetched, and what Lichess said, are new; the file is not rewritten
	if !got.Source.Fetched.Equal(s.Now()) || !got.Source.Modified.Equal(mod) || got.Chapters != 3 {
		t.Errorf("source = %+v", got.Source)
	}
	if size, mtime, _ := st.StudyFileStat(id); size != statBefore || !mtime.Equal(mtimeBefore) {
		t.Error("the file was rewritten")
	}
	if m, _ := st.Study(id); !m.Source.Fetched.Equal(s.Now()) {
		t.Errorf("stored = %+v", m.Source)
	}
	// Lichess giving no Last-Modified leaves none
	if got, _, _ := s.Refresh(id, string(text), time.Time{}, nil); !got.Source.Modified.IsZero() {
		t.Errorf("modified = %v", got.Source.Modified)
	}
}

func TestRefreshKeepsCatalogueECO(t *testing.T) {
	s, _ := catalogueShelf(t)
	entry, _ := CatalogueEntry(s.Catalogue, "ruy")
	text := game("1. e4 e5 *", "Event", "R: One", "StudyName", "R", "ChapterName", "One", "ECO", "C70")
	if _, err := s.AddCatalogue(entry, text, time.Time{}, nil); err != nil {
		t.Fatal(err)
	}
	got, changed, err := s.Refresh("st-li-RuyLopez", game("1. e4 e5 2. Nf3 *", "Event", "R: One", "StudyName", "R", "ChapterName", "One", "ECO", "C71"), time.Time{}, nil)
	if err != nil || !changed || !slices.Equal(got.ECO, []string{"C60", "C65", "C71"}) || got.Source.Kind != "catalogue" || got.Source.Catalogue != "ruy" {
		t.Errorf("Refresh = %+v, %v, %v", got, changed, err)
	}
}

func TestRefreshErrors(t *testing.T) {
	s, st := newShelf(t)
	id := lichessSource(t, s)
	imp := mustImport(t, s, ImportRequest{PGN: game("1. e4 *", "Event", "x")}).Study.ID
	// a study that didn't come from Lichess
	if _, _, err := s.Refresh(imp, "[Event \"x\"]\n\n1. e4 *\n", time.Time{}, nil); !errors.Is(err, store.ErrInvalid) {
		t.Errorf("an import: %v", err)
	}
	if _, err := s.SourceOf(imp); !errors.Is(err, store.ErrInvalid) {
		t.Errorf("SourceOf an import: %v", err)
	}
	if _, _, err := s.Refresh("st-li-ZZZZZZZZ", "x", time.Time{}, nil); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("no such study: %v", err)
	}
	if _, err := s.SourceOf("st-li-ZZZZZZZZ"); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("SourceOf none: %v", err)
	}
	// a text with no chapter leaves the copy as it was
	before, _ := st.ReadStudyPGN(id)
	if _, _, err := s.Refresh(id, "this is not a game", time.Time{}, nil); err == nil {
		t.Error("a text with no game replaced the study")
	}
	if after, _ := st.ReadStudyPGN(id); string(after) != string(before) {
		t.Error("the file changed")
	}
	if d, _ := s.Get(id); len(d.Chapters) != 3 {
		t.Errorf("chapters = %d", len(d.Chapters))
	}
	if src, err := s.SourceOf(id); err != nil || src.Study != "ABCDEFGH" {
		t.Errorf("SourceOf = %+v, %v", src, err)
	}
	if !s.HasLichess("ABCDEFGH") || s.HasLichess("ZZZZZZZZ") {
		t.Error("HasLichess")
	}
}

func TestChanged(t *testing.T) {
	day := func(d int) time.Time { return time.Date(2026, 12, d, 0, 0, 0, 0, time.UTC) }
	yes, no := true, false
	for _, c := range []struct {
		name   string
		src    store.StudySource
		remote time.Time
		want   *bool
	}{
		{"newer than the modified it kept", store.StudySource{Modified: day(3), Fetched: day(9)}, day(4), &yes},
		{"the same as the modified it kept", store.StudySource{Modified: day(3), Fetched: day(9)}, day(3), &no},
		{"older (a restored version)", store.StudySource{Modified: day(3), Fetched: day(9)}, day(2), &no},
		{"no modified kept: against the fetch", store.StudySource{Fetched: day(9)}, day(10), &yes},
		{"no modified kept, unchanged since the fetch", store.StudySource{Fetched: day(9)}, day(8), &no},
		{"nothing kept: it may have", store.StudySource{}, day(8), &yes},
		{"Lichess gives none now: unknown", store.StudySource{Modified: day(3)}, time.Time{}, nil},
	} {
		got := Changed(c.src, c.remote)
		if (got == nil) != (c.want == nil) || got != nil && *got != *c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// compactJSON is raw without the white space between tokens (the side file is written indented).
func compactJSON(raw []byte) string {
	var b bytes.Buffer
	_ = json.Compact(&b, raw)
	return b.String()
}
