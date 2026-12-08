package store

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"regexp"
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
	errStudyLanguage = msg.New("server.store.studyLanguage", `"{language}" isn't a language code: give two or three lowercase letters such as en or de, or leave it blank.`)
	errStudyTopic    = msg.New("server.store.studyTopic", `"{topic}" isn't a topic: choose from {topics}.`)
	errStudyTitle    = msg.New("server.store.studyTitle", "Give the study a title of 1 to {max} characters.")
	errStudyTrashKey = msg.New("server.store.studyTrashKey", "{key} isn't a deleted study's folder.")
	errNoStudyTrash  = msg.New("server.store.noStudyTrash", "There's no deleted study {key} in the trash.")
)

var languagePattern = regexp.MustCompile(`^[a-z]{2,3}$`)

// ValidStudyID reports whether id can name a study: a valid id that starts with st- and goes on.
func ValidStudyID(id string) bool {
	return len(id) > len("st-") && strings.HasPrefix(id, "st-") && ValidID(id)
}

func checkStudyID(id string) error {
	if !ValidStudyID(id) {
		return invalid(errBadStudyID, "id", id)
	}
	return nil
}

// CheckStudyID is nil for a valid study id, else the sentence saying it isn't one (wrapping ErrInvalid).
func CheckStudyID(id string) error { return checkStudyID(id) }

func notFoundStudy(id string) error { return errNoStudy.Wrap(ErrNotFound, "id", id) }

// NoStudy is the sentence for a study that isn't on the shelf (wrapping ErrNotFound).
func NoStudy(id string) error { return notFoundStudy(id) }

