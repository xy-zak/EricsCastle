package store

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"ericscastle/internal/fsutil"
	"ericscastle/internal/msg"
)

// The Study tab's files (docs/STUDY.md):
//
//	studies.json       {"studies": {"<id>": StudyMeta}}, changed only through updateStudies
//	studies/<id>.pgn   the chapters as imported or fetched, never rewritten by the reader
//	studies/<id>.json  Eric's side of the study (his notes, place, drill), kept as the raw JSON it is
//	trash/studies/<stamp>-<id>[-n]/   a deleted study: <id>.pgn, <id>.json when it had one, and meta.json (its
//	                   studies.json entry). Kept apart from the games' trash, which would take the .pgn for a game.
const (
	studiesFile = "studies.json"
	studiesDir  = "studies"
)

// StudyTopics are the topics a study can have, in the order the UI lists them.
var StudyTopics = []string{"opening", "middlegame", "endgame", "tactics", "games", "other"}

// The kinds of source a study comes from (StudySource.Kind).
const (
	SourceImport    = "import"
	SourceLichess   = "lichess"
	SourceWikibooks = "wikibooks"
	SourceCatalogue = "catalogue"
)

// MaxStudyTitle is the longest title a study can have, in characters.
const MaxStudyTitle = 200

// StudySource says where a study came from.
type StudySource struct {
	Kind      string    `json:"kind"` // import, lichess, wikibooks or catalogue
	URL       string    `json:"url,omitempty"`
	Study     string    `json:"study,omitempty"`     // a Lichess study's own id
	Catalogue string    `json:"catalogue,omitempty"` // a catalogue entry's id
	Fetched   time.Time `json:"fetched,omitzero"`
	Modified  time.Time `json:"modified,omitzero"` // when the source said it last changed (Lichess's Last-Modified)
}

// StudyMeta is what studies.json keeps about a study besides its file.
type StudyMeta struct {
	Title    string      `json:"title"`
	Author   string      `json:"author,omitempty"`
	Language string      `json:"language"` // "" is unknown, else a short code such as "en" or "de"
	Topics   []string    `json:"topics"`   // each one of StudyTopics
	ECO      []string    `json:"eco"`      // the chapters' ECO codes, distinct and sorted
	Source   StudySource `json:"source"`
	Licence  string      `json:"licence,omitempty"`
	Added    time.Time   `json:"added"`
	Chapters int         `json:"chapters"`
}

type studyFile struct {
	Studies map[string]StudyMeta `json:"studies"`
}

var (
	errBadStudyID    = msg.New("server.store.badStudyID", `"{id}" isn't a valid study id.`)
	errNoStudy       = msg.New("server.store.noStudy", "There's no study {id} on the Study tab.")
	errStudyExists   = msg.New("server.store.studyExists", "Study {id} is already on the Study tab.")
	errStudyLanguage = msg.New("server.store.studyLanguage", `"{language}" isn't a language code: give two or three lowercase letters such as en or de (a region is fine too, pt-BR), or leave it blank.`)
	errStudyTopic    = msg.New("server.store.studyTopic", `"{topic}" isn't a topic: choose from {topics}.`)
	errStudyTitle    = msg.New("server.store.studyTitle", "Give the study a title of 1 to {max} characters.")
	errStudyTrashKey = msg.New("server.store.studyTrashKey", "{key} isn't a deleted study's folder.")
	errNoStudyTrash  = msg.New("server.store.noStudyTrash", "There's no deleted study {key} in the trash.")
)

// ValidStudyID reports whether id can name a study: a valid id that starts with st- and goes on.
func ValidStudyID(id string) bool {
	return len(id) > len("st-") && strings.HasPrefix(id, "st-") && ValidID(id)
}

// CheckStudyID is nil for a valid study id, else the sentence saying it isn't one (wrapping ErrInvalid).
func CheckStudyID(id string) error {
	if !ValidStudyID(id) {
		return invalid(errBadStudyID, "id", id)
	}
	return nil
}

// NoStudy is the sentence for a study that isn't on the shelf (wrapping ErrNotFound).
func NoStudy(id string) error { return errNoStudy.Wrap(ErrNotFound, "id", id) }

