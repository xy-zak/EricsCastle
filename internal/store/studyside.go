package store

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
)

// Eric's side of a study: studies/<id>.json, his place, the chapters read and his notes.

// StudySide is Eric's side file of a study (studies/<id>.json) as the JSON it holds, or nil when there is none.
func (s *Store) StudySide(id string) (json.RawMessage, error) {
	if err := CheckStudyID(id); err != nil {
		return nil, err
	}
	b, err := os.ReadFile(s.studyPath(id, ".json"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !json.Valid(b) {
		return nil, nil // a file broken by hand is no side; it is left where it is
	}
	return b, nil
}

// UpdateStudySide changes a study's side file (studies/<id>.json) with fn: read, change, write, under the studies
// lock, so two changes at once (the reader's place, a note) never lose one another. The file is read as a map of raw
// JSON values, so a field fn doesn't touch (the notes, the drill) is written back exactly as it was. A side file that
// isn't a JSON object is set aside (<name>.broken-<time>) and counts as none, as readJSON does. fn may return nil
// to keep its change or an error to write nothing. It wraps ErrNotFound when there is no such study.
func (s *Store) UpdateStudySide(id string, fn func(side map[string]json.RawMessage) error) error {
	if err := CheckStudyID(id); err != nil {
		return err
	}
	s.studiesMu.Lock()
	defer s.studiesMu.Unlock()
	f, err := s.readStudies()
	if err != nil {
		return err
	}
	if _, ok := f.Studies[id]; !ok {
		return NoStudy(id)
	}
	path := s.studyPath(id, ".json")
	side := map[string]json.RawMessage{}
	if _, err := readJSON(path, &side); err != nil {
		return err
	}
	if side == nil { // the file said null
		side = map[string]json.RawMessage{}
	}
	if err := fn(side); err != nil {
		return err
	}
	return writeJSON(path, side)
}
