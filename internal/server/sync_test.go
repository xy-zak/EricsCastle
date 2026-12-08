package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"ericscastle/internal/chesscom"
	"ericscastle/internal/lichess"
	"ericscastle/internal/store"
	"ericscastle/internal/syncer"
)

// fakeLichess is Lichess for the routes: one player, Z_sl, with games in memory.
type fakeLichess struct {
	mu    sync.Mutex
	down  bool
	games []lichess.Synced
	block chan struct{} // not nil: the (first) sync's stream holds after its first game until it's cancelled
	agent string        // the User-Agent the client was made with
	opts  []lichess.GamesOptions
	held  bool          // the first stream has held
	wait  chan struct{} // not nil: a search's stream waits for it to close before its first game
}

func (f *fakeLichess) User(ctx context.Context, name string) (lichess.Profile, error) {
	if f.down {
		return lichess.Profile{}, errors.New("dial tcp: lookup lichess.org: no such host")
	}
	if !strings.EqualFold(name, "z_sl") {
		return lichess.Profile{}, lichess.ErrNoPlayer
	}
	return lichess.Profile{Name: "Z_sl", URL: "https://lichess.org/@/Z_sl", Ratings: map[string]lichess.Rating{"blitz": {Rating: 1900, Games: 9}}}, nil
}

func (f *fakeLichess) ExportIDs(ctx context.Context, ids []string, fn func(lichess.Synced) error) error {
	f.mu.Lock()
	games := slices.Clone(f.games)
	f.mu.Unlock()
	byID := map[string]lichess.Synced{}
	for _, g := range games {
		byID[g.ID] = g
	}
	for _, id := range ids {
		if g, ok := byID[id]; ok {
			if err := fn(g); err != nil {
				return err
			}
		}
	}
	return nil
}

func (f *fakeLichess) Games(ctx context.Context, user string, opt lichess.GamesOptions, fn func(lichess.Synced) error) error {
	f.mu.Lock()
	f.opts = append(f.opts, opt)
	games, block := f.games, f.block
	if opt.Desc { // a search: newest first, and never held
		games, block = slices.Clone(games), nil
		slices.Reverse(games)
		if f.wait != nil {
			f.mu.Unlock()
			<-f.wait
			f.mu.Lock()
		}
	}
	if block != nil {
		if f.held {
			block = nil // only the first stream holds
		}
		f.held = true
	}
	f.mu.Unlock()
	for _, g := range games {
		if g.CreatedAt < opt.Since {
			continue
		}
		if err := fn(g); err != nil {
			return err
		}
		if block != nil {
			close(block)
			<-ctx.Done()
			return ctx.Err()
		}
	}
	return nil
}

func fakeGames(n int) []lichess.Synced {
	out := make([]lichess.Synced, n)
	for i := range out {
		id := fmt.Sprintf("game%04d", i)
		out[i] = lichess.Synced{ID: id, CreatedAt: 1_700_000_000_000 + int64(i)*60_000,
			PGN: fmt.Sprintf("[White \"Z_sl\"]\n[Black \"x\"]\n[Site \"https://lichess.org/%s\"]\n[Result \"1-0\"]\n\n1. e4 e5 1-0\n", id)}
	}
	return out
}

// withLichess gives s the fake Lichess f (and a Chess.com that can't be reached).
func withLichess(s *Server, f *fakeLichess) *fakeLichess {
	s.newLichess = func(func(time.Duration)) syncer.Lichess {
		f.mu.Lock()
		f.agent = s.userAgent()
		f.mu.Unlock()
		return f
	}
	s.newChessCom = func(func(time.Duration)) syncer.ChessCom {
		return &chesscom.Client{Base: "http://127.0.0.1:1", UserAgent: "test"}
	}
	return f
}

// readSync waits for a sync message in state (any, for "").
func readSync(t *testing.T, c *websocket.Conn, state string) map[string]any {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		var m map[string]any
		if err := wsjson.Read(ctx, c, &m); err != nil {
			t.Fatalf("waiting for sync %s: %v", state, err)
		}
		if m["t"] == "sync" && (state == "" || m["state"] == state) {
			return m
		}
	}
}

