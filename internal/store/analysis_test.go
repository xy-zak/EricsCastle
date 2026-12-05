package store

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"ericscastle/internal/analysis"
)

func TestAnalysisFiles(t *testing.T) {
	s, _ := Open(t.TempDir())
	a := &analysis.Analysis{Version: analysis.Version, Engine: "Stockfish 19", Preset: "quick", Moves: "abc"}
	if err := s.WriteAnalysis("im-000000000001", a); !errors.Is(err, ErrNotFound) {
		t.Fatalf("analysis of a game that isn't there: %v", err)
	}
	if _, err := s.ReadAnalysis("im-000000000001"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("no analysis: %v", err)
	}
	if err := s.WriteAnalysis("../config", a); !errors.Is(err, ErrInvalid) {
		t.Errorf("bad id: %v", err)
	}
	s.AddGame("im-000000000001", []byte("1. e4 *\n"))
	if err := s.WriteAnalysis("im-000000000001", a); err != nil {
		t.Fatal(err)
	}
	got, err := s.ReadAnalysis("im-000000000001")
	if err != nil || got.Engine != "Stockfish 19" || got.Moves != "abc" {
		t.Fatalf("read back: %+v %v", got, err)
	}
	if f, err := s.StatAnalysis("im-000000000001"); err != nil || f.Size == 0 {
		t.Errorf("stat: %+v %v", f, err)
	}
	if list, err := s.ListAnalyses(); err != nil || len(list) != 1 || list[0].ID != "im-000000000001" {
		t.Errorf("list: %+v %v", list, err)
	}
	// Another format version counts as none and is left alone.
	path := filepath.Join(s.Root(), "analysis", "im-000000000001.json")
	os.WriteFile(path, []byte(`{"version": 99}`), 0o644)
	if _, err := s.ReadAnalysis("im-000000000001"); !errors.Is(err, ErrNotFound) {
		t.Errorf("version 99: %v", err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Error("a newer version's file was moved")
	}
	// A broken file is set aside.
	os.WriteFile(path, []byte(`{"version": 1, "plies": "nope"`), 0o644)
	if _, err := s.ReadAnalysis("im-000000000001"); !errors.Is(err, ErrNotFound) {
		t.Errorf("broken: %v", err)
	}
	if aside, _ := filepath.Glob(path + ".broken-*"); len(aside) != 1 {
		t.Errorf("broken file not set aside: %v", aside)
	}
	// Deleting the game takes its analysis to the same trash folder.
	if err := s.WriteAnalysis("im-000000000001", a); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DeleteGame("im-000000000001"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Error("analysis left behind")
	}
	trash, _ := filepath.Glob(filepath.Join(s.Root(), "trash", "*-im-000000000001", "*"))
	if len(trash) != 2 {
		t.Errorf("trash holds %v", trash)
	}
	if err := s.WriteAnalysis("im-000000000001", a); !errors.Is(err, ErrNotFound) {
		t.Errorf("analysis saved after its game was deleted: %v", err)
	}
}

func TestAnalysisSettings(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	if set := s.Settings(); !set.AutoAnalyse || set.AnalysisPreset != "standard" {
		t.Errorf("defaults: %+v", set)
	}
	off, deep, huge := false, "deep", "huge"
	if _, err := s.UpdateSettings(SettingsPatch{AnalysisPreset: &huge}); !errors.Is(err, ErrInvalid) {
		t.Errorf("preset huge: %v", err)
	}
	set, err := s.UpdateSettings(SettingsPatch{AutoAnalyse: &off, AnalysisPreset: &deep})
	if err != nil || set.AutoAnalyse || set.AnalysisPreset != "deep" {
		t.Fatalf("patch: %+v %v", set, err)
	}
	s2, _ := Open(dir)
	if set := s2.Settings(); set.AutoAnalyse || set.AnalysisPreset != "deep" {
		t.Errorf("reloaded: %+v", set)
	}
	os.WriteFile(filepath.Join(dir, "config.json"), []byte(`{"analysisPreset": "ultra"}`), 0o644)
	s3, _ := Open(dir)
	if set := s3.Settings(); !set.AutoAnalyse || set.AnalysisPreset != "standard" {
		t.Errorf("hand-edited preset: %+v", set)
	}
}
