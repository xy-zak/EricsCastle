package explorer

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"ericscastle/internal/fetchcache"
)

// How long an answer is kept, and how long the explorer is left alone after a 429
// (Lichess's rule: wait a full minute before asking again).
const (
	MaxAge   = 30 * 24 * time.Hour
	BusyWait = time.Minute
	// MaxEntries is the in-memory cache's size in front of the disk.
	MaxEntries = 256
)

// Store is the part of the data folder's cache the Cache needs
// (store.Store has it).
type Store = fetchcache.Store

// entry is one cached answer as the disk keeps it.
type entry struct {
	Fetched time.Time `json:"fetched"`
	Result  Result    `json:"result"`
}

// pgnEntry is one masters game's PGN as the disk keeps it. A past game never
// changes, so it has no date and no expiry.
type pgnEntry struct {
	PGN string `json:"pgn"`
}

var errNoClient = errors.New("explorer: no client")

// Cache asks the explorer and keeps its answers: in memory (an LRU of
// MaxEntries) and on disk (cache/explorer/<key>.json, MaxAge). Identical
// requests in flight share one fetch, only one request goes to the explorer at
// a time (answers and masters PGNs alike), and after a 429 every request that
// isn't already cached fails fast with ErrBusy for BusyWait. It is a thin
// layer over fetchcache.
type Cache struct {
	Store      Store
	Now        func() time.Time // nil = time.Now (tests inject a clock)
	MaxEntries int              // 0 = MaxEntries

	once    sync.Once
	gate    *fetchcache.Gate
	results *fetchcache.Cache[Result]
	pgns    *fetchcache.Cache[string]
}

// NewCache is a Cache writing to st.
func NewCache(st Store) *Cache { return &Cache{Store: st} }

func (c *Cache) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

// setup builds the fetchcache parts from the fields, on first use (they may be set after NewCache).
func (c *Cache) setup() {
	c.once.Do(func() {
		c.gate = &fetchcache.Gate{Now: c.now, BusyWait: BusyWait, Busy: ErrBusy}
		n := c.MaxEntries
		if n <= 0 {
			n = MaxEntries
		}
		c.results = &fetchcache.Cache[Result]{
			Store: c.Store, Dir: "explorer", Gate: c.gate, MaxAge: MaxAge, MaxEntries: n, Now: c.now,
			Format: fetchcache.Format[Result]{
				Read: func(read func(any) (bool, error), _ string) (Result, time.Time, bool) {
					var e entry
					if ok, err := read(&e); err != nil || !ok {
						return Result{}, time.Time{}, false
					}
					return e.Result, e.Fetched, true
				},
				Write: func(_ string, res Result, at time.Time) any { return entry{Fetched: at, Result: res} },
			},
		}
		// a past game never changes: no MaxAge
		c.pgns = &fetchcache.Cache[string]{
			Store: c.Store, Dir: "explorer", Gate: c.gate, Now: c.now,
			Format: fetchcache.Format[string]{
				Read: func(read func(any) (bool, error), _ string) (string, time.Time, bool) {
					var e pgnEntry
					if ok, err := read(&e); err != nil || !ok || e.PGN == "" {
						return "", time.Time{}, false
					}
					return e.PGN, time.Time{}, true
				},
				Write: func(_ string, text string, _ time.Time) any { return pgnEntry{PGN: text} },
			},
		}
	})
}

// RetryAfter is how long the explorer is still to be left alone after a 429 (0: it may be asked).
func (c *Cache) RetryAfter() time.Duration {
	c.setup()
	return c.gate.RetryAfter()
}

// Get answers q: from memory or the disk when it can, else from the explorer.
// cl is the client to ask with (its token is part of what a fetch in flight
// shares).
func (c *Cache) Get(ctx context.Context, q Query, cl *Client) (Result, error) {
	c.setup()
	key := Key(q)
	flight := key
	if cl != nil {
		flight += "\x00" + cl.Token
	}
	return c.results.Get(ctx, fetchcache.Request[Result]{Key: key, Flight: flight, Fetch: func(ctx context.Context) (Result, error) {
		if cl == nil {
			return Result{}, errNoClient
		}
		return cl.Get(ctx, q)
	}})
}

// MastersPGN is a masters game's PGN by its explorer id, kept on disk for good
// (cache/explorer/pgn-<id>.json). It shares the one request at a time and the
// minute's quiet after a 429 with the answers; cl is the client to ask with.
func (c *Cache) MastersPGN(ctx context.Context, id string, cl *Client) (string, error) {
	c.setup()
	return c.pgns.Get(ctx, fetchcache.Request[string]{Key: "pgn-" + id, Fetch: func(ctx context.Context) (string, error) {
		if cl == nil {
			return "", errNoClient
		}
		return cl.MastersPGN(ctx, id)
	}})
}

// Key is the cache key of q: a hash of the database, the position (its halfmove
// and fullmove counters dropped: the explorer ignores them), the filters
// sorted (their order means nothing) and the list sizes.
func Key(q Query) string {
	f := strings.Fields(q.FEN)
	if len(f) > 4 {
		f = f[:4]
	}
	speeds := append([]string(nil), q.Speeds...)
	sort.Strings(speeds)
	ratings := append([]int(nil), q.Ratings...)
	sort.Ints(ratings)
	var b strings.Builder
	b.WriteString(q.DB)
	b.WriteByte('|')
	b.WriteString(strings.Join(f, " "))
	b.WriteString("|")
	b.WriteString(strings.Join(speeds, ","))
	b.WriteString("|")
	for i, n := range ratings {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(strconv.Itoa(n))
	}
	b.WriteString("|")
	b.WriteString(strconv.Itoa(q.Moves))
	b.WriteByte(',')
	b.WriteString(strconv.Itoa(q.TopGames))
	b.WriteByte(',')
	b.WriteString(strconv.Itoa(q.RecentGames))
	sum := sha256.Sum256([]byte(b.String()))
	return hex.EncodeToString(sum[:])[:32]
}