type playersBody struct {
	Players []map[string]any `json:"players"`
}

func TestAddPlayerSyncs(t *testing.T) {
	s := newTestServer(t)
	withLichess(s, &fakeLichess{games: fakeGames(3)})
	c, _ := dialWS(t, s)
	read(t, c, "hello") // registered: no sync message is missed
	w := do(s, "POST", "/api/players", `{"site":"lichess","name":"z_sl"}`, jsonHdr)
	if w.Code != http.StatusCreated {
		t.Fatalf("add: %d %s", w.Code, w.Body)
	}
	p := decode[map[string]any](t, w.Body)
	sy, _ := p["sync"].(map[string]any)
	if p["name"] != "Z_sl" || p["site"] != "lichess" || p["url"] != "https://lichess.org/@/Z_sl" || sy == nil || sy["state"] == nil {
		t.Fatalf("player: %v", p)
	}
	done := readSync(t, c, "done")
	if done["name"] != "Z_sl" || done["added"] != 3.0 || done["seen"] != 0.0 || done["latest"] != "2023-11-14T22:15:20Z" || done["finished"] == nil {
		t.Errorf("done: %v", done)
	}
	for _, k := range []string{"month", "months", "waitUntil", "error"} {
		if _, ok := done[k]; ok {
			t.Errorf("a Lichess sync that's done has %s: %v", k, done)
		}
	}
	if _, ok := s.index.Get("li-game0002"); !ok {
		t.Error("a synced game isn't in the index")
	}
	got := decode[playersBody](t, do(s, "GET", "/api/players", "", nil).Body)
	if len(got.Players) != 1 || got.Players[0]["games"] != 3.0 || got.Players[0]["synced"] == nil ||
		got.Players[0]["sync"].(map[string]any)["state"] != "done" || got.Players[0]["ratings"].(map[string]any)["blitz"] != 1900.0 {
		t.Errorf("players: %v", got)
	}
}

func TestAddPlayerRefused(t *testing.T) {
	s := newTestServer(t)
	f := withLichess(s, &fakeLichess{})
	ws, _ := dialWS(t, s)
	read(t, ws, "hello")
	if w := do(s, "POST", "/api/players", `{"site":"lichess","name":"z_sl"}`, jsonHdr); w.Code != http.StatusCreated {
		t.Fatalf("add: %d %s", w.Code, w.Body)
	}
	readSync(t, ws, "done") // before the fake changes under it
	for _, c := range []struct {
		body   string
		status int
		want   string
	}{
		{`{"site":"lichess","name":"Z_SL"}`, http.StatusConflict, "Lichess player Z_sl is already on your list."},
		{`{"site":"lichess","name":"nobody"}`, http.StatusNotFound, "There's no Lichess player called “nobody”."},
		{`{"site":"fics","name":"x"}`, http.StatusBadRequest, "The site must be lichess or chesscom."},
		{`{"site":"chesscom","name":"a/b"}`, http.StatusBadRequest, "Give the player's name on Chess.com: letters, digits, _ and - only."},
		{`{"site":"lichess"}`, http.StatusBadRequest, "Give the player's name on Lichess: letters, digits, _ and - only."},
		{`{"who":"x"}`, http.StatusBadRequest, `Expected {"site": "lichess", "name": "DrNykterstein"}`},
	} {
		w := do(s, "POST", "/api/players", c.body, jsonHdr)
		if w.Code != c.status || errorOf(t, w.Body) != c.want {
			t.Errorf("%s: %d %s, want %d %q", c.body, w.Code, w.Body, c.status, c.want)
		}
	}
	f.down = true
	w := do(s, "POST", "/api/players", `{"site":"lichess","name":"other"}`, jsonHdr)
	if w.Code != http.StatusBadGateway || errorOf(t, w.Body) != "Couldn't reach Lichess: dial tcp: lookup lichess.org: no such host" {
		t.Errorf("Lichess down: %d %s", w.Code, w.Body)
	}
	german(t, s)
	f.down = false
	w = do(s, "POST", "/api/players", `{"site":"lichess","name":"nobody"}`, jsonHdr)
	if w.Code != http.StatusNotFound || errorOf(t, w.Body) != "Auf Lichess gibt es keinen Spieler namens „nobody“." {
		t.Errorf("in German: %d %s", w.Code, w.Body)
	}
}

