package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/explorer"
	"ericscastle/internal/lichess"
	"ericscastle/internal/store"
)

// fakeLive is a Lichess for the Live part: /api/account/playing answers the games in progress, /api/stream/event
// stays open (a keep-alive every 100 ms) and writes the lines sent on events ("__close__" ends it). It also serves
// the Board API: /api/board/game/stream/{id} stays open, writing the lines pushed for that game ("__close__" ends
// it), the actions record what they were sent and answer from actionAnswers, and /api/games/export/_ids answers
// from exports. playingCodes and streamCodes are the statuses of the next answers (0: the normal one), for 429s
// and 401s.
type fakeLive struct {
	mu           sync.Mutex
	playing      []lichess.EventGame
	playingCodes []int
	streamCodes  []int
	events       chan string
	auth         []string
	paths        []string

	boardLines    map[string]chan string
	actions       []fakeAction
	actionAnswers []fakeAnswer
	exports       []string
	gameInfos     map[string]string // /game/export/{id} answers (JSON), by id

	// the lobby (challenge_test.go): GET /api/challenge's lists, the held seek's stream, the challenges made
	challengesIn    []lichess.Challenge
	challengesOut   []lichess.Challenge
	challengesCodes []int
	seekForms       []url.Values
	seekLines       chan string
	seekAnswers     []fakeAnswer
	lobbyActions    []fakeLobbyAction
	lobbyAnswers    []fakeAnswer
	challengeLines  map[string]chan string
	madeChallenges  []string
	openAns         []fakeAnswer
	heldCloses      int
}

type fakeAction struct {
	method, path, query string
}

type fakeAnswer struct {
	code int
	body string
}

func (f *fakeLive) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if id, ok := strings.CutPrefix(r.URL.Path, "/game/export/"); ok {
		f.mu.Lock()
		f.paths = append(f.paths, r.URL.Path)
		body := f.gameInfos[id]
		f.mu.Unlock()
		if body == "" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(body))
		return
	}
	if id, ok := strings.CutPrefix(r.URL.Path, "/api/board/game/stream/"); ok {
		f.boardStream(w, r, id)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/api/board/game/") {
		f.boardAction(w, r)
		return
	}
	if r.URL.Path == "/api/board/seek" {
		f.seek(w, r)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/api/challenge") {
		f.lobby(w, r)
		return
	}
	f.mu.Lock()
	f.auth = append(f.auth, r.Header.Get("Authorization"))
	f.paths = append(f.paths, r.URL.Path)
	var code int
	switch r.URL.Path {
	case "/api/account/playing":
		if len(f.playingCodes) > 0 {
			code, f.playingCodes = f.playingCodes[0], f.playingCodes[1:]
		}
	case "/api/stream/event":
		if len(f.streamCodes) > 0 {
			code, f.streamCodes = f.streamCodes[0], f.streamCodes[1:]
		}
	case "/api/token":
		f.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
		return
	case "/api/games/export/_ids":
		var body string
		if len(f.exports) > 0 {
			body, f.exports = f.exports[0], f.exports[1:]
		}
		f.mu.Unlock()
		w.Header().Set("Content-Type", "application/x-ndjson")
		w.Write([]byte(body))
		return
	}
	playing := slices.Clone(f.playing)
	f.mu.Unlock()
	if code != 0 {
		w.WriteHeader(code)
		return
	}
	if r.URL.Path == "/api/account/playing" {
		now := make([]map[string]any, len(playing))
		for i, g := range playing {
			now[i] = wireGame(g, false) // Lichess leaves compat out here
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"nowPlaying": now, "nbMyTurn": 0})
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.WriteHeader(http.StatusOK)
	for _, g := range playing { // what's going on already: Lichess sends it as the stream opens
		b, _ := json.Marshal(map[string]any{"type": "gameStart", "game": wireGame(g, true)})
		w.Write(append(b, '\n'))
	}
	w.(http.Flusher).Flush()
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case line := <-f.events:
			if line == "__close__" {
				return
			}
			w.Write([]byte(line + "\n"))
			w.(http.Flusher).Flush()
		case <-tick.C:
			w.Write([]byte("\n")) // a keep-alive
			w.(http.Flusher).Flush()
		case <-r.Context().Done():
			return
		}
	}
}

