package tablebase

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/store"
)

const (
	kqk      = "8/8/8/4k3/8/8/2Q5/4K3 w - - 0 1"
	startFEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
	ua       = "EricsCastle/test (+https://example.invalid/repo)"

	// kqkAnswer is written for the tests in the shape the real API answers (checked on 2026-12-08): the moves'
	// values are the opponent's.
	kqkAnswer = `{"checkmate":false,"stalemate":false,"variant_win":false,"variant_loss":false,"insufficient_material":false,
"dtz":13,"precise_dtz":13,"dtm":13,"dtw":null,"dtc":null,"category":"win","moves":[
{"uci":"c2c6","san":"Qc6","zeroing":false,"conversion":false,"checkmate":false,"stalemate":false,"dtz":-12,"precise_dtz":-12,"dtm":-12,"category":"loss"},
{"uci":"c2e4","san":"Qe4+","zeroing":false,"checkmate":false,"stalemate":false,"dtz":0,"precise_dtz":0,"dtm":0,"category":"draw"},
{"uci":"e1d1","san":"Kd1","zeroing":false,"checkmate":false,"stalemate":false,"dtz":null,"precise_dtz":null,"dtm":null,"category":"unknown"},
{"uci":"c2c3","san":"Qc3#","zeroing":true,"checkmate":true,"stalemate":false,"dtz":0,"precise_dtz":0,"dtm":0,"category":"loss"},
{"uci":"c2c1","san":"Qc1","zeroing":false,"checkmate":false,"stalemate":false,"dtz":-3,"precise_dtz":-3,"dtm":null,"category":"cursed-win"}]}`
)

// fakeTablebase counts its requests, remembers them, and answers answer (or status when it is not 0).
type fakeTablebase struct {
	mu     sync.Mutex
	fens   []string
	agents []string
	status int
	answer string
	gate   chan struct{} // when set, an answer waits for it to close
	now    int           // requests being answered now
	most   int           // the most at once
}

func (f *fakeTablebase) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	f.fens = append(f.fens, r.URL.Query().Get("fen"))
	f.agents = append(f.agents, r.Header.Get("User-Agent"))
	f.now++
	f.most = max(f.most, f.now)
	st, ans, gate := f.status, f.answer, f.gate
	f.mu.Unlock()
	defer func() { f.mu.Lock(); f.now--; f.mu.Unlock() }()
	if gate != nil {
		<-gate
	}
	if r.URL.Path != "/standard" {
		http.NotFound(w, r)
		return
	}
	if st != 0 && st != http.StatusOK {
		w.WriteHeader(st)
		return
	}
	if ans == "" {
		ans = kqkAnswer
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(ans))
}

func (f *fakeTablebase) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.fens)
}

func (f *fakeTablebase) setStatus(status int) {
	f.mu.Lock()
	f.status = status
	f.mu.Unlock()
}

func start(t *testing.T, f *fakeTablebase) *Client {
	t.Helper()
	hs := httptest.NewServer(f)
	t.Cleanup(hs.Close)
	return &Client{Base: hs.URL, UserAgent: ua}
}

func openStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return st
}

