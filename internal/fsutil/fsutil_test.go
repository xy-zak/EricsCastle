package fsutil

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWriteAtomicLeavesNoTempFiles(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "x.json")
	for i := 0; i < 3; i++ {
		if err := WriteAtomic(p, []byte("{}")); err != nil {
			t.Fatal(err)
		}
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Fatalf("folder has %d entries, want 1", len(entries))
	}
}

func TestWriteAtomicCreatesFolderAndReplaces(t *testing.T) {
	p := filepath.Join(t.TempDir(), "a", "b", "x.json")
	if err := WriteAtomic(p, []byte("old")); err != nil {
		t.Fatal(err)
	}
	if err := WriteAtomic(p, []byte("new")); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(p); err != nil || string(b) != "new" {
		t.Fatalf("read %q, %v", b, err)
	}
}

func TestSetAsideKeepsContentAndUniqueNames(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "x.json")
	if err := os.WriteFile(p, []byte("broken"), 0o644); err != nil {
		t.Fatal(err)
	}
	first, err := SetAside(p)
	if err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(first); err != nil || string(b) != "broken" {
		t.Fatalf("set aside %q: %q, %v", first, b, err)
	}
	if !strings.Contains(filepath.Base(first), ".broken-") {
		t.Errorf("name %q has no .broken- stamp", first)
	}
	if err := os.WriteFile(p, []byte("broken again"), 0o644); err != nil {
		t.Fatal(err)
	}
	second, err := SetAside(p)
	if err != nil {
		t.Fatal(err)
	}
	if second == first {
		t.Fatalf("second set-aside reused %q", first)
	}
	if _, err := os.Stat(p); !os.IsNotExist(err) {
		t.Errorf("original still there: %v", err)
	}
}

func TestSetAsideMissingFile(t *testing.T) {
	if _, err := SetAside(filepath.Join(t.TempDir(), "nope")); err == nil {
		t.Fatal("setting aside a missing file should fail")
	}
}
