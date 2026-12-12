package store

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode"

	"ericscastle/internal/fsutil"
	"ericscastle/internal/msg"
)

// trash/ holds deleted games, one folder each: trash/<stamp>-<id>[-n]/, the stamp
// yyyymmdd-hhmmss UTC, with <id>.pgn, its analysis (<id>.json) and its
// library.json entry (<id>.meta.json) when it had one. The app lists it,
// restores from it, and empties what is older than TrashKeep.

// TrashKeep is how long a deleted game stays in the trash before start-up
// removes it.
const TrashKeep = 30 * 24 * time.Hour

// TrashEntry is one deleted game in trash/, as ListTrash gives it.
type TrashEntry struct {
	Key      string    // the folder's name, which the API names it by
	ID       string    // the game's id
	Deleted  time.Time // from the folder's stamp (UTC)
	Analysed bool      // its analysis file is there too
}

var (
	errTrashKey = msg.New("server.store.trashKey", "{key} isn't a deleted game's folder.")
	errNoTrash  = msg.New("server.store.noTrash", "There's no deleted game {key} in the trash.")
)

// trashStamp reads a trash folder's name: the time it was deleted, and what follows it.
func trashStamp(key string) (time.Time, string, bool) {
	if len(key) < 16 || key[8] != '-' || key[15] != '-' {
		return time.Time{}, "", false
	}
	at, err := time.ParseInLocation("20060102-150405", key[:15], time.UTC)
	if err != nil {
		return time.Time{}, "", false
	}
	return at, key[16:], true
}

