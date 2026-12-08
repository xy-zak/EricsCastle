package wikibooks

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"sync"
	"time"
)

// MaxAge is how long a cached page is used without asking again; BusyWait how long the site is left alone after a
// 429 (or a maxlag answer that gives no time); Gap the least time between two requests (Wikimedia asks for a few a
// second at most); MaxEntries the in-memory cache's size in front of the disk.
const (
	MaxAge     = 30 * 24 * time.Hour
	BusyWait   = time.Minute
	Gap        = 400 * time.Millisecond
	MaxEntries = 128
)

// keyVersion is part of every cache key: a change to Page's shape or to how wikitext is read makes new keys, so old
// files are never read again (they are small; nothing sweeps them).
const keyVersion = "1"

// Store is the part of the data folder's cache the Cache needs (store.Store has it).
type Store interface {
	ReadCache(name string, v any) (bool, error)
	WriteCache(name string, v any) error
}

// entry is one page as the disk keeps it.
type entry struct {
	Title   string    `json:"title"` // what was asked, so a file says what it holds
	Fetched time.Time `json:"fetched"`
	Page    *Page     `json:"page"`
}

// Cache fetches pages and keeps them: in memory and on disk (cache/wikibooks/<hash>.json, MaxAge). A page older
// than MaxAge is asked for again, and the old one is used if the site can't be reached. Identical requests in
// flight share one fetch, only one request goes to the site at a time with at least Gap between them, and after a
// busy answer every request that isn't already cached fails fast with ErrBusy until the wait is over.
type Cache struct {
	Store Store
	Now   func() time.Time // nil = time.Now (tests inject a clock)
	Gap   time.Duration    // 0 = Gap; negative = no pause (tests)

	mu        sync.Mutex // guards the fields below
	mem       map[string]*Page
	order     []string // memory keys, oldest first
	flights   map[string]*call
	busyUntil time.Time
	last      time.Time  // when the last request was made
	one       sync.Mutex // one request to the site at a time
}

type call struct {
	wg   sync.WaitGroup
	page *Page
	err  error
}

// NewCache is a Cache writing to st (nil: memory only).
func NewCache(st Store) *Cache { return &Cache{Store: st} }

func (c *Cache) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

// Key is a title's cache key: a hash of the version and the title.
func Key(title string) string {
	sum := sha256.Sum256([]byte(keyVersion + "|" + title))
	return hex.EncodeToString(sum[:])[:32]
}

// Get is the page for title: from memory or disk when it is younger than MaxAge, else from the site through cl;
// when the site can't be reached (busy, unreachable), an older copy if there is one. A page the site doesn't have
// is ErrMissing and isn't kept.
func (c *Cache) Get(ctx context.Context, title string, cl *Client) (*Page, error) {
	key := Key(title)
	if p := c.fromMemory(key); p != nil && c.fresh(p) {
		return p, nil
	}
	disk := c.fromDisk(title, key)
	if disk != nil && c.fresh(disk) {
		c.remember(key, disk)
		return disk, nil
	}

	c.mu.Lock()
	if c.flights == nil {
		c.flights = map[string]*call{}
	}
	if waiting, ok := c.flights[key]; ok {
		c.mu.Unlock()
		waiting.wg.Wait()
		return stale(waiting.page, waiting.err, disk)
	}
	fl := &call{}
	fl.wg.Add(1)
	c.flights[key] = fl
	c.mu.Unlock()

	// The fetch outlives the request that started it (the client's own timeout bounds it): a page is kept for
	// weeks, so it is worth having when the browser has moved on, and anyone waiting on this flight shouldn't get
	// that request's cancellation.
	fl.page, fl.err = c.fetch(context.WithoutCancel(ctx), title, key, cl)
	c.mu.Lock()
	delete(c.flights, key)
	c.mu.Unlock()
	fl.wg.Done()
	if ctx.Err() != nil && fl.err == nil {
		return fl.page, nil
	}
	return stale(fl.page, fl.err, disk)
}

