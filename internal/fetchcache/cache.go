// Package fetchcache is the one way the app keeps what it fetches from a public site (the opening explorer, the
// tablebase, Wikibooks): a memory LRU in front of a disk cache (cache/<Dir>/<key>.json), identical requests in
// flight sharing one fetch, and a Gate that asks the site one request at a time and leaves it alone for a while
// after a busy answer.
package fetchcache

import (
	"container/list"
	"context"
	"sync"
	"time"
)

// DefaultMaxEntries is the memory cache's size when Cache.MaxEntries is 0.
const DefaultMaxEntries = 256

// Store is the part of the data folder's cache a Cache needs (store.Store has it).
type Store interface {
	ReadCache(name string, v any) (bool, error)
	WriteCache(name string, v any) error
}

// Format is how a value sits on disk. Each user picks the JSON shape of its file, so what an earlier version wrote
// is still read, and a file says what it answers (the label).
type Format[V any] struct {
	// Read decodes the file, reading it through read (Store.ReadCache of the right name). ok is false for a file
	// that isn't a usable answer to label (a broken or foreign one).
	Read func(read func(v any) (bool, error), label string) (v V, fetched time.Time, ok bool)
	// Write is the value to hand to Store.WriteCache.
	Write func(label string, v V, fetched time.Time) any
}

// Request is one thing to ask for.
type Request[V any] struct {
	Key    string // the file's name under Dir, and the memory key
	Flight string // what identical requests share a fetch by; "" = Key
	Label  string // what was asked, for Format
	// Fetch asks the site. Its busy answers are recognised by the Gate. It is called with the request's context
	// cut loose from the caller's cancellation: the answer is worth keeping when the browser has moved on, and
	// anyone waiting on the same flight mustn't get one request's cancellation. The client's own timeout bounds it.
	Fetch func(ctx context.Context) (V, error)
}

// Cache keeps answers of type V: in memory (an LRU of MaxEntries) and on disk (cache/<Dir>/<key>.json) when Store is
// set. An answer older than MaxAge (0: never) is asked for again, and if the site can't be asked, UseStale may
// allow the old one. The zero value, with Format set when there is a Store, is ready to use.
type Cache[V any] struct {
	Store      Store
	Dir        string
	Format     Format[V]
	Gate       *Gate // shared by the caches of one site; nil = a private one with the defaults
	MaxAge     time.Duration
	MaxEntries int              // 0 = DefaultMaxEntries
	Now        func() time.Time // nil = time.Now (tests inject a clock)
	// Stamp, if set, puts the time an answer was fetched into it (a value that carries it), for a fresh fetch and a
	// disk read alike.
	Stamp func(v V, fetched time.Time) V
	// UseStale says whether the old copy of an expired answer may be given when fetching failed with err. nil:
	// never.
	UseStale func(err error) bool

	mu      sync.Mutex // guards the fields below
	lru     *list.List
	items   map[string]*list.Element
	flights map[string]*flight[V]
}

// item is one answer in the memory cache.
type item[V any] struct {
	key     string
	v       V
	fetched time.Time
}

// flight is one fetch in progress, shared by every identical request that waits on it.
type flight[V any] struct {
	done chan struct{}
	v    V
	err  error
}

func (c *Cache[V]) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

func (c *Cache[V]) maxEntries() int {
	if c.MaxEntries > 0 {
		return c.MaxEntries
	}
	return DefaultMaxEntries
}

// init sets the fields up; call it with mu held.
func (c *Cache[V]) init() {
	if c.lru == nil {
		c.lru = list.New()
		c.items = map[string]*list.Element{}
		c.flights = map[string]*flight[V]{}
	}
	if c.Gate == nil {
		c.Gate = &Gate{Now: c.Now}
	}
}

// Len is how many answers are in memory.
func (c *Cache[V]) Len() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	return c.lru.Len()
}

// RetryAfter is how long the site is to be left alone (see Gate.RetryAfter).
func (c *Cache[V]) RetryAfter() time.Duration {
	c.mu.Lock()
	c.init()
	g := c.Gate
	c.mu.Unlock()
	return g.RetryAfter()
}

func (c *Cache[V]) fresh(fetched time.Time) bool {
	return c.MaxAge <= 0 || c.now().Sub(fetched) <= c.MaxAge
}

