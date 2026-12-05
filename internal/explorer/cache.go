package explorer

import (
	"container/list"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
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
type Store interface {
	ReadCache(name string, v any) (bool, error)
	WriteCache(name string, v any) error
}

// entry is one cached answer as the disk keeps it.
type entry struct {
	Fetched time.Time `json:"fetched"`
	Result  Result    `json:"result"`
}

// item is one answer in the memory cache.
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

// Cache asks the explorer and keeps its answers: in memory (an LRU of
// MaxEntries) and on disk (cache/explorer/<key>.json, MaxAge). Identical
// requests in flight share one fetch, only one request goes to the explorer at
// a time, and after a 429 every request fails fast with ErrBusy for BusyWait.
type Cache struct {
	Store      Store
	Now        func() time.Time // nil = time.Now (tests inject a clock)
	MaxEntries int              // 0 = MaxEntries

	mu        sync.Mutex // guards the fields below
	lru       *list.List
	items     map[string]*list.Element
	flights   map[string]*call
	busyUntil time.Time
	one       sync.Mutex // one request to the explorer at a time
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

// Get answers q: from memory or the disk when it can, else from the explorer.
// cl is the client to ask with (its token is part of what a fetch in flight
// shares).
func (c *Cache) Get(ctx context.Context, q Query, cl *Client) (Result, error) {
	key := Key(q)
	if res, ok := c.fromMemory(key); ok {
		return res, nil
	}
	if res, ok := c.fromDisk(key); ok {
		return res, nil
	}

	flight := key
	if cl != nil {
		flight += "\x00" + cl.Token
	}
	c.mu.Lock()
	c.init()
	if waiting, ok := c.flights[flight]; ok {
		c.mu.Unlock()
		waiting.wg.Wait()
		return waiting.res, waiting.err
	}
	call := &call{}
	call.wg.Add(1)
	c.flights[flight] = call
	c.mu.Unlock()

	// The fetch outlives the request that started it (the client's own timeout bounds it): stepping on to the next
	// move cancels the browser's request, but the answer is still worth keeping for stepping back, and anyone
	// waiting on this flight shouldn't get that request's cancellation.
	call.res, call.err = c.fetch(context.WithoutCancel(ctx), key, q, cl)
	c.mu.Lock()
	delete(c.flights, flight)
	c.mu.Unlock()
	call.wg.Done()
	return call.res, call.err
}

// fetch asks the explorer once, under the one-at-a-time lock, and keeps the answer.
func (c *Cache) fetch(ctx context.Context, key string, q Query, cl *Client) (Result, error) {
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
		return Result{}, errors.New("explorer: no client")
	}
	res, err := cl.Get(ctx, q)
	if errors.Is(err, ErrBusy) {
		c.mu.Lock()
		c.busyUntil = c.now().Add(BusyWait)
		c.mu.Unlock()
		return Result{}, err
	}
	if err != nil {
		return Result{}, err
	}
	c.save(key, res)
	return res, nil
}

// pgnEntry is one masters game's PGN as the disk keeps it. A past game never
// changes, so it has no date and no expiry.
type pgnEntry struct {
	PGN string `json:"pgn"`
}

// MastersPGN is a masters game's PGN by its explorer id, kept on disk for good
// (cache/explorer/pgn-<id>.json). It shares the one request at a time and the
// minute's quiet after a 429 with the answers; cl is the client to ask with.
func (c *Cache) MastersPGN(ctx context.Context, id string, cl *Client) (string, error) {
	c.one.Lock()
	defer c.one.Unlock()
	key := "pgn-" + id
	if c.Store != nil {
		var e pgnEntry
		if ok, err := c.Store.ReadCache("explorer/"+key, &e); err == nil && ok && e.PGN != "" {
			return e.PGN, nil
		}
	}
	if c.busy() {
		return "", ErrBusy
	}
	if cl == nil {
		return "", errors.New("explorer: no client")
	}
	text, err := cl.MastersPGN(ctx, id)
	if errors.Is(err, ErrBusy) {
		c.mu.Lock()
		c.busyUntil = c.now().Add(BusyWait)
		c.mu.Unlock()
		return "", err
	}
	if err != nil {
		return "", err
	}
	if c.Store != nil {
		_ = c.Store.WriteCache("explorer/"+key, pgnEntry{PGN: text})
	}
	return text, nil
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

// fromDisk reads cache/explorer/<key>.json, if it is younger than MaxAge.
func (c *Cache) fromDisk(key string) (Result, bool) {
	if c.Store == nil {
		return Result{}, false
	}
	var e entry
	ok, err := c.Store.ReadCache("explorer/"+key, &e)
	if err != nil || !ok || c.now().Sub(e.Fetched) > MaxAge {
		return Result{}, false
	}
	c.remember(key, e.Result)
	return e.Result, true
}

// save keeps an answer in memory and on disk.
func (c *Cache) save(key string, res Result) {
	c.remember(key, res)
	if c.Store != nil {
		_ = c.Store.WriteCache("explorer/"+key, entry{Fetched: c.now().UTC(), Result: res})
	}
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
	el := c.lru.PushFront(&item{key: key, res: res})
	c.items[key] = el
	for c.lru.Len() > c.maxEntries() {
		last := c.lru.Back()
		c.lru.Remove(last)
		delete(c.items, last.Value.(*item).key)
	}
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
