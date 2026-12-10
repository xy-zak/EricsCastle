package study

import (
	"encoding/json"
	"hash/fnv"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// shelfAt is a shelf over the data folder dir; its parses are counted (Shelf.parses).
func shelfAt(t *testing.T, dir string) (*Shelf, *store.Store) {
	t.Helper()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	s := New(st)
	s.Now = func() time.Time { return time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC) }
	return s, st
}

func cachePath(dir string) string { return filepath.Join(dir, "cache", "studies.json") }

func readCacheFile(t *testing.T, dir string) cacheFile {
	t.Helper()
	b, err := os.ReadFile(cachePath(dir))
	if err != nil {
		t.Fatal(err)
	}
	var cf cacheFile
	if err := json.Unmarshal(b, &cf); err != nil {
		t.Fatal(err)
	}
	return cf
}

// shelfWithTwo is a data folder with two studies on it (the fixture and a small one) and the id of each, and the
// cache file their first load wrote.
func shelfWithTwo(t *testing.T) (dir, a, b string) {
	t.Helper()
	dir = t.TempDir()
	s, _ := shelfAt(t, dir)
	a = mustImport(t, s, ImportRequest{PGN: fixture(t, "study.pgn"), Name: "a.pgn"}).Study.ID
	b = mustImport(t, s, ImportRequest{PGN: game("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *", "Event", "Ruy", "StudyName", "Small"), Name: "b.pgn"}).Study.ID
	return dir, a, b
}

func TestHashKeyIsFNV1aAndStable(t *testing.T) {
	for _, key := range []string{"", "a", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -", "8/8/4k3/8/8/4K3/4P3/8 w - -"} {
		h := fnv.New64a()
		h.Write([]byte(key))
		if got := hashKey(key); got != h.Sum64() {
			t.Errorf("hashKey(%q) = %d, want fnv64a %d", key, got, h.Sum64())
		}
	}
	// pinned: a saved index is only any use if the hash is the same in every process and version (bump cacheVersion
	// if this has to change)
	if hashKey("") != 14695981039346656037 || hashKey("a") != 0xaf63dc4c8601ec8c {
		t.Errorf("hashKey has changed: %d, %x", hashKey(""), hashKey("a"))
	}
}

