package fetchcache

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"ericscastle/internal/store"
)

var errBusy = errors.New("test: busy")

// busyAfter is a busy answer that names how long the site wants to be left alone.
type busyAfter struct{ d time.Duration }

func (e *busyAfter) Error() string { return errBusy.Error() }
func (e *busyAfter) Unwrap() error { return errBusy }

// clock is a test clock.
type clock struct {
	mu sync.Mutex
	t  time.Time
}

func newClock() *clock { return &clock{t: time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)} }

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

// memStore is a Store in memory.
type memStore struct {
	mu    sync.Mutex
	files map[string][]byte
}

func (m *memStore) ReadCache(name string, v any) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b, ok := m.files[name]
	if !ok {
		return false, nil
	}
	return true, json.Unmarshal(b, v)
}

func (m *memStore) WriteCache(name string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.files == nil {
		m.files = map[string][]byte{}
	}
	m.files[name] = b
	return nil
}

// word is a value that carries when it was fetched, as a Wikibooks page does.
type word struct {
	Text    string    `json:"text"`
	Fetched time.Time `json:"-"`
}

type wordEntry struct {
	Fetched time.Time `json:"fetched"`
	Label   string    `json:"label"`
	Word    word      `json:"word"`
}

var wordFormat = Format[word]{
	Read: func(read func(any) (bool, error), label string) (word, time.Time, bool) {
		var e wordEntry
		if ok, err := read(&e); err != nil || !ok || e.Label != label || e.Word.Text == "" {
			return word{}, time.Time{}, false
		}
		return e.Word, e.Fetched, true
	},
	Write: func(label string, w word, at time.Time) any { return wordEntry{Fetched: at, Label: label, Word: w} },
}

// site is a fake site: it counts requests and how many are at once, and can be slow or busy.
type site struct {
	n, inflight, most atomic.Int32
	delay             time.Duration
	gate              chan struct{} // if set, a request waits for it to be closed
	started           chan struct{} // if set, receives once per request that has begun
	fail              atomic.Pointer[error]
}

func (s *site) fetch(text string) func(context.Context) (word, error) {
	return func(ctx context.Context) (word, error) {
		s.n.Add(1)
		now := s.inflight.Add(1)
		defer s.inflight.Add(-1)
		for {
			old := s.most.Load()
			if now <= old || s.most.CompareAndSwap(old, now) {
				break
			}
		}
		if s.started != nil {
			s.started <- struct{}{}
		}
		if s.gate != nil {
			<-s.gate
		}
		if s.delay > 0 {
			time.Sleep(s.delay)
		}
		if p := s.fail.Load(); p != nil {
			return word{}, *p
		}
		return word{Text: text}, nil
	}
}

func (s *site) failWith(err error) {
	if err == nil {
		s.fail.Store(nil)
		return
	}
	s.fail.Store(&err)
}

func req(key string, s *site) Request[word] {
	return Request[word]{Key: key, Label: "label-" + key, Fetch: s.fetch("text-" + key)}
}

func newCache(st Store, ck *clock) *Cache[word] {
	return &Cache[word]{
		Store: st, Dir: "words", Format: wordFormat, Now: ck.now,
		Gate: &Gate{Now: ck.now, Busy: errBusy, IsBusy: func(err error) (time.Duration, bool) {
			var b *busyAfter
			if errors.As(err, &b) {
				return b.d, true
			}
			return 0, errors.Is(err, errBusy)
		}},
	}
}