// stale is the fetch's answer, or the old copy when the fetch failed for a reason that isn't the page's absence.
func stale(p *Page, err error, old *Page) (*Page, error) {
	if err != nil && old != nil && !errors.Is(err, ErrMissing) && !errors.Is(err, ErrNoUA) && !errors.Is(err, ErrNotPosition) {
		return old, nil
	}
	return p, err
}

func (c *Cache) fresh(p *Page) bool { return c.now().Sub(p.Fetched) <= MaxAge }

func (c *Cache) fetch(ctx context.Context, title, key string, cl *Client) (*Page, error) {
	c.one.Lock()
	defer c.one.Unlock()
	// an earlier request may have fetched this while this one waited
	if p := c.fromMemory(key); p != nil && c.fresh(p) {
		return p, nil
	}
	if cl == nil {
		return nil, ErrNoUA
	}
	c.mu.Lock()
	until := c.busyUntil
	c.mu.Unlock()
	if c.now().Before(until) {
		return nil, errBusy.Wrap(ErrBusy)
	}
	if err := c.pause(ctx); err != nil {
		return nil, err
	}
	p, err := cl.Page(ctx, title)
	c.mu.Lock()
	c.last = c.now()
	c.mu.Unlock()
	if err != nil {
		var b *busyError
		if errors.As(err, &b) {
			wait := BusyWait
			if b.After > 0 {
				wait = min(b.After, BusyWait)
			}
			c.mu.Lock()
			c.busyUntil = c.now().Add(wait)
			c.mu.Unlock()
		}
		return nil, err
	}
	p.Fetched = c.now().UTC()
	c.remember(key, p)
	if c.Store != nil {
		_ = c.Store.WriteCache("wikibooks/"+key, entry{Title: title, Fetched: p.Fetched, Page: p})
	}
	return p, nil
}

// pause waits until Gap has passed since the last request.
func (c *Cache) pause(ctx context.Context) error {
	gap := c.Gap
	if gap == 0 {
		gap = Gap
	}
	if gap < 0 {
		return nil
	}
	c.mu.Lock()
	wait := gap - c.now().Sub(c.last)
	c.mu.Unlock()
	if wait <= 0 {
		return nil
	}
	t := time.NewTimer(wait)
	defer t.Stop()
	select {
	case <-t.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *Cache) fromMemory(key string) *Page {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.mem[key]
}

// fromDisk reads cache/wikibooks/<key>.json, of any age. A file that isn't a page of that title isn't used.
func (c *Cache) fromDisk(title, key string) *Page {
	if c.Store == nil {
		return nil
	}
	var e entry
	ok, err := c.Store.ReadCache("wikibooks/"+key, &e)
	if err != nil || !ok || e.Page == nil || e.Title != title || e.Page.Title == "" {
		return nil
	}
	e.Page.Fetched = e.Fetched
	if e.Page.Paragraphs == nil {
		e.Page.Paragraphs = []string{}
	}
	if e.Page.Responses == nil {
		e.Page.Responses = []Response{}
	}
	if e.Page.Table == nil {
		e.Page.Table = []Row{}
	}
	return e.Page
}

func (c *Cache) remember(key string, p *Page) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.mem == nil {
		c.mem = map[string]*Page{}
	}
	if _, ok := c.mem[key]; !ok {
		c.order = append(c.order, key)
		for len(c.order) > MaxEntries {
			delete(c.mem, c.order[0])
			c.order = c.order[1:]
		}
	}
	c.mem[key] = p
}

// Source is pages for Study and for the server: a Cache with the Client that fills it.
type Source struct {
	Cache  *Cache
	Client *Client
}

// Page is the page for title (see Cache.Get).
func (s Source) Page(ctx context.Context, title string) (*Page, error) {
	return s.Cache.Get(ctx, title, s.Client)
}
