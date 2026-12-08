package store

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func TestUpdateStudySideKeepsWhatItDoesNotTouch(t *testing.T) {
	s := openStudies(t)
	if err := s.AddStudy(studyID, studyMeta(), []byte(studyPGN)); err != nil {
		t.Fatal(err)
	}
	// no side file yet: fn gets an empty map
	err := s.UpdateStudySide(studyID, func(side map[string]json.RawMessage) error {
		if len(side) != 0 {
			t.Errorf("side of none = %v", side)
		}
		side["place"] = json.RawMessage(`{"chapter":1,"path":"2"}`)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// a field written by a later step (notes, drill) is written back as it was
	path := filepath.Join(s.Root(), "studies", studyID+".json")
	if err := os.WriteFile(path, []byte(`{"place":{"chapter":1,"path":"2"},"notes":{"1|k|":"hello"},"drill":{"lines":{"a":{"box":2}}}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	err = s.UpdateStudySide(studyID, func(side map[string]json.RawMessage) error {
		side["read"] = json.RawMessage(`[1]`)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := s.StudySide(studyID)
	var got map[string]any
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	if got["notes"].(map[string]any)["1|k|"] != "hello" || got["drill"].(map[string]any)["lines"].(map[string]any)["a"].(map[string]any)["box"] != float64(2) ||
		got["place"].(map[string]any)["path"] != "2" || got["read"].([]any)[0] != float64(1) {
		t.Errorf("side = %s", b)
	}
	// an error from fn writes nothing
	boom := errors.New("boom")
	if err := s.UpdateStudySide(studyID, func(side map[string]json.RawMessage) error {
		side["place"] = json.RawMessage(`{}`)
		return boom
	}); !errors.Is(err, boom) {
		t.Errorf("error = %v", err)
	}
	if b2, _ := s.StudySide(studyID); !bytes.Equal(b2, b) {
		t.Errorf("a failed change was written: %s", b2)
	}
	// no such study, bad id
	if err := s.UpdateStudySide("st-li-zzzzzzzz", func(map[string]json.RawMessage) error { return nil }); !errors.Is(err, ErrNotFound) {
		t.Errorf("none: %v", err)
	}
	if err := s.UpdateStudySide("nope", func(map[string]json.RawMessage) error { return nil }); !errors.Is(err, ErrInvalid) {
		t.Errorf("bad id: %v", err)
	}
}

func TestUpdateStudySideBrokenFileIsSetAside(t *testing.T) {
	s := openStudies(t)
	if err := s.AddStudy(studyID, studyMeta(), []byte(studyPGN)); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(s.Root(), "studies", studyID+".json")
	if err := os.WriteFile(path, []byte(`{"notes": oops`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateStudySide(studyID, func(side map[string]json.RawMessage) error {
		side["read"] = json.RawMessage(`[2]`)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if aside, _ := filepath.Glob(path + ".broken-*"); len(aside) != 1 {
		t.Errorf("the broken file wasn't set aside: %v", aside)
	}
	if b, _ := s.StudySide(studyID); string(b) == "" || !json.Valid(b) {
		t.Errorf("side = %s", b)
	}
}

// two changes at once each keep their own field
func TestUpdateStudySideConcurrent(t *testing.T) {
	s := openStudies(t)
	if err := s.AddStudy(studyID, studyMeta(), []byte(studyPGN)); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for _, name := range []string{"a", "b", "c", "d", "e", "f"} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := s.UpdateStudySide(studyID, func(side map[string]json.RawMessage) error {
				side[name] = json.RawMessage(`1`)
				return nil
			}); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	b, _ := s.StudySide(studyID)
	var got map[string]int
	if err := json.Unmarshal(b, &got); err != nil || len(got) != 6 {
		t.Errorf("side = %s, %v", b, err)
	}
}

func TestReplaceStudyChangesTheSideFileInTheSameStep(t *testing.T) {
	s := openStudies(t)
	if err := s.AddStudy(studyID, studyMeta(), []byte(studyPGN)); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(s.Root(), "studies", studyID+".json")
	noop := func(*StudyMeta) {}

	// side given but changing nothing: a study with no side file doesn't get one
	if _, err := s.ReplaceStudy(studyID, []byte("new one\n"), noop, func(map[string]json.RawMessage) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("a side file appeared: %v", err)
	}

	// side nil: the side file is not touched; side given: it is changed (the orphans field is just another field)
	if err := os.WriteFile(path, []byte(`{"notes":{"2|k|":"hi"},"drill":{"x":1}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReplaceStudy(studyID, []byte("two\n"), noop, nil); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(path); string(b) != `{"notes":{"2|k|":"hi"},"drill":{"x":1}}` { // not even re-indented
		t.Errorf("side = %s", b)
	}
	if _, err := s.ReplaceStudy(studyID, []byte("three\n"), noop, func(side map[string]json.RawMessage) error {
		side["notes"] = json.RawMessage(`{"3|k|":"hi"}`)
		side["orphans"] = json.RawMessage(`{"abcd|k|":"gone"}`)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	b, _ := s.StudySide(studyID)
	var side map[string]json.RawMessage
	compact := func(r json.RawMessage) string {
		var out bytes.Buffer
		_ = json.Compact(&out, r)
		return out.String()
	}
	if err := json.Unmarshal(b, &side); err != nil || compact(side["notes"]) != `{"3|k|":"hi"}` || compact(side["orphans"]) != `{"abcd|k|":"gone"}` || compact(side["drill"]) != `{"x":1}` {
		t.Errorf("side = %s, %v", b, err)
	}
	if p, _ := s.ReadStudyPGN(studyID); string(p) != "three\n" {
		t.Errorf("pgn = %q", p)
	}

	// an error from side writes nothing, the PGN included
	wantErr := errors.New("no")
	if _, err := s.ReplaceStudy(studyID, []byte("four\n"), noop, func(side map[string]json.RawMessage) error {
		side["notes"] = json.RawMessage(`{}`)
		return wantErr
	}); !errors.Is(err, wantErr) {
		t.Fatalf("err = %v", err)
	}
	if p, _ := s.ReadStudyPGN(studyID); string(p) != "three\n" {
		t.Errorf("pgn after the error = %q", p)
	}
	if b2, _ := s.StudySide(studyID); !bytes.Equal(b2, b) {
		t.Errorf("side after the error = %s", b2)
	}
}