// A second shelf over the same store loads from the cache: it parses nothing, and answers as the first did.
func TestSecondShelfLoadsFromCacheWithoutParsing(t *testing.T) {
	dir := t.TempDir()
	first, _ := shelfAt(t, dir)
	a := mustImport(t, first, ImportRequest{PGN: fixture(t, "study.pgn"), Name: "a.pgn"}).Study.ID
	mustImport(t, first, ImportRequest{PGN: game("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *", "Event", "Ruy", "StudyName", "Small"), Name: "b.pgn"})

	// first is not loaded (it only imported): its load parses both studies, and writes the cache
	parsed, _ := shelfAt(t, dir)
	if list, err := parsed.List(Filter{}); err != nil || len(list) != 2 || parsed.parses.Load() != 2 {
		t.Fatalf("a load with no cache: %v, %d studies, %d parses", err, len(list), parsed.parses.Load())
	}
	cf := readCacheFile(t, dir)
	if cf.Version != cacheVersion || len(cf.Studies) != 2 || len(cf.Studies[a].Chapters) != 3 || len(cf.Studies[a].Hashes) == 0 {
		t.Fatalf("cache = version %d, %d studies", cf.Version, len(cf.Studies))
	}

	cached, _ := shelfAt(t, dir)
	if list, err := cached.List(Filter{}); err != nil || len(list) != 2 {
		t.Fatalf("List = %v, %v", list, err)
	}
	if n := cached.parses.Load(); n != 0 {
		t.Fatalf("loading from the cache parsed %d studies", n)
	}

	// the same answers: every chapter, and every position every chapter reaches
	for _, id := range []string{a, cf.firstOtherThan(a)} {
		want, err1 := parsed.Get(id)
		got, err2 := cached.Get(id)
		if err1 != nil || err2 != nil || !reflect.DeepEqual(want, got) {
			t.Errorf("Get(%s): %+v, %v; want %+v, %v", id, got, err2, want, err1)
		}
	}
	if n := cached.ChapterNumber(a, "YzAbCdEf"); n != 3 { // the Lichess id of a chapter, kept in the cache
		t.Errorf("ChapterNumber from the cache = %d", n)
	}
	keys := map[string]bool{}
	for _, text := range []string{fixture(t, "study.pgn"), game("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *")} {
		trees, _ := pgn.ParseTree(text)
		for _, tr := range trees {
			if k, err := pgn.KeyFromFEN(tr.Start); err == nil {
				keys[k] = true
			}
			tr.Walk(func(_ string, n *pgn.Node, _ *pgn.Node) { keys[n.Key] = true })
		}
	}
	if len(keys) < 10 {
		t.Fatalf("only %d keys to compare", len(keys))
	}
	for k := range keys {
		want, _ := parsed.At(k)
		got, _ := cached.At(k)
		if !reflect.DeepEqual(want, got) {
			t.Errorf("At(%q) = %+v from the cache, %+v from parsing", k, got, want)
		}
	}
	if hits, _ := cached.At("rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -"); len(hits) != 1 {
		t.Errorf("a position in a side line: %+v", hits)
	}
	// a chapter from the cache reads like one from parsing
	if v, err := cached.Chapter(a, 3, nil); err != nil || len(v.Moves) == 0 {
		t.Errorf("Chapter from the cache: %+v, %v", v, err)
	}
	// loading from the cache didn't rewrite it
	if again := readCacheFile(t, dir); !reflect.DeepEqual(again, cf) {
		t.Error("a load that parsed nothing rewrote the cache")
	}
}

func (c cacheFile) firstOtherThan(id string) string {
	for k := range c.Studies {
		if k != id {
			return k
		}
	}
	return ""
}

// A study whose file has another size, or the same size and another time, is parsed again; the others aren't.
func TestChangedFileIsParsedAgain(t *testing.T) {
	dir, a, b := shelfWithTwo(t)
	warm, _ := shelfAt(t, dir)
	warm.List(Filter{}) // writes the cache

	// another size
	file := filepath.Join(dir, "studies", a+".pgn")
	text, _ := os.ReadFile(file)
	if err := os.WriteFile(file, append(text, []byte("\n[Event \"Added\"]\n\n1. d4 d5 *\n")...), 0o644); err != nil {
		t.Fatal(err)
	}
	s, _ := shelfAt(t, dir)
	d, err := s.Get(a)
	if err != nil || len(d.Chapters) != 4 || s.parses.Load() != 1 {
		t.Fatalf("a longer file: %d chapters, %d parses, %v", len(d.Chapters), s.parses.Load(), err)
	}
	if got, _ := s.Get(b); got.Chapters[0].Plies != 6 {
		t.Errorf("the other study: %+v", got.Chapters)
	}
	// the cache was rewritten, once: the next shelf parses nothing
	next, _ := shelfAt(t, dir)
	if d, _ := next.Get(a); len(d.Chapters) != 4 || next.parses.Load() != 0 {
		t.Errorf("after the rewrite: %d chapters, %d parses", len(d.Chapters), next.parses.Load())
	}

	// the same size, another modification time
	file = filepath.Join(dir, "studies", b+".pgn")
	old := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(file, old, old); err != nil {
		t.Fatal(err)
	}
	touched, _ := shelfAt(t, dir)
	if d, err := touched.Get(b); err != nil || len(d.Chapters) != 1 || touched.parses.Load() != 1 {
		t.Errorf("a touched file: %+v, %d parses, %v", d.Chapters, touched.parses.Load(), err)
	}

	// the same size and time, other content: the cache can't know, and that is the rule it was given (as the
	// library index's is)
	if cf := readCacheFile(t, dir); cf.Studies[b].MTime != old.UnixNano() {
		t.Errorf("the cache has mtime %d, want %d", cf.Studies[b].MTime, old.UnixNano())
	}
}