func TestNormalise(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{kqk, kqk},
		{"8/8/8/4k3/8/8/2Q5/4K3 w - - 37 62", "8/8/8/4k3/8/8/2Q5/4K3 w - - 37 1"}, // the clock stays, the fullmove number goes
		{"8/8/8/4k3/8/8/2Q5/4K3 w - -", "8/8/8/4k3/8/8/2Q5/4K3 w - - 0 1"},        // an EPD
		{"8/8/8/4k3/8/8/2Q5/4K3  w   -  -  3  9", "8/8/8/4k3/8/8/2Q5/4K3 w - - 3 1"},
		// rights the pieces can't have are not rights (a Lichess chapter's FEN can carry them)
		{"7k/8/8/8/8/8/8/R6K w Q - 0 1", "7k/8/8/8/8/8/8/R6K w - - 0 1"},
		// an en-passant square nothing can capture on is dropped; one that can be captured on stays
		{"4k3/8/8/8/4P3/8/8/4K3 b - e3 0 1", "4k3/8/8/8/4P3/8/8/4K3 b - - 0 1"},
		{"4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1", "4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1"},
		// seven pieces is the most
		{"4k3/8/8/8/8/8/PPPPP3/4K3 w - - 0 1", "4k3/8/8/8/8/8/PPPPP3/4K3 w - - 0 1"},
	} {
		got, err := Normalise(c.in)
		if err != nil || got != c.want {
			t.Errorf("Normalise(%q) = %q, %v; want %q", c.in, got, err, c.want)
		}
	}
	for _, c := range []struct {
		fen  string
		want error
	}{
		{"", ErrBadFEN},
		{"not a fen", ErrBadFEN},
		{"8/8/8/8/8/8/8/8 w - - 0 1", ErrBadFEN}, // no kings
		{startFEN, ErrTooMany},
		{"4k3/8/8/8/8/8/PPPPPP2/4K3 w - - 0 1", ErrTooMany},   // 8 pieces
		{"4k3/pppp4/8/8/8/8/PPPP4/4K3 w - - 0 1", ErrTooMany}, // 10
		{"4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1", ErrCastling},     // real rights, 4 pieces
		{"4k3/8/8/8/8/8/8/R3K2R w K - 0 1", ErrCastling},
		{"4k3/8/8/8/8/8/8/R3K2R w Q - 0 1", ErrCastling},
		{"r3k3/8/8/8/8/8/8/R3K3 b q - 0 1", ErrCastling},
		{"r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", ErrCastling}, // 6 pieces: it is the rights
	} {
		if _, err := Normalise(c.fen); !errors.Is(err, c.want) {
			t.Errorf("Normalise(%q) = %v, want %v", c.fen, err, c.want)
		}
	}
}

func ip(n int) *int { return &n }

func equalInt(a, b *int) bool { return a == nil && b == nil || a != nil && b != nil && *a == *b }

// The answer is read, and every move's values are turned to the mover's side.
func TestGetParsesAndTurnsMovesToTheMoversSide(t *testing.T) {
	f := &fakeTablebase{}
	cl := start(t, f)
	res, err := cl.Get(context.Background(), kqk)
	if err != nil {
		t.Fatal(err)
	}
	if res.Category != "win" || !equalInt(res.DTZ, ip(13)) || !equalInt(res.DTM, ip(13)) || res.Checkmate || res.Stalemate || res.Insufficient {
		t.Errorf("position = %+v", res)
	}
	type want struct {
		uci, category string
		dtz, dtm      *int
		zeroing       bool
	}
	wants := []want{
		{"c2c6", "win", ip(12), ip(12), false},      // the opponent's loss at -12 is the mover's win, 12 to go
		{"c2e4", "draw", ip(0), ip(0), false},       // a draw is a draw (and -0 is 0)
		{"e1d1", "unknown", nil, nil, false},        // nothing stays nothing
		{"c2c3", "win", ip(0), ip(0), true},         // mate: zeroing
		{"c2c1", "blessed-loss", ip(3), nil, false}, // the opponent's cursed win is the mover's blessed loss
	}
	if len(res.Moves) != len(wants) {
		t.Fatalf("%d moves", len(res.Moves))
	}
	for i, w := range wants {
		m := res.Moves[i]
		if m.UCI != w.uci || m.Category != w.category || !equalInt(m.DTZ, w.dtz) || !equalInt(m.DTM, w.dtm) || m.Zeroing != w.zeroing {
			t.Errorf("move %d = %+v, want %+v", i, m, w)
		}
	}
	if res.Moves[0].SAN != "Qc6" || res.Moves[3].SAN != "Qc3#" {
		t.Errorf("SAN = %q, %q", res.Moves[0].SAN, res.Moves[3].SAN)
	}
	// the request: the app's User-Agent and the normalised position
	if f.count() != 1 || f.agents[0] != ua || f.fens[0] != kqk {
		t.Errorf("request = %q %q", f.fens, f.agents)
	}
}

