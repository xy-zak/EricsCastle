package tablebase

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"sync"
	"time"

	"ericscastle/internal/fetchcache"
)

// BusyWait is how long the tablebase is left alone after a 429 (Lichess's rule: wait a full minute), MaxEntries
// the in-memory cache's size in front of the disk, and PruneAge how old a file in cache/tablebase may be when the
// server starts before it is removed (by when it was written: a hit doesn't refresh it). An answer never goes stale
// (Cache has no MaxAge), so this only keeps the folder from growing for ever: a position nobody has asked about for
// half a year is asked again, once, if it comes up.
const (
	BusyWait   = time.Minute
	MaxEntries = 256
	PruneAge   = 180 * 24 * time.Hour
)

// keyVersion is part of every key: a change to Result's shape or to how a position is asked makes new keys, so the
// old files are never read again (PruneAge removes them in the end).
const keyVersion = "1"

// Store is the part of the data folder's cache the Cache needs (store.Store has it).
type Store = fetchcache.Store

// entry is one answer as the disk keeps it. It has no expiry: a position's tablebase result never changes.
type entry struct {
	Fetched time.Time `json:"fetched"`
	FEN     string    `json:"fen"` // what was asked, so a file says what it answers
	Result  Result    `json:"result"`
}

// Cache asks the tablebase and keeps its answers: in memory (an LRU of MaxEntries) and on disk for good
// (cache/tablebase/<key>.json). Identical requests in flight share one fetch, only one request goes to the
// tablebase at a time, and after a 429 every request that isn't already cached fails fast with ErrBusy for
// BusyWait. A request that can't be asked (too many pieces, castling rights, a bad FEN) fails before anything
// else, and no request is made. It is a thin layer over fetchcache.
type Cache struct {
	Store      Store
	Now        func() time.Time // nil = time.Now (tests inject a clock)
	MaxEntries int              // 0 = MaxEntries

	once  sync.Once
	cache *fetchcache.Cache[Result]
}

// NewCache is a Cache writing to st.
func NewCache(st Store) *Cache { return &Cache{Store: st} }

func (c *Cache) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

// setup builds the fetchcache from the fields, on first use (they may be set after NewCache).
func (c *Cache) setup() {
	c.once.Do(func() {
		n := c.MaxEntries
		if n <= 0 {
			n = MaxEntries
		}
		c.cache = &fetchcache.Cache[Result]{
			Store: c.Store, Dir: "tablebase", MaxEntries: n, Now: c.now,
			Gate: &fetchcache.Gate{Now: c.now, BusyWait: BusyWait, Busy: ErrBusy},
			Format: fetchcache.Format[Result]{
				Read: func(read func(any) (bool, error), _ string) (Result, time.Time, bool) {
					var e entry
					// a file with no category isn't an answer
					if ok, err := read(&e); err != nil || !ok || e.Result.Category == "" {
						return Result{}, time.Time{}, false
					}
					if e.Result.Moves == nil {
						e.Result.Moves = []Move{}
					}
					return e.Result, e.Fetched, true
				},
				Write: func(fen string, res Result, at time.Time) any { return entry{Fetched: at, FEN: fen, Result: res} },
			},
		}
	})
}

// RetryAfter is how long the tablebase is still to be left alone after a 429 (0: it may be asked).
func (c *Cache) RetryAfter() time.Duration {
	c.setup()
	return c.cache.RetryAfter()
}

// Key is the cache key of a normalised position (see Normalise): a hash of the version and the position's
// placement, side to move, en-passant square and **halfmove clock**. The clock belongs in the key because it can
// change the answer: it is what makes a win a cursed win (and every move's category with it), and no answer can say
// for which clocks it holds without asking. The cost is one entry per clock value of a position that is asked
// about with several, which study positions rarely are. The fullmove number never matters (Normalise sets it to 1)
// and the castling field is always "-".
func Key(normalised string) string {
	sum := sha256.Sum256([]byte(keyVersion + "|" + normalised))
	return hex.EncodeToString(sum[:])[:32]
}

// Get answers for fen: from memory or the disk when it can, else from the tablebase through cl.
func (c *Cache) Get(ctx context.Context, fen string, cl *Client) (Result, error) {
	norm, err := Normalise(fen)
	if err != nil {
		return Result{}, err
	}
	c.setup()
	return c.cache.Get(ctx, fetchcache.Request[Result]{Key: Key(norm), Label: norm, Fetch: func(ctx context.Context) (Result, error) {
		if cl == nil {
			return Result{}, errNoClient
		}
		return cl.Get(ctx, norm)
	}})
}
