package store

import (
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"

	"ericscastle/internal/msg"
)

// library.json is the library's own metadata: the players whose games are synced from Lichess and Chess.com, with
// where each sync got to; and each game's own metadata (favourite), by id, for the games that have any.
const libraryFile = "library.json"

// The sites a player can be synced from, as library.json and the API name them.
const (
	Lichess  = "lichess"
	ChessCom = "chesscom"
)

// Sites are the sites a player can be synced from.
var Sites = []string{Lichess, ChessCom}

// SiteName is a site as people write it: Lichess, Chess.com.
func SiteName(site string) string {
	switch site {
	case Lichess:
		return "Lichess"
	case ChessCom:
		return "Chess.com"
	}
	return site
}

// Player is a Lichess or Chess.com player whose games are synced into the library.
type Player struct {
	Site    string         `json:"site"` // Lichess or ChessCom
	Name    string         `json:"name"` // as the site spells it
	Title   string         `json:"title,omitempty"`
	URL     string         `json:"url,omitempty"`
	Ratings map[string]int `json:"ratings,omitempty"` // speed → rating, refreshed by each sync
	Added   time.Time      `json:"added"`
	Synced  time.Time      `json:"synced,omitzero"`  // when the last sync finished without error
	Cursor  int64          `json:"cursor,omitempty"` // Lichess: CreatedAt (ms) of the newest game handled
	Month   string         `json:"month,omitempty"`  // Chess.com: "2026-11", the newest month fetched in full
	Games   int            `json:"games"`            // games this player's syncs have added
	Auto    bool           `json:"auto"`             // synced when the app starts
}

type library struct {
	Players []Player            `json:"players"`
	Games   map[string]GameMeta `json:"games,omitempty"` // only games with some metadata are listed
}

// GameMeta is what the library keeps about a game besides its file.
type GameMeta struct {
	Favourite bool `json:"favourite,omitempty"`
}

func (m GameMeta) empty() bool { return m == GameMeta{} }

var (
	errSite         = msg.New("server.store.site", "the site must be lichess or chesscom.")
	errPlayerName   = msg.New("server.store.playerName", "give the player's name on {site}: letters, digits, _ and - only.")
	errPlayerExists = msg.New("server.store.playerExists", "{site} player {name} is already on your list.")
	errNoPlayer     = msg.New("server.store.noPlayer", "There's no {site} player {name} on your list.")
)

// readLibrary reads library.json; a missing one is an empty library, and a broken one is set aside (readJSON) and
// counts as empty, so the app carries on.
func (s *Store) readLibrary() (library, error) {
	lib := library{Players: []Player{}}
	if _, err := readJSON(s.path(libraryFile), &lib); err != nil {
		return library{Players: []Player{}}, err
	}
	if lib.Players == nil {
		lib.Players = []Player{}
	}
	if lib.Games == nil {
		lib.Games = map[string]GameMeta{}
	}
	return lib, nil
}

// updateLibrary is every change to library.json: read, change (fn), write, under one lock, so two changes at once
// can't lose either. Nothing is written when fn fails.
func (s *Store) updateLibrary(fn func(*library) error) error {
	s.libMu.Lock()
	defer s.libMu.Unlock()
	lib, err := s.readLibrary()
	if err != nil {
		return err
	}
	if err := fn(&lib); err == errUnchanged {
		return nil
	} else if err != nil {
		return err
	}
	return writeJSON(s.path(libraryFile), lib)
}

// errUnchanged is fn's way to tell updateLibrary there's nothing to write.
var errUnchanged = errors.New("store: unchanged")

// findPlayer is the index of site's player name (any case) in players, or -1.
func findPlayer(players []Player, site, name string) int {
	return slices.IndexFunc(players, func(p Player) bool { return p.Site == site && strings.EqualFold(p.Name, name) })
}

// Players are the synced players, in the order they were added.
func (s *Store) Players() ([]Player, error) {
	s.libMu.Lock()
	defer s.libMu.Unlock()
	lib, err := s.readLibrary()
	return lib.Players, err
}

// Player is site's player name (any case). It wraps ErrNotFound when there's none.
func (s *Store) Player(site, name string) (Player, error) {
	players, err := s.Players()
	if err != nil {
		return Player{}, err
	}
	if i := findPlayer(players, site, name); i >= 0 {
		return players[i], nil
	}
	return Player{}, notFoundPlayer(site, name)
}

