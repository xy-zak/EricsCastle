// Package store owns the data folder: everything Eric's Castle keeps on disk
// goes through it. The server never opens a file in the data folder itself.
//
// It holds config.json (the settings), library.json (the library's own
// metadata: the players synced from Lichess and Chess.com), auth.json (the
// Lichess sign-in: a secret token, mode 0600), games/<id>.pgn (one game per
// file), trash/ (deleted games and their analysis), analysis/<id>.json (a
// game's engine analysis), studies.json (the Study tab's shelf: each study's
// metadata), studies/<id>.pgn (a study's chapters) and studies/<id>.json (the
// reader's own side of it), trash/studies/ (deleted studies, kept apart from
// the games' trash), play/current.json (the game in progress) and
// cache/ (files the app can rebuild, such as the library index). engine/ is
// the engine package's (see EngineDir).
package store

import (
	"errors"
	"os"
	"path/filepath"
	"sync"

	"ericscastle/internal/msg"
)

// Store errors wrap one of these sentinels. Each is a sentence a person can read (a msg, which the server says in
// the user's language), because it reaches the app as it is.
var (
	ErrNotFound = errors.New("not found")
	ErrInvalid  = errors.New("invalid")
	ErrExists   = errors.New("already exists")
)

// Store is the data folder.
type Store struct {
	root string

	mu       sync.Mutex // guards settings and config.json
	settings Settings

	libMu     sync.Mutex // guards library.json (updateLibrary)
	studiesMu sync.Mutex // guards studies.json and the study files that move with it (updateStudies)
	authMu    sync.Mutex // guards auth.json
	gamesMu   sync.Mutex // serialises adding and deleting games
	playMu    sync.Mutex // guards play/current.json and finished

	// finished remembers the ids of the games FinishPlay saved, by key, so a
	// second request to finish the same game (a double click, two tabs, or a
	// retry after another game was finished) gets the same id back instead of
	// saving the game twice. It keeps the last finishedKept keys.
	finished      map[string]string
	finishedOrder []string
}

// Open uses dir as the data folder, creating it if needed, and reads the
// settings. A broken config.json is set aside and the defaults are used.
func Open(dir string) (*Store, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(abs, 0o755); err != nil {
		return nil, err
	}
	s := &Store{root: abs, settings: DefaultSettings()}
	if err := s.loadSettings(); err != nil {
		return nil, err
	}
	return s, nil
}

// Root is the data folder's absolute path.
func (s *Store) Root() string { return s.root }

// EngineDir is the data folder's engine/ folder. The engine package owns it (it downloads Stockfish there and keeps
// engine.json); the store only names it, so the data folder's layout is decided in one place.
func (s *Store) EngineDir() string { return s.path("engine") }

func (s *Store) path(name string) string { return filepath.Join(s.root, name) }

// invalid is m as an error that wraps ErrInvalid.
func invalid(m msg.Msg, args ...any) error { return m.Wrap(ErrInvalid, args...) }