// Removing a player cancels their sync; their games stay.
func TestRemovePlayerCancels(t *testing.T) {
	s := newTestServer(t)
	f := withLichess(s, &fakeLichess{games: fakeGames(5), block: make(chan struct{})})
	c, _ := dialWS(t, s)
	read(t, c, "hello") // registered: no sync message is missed
	do(s, "POST", "/api/players", `{"site":"lichess","name":"Z_sl"}`, jsonHdr)
	<-f.block
	if w := do(s, "DELETE", "/api/players/lichess/z_SL", "", jsonHdr); w.Code != http.StatusNoContent {
		t.Fatalf("delete: %d %s", w.Code, w.Body)
	}
	if m := readSync(t, c, "cancelled"); m["added"] != 1.0 {
		t.Errorf("cancelled: %v", m)
	}
	if got := decode[playersBody](t, do(s, "GET", "/api/players", "", nil).Body); len(got.Players) != 0 {
		t.Errorf("players: %v", got)
	}
	if _, err := s.store.ReadGame("li-game0000"); err != nil {
		t.Errorf("the game synced went with the player: %v", err)
	}
	if w := do(s, "DELETE", "/api/players/lichess/Z_sl", "", jsonHdr); w.Code != http.StatusNotFound ||
		errorOf(t, w.Body) != "There's no Lichess player Z_sl on your list." {
		t.Errorf("delete again: %d %s", w.Code, w.Body)
	}
}

func TestSyncRoutes(t *testing.T) {
	s := newTestServer(t)
	f := withLichess(s, &fakeLichess{games: fakeGames(2)})
	c, _ := dialWS(t, s)
	read(t, c, "hello") // registered: no sync message is missed
	do(s, "POST", "/api/players", `{"site":"lichess","name":"z_sl"}`, jsonHdr)
	readSync(t, c, "done")

	f.games = fakeGames(4)
	w := do(s, "POST", "/api/players/lichess/Z_SL/sync", "", jsonHdr)
	if st := decode[map[string]any](t, w.Body); w.Code != http.StatusAccepted || st["name"] != "Z_sl" || st["site"] != "lichess" {
		t.Fatalf("sync: %d %s", w.Code, w.Body)
	}
	if m := readSync(t, c, "done"); m["added"] != 2.0 || m["seen"] != 0.0 {
		t.Errorf("second sync: %v", m) // from the cursor: the two games before it aren't asked for again
	}
	if w := do(s, "POST", "/api/players/lichess/nobody/sync", "", jsonHdr); w.Code != http.StatusNotFound {
		t.Errorf("sync an unlisted player: %d %s", w.Code, w.Body)
	}
	if w := do(s, "DELETE", "/api/players/lichess/z_sl/sync", "", jsonHdr); w.Code != http.StatusNoContent {
		t.Errorf("cancel with none running: %d %s", w.Code, w.Body)
	}

	w = do(s, "POST", "/api/sync", "", jsonHdr)
	got := decode[playersBody](t, w.Body)
	if w.Code != http.StatusAccepted || len(got.Players) != 1 || got.Players[0]["sync"] == nil {
		t.Fatalf("sync all: %d %s", w.Code, w.Body)
	}
	if m := readSync(t, c, "done"); m["added"] != 0.0 {
		t.Errorf("sync all: %v", m)
	}
}