// boardStream holds one game's stream open, writing the lines pushed for it.
func (f *fakeLive) boardStream(w http.ResponseWriter, r *http.Request, id string) {
	f.mu.Lock()
	f.auth = append(f.auth, r.Header.Get("Authorization"))
	f.paths = append(f.paths, r.URL.Path)
	if f.boardLines == nil {
		f.boardLines = map[string]chan string{}
	}
	lines := f.boardLines[id]
	if lines == nil {
		lines = make(chan string, 100)
		f.boardLines[id] = lines
	}
	f.mu.Unlock()
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.WriteHeader(http.StatusOK)
	w.(http.Flusher).Flush()
	for {
		select {
		case line := <-lines:
			if line == "__close__" {
				return
			}
			w.Write([]byte(line + "\n"))
			w.(http.Flusher).Flush()
		case <-r.Context().Done():
			return
		}
	}
}

// boardAction records an action and answers it.
func (f *fakeLive) boardAction(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	f.auth = append(f.auth, r.Header.Get("Authorization"))
	f.actions = append(f.actions, fakeAction{method: r.Method, path: r.URL.Path, query: r.URL.RawQuery})
	var a fakeAnswer
	if len(f.actionAnswers) > 0 {
		a, f.actionAnswers = f.actionAnswers[0], f.actionAnswers[1:]
	}
	f.mu.Unlock()
	if a.code == 0 {
		a = fakeAnswer{code: http.StatusOK, body: `{"ok":true}`}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(a.code)
	w.Write([]byte(a.body))
}

func (f *fakeLive) setPlaying(games ...lichess.EventGame) {
	f.mu.Lock()
	f.playing = games
	f.mu.Unlock()
}

func (f *fakeLive) setPlayingCodes(codes ...int) {
	f.mu.Lock()
	f.playingCodes = codes
	f.mu.Unlock()
}

func (f *fakeLive) count(path string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, p := range f.paths {
		if p == path {
			n++
		}
	}
	return n
}

func (f *fakeLive) send(t *testing.T, line string) {
	t.Helper()
	select {
	case f.events <- line:
	case <-time.After(5 * time.Second):
		t.Fatal("the fake stream took no line")
	}
}

// pushBoard sends a line on game id's stream (held open until "__close__").
func (f *fakeLive) pushBoard(t *testing.T, id, line string) {
	t.Helper()
	f.mu.Lock()
	if f.boardLines == nil {
		f.boardLines = map[string]chan string{}
	}
	lines := f.boardLines[id]
	if lines == nil {
		lines = make(chan string, 100)
		f.boardLines[id] = lines
	}
	f.mu.Unlock()
	select {
	case lines <- line:
	case <-time.After(5 * time.Second):
		t.Fatal("the fake game stream took no line")
	}
}

// answerAction queues the next answers of the action routes (200 {"ok":true} when none is queued).
func (f *fakeLive) answerAction(answers ...fakeAnswer) {
	f.mu.Lock()
	f.actionAnswers = append(f.actionAnswers, answers...)
	f.mu.Unlock()
}

// answerExport queues the next answers of the id export, in order.
func (f *fakeLive) answerExport(bodies ...string) {
	f.mu.Lock()
	f.exports = append(f.exports, bodies...)
	f.mu.Unlock()
}

// took returns the actions asked so far.
func (f *fakeLive) took() []fakeAction {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.actions)
}

// waits records the back-offs the stream asked for, in order.
type waits struct {
	mu   sync.Mutex
	list []time.Duration
}

func (w *waits) add(d time.Duration) {
	w.mu.Lock()
	w.list = append(w.list, d)
	w.mu.Unlock()
}

func (w *waits) has(d time.Duration) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return slices.Contains(w.list, d)
}

// startsWithWithMin waits for the list to have at least the prefix ds.
func (w *waits) startsWithWithMin(ds ...time.Duration) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.list) < len(ds) {
		return false
	}
	for i, d := range ds {
		if w.list[i] != d {
			return false
		}
	}
	return true
}

// eventGame is one game going on: White, blitz, against Rival.
func eventGame(id string) lichess.EventGame {
	return lichess.EventGame{
		GameID: id, FullID: id + "abcd", Color: "white", Speed: "blitz", Perf: "blitz", Rated: true,
		Source: "friend", Variant: "standard", Compat: lichess.EventCompat{Board: true},
		Opponent: lichess.EventOpponent{ID: "rival", Username: "Rival", Rating: 1800},
		Status:   lichess.EventStatus{ID: 20, Name: "started"},
	}
}

