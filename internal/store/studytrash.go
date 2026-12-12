package store

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"ericscastle/internal/fsutil"
)

// The study trash: deleting a study, reading and restoring it, and purging old entries.

func (s *Store) studyTrash() string { return filepath.Join(s.root, trashDir, studiesDir) }

// DeleteStudy moves a study (its PGN, its side file and its entry) to trash/studies/<stamp>-<id>[-n]/ and returns
// that folder's name, its trash key, by which RestoreStudy puts it back.
func (s *Store) DeleteStudy(id string) (string, error) {
	if err := CheckStudyID(id); err != nil {
		return "", err
	}
	dir := ""
	err := s.updateStudies(func(f *studyFile) error {
		meta, ok := f.Studies[id]
		if !ok {
			return NoStudy(id)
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
	return newTrashDir(s.studyTrash(), id)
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
