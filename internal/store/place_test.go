package store

import (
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
	if b2, _ := s.StudySide(studyID); string(b2) != string(b) {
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
