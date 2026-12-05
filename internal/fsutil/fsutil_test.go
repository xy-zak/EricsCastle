package fsutil

import (
	"os"
	"path/filepath"
	"runtime"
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

func TestWriteAtomicMode(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows has no Unix file modes")
	}
	p := filepath.Join(t.TempDir(), "x.json")
	if err := WriteAtomic(p, []byte("{}")); err != nil {
		t.Fatal(err)
	}
	if st, err := os.Stat(p); err != nil {
		t.Fatal(err)
	} else if st.Mode().Perm() != 0o644 {
		t.Fatalf("new file mode %v, want 644", st.Mode().Perm())
	}
	// A hand-edited file keeps its mode when the app rewrites it.
	if err := os.Chmod(p, 0o640); err != nil {
		t.Fatal(err)
	}
	if err := WriteAtomic(p, []byte("{}")); err != nil {
		t.Fatal(err)
	}
	if st, err := os.Stat(p); err != nil {
		t.Fatal(err)
	} else if st.Mode().Perm() != 0o640 {
		t.Fatalf("existing file mode %v, want 640", st.Mode().Perm())
	}
}

func TestWriteAtomicPermForcesMode(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows has no Unix file modes")
	}
	p := filepath.Join(t.TempDir(), "auth.json")
	if err := WriteAtomic(p, []byte("old")); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(p, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := WriteAtomicPerm(p, []byte("new"), 0o600); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(p); err != nil || string(b) != "new" {
		t.Fatalf("read %q, %v", b, err)
	}
	if st, err := os.Stat(p); err != nil {
		t.Fatal(err)
	} else if st.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v, want 600", st.Mode().Perm())
	}
	// It keeps forcing the mode, even over a file that was loosened by hand.
	if err := os.Chmod(p, 0o666); err != nil {
		t.Fatal(err)
	}
	if err := WriteAtomicPerm(p, []byte("newer"), 0o600); err != nil {
		t.Fatal(err)
	}
	if st, err := os.Stat(p); err != nil {
		t.Fatal(err)
	} else if st.Mode().Perm() != 0o600 {
		t.Fatalf("mode after loosening %v, want 600", st.Mode().Perm())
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
