package store

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"ericscastle/internal/analysis"
)

// trashFolder is a deleted game's folder, made by hand with a given stamp.
func trashFolder(t *testing.T, s *Store, stamp, id string) string {
	t.Helper()
	dir := filepath.Join(s.Root(), trashDir, stamp+"-"+id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, id+".pgn"), []byte("[White \"A\"]\n\n1. e4 *\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

// TestNewTrashDirNumbersCopies: a second folder for the same id in the same second gets the -2 suffix.
func TestNewTrashDirNumbersCopies(t *testing.T) {
	parent := t.TempDir()
	// Both calls must land in the same second for the second folder to be numbered: start just after a boundary.
	time.Sleep(time.Until(time.Now().Truncate(time.Second).Add(time.Second + 100*time.Millisecond)))
	first, err := newTrashDir(parent, "im-000000000005")
	if err != nil {
		t.Fatal(err)
	}
	second, err := newTrashDir(parent, "im-000000000005")
	if err != nil {
		t.Fatal(err)
	}
	if got, want := filepath.Base(second), filepath.Base(first)+"-2"; got != want {
		t.Errorf("second folder = %q, want %q", got, want)
	}
}

func TestTrashDeleteListRestore(t *testing.T) {
	s, _ := Open(t.TempDir())
	const id = "im-000000000001"
	pgn := []byte("[White \"A\"]\n[Black \"B\"]\n\n1. e4 *\n")
	if err := s.AddGame(id, pgn); err != nil {
		t.Fatal(err)
	}
	if err := s.SetFavourite([]string{id}, true); err != nil {
		t.Fatal(err)
	}
	if err := s.WriteAnalysis(id, &analysis.Analysis{Version: analysis.Version}); err != nil {
		t.Fatal(err)
	}
	key, err := s.DeleteGame(id)
	if err != nil || key == "" {
		t.Fatalf("DeleteGame = %q, %v", key, err)
	}
	// the server drops the library entry after deleting (as it does for many games)
	if err := s.GamesDeleted([]string{id}); err != nil {
		t.Fatal(err)
	}
	if favs, _ := s.Favourites(); favs[id] {
		t.Error("the favourite stayed in library.json")
	}
	if _, err := os.Stat(filepath.Join(s.Root(), trashDir, key, id+".meta.json")); err != nil {
		t.Errorf("no meta in the trash: %v", err)
	}

	list, err := s.ListTrash()
	if err != nil || len(list) != 1 {
		t.Fatalf("ListTrash = %+v, %v", list, err)
	}
	if e := list[0]; e.Key != key || e.ID != id || !e.Analysed || e.Deleted.IsZero() {
		t.Errorf("entry = %+v", e)
	}
	if b, err := s.ReadTrash(key); err != nil || string(b) != string(pgn) {
		t.Errorf("ReadTrash = %q, %v", b, err)
	}

	back, err := s.RestoreTrash(key)
	if err != nil || back != id {
		t.Fatalf("RestoreTrash = %q, %v", back, err)
	}
	if b, err := s.ReadGame(id); err != nil || string(b) != string(pgn) {
		t.Errorf("the game is not back: %q, %v", b, err)
	}
	if _, err := s.ReadAnalysis(id); err != nil {
		t.Errorf("the analysis is not back: %v", err)
	}
	if favs, _ := s.Favourites(); !favs[id] {
		t.Error("the favourite is not back")
	}
	if list, _ := s.ListTrash(); len(list) != 0 {
		t.Errorf("trash after restore = %+v", list)
	}
}

func TestTrashRestoreConflict(t *testing.T) {
	s, _ := Open(t.TempDir())
	const id = "im-000000000002"
	if err := s.AddGame(id, []byte("1. e4 *\n")); err != nil {
		t.Fatal(err)
	}
	key, err := s.DeleteGame(id)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.AddGame(id, []byte("1. d4 *\n")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RestoreTrash(key); !errors.Is(err, ErrExists) {
		t.Fatalf("restore over a game = %v, want ErrExists", err)
	}
	if list, _ := s.ListTrash(); len(list) != 1 {
		t.Errorf("a refused restore changed the trash: %+v", list)
	}
}

func TestTrashPurge(t *testing.T) {
	s, _ := Open(t.TempDir())
	old := trashFolder(t, s, "20000101-000000", "im-000000000003")
	trashFolder(t, s, time.Now().UTC().Format("20060102-150405"), "im-000000000004")
	if list, _ := s.ListTrash(); len(list) != 2 {
		t.Fatalf("list = %+v", list)
	}
	n, err := s.PurgeTrash(time.Now().Add(-TrashKeep))
	if err != nil || n != 1 {
		t.Fatalf("PurgeTrash = %d, %v", n, err)
	}
	if _, err := os.Stat(old); !errors.Is(err, os.ErrNotExist) {
		t.Error("the old entry is still there")
	}
	if list, _ := s.ListTrash(); len(list) != 1 {
		t.Errorf("after purge = %+v", list)
	}
	if n, err := s.EmptyTrash(); err != nil || n != 1 {
		t.Errorf("EmptyTrash = %d, %v", n, err)
	}
	if list, _ := s.ListTrash(); len(list) != 0 {
		t.Errorf("after empty = %+v", list)
	}
}

func TestTrashBadKeys(t *testing.T) {
	s, _ := Open(t.TempDir())
	for _, key := range []string{"", ".", "..", "../games", "a/b", `a\b`, "/etc"} {
		if _, err := s.RestoreTrash(key); !errors.Is(err, ErrInvalid) {
			t.Errorf("RestoreTrash(%q) = %v, want ErrInvalid", key, err)
		}
		if err := s.DeleteTrash(key); !errors.Is(err, ErrInvalid) {
			t.Errorf("DeleteTrash(%q) = %v, want ErrInvalid", key, err)
		}
	}
	if _, err := s.RestoreTrash("20990101-000000-li-abcd"); !errors.Is(err, ErrNotFound) {
		t.Errorf("restoring a missing entry = %v, want ErrNotFound", err)
	}
	// malformed folders are passed over, not listed
	os.MkdirAll(filepath.Join(s.Root(), trashDir, "not-a-stamp"), 0o755)
	os.MkdirAll(filepath.Join(s.Root(), trashDir, "20200101-000000-bad id"), 0o755)
	if list, err := s.ListTrash(); err != nil || len(list) != 0 {
		t.Errorf("malformed folders listed: %+v, %v", list, err)
	}
}