// A cache that is broken, of another version, or has an entry that doesn't hold together is ignored, and made again.
func TestBrokenCacheIsIgnored(t *testing.T) {
	for name, damage := range map[string]func(dir, a string){
		"garbage": func(dir, a string) { os.WriteFile(cachePath(dir), []byte("{not json at all"), 0o644) },
		"empty":   func(dir, a string) { os.WriteFile(cachePath(dir), nil, 0o644) },
		"another version": func(dir, a string) {
			var cf cacheFile
			raw, _ := os.ReadFile(cachePath(dir))
			json.Unmarshal(raw, &cf)
			cf.Version = cacheVersion + 1
			b, _ := json.Marshal(cf)
			os.WriteFile(cachePath(dir), b, 0o644)
		},
		"the wrong shape": func(dir, a string) { os.WriteFile(cachePath(dir), []byte(`{"version":1,"studies":[1,2]}`), 0o644) },
	} {
		t.Run(name, func(t *testing.T) {
			dir, a, _ := shelfWithTwo(t)
			w, _ := shelfAt(t, dir)
			w.List(Filter{})
			damage(dir, a)
			s, _ := shelfAt(t, dir)
			list, err := s.List(Filter{})
			if err != nil || len(list) != 2 || s.parses.Load() != 2 {
				t.Fatalf("%d studies, %d parses, %v", len(list), s.parses.Load(), err)
			}
			if d, _ := s.Get(a); len(d.Chapters) != 3 {
				t.Errorf("chapters = %d", len(d.Chapters))
			}
			next, _ := shelfAt(t, dir)
			next.List(Filter{})
			if next.parses.Load() != 0 || len(readCacheFile(t, dir).Studies) != 2 {
				t.Errorf("the cache wasn't made again: %d parses", next.parses.Load())
			}
		})
	}

	t.Run("an entry that doesn't hold together", func(t *testing.T) {
		dir, a, b := shelfWithTwo(t)
		w, _ := shelfAt(t, dir)
		w.List(Filter{})
		cf := readCacheFile(t, dir)
		cf.Studies[a].Paths = cf.Studies[a].Paths[1:] // one path short
		cf.Studies[b].Hits[0] = 99                    // a chapter that isn't there
		out, _ := json.Marshal(cf)
		os.WriteFile(cachePath(dir), out, 0o644)
		s, _ := shelfAt(t, dir)
		if list, _ := s.List(Filter{}); len(list) != 2 || s.parses.Load() != 2 {
			t.Errorf("%d parses", s.parses.Load())
		}
	})
}

func TestCacheNeedsNoFileWhenThereAreNoStudies(t *testing.T) {
	dir := t.TempDir()
	s, _ := shelfAt(t, dir)
	if list, err := s.List(Filter{}); err != nil || len(list) != 0 {
		t.Fatal(list, err)
	}
	if _, err := os.Stat(cachePath(dir)); err == nil {
		t.Error("an empty shelf wrote a cache")
	}
}

