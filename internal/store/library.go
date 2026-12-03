package store

import (
	"regexp"
	"slices"
	"strings"
	"time"

	"ericscastle/internal/msg"
)

// library.json is the library's own metadata: so far the players whose games are synced from Lichess and
// Chess.com, with where each sync got to. It's an object so later metadata (per game: starred, tags, collections)
// can join "players" in it.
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
}

type library struct {
	Players []Player `json:"players"`
}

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
	if err := fn(&lib); err != nil {
		return err
	}
	return writeJSON(s.path(libraryFile), lib)
}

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
// sites' addresses.
var playerName = regexp.MustCompile(`^[A-Za-z0-9_-]{1,50}$`)

// CheckNewPlayer is AddPlayer's checks without adding anyone, so the server can refuse a player before asking the
// site about them: it wraps ErrInvalid for an unknown site or a name no site allows, and ErrExists when site's
// player name (any case) is listed already.
func (s *Store) CheckNewPlayer(site, name string) error {
	if !slices.Contains(Sites, site) {
		return invalid(errSite)
	}
	if !playerName.MatchString(name) {
		return invalid(errPlayerName, "site", SiteName(site))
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

func existsPlayer(p Player) error {
	return errPlayerExists.Wrap(ErrExists, "name", p.Name, "site", SiteName(p.Site))
}

// AddPlayer adds p at the end of the list (Added now if it isn't set). It refuses what CheckNewPlayer does.
func (s *Store) AddPlayer(p Player) error {
	if !slices.Contains(Sites, p.Site) {
		return invalid(errSite)
	}
	if !playerName.MatchString(p.Name) {
		return invalid(errPlayerName, "site", SiteName(p.Site))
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