// find looks for key in memory, then on disk. A fresh answer is v (ok); an expired one is old, for UseStale.
func (c *Cache[V]) find(key, label string) (v V, old *V, ok bool) {
	c.mu.Lock()
	c.init()
	if el := c.items[key]; el != nil {
		it := el.Value.(*item[V])
		if c.fresh(it.fetched) {
			c.lru.MoveToFront(el)
			c.mu.Unlock()
			return it.v, nil, true
		}
		x := it.v
		old = &x
	}
	c.mu.Unlock()

	if c.Store == nil || c.Format.Read == nil {
		return v, old, false
	}
	d, fetched, found := c.Format.Read(func(v any) (bool, error) { return c.Store.ReadCache(c.Dir+"/"+key, v) }, label)
	if !found {
		return v, old, false
	}
	if c.Stamp != nil {
		d = c.Stamp(d, fetched)
	}
	if c.fresh(fetched) {
		c.remember(key, d, fetched)
		return d, nil, true
	}
	if old == nil {
		old = &d
	}
	return v, old, false
}

// Get answers r: from memory or the disk when it can, else from the site (one fetch for identical requests that
// arrive together).
func (c *Cache[V]) Get(ctx context.Context, r Request[V]) (V, error) {
	v, old, ok := c.find(r.Key, r.Label)
	if ok {
		return v, nil
	}
	name := r.Flight
	if name == "" {
		name = r.Key
	}
	c.mu.Lock()
	c.init()
	if waiting, ok := c.flights[name]; ok {
		c.mu.Unlock()
		select {
		case <-waiting.done:
			return c.orStale(waiting.v, waiting.err, old)
		case <-ctx.Done():
			return c.orStale(v, ctx.Err(), old)
		}
	}
	fl := &flight[V]{done: make(chan struct{})}
	c.flights[name] = fl
	c.mu.Unlock()

	fl.v, fl.err = c.fetch(context.WithoutCancel(ctx), r)
	c.mu.Lock()
	delete(c.flights, name)
	c.mu.Unlock()
	close(fl.done)
	return c.orStale(fl.v, fl.err, old)
}

// orStale is the fetch's answer, or the old copy when the fetch failed for a reason UseStale allows.
func (c *Cache[V]) orStale(v V, err error, old *V) (V, error) {
	if err != nil && old != nil && c.UseStale != nil && c.UseStale(err) {
		return *old, nil
	}
	return v, err
}

// fetch asks the site once, through the Gate, and keeps the answer.
func (c *Cache[V]) fetch(ctx context.Context, r Request[V]) (V, error) {
	var out V
	err := c.Gate.Run(ctx, func() bool {
		// an earlier request may have answered this while this one waited
		v, _, ok := c.find(r.Key, r.Label)
		if ok {
			out = v
		}
		return ok
	}, func(ctx context.Context) error {
		v, err := r.Fetch(ctx)
		if err != nil {
			return err
		}
		out = c.keep(r, v)
		return nil
	})
	if err != nil {
		var zero V
		return zero, err
	}
	return out, nil
}

// keep puts a fetched answer in memory and on disk.
func (c *Cache[V]) keep(r Request[V], v V) V {
	fetched := c.now().UTC()
	if c.Stamp != nil {
		v = c.Stamp(v, fetched)
	}
	c.remember(r.Key, v, fetched)
	if c.Store != nil && c.Format.Write != nil {
		_ = c.Store.WriteCache(c.Dir+"/"+r.Key, c.Format.Write(r.Label, v, fetched))
	}
	return v
}

// remember puts an answer at the front of the LRU, dropping the oldest past its size.
func (c *Cache[V]) remember(key string, v V, fetched time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.init()
	if el := c.items[key]; el != nil {
		it := el.Value.(*item[V])
		it.v, it.fetched = v, fetched
		c.lru.MoveToFront(el)
		return
	}
	c.items[key] = c.lru.PushFront(&item[V]{key: key, v: v, fetched: fetched})
	for c.lru.Len() > c.maxEntries() {
		last := c.lru.Back()
		c.lru.Remove(last)
		delete(c.items, last.Value.(*item[V]).key)
	}
}
