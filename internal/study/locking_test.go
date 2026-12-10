package study

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/store"
)

// gateStore is a store whose calls can be held at a chosen point: arm a gate for an operation on a study, and the
// first such call signals that it has got there and waits to be released. It lets a test stop a Refresh (or a note
// write, or a Delete) halfway and see what else the shelf does meanwhile, without depending on timing.
type gateStore struct {
	*store.Store
	mu    sync.Mutex
	gates map[string]*gate
}

type gate struct {
	reached chan struct{} // closed when a call is at the gate
	release chan struct{} // close it to let that call go on
	once    sync.Once
}

func newGateStore(t *testing.T) *gateStore {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return &gateStore{Store: st, gates: map[string]*gate{}}
}

// arm holds the next call of op on study id, before it runs (or after it ran, with after).
func (g *gateStore) arm(op, id string, after bool) *gate {
	ga := &gate{reached: make(chan struct{}), release: make(chan struct{})}
	g.mu.Lock()
	g.gates[gateKey(op, id, after)] = ga
	g.mu.Unlock()
	return ga
}

// watch is a gate that holds nothing: it only says whether a call got there.
func (g *gateStore) watch(op, id string, after bool) *gate {
	ga := g.arm(op, id, after)
	close(ga.release)
	return ga
}

func gateKey(op, id string, after bool) string { return fmt.Sprint(op, "/", id, "/", after) }

func (g *gateStore) pass(op, id string, after bool) {
	g.mu.Lock()
	ga := g.gates[gateKey(op, id, after)]
	delete(g.gates, gateKey(op, id, after))
	g.mu.Unlock()
	if ga != nil {
		ga.once.Do(func() { close(ga.reached) })
		<-ga.release
	}
}

func (ga *gate) wait(t *testing.T, what string) {
	t.Helper()
	select {
	case <-ga.reached:
	case <-time.After(10 * time.Second):
		t.Fatalf("%s never got there", what)
	}
}

// hasReached says whether a call got to the gate within a short while. A test uses it for the call that must not
// get there; the wait is only how long it gives a wrong implementation to show itself, the result for a right one
// doesn't depend on it.
func (ga *gate) hasReached(grace time.Duration) bool {
	select {
	case <-ga.reached:
		return true
	case <-time.After(grace):
		return false
	}
}

func (g *gateStore) ReadStudyPGN(id string) ([]byte, error) {
	g.pass("ReadStudyPGN", id, false)
	return g.Store.ReadStudyPGN(id)
}

func (g *gateStore) UpdateStudySide(id string, fn func(map[string]json.RawMessage) error) error {
	g.pass("UpdateStudySide", id, false)
	return g.Store.UpdateStudySide(id, fn)
}

func (g *gateStore) ReplaceStudy(id string, pgn []byte, fn func(*store.StudyMeta), side func(map[string]json.RawMessage) error) (store.StudyMeta, error) {
	g.pass("ReplaceStudy", id, false)
	m, err := g.Store.ReplaceStudy(id, pgn, fn, side)
	g.pass("ReplaceStudy", id, true)
	return m, err
}

func (g *gateStore) DeleteStudy(id string) (string, error) {
	g.pass("DeleteStudy", id, false)
	return g.Store.DeleteStudy(id)
}

func chapters(refs ...string) string {
	var text strings.Builder
	for _, r := range refs {
		text.WriteString(chap(r, "C-"+r))
	}
	return text.String()
}

// gateShelf is a shelf over a gateStore with a Lichess study A (chapters aaaaaaaa, bbbbbbbb, a note on the first
// chapter's start position) and an imported study B, both loaded.
func gateShelf(t *testing.T) (s *Shelf, gs *gateStore, a, b, startKey string) {
	t.Helper()
	gs = newGateStore(t)
	s = New(gs)
	s.Now = func() time.Time { return time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC) }
	res, err := s.AddLichess("ABCDEFGH", chapters("aaaaaaaa", "bbbbbbbb"), time.Time{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	a = res.Study.ID
	b = mustImport(t, s, ImportRequest{PGN: game("1. d4 d5 2. c4 *", "Event", "Other study")}).Study.ID
	startKey = chapterOf(t, s, a, 1).StartKey
	if _, err := s.SetNote(a, 1, startKey, "", "first"); err != nil {
		t.Fatal(err)
	}
	return s, gs, a, b, startKey
}

// background runs f and answers when it is done.
func background(f func()) <-chan struct{} {
	done := make(chan struct{})
	go func() { defer close(done); f() }()
	return done
}

func finished(t *testing.T, done <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatalf("%s didn't finish", what)
	}
}