func gameLine(t *testing.T, typ string, g lichess.EventGame) string {
	t.Helper()
	b, err := json.Marshal(map[string]any{"type": typ, "game": wireGame(g, true)})
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// wireGame is g as Lichess writes it (TestEventRealShape has a real line): the variant an object, the computer's
// opponent id null, and compat only where Lichess sends it (the event stream, not /api/account/playing).
func wireGame(g lichess.EventGame, compat bool) map[string]any {
	b, err := json.Marshal(g)
	if err != nil {
		panic(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		panic(err)
	}
	m["variant"] = map[string]any{"key": string(g.Variant), "name": string(g.Variant)}
	if g.Opponent.AI > 0 {
		m["opponent"] = map[string]any{"id": nil, "username": g.Opponent.Username, "ai": g.Opponent.AI}
	}
	if !compat {
		delete(m, "compat")
	}
	return m
}

// signedIn starts the Live part against f, with a fake clock (back-offs recorded, not waited).
func signedIn(t *testing.T, f *fakeLive) (*Server, *waits) {
	t.Helper()
	return signedInOn(t, newTestServer(t), f)
}

// signedInOn is signedIn on an existing server (one with the engine, say).
func signedInOn(t *testing.T, s *Server, f *fakeLive) (*Server, *waits) {
	t.Helper()
	hs := httptest.NewServer(f)
	t.Cleanup(hs.Close)
	t.Cleanup(hs.CloseClientConnections) // before hs.Close (last registered, first run): the stream's handler ends
	s.UseSites(Sites{Lichess: hs.URL})
	if err := s.store.SetAuth(store.Auth{ID: "z_sl", Username: "Z_sl", Token: "tok"}); err != nil {
		t.Fatal(err)
	}
	w := &waits{}
	s.live.wait = func(ctx context.Context, d time.Duration) error { w.add(d); return nil }
	s.live.clockWait = func(ctx context.Context, d time.Duration) error { return nil }
	s.boards.wait = func(ctx context.Context, d time.Duration) error { return nil }
	s.sendAccount()
	return s, w
}

// lockWith puts games in the in-progress set directly (the stream's own path, without a stream), for the lock's
// tests.
func lockWith(t *testing.T, s *Server, games ...lichess.EventGame) {
	t.Helper()
	s.live.mu.Lock()
	gen := s.live.gen
	s.live.mu.Unlock()
	s.live.replace(gen, games)
}

func TestLiveSignInStartsTheStream(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	until(t, "the event stream", func() bool { return f.count("/api/stream/event") > 0 && f.count("/api/account/playing") > 0 })
	f.mu.Lock()
	auth := slices.Clone(f.auth)
	f.mu.Unlock()
	if len(auth) == 0 || auth[0] != "Bearer tok" {
		t.Errorf("the stream carried %v, want the bearer token", auth)
	}
	until(t, "connected", func() bool { return s.live.view().Stream == "connected" })
}

func TestLiveGameStartAndFinish(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	until(t, "the stream", func() bool { return s.live.view().Stream == "connected" })
	f.send(t, gameLine(t, "gameStart", eventGame("qf9BRm9Q")))
	until(t, "locked", func() bool { return s.live.view().Locked })
	if err := s.fairPlay(); err == nil {
		t.Error("a game in progress doesn't lock")
	}
	f.send(t, gameLine(t, "gameFinish", eventGame("qf9BRm9Q")))
	until(t, "unlocked", func() bool { return !s.live.view().Locked })
	if err := s.fairPlay(); err != nil {
		t.Errorf("after the game: %v", err)
	}
}

// A variant's game is a website game, though Lichess marks it board-compatible; one from a position is the app's.
func TestLiveVariantGameNotBoard(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	until(t, "the stream", func() bool { return s.live.view().Stream == "connected" })
	atomic, pos := eventGame("atomic12"), eventGame("frompos1")
	atomic.Variant, pos.Variant = "atomic", "fromPosition"
	f.send(t, gameLine(t, "gameStart", atomic))
	f.send(t, gameLine(t, "gameStart", pos))
	until(t, "both games", func() bool { return len(s.live.view().Games) == 2 })
	for _, g := range s.live.view().Games {
		if want := g.ID == "frompos1"; g.Board != want {
			t.Errorf("%s: board %v, want %v", g.ID, g.Board, want)
		}
	}
}

// A website game's clock comes from its export (once, when it enters the set), and is broadcast with the game.
func TestLiveWebsiteGameClock(t *testing.T) {
	f := &fakeLive{events: make(chan string), gameInfos: map[string]string{
		"bullet12": `{"clock":{"initial":300,"increment":2}}`,
		"corr0001": `{"daysPerTurn":3}`,
	}}
	s, _ := signedIn(t, f)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	f.send(t, gameLine(t, "gameStart", bulletGame("bullet12")))
	var m wsMsg
	for m = read(t, c, "fairplay"); len(m.Games) == 0 || m.Games[0].Clock != "5+2"; m = read(t, c, "fairplay") {
	}
	if m.Games[0].Days != 0 {
		t.Errorf("a real-time game has %d days per turn", m.Games[0].Days)
	}
	corr := corrGame("corr0001")
	corr.Compat.Board = false
	f.send(t, gameLine(t, "gameStart", corr))
	for m = read(t, c, "fairplay"); len(m.Games) < 2 || m.Games[1].Days != 3; m = read(t, c, "fairplay") {
	}
	if m.Games[1].Clock != "" {
		t.Errorf("a correspondence game has clock %q", m.Games[1].Clock)
	}
	// once per id, even when it is sent again
	f.send(t, gameLine(t, "gameStart", bulletGame("bullet12")))
	time.Sleep(100 * time.Millisecond)
	if n := f.count("/game/export/bullet12"); n != 1 {
		t.Errorf("asked for the clock %d times, want 1", n)
	}
}

// A streamed game's clock is its gameFull's (milliseconds there), and it isn't asked for.
func TestLiveStreamedGameClock(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	f.send(t, gameLine(t, "gameStart", eventGame("qf9BRm9Q")))
	f.pushBoard(t, "qf9BRm9Q", started(t, "qf9BRm9Q"))
	var m wsMsg
	for m = read(t, c, "fairplay"); len(m.Games) == 0 || m.Games[0].Clock != "3+0"; m = read(t, c, "fairplay") {
	}
	if n := f.count("/game/export/qf9BRm9Q"); n != 0 {
		t.Errorf("asked for a streamed game's clock %d times, want 0", n)
	}
}

func TestLivePlayingResyncs(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	f.setPlaying(eventGame("qf9BRm9Q"))
	s, _ := signedIn(t, f)
	until(t, "locked", func() bool { return s.live.view().Locked })
	f.setPlaying() // it ended while the app wasn't listening
	f.send(t, "__close__")
	until(t, "unlocked after the resync", func() bool { return !s.live.view().Locked })
}

// A dropped stream keeps the set, and reconnects with a growing back-off (1 s, 2 s, 4 s), until Lichess answers.
func TestLiveKeepsTheSetAndBacksOff(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	f.setPlaying(eventGame("qf9BRm9Q"))
	s, w := signedIn(t, f)
	until(t, "locked", func() bool { return s.live.view().Locked })
	f.setPlayingCodes(500, 500, 500)
	f.send(t, "__close__")
	until(t, "the back-off", func() bool { return w.startsWithWithMin(time.Second, 2*time.Second, 4*time.Second) })
	if !s.live.view().Locked {
		t.Error("the set was dropped while the stream was down")
	}
	f.setPlayingCodes()
	f.setPlaying()
	until(t, "the stream again", func() bool { return s.live.view().Stream == "connected" })
	f.send(t, "__close__")
	until(t, "unlocked", func() bool { return !s.live.view().Locked })
}

func TestLive429WaitsAMinute(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	f.setPlayingCodes(http.StatusTooManyRequests)
	s, w := signedIn(t, f)
	until(t, "a minute's wait", func() bool { return w.has(time.Minute) })
	until(t, "the stream after it", func() bool { return s.live.view().Stream == "connected" })
}

func TestLive401MarksInvalid(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	f.setPlayingCodes(http.StatusUnauthorized)
	s, _ := signedIn(t, f)
	until(t, "the token marked invalid", func() bool {
		a, ok, _ := s.store.Auth()
		v := s.live.view()
		return ok && a.Invalid && !v.Locked && v.Stream == "off"
	})
	if v := s.live.view(); v.Locked || v.Stream != "off" || len(v.Games) != 0 {
		t.Errorf("after a 401: %+v, want off and empty", v)
	}
	if tok := s.lichessToken(); tok != "" {
		t.Errorf("a later client still gets the refused token: %q", tok)
	}
}

func TestLiveSignOutClears(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	f.setPlaying(eventGame("qf9BRm9Q"))
	s, _ := signedIn(t, f)
	until(t, "locked", func() bool { return s.live.view().Locked })
	if w := do(s, "DELETE", "/api/lichess/account", "", nil); w.Code != http.StatusNoContent {
		t.Fatalf("sign out: %d %s", w.Code, w.Body)
	}
	if v := s.live.view(); v.Locked || v.Stream != "off" || len(v.Games) != 0 {
		t.Errorf("after signing out: %+v, want off and empty", v)
	}
}

// Every change is broadcast, and a new connection gets the state as it is.
func TestLiveBroadcastAndNewConnection(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	c, hs := dialWS(t, s)
	read(t, c, "hello")
	if m := read(t, c, "fairplay"); m.Locked || m.Stream == "off" || len(m.Games) != 0 {
		t.Errorf("at first: %+v", m)
	}
	f.send(t, gameLine(t, "gameStart", eventGame("qf9BRm9Q")))
	var m wsMsg
	for m = read(t, c, "fairplay"); !m.Locked; m = read(t, c, "fairplay") {
	}
	if len(m.Games) != 1 {
		t.Fatalf("locked message: %+v", m)
	}
	g := m.Games[0]
	if g.ID != "qf9BRm9Q" || g.URL != "https://lichess.org/qf9BRm9Qabcd" || g.Speed != "blitz" || g.Perf != "blitz" || !g.Rated ||
		g.Opponent != "Rival" || g.OpponentRating != 1800 || g.Color != "white" || !g.Board {
		t.Errorf("game = %+v", g)
	}
	// the API has the same
	var v fairplayView
	if err := json.NewDecoder(do(s, "GET", "/api/fairplay", "", nil).Body).Decode(&v); err != nil || !v.Locked || len(v.Games) != 1 || v.Stream != "connected" {
		t.Errorf("GET /api/fairplay: %+v %v", v, err)
	}
	// a window opened now
	b := dialURL(t, hs)
	read(t, b, "hello")
	if m := read(t, b, "fairplay"); !m.Locked || len(m.Games) != 1 || m.Games[0].ID != "qf9BRm9Q" {
		t.Errorf("a new connection got %+v", m)
	}
}

// The lock refuses the explorer (both ways), hints and the bot's move, and live analysis; other routes work.
func TestFairPlayRefusals(t *testing.T) {
	s := newTestServer(t)
	lockWith(t, s, eventGame("qf9BRm9Q"))
	want := "Your Lichess game against Rival is in progress: the engine, hints, the explorer and the book are off until it ends."

	for _, c := range []struct {
		method, url, body string
	}{
		{"GET", "/api/explorer?db=masters&fen=rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR%20w%20KQkq%20-%200%201", ""},
		{"POST", "/api/play/hint", `{"start":"","moves":["e2e4"]}`},
		{"POST", "/api/play/bot-move", `{"start":"","moves":["e2e4"],"elo":1800}`},
	} {
		w := do(s, c.method, c.url, c.body, jsonHdr)
		if w.Code != http.StatusForbidden || errorOf(t, w.Body) != want {
			t.Errorf("%s %s: %d %s, want 403 %q", c.method, c.url, w.Code, w.Body, want)
		}
	}
	// the search's explorer path is refused too (a top search): it is the same check
	if _, err := s.searchExplorer(context.Background(), explorerQuery()); err == nil || s.say(err) != want {
		t.Errorf("searchExplorer: %v", err)
	}

	// live.start: live.stopped with reason fairplay and the sentence
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	send(t, c, map[string]any{"t": "live.start", "fen": afterE4})
	if m := read(t, c, "live.stopped"); m.Reason != "fairplay" || m.Error != want || m.FEN != afterE4 {
		t.Errorf("live.stopped = %+v", m)
	}

	// what isn't refused still works
	for _, u := range []string{"/api/openings?fen=rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR%20w%20KQkq%20-%200%201", "/api/library", "/api/analysis/queue"} {
		if w := do(s, "GET", u, "", nil); w.Code != http.StatusOK {
			t.Errorf("%s while locked: %d %s", u, w.Code, w.Body)
		}
	}
}

// A correspondence game locks as a real-time one does, however long it lasts, whether the app or the website plays
// it, and the lock goes only when the game leaves the set.
func TestFairPlayCorrespondenceLocks(t *testing.T) {
	s := newTestServer(t)
	web := corrGame("corrWeb1")
	web.Compat.Board = false
	for _, g := range []lichess.EventGame{corrGame("corrApp1"), web} {
		lockWith(t, s, g)
		if !s.live.view().Locked {
			t.Errorf("%s (board %v): not locked", g.GameID, g.Compat.Board)
		}
		if w := do(s, "POST", "/api/play/hint", `{"start":"","moves":["e2e4"]}`, jsonHdr); w.Code != http.StatusForbidden {
			t.Errorf("%s: a hint was %d %s, want 403", g.GameID, w.Code, w.Body)
		}
	}
	lockWith(t, s)
	if s.live.view().Locked {
		t.Error("still locked with no game")
	}
}

// explorerQuery is a valid explorer request for searchExplorer.
func explorerQuery() explorer.Query {
	return explorer.Query{DB: "masters", FEN: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", Moves: 12, TopGames: 15}
}

// A live analysis running is stopped when the lock engages, with reason fairplay.
func TestFairPlayStopsLiveAnalysis(t *testing.T) {
	s := newEngineServer(t)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	send(t, c, map[string]any{"t": "live.start", "fen": afterE4, "multipv": 1})
	read(t, c, "live.info")
	lockWith(t, s, eventGame("qf9BRm9Q"))
	if m := read(t, c, "live.stopped"); m.Reason != "fairplay" || m.FEN != afterE4 || m.Error == "" {
		t.Errorf("live.stopped = %+v", m)
	}
}

// The analysis queue waits while a Lichess game is in progress (its state says why), then goes on.
func TestFairPlayHoldsTheQueue(t *testing.T) {
	s := newEngineServer(t)
	autoOff(t, s)
	id := importOne(t, s, longGame)
	lockWith(t, s, eventGame("qf9BRm9Q"))
	if w := do(s, "POST", "/api/games/"+id+"/analyse", `{"preset":"quick"}`, jsonHdr); w.Code != http.StatusAccepted {
		t.Fatalf("analyse while locked: %d %s", w.Code, w.Body)
	}
	until(t, "the queue paused", func() bool { return s.queue.State().Paused == "fairplay" })
	if an := gameOf(t, s, id).Analysis; an != nil {
		t.Fatal("a game was analysed during the lock")
	}
	lockWith(t, s) // the Lichess game ended
	until(t, "the analysis done", func() bool { return gameOf(t, s, id).Analysis != nil })
	if p := s.queue.State().Paused; p != "" {
		t.Errorf("the queue is still paused: %q", p)
	}
}

// A bot move refused by the lock never holds the gate: the game can go on after it.
func TestFairPlayBotMoveDoesNotWedge(t *testing.T) {
	s := newEngineServer(t)
	lockWith(t, s, eventGame("qf9BRm9Q"))
	if n := gateCount(s); n != 1 {
		t.Fatalf("gate held %d times, want 1", n)
	}
	if w := do(s, "POST", "/api/play/bot-move", `{"start":"","moves":[],"elo":1800}`, jsonHdr); w.Code != http.StatusForbidden {
		t.Fatalf("bot move while locked: %d %s", w.Code, w.Body)
	}
	if n := gateCount(s); n != 1 {
		t.Errorf("the refused bot move left the gate at %d, want 1", n)
	}
	lockWith(t, s) // unlocked
	if n := gateCount(s); n != 0 {
		t.Fatalf("gate after unlock: %d, want 0", n)
	}
	if w := do(s, "POST", "/api/play/bot-move", `{"start":"","moves":[],"elo":1800}`, jsonHdr); w.Code != http.StatusOK {
		t.Errorf("bot move after unlock: %d %s", w.Code, w.Body)
	}
	if n := gateCount(s); n != 0 {
		t.Errorf("gate after the bot moved: %d, want 0", n)
	}
}

func gateCount(s *Server) int {
	s.bot.mu.Lock()
	defer s.bot.mu.Unlock()
	return s.bot.n
}

// /api/account/playing says nothing of compat: a resync keeps what the game's gameStart said, so a game played in the
// app stays playable (and streamed) across a reconnect.
func TestReplaceKeepsCompat(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	f.setPlaying(eventGame("qf9BRm9Q"))
	s, _ := signedIn(t, f)
	until(t, "the game streamed", func() bool { return s.boards.playing("qf9BRm9Q") })
	s.live.mu.Lock()
	gen := s.live.gen
	s.live.mu.Unlock()
	bare := eventGame("qf9BRm9Q")
	bare.Compat = lichess.EventCompat{}
	s.live.replace(gen, []lichess.EventGame{bare})
	if v := s.live.view(); len(v.Games) != 1 || !v.Games[0].Board {
		t.Errorf("after a resync: %+v", v.Games)
	}
}