// CheckStudyMeta is nil when m can be kept: a title, a language that is blank or a code (ValidLang), and known topics.
// It also tidies m: the title trimmed, topics without repeats, and lists that are never nil.
func CheckStudyMeta(m *StudyMeta) error {
	m.Title = strings.TrimSpace(m.Title)
	if n := utf8.RuneCountInString(m.Title); n == 0 || n > MaxStudyTitle {
		return invalid(errStudyTitle, "max", MaxStudyTitle)
	}
	if m.Language != "" && !ValidLang(m.Language) {
		return invalid(errStudyLanguage, "language", m.Language)
	}
	topics := []string{}
	for _, t := range m.Topics {
		if !slices.Contains(StudyTopics, t) {
			return invalid(errStudyTopic, "topic", t, "topics", strings.Join(StudyTopics, ", "))
		}
		if !slices.Contains(topics, t) {
			topics = append(topics, t)
		}
	}
	m.Topics = topics
	if m.ECO == nil {
		m.ECO = []string{}
	}
	return nil
}

func (s *Store) studyPath(id, ext string) string {
	return filepath.Join(s.root, studiesDir, id+ext)
}

// readStudies reads studies.json (a missing one is none; a broken one is set aside, as readJSON does).
func (s *Store) readStudies() (studyFile, error) {
	f := studyFile{Studies: map[string]StudyMeta{}}
	if _, err := readJSON(s.path(studiesFile), &f); err != nil {
		return studyFile{Studies: map[string]StudyMeta{}}, err
	}
	if f.Studies == nil {
		f.Studies = map[string]StudyMeta{}
	}
	return f, nil
}

// updateStudies is every change to studies.json: read, change (fn), write, under one lock, so two changes at once
// can't lose either. fn also moves the study's files, so the files and the entry change together. Nothing is
// written when fn fails.
func (s *Store) updateStudies(fn func(*studyFile) error) error {
	s.studiesMu.Lock()
	defer s.studiesMu.Unlock()
	f, err := s.readStudies()
	if err != nil {
		return err
	}
	if err := fn(&f); err == errUnchanged {
		return nil
	} else if err != nil {
		return err
	}
	return writeJSON(s.path(studiesFile), f)
}

// Studies are the studies on the shelf, by id.
func (s *Store) Studies() (map[string]StudyMeta, error) {
	s.studiesMu.Lock()
	defer s.studiesMu.Unlock()
	f, err := s.readStudies()
	return f.Studies, err
}

// Study is one study's metadata. It wraps ErrNotFound when there is no such study.
func (s *Store) Study(id string) (StudyMeta, error) {
	if err := CheckStudyID(id); err != nil {
		return StudyMeta{}, err
	}
	all, err := s.Studies()
	if err != nil {
		return StudyMeta{}, err
	}
	m, ok := all[id]
	if !ok {
		return StudyMeta{}, NoStudy(id)
	}
	return m, nil
}