func TestCacheKeepsInMemoryAndOnDisk(t *testing.T) {
	ctx := context.Background()
	ck, st, s := newClock(), &memStore{}, &site{}
	c := newCache(st, ck)

	w, err := c.Get(ctx, req("a", s))
	if err != nil || w.Text != "text-a" || s.n.Load() != 1 {
		t.Fatalf("first: %+v %v, %d requests", w, err, s.n.Load())
	}
	if _, err := c.Get(ctx, req("a", s)); err != nil || s.n.Load() != 1 {
		t.Fatalf("second: %v, %d requests", err, s.n.Load())
	}
	// the file is where the layout says
	if _, ok := st.files["words/a"]; !ok || len(st.files) != 1 {
		t.Errorf("files: %v", st.files)
	}
	// a new Cache over the same store (a restart): the disk answers, with no memory of it
	c2 := newCache(st, ck)
	if w, err := c2.Get(ctx, req("a", s)); err != nil || w.Text != "text-a" || s.n.Load() != 1 {
		t.Fatalf("from disk: %+v %v, %d requests", w, err, s.n.Load())
	}
	// a file that isn't an answer to this label isn't used
	st.files["words/b"] = []byte(`{"fetched":"2026-12-09T12:00:00Z","label":"other","word":{"text":"x"}}`)
	if w, err := c2.Get(ctx, req("b", s)); err != nil || w.Text != "text-b" || s.n.Load() != 2 {
		t.Fatalf("foreign file: %+v %v, %d requests", w, err, s.n.Load())
	}
	// a broken one is a miss, not an error
	st.files["words/c"] = []byte(`{`)
	if w, err := c2.Get(ctx, req("c", s)); err != nil || w.Text != "text-c" {
		t.Fatalf("broken file: %+v %v", w, err)
	}
	// no store: memory only
	m := newCache(nil, ck)
	m.Get(ctx, req("a", s))
	m.Get(ctx, req("a", s))
	if s.n.Load() != 4 {
		t.Errorf("memory only: %d requests", s.n.Load())
	}
}

func TestCacheLRU(t *testing.T) {
	ctx := context.Background()
	ck, s := newClock(), &site{}
	c := newCache(nil, ck)
	c.MaxEntries = 2
	c.Get(ctx, req("a", s))
	c.Get(ctx, req("b", s))
	c.Get(ctx, req("a", s)) // a is the newest
	c.Get(ctx, req("d", s)) // b goes
	if s.n.Load() != 3 || c.Len() != 2 {
		t.Fatalf("%d requests, %d in memory", s.n.Load(), c.Len())
	}
	c.Get(ctx, req("a", s))
	c.Get(ctx, req("d", s))
	if s.n.Load() != 3 {
		t.Errorf("a and d should be in memory: %d requests", s.n.Load())
	}
	c.Get(ctx, req("b", s))
	if s.n.Load() != 4 {
		t.Errorf("b should have been dropped: %d requests", s.n.Load())
	}
	// the default size
	d := newCache(nil, ck)
	for i := 0; i < DefaultMaxEntries+10; i++ {
		d.Get(ctx, req(string(rune('A'+i%26))+string(rune('a'+i/26)), s))
	}
	if d.Len() != DefaultMaxEntries {
		t.Errorf("%d in memory, want %d", d.Len(), DefaultMaxEntries)
	}
}

func TestCacheSharesIdenticalRequestsInFlight(t *testing.T) {
	ctx := context.Background()
	ck, s := newClock(), &site{gate: make(chan struct{}), started: make(chan struct{}, 10)}
	c := newCache(&memStore{}, ck)
	var wg sync.WaitGroup
	errs := make([]error, 6)
	for i := range errs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, errs[i] = c.Get(ctx, req("a", s))
		}()
	}
	<-s.started // the one request is at the site; the others join it
	close(s.gate)
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Errorf("caller %d: %v", i, err)
		}
	}
	if s.n.Load() != 1 {
		t.Errorf("%d requests for one thing", s.n.Load())
	}
}

// A waiter leaves when its own context ends, and the fetch goes on for the others.
func TestFlightWaiterCanLeave(t *testing.T) {
	ck, s := newClock(), &site{gate: make(chan struct{}), started: make(chan struct{}, 10)}
	c := newCache(&memStore{}, ck)
	first := make(chan error, 1)
	go func() { _, err := c.Get(context.Background(), req("a", s)); first <- err }()
	<-s.started
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := c.Get(ctx, req("a", s)); !errors.Is(err, context.Canceled) {
		t.Errorf("waiter: %v", err)
	}
	close(s.gate)
	if err := <-first; err != nil || s.n.Load() != 1 {
		t.Errorf("first: %v, %d requests", err, s.n.Load())
	}
}