// CheckStudyMeta is nil when m can be kept: a title, a language that is blank or a short code, and known topics.
// It also tidies m: the title trimmed, topics without repeats, and lists that are never nil.
func CheckStudyMeta(m *StudyMeta) error {
	m.Title = strings.TrimSpace(m.Title)
	if n := utf8.RuneCountInString(m.Title); n == 0 || n > MaxStudyTitle {
		return invalid(errStudyTitle, "max", MaxStudyTitle)
	}
	if m.Language != "" && !languagePattern.MatchString(m.Language) {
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

func (s *Store) studyTrash() string { return filepath.Join(s.root, trashDir, studiesDir) }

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
	if err := checkStudyID(id); err != nil {
		return StudyMeta{}, err
	}
	all, err := s.Studies()
	if err != nil {
		return StudyMeta{}, err
	}
	m, ok := all[id]
	if !ok {
		return StudyMeta{}, notFoundStudy(id)
	}
	return m, nil
}

// ReadStudyPGN is a study's PGN text as it was imported or fetched.
func (s *Store) ReadStudyPGN(id string) ([]byte, error) {
	if err := checkStudyID(id); err != nil {
		return nil, err
	}
	b, err := os.ReadFile(s.studyPath(id, ".pgn"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, notFoundStudy(id)
	}
	return b, err
}

// StudyFileStat is the size and modification time of a study's .pgn: what the shelf's cache (cache/studies.json) is
// checked against, as the library index is checked against its games' files. It wraps ErrNotFound when the study
// has no file.
func (s *Store) StudyFileStat(id string) (size int64, modified time.Time, err error) {
	if err := checkStudyID(id); err != nil {
		return 0, time.Time{}, err
	}
	fi, err := os.Stat(s.studyPath(id, ".pgn"))
	if errors.Is(err, fs.ErrNotExist) {
		return 0, time.Time{}, notFoundStudy(id)
	}
	if err != nil {
		return 0, time.Time{}, err
	}
	return fi.Size(), fi.ModTime(), nil
}

// StudySide is Eric's side file of a study (studies/<id>.json) as the JSON it holds, or nil when there is none.
func (s *Store) StudySide(id string) (json.RawMessage, error) {
	if err := checkStudyID(id); err != nil {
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
	if err := checkStudyID(id); err != nil {
		return err
	}
	s.studiesMu.Lock()
	defer s.studiesMu.Unlock()
	f, err := s.readStudies()
	if err != nil {
		return err
	}
	if _, ok := f.Studies[id]; !ok {
		return notFoundStudy(id)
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

// AddStudy puts a new study on the shelf: its PGN first, then its metadata. It wraps ErrExists when the id is
// already there, and ErrInvalid for a bad id or metadata (CheckStudyMeta).
func (s *Store) AddStudy(id string, meta StudyMeta, pgn []byte) error {
	if err := checkStudyID(id); err != nil {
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
	if err := checkStudyID(id); err != nil {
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
		return StudyMeta{}, notFoundStudy(id)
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
	if err := checkStudyID(id); err != nil {
		return StudyMeta{}, err
	}
	var out StudyMeta
	err := s.updateStudies(func(f *studyFile) error {
		m, ok := f.Studies[id]
		if !ok {
			return notFoundStudy(id)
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

// DeleteStudy moves a study (its PGN, its side file and its entry) to trash/studies/<stamp>-<id>[-n]/ and returns
// that folder's name, its trash key, by which RestoreStudy puts it back.
func (s *Store) DeleteStudy(id string) (string, error) {
	if err := checkStudyID(id); err != nil {
		return "", err
	}
	dir := ""
	err := s.updateStudies(func(f *studyFile) error {
		meta, ok := f.Studies[id]
		if !ok {
			return notFoundStudy(id)
		}
		var err error
		if dir, err = s.newStudyTrash(id); err != nil {
			return err
		}
		if err := writeJSON(filepath.Join(dir, "meta.json"), meta); err != nil {
			return err
		}
		for _, ext := range []string{".json", ".pgn"} { // a file that isn't there is no loss: the entry goes anyway
			if err := os.Rename(s.studyPath(id, ext), filepath.Join(dir, id+ext)); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return err
			}
		}
		fsutil.SyncDir(filepath.Join(s.root, studiesDir))
		fsutil.SyncDir(dir)
		delete(f.Studies, id)
		return nil
	})
	if err != nil {
		if dir != "" { // the entry stays, so the files go back (a rename of one that isn't there fails harmlessly)
			for _, ext := range []string{".json", ".pgn"} {
				os.Rename(filepath.Join(dir, id+ext), s.studyPath(id, ext))
			}
			os.RemoveAll(dir)
		}
		return "", err
	}
	return filepath.Base(dir), nil
}

// newStudyTrash makes a new trash folder for study id, trash/studies/<stamp>-<id>[-n].
func (s *Store) newStudyTrash(id string) (string, error) {
	stamp := time.Now().UTC().Format("20060102-150405")
	dir := filepath.Join(s.studyTrash(), stamp+"-"+id)
	for n := 2; ; n++ {
		_, err := os.Stat(dir)
		if errors.Is(err, fs.ErrNotExist) {
			break
		}
		if err != nil || n > 100 { // not a folder, or can't be read: MkdirAll says why
			break
		}
		dir = filepath.Join(s.studyTrash(), fmt.Sprintf("%s-%s-%d", stamp, id, n))
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	fsutil.SyncDir(filepath.Dir(dir))
	return dir, nil
}

// studyTrashEntry reads one folder of trash/studies/: the study's id and when it was deleted. false when it isn't
// an entry (no such folder, or no metadata in it).
func (s *Store) studyTrashEntry(key string) (id string, deleted time.Time, ok bool, err error) {
	if !validTrashKey(key) {
		return "", time.Time{}, false, nil
	}
	deleted, rest, ok := trashStamp(key)
	if !ok {
		return "", time.Time{}, false, nil
	}
	dir := filepath.Join(s.studyTrash(), key)
	info, err := os.Lstat(dir)
	if errors.Is(err, fs.ErrNotExist) || err == nil && !info.IsDir() {
		return "", time.Time{}, false, nil
	}
	if err != nil {
		return "", time.Time{}, false, err
	}
	if _, err := os.Stat(filepath.Join(dir, "meta.json")); err != nil {
		return "", time.Time{}, false, nil
	}
	// the .pgn's name is the id (the key's name alone can't tell "<id>-2" from an id that ends in -2)
	files, err := os.ReadDir(dir)
	if err != nil {
		return "", time.Time{}, false, err
	}
	for _, f := range files {
		name, isPGN := strings.CutSuffix(f.Name(), ".pgn")
		if isPGN && f.Type().IsRegular() && ValidStudyID(name) && (rest == name || numbered(rest, name)) {
			return name, deleted, true, nil
		}
	}
	id = rest // a study whose file was already gone: only its entry is in the trash
	if i := strings.LastIndexByte(rest, '-'); i > 0 && numbered(rest, rest[:i]) {
		id = rest[:i]
	}
	if !ValidStudyID(id) {
		return "", time.Time{}, false, nil
	}
	return id, deleted, true, nil
}

// RestoreStudy puts a deleted study back (its PGN, its side file and its entry) and removes its trash folder. It
// wraps ErrExists when a study with that id is on the shelf again, and leaves the trash as it is then.
func (s *Store) RestoreStudy(key string) (string, error) {
	if !validTrashKey(key) {
		return "", invalid(errStudyTrashKey, "key", key)
	}
	var id string
	err := s.updateStudies(func(f *studyFile) error {
		var ok bool
		var err error
		if id, _, ok, err = s.studyTrashEntry(key); err != nil {
			return err
		} else if !ok {
			return errNoStudyTrash.Wrap(ErrNotFound, "key", key)
		}
		if _, there := f.Studies[id]; there {
			return errStudyExists.Wrap(ErrExists, "id", id)
		}
		dir := filepath.Join(s.studyTrash(), key)
		var meta StudyMeta
		if ok, err := readJSON(filepath.Join(dir, "meta.json"), &meta); err != nil {
			return err
		} else if !ok {
			return errNoStudyTrash.Wrap(ErrNotFound, "key", key)
		} else if err := CheckStudyMeta(&meta); err != nil {
			return err
		}
		var moved []string
		for _, ext := range []string{".pgn", ".json"} {
			dst := s.studyPath(id, ext)
			if _, err := os.Stat(dst); err == nil && ext == ".json" {
				continue // a side file that appeared meanwhile stays
			}
			switch err := os.Rename(filepath.Join(dir, id+ext), dst); {
			case err == nil:
				moved = append(moved, ext)
			case errors.Is(err, fs.ErrNotExist):
			default:
				for _, e := range moved {
					os.Rename(s.studyPath(id, e), filepath.Join(dir, id+e))
				}
				return err
			}
		}
		fsutil.SyncDir(filepath.Join(s.root, studiesDir))
		f.Studies[id] = meta
		return nil
	})
	if err != nil {
		return "", err
	}
	os.RemoveAll(filepath.Join(s.studyTrash(), key)) // best effort: what is left is only the empty folder
	fsutil.SyncDir(s.studyTrash())
	return id, nil
}

// PurgeStudyTrash removes the deleted studies deleted before the time, and returns how many went.
func (s *Store) PurgeStudyTrash(before time.Time) (int, error) {
	s.studiesMu.Lock()
	defer s.studiesMu.Unlock()
	entries, err := os.ReadDir(s.studyTrash())
	if errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	n := 0
	for _, e := range entries {
		at, _, ok := trashStamp(e.Name())
		if !e.IsDir() || !ok || !at.Before(before) {
			continue
		}
		if err := os.RemoveAll(filepath.Join(s.studyTrash(), e.Name())); err != nil {
			return n, err
		}
		n++
	}
	if n > 0 {
		fsutil.SyncDir(s.studyTrash())
	}
	return n, nil
}