// Reading another study (and this one, which still shows its old self) doesn't wait for a Refresh, at any of the
// slow points: reading the old file, writing the new one, and after the writes, before the entry is swapped.
func TestReadsDontWaitForRefresh(t *testing.T) {
	for _, point := range []struct {
		op    string
		after bool
	}{{"ReadStudyPGN", false}, {"ReplaceStudy", false}, {"ReplaceStudy", true}} {
		t.Run(fmt.Sprint(point.op, point.after), func(t *testing.T) {
			s, gs, a, b, startKey := gateShelf(t)
			g := gs.arm(point.op, a, point.after)
			var rerr error
			refreshed := background(func() {
				_, _, rerr = s.Refresh(a, chapters("xxxxxxxx", "aaaaaaaa", "bbbbbbbb"), time.Time{}, nil)
			})
			g.wait(t, "the refresh")

			reads := background(func() {
				if d, err := s.Get(b); err != nil || len(d.Chapters) != 1 {
					t.Errorf("Get(b) = %+v, %v", d, err)
				}
				if l, err := s.List(Filter{}); err != nil || len(l) != 2 {
					t.Errorf("List = %v, %v", l, err)
				}
				if _, err := s.Chapter(b, 1, nil); err != nil {
					t.Errorf("Chapter(b) = %v", err)
				}
				if _, err := s.At(startKey); err != nil {
					t.Errorf("At = %v", err)
				}
				if _, err := s.SetNote(b, 1, startKey, "", "on b"); err != nil {
					t.Errorf("SetNote(b) = %v", err)
				}
				if _, err := s.SetPlace(b, 1, ""); err != nil {
					t.Errorf("SetPlace(b) = %v", err)
				}
				if _, err := s.Info(b); err != nil {
					t.Errorf("Info(b) = %v", err)
				}
				// this study is still the old one until the swap
				if d, err := s.Get(a); err != nil || len(d.Chapters) != 2 {
					t.Errorf("Get(a) during the refresh = %+v, %v", d, err)
				}
			})
			finished(t, reads, "the reads while a refresh was held")

			close(g.release)
			finished(t, refreshed, "the refresh")
			if rerr != nil {
				t.Fatalf("Refresh: %v", rerr)
			}
			if d := mustGet(t, s, a); len(d.Chapters) != 3 {
				t.Errorf("after the refresh: %d chapters", len(d.Chapters))
			}
		})
	}
}

// A note written while a Refresh is about to run is remapped by it (it is written first, then moved with its chapter);
// the Refresh doesn't go on to read the old chapters and the side file until the note is in.
func TestNoteWriteAndRefreshDontCross(t *testing.T) {
	s, gs, a, _, startKey := gateShelf(t)
	g := gs.arm("UpdateStudySide", a, false) // the note is checked and about to be written
	var nerr error
	noted := background(func() { _, nerr = s.SetNote(a, 1, startKey, "", "late") })
	g.wait(t, "the note write")

	started := gs.watch("ReadStudyPGN", a, false) // a refresh that went on would read the old file now
	var rerr error
	refreshed := background(func() {
		_, _, rerr = s.Refresh(a, chapters("xxxxxxxx", "aaaaaaaa", "bbbbbbbb"), time.Time{}, nil)
	})
	if started.hasReached(200 * time.Millisecond) {
		t.Error("the refresh went on while a note was being written")
	}
	close(g.release)
	finished(t, noted, "the note write")
	finished(t, refreshed, "the refresh")
	if nerr != nil || rerr != nil {
		t.Fatalf("SetNote: %v; Refresh: %v", nerr, rerr)
	}
	// chapter aaaaaaaa is now the second chapter, and its note is the late one, not "first"
	got := notesByChapter(t, s, a)
	if got[2] != "late" || got[1] != "" || len(got) != 1 {
		t.Errorf("notes by chapter = %v", got)
	}
	// the same on disk
	if notes := sideNotes(mustSide(t, gs, a)); len(notes) != 1 || notes[noteID(2, startKey, "")] != "late" {
		t.Errorf("notes on disk = %v", notes)
	}
}

// A note for a chapter the refresh dropped is refused when the refresh came first, not written under a number that
// now means something else.
func TestNoteAfterRefreshIsCheckedAgainstTheNewChapters(t *testing.T) {
	s, gs, a, _, startKey := gateShelf(t)
	g := gs.arm("ReplaceStudy", a, true)
	refreshed := background(func() { s.Refresh(a, chapters("aaaaaaaa"), time.Time{}, nil) })
	g.wait(t, "the refresh")
	var nerr error
	noted := background(func() { _, nerr = s.SetNote(a, 2, startKey, "", "stray") }) // chapter 2 was there when asked
	time.Sleep(50 * time.Millisecond)                                                // let it queue (the result doesn't depend on this)
	close(g.release)
	finished(t, refreshed, "the refresh")
	finished(t, noted, "the note write")
	if !errors.Is(nerr, store.ErrInvalid) {
		t.Errorf("SetNote of a chapter that is gone = %v, want ErrInvalid", nerr)
	}
	if notes := sideNotes(mustSide(t, gs, a)); notes[noteID(2, startKey, "")] != "" {
		t.Errorf("a stray note was written: %v", notes)
	}
}

