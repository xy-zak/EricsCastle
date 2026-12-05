package store

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func openTemp(t *testing.T) *Store {
	t.Helper()
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestAuthRoundTrip(t *testing.T) {
	s := openTemp(t)
	if _, ok, err := s.Auth(); ok || err != nil {
		t.Fatalf("fresh folder: ok=%v err=%v, want signed out", ok, err)
	}
	exp := time.Now().UTC().Add(24 * time.Hour).Truncate(time.Second)
	in := Auth{ID: "z_sl", Username: "Z_sl", Title: "FM", Token: "lip_secret", Scopes: []string{"board:play", "challenge:read"}, Expires: exp, Created: time.Now().UTC().Truncate(time.Second)}
	if err := s.SetAuth(in); err != nil {
		t.Fatal(err)
	}
	got, ok, err := s.Auth()
	if err != nil || !ok {
		t.Fatalf("after SetAuth: ok=%v err=%v", ok, err)
	}
	if got.ID != in.ID || got.Username != in.Username || got.Title != in.Title || got.Token != in.Token || !got.Expires.Equal(in.Expires) || len(got.Scopes) != 2 || got.Scopes[0] != "board:play" {
		t.Fatalf("auth = %+v, want %+v", got, in)
	}
	if got.Invalid {
		t.Error("a fresh sign-in is invalid")
	}
	got.Invalid = true
	if err := s.SetAuth(got); err != nil {
		t.Fatal(err)
	}
	if again, _, _ := s.Auth(); !again.Invalid {
		t.Error("invalid wasn't kept")
	}
}

func TestAuthFileMode(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows has no Unix file modes")
	}
	s := openTemp(t)
	if err := s.SetAuth(Auth{ID: "z_sl", Username: "Z_sl", Token: "lip_secret"}); err != nil {
		t.Fatal(err)
	}
	st, err := os.Stat(filepath.Join(s.Root(), "auth.json"))
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("auth.json mode %v, want 600", st.Mode().Perm())
	}
	// A hand-loosened file is tightened again on the next save.
	if err := os.Chmod(filepath.Join(s.Root(), "auth.json"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := s.SetAuth(Auth{ID: "z_sl", Username: "Z_sl", Token: "lip_secret"}); err != nil {
		t.Fatal(err)
	}
	if st, err := os.Stat(filepath.Join(s.Root(), "auth.json")); err != nil {
		t.Fatal(err)
	} else if st.Mode().Perm() != 0o600 {
		t.Fatalf("auth.json mode after loosening %v, want 600", st.Mode().Perm())
	}
}

func TestClearAuth(t *testing.T) {
	s := openTemp(t)
	if err := s.ClearAuth(); err != nil {
		t.Fatalf("clearing none: %v", err)
	}
	if err := s.SetAuth(Auth{ID: "z_sl", Username: "Z_sl", Token: "lip_secret"}); err != nil {
		t.Fatal(err)
	}
	if err := s.ClearAuth(); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := s.Auth(); ok || err != nil {
		t.Fatalf("after ClearAuth: ok=%v err=%v, want signed out", ok, err)
	}
	if _, err := os.Stat(filepath.Join(s.Root(), "auth.json")); !os.IsNotExist(err) {
		t.Errorf("auth.json still there: %v", err)
	}
}

func TestBrokenAuthIsSignedOut(t *testing.T) {
	s := openTemp(t)
	if err := os.WriteFile(filepath.Join(s.Root(), "auth.json"), []byte(`{"token": `), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := s.Auth(); ok || err != nil {
		t.Fatalf("broken auth.json: ok=%v err=%v, want signed out", ok, err)
	}
	entries, _ := os.ReadDir(s.Root())
	aside := false
	for _, e := range entries {
		if len(e.Name()) > len("auth.json.broken-") && e.Name()[:len("auth.json.broken-")] == "auth.json.broken-" {
			aside = true
		}
	}
	if !aside {
		t.Error("the broken auth.json wasn't set aside")
	}
}
