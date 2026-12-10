package study

import (
	"encoding/json"
	"slices"
	"time"

	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// Where the reader stands in a study: the chapter, and the node in it as a path (pgn.Tree.At's syntax), with the
// time. It lives in the study's side file (studies/<id>.json) as "place", beside "read" (side.go), the chapters read so far
// (distinct, sorted); the other fields of that file (Eric's notes, anything later) are never touched. The shelf keeps both
// in memory, so listing the studies needs no file read.

// Place is where the reader last stood.
type Place struct {
	Chapter int       `json:"chapter"`
	Path    string    `json:"path"`
	At      time.Time `json:"at"`
}

// maxPath is the longest path SetPlace takes, in bytes: a path of 100 000 moves is already over 600 000.
const maxPath = 4096

var (
	errPlacePath = msg.New("server.study.placePath", "\"{path}\" isn't a place in a chapter.")
)

// readSide takes the place and the read count of e from its side file. A side that can't be read, or has neither,
// leaves them empty. The caller holds the write lock or the study's lock (readSide before the entry is swapped in), or owns e.
func (s *Shelf) readSide(e *entry) {
	e.place, e.done = nil, nil
	raw, err := s.st.StudySide(e.id)
	if err != nil || raw == nil {
		return
	}
	var side struct {
		Place *Place `json:"place"` // placeKey
		Read  []int  `json:"read"`  // readKey
	}
	if json.Unmarshal(raw, &side) != nil {
		return
	}
	e.place = side.Place
	slices.Sort(side.Read)
	e.done = slices.Compact(side.Read)
}

// SetPlace keeps where the reader stands in study id: chapter (1-based) and a path in it, and adds the chapter to
// those read. It wraps store.ErrNotFound for a study that isn't there and store.ErrInvalid for a chapter out of
// range or a path that doesn't parse; whether the path reaches a node would mean reading the chapter, so only its
// syntax is checked. It returns the study as listed, with the new place.
func (s *Shelf) SetPlace(id string, chapter int, path string) (Info, error) {
	if err := s.load(); err != nil {
		return Info{}, err
	}
	defer s.lockStudy(id)() // as SetNote: the chapter checked is the chapter the place is written for
	s.mu.RLock()
	e, err := s.find(id)
	nch := 0
	if err == nil {
		nch = len(e.chapters)
	}
	s.mu.RUnlock()
	if err != nil {
		return Info{}, err
	}
	if chapter < 1 || chapter > nch {
		return Info{}, errNoChapter.Wrap(store.ErrInvalid, "n", chapter)
	}
	if !pgn.ValidPath(path) || len(path) > maxPath {
		return Info{}, errPlacePath.Wrap(store.ErrInvalid, "path", path)
	}
	place := &Place{Chapter: chapter, Path: path, At: s.Now().UTC()}
	var read []int
	err = s.st.UpdateStudySide(id, func(side map[string]json.RawMessage) error {
		var done []int
		if raw, ok := side[readKey]; ok {
			_ = json.Unmarshal(raw, &done) // a "read" that isn't a list starts again
		}
		done = append(done, chapter)
		slices.Sort(done)
		done = slices.Compact(done)
		read = done
		b, err := json.Marshal(place)
		if err != nil {
			return err
		}
		side[placeKey] = b
		if b, err = json.Marshal(done); err != nil {
			return err
		}
		side[readKey] = b
		return nil
	})
	if err != nil {
		return Info{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	e.place, e.done = place, read
	return info(e), nil
}