func mustSide(t *testing.T, gs *gateStore, id string) json.RawMessage {
	t.Helper()
	raw, err := gs.Store.StudySide(id)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// A study deleted while it is being refreshed stays deleted, in memory, in the index and on disk, whichever of the two
// gets to the study first.
func TestDeleteDuringRefreshDoesNotResurrect(t *testing.T) {
	gone := func(t *testing.T, s *Shelf, gs *gateStore, a, startKey string) {
		t.Helper()
		if _, err := s.Get(a); !errors.Is(err, store.ErrNotFound) {
			t.Errorf("Get after the delete = %v", err)
		}
		if l, _ := s.List(Filter{}); len(l) != 1 || l[0].ID == a {
			t.Errorf("List after the delete = %v", l)
		}
		if hits, _ := s.At(startKey); len(hits) != 0 {
			for _, h := range hits {
				if h.ID == a {
					t.Errorf("the index still reaches the study: %v", hits)
				}
			}
		}
		if all, _ := gs.Studies(); len(all) != 1 {
			t.Errorf("the store has %d studies", len(all))
		}
		if _, err := gs.Store.ReadStudyPGN(a); !errors.Is(err, store.ErrNotFound) {
			t.Errorf("the file is back: %v", err)
		}
		// and a shelf started afresh from the files agrees
		if l, _ := New(gs.Store).List(Filter{}); len(l) != 1 {
			t.Errorf("a fresh shelf lists %v", l)
		}
	}

	t.Run("delete after the refresh's write", func(t *testing.T) {
		s, gs, a, _, startKey := gateShelf(t)
		g := gs.arm("ReplaceStudy", a, true) // the files are replaced, the entry is not swapped yet
		var rerr error
		refreshed := background(func() {
			_, _, rerr = s.Refresh(a, chapters("xxxxxxxx", "aaaaaaaa", "bbbbbbbb"), time.Time{}, nil)
		})
		g.wait(t, "the refresh")
		started := gs.watch("DeleteStudy", a, false)
		var derr error
		deleted := background(func() { _, derr = s.Delete(a) })
		if started.hasReached(200 * time.Millisecond) {
			t.Error("the delete went on in the middle of a refresh")
		}
		close(g.release)
		finished(t, refreshed, "the refresh")
		finished(t, deleted, "the delete")
		if rerr != nil || derr != nil {
			t.Fatalf("Refresh: %v; Delete: %v", rerr, derr)
		}
		gone(t, s, gs, a, startKey)
	})

	t.Run("refresh after the delete", func(t *testing.T) {
		s, gs, a, _, startKey := gateShelf(t)
		g := gs.arm("DeleteStudy", a, false)
		var derr error
		deleted := background(func() { _, derr = s.Delete(a) })
		g.wait(t, "the delete")
		started := gs.watch("ReadStudyPGN", a, false)
		var rerr error
		refreshed := background(func() {
			_, _, rerr = s.Refresh(a, chapters("xxxxxxxx", "aaaaaaaa", "bbbbbbbb"), time.Time{}, nil)
		})
		if started.hasReached(200 * time.Millisecond) {
			t.Error("the refresh went on in the middle of a delete")
		}
		close(g.release)
		finished(t, deleted, "the delete")
		finished(t, refreshed, "the refresh")
		if derr != nil {
			t.Fatalf("Delete: %v", derr)
		}
		if !errors.Is(rerr, store.ErrNotFound) {
			t.Errorf("Refresh of a deleted study = %v, want ErrNotFound", rerr)
		}
		gone(t, s, gs, a, startKey)
	})
}

// Adding a study doesn't hold the shelf while its file is written.
func TestReadsDontWaitForAdd(t *testing.T) {
	s, _, _, b, startKey := gateShelf(t)
	text := game("1. c4 e5 *", "Event", "Third")
	text, _, err := s.prepare(text)
	if err != nil {
		t.Fatal(err)
	}
	id := importID(text)
	hold := make(chan struct{})
	held := make(chan struct{})
	s.st = &addGate{Store: s.st, id: id, held: held, hold: hold}
	added := background(func() { mustImport(t, s, ImportRequest{PGN: text}) })
	select {
	case <-held:
	case <-time.After(10 * time.Second):
		t.Fatal("the add never got to the store")
	}
	reads := background(func() {
		if _, err := s.Get(b); err != nil {
			t.Errorf("Get = %v", err)
		}
		if _, err := s.List(Filter{}); err != nil {
			t.Errorf("List = %v", err)
		}
		if _, err := s.At(startKey); err != nil {
			t.Errorf("At = %v", err)
		}
	})
	finished(t, reads, "the reads while an add was held")
	close(hold)
	finished(t, added, "the add")
	if l, _ := s.List(Filter{}); len(l) != 3 {
		t.Errorf("List after the add = %d", len(l))
	}
}

// addGate holds AddStudy of one id until released.
type addGate struct {
	Store
	id         string
	held, hold chan struct{}
}

func (a *addGate) AddStudy(id string, meta store.StudyMeta, pgn []byte) error {
	if id == a.id {
		close(a.held)
		<-a.hold
	}
	return a.Store.AddStudy(id, meta, pgn)
}

// A Delete can't fall between an add's write and its entry going into memory: the study is gone from memory too.
func TestDeleteAfterAddLeavesNothing(t *testing.T) {
	s, gs, _, _, _ := gateShelf(t)
	text, _, err := s.prepare(game("1. c4 e5 *", "Event", "Third"))
	if err != nil {
		t.Fatal(err)
	}
	id := importID(text)
	hold, held := make(chan struct{}), make(chan struct{})
	s.st = &addGate{Store: gs, id: id, held: held, hold: hold}
	added := background(func() { mustImport(t, s, ImportRequest{PGN: text}) })
	<-held
	// the add holds the study's lock, so the delete waits for it and then removes the study it added
	var derr error
	deleted := background(func() { _, derr = s.Delete(id) })
	time.Sleep(50 * time.Millisecond) // let it queue (the result doesn't depend on this)
	close(hold)
	finished(t, added, "the add")
	finished(t, deleted, "the delete")
	if derr != nil {
		t.Fatalf("Delete: %v", derr)
	}
	if _, err := s.Get(id); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("Get after add and delete = %v", err)
	}
	if _, err := gs.Store.Study(id); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("the store after add and delete = %v", err)
	}
}