// playerName is what a username on Lichess or Chess.com can be: both allow only these, and the name goes into the
// sites' addresses. It is looser than lichess.ValidName (1 to 50, where Lichess takes 2 to 30) on purpose: the same
// field holds Chess.com names too, and the store must accept what a sync found there; the Lichess routes check
// their own rule when a name is used against Lichess.
var playerName = regexp.MustCompile(`^[A-Za-z0-9_-]{1,50}$`)

// CheckNewPlayer is AddPlayer's checks without adding anyone, so the server can refuse a player before asking the
// site about them: it wraps ErrInvalid for an unknown site or a name no site allows, and ErrExists when site's
// player name (any case) is listed already.
func (s *Store) CheckNewPlayer(site, name string) error {
	if err := CheckPlayerName(site, name); err != nil {
		return err
	}
	players, err := s.Players()
	if err != nil {
		return err
	}
	if i := findPlayer(players, site, name); i >= 0 {
		return existsPlayer(players[i])
	}
	return nil
}

// CheckPlayerName is nil for a known site and a name it allows, else the sentence saying which isn't (wrapping
// ErrInvalid).
func CheckPlayerName(site, name string) error {
	if !slices.Contains(Sites, site) {
		return invalid(errSite)
	}
	if !playerName.MatchString(name) {
		return invalid(errPlayerName, "site", SiteName(site))
	}
	return nil
}

func existsPlayer(p Player) error {
	return errPlayerExists.Wrap(ErrExists, "name", p.Name, "site", SiteName(p.Site))
}

// AddPlayer adds p at the end of the list (Added now if it isn't set). It refuses what CheckNewPlayer does.
func (s *Store) AddPlayer(p Player) error {
	if err := CheckPlayerName(p.Site, p.Name); err != nil {
		return err
	}
	if p.Added.IsZero() {
		p.Added = time.Now().UTC().Truncate(time.Second)
	}
	return s.updateLibrary(func(lib *library) error {
		if i := findPlayer(lib.Players, p.Site, p.Name); i >= 0 {
			return existsPlayer(lib.Players[i])
		}
		lib.Players = append(lib.Players, p)
		return nil
	})
}

// RemovePlayer takes site's player name (any case) off the list; the games their syncs added stay in the library.
// It wraps ErrNotFound when there's no such player.
func (s *Store) RemovePlayer(site, name string) error {
	return s.updateLibrary(func(lib *library) error {
		i := findPlayer(lib.Players, site, name)
		if i < 0 {
			return notFoundPlayer(site, name)
		}
		lib.Players = slices.Delete(lib.Players, i, i+1)
		return nil
	})
}

// UpdatePlayer changes site's player name (any case) with fn and returns them as saved. Their site and name stay
// as they are, whatever fn does. It wraps ErrNotFound when there's no such player (removed during a sync, say).
func (s *Store) UpdatePlayer(site, name string, fn func(*Player)) (Player, error) {
	var out Player
	err := s.updateLibrary(func(lib *library) error {
		i := findPlayer(lib.Players, site, name)
		if i < 0 {
			return notFoundPlayer(site, name)
		}
		p := &lib.Players[i]
		key := [2]string{p.Site, p.Name}
		fn(p)
		p.Site, p.Name = key[0], key[1]
		out = *p
		return nil
	})
	return out, err
}

func notFoundPlayer(site, name string) error {
	return errNoPlayer.Wrap(ErrNotFound, "name", name, "site", SiteName(site))
}

// Favourites are the ids of the games marked favourite.
func (s *Store) Favourites() (map[string]bool, error) {
	s.libMu.Lock()
	defer s.libMu.Unlock()
	lib, err := s.readLibrary()
	out := map[string]bool{}
	for id, m := range lib.Games {
		if m.Favourite {
			out[id] = true
		}
	}
	return out, err
}

// SetFavourite marks the games ids favourite (on) or not. It doesn't check that they're in the library: the server
// does.
func (s *Store) SetFavourite(ids []string, on bool) error {
	return s.updateLibrary(func(lib *library) error {
		changed := false
		for _, id := range ids {
			m := lib.Games[id]
			if m.Favourite == on {
				continue // already as asked: no write
			}
			m.Favourite = on
			if m.empty() {
				delete(lib.Games, id)
			} else {
				lib.Games[id] = m
			}
			changed = true
		}
		if !changed {
			return errUnchanged
		}
		return nil
	})
}

// GamesDeleted is told of games deleted from the library: their metadata goes, in one write for them all.
func (s *Store) GamesDeleted(ids []string) error {
	return s.updateLibrary(func(lib *library) error {
		n := len(lib.Games)
		for _, id := range ids {
			delete(lib.Games, id)
		}
		if len(lib.Games) == n {
			return errUnchanged
		}
		return nil
	})
}
