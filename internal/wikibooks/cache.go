package wikibooks

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"sync"
	"time"

	"ericscastle/internal/fetchcache"
)

// MaxAge is how long a cached page is used without asking again; BusyWait how long the site is left alone after a
// 429 (or a maxlag answer that gives no time); Gap the least time between two requests (Wikimedia asks for a few a
// second at most); MaxEntries the in-memory cache's size in front of the disk; PruneAge how old a file in
// cache/wikibooks may be when the server starts before it is removed (by when it was written). It is far past
// MaxAge on purpose: a page older than MaxAge is still the copy used when the site can't be reached.
const (
	MaxAge     = 30 * 24 * time.Hour
	BusyWait   = time.Minute
	Gap        = 400 * time.Millisecond
	MaxEntries = 128
	PruneAge   = 180 * 24 * time.Hour
)

// keyVersion is part of every cache key: a change to Page's shape or to how wikitext is read makes new keys, so old
// files are never read again (PruneAge removes them in the end).
const keyVersion = "1"

// Store is the part of the data folder's cache the Cache needs (store.Store has it).
type Store = fetchcache.Store

// entry is one page as the disk keeps it.
type entry struct {
	Title   string    `json:"title"` // what was asked, so a file says what it holds
	Fetched time.Time `json:"fetched"`
	Page    *Page     `json:"page"`
}

// Cache fetches pages and keeps them: in memory and on disk (cache/wikibooks/<hash>.json, MaxAge). A page older
// than MaxAge is asked for again, and the old one is used if the site can't be reached. Identical requests in
// flight share one fetch, only one request goes to the site at a time with at least Gap between them, and after a
// busy answer every request that isn't already cached fails fast with ErrBusy until the wait is over. It is a thin
// layer over fetchcache.
type Cache struct {
	Store Store
	Now   func() time.Time // nil = time.Now (tests inject a clock)
	Gap   time.Duration    // 0 = Gap; negative = no pause (tests)

	once  sync.Once
	cache *fetchcache.Cache[*Page]
}

// NewCache is a Cache writing to st (nil: memory only).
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
		gap := c.Gap
		if gap == 0 {
			gap = Gap
		}
		busy := errBusy.Wrap(ErrBusy)
		c.cache = &fetchcache.Cache[*Page]{
			Store: c.Store, Dir: "wikibooks", MaxAge: MaxAge, MaxEntries: MaxEntries, Now: c.now,
			Gate: &fetchcache.Gate{
				Now: c.now, BusyWait: BusyWait, Gap: gap, Busy: busy,
				// the site's own Retry-After shortens the wait (a maxlag answer may give one)
				IsBusy: func(err error) (time.Duration, bool) {
					var b *busyError
					if errors.As(err, &b) {
						return b.After, true
					}
					return 0, errors.Is(err, ErrBusy)
				},
			},
			Format: fetchcache.Format[*Page]{
				Read: func(read func(any) (bool, error), title string) (*Page, time.Time, bool) {
					var e entry
					// a file that isn't a page of that title isn't used
					if ok, err := read(&e); err != nil || !ok || e.Page == nil || e.Title != title || e.Page.Title == "" {
						return nil, time.Time{}, false
					}
					if e.Page.Paragraphs == nil {
						e.Page.Paragraphs = []string{}
					}
					if e.Page.Responses == nil {
						e.Page.Responses = []Response{}
					}
					if e.Page.Table == nil {
						e.Page.Table = []Row{}
					}
					return e.Page, e.Fetched, true
				},
				Write: func(title string, p *Page, at time.Time) any { return entry{Title: title, Fetched: at, Page: p} },
			},
			Stamp: func(p *Page, at time.Time) *Page { p.Fetched = at; return p },
			// the old copy stands in when the site is busy or unreachable, not when the page is gone or the
			// request is wrong
			UseStale: func(err error) bool {
				return !errors.Is(err, ErrMissing) && !errors.Is(err, ErrNoUA) && !errors.Is(err, ErrNotPosition)
			},
		}
	})
}

// RetryAfter is how long the site is still to be left alone after a busy answer (0: it may be asked).
func (c *Cache) RetryAfter() time.Duration {
	c.setup()
	return c.cache.RetryAfter()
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
	c.setup()
	return c.cache.Get(ctx, fetchcache.Request[*Page]{Key: Key(title), Label: title, Fetch: func(ctx context.Context) (*Page, error) {
		if cl == nil {
			return nil, ErrNoUA
		}
		return cl.Page(ctx, title)
	}})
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
