package server

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"ericscastle/internal/lichess"
	"ericscastle/internal/msg"
	"ericscastle/internal/store"
)

// The player card of a live game (M7 UI): the opponent's and the user's own name show a card with Lichess's ratings
// and, for the opponent, how their games against the user went.
//
//	GET /api/lichess/players/{name}                   {name, title, flag, url, ratings: {bullet: {rating, games, prov}, …}}
//	GET /api/lichess/players/{name}/record?game={id}  {win, draw, loss, games}, from the signed-in user's side
//
// Both are asked of Lichess with the site held (Syncer.WithSite), as a player look-up is: a sync of Lichess pauses
// while the card asks, and two cards don't ask at once. A person is waiting on a hover, so each gives up after
// cardLimit. The answers are kept in memory (a profile for ten minutes, a record for half an hour), so a card
// is asked for once however often the pointer comes back. Neither is refused by the fair-play lock: the card is
// Lichess's own public data about the player, and what the person could read on lichess.org.

const (
	cardLimit      = 20 * time.Second // longest a card's question may take, waiting its turn included
	profileKeep    = 10 * time.Minute
	recordKeep     = 30 * time.Minute
	cardCacheLimit = 200 // answers kept at most, per kind
)

var (
	errCardNoPlayer = msg.New("server.lichess.noPlayer", "Lichess has no player called {name}.")
	errCardBadGame  = msg.New("server.lichess.badGameId", "That isn't a Lichess game id.").With()
	errCardSelf     = msg.New("server.lichess.cardSelf", "That's you: there are no games against yourself to count.").With()

	gameIDRE = regexp.MustCompile(`^[A-Za-z0-9]{8,12}$`) // a game's id, or the 12 characters of a game in the player's list
)

// cardProfile is what a player card shows of a player, as Lichess has it now.
type cardProfile struct {
	Name    string                    `json:"name"`
	Title   string                    `json:"title"`
	Flag    string                    `json:"flag"`
	URL     string                    `json:"url"`
	Ratings map[string]lichess.Rating `json:"ratings"` // only speeds with games
}

// cardCache keeps what the cards were told, until it's too old.
type cardCache struct {
	now      func() time.Time // tests set it
	mu       sync.Mutex
	profiles map[string]cached[cardProfile]
	records  map[string]cached[lichess.Record]
}

type cached[V any] struct {
	v     V
	until time.Time
}

func newCardCache() *cardCache {
	return &cardCache{now: time.Now, profiles: map[string]cached[cardProfile]{}, records: map[string]cached[lichess.Record]{}}
}

// get is the answer kept under key (false: none, or too old).
func get[V any](c *cardCache, m map[string]cached[V], key string) (V, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := m[key]
	if !ok || !c.now().Before(e.until) {
		var none V
		return none, false
	}
	return e.v, true
}

// put keeps v under key for keep. It drops the answers that have expired first, and the one expiring soonest while
// the cache is full, so it can't grow without end.
func put[V any](c *cardCache, m map[string]cached[V], key string, v V, keep time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	for k, e := range m {
		if !now.Before(e.until) {
			delete(m, k)
		}
	}
	for len(m) >= cardCacheLimit {
		oldest, first := "", true
		for k, e := range m {
			if first || e.until.Before(m[oldest].until) {
				oldest, first = k, false
			}
		}
		delete(m, oldest)
	}
	m[key] = cached[V]{v: v, until: now.Add(keep)}
}

// apiLichessPlayer is GET /api/lichess/players/{name}: the player's card.
func (s *Server) apiLichessPlayer(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if !validName(name) {
		s.fail(w, http.StatusBadRequest, errBadName)
		return
	}
	key := strings.ToLower(name)
	if p, ok := get(s.cards, s.cards.profiles, key); ok {
		writeJSON(w, http.StatusOK, p)
		return
	}
	token := s.lichessToken() // "" asks anonymously: the profile is public
	var prof lichess.Profile
	err := s.askLichess(r.Context(), func(ctx context.Context) (err error) {
		prof, err = s.cardClient(token).User(ctx, name)
		return err
	})
	if err != nil {
		s.cardError(w, token, err, name)
		return
	}
	p := cardProfile{Name: prof.Name, Title: prof.Title, Flag: prof.Flag, URL: prof.URL, Ratings: prof.Ratings}
	if p.Ratings == nil {
		p.Ratings = map[string]lichess.Rating{}
	}
	put(s.cards, s.cards.profiles, key, p, profileKeep)
	writeJSON(w, http.StatusOK, p)
}

// apiLichessRecord is GET /api/lichess/players/{name}/record?game={id}: how the signed-in user's games against the
// player went. The game id only keys the cache: the record is asked for once per game, and the next game asks again.
func (s *Server) apiLichessRecord(w http.ResponseWriter, r *http.Request) {
	name, game := r.PathValue("name"), r.URL.Query().Get("game")
	switch {
	case !validName(name):
		s.fail(w, http.StatusBadRequest, errBadName)
		return
	case !gameIDRE.MatchString(game):
		s.fail(w, http.StatusBadRequest, errCardBadGame)
		return
	}
	a, ok, err := s.store.Auth()
	if err != nil {
		s.storeError(w, err)
		return
	}
	token := s.lichessToken()
	if !ok || token == "" {
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	if strings.EqualFold(name, a.Username) {
		s.fail(w, http.StatusBadRequest, errCardSelf)
		return
	}
	key := strings.ToLower(a.Username) + "|" + strings.ToLower(name) + "|" + game // the user too: another sign-in is another record
	if rec, ok := get(s.cards, s.cards.records, key); ok {
		writeJSON(w, http.StatusOK, rec)
		return
	}
	var rec lichess.Record
	err = s.askLichess(r.Context(), func(ctx context.Context) (err error) {
		rec, err = s.cardClient(token).Record(ctx, a.Username, name)
		return err
	})
	if err != nil {
		s.cardError(w, token, err, name)
		return
	}
	put(s.cards, s.cards.records, key, rec, recordKeep)
	writeJSON(w, http.StatusOK, rec)
}

// askLichess runs fn, one question to Lichess, with the site held and a time limit that counts the wait for its turn.
func (s *Server) askLichess(ctx context.Context, fn func(ctx context.Context) error) error {
	return s.askLichessFor(ctx, cardLimit, fn)
}

// askLichessFor is askLichess with its own time limit (a study takes longer than a card).
func (s *Server) askLichessFor(ctx context.Context, limit time.Duration, fn func(ctx context.Context) error) error {
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	return s.sync.WithSite(ctx, store.Lichess, fn)
}

// cardClient is a Lichess client that never waits out a 429 (User would, for a minute): a hover is answered "busy".
func (s *Server) cardClient(token string) *lichess.Client {
	c := s.lichessClient(token)
	c.Wait = func(context.Context, time.Duration) error { return lichess.ErrBusy }
	return c
}

// cardError answers a failed question: no such player is a 404; too slow, like too many requests, is busy; a refused
// token marks the sign-in invalid (lichessError); anything else is a failure to reach Lichess.
func (s *Server) cardError(w http.ResponseWriter, token string, err error, name string) {
	switch {
	case errors.Is(err, lichess.ErrNoPlayer):
		s.fail(w, http.StatusNotFound, errCardNoPlayer.With("name", name))
	case errors.Is(err, context.DeadlineExceeded):
		s.fail(w, http.StatusTooManyRequests, errLichessBusy)
	default:
		s.lichessError(w, token, err, errNoLiveGame)
	}
}
