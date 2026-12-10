package store

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"ericscastle/internal/fsutil"
	"ericscastle/internal/msg"
)

const (
	gamesDir = "games"
	trashDir = "trash"
)

// GameFile is a game on disk, as the index sees it.
type GameFile struct {
	ID      string
	Size    int64
	ModTime time.Time
}

func (s *Store) gamePath(id string) string {
	return filepath.Join(s.root, gamesDir, id+".pgn")
}

// ListGames lists games/*.pgn with their sizes and times. Files whose
// names aren't valid ids, and hidden or temporary files, are left out.
func (s *Store) ListGames() ([]GameFile, error) {
	return s.listFiles(gamesDir, ".pgn")
}

// listFiles lists dir's files with suffix and a valid-id name, with their sizes and times.
func (s *Store) listFiles(dir, suffix string) ([]GameFile, error) {
	entries, err := os.ReadDir(filepath.Join(s.root, dir))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	out := make([]GameFile, 0, len(entries))
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), suffix)
		if !ok || !e.Type().IsRegular() || !ValidID(id) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue // removed since ReadDir
		}
		out = append(out, GameFile{ID: id, Size: info.Size(), ModTime: info.ModTime()})
	}
	return out, nil
}

// StatGame is ListGames for one game.
func (s *Store) StatGame(id string) (GameFile, error) {
	if err := checkID(id); err != nil {
		return GameFile{}, err
	}
	info, err := os.Stat(s.gamePath(id))
	if errors.Is(err, fs.ErrNotExist) {
		return GameFile{}, notFoundGame(id)
	}
	if err != nil {
		return GameFile{}, err
	}
	return GameFile{ID: id, Size: info.Size(), ModTime: info.ModTime()}, nil
}

// ReadGame returns the PGN text of game id.
func (s *Store) ReadGame(id string) ([]byte, error) {
	if err := checkID(id); err != nil {
		return nil, err
	}
	b, err := os.ReadFile(s.gamePath(id))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, notFoundGame(id)
	}
	return b, err
}

// AddGame writes a new game. It wraps ErrExists if a game with that id is
// already there, which is how a second import of the same game is found.
func (s *Store) AddGame(id string, pgn []byte) error {
	if err := checkID(id); err != nil {
		return err
	}
	s.gamesMu.Lock()
	defer s.gamesMu.Unlock()
	if _, err := os.Stat(s.gamePath(id)); err == nil {
		return errExists.Wrap(ErrExists, "id", id)
	}
	return fsutil.WriteAtomic(s.gamePath(id), pgn)
}

// ReplaceGame writes over an existing game, keeping its id. It is how a game's PGN changes after it was saved (a
// variation added or removed). It wraps ErrNotFound when there is no such game.
func (s *Store) ReplaceGame(id string, pgn []byte) error {
	if err := checkID(id); err != nil {
		return err
	}
	s.gamesMu.Lock()
	defer s.gamesMu.Unlock()
	if _, err := os.Stat(s.gamePath(id)); errors.Is(err, fs.ErrNotExist) {
		return notFoundGame(id)
	} else if err != nil {
		return err
	}
	return fsutil.WriteAtomic(s.gamePath(id), pgn)
}

// DeleteGame moves game id (and its analysis and library entry, if any) to
// trash/<stamp>-<id>[-n]/, and returns that folder's name (its trash key), by
// which it can be listed and restored.
func (s *Store) DeleteGame(id string) (string, error) {
	if err := checkID(id); err != nil {
		return "", err
	}
	s.gamesMu.Lock()
	defer s.gamesMu.Unlock()
	src := s.gamePath(id)
	if _, err := os.Stat(src); errors.Is(err, fs.ErrNotExist) {
		return "", notFoundGame(id)
	}
	stamp := time.Now().UTC().Format("20060102-150405")
	dir := filepath.Join(s.root, trashDir, stamp+"-"+id)
	for n := 2; ; n++ {
		_, err := os.Stat(dir)
		if errors.Is(err, fs.ErrNotExist) {
			break
		}
		if err != nil || n > 100 { // trash isn't a folder, or can't be read: MkdirAll below says why
			break
		}
		dir = filepath.Join(s.root, trashDir, fmt.Sprintf("%s-%s-%d", stamp, id, n))
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	fsutil.SyncDir(filepath.Dir(dir)) // the new folder in trash/ is durable too
	// the library's own entry (a favourite, say) goes with it, so a restore can put it back
	if meta, err := s.gameMeta(id); err != nil {
		return "", err
	} else if !meta.empty() {
		if err := writeJSON(filepath.Join(dir, id+".meta.json"), meta); err != nil {
			return "", err
		}
	}
	// its analysis goes first, so a failure leaves the game and its analysis together: one left behind would be
	// orphaned (no route deletes an analysis alone), and a game moved before an error would still be in the index
	a, aside := s.analysisPath(id), filepath.Join(dir, id+".json")
	moved := false
	switch err := os.Rename(a, aside); {
	case err == nil:
		moved = true
	case !errors.Is(err, fs.ErrNotExist):
		return "", err
	}
	if err := os.Rename(src, filepath.Join(dir, id+".pgn")); err != nil {
		if moved {
			os.Rename(aside, a)
		}
		return "", err
	}
	fsutil.SyncDir(filepath.Dir(src))
	if moved {
		fsutil.SyncDir(filepath.Dir(a))
	}
	fsutil.SyncDir(dir)
	return filepath.Base(dir), nil
}

// gameMeta is a game's library.json entry (empty when it has none).
func (s *Store) gameMeta(id string) (GameMeta, error) {
	s.libMu.Lock()
	defer s.libMu.Unlock()
	lib, err := s.readLibrary()
	return lib.Games[id], err
}

var (
	errExists = msg.New("server.store.exists", "Game {id} is already in the library.")
	errNoGame = msg.New("server.store.noGame", "There's no game {id} in the library.")
)

func notFoundGame(id string) error { return errNoGame.Wrap(ErrNotFound, "id", id) }
