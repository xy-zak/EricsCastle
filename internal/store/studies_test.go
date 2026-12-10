package store

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	studyID  = "st-im-0123456789ab"
	studyPGN = "[Event \"A: one\"]\n\n1. e4 *\n"
)

func studyMeta() StudyMeta {
	return StudyMeta{
		Title: "My Study", Language: "en", Topics: []string{"opening"}, ECO: []string{"C60"},
		Source: StudySource{Kind: SourceImport}, Added: time.Date(2026, 12, 8, 9, 0, 0, 0, time.UTC), Chapters: 1,
	}
}

func openStudies(t *testing.T) *Store {
	t.Helper()
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestStudyAddReadDuplicate(t *testing.T) {
	s := openStudies(t)
	if all, err := s.Studies(); err != nil || len(all) != 0 {
		t.Fatalf("Studies of nothing = %v, %v", all, err)
	}
	if err := s.AddStudy(studyID, studyMeta(), []byte(studyPGN)); err != nil {
		t.Fatal(err)
	}
	if b, err := s.ReadStudyPGN(studyID); err != nil || string(b) != studyPGN {
		t.Errorf("ReadStudyPGN = %q, %v", b, err)
	}
	m, err := s.Study(studyID)
	if err != nil || m.Title != "My Study" || m.Chapters != 1 || m.Topics[0] != "opening" {
		t.Errorf("Study = %+v, %v", m, err)
	}
	err = s.AddStudy(studyID, studyMeta(), []byte("changed"))
	if !errors.Is(err, ErrExists) {
		t.Errorf("a second AddStudy = %v, want ErrExists", err)
	}
	if b, _ := s.ReadStudyPGN(studyID); string(b) != studyPGN {
		t.Errorf("a refused AddStudy rewrote the file: %q", b)
	}
	if _, err := s.Study("st-li-zzzzzzzz"); !errors.Is(err, ErrNotFound) {
		t.Errorf("Study of none = %v", err)
	}
	if _, err := s.ReadStudyPGN("st-li-zzzzzzzz"); !errors.Is(err, ErrNotFound) {
		t.Errorf("ReadStudyPGN of none = %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(s.Root(), "studies.json"))
	if err != nil || !strings.Contains(string(raw), `"studies"`) || !strings.Contains(string(raw), studyID) {
		t.Errorf("studies.json = %s, %v", raw, err)
	}
}

func TestStudyBadIDs(t *testing.T) {
	s := openStudies(t)
	for _, id := range []string{"", "im-0123456789ab", "st-", "st-../x", "st-a/b", "st-a\\b", "../st-x", "st-li-abcd.pgn", "ST-li-abcd1234"} {
		if ValidStudyID(id) {
			t.Errorf("ValidStudyID(%q) = true", id)
		}
		if err := s.AddStudy(id, studyMeta(), []byte(studyPGN)); !errors.Is(err, ErrInvalid) {
			t.Errorf("AddStudy(%q) = %v, want ErrInvalid", id, err)
		}
		if _, err := s.Study(id); !errors.Is(err, ErrInvalid) {
			t.Errorf("Study(%q) = %v", id, err)
		}
		if _, err := s.DeleteStudy(id); !errors.Is(err, ErrInvalid) {
			t.Errorf("DeleteStudy(%q) = %v", id, err)
		}
		if _, err := s.StudySide(id); !errors.Is(err, ErrInvalid) {
			t.Errorf("StudySide(%q) = %v", id, err)
		}
	}
	if !ValidStudyID("st-li-AbCdEfGh") || !ValidStudyID(studyID) {
		t.Error("a good id was refused")
	}
}

func TestStudyMetaChecks(t *testing.T) {
	s := openStudies(t)
	for name, change := range map[string]func(*StudyMeta){
		"a blank title":       func(m *StudyMeta) { m.Title = "  " },
		"a long title":        func(m *StudyMeta) { m.Title = strings.Repeat("x", MaxStudyTitle+1) },
		"a capital language":  func(m *StudyMeta) { m.Language = "EN" },
		"a long language":     func(m *StudyMeta) { m.Language = "english" },
		"a one-letter code":   func(m *StudyMeta) { m.Language = "e" },
		"a language with dot": func(m *StudyMeta) { m.Language = "e." },
		"an unknown topic":    func(m *StudyMeta) { m.Topics = []string{"opening", "cooking"} },
	} {
		m := studyMeta()
		change(&m)
		if err := s.AddStudy(studyID, m, []byte(studyPGN)); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: AddStudy = %v, want ErrInvalid", name, err)
		}
		if _, err := s.Study(studyID); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: the study was kept", name)
		}
	}
	// what is allowed: no language, three letters, no topics, a repeated topic (once)
	m := studyMeta()
	m.Language, m.Topics, m.ECO = "", nil, nil
	if err := s.AddStudy(studyID, m, []byte(studyPGN)); err != nil {
		t.Fatal(err)
	}
	got, err := s.UpdateStudyMeta(studyID, func(m *StudyMeta) {
		m.Title, m.Language, m.Topics = "  Padded  ", "fil", []string{"endgame", "tactics", "endgame"}
	})
	if err != nil || got.Title != "Padded" || got.Language != "fil" || len(got.Topics) != 2 {
		t.Errorf("UpdateStudyMeta = %+v, %v", got, err)
	}
	if _, err := s.UpdateStudyMeta(studyID, func(m *StudyMeta) { m.Language = "xx1" }); !errors.Is(err, ErrInvalid) {
		t.Errorf("a bad language = %v", err)
	}
	if after, _ := s.Study(studyID); after.Language != "fil" {
		t.Errorf("a refused change was kept: %+v", after)
	}
	if _, err := s.UpdateStudyMeta("st-li-zzzzzzzz", func(*StudyMeta) {}); !errors.Is(err, ErrNotFound) {
		t.Errorf("UpdateStudyMeta of none = %v", err)
	}
	if all, _ := s.Studies(); all[studyID].ECO == nil || all[studyID].Topics == nil {
		t.Errorf("empty lists should stay lists: %+v", all[studyID])
	}
}

// Two changes at once both land: studies.json is read, changed and written under one lock.
func TestStudyMetaConcurrent(t *testing.T) {
	s := openStudies(t)
	if err := s.AddStudy(studyID, studyMeta(), []byte(studyPGN)); err != nil {
		t.Fatal(err)
	}
	other := "st-li-abcdEFGH"
	if err := s.AddStudy(other, studyMeta(), []byte(studyPGN)); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(2)
		go func() {
			defer wg.Done()
			if _, err := s.UpdateStudyMeta(studyID, func(m *StudyMeta) { m.Chapters++ }); err != nil {
				t.Error(err)
			}
		}()
		go func() {
			defer wg.Done()
			if _, err := s.UpdateStudyMeta(other, func(m *StudyMeta) { m.Chapters += 2 }); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	all, _ := s.Studies()
	if all[studyID].Chapters != 21 || all[other].Chapters != 41 {
		t.Errorf("chapters = %d and %d, want 21 and 41", all[studyID].Chapters, all[other].Chapters)
	}
}

func TestStudyDeleteRestore(t *testing.T) {
	s := openStudies(t)
	if err := s.AddStudy(studyID, studyMeta(), []byte(studyPGN)); err != nil {
		t.Fatal(err)
	}
	side := filepath.Join(s.Root(), "studies", studyID+".json")
	if err := os.WriteFile(side, []byte(`{"notes":{"1|k|":"hello"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if b, err := s.StudySide(studyID); err != nil || string(b) != `{"notes":{"1|k|":"hello"}}` {
		t.Fatalf("StudySide = %s, %v", b, err)
	}
	key, err := s.DeleteStudy(studyID)
	if err != nil || key == "" {
		t.Fatalf("DeleteStudy = %q, %v", key, err)
	}
	if _, err := s.Study(studyID); !errors.Is(err, ErrNotFound) {
		t.Error("the study is still on the shelf")
	}
	for _, f := range []string{studyID + ".pgn", studyID + ".json"} {
		if _, err := os.Stat(filepath.Join(s.Root(), "studies", f)); err == nil {
			t.Errorf("%s was left in studies/", f)
		}
	}
	dir := filepath.Join(s.Root(), "trash", "studies", key)
	for _, f := range []string{studyID + ".pgn", studyID + ".json", "meta.json"} {
		if _, err := os.Stat(filepath.Join(dir, f)); err != nil {
			t.Errorf("trash/studies/%s/%s: %v", key, f, err)
		}
	}
	if b, err := s.StudySide(studyID); err != nil || b != nil {
		t.Errorf("StudySide after delete = %s, %v", b, err)
	}
	if _, err := s.DeleteStudy(studyID); !errors.Is(err, ErrNotFound) {
		t.Errorf("deleting twice = %v", err)
	}

	id, err := s.RestoreStudy(key)
	if err != nil || id != studyID {
		t.Fatalf("RestoreStudy = %q, %v", id, err)
	}
	m, err := s.Study(studyID)
	if err != nil || m.Title != "My Study" || m.Chapters != 1 || !m.Added.Equal(studyMeta().Added) {
		t.Errorf("restored meta = %+v, %v", m, err)
	}
	if b, _ := s.ReadStudyPGN(studyID); string(b) != studyPGN {
		t.Errorf("restored pgn = %q", b)
	}
	if b, _ := s.StudySide(studyID); string(b) != `{"notes":{"1|k|":"hello"}}` {
		t.Errorf("restored side = %s", b)
	}
	if _, err := os.Stat(dir); err == nil {
		t.Error("the trash folder was left")
	}
	if _, err := s.RestoreStudy(key); !errors.Is(err, ErrNotFound) {
		t.Errorf("restoring twice = %v", err)
	}
}

func TestStudyRestoreWhenItIsBack(t *testing.T) {
	s := openStudies(t)
	if err := s.AddStudy(studyID, studyMeta(), []byte(studyPGN)); err != nil {
		t.Fatal(err)
	}
	key, err := s.DeleteStudy(studyID)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.AddStudy(studyID, studyMeta(), []byte("a newer one")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RestoreStudy(key); !errors.Is(err, ErrExists) {
		t.Fatalf("RestoreStudy over a study = %v, want ErrExists", err)
	}
	if b, _ := s.ReadStudyPGN(studyID); string(b) != "a newer one" {
		t.Errorf("the study on the shelf was overwritten: %q", b)
	}
	if _, err := os.Stat(filepath.Join(s.Root(), "trash", "studies", key, studyID+".pgn")); err != nil {
		t.Errorf("the trash entry was touched: %v", err)
	}
}

func TestStudyRestoreKeys(t *testing.T) {
	s := openStudies(t)
	for _, key := range []string{"", "..", "a/b", `a\b`, "nonsense", "20261208-090000-st-im-0123456789ab"} {
		if _, err := s.RestoreStudy(key); err == nil || (!errors.Is(err, ErrInvalid) && !errors.Is(err, ErrNotFound)) {
			t.Errorf("RestoreStudy(%q) = %v", key, err)
		}
	}
}

// The same study deleted twice in a second gets two folders, and each restores.
func TestStudyDeleteTwiceInOneSecond(t *testing.T) {
	s := openStudies(t)
	var keys []string
	for i := 0; i < 2; i++ {
		if err := s.AddStudy(studyID, studyMeta(), []byte(studyPGN)); err != nil {
			t.Fatal(err)
		}
		key, err := s.DeleteStudy(studyID)
		if err != nil {
			t.Fatal(err)
		}
		keys = append(keys, key)
	}
	if keys[0] == keys[1] {
		t.Fatalf("both deletes used %s", keys[0])
	}
	for _, key := range keys {
		if id, err := s.RestoreStudy(key); err == nil {
			if id != studyID {
				t.Errorf("restored %q from %s", id, key)
			}
			if _, err := s.DeleteStudy(id); err != nil {
				t.Fatal(err)
			}
		} else if !errors.Is(err, ErrExists) {
			t.Errorf("RestoreStudy(%s) = %v", key, err)
		}
	}
}

// A deleted study is never a deleted game: the games' trash neither lists nor purges it, and the study trash
// purges only what is old enough.
func TestStudyTrashIsApart(t *testing.T) {
	s := openStudies(t)
	if err := s.AddStudy(studyID, studyMeta(), []byte(studyPGN)); err != nil {
		t.Fatal(err)
	}
	const game = "im-000000000001"
	if err := s.AddGame(game, []byte("[White \"A\"]\n\n1. e4 *\n")); err != nil {
		t.Fatal(err)
	}
	studyKey, err := s.DeleteStudy(studyID)
	if err != nil {
		t.Fatal(err)
	}
	gameKey, err := s.DeleteGame(game)
	if err != nil {
		t.Fatal(err)
	}
	list, err := s.ListTrash()
	if err != nil || len(list) != 1 || list[0].ID != game || list[0].Key != gameKey {
		t.Fatalf("ListTrash = %+v, %v: want only the game", list, err)
	}
	if _, err := s.RestoreTrash(studyKey); err == nil {
		t.Error("RestoreTrash took a study's key")
	}
	if _, err := s.RestoreTrash("studies/" + studyKey); err == nil {
		t.Error("RestoreTrash took a study's path")
	}
	if n, err := s.EmptyTrash(); err != nil || n != 1 {
		t.Errorf("EmptyTrash = %d, %v: want the game only", n, err)
	}
	if n, err := s.PurgeTrash(time.Now().Add(time.Hour)); err != nil || n != 0 {
		t.Errorf("PurgeTrash = %d, %v", n, err)
	}
	if _, err := os.Stat(filepath.Join(s.Root(), "trash", "studies", studyKey, studyID+".pgn")); err != nil {
		t.Errorf("the games' trash touched the study: %v", err)
	}

	// by age
	if n, err := s.PurgeStudyTrash(time.Now().Add(-time.Hour)); err != nil || n != 0 {
		t.Errorf("PurgeStudyTrash of a new entry = %d, %v", n, err)
	}
	if n, err := s.PurgeStudyTrash(time.Now().Add(time.Hour)); err != nil || n != 1 {
		t.Errorf("PurgeStudyTrash = %d, %v, want 1", n, err)
	}
	if _, err := s.RestoreStudy(studyKey); !errors.Is(err, ErrNotFound) {
		t.Errorf("a purged study restored: %v", err)
	}
	if n, err := s.PurgeStudyTrash(time.Now().Add(time.Hour)); err != nil || n != 0 {
		t.Errorf("PurgeStudyTrash of nothing = %d, %v", n, err)
	}
}

func TestStudyPurgeOldByStamp(t *testing.T) {
	s := openStudies(t)
	old := filepath.Join(s.Root(), "trash", "studies", "20200101-000000-"+studyID)
	if err := os.MkdirAll(old, 0o755); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(old, studyID+".pgn"), []byte(studyPGN), 0o644)
	os.WriteFile(filepath.Join(old, "meta.json"), []byte(`{"title":"Old","topics":[],"eco":[],"source":{"kind":"import"},"added":"2020-01-01T00:00:00Z","chapters":1}`), 0o644)
	if n, err := s.PurgeStudyTrash(time.Now().Add(-TrashKeep)); err != nil || n != 1 {
		t.Fatalf("PurgeStudyTrash = %d, %v", n, err)
	}
	if _, err := os.Stat(old); err == nil {
		t.Error("the old entry stayed")
	}
}

// A broken studies.json is set aside and the shelf starts empty, as library.json does.
func TestStudiesBrokenFile(t *testing.T) {
	s := openStudies(t)
	if err := os.WriteFile(filepath.Join(s.Root(), "studies.json"), []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	if all, err := s.Studies(); err != nil || len(all) != 0 {
		t.Fatalf("Studies = %v, %v", all, err)
	}
	matches, _ := filepath.Glob(filepath.Join(s.Root(), "studies.json.broken-*"))
	if len(matches) != 1 {
		t.Errorf("the broken file wasn't set aside: %v", matches)
	}
}
