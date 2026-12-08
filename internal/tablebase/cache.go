package tablebase

import (
	"container/list"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"sync"
	"time"
)

// BusyWait is how long the tablebase is left alone after a 429 (Lichess's rule: wait a full minute), and
// MaxEntries the in-memory cache's size in front of the disk.
const (
	BusyWait   = time.Minute
	MaxEntries = 256
)

// keyVersion is part of every key: a change to Result's shape or to how a position is asked makes new keys, so the
// old files are never read again (they are small; nothing sweeps them).
const keyVersion = "1"

// Store is the part of the data folder's cache the Cache needs (store.Store has it).
type Store interface {
	ReadCache(name string, v any) (bool, error)
	WriteCache(name string, v any) error
}

// entry is one answer as the disk keeps it. It has no expiry: a position's tablebase result never changes.
type entry struct {
	Fetched time.Time `json:"fetched"`
	FEN     string    `json:"fen"` // what was asked, so a file says what it answers
	Result  Result    `json:"result"`
}

type item struct {
	key string
	res Result
}

// call is one fetch in flight, shared by every identical request that waits on it.
type call struct {
	wg  sync.WaitGroup
	res Result
	err error
}

// Cache asks the tablebase and keeps its answers: in memory (an LRU of MaxEntries) and on disk for good
// (cache/tablebase/<key>.json). Identical requests in flight share one fetch, only one request goes to the
// tablebase at a time, and after a 429 every request that isn't already cached fails fast with ErrBusy for
// BusyWait. A request that can't be asked (too many pieces, castling rights, a bad FEN) fails before anything
// else, and no request is made.
type Cache struct {
	Store      Store
	Now        func() time.Time // nil = time.Now (tests inject a clock)
	MaxEntries int              // 0 = MaxEntries

	mu        sync.Mutex // guards the fields below
	lru       *list.List
	items     map[string]*list.Element
	flights   map[string]*call
	busyUntil time.Time
	one       sync.Mutex // one request to the tablebase at a time
}

// NewCache is a Cache writing to st.
func NewCache(st Store) *Cache { return &Cache{Store: st} }

func (c *Cache) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

func (c *Cache) maxEntries() int {
	if c.MaxEntries > 0 {
		return c.MaxEntries
	}
	return MaxEntries
}

// init sets the maps up; call it with mu held.
func (c *Cache) init() {
	if c.lru == nil {
		c.lru = list.New()
		c.items = map[string]*list.Element{}
		c.flights = map[string]*call{}
	}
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
	key := Key(norm)
	if res, ok := c.fromMemory(key); ok {
		return res, nil
	}
	if res, ok := c.fromDisk(key); ok {
		return res, nil
	}

	c.mu.Lock()
	c.init()
	if waiting, ok := c.flights[key]; ok {
		c.mu.Unlock()
		waiting.wg.Wait()
		return waiting.res, waiting.err
	}
	call := &call{}
	call.wg.Add(1)
	c.flights[key] = call
	c.mu.Unlock()

	// The fetch outlives the request that started it (the client's own timeout bounds it): the answer is kept for
	// good, so it is worth having when the browser has moved on, and anyone waiting on this flight shouldn't get
	// that request's cancellation.
	call.res, call.err = c.fetch(context.WithoutCancel(ctx), key, norm, cl)
	c.mu.Lock()
	delete(c.flights, key)
	c.mu.Unlock()
	call.wg.Done()
	return call.res, call.err
}

// fetch asks the tablebase once, under the one-at-a-time lock, and keeps the answer.
func (c *Cache) fetch(ctx context.Context, key, norm string, cl *Client) (Result, error) {
	c.one.Lock()
	defer c.one.Unlock()
	// an earlier request may have answered this while this one waited
	if res, ok := c.fromMemory(key); ok {
		return res, nil
	}
	if res, ok := c.fromDisk(key); ok {
		return res, nil
	}
	if c.busy() {
		return Result{}, ErrBusy
	}
	if cl == nil {
		return Result{}, errNoClient
	}
	res, err := cl.Get(ctx, norm)
	if errors.Is(err, ErrBusy) {
		c.mu.Lock()
		c.busyUntil = c.now().Add(BusyWait)
		c.mu.Unlock()
		return Result{}, err
	}
	if err != nil {
		return Result{}, err
	}
	c.remember(key, res)
	if c.Store != nil {
		_ = c.Store.WriteCache("tablebase/"+key, entry{Fetched: c.now().UTC(), FEN: norm, Result: res})
	}
	return res, nil
}

// busy is whether a 429 is still being waited out.
func (c *Cache) busy() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now().Before(c.busyUntil)
}

// fromMemory is the answer for key in the LRU, moved to the front.
func (c *Cache) fromMemory(key string) (Result, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	if el := c.items[key]; el != nil {
		c.lru.MoveToFront(el)
		return el.Value.(*item).res, true
	}
	return Result{}, false
}

// fromDisk reads cache/tablebase/<key>.json. A file with no category isn't an answer.
func (c *Cache) fromDisk(key string) (Result, bool) {
	if c.Store == nil {
		return Result{}, false
	}
	var e entry
	ok, err := c.Store.ReadCache("tablebase/"+key, &e)
	if err != nil || !ok || e.Result.Category == "" {
		return Result{}, false
	}
	if e.Result.Moves == nil {
		e.Result.Moves = []Move{}
	}
	c.remember(key, e.Result)
	return e.Result, true
}

// remember puts an answer at the front of the LRU, dropping the oldest past its size.
func (c *Cache) remember(key string, res Result) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	if el := c.items[key]; el != nil {
		el.Value.(*item).res = res
		c.lru.MoveToFront(el)
		return
	}
	c.items[key] = c.lru.PushFront(&item{key: key, res: res})
	for c.lru.Len() > c.maxEntries() {
		last := c.lru.Back()
		c.lru.Remove(last)
		delete(c.items, last.Value.(*item).key)
	}
}