func TestSyncUserAgentHasContact(t *testing.T) {
	s := newTestServer(t)
	f := withLichess(s, &fakeLichess{})
	for _, c := range []struct {
		body   string
		status int
	}{{`{"contact":"a@b; evil"}`, 400}, {`{"contact":"zak@example.com"}`, 200}} {
		if w := do(s, "PATCH", "/api/settings", c.body, jsonHdr); w.Code != c.status {
			t.Errorf("%s: %d %s", c.body, w.Code, w.Body)
		}
	}
	do(s, "POST", "/api/players", `{"site":"lichess","name":"z_sl"}`, jsonHdr)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.agent != "EricsCastle/test (+https://github.com/xy-zak/EricsCastle; contact: zak@example.com)" {
		t.Errorf("User-Agent = %q", f.agent)
	}
}

// The throttle sends at most one value a gap per key, always the newest, and a final one at once and last.
func TestThrottle(t *testing.T) {
	var mu sync.Mutex
	var sent []any
	th := newThrottle(50*time.Millisecond, func(v any) {
		mu.Lock()
		sent = append(sent, v)
		mu.Unlock()
	})
	for i := range 10 {
		th.put("a", i, false)
	}
	th.put("b", "b0", false)
	time.Sleep(80 * time.Millisecond)
	mu.Lock()
	if fmt.Sprint(sent) != "[0 b0 9]" {
		t.Errorf("sent %v, want [0 b0 9]", sent)
	}
	mu.Unlock()
	th.put("a", 10, false) // waits: 9 went less than a gap ago
	th.put("a", "end", true)
	time.Sleep(80 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	if fmt.Sprint(sent) != "[0 b0 9 end]" {
		t.Errorf("sent %v, want the final one last", sent)
	}
}

// A sync running when the app stops is cancelled, and its cursor saved.
func TestCloseSavesCursor(t *testing.T) {
	s := newTestServer(t)
	f := withLichess(s, &fakeLichess{games: fakeGames(5), block: make(chan struct{})})
	do(s, "POST", "/api/players", `{"site":"lichess","name":"Z_sl"}`, jsonHdr)
	<-f.block
	s.sync.Close()
	p, err := s.store.Player(store.Lichess, "Z_sl")
	if err != nil || p.Cursor != f.games[0].CreatedAt || p.Games != 1 {
		t.Errorf("after closing: %+v %v", p, err)
	}
	if st, _ := s.sync.State(store.Lichess, "Z_sl"); st.State != syncer.StateCancelled {
		t.Errorf("state: %+v", st)
	}
}

// pollTestServer is a server with Z_sl (Lichess, Auto on) and a fake Lichess, polling every 30 ms.
func pollTestServer(t *testing.T) (*Server, *fakeLichess) {
	t.Helper()
	s := newTestServer(t)
	s.autoEvery = 30 * time.Millisecond
	f := withLichess(s, &fakeLichess{games: fakeGames(2)})
	if err := s.store.AddPlayer(store.Player{Site: store.Lichess, Name: "Z_sl", Auto: true}); err != nil {
		t.Fatal(err)
	}
	return s, f
}

// allStacks is every goroutine's stack, whole.
func allStacks() string {
	for size := 1 << 20; ; size *= 2 {
		buf := make([]byte, size)
		if n := runtime.Stack(buf, true); n < size {
			return string(buf[:n])
		}
	}
}

func (f *fakeLichess) streams() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.opts)
}

// waitFor polls cond for up to 5 s.
func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); !cond(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("timed out waiting for %s", what)
		}
	}
}

