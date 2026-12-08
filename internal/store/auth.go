package store

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"time"

	"ericscastle/internal/fsutil"
)

// auth.json is the Lichess account's sign-in: the token Lichess gave, and what it said about the account. It is
// written with mode 0600, because the token is a secret: it is never sent to the browser.
const authFile = "auth.json"

// Auth is the Lichess sign-in as auth.json keeps it.
type Auth struct {
	ID       string    `json:"id"`                // Lichess's user id
	Username string    `json:"username"`          // as Lichess spells it
	Title    string    `json:"title,omitempty"`   // "GM", "BOT"… or ""
	Token    string    `json:"token"`             // the bearer token: a secret
	Scopes   []string  `json:"scopes,omitempty"`  // what it may do (board:play challenge:read challenge:write study:read)
	Expires  time.Time `json:"expires,omitzero"`  // when Lichess will stop accepting it
	Created  time.Time `json:"created,omitzero"`  // when it was saved
	Invalid  bool      `json:"invalid,omitempty"` // Lichess refused it (401): sign in again
}

// Auth is the Lichess sign-in (false: none). A broken auth.json is set aside and counts as none, as config.json does.
func (s *Store) Auth() (Auth, bool, error) {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	var a Auth
	ok, err := readJSON(s.path(authFile), &a)
	if err != nil || !ok || a.Token == "" {
		return Auth{}, false, err
	}
	return a, true, nil
}

// SetAuth saves the Lichess sign-in in auth.json, mode 0600.
func (s *Store) SetAuth(a Auth) error {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	b, err := json.MarshalIndent(a, "", "  ")
	if err != nil {
		return err
	}
	return fsutil.WriteAtomicPerm(s.path(authFile), append(b, '\n'), 0o600)
}

// ClearAuth removes auth.json, signing out (also when there is none).
func (s *Store) ClearAuth() error {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	err := os.Remove(s.path(authFile))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err == nil {
		fsutil.SyncDir(s.root)
	}
	return err
}