// Many kinds of change to a few studies at once: nothing is lost, and the shelf in memory is what the files say.
func TestShelfChangesConcurrently(t *testing.T) {
	s, gs, a, b, startKey := gateShelf(t)
	var wg sync.WaitGroup
	run := func(f func(i int)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 12; i++ {
				f(i)
			}
		}()
	}
	run(func(i int) {
		refs := [][]string{{"aaaaaaaa", "bbbbbbbb"}, {"xxxxxxxx", "aaaaaaaa", "bbbbbbbb"}, {"bbbbbbbb", "aaaaaaaa"}}[i%3]
		if _, _, err := s.Refresh(a, chapters(refs...), time.Time{}, nil); err != nil {
			t.Errorf("Refresh: %v", err)
		}
	})
	run(func(i int) {
		if _, err := s.SetNote(a, 1, startKey, "", fmt.Sprint("n", i)); err != nil {
			t.Errorf("SetNote: %v", err)
		}
	})
	run(func(i int) {
		if _, err := s.SetPlace(a, 1+i%2, ""); err != nil {
			t.Errorf("SetPlace: %v", err)
		}
	})
	run(func(i int) {
		if _, err := s.Patch(a, ptr(fmt.Sprint("Title ", i)), nil, nil); err != nil {
			t.Errorf("Patch: %v", err)
		}
	})
	run(func(i int) {
		s.List(Filter{})
		s.At(startKey)
		s.Get(a)
		s.Get(b)
	})
	wg.Wait()

	fresh := New(gs.Store)
	for _, id := range []string{a, b} {
		got, want := mustGet(t, s, id), mustGet(t, fresh, id)
		if got.Title != want.Title || len(got.Chapters) != len(want.Chapters) || got.Read != want.Read ||
			(got.Place == nil) != (want.Place == nil) || (got.Place != nil && got.Place.Chapter != want.Place.Chapter) {
			t.Errorf("study %s: memory %+v, files %+v", id, got, want)
		}
		for i := range got.Chapters {
			if got.Chapters[i] != want.Chapters[i] {
				t.Errorf("study %s chapter %d: memory %+v, files %+v", id, i+1, got.Chapters[i], want.Chapters[i])
			}
		}
	}
	h1, _ := s.At(startKey)
	h2, _ := fresh.At(startKey)
	if len(h1) != len(h2) {
		t.Errorf("index: %d hits in memory, %d from the files", len(h1), len(h2))
	}
}