func TestFlippedCategories(t *testing.T) {
	for in, want := range map[string]string{
		"win": "loss", "loss": "win", "syzygy-win": "syzygy-loss", "syzygy-loss": "syzygy-win", "maybe-win": "maybe-loss",
		"maybe-loss": "maybe-win", "cursed-win": "blessed-loss", "blessed-loss": "cursed-win", "draw": "draw", "unknown": "unknown",
		"something-new": "something-new",
	} {
		if got := flipped(in); got != want {
			t.Errorf("flipped(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestGetStalemateAndNoMoves(t *testing.T) {
	f := &fakeTablebase{answer: `{"checkmate":false,"stalemate":true,"insufficient_material":false,"dtz":0,"precise_dtz":0,"dtm":0,"category":"draw","moves":[]}`}
	res, err := start(t, f).Get(context.Background(), "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1")
	if err != nil || !res.Stalemate || res.Category != "draw" || res.Moves == nil || len(res.Moves) != 0 {
		t.Errorf("stalemate = %+v, %v", res, err)
	}
	f = &fakeTablebase{answer: `{"checkmate":false,"stalemate":false,"insufficient_material":true,"dtz":0,"dtm":0,"category":"draw"}`}
	if res, err := start(t, f).Get(context.Background(), "8/8/8/4k3/8/8/2N5/4K3 w - - 0 1"); err != nil || !res.Insufficient || res.Moves == nil {
		t.Errorf("insufficient = %+v, %v", res, err)
	}
}

func TestGetErrors(t *testing.T) {
	ctx := context.Background()
	if _, err := (&Client{}).Get(ctx, kqk); err == nil {
		t.Error("a request without a User-Agent was allowed")
	}
	f := &fakeTablebase{}
	cl := start(t, f)
	f.setStatus(http.StatusTooManyRequests)
	if _, err := cl.Get(ctx, kqk); !errors.Is(err, ErrBusy) {
		t.Errorf("429: %v", err)
	}
	f.setStatus(http.StatusBadRequest)
	if _, err := cl.Get(ctx, kqk); err == nil || errors.Is(err, ErrBusy) || !strings.Contains(err.Error(), "400") {
		t.Errorf("400: %v", err)
	}
	f.setStatus(0)
	f.answer = `{"nothing":true}`
	if _, err := cl.Get(ctx, kqk); err == nil {
		t.Error("an answer with no category was taken")
	}
	f.answer = `[`
	if _, err := cl.Get(ctx, kqk); err == nil {
		t.Error("broken JSON was taken")
	}
}

// What can't be asked is refused before any request.
func TestCacheRefusesWithoutAsking(t *testing.T) {
	f := &fakeTablebase{}
	cl := start(t, f)
	c := NewCache(openStore(t))
	for fen, want := range map[string]error{
		startFEN: ErrTooMany, "4k3/8/8/8/8/8/PPPPPP2/4K3 w - - 0 1": ErrTooMany,
		"4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1": ErrCastling, "": ErrBadFEN, "x": ErrBadFEN,
	} {
		if _, err := c.Get(context.Background(), fen, cl); !errors.Is(err, want) {
			t.Errorf("Get(%q) = %v, want %v", fen, err, want)
		}
	}
	if f.count() != 0 {
		t.Errorf("%d requests for positions that can't be asked", f.count())
	}
}

// An answer is kept for good: the second call makes no request, and a new Cache over the same store has it too.
func TestCacheKeepsAnswersForGood(t *testing.T) {
	f := &fakeTablebase{}
	cl := start(t, f)
	st := openStore(t)
	c := NewCache(st)
	first, err := c.Get(context.Background(), kqk, cl)
	if err != nil {
		t.Fatal(err)
	}
	again, err := c.Get(context.Background(), kqk+"", cl)
	if err != nil || f.count() != 1 {
		t.Fatalf("second call: %v, %d requests", err, f.count())
	}
	// the same position with another fullmove number is the same question
	if _, err := c.Get(context.Background(), "8/8/8/4k3/8/8/2Q5/4K3 w - - 0 77", cl); err != nil || f.count() != 1 {
		t.Fatalf("fullmove: %v, %d requests", err, f.count())
	}
	// a new Cache over the same store, with no client at all, answers from the disk, however much later
	fresh := NewCache(st)
	fresh.Now = func() time.Time { return time.Now().AddDate(10, 0, 0) }
	got, err := fresh.Get(context.Background(), kqk, nil)
	if err != nil || f.count() != 1 {
		t.Fatalf("new cache: %v, %d requests", err, f.count())
	}
	if got.Category != first.Category || len(got.Moves) != len(first.Moves) || !equalInt(got.Moves[0].DTZ, first.Moves[0].DTZ) ||
		got.Moves[4].Category != "blessed-loss" || got.Moves[2].DTZ != nil {
		t.Errorf("from the disk = %+v, first = %+v, again = %+v", got, first, again)
	}
	// and the file is where the folder layout says
	var e entry
	if ok, err := st.ReadCache("tablebase/"+Key(kqk), &e); !ok || err != nil || e.FEN != kqk || e.Result.Category != "win" {
		t.Errorf("cache/tablebase/<key>.json: %v, %v, %+v", ok, err, e)
	}
}

// The halfmove clock is in the key (it can turn a win into a cursed win); the fullmove number is not.
func TestKeyHasTheClockNotTheFullmoveNumber(t *testing.T) {
	norm := func(fen string) string {
		n, err := Normalise(fen)
		if err != nil {
			t.Fatal(err)
		}
		return Key(n)
	}
	if norm("8/8/8/4k3/8/8/2Q5/4K3 w - - 0 1") == norm("8/8/8/4k3/8/8/2Q5/4K3 w - - 90 1") {
		t.Error("two clocks share a key")
	}
	if norm("8/8/8/4k3/8/8/2Q5/4K3 w - - 5 1") != norm("8/8/8/4k3/8/8/2Q5/4K3 w - - 5 80") {
		t.Error("the fullmove number is in the key")
	}
	if norm("8/8/8/4k3/8/8/2Q5/4K3 w - - 0 1") == norm("8/8/8/4k3/8/8/2Q5/4K3 b - - 0 1") {
		t.Error("the side to move is not in the key")
	}
	f := &fakeTablebase{}
	cl := start(t, f)
	c := NewCache(openStore(t))
	c.Get(context.Background(), "8/8/8/4k3/8/8/2Q5/4K3 w - - 0 1", cl)
	c.Get(context.Background(), "8/8/8/4k3/8/8/2Q5/4K3 w - - 90 80", cl)
	if f.count() != 2 || f.fens[1] != "8/8/8/4k3/8/8/2Q5/4K3 w - - 90 1" {
		t.Errorf("requests = %q", f.fens)
	}
}

// Identical requests that arrive together share one fetch.
func TestCacheSharesIdenticalRequestsInFlight(t *testing.T) {
	f := &fakeTablebase{gate: make(chan struct{})}
	cl := start(t, f)
	c := NewCache(openStore(t))
	var wg sync.WaitGroup
	errs := make([]error, 6)
	for i := range errs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, errs[i] = c.Get(context.Background(), kqk, cl)
		}()
	}
	waitFor(t, "the request", func() bool { return f.count() >= 1 })
	// the others have joined it (or will, from memory once it has answered): none asks again
	close(f.gate)
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Errorf("caller %d: %v", i, err)
		}
	}
	if f.count() != 1 {
		t.Errorf("%d requests for one position", f.count())
	}
}