// A waiter that gives up still gets the old copy UseStale allows, as the flight's own answer would.
func TestCancelledWaiterGetsTheStaleCopy(t *testing.T) {
	ctx := context.Background()
	ck, st, s := newClock(), &memStore{}, &site{}
	c := newCache(st, ck)
	c.MaxAge = time.Hour
	c.UseStale = func(error) bool { return true }
	if _, err := c.Get(ctx, req("a", s)); err != nil {
		t.Fatal(err)
	}
	ck.add(2 * time.Hour) // expired, but still there for UseStale
	s.gate, s.started = make(chan struct{}), make(chan struct{}, 4)
	first := make(chan error, 1)
	go func() { _, err := c.Get(ctx, req("a", s)); first <- err }()
	<-s.started
	wctx, cancel := context.WithCancel(ctx)
	cancel()
	if w, err := c.Get(wctx, req("a", s)); err != nil || w.Text != "text-a" {
		t.Errorf("cancelled waiter: %+v %v", w, err)
	}
	close(s.gate)
	if err := <-first; err != nil {
		t.Errorf("first: %v", err)
	}
}

func TestFetchSurvivesTheCallersCancellation(t *testing.T) {
	ck, s := newClock(), &site{delay: 30 * time.Millisecond}
	c := newCache(&memStore{}, ck)
	ctx, cancel := context.WithCancel(context.Background())
	go func() { time.Sleep(5 * time.Millisecond); cancel() }()
	if _, err := c.Get(ctx, req("a", s)); err != nil {
		t.Fatalf("cancelled mid-fetch: %v", err)
	}
	if c.Len() != 1 {
		t.Error("the answer wasn't kept")
	}
}

func TestOneRequestAtATime(t *testing.T) {
	ck, s := newClock(), &site{delay: 20 * time.Millisecond}
	c := newCache(&memStore{}, ck)
	var wg sync.WaitGroup
	for _, k := range []string{"a", "b", "c", "d"} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := c.Get(context.Background(), req(k, s)); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if s.n.Load() != 4 || s.most.Load() != 1 {
		t.Errorf("%d requests, %d at once", s.n.Load(), s.most.Load())
	}
}

// Two caches on one Gate share the one-at-a-time rule and the busy window.
func TestCachesShareAGate(t *testing.T) {
	ck, s := newClock(), &site{delay: 20 * time.Millisecond}
	a := newCache(nil, ck)
	b := newCache(nil, ck)
	b.Gate = a.Gate
	var wg sync.WaitGroup
	for i, c := range []*Cache[word]{a, b, a, b} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			c.Get(context.Background(), req(string(rune('a'+i)), s))
		}()
	}
	wg.Wait()
	if s.most.Load() != 1 {
		t.Errorf("%d at once across two caches", s.most.Load())
	}
	s.failWith(errBusy)
	a.Get(context.Background(), req("z", s))
	if _, err := b.Get(context.Background(), req("y", s)); !errors.Is(err, errBusy) || b.RetryAfter() <= 0 {
		t.Errorf("the other cache: %v, %v left", err, b.RetryAfter())
	}
}

func TestMaxAge(t *testing.T) {
	ctx := context.Background()
	ck, st, s := newClock(), &memStore{}, &site{}
	c := newCache(st, ck)
	c.MaxAge = 30 * 24 * time.Hour
	c.Get(ctx, req("a", s))
	ck.add(29 * 24 * time.Hour)
	c2 := newCache(st, ck)
	c2.MaxAge = c.MaxAge
	c2.Get(ctx, req("a", s)) // the disk, 29 days old
	if s.n.Load() != 1 {
		t.Fatalf("29 days: %d requests", s.n.Load())
	}
	ck.add(2 * 24 * time.Hour)
	c3 := newCache(st, ck)
	c3.MaxAge = c.MaxAge
	c3.Get(ctx, req("a", s)) // the disk, 31 days old
	if s.n.Load() != 2 {
		t.Fatalf("31 days: %d requests", s.n.Load())
	}
	// the answer in memory expires too
	ck.add(31 * 24 * time.Hour)
	c3.Get(ctx, req("a", s))
	if s.n.Load() != 3 {
		t.Errorf("memory after 31 days: %d requests", s.n.Load())
	}
	// MaxAge 0 is for good
	g := newCache(st, ck)
	ck.add(10 * 365 * 24 * time.Hour)
	g.Get(ctx, req("a", s))
	if s.n.Load() != 3 {
		t.Errorf("for good: %d requests", s.n.Load())
	}
}

