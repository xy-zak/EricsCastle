package explorer

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// memStore is a Store that keeps the cache's files in memory.
type memStore struct {
	mu   sync.Mutex
	data map[string][]byte
}

func newMemStore() *memStore { return &memStore{data: map[string][]byte{}} }

func (m *memStore) ReadCache(name string, v any) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b, ok := m.data[name]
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
	m.data[name] = b
	return nil
}

const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

func TestKeyNormalisation(t *testing.T) {
	a := Query{DB: "lichess", FEN: fen, Speeds: []string{"blitz", "bullet"}, Ratings: []int{2000, 1600}, Moves: 12, TopGames: 4, RecentGames: 4}
	b := a
	b.FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 17 42" // the counters dropped
	b.Speeds = []string{"bullet", "blitz"}
	b.Ratings = []int{1600, 2000}
	if Key(a) != Key(b) {
		t.Error("the same request, with counters and filter order changed, has another key")
	}
	c := a
	c.DB = "masters"
	if Key(a) == Key(c) {
		t.Error("two databases share a key")
	}
	d := a
	d.Moves = 5
	if Key(a) == Key(d) {
		t.Error("two list sizes share a key")
	}
	if len(Key(a)) != 32 {
		t.Errorf("key %q isn't 32 hex characters", Key(a))
	}
}

// counterServer is an explorer that counts its requests and answers status (200 with sample).
type counterServer struct {
	n        atomic.Int32
	status   atomic.Int32
	delay    time.Duration
	inflight atomic.Int32
	most     atomic.Int32
}

// mastersPGN is the PGN the fake explorer gives a masters game.
const mastersPGN = "[Event \"Test\"]\n[Site \"Saint Louis USA\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 1-0\n"

func (f *counterServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.n.Add(1)
	now := f.inflight.Add(1)
	for {
		old := f.most.Load()
		if now <= old || f.most.CompareAndSwap(old, now) {
			break
		}
	}
	if f.delay > 0 {
		time.Sleep(f.delay)
	}
	defer f.inflight.Add(-1)
	if st := f.status.Load(); st != 0 && st != http.StatusOK {
		w.WriteHeader(int(st))
		return
	}
	if strings.HasPrefix(r.URL.Path, "/masters/pgn/") {
		w.Write([]byte(mastersPGN))
		return
	}
	w.Write([]byte(sample))
}

func counterExplorer(t *testing.T) (*counterServer, *httptest.Server) {
	t.Helper()
	f := &counterServer{}
	hs := httptest.NewServer(f)
	t.Cleanup(hs.Close)
	return f, hs
}

func testClient(base, token string) *Client {
	return &Client{Base: base, UserAgent: "EricsCastle/test", Token: token}
}

func TestCacheHit(t *testing.T) {
	f, hs := counterExplorer(t)
	c := NewCache(newMemStore())
	q := Query{DB: "masters", FEN: fen, Moves: 12, TopGames: 15}
	for i := 0; i < 3; i++ {
		if _, err := c.Get(context.Background(), q, testClient(hs.URL, "")); err != nil {
			t.Fatal(err)
		}
	}
	if got := f.n.Load(); got != 1 {
		t.Errorf("the explorer was asked %d times, want once (the rest from the cache)", got)
	}
}

func TestCacheExpiry(t *testing.T) {
	f, hs := counterExplorer(t)
	st := newMemStore()
	base := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	q := Query{DB: "masters", FEN: fen, Moves: 12}
	c := NewCache(st)
	c.Now = func() time.Time { return base }
	if _, err := c.Get(context.Background(), q, testClient(hs.URL, "")); err != nil {
		t.Fatal(err)
	}
	// a new cache (no memory) 29 days later is a hit on disk
	c = NewCache(st)
	c.Now = func() time.Time { return base.Add(29 * 24 * time.Hour) }
	if _, err := c.Get(context.Background(), q, testClient(hs.URL, "")); err != nil {
		t.Fatal(err)
	}
	if got := f.n.Load(); got != 1 {
		t.Errorf("29 days later: asked %d times, want the disk's answer", got)
	}
	// 31 days later it is a miss
	c = NewCache(st)
	c.Now = func() time.Time { return base.Add(31 * 24 * time.Hour) }
	if _, err := c.Get(context.Background(), q, testClient(hs.URL, "")); err != nil {
		t.Fatal(err)
	}
	if got := f.n.Load(); got != 2 {
		t.Errorf("31 days later: asked %d times, want a fresh one", got)
	}
}