// validTrashKey is a folder name a trash entry can have: no path, only the
// name itself, so nothing outside trash/ can be reached with it.
func validTrashKey(key string) bool {
	return key != "" && key != "." && key != ".." && !strings.ContainsAny(key, `/\`) &&
		filepath.Base(key) == key && !filepath.IsAbs(key)
}

// newTrashDir makes a new trash folder for id under parent: <stamp>-<id>[-n], the stamp yyyymmdd-hhmmss UTC, and
// returns it. It is how a deleted game's and a deleted study's folder are named.
func newTrashDir(parent, id string) (string, error) {
	stamp := time.Now().UTC().Format("20060102-150405")
	dir := filepath.Join(parent, stamp+"-"+id)
	for n := 2; ; n++ {
		_, err := os.Stat(dir)
		if errors.Is(err, fs.ErrNotExist) {
			break
		}
		if err != nil || n > 100 { // not a folder, or can't be read: MkdirAll says why
			break
		}
		dir = filepath.Join(parent, fmt.Sprintf("%s-%s-%d", stamp, id, n))
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	fsutil.SyncDir(parent)
	return dir, nil
}

// numbered is whether rest is id with a copy's number after it ("<id>-2").
func numbered(rest, id string) bool {
	suffix, ok := strings.CutPrefix(rest, id+"-")
	if !ok || suffix == "" {
		return false
	}
	for _, r := range suffix {
		if !unicode.IsDigit(r) {
			return false
		}
	}
	return true
}

// readTrashEntry reads one folder: false when it isn't a trash entry (a
// malformed name or contents, which ListTrash passes over). err is only a
// failure to read the folder.
func (s *Store) readTrashEntry(key string) (TrashEntry, bool, error) {
	if !validTrashKey(key) {
		return TrashEntry{}, false, nil
	}
	deleted, rest, ok := trashStamp(key)
	if !ok {
		return TrashEntry{}, false, nil
	}
	dir := filepath.Join(s.root, trashDir, key)
	info, err := os.Lstat(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return TrashEntry{}, false, nil // not an entry (or gone)
	}
	if err != nil {
		return TrashEntry{}, false, err
	}
	if !info.IsDir() {
		return TrashEntry{}, false, nil // a file or a link, never followed
	}
	files, err := os.ReadDir(dir)
	if err != nil {
		return TrashEntry{}, false, err
	}
	for _, f := range files {
		id, ok := strings.CutSuffix(f.Name(), ".pgn")
		if !ok || !f.Type().IsRegular() || !ValidID(id) || (rest != id && !numbered(rest, id)) {
			continue
		}
		_, aerr := os.Stat(filepath.Join(dir, id+".json"))
		return TrashEntry{Key: key, ID: id, Deleted: deleted, Analysed: aerr == nil}, true, nil
	}
	return TrashEntry{}, false, nil // no game in it
}

// entry is the trash entry key names, or the sentence saying there is none.
func (s *Store) entry(key string) (TrashEntry, error) {
	if !validTrashKey(key) {
		return TrashEntry{}, invalid(errTrashKey, "key", key)
	}
	e, ok, err := s.readTrashEntry(key)
	if err != nil {
		return TrashEntry{}, err
	}
	if !ok {
		return TrashEntry{}, errNoTrash.Wrap(ErrNotFound, "key", key)
	}
	return e, nil
}

// ListTrash is every deleted game, newest first. A folder that isn't one is
// passed over.
func (s *Store) ListTrash() ([]TrashEntry, error) {
	entries, err := os.ReadDir(filepath.Join(s.root, trashDir))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	out := []TrashEntry{}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		if te, ok, err := s.readTrashEntry(e.Name()); err == nil && ok {
			out = append(out, te)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].Deleted.Equal(out[j].Deleted) {
			return out[i].Deleted.After(out[j].Deleted)
		}
		return out[i].Key > out[j].Key // the same second: -2 comes after the first
	})
	return out, nil
}

// ReadTrash is a deleted game's PGN text, by its trash key.
func (s *Store) ReadTrash(key string) ([]byte, error) {
	e, err := s.entry(key)
	if err != nil {
		return nil, err
	}
	return os.ReadFile(filepath.Join(s.root, trashDir, e.Key, e.ID+".pgn"))
}

// RestoreTrash puts a deleted game back: its PGN into games/, its analysis into
// analysis/ (when none is there), its library.json entry (favourite etc.) and
// removes the trash folder. It wraps ErrExists when a game with that id is in
// the library again, and leaves the trash as it is then.
func (s *Store) RestoreTrash(key string) (string, error) {
	s.gamesMu.Lock()
	defer s.gamesMu.Unlock()
	e, err := s.entry(key)
	if err != nil {
		return "", err
	}
	dir := filepath.Join(s.root, trashDir, e.Key)
	dst := s.gamePath(e.ID)
	if _, err := os.Stat(dst); err == nil {
		return "", errExists.Wrap(ErrExists, "id", e.ID)
	} else if !errors.Is(err, fs.ErrNotExist) {
		return "", err
	}
	if err := os.Rename(filepath.Join(dir, e.ID+".pgn"), dst); err != nil {
		return "", err
	}
	fsutil.SyncDir(filepath.Dir(dst))
	// from here the game is back: the rest is best effort, and its failure is no lost game
	a, aside := s.analysisPath(e.ID), filepath.Join(dir, e.ID+".json")
	if _, err := os.Stat(aside); err == nil {
		if _, err := os.Stat(a); errors.Is(err, fs.ErrNotExist) {
			if err := os.Rename(aside, a); err == nil {
				fsutil.SyncDir(filepath.Dir(a))
			}
		}
	}
	if err := s.restoreMeta(e.ID, filepath.Join(dir, e.ID+".meta.json")); err != nil {
		return e.ID, err
	}
	if err := os.RemoveAll(dir); err != nil {
		return e.ID, err
	}
	fsutil.SyncDir(filepath.Join(s.root, trashDir))
	return e.ID, nil
}

// restoreMeta puts a trashed game's library.json entry back (nothing when it had none).
func (s *Store) restoreMeta(id, path string) error {
	var m GameMeta
	ok, err := readJSON(path, &m)
	if err != nil || !ok {
		return err
	}
	return s.updateLibrary(func(lib *library) error {
		if m.empty() {
			delete(lib.Games, id)
		} else {
			lib.Games[id] = m
		}
		return nil
	})
}

// DeleteTrash removes one deleted game for good.
func (s *Store) DeleteTrash(key string) error {
	s.gamesMu.Lock()
	defer s.gamesMu.Unlock()
	e, err := s.entry(key)
	if err != nil {
		return err
	}
	if err := os.RemoveAll(filepath.Join(s.root, trashDir, e.Key)); err != nil {
		return err
	}
	fsutil.SyncDir(filepath.Join(s.root, trashDir))
	return nil
}

// PurgeTrash removes the deleted games deleted before the time, and returns how
// many went.
func (s *Store) PurgeTrash(before time.Time) (int, error) {
	return s.purgeTrash(func(e TrashEntry) bool { return e.Deleted.Before(before) })
}

// EmptyTrash removes every deleted game, and returns how many went.
func (s *Store) EmptyTrash() (int, error) {
	return s.purgeTrash(func(TrashEntry) bool { return true })
}

func (s *Store) purgeTrash(match func(TrashEntry) bool) (int, error) {
	s.gamesMu.Lock()
	defer s.gamesMu.Unlock()
	list, err := s.ListTrash()
	if err != nil {
		return 0, err
	}
	n := 0
	for _, e := range list {
		if !match(e) {
			continue
		}
		if err := os.RemoveAll(filepath.Join(s.root, trashDir, e.Key)); err != nil {
			return n, err
		}
		n++
	}
	if n > 0 {
		fsutil.SyncDir(filepath.Join(s.root, trashDir))
	}
	return n, nil
}