func TestBusyWindow(t *testing.T) {
	ctx := context.Background()
	ck, s := newClock(), &site{}
	c := newCache(&memStore{}, ck)
	c.Get(ctx, req("cached", s)) // cached before the trouble
	s.failWith(errBusy)
	if _, err := c.Get(ctx, req("a", s)); !errors.Is(err, errBusy) || s.n.Load() != 2 {
		t.Fatalf("the busy answer: %v, %d requests", err, s.n.Load())
	}
	if left := c.RetryAfter(); left != DefaultBusyWait {
		t.Errorf("RetryAfter = %v", left)
	}
	s.failWith(nil)
	ck.add(59 * time.Second)
	if _, err := c.Get(ctx, req("b", s)); !errors.Is(err, errBusy) || s.n.Load() != 2 {
		t.Errorf("within the minute: %v, %d requests", err, s.n.Load())
	}
	if left := c.RetryAfter(); left != time.Second {
		t.Errorf("RetryAfter = %v, want 1s", left)
	}
	if w, err := c.Get(ctx, req("cached", s)); err != nil || w.Text != "text-cached" || s.n.Load() != 2 {
		t.Errorf("a cached answer during the quiet: %v, %d requests", err, s.n.Load())
	}
	ck.add(2 * time.Second)
	if c.RetryAfter() != 0 {
		t.Errorf("RetryAfter = %v after the window", c.RetryAfter())
	}
	if _, err := c.Get(ctx, req("b", s)); err != nil || s.n.Load() != 3 {
		t.Errorf("after the minute: %v, %d requests", err, s.n.Load())
	}
	// other errors aren't busy answers and aren't kept
	s.failWith(errors.New("broken"))
	if _, err := c.Get(ctx, req("e", s)); err == nil || c.RetryAfter() != 0 {
		t.Fatalf("a broken answer: %v, %v", err, c.RetryAfter())
	}
	s.failWith(nil)
	if w, err := c.Get(ctx, req("e", s)); err != nil || w.Text != "text-e" || s.n.Load() != 5 {
		t.Errorf("retry: %+v %v, %d requests", w, err, s.n.Load())
	}
}

// While one slow request is at the site, a busy answer to it makes the requests that queued behind it fail fast
// (they don't each wait for the turn just to be refused), and a request that comes after the window opened doesn't
// wait for the turn at all.
func TestBusyFailsFastWhileARequestIsInFlight(t *testing.T) {
	ck := newClock()
	slow := &site{gate: make(chan struct{}), started: make(chan struct{}, 4)}
	c := newCache(&memStore{}, ck)
	slowDone := make(chan error, 1)
	go func() { _, err := c.Get(context.Background(), req("slow", slow)); slowDone <- err }()
	<-slow.started

	// the window opens by another request's busy answer (as when several are in flight, or the site was already
	// busy for another cache sharing the Gate)
	c.Gate.noteBusy(errBusy)

	// a new request doesn't queue behind the slow one: it fails at once
	fast := &site{}
	done := make(chan error, 1)
	go func() { _, err := c.Get(context.Background(), req("other", fast)); done <- err }()
	select {
	case err := <-done:
		if !errors.Is(err, errBusy) || fast.n.Load() != 0 {
			t.Errorf("fast: %v, %d requests", err, fast.n.Load())
		}
	case <-time.After(2 * time.Second):
		t.Fatal("a request waited behind the slow one although the site is busy")
	}

	// a request already waiting for the turn fails once it gets it, without asking
	slow.failWith(nil)
	close(slow.gate)
	if err := <-slowDone; err != nil {
		t.Errorf("slow: %v", err)
	}

	// the same through a second request queued before the window opened
	ck2 := newClock()
	hold := &site{gate: make(chan struct{}), started: make(chan struct{}, 4)}
	c2 := newCache(&memStore{}, ck2)
	go c2.Get(context.Background(), req("hold", hold))
	<-hold.started
	queued := &site{}
	qdone := make(chan error, 1)
	go func() { _, err := c2.Get(context.Background(), req("queued", queued)); qdone <- err }()
	time.Sleep(100 * time.Millisecond) // let it reach the queue
	hold.failWith(errBusy)
	close(hold.gate)
	if err := <-qdone; !errors.Is(err, errBusy) || queued.n.Load() != 0 {
		t.Errorf("queued: %v, %d requests", err, queued.n.Load())
	}
}