// Add, delete and restore keep the cache in step: a shelf started after each loads without parsing.
func TestCacheFollowsAddDeleteRestore(t *testing.T) {
	dir, a, b := shelfWithTwo(t)
	s, _ := shelfAt(t, dir)
	s.List(Filter{}) // loaded: its changes now update the cache

	c := mustImport(t, s, ImportRequest{PGN: game("1. d4 d5 2. c4 e6 *", "Event", "QGD", "StudyName", "Third"), Name: "c.pgn"}).Study.ID
	fresh := func() *Shelf {
		f, _ := shelfAt(t, dir)
		if _, err := f.List(Filter{}); err != nil {
			t.Fatal(err)
		}
		return f
	}
	f := fresh()
	if f.parses.Load() != 0 || len(readCacheFile(t, dir).Studies) != 3 {
		t.Fatalf("after an import: %d parses, %d in the cache", f.parses.Load(), len(readCacheFile(t, dir).Studies))
	}
	d4, _ := pgn.KeyFromFEN("rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq d3 0 1")
	if hits, _ := f.At(d4); len(hits) != 1 || hits[0].ID != c {
		t.Errorf("the new study's positions: %+v", hits)
	}

	key, err := s.Delete(b)
	if err != nil {
		t.Fatal(err)
	}
	f = fresh()
	if _, ok := readCacheFile(t, dir).Studies[b]; ok || f.parses.Load() != 0 {
		t.Errorf("after a delete: in the cache %v, %d parses", ok, f.parses.Load())
	}
	if list, _ := f.List(Filter{}); len(list) != 2 {
		t.Errorf("%d studies after the delete", len(list))
	}

	if _, err := s.Restore(key); err != nil {
		t.Fatal(err)
	}
	f = fresh()
	if _, ok := readCacheFile(t, dir).Studies[b]; !ok || f.parses.Load() != 0 {
		t.Errorf("after the restore: in the cache %v, %d parses", ok, f.parses.Load())
	}
	e4, _ := pgn.KeyFromFEN("rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2")
	if hits, _ := f.At(e4); len(hits) != 2 || hits[0].ID != a && hits[1].ID != a || hits[0].ID != b && hits[1].ID != b { // the fixture's chapter 3 reaches it too
		t.Errorf("the restored study's positions: %+v", hits)
	}
	if d, _ := f.Get(a); len(d.Chapters) != 3 {
		t.Errorf("the first study: %+v", d.Chapters)
	}
}

// An import into a shelf that isn't loaded leaves the cache for the next load, which parses that study alone.
func TestImportIntoUnloadedShelfIsParsedOnceAtNextLoad(t *testing.T) {
	dir, _, _ := shelfWithTwo(t)
	w, _ := shelfAt(t, dir)
	w.List(Filter{})
	unloaded, _ := shelfAt(t, dir)
	mustImport(t, unloaded, ImportRequest{PGN: game("1. c4 e5 *", "Event", "English", "StudyName", "Fourth"), Name: "d.pgn"})
	next, _ := shelfAt(t, dir)
	if list, _ := next.List(Filter{}); len(list) != 3 || next.parses.Load() != 1 {
		t.Errorf("%d studies, %d parses", len(list), next.parses.Load())
	}
	after, _ := shelfAt(t, dir)
	after.List(Filter{})
	if after.parses.Load() != 0 {
		t.Errorf("the load after that parsed %d", after.parses.Load())
	}
}

// A study whose file has gone is listed, and not in the cache.
func TestCacheDropsAStudyWhoseFileIsGone(t *testing.T) {
	dir, a, b := shelfWithTwo(t)
	w, _ := shelfAt(t, dir)
	w.List(Filter{})
	if err := os.Remove(filepath.Join(dir, "studies", a+".pgn")); err != nil {
		t.Fatal(err)
	}
	s, _ := shelfAt(t, dir)
	list, _ := s.List(Filter{})
	if len(list) != 2 || s.parses.Load() != 0 {
		t.Fatalf("%d studies, %d parses", len(list), s.parses.Load())
	}
	if d, _ := s.Get(a); len(d.Chapters) != 0 {
		t.Errorf("chapters of a missing file: %+v", d.Chapters)
	}
	cf := readCacheFile(t, dir)
	if _, ok := cf.Studies[a]; ok || len(cf.Studies) != 1 || cf.Studies[b] == nil {
		t.Errorf("cache studies = %v", strings.Join(keysOf(cf.Studies), ","))
	}
}

func keysOf(m map[string]*cacheStudy) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	return out
}
