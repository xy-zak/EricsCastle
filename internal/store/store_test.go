package store

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func ptr[T any](v T) *T { return &v }

func TestDefaultsWithoutConfig(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if got := s.Settings(); !reflect.DeepEqual(got, DefaultSettings()) {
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
	if !reflect.DeepEqual(s.Settings(), DefaultSettings()) {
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

func TestOldConfigGetsNewDefaults(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, configFile), []byte(`{"theme":"dark","motion":"calm"}`), 0o644)
	s, _ := Open(dir)
	got := s.Settings()
	if got.Theme != "dark" || !got.Coords || !got.LegalDots || got.AutoQueen {
		t.Fatalf("settings = %+v", got)
	}
}

func TestBoardSettingsPatch(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	no, yes := false, true
	got, err := s.UpdateSettings(SettingsPatch{Coords: &no, AutoQueen: &yes})
	if err != nil {
		t.Fatal(err)
	}
	if got.Coords || !got.LegalDots || !got.AutoQueen || got.Theme != "system" {
		t.Fatalf("after patch: %+v", got)
	}
	again, _ := Open(dir)
	if !reflect.DeepEqual(again.Settings(), got) {
		t.Fatalf("reloaded = %+v, want %+v", again.Settings(), got)
	}
}

// A config.json that doesn't fit is set aside whole: none of its values are used.
func TestBrokenConfigKeepsNothing(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "config.json"), []byte(`{"theme":"dark","coords":"yes"}`), 0o644)
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := s.Settings(); !reflect.DeepEqual(got, DefaultSettings()) {
		t.Errorf("settings = %+v, want the defaults", got)
	}
}

func TestEngineSettings(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	if got := s.Settings(); got.EngineThreads != 0 || got.EngineHash != DefaultHash {
		t.Fatalf("defaults = %+v", got)
	}
	got, err := s.UpdateSettings(SettingsPatch{EngineThreads: ptr(1), EngineHash: ptr(32)})
	if err != nil || got.EngineThreads != 1 || got.EngineHash != 32 {
		t.Fatalf("patch = %+v, %v", got, err)
	}
	for _, p := range []SettingsPatch{
		{EngineThreads: ptr(-1)}, {EngineThreads: ptr(runtime.NumCPU() + 1)},
		{EngineHash: ptr(MinHash - 1)}, {EngineHash: ptr(MaxHash + 1)}, {EngineHash: ptr(0)},
	} {
		if _, err := s.UpdateSettings(p); !errors.Is(err, ErrInvalid) || !strings.Contains(err.Error(), "engine's") {
			t.Errorf("%+v: %v", p, err)
		}
	}
	if again, _ := Open(dir); !reflect.DeepEqual(again.Settings(), got) {
		t.Errorf("reloaded = %+v, want %+v", again.Settings(), got)
	}
	// Out of range by hand (or from a computer with more cores): the defaults.
	os.WriteFile(filepath.Join(dir, configFile), []byte(`{"engineThreads":4096,"engineHash":1}`), 0o644)
	if again, _ := Open(dir); again.Settings().EngineThreads != 0 || again.Settings().EngineHash != DefaultHash {
		t.Errorf("hand-edited = %+v", again.Settings())
	}
	if !strings.HasSuffix(s.EngineDir(), string(filepath.Separator)+"engine") || !strings.HasPrefix(s.EngineDir(), s.Root()) {
		t.Errorf("EngineDir = %s", s.EngineDir())
	}
}

// The language is kept as a code; which codes have words is the server's business (web.HasLanguage).
func TestLangSetting(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	if got := s.Settings().Lang; got != "en" {
		t.Fatalf("default lang = %q, want en", got)
	}
	for _, bad := range []string{"", "english", "de_DE", "../de", "DE"} {
		if _, err := s.UpdateSettings(SettingsPatch{Lang: ptr(bad)}); !errors.Is(err, ErrInvalid) || !strings.Contains(err.Error(), "the language must be a code") {
			t.Errorf("lang %q: err = %v, want ErrInvalid", bad, err)
		}
	}
	for _, good := range []string{"de", "pt-BR", "en"} {
		if got, err := s.UpdateSettings(SettingsPatch{Lang: ptr(good)}); err != nil || got.Lang != good {
			t.Errorf("lang %q: %+v %v", good, got, err)
		}
	}
	if _, err := s.UpdateSettings(SettingsPatch{Lang: ptr("de")}); err != nil {
		t.Fatal(err)
	}
	if s2, _ := Open(dir); s2.Settings().Lang != "de" {
		t.Errorf("lang not saved: %+v", s2.Settings())
	}
	os.WriteFile(filepath.Join(dir, configFile), []byte(`{"lang":"../../etc","theme":"dark"}`), 0o644)
	if got := mustOpen(t, dir).Settings(); got.Lang != "en" || got.Theme != "dark" {
		t.Errorf("a hand-edited bad lang: %+v, want en (and the theme kept)", got)
	}
}

func mustOpen(t *testing.T, dir string) *Store {
	t.Helper()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// Looking for updates on start is on unless turned off: a config.json from before the setting keeps it on, and the
// choice is saved.
func TestCheckUpdatesDefaultsOnAndSaves(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, configFile), []byte(`{"theme":"dark"}`), 0o644)
	s, _ := Open(dir)
	if !s.Settings().CheckUpdates {
		t.Fatal("a config.json without checkUpdates should check for updates")
	}
	got, err := s.UpdateSettings(SettingsPatch{CheckUpdates: ptr(false)})
	if err != nil || got.CheckUpdates {
		t.Fatalf("after turning it off: %+v, %v", got, err)
	}
	again, _ := Open(dir)
	if again.Settings().CheckUpdates || again.Settings().Theme != "dark" {
		t.Fatalf("reloaded = %+v, want checkUpdates off and the theme kept", again.Settings())
	}
	if got, _ := again.UpdateSettings(SettingsPatch{Theme: ptr("light")}); got.CheckUpdates {
		t.Fatal("a patch that leaves checkUpdates out turned it back on")
	}
}