func TestRetryAfterIsBelievedButCapped(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name  string
		after time.Duration
		want  time.Duration
	}{
		{"none", 0, DefaultBusyWait},
		{"shorter", 7 * time.Second, 7 * time.Second},
		{"longer is capped", 10 * time.Minute, DefaultBusyWait},
		{"exactly", time.Minute, DefaultBusyWait},
	} {
		ck, s := newClock(), &site{}
		c := newCache(nil, ck)
		s.failWith(&busyAfter{d: tc.after})
		if _, err := c.Get(ctx, req("a", s)); !errors.Is(err, errBusy) {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if left := c.RetryAfter(); left != tc.want {
			t.Errorf("%s: window %v, want %v", tc.name, left, tc.want)
		}
	}
	// BusyWait sets the cap
	ck, s := newClock(), &site{}
	c := newCache(nil, ck)
	c.Gate.BusyWait = 5 * time.Second
	s.failWith(&busyAfter{d: time.Minute})
	c.Get(ctx, req("a", s))
	if left := c.RetryAfter(); left != 5*time.Second {
		t.Errorf("BusyWait 5s: window %v", left)
	}
}

func TestStaleFallback(t *testing.T) {
	ctx := context.Background()
	ck, st, s := newClock(), &memStore{}, &site{}
	newStale := func() *Cache[word] {
		c := newCache(st, ck)
		c.MaxAge = time.Hour
		c.UseStale = func(err error) bool { return err.Error() != "gone" }
		return c
	}
	if _, err := newStale().Get(ctx, req("a", s)); err != nil {
		t.Fatal(err)
	}
	ck.add(2 * time.Hour)

	// the site is down: the old copy, from the disk (a new cache) and from memory (the same one)
	s.failWith(errBusy)
	c := newStale()
	if w, err := c.Get(ctx, req("a", s)); err != nil || w.Text != "text-a" {
		t.Errorf("busy, from disk: %+v %v", w, err)
	}
	s.failWith(errors.New("unreachable"))
	if w, err := c.Get(ctx, req("a", s)); err != nil || w.Text != "text-a" {
		t.Errorf("unreachable: %+v %v", w, err)
	}
	// during the busy window too: fail fast, but the old copy still serves
	s.failWith(errBusy)
	c2 := newStale()
	c2.Get(ctx, req("a", s))
	s.n.Store(0)
	if w, err := c2.Get(ctx, req("a", s)); err != nil || w.Text != "text-a" || s.n.Load() != 0 {
		t.Errorf("in the window: %+v %v, %d requests", w, err, s.n.Load())
	}
	// never fetched: nothing to fall back on
	if _, err := newStale().Get(ctx, req("never", s)); !errors.Is(err, errBusy) {
		t.Errorf("never fetched: %v", err)
	}
	// an error UseStale refuses is given as it is
	s.failWith(errors.New("gone"))
	if _, err := newStale().Get(ctx, req("a", s)); err == nil || err.Error() != "gone" {
		t.Errorf("gone: %v", err)
	}
	// without UseStale there is no fallback
	s.failWith(errors.New("unreachable"))
	plain := newCache(st, ck)
	plain.MaxAge = time.Hour
	if _, err := plain.Get(ctx, req("a", s)); err == nil {
		t.Error("an old copy was used without UseStale")
	}
	// a waiter on a failed flight gets its own old copy
	s.failWith(nil)
	s.gate, s.started = make(chan struct{}), make(chan struct{}, 4)
	s.failWith(errors.New("unreachable"))
	w := newStale()
	var wg sync.WaitGroup
	got := make([]string, 3)
	for i := range got {
		wg.Add(1)
		go func() {
			defer wg.Done()
			v, err := w.Get(ctx, req("a", s))
			if err != nil {
				got[i] = err.Error()
				return
			}
			got[i] = v.Text
		}()
	}
	<-s.started
	close(s.gate)
	wg.Wait()
	for i, g := range got {
		if g != "text-a" {
			t.Errorf("caller %d got %q", i, g)
		}
	}
}