func TestCacheLRU(t *testing.T) {
	_, hs := counterExplorer(t)
	c := NewCache(newMemStore())
	c.MaxEntries = 2
	cl := testClient(hs.URL, "")
	for _, n := range []int{1, 2, 3} {
		if _, err := c.Get(context.Background(), Query{DB: "masters", FEN: fen, Moves: n}, cl); err != nil {
			t.Fatal(err)
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.items) != 2 {
		t.Fatalf("%d answers in memory, want 2", len(c.items))
	}
	if _, ok := c.items[Key(Query{DB: "masters", FEN: fen, Moves: 1})]; ok {
		t.Error("the oldest answer is still in memory")
	}
	if _, ok := c.items[Key(Query{DB: "masters", FEN: fen, Moves: 3})]; !ok {
		t.Error("the newest answer isn't in memory")
	}
}

func TestCacheSingleflight(t *testing.T) {
	f, hs := counterExplorer(t)
	f.delay = 60 * time.Millisecond
	c := NewCache(newMemStore())
	q := Query{DB: "masters", FEN: fen, Moves: 12}
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := c.Get(context.Background(), q, testClient(hs.URL, "")); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if got := f.n.Load(); got != 1 {
		t.Errorf("two identical requests at once asked the explorer %d times, want once", got)
	}
}

func TestCacheOneAtATime(t *testing.T) {
	f, hs := counterExplorer(t)
	f.delay = 40 * time.Millisecond
	c := NewCache(newMemStore())
	cl := testClient(hs.URL, "")
	var wg sync.WaitGroup
	for n := 1; n <= 3; n++ {
		wg.Add(1)
		go func(n int) {
			defer wg.Done()
			if _, err := c.Get(context.Background(), Query{DB: "masters", FEN: fen, Moves: n}, cl); err != nil {
				t.Error(err)
			}
		}(n)
	}
	wg.Wait()
	if got := f.most.Load(); got != 1 {
		t.Errorf("%d requests were at the explorer at once, want one at a time", got)
	}
}

func TestCacheBusy(t *testing.T) {
	f, hs := counterExplorer(t)
	f.status.Store(http.StatusTooManyRequests)
	c := NewCache(newMemStore())
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	c.Now = func() time.Time { return now }
	cl := testClient(hs.URL, "")
	q := Query{DB: "lichess", FEN: fen, Moves: 12}
	if _, err := c.Get(context.Background(), q, cl); !errors.Is(err, ErrBusy) {
		t.Fatalf("err = %v, want ErrBusy", err)
	}
	// the next minute fails fast, without asking
	f.status.Store(http.StatusOK)
	if _, err := c.Get(context.Background(), q, cl); !errors.Is(err, ErrBusy) {
		t.Fatalf("within the minute: err = %v, want ErrBusy", err)
	}
	if got := f.n.Load(); got != 1 {
		t.Errorf("asked %d times within the minute, want once", got)
	}
	// a minute later it asks again
	now = now.Add(BusyWait + time.Second)
	if _, err := c.Get(context.Background(), q, cl); err != nil {
		t.Fatalf("after the minute: %v", err)
	}
	if got := f.n.Load(); got != 2 {
		t.Errorf("asked %d times after the minute, want twice", got)
	}
}

func TestCacheErrorsNotKept(t *testing.T) {
	f, hs := counterExplorer(t)
	f.status.Store(http.StatusInternalServerError)
	c := NewCache(newMemStore())
	cl := testClient(hs.URL, "")
	q := Query{DB: "masters", FEN: fen, Moves: 12}
	if _, err := c.Get(context.Background(), q, cl); err == nil {
		t.Fatal("a 500 was not an error")
	}
	f.status.Store(http.StatusOK)
	if _, err := c.Get(context.Background(), q, cl); err != nil {
		t.Fatal(err)
	}
	if got := f.n.Load(); got != 2 {
		t.Errorf("asked %d times, want twice (the error wasn't kept)", got)
	}
}

func TestMastersPGNDiskHit(t *testing.T) {
	f, hs := counterExplorer(t)
	st := newMemStore()
	cl := testClient(hs.URL, "")
	c := NewCache(st)
	text, err := c.MastersPGN(context.Background(), "abc123", cl)
	if err != nil || text != mastersPGN {
		t.Fatalf("MastersPGN: %q %v", text, err)
	}
	// a new cache (no memory of it) reads it back from the disk
	c = NewCache(st)
	if text2, err := c.MastersPGN(context.Background(), "abc123", cl); err != nil || text2 != text {
		t.Fatalf("from the disk: %q %v", text2, err)
	}
	if got := f.n.Load(); got != 1 {
		t.Errorf("the explorer was asked %d times, want once (the rest from the disk)", got)
	}
}

func TestMastersPGNBusy(t *testing.T) {
	f, hs := counterExplorer(t)
	f.status.Store(http.StatusTooManyRequests)
	c := NewCache(newMemStore())
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	c.Now = func() time.Time { return now }
	cl := testClient(hs.URL, "")
	if _, err := c.MastersPGN(context.Background(), "abc123", cl); !errors.Is(err, ErrBusy) {
		t.Fatalf("err = %v, want ErrBusy", err)
	}
	// the next minute fails fast, without asking
	f.status.Store(http.StatusOK)
	if _, err := c.MastersPGN(context.Background(), "abc123", cl); !errors.Is(err, ErrBusy) {
		t.Fatalf("within the minute: err = %v, want ErrBusy", err)
	}
	if got := f.n.Load(); got != 1 {
		t.Errorf("asked %d times within the minute, want once", got)
	}
	now = now.Add(BusyWait + time.Second)
	if _, err := c.MastersPGN(context.Background(), "abc123", cl); err != nil {
		t.Fatalf("after the minute: %v", err)
	}
	if got := f.n.Load(); got != 2 {
		t.Errorf("asked %d times after the minute, want twice", got)
	}
}

func TestMastersPGNOneAtATime(t *testing.T) {
	f, hs := counterExplorer(t)
	f.delay = 40 * time.Millisecond
	c := NewCache(newMemStore())
	cl := testClient(hs.URL, "")
	var wg sync.WaitGroup
	for _, id := range []string{"one", "two", "three"} {
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			if _, err := c.MastersPGN(context.Background(), id, cl); err != nil {
				t.Error(err)
			}
		}(id)
	}
	wg.Wait()
	if got := f.most.Load(); got != 1 {
		t.Errorf("%d requests were at the explorer at once, want one at a time", got)
	}
}