// Different positions are asked one at a time.
func TestCacheAsksOneAtATime(t *testing.T) {
	f := &fakeTablebase{}
	cl := start(t, f)
	c := NewCache(openStore(t))
	var wg sync.WaitGroup
	for _, fen := range []string{
		"8/8/8/4k3/8/8/2Q5/4K3 w - - 0 1", "8/8/8/4k3/8/8/3Q4/4K3 w - - 0 1", "8/8/8/4k3/8/8/6Q1/4K3 b - - 0 1", "8/8/8/4k3/8/8/5Q2/4K3 w - - 0 1",
	} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			c.Get(context.Background(), fen, cl)
		}()
	}
	wg.Wait()
	if f.count() != 4 || f.most != 1 {
		t.Errorf("%d requests, %d at once", f.count(), f.most)
	}
}

// After a 429 nothing new is asked for a minute (cached answers still come); then the tablebase is asked again.
func TestCacheStaysQuietAfter429(t *testing.T) {
	f := &fakeTablebase{}
	cl := start(t, f)
	c := NewCache(openStore(t))
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	c.Now = func() time.Time { return now }
	ctx := context.Background()
	other := "8/8/8/4k3/8/8/3Q4/4K3 w - - 0 1"

	if _, err := c.Get(ctx, kqk, cl); err != nil { // cached before the trouble
		t.Fatal(err)
	}
	f.setStatus(http.StatusTooManyRequests)
	if _, err := c.Get(ctx, other, cl); !errors.Is(err, ErrBusy) || f.count() != 2 {
		t.Fatalf("the 429: %v, %d requests", err, f.count())
	}
	now = now.Add(59 * time.Second)
	if _, err := c.Get(ctx, other, cl); !errors.Is(err, ErrBusy) || f.count() != 2 {
		t.Errorf("within the minute: %v, %d requests", err, f.count())
	}
	if _, err := c.Get(ctx, "8/8/8/4k3/8/8/6Q1/4K3 w - - 0 1", cl); !errors.Is(err, ErrBusy) || f.count() != 2 {
		t.Errorf("another position within the minute: %v, %d requests", err, f.count())
	}
	if res, err := c.Get(ctx, kqk, cl); err != nil || res.Category != "win" || f.count() != 2 {
		t.Errorf("a cached answer during the quiet: %v, %d requests", err, f.count())
	}
	now = now.Add(2 * time.Second)
	f.setStatus(0)
	if _, err := c.Get(ctx, other, cl); err != nil || f.count() != 3 {
		t.Errorf("after the minute: %v, %d requests", err, f.count())
	}
}