func TestStampCarriesTheFetchedTime(t *testing.T) {
	ctx := context.Background()
	ck, st, s := newClock(), &memStore{}, &site{}
	stamp := func(w word, at time.Time) word { w.Fetched = at; return w }
	c := newCache(st, ck)
	c.Stamp = stamp
	w, err := c.Get(ctx, req("a", s))
	if err != nil || !w.Fetched.Equal(ck.now()) {
		t.Fatalf("fresh: %+v %v", w, err)
	}
	ck.add(time.Hour)
	c2 := newCache(st, ck)
	c2.Stamp = stamp
	if w, err := c2.Get(ctx, req("a", s)); err != nil || !w.Fetched.Equal(ck.now().Add(-time.Hour)) {
		t.Errorf("from disk: %+v %v", w, err)
	}
}

func TestGap(t *testing.T) {
	s := &site{}
	c := &Cache[word]{Gate: &Gate{Gap: 50 * time.Millisecond, Busy: errBusy}}
	start := time.Now()
	for _, k := range []string{"a", "b", "c"} {
		if _, err := c.Get(context.Background(), req(k, s)); err != nil {
			t.Fatal(err)
		}
	}
	if d := time.Since(start); d < 2*50*time.Millisecond {
		t.Errorf("three requests in %v: no pause", d)
	}
	// the pause ends with the context
	c.Gate.mu.Lock()
	c.Gate.last = time.Now()
	c.Gate.mu.Unlock()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := c.Gate.pause(ctx); !errors.Is(err, context.Canceled) {
		t.Errorf("pause with a cancelled context: %v", err)
	}
}

// What a Cache writes is what store.PruneCache sweeps: by the file's write time, with the keep list's names spared;
// and a pruned answer is simply fetched again.
func TestPrunedAnswersAreFetchedAgain(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ck, s := newClock(), &site{}
	c := newCache(st, ck)
	for _, k := range []string{"old", "new", "pgn-keep"} {
		if _, err := c.Get(ctx, req(k, s)); err != nil {
			t.Fatal(err)
		}
	}
	age := func(k string, by time.Duration) {
		p := filepath.Join(st.Root(), "cache", "words", k+".json")
		when := time.Now().Add(-by)
		if err := os.Chtimes(p, when, when); err != nil {
			t.Fatal(err)
		}
	}
	age("old", 200*24*time.Hour)
	age("pgn-keep", 200*24*time.Hour)
	if n, err := st.PruneCache("words", 180*24*time.Hour, "pgn-"); err != nil || n != 1 {
		t.Fatalf("pruned %d, %v", n, err)
	}
	fresh := newCache(st, ck) // a restart
	for _, k := range []string{"new", "pgn-keep"} {
		fresh.Get(ctx, req(k, s))
	}
	if s.n.Load() != 3 {
		t.Errorf("the kept files should answer: %d requests", s.n.Load())
	}
	fresh.Get(ctx, req("old", s))
	if s.n.Load() != 4 {
		t.Errorf("the pruned answer should be fetched again: %d requests", s.n.Load())
	}
}
