package store

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPruneCache(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	write := func(name string, age time.Duration) string {
		t.Helper()
		if err := s.WriteCache(name, map[string]int{"n": 1}); err != nil {
			t.Fatal(err)
		}
		p := filepath.Join(s.Root(), "cache", name+".json")
		when := time.Now().Add(-age)
		if err := os.Chtimes(p, when, when); err != nil {
			t.Fatal(err)
		}
		return p
	}
	old := write("explorer/old", 31*24*time.Hour)
	fresh := write("explorer/fresh", time.Hour)
	pgn := write("explorer/pgn-abc123", 60*24*time.Hour) // a masters game's PGN never goes stale
	other := write("index", 60*24*time.Hour)             // another part of the cache is left alone
	tb := write("tablebase/old", 31*24*time.Hour)        // another folder isn't touched by explorer's prune

	n, err := s.PruneCache("explorer", 30*24*time.Hour, "pgn-")
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Errorf("removed %d files, want 1", n)
	}
	for _, p := range []string{old} {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Errorf("%s is still there", p)
		}
	}
	for _, p := range []string{fresh, pgn, other, tb} {
		if _, err := os.Stat(p); err != nil {
			t.Errorf("%s went: %v", p, err)
		}
	}
	// nothing there is no error
	if n, err := s.PruneCache("explorer", 30*24*time.Hour, "pgn-"); err != nil || n != 0 {
		t.Errorf("again: %d, %v", n, err)
	}

	// each folder has its own age; no keep list prunes everything old, and a folder that isn't there is no error
	if n, err := s.PruneCache("tablebase", 180*24*time.Hour); err != nil || n != 0 {
		t.Errorf("tablebase, 180 days: %d, %v", n, err)
	}
	if n, err := s.PruneCache("tablebase", 30*24*time.Hour); err != nil || n != 1 {
		t.Errorf("tablebase, 30 days: %d, %v", n, err)
	}
	if n, err := s.PruneCache("nothing-here", time.Hour); err != nil || n != 0 {
		t.Errorf("no folder: %d, %v", n, err)
	}
}