// A failed request isn't kept, and the next call asks again.
func TestCacheDoesNotKeepFailures(t *testing.T) {
	f := &fakeTablebase{status: http.StatusInternalServerError}
	cl := start(t, f)
	c := NewCache(openStore(t))
	if _, err := c.Get(context.Background(), kqk, cl); err == nil {
		t.Fatal("a 500 gave an answer")
	}
	f.setStatus(0)
	if res, err := c.Get(context.Background(), kqk, cl); err != nil || res.Category != "win" || f.count() != 2 {
		t.Errorf("retry: %+v, %v, %d requests", res, err, f.count())
	}
}

func TestMemoryIsBounded(t *testing.T) {
	f := &fakeTablebase{}
	cl := start(t, f)
	c := &Cache{MaxEntries: 2} // no disk: only the LRU remembers
	ctx := context.Background()
	a, b, d := "8/8/8/4k3/8/8/2Q5/4K3 w - - 0 1", "8/8/8/4k3/8/8/3Q4/4K3 w - - 0 1", "8/8/8/4k3/8/8/6Q1/4K3 w - - 0 1"
	c.Get(ctx, a, cl)
	c.Get(ctx, b, cl)
	c.Get(ctx, a, cl) // a is the newest
	c.Get(ctx, d, cl) // b goes
	if f.count() != 3 {
		t.Fatalf("%d requests", f.count())
	}
	c.Get(ctx, a, cl)
	c.Get(ctx, d, cl)
	if f.count() != 3 {
		t.Errorf("a and d should be in memory: %d requests", f.count())
	}
	c.Get(ctx, b, cl)
	if f.count() != 4 {
		t.Errorf("b should have been dropped: %d requests", f.count())
	}
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for i := 0; i < 500; i++ {
		if ok() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}
