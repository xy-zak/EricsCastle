// Package store owns the data folder: everything Eric's Castle keeps on disk
// goes through it. The server never opens a file in the data folder itself.
//
// So far it holds config.json (the settings). Games, analysis and the
// library's own metadata join it in later milestones (docs/PLAN.md).
package store

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
)

// Store errors wrap one of these sentinels. Each is written as a sentence a
// person can read, because it reaches the app as it is.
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

func (s *Store) path(name string) string { return filepath.Join(s.root, name) }

func invalid(format string, a ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{ErrInvalid}, a...)...)
}
