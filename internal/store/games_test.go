package store

import (
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

func TestValidID(t *testing.T) {
	for id, want := range map[string]bool{
		"pl-20261203-k3x9q2":        true,
		"im-3fa94c0d12ab":           true,
		"li-abcdEFGH":               true,
		"my_game-2":                 true,
		"":                          false,
		"../config":                 false,
		"..":                        false,
		"a/b":                       false,
		`a\b`:                       false,
		"a.pgn":                     false,
		"-dash-first":               false,
		"has space":                 false,
		"CON":                       false,
		"lpt1":                      false,
		strings.Repeat("x", 65):     false,
		strings.Repeat("x", 64):     true,
		"café":                      false,
		"pl-20261203-k3x9q2\x00zip": false,
	} {
		if got := ValidID(id); got != want {
			t.Errorf("ValidID(%q) = %v, want %v", id, got, want)
		}
	}
}

func TestNewLocalID(t *testing.T) {
	re := regexp.MustCompile(`^pl-20261203-[a-z0-9]{6}$`)
	day := time.Date(2026, 12, 3, 23, 0, 0, 0, time.UTC)
	seen := map[string]bool{}
	for range 50 {
		id := NewLocalID(day)
		if !re.MatchString(id) || !ValidID(id) {
			t.Fatalf("bad id %q", id)
		}
		seen[id] = true
	}
	if len(seen) < 45 {
		t.Errorf("only %d distinct ids in 50", len(seen))
	}
}

func TestReplaceGame(t *testing.T) {
	s, _ := Open(t.TempDir())
	old := []byte("[White \"A\"]\n\n1. e4 *\n")
	if err := s.ReplaceGame("im-000000000001", old); !errors.Is(err, ErrNotFound) {
		t.Fatalf("replace a missing game: %v, want ErrNotFound", err)
	}
	if err := s.AddGame("im-000000000001", old); err != nil {
		t.Fatal(err)
	}
	edited := []byte("[White \"A\"]\n\n1. e4 (1. d4) *\n")
	if err := s.ReplaceGame("im-000000000001", edited); err != nil {
		t.Fatal(err)
	}
	if got, err := s.ReadGame("im-000000000001"); err != nil || string(got) != string(edited) {
		t.Errorf("read = %q, %v", got, err)
	}
	if list, _ := s.ListGames(); len(list) != 1 || list[0].ID != "im-000000000001" {
		t.Errorf("list = %+v", list)
	}
	if err := s.ReplaceGame("../config", edited); !errors.Is(err, ErrInvalid) {
		t.Errorf("bad id: %v, want ErrInvalid", err)
	}
}

func TestGamesAddReadListDelete(t *testing.T) {
	s, _ := Open(t.TempDir())
	if list, err := s.ListGames(); err != nil || len(list) != 0 {
		t.Fatalf("empty list = %v, %v", list, err)
	}
	pgn := []byte("[White \"A\"]\n\n1. e4 *\n")
	if err := s.AddGame("im-000000000001", pgn); err != nil {
		t.Fatal(err)
	}
	if err := s.AddGame("im-000000000001", pgn); !errors.Is(err, ErrExists) {
		t.Fatalf("second add: %v, want ErrExists", err)
	}
	got, err := s.ReadGame("im-000000000001")
	if err != nil || string(got) != string(pgn) {
		t.Fatalf("read = %q, %v", got, err)
	}
	// Files that aren't games are left out of the list.
	dir := filepath.Join(s.Root(), gamesDir)
	os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("x"), 0o644)
	os.WriteFile(filepath.Join(dir, ".hidden.pgn"), []byte("x"), 0o644)
	os.WriteFile(filepath.Join(dir, "bad name.pgn"), []byte("x"), 0o644)
	list, _ := s.ListGames()
	if len(list) != 1 || list[0].ID != "im-000000000001" || list[0].Size != int64(len(pgn)) || list[0].ModTime.IsZero() {
		t.Fatalf("list = %+v", list)
	}

	if _, err := s.DeleteGame("im-000000000001"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReadGame("im-000000000001"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("read after delete: %v", err)
	}
	trashed, _ := filepath.Glob(filepath.Join(s.Root(), trashDir, "*-im-000000000001", "im-000000000001.pgn"))
	if len(trashed) != 1 {
		t.Fatalf("trash = %v", trashed)
	}
	if b, _ := os.ReadFile(trashed[0]); string(b) != string(pgn) {
		t.Error("the trashed file changed")
	}
	// Deleting the same id again in the same second gets its own folder.
	s.AddGame("im-000000000001", pgn)
	if _, err := s.DeleteGame("im-000000000001"); err != nil {
		t.Fatal(err)
	}
	all, _ := filepath.Glob(filepath.Join(s.Root(), trashDir, "*-im-000000000001*"))
	if len(all) != 2 {
		t.Errorf("trash folders = %v", all)
	}
	if _, err := s.DeleteGame("im-000000000001"); !errors.Is(err, ErrNotFound) {
		t.Errorf("delete missing: %v", err)
	}
}

func TestGamePathsAreChecked(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(filepath.Join(dir, "data"))
	os.WriteFile(filepath.Join(dir, "secret.pgn"), []byte("x"), 0o644)
	for _, id := range []string{"../secret", "../../etc/passwd", "a/../../secret", ""} {
		if _, err := s.ReadGame(id); !errors.Is(err, ErrInvalid) {
			t.Errorf("ReadGame(%q): %v, want ErrInvalid", id, err)
		}
		if err := s.AddGame(id, []byte("x")); !errors.Is(err, ErrInvalid) {
			t.Errorf("AddGame(%q): %v, want ErrInvalid", id, err)
		}
		if _, err := s.DeleteGame(id); !errors.Is(err, ErrInvalid) {
			t.Errorf("DeleteGame(%q): %v, want ErrInvalid", id, err)
		}
	}
}

func TestCache(t *testing.T) {
	s, _ := Open(t.TempDir())
	var v map[string]int
	if ok, err := s.ReadCache("index", &v); ok || err != nil {
		t.Fatalf("missing cache: %v %v", ok, err)
	}
	if err := s.WriteCache("index", map[string]int{"a": 1}); err != nil {
		t.Fatal(err)
	}
	if ok, _ := s.ReadCache("index", &v); !ok || v["a"] != 1 {
		t.Fatalf("cache = %v", v)
	}
	os.WriteFile(s.cachePath("index"), []byte("{broken"), 0o644)
	if ok, err := s.ReadCache("index", &v); ok || err != nil {
		t.Fatalf("broken cache: %v %v", ok, err)
	}
}

// A trash that isn't a folder makes deleting fail, not hang.
func TestDeleteWithTrashAsFile(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	if err := s.AddGame("im-aaaaaaaaaaaa", []byte("1. e4 *\n")); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(dir, "trash"), []byte("not a folder"), 0o644)
	done := make(chan error, 1)
	go func() { _, err := s.DeleteGame("im-aaaaaaaaaaaa"); done <- err }()
	select {
	case err := <-done:
		if err == nil {
			t.Error("deleting into a trash that is a file succeeded")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("DeleteGame hangs when trash is a file")
	}
}