// ReadStudyPGN is a study's PGN text as it was imported or fetched.
func (s *Store) ReadStudyPGN(id string) ([]byte, error) {
	if err := CheckStudyID(id); err != nil {
		return nil, err
	}
	b, err := os.ReadFile(s.studyPath(id, ".pgn"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, NoStudy(id)
	}
	return b, err
}

// StudyFileStat is the size and modification time of a study's .pgn: what the shelf's cache (cache/studies.json) is
// checked against, as the library index is checked against its games' files. It wraps ErrNotFound when the study
// has no file.
func (s *Store) StudyFileStat(id string) (size int64, modified time.Time, err error) {
	if err := CheckStudyID(id); err != nil {
		return 0, time.Time{}, err
	}
	fi, err := os.Stat(s.studyPath(id, ".pgn"))
	if errors.Is(err, fs.ErrNotExist) {
		return 0, time.Time{}, NoStudy(id)
	}
	if err != nil {
		return 0, time.Time{}, err
	}
	return fi.Size(), fi.ModTime(), nil
}

// AddStudy puts a new study on the shelf: its PGN first, then its metadata. It wraps ErrExists when the id is
// already there, and ErrInvalid for a bad id or metadata (CheckStudyMeta).
func (s *Store) AddStudy(id string, meta StudyMeta, pgn []byte) error {
	if err := CheckStudyID(id); err != nil {
		return err
	}
	if err := CheckStudyMeta(&meta); err != nil {
		return err
	}
	return s.updateStudies(func(f *studyFile) error {
		if _, ok := f.Studies[id]; ok {
			return errStudyExists.Wrap(ErrExists, "id", id)
		}
		if err := fsutil.WriteAtomic(s.studyPath(id, ".pgn"), pgn); err != nil {
			return err
		}
		f.Studies[id] = meta
		return nil
	})
}

// ReplaceStudy puts a new PGN in place of a study's file and changes its metadata with fn (which sees the entry as
// it is now), under the studies lock, so a refresh from Lichess can't cross another change. The side file
// (studies/<id>.json: his place, the chapters read, his notes) is left as it is unless side is given: then side
// changes it as UpdateStudySide's fn would (a refresh moves the chapter numbers in it along with the chapters), in
// the same step, and it is written only if side changed something (a study with no side file doesn't get one).
// fn's change must pass CheckStudyMeta, else nothing is written; if the side file or studies.json can't be written
// the old PGN (and metadata) go back. It returns the metadata as saved and wraps ErrNotFound when there is no such
// study.
func (s *Store) ReplaceStudy(id string, pgn []byte, fn func(*StudyMeta), side func(map[string]json.RawMessage) error) (StudyMeta, error) {
	if err := CheckStudyID(id); err != nil {
		return StudyMeta{}, err
	}
	s.studiesMu.Lock()
	defer s.studiesMu.Unlock()
	f, err := s.readStudies()
	if err != nil {
		return StudyMeta{}, err
	}
	m, ok := f.Studies[id]
	if !ok {
		return StudyMeta{}, NoStudy(id)
	}
	fn(&m)
	if err := CheckStudyMeta(&m); err != nil {
		return StudyMeta{}, err
	}
	var sideNow, sideWas map[string]json.RawMessage // the side file as it will be, and as it is (nil: not changed)
	sidePath := s.studyPath(id, ".json")
	if side != nil {
		sideNow = map[string]json.RawMessage{}
		if _, err := readJSON(sidePath, &sideNow); err != nil {
			return StudyMeta{}, err
		}
		if sideNow == nil {
			sideNow = map[string]json.RawMessage{}
		}
		sideWas = maps.Clone(sideNow)
		if err := side(sideNow); err != nil {
			return StudyMeta{}, err
		}
		if maps.EqualFunc(sideWas, sideNow, func(a, b json.RawMessage) bool { return bytes.Equal(a, b) }) {
			sideNow = nil
		}
	}
	path := s.studyPath(id, ".pgn")
	old, oldErr := os.ReadFile(path)
	if err := fsutil.WriteAtomic(path, pgn); err != nil {
		return StudyMeta{}, err
	}
	undo := func() {
		if oldErr == nil {
			fsutil.WriteAtomic(path, old)
		}
	}
	if sideNow != nil {
		if err := writeJSON(sidePath, sideNow); err != nil {
			undo()
			return StudyMeta{}, err
		}
	}
	f.Studies[id] = m
	if err := writeJSON(s.path(studiesFile), f); err != nil {
		undo()
		if sideNow != nil {
			writeJSON(sidePath, sideWas)
		}
		return StudyMeta{}, err
	}
	return m, nil
}

// UpdateStudyMeta changes a study's metadata with fn, under the lock, and returns it as saved. fn's change must
// pass CheckStudyMeta, else nothing is written. It wraps ErrNotFound when there is no such study.
func (s *Store) UpdateStudyMeta(id string, fn func(*StudyMeta)) (StudyMeta, error) {
	if err := CheckStudyID(id); err != nil {
		return StudyMeta{}, err
	}
	var out StudyMeta
	err := s.updateStudies(func(f *studyFile) error {
		m, ok := f.Studies[id]
		if !ok {
			return NoStudy(id)
		}
		fn(&m)
		if err := CheckStudyMeta(&m); err != nil {
			return err
		}
		f.Studies[id] = m
		out = m
		return nil
	})
	return out, err
}
