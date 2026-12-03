package store

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func ptr(s string) *string { return &s }

func TestDefaultsWithoutConfig(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if got := s.Settings(); got != DefaultSettings() {
		t.Fatalf("settings = %+v, want defaults", got)
	}
}

func TestUpdateSettingsSavesAndReloads(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	got, err := s.UpdateSettings(SettingsPatch{Theme: ptr("dark")})
	if err != nil {
		t.Fatal(err)
	}
	if got.Theme != "dark" || got.Motion != "expressive" {
		t.Fatalf("after patch: %+v", got)
	}
	again, _ := Open(dir)
	if again.Settings().Theme != "dark" {
		t.Fatalf("reloaded theme = %q, want dark", again.Settings().Theme)
	}
}

func TestUpdateSettingsRefusesUnknownValues(t *testing.T) {
	s, _ := Open(t.TempDir())
	if _, err := s.UpdateSettings(SettingsPatch{Motion: ptr("wobbly")}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("err = %v, want ErrInvalid", err)
	}
	if s.Settings().Motion != "expressive" {
		t.Fatal("a refused patch changed the settings")
	}
}

func TestBrokenConfigIsSetAside(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, configFile), []byte("{not json"), 0o644)
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if s.Settings() != DefaultSettings() {
		t.Fatal("broken config should give defaults")
	}
	entries, _ := os.ReadDir(dir)
	found := false
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), configFile+".broken-") {
			found = true
		}
	}
	if !found {
		t.Fatal("broken config.json wasn't kept aside")
	}
}

func TestHandEditedUnknownValueFallsBack(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, configFile), []byte(`{"theme":"purple","motion":"calm"}`), 0o644)
	s, _ := Open(dir)
	if got := s.Settings(); got.Theme != "system" || got.Motion != "calm" {
		t.Fatalf("settings = %+v", got)
	}
}

func TestWriteAtomicLeavesNoTempFiles(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "x.json")
	for i := 0; i < 3; i++ {
		if err := writeAtomic(p, []byte("{}")); err != nil {
			t.Fatal(err)
		}
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Fatalf("folder has %d entries, want 1", len(entries))
	}
}