// With Auto on, the app syncs a Lichess player at its start and then on every tick, quietly (auto: true on the
// state); a game that turns up meanwhile is added and said so; Chess.com's players aren't polled; Auto off, or the
// server closing, stops the ticks.
func TestAutoSyncPolls(t *testing.T) {
	s, f := pollTestServer(t)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	if err := s.StartAutoSync(); err != nil {
		t.Fatal(err)
	}
	if m := readSync(t, c, "done"); m["added"] != 2.0 || m["auto"] != nil {
		t.Fatalf("the start's sync is not quiet: %v", m)
	}

	// the ticks: more streams, each marked auto, nothing added
	waitFor(t, "two polls", func() bool { return f.streams() >= 3 })
	f.mu.Lock()
	f.games = append(f.games, fakeGames(3)[2])
	f.mu.Unlock()
	var m map[string]any
	for m = readSync(t, c, "done"); m["added"] != 1.0; m = readSync(t, c, "done") {
		if m["auto"] != true || m["added"] != 0.0 {
			t.Fatalf("a poll: %v", m)
		}
	}
	if m["auto"] != true || m["name"] != "Z_sl" {
		t.Errorf("the poll that found a game: %v", m)
	}
	if p, _ := s.store.Player(store.Lichess, "z_sl"); p.Games != 3 {
		t.Errorf("player: %+v", p)
	}
	if w := do(s, "GET", "/api/players", "", nil); !strings.Contains(w.Body.String(), `"auto":true`) {
		t.Errorf("players: %s", w.Body)
	}

	// Chess.com isn't polled
	s.store.AddPlayer(store.Player{Site: store.ChessCom, Name: "eric", Auto: true})
	n := f.streams()
	waitFor(t, "more polls", func() bool { return f.streams() >= n+3 })
	if _, ok := s.sync.State(store.ChessCom, "eric"); ok {
		t.Error("a Chess.com player was polled")
	}

	// Auto off: no more streams once the one running has ended
	w := do(s, "PATCH", "/api/players/lichess/Z_sl", `{"auto":false}`, jsonHdr)
	if w.Code != http.StatusOK {
		t.Fatalf("patch: %d %s", w.Code, w.Body)
	}
	waitFor(t, "the poll to settle", func() bool {
		st, _ := s.sync.State(store.Lichess, "Z_sl")
		return st.Final()
	})
	n = f.streams()
	time.Sleep(150 * time.Millisecond)
	if f.streams() != n {
		t.Errorf("streams after Auto off: %d, was %d", f.streams(), n)
	}

	// and on again, from the next tick
	do(s, "PATCH", "/api/players/lichess/Z_sl", `{"auto":true}`, jsonHdr)
	waitFor(t, "a poll after Auto on", func() bool { return f.streams() > n })
}

// Close ends the poll: no tick after it, and its goroutine is gone.
func TestAutoSyncStopsOnClose(t *testing.T) {
	s, f := pollTestServer(t)
	if err := s.StartAutoSync(); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "polls", func() bool { return f.streams() >= 3 })
	done := make(chan struct{})
	go func() { s.stopPoll(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the poll didn't stop")
	}
	s.sync.Close() // (as Close does next) the syncs in flight end
	n := f.streams()
	time.Sleep(150 * time.Millisecond)
	if f.streams() != n {
		t.Errorf("streams after the poll stopped: %d, was %d", f.streams(), n)
	}
	if n := strings.Count(allStacks(), "(*Server).pollAuto"); n != 0 {
		t.Errorf("%d pollAuto goroutines still there", n)
	}
}

// The tick doesn't start before StartAutoSync, and a second StartAutoSync doesn't start a second ticker.
func TestAutoSyncTicksOnce(t *testing.T) {
	s, f := pollTestServer(t)
	time.Sleep(100 * time.Millisecond)
	if f.streams() != 0 {
		t.Fatalf("a poll before StartAutoSync: %d", f.streams())
	}
	for range 2 {
		if err := s.StartAutoSync(); err != nil {
			t.Fatal(err)
		}
	}
	// (the other tests' servers are closed, so theirs are gone: Close waits for the poll; a goroutine only just
	// started may not show yet)
	got := 0
	for end := time.Now().Add(2 * time.Second); got == 0 && time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		got = strings.Count(allStacks(), "(*Server).pollAuto")
	}
	time.Sleep(50 * time.Millisecond)
	if got = strings.Count(allStacks(), "(*Server).pollAuto"); got != 1 {
		t.Errorf("%d pollAuto goroutines", got)
	}
}
