package wikibooks

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

const ruy = "Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5"

func newTestCache() (*Cache, *memStore, *clock) {
	st, ck := &memStore{}, &clock{t: time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)}
	return &Cache{Store: st, Now: ck.now, Gap: -1}, st, ck
}

func TestCacheKeepsAPage(t *testing.T) {
	ctx := context.Background()
	w := newFakeWiki(t)
	cl := &Client{Base: w.URL, UserAgent: testUA}
	c, st, ck := newTestCache()

	p, err := c.Get(ctx, ruy, cl)
	if err != nil || w.count() != 1 {
		t.Fatalf("first: %v, %d requests", err, w.count())
	}
	if !p.Fetched.Equal(ck.now()) {
		t.Errorf("Fetched = %v", p.Fetched)
	}
	// it is on disk under cache/wikibooks/<hash>
	if _, ok := st.files["wikibooks/"+Key(ruy)]; !ok || len(st.files) != 1 {
		t.Errorf("files: %v", st.files)
	}
	// again: memory
	if _, err := c.Get(ctx, ruy, cl); err != nil || w.count() != 1 {
		t.Fatalf("second: %v, %d requests", err, w.count())
	}
	// a new Cache over the same store (the app restarted): disk, no request
	c2 := &Cache{Store: st, Now: ck.now, Gap: -1}
	p2, err := c2.Get(ctx, ruy, cl)
	if err != nil || w.count() != 1 || p2.Name != p.Name || len(p2.Responses) != 9 || len(p2.Table) != 9 {
		t.Fatalf("from disk: %v, %d requests, %+v", err, w.count(), p2)
	}
	// 30 days later it is asked for again
	ck.add(MaxAge + time.Hour)
	if _, err := c2.Get(ctx, ruy, cl); err != nil || w.count() != 2 {
		t.Fatalf("after 30 days: %v, %d requests", err, w.count())
	}
}

func TestCacheUsesAnOldCopyWhenTheSiteIsDown(t *testing.T) {
	ctx := context.Background()
	w := newFakeWiki(t)
	cl := &Client{Base: w.URL, UserAgent: testUA}
	c, st, ck := newTestCache()
	if _, err := c.Get(ctx, ruy, cl); err != nil {
		t.Fatal(err)
	}
	ck.add(MaxAge + time.Hour)

	for _, down := range []struct {
		name, code string
		status     int
	}{{"503", "", 503}, {"429", "", 429}, {"maxlag", "maxlag", 0}} {
		w.status, w.errCode = down.status, down.code
		c2 := &Cache{Store: st, Now: ck.now, Gap: -1}
		p, err := c2.Get(ctx, ruy, cl)
		if err != nil || p.Name != "Ruy López / Spanish game" {
			t.Errorf("%s: %v %v", down.name, p, err)
		}
	}
	// a page that was never fetched can't be had
	w.status = 503
	if _, err := (&Cache{Store: st, Now: ck.now, Gap: -1}).Get(ctx, Root, cl); !errors.Is(err, ErrUnreachable) {
		t.Errorf("never fetched: %v", err)
	}
	// but a page the wiki no longer has is gone, not served from the old copy
	w.status = 0
	w.errCode = ""
	delete(testPageFiles, "Chess Opening Theory/1. e4")
	defer func() { testPageFiles["Chess Opening Theory/1. e4"] = "e4" }()
	c3 := &Cache{Store: st, Now: ck.now, Gap: -1}
	st.WriteCache("wikibooks/"+Key("Chess Opening Theory/1. e4"), entry{Title: "Chess Opening Theory/1. e4", Fetched: ck.now().Add(-2 * MaxAge), Page: testPage(t, "e4")})
	if _, err := c3.Get(ctx, "Chess Opening Theory/1. e4", cl); !errors.Is(err, ErrMissing) {
		t.Errorf("missing: %v", err)
	}
}

func TestCacheLeavesTheSiteAloneAfterABusyAnswer(t *testing.T) {
	ctx := context.Background()
	w := newFakeWiki(t)
	cl := &Client{Base: w.URL, UserAgent: testUA}
	c, _, ck := newTestCache()

	w.status = 429
	if _, err := c.Get(ctx, ruy, cl); !errors.Is(err, ErrBusy) {
		t.Fatalf("429: %v", err)
	}
	if w.count() != 1 {
		t.Fatalf("%d requests", w.count())
	}
	// Retry-After: 7 → 7 seconds of quiet, whatever the page; nothing goes out meanwhile
	w.status = 0
	if _, err := c.Get(ctx, Root, cl); !errors.Is(err, ErrBusy) || w.count() != 1 {
		t.Errorf("during the wait: %v, %d requests", err, w.count())
	}
	ck.add(8 * time.Second)
	if _, err := c.Get(ctx, Root, cl); err != nil || w.count() != 2 {
		t.Errorf("after the wait: %v, %d requests", err, w.count())
	}
}

func TestCacheSharesFetchesAndPacesThem(t *testing.T) {
	ctx := context.Background()
	w := newFakeWiki(t)
	cl := &Client{Base: w.URL, UserAgent: testUA}
	c := &Cache{Gap: 60 * time.Millisecond} // memory only, real clock

	// ten at once for one page: one request
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := c.Get(ctx, ruy, cl); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if w.count() != 1 {
		t.Errorf("%d requests for one page", w.count())
	}
	// three different pages in a row: one at a time, at least Gap between them
	start := time.Now()
	for _, title := range []string{Root, "Chess Opening Theory/1. e4", "Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bc4/3...Bc5/4. b4"} {
		if _, err := c.Get(ctx, title, cl); err != nil {
			t.Fatal(err)
		}
	}
	if d := time.Since(start); d < 2*60*time.Millisecond {
		t.Errorf("three pages in %v: no pause", d)
	}
	// no client: an error, not a panic
	if _, err := (&Cache{}).Get(ctx, Root, nil); !errors.Is(err, ErrNoUA) {
		t.Errorf("no client: %v", err)
	}
}

func TestCacheIgnoresAFileThatIsNotThePage(t *testing.T) {
	ctx := context.Background()
	w := newFakeWiki(t)
	cl := &Client{Base: w.URL, UserAgent: testUA}
	c, st, _ := newTestCache()
	// a file under this title's key that holds another title's page
	st.WriteCache("wikibooks/"+Key(ruy), entry{Title: "Chess Opening Theory", Fetched: time.Now(), Page: testPage(t, "root")})
	p, err := c.Get(ctx, ruy, cl)
	if err != nil || p.Name != "Ruy López / Spanish game" || w.count() != 1 {
		t.Errorf("%v %v %d", p, err, w.count())
	}
	// and one that isn't a page at all
	st.files["wikibooks/"+Key(Root)] = []byte(`{"title":"Chess Opening Theory","page":null}`)
	if p, err := c.Get(ctx, Root, cl); err != nil || p.Title != Root {
		t.Errorf("%v %v", p, err)
	}
}

func TestSource(t *testing.T) {
	w := newFakeWiki(t)
	s := Source{Cache: &Cache{Gap: -1}, Client: &Client{Base: w.URL, UserAgent: testUA}}
	p, err := s.Page(context.Background(), Root)
	if err != nil || p.Title != Root {
		t.Errorf("%v %v", p, err)
	}
	var _ PageSource = s
}
