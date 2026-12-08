package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/lichess"
)

// The live games (M6 Step 4a) against fakeLive: the game streams, the view, the actions and the saving.

// livePGN is a finished game's PGN, as Lichess exports it.
const livePGN = `[Event "Live"]
[Site "https://lichess.org/qf9BRm9Q"]
[White "Z_sl"]
[Black "Rival"]
[Result "1-0"]

1. e4 e5 1-0
`

// boardWait records the waits, and lets the ten-minute drop wait until the test ends (so a finished game stays in
// the view to be checked); back-off, grace and the export's waits go at once.
func boardWait(w *waits) func(context.Context, time.Duration) error {
	return func(ctx context.Context, d time.Duration) error {
		w.add(d)
		if d >= finishedKeep {
			<-ctx.Done()
			return ctx.Err()
		}
		return nil
	}
}

// bulletGame is a game the Board API can't play: no game stream is opened for it.
func bulletGame(id string) lichess.EventGame {
	g := eventGame(id)
	g.Speed, g.Perf, g.Compat.Board = "bullet", "bullet", false
	return g
}

// corrGame is a correspondence game, streamed after every real-time one.
func corrGame(id string) lichess.EventGame {
	g := eventGame(id)
	g.Speed, g.Perf = "correspondence", "correspondence"
	return g
}

// fullLine is a game stream's gameFull, with state.
func fullLine(t *testing.T, id string, state map[string]any) string {
	t.Helper()
	b, err := json.Marshal(map[string]any{
		"type": "gameFull", "id": id, "variant": map[string]any{"key": "standard"}, "speed": "blitz",
		"perf": map[string]any{"name": "Blitz"}, "rated": true, "createdAt": 1,
		"white":      map[string]any{"id": "z_sl", "name": "Z_sl", "title": "FM", "rating": 1900},
		"black":      map[string]any{"id": "rival", "name": "Rival", "rating": 1800},
		"initialFen": "startpos", "clock": map[string]any{"initial": 180000, "increment": 2}, "state": state,
	})
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// stateLine is a game stream's gameState; extra adds offers and the like.
func stateLine(t *testing.T, moves, status string, extra map[string]any) string {
	t.Helper()
	st := map[string]any{"type": "gameState", "moves": moves, "wtime": 179000, "btime": 178000, "winc": 2, "binc": 2, "status": status}
	for k, v := range extra {
		st[k] = v
	}
	b, err := json.Marshal(st)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// started is a gameFull of a game just started.
func started(t *testing.T, id string) string {
	return fullLine(t, id, map[string]any{"type": "gameState", "moves": "", "wtime": 180000, "btime": 180000, "winc": 2, "binc": 2, "status": "started"})
}

// recordLine is one game of the id export.
func recordLine(t *testing.T, id, pgn string) string {
	t.Helper()
	b, err := json.Marshal(map[string]any{"id": id, "createdAt": 1, "variant": "standard", "rated": true, "status": "resign", "winner": "white", "pgn": pgn})
	if err != nil {
		t.Fatal(err)
	}
	return string(b) + "\n"
}

// boardStreams are the game ids a stream was asked for.
func (f *fakeLive) boardStreams() map[string]bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := map[string]bool{}
	for _, p := range f.paths {
		if id, ok := strings.CutPrefix(p, "/api/board/game/stream/"); ok {
			out[id] = true
		}
	}
	return out
}

func viewOf(t *testing.T, s *Server, id string) (boardView, bool) {
	t.Helper()
	for _, v := range s.boards.views() {
		if v.ID == id {
			return v, true
		}
	}
	return boardView{}, false
}

// savingOf is whether id is being saved, or was.
func savingOf(s *Server, id string) bool {
	s.boards.mu.Lock()
	defer s.boards.mu.Unlock()
	return s.boards.saving[id]
}

// A board-playable game opens a game stream; a bullet game doesn't.
func TestBoardsOnlyBoardGames(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	until(t, "the event stream", func() bool { return s.live.view().Stream == "connected" })
	f.send(t, gameLine(t, "gameStart", eventGame("qf9BRm9Q")))
	f.send(t, gameLine(t, "gameStart", bulletGame("bullet12")))
	until(t, "the board game's stream", func() bool { return f.boardStreams()["qf9BRm9Q"] })
	time.Sleep(100 * time.Millisecond) // a bullet stream would have been asked for too
	if f.boardStreams()["bullet12"] {
		t.Error("a bullet game got a game stream")
	}
}

// gameFull then gameState make the view, which every change broadcasts; the API gives the same.
func TestBoardsView(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	s.boards.wait = boardWait(&waits{})
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	f.send(t, gameLine(t, "gameStart", eventGame("qf9BRm9Q")))
	f.pushBoard(t, "qf9BRm9Q", started(t, "qf9BRm9Q"))
	var m wsMsg
	for m = read(t, c, "lgame"); m.Game == nil || m.Game.ID != "qf9BRm9Q" || m.Game.Clock == nil; m = read(t, c, "lgame") {
	}
	if m.Game.URL != "https://lichess.org/qf9BRm9Qabcd" || m.Game.Color != "white" || m.Game.Speed != "blitz" ||
		m.Game.White.Name != "Z_sl" || m.Game.Black.Name != "Rival" || m.Game.Clock == nil || m.Game.Clock.Initial != 180000 {
		t.Errorf("gameFull view = %+v", m.Game)
	}
	f.pushBoard(t, "qf9BRm9Q", stateLine(t, "e2e4 e7e5", "started", nil))
	for m = read(t, c, "lgame"); m.Game == nil || m.Game.Moves != "e2e4 e7e5"; m = read(t, c, "lgame") {
	}
	if m.Game.WTime != 179000 || m.Game.BTime != 178000 {
		t.Errorf("gameState view = %+v", m.Game)
	}
	// a window opened now gets it, and the API has it
	b := dialURL(t, mustHTTP(t, s))
	read(t, b, "hello")
	read(t, b, "fairplay")
	if m := read(t, b, "lgame"); m.Game == nil || m.Game.ID != "qf9BRm9Q" || m.Game.Moves != "e2e4 e7e5" {
		t.Errorf("a new connection got %+v", m)
	}
	var body struct {
		Games []boardView `json:"games"`
	}
	if err := json.NewDecoder(do(s, "GET", "/api/lichess/games", "", nil).Body).Decode(&body); err != nil || len(body.Games) != 1 || body.Games[0].Moves != "e2e4 e7e5" {
		t.Errorf("GET /api/lichess/games: %+v %v", body, err)
	}
}

// testClock is a clock the test moves.
type testClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *testClock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

// firstMoveOf is the view's first-move countdown once the game has the given moves (nil when it has none).
func firstMoveOf(t *testing.T, s *Server, id, moves string) *firstMoveView {
	t.Helper()
	until(t, "the state with moves "+moves, func() bool {
		v, ok := viewOf(t, s, id)
		return ok && v.Moves == moves && v.Clock != nil
	})
	v, _ := viewOf(t, s, id)
	return v.FirstMove
}

// Lichess's expiration becomes the view's first-move countdown: the time left as of the state, and the whole time,
// until both sides have moved.
func TestBoardsFirstMoveFromLichess(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	s.boards.wait = boardWait(&waits{})
	f.send(t, gameLine(t, "gameStart", eventGame("qf9BRm9Q")))
	f.pushBoard(t, "qf9BRm9Q", fullLine(t, "qf9BRm9Q", map[string]any{"type": "gameState", "moves": "", "wtime": 180000, "btime": 180000,
		"winc": 2, "binc": 2, "status": "started", "expiration": map[string]any{"idleMillis": 4000, "millisToMove": 25000}}))
	if fm := firstMoveOf(t, s, "qf9BRm9Q", ""); fm == nil || fm.Left != 21000 || fm.Total != 25000 {
		t.Errorf("first state: %+v", fm)
	}
	// White has moved: Black's wait starts afresh
	f.pushBoard(t, "qf9BRm9Q", stateLine(t, "e2e4", "started", map[string]any{"expiration": map[string]any{"idleMillis": 100, "millisToMove": 25000}}))
	if fm := firstMoveOf(t, s, "qf9BRm9Q", "e2e4"); fm == nil || fm.Left != 24900 || fm.Total != 25000 {
		t.Errorf("after White's move: %+v", fm)
	}
	// Lichess sends none once both have moved; and one that is already past isn't negative
	f.pushBoard(t, "qf9BRm9Q", stateLine(t, "e2e4 e7e5", "started", nil))
	if fm := firstMoveOf(t, s, "qf9BRm9Q", "e2e4 e7e5"); fm != nil {
		t.Errorf("both have moved: %+v", fm)
	}
	// even if one did, it is ignored with two moves played, or for a game that has ended
	f.pushBoard(t, "qf9BRm9Q", stateLine(t, "e2e4 e7e5 g1f3", "started", map[string]any{"expiration": map[string]any{"idleMillis": 1, "millisToMove": 25000}}))
	if fm := firstMoveOf(t, s, "qf9BRm9Q", "e2e4 e7e5 g1f3"); fm != nil {
		t.Errorf("three moves with an expiration: %+v", fm)
	}
}

// Without Lichess's expiration, a real-time game against a person gets the speed's time, counted from the last
// move the app saw; one against the computer, or without a clock, gets none; nor does a game that has ended.
func TestBoardsFirstMoveFallback(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	s.boards.wait = boardWait(&waits{})
	clk := &testClock{t: time.Now()}
	s.boards.now = clk.Now
	f.send(t, gameLine(t, "gameStart", eventGame("qf9BRm9Q")))
	f.pushBoard(t, "qf9BRm9Q", started(t, "qf9BRm9Q"))
	if fm := firstMoveOf(t, s, "qf9BRm9Q", ""); fm == nil || fm.Left != 25000 || fm.Total != 25000 {
		t.Errorf("blitz, at the start: %+v", fm)
	}
	// 10 s on: the view is as of the state (Left) and the client takes Age off; a keep-alive-like opponentGone moves
	// Age, not the wait
	clk.add(10 * time.Second)
	f.pushBoard(t, "qf9BRm9Q", `{"type":"opponentGone","gone":false,"claimWinInSeconds":-1}`)
	until(t, "the opponentGone", func() bool { v, _ := viewOf(t, s, "qf9BRm9Q"); return v.Age == 0 && v.Stream == "connected" })
	if v, _ := viewOf(t, s, "qf9BRm9Q"); v.FirstMove == nil || v.FirstMove.Left != 15000 || v.FirstMove.Total != 25000 {
		t.Errorf("10 s into White's wait: %+v", v.FirstMove)
	}
	// White moves at 12 s (the same state again, as Lichess sends repeated ones, changes nothing); Black's wait begins
	clk.add(2 * time.Second)
	f.pushBoard(t, "qf9BRm9Q", stateLine(t, "e2e4", "started", nil))
	if fm := firstMoveOf(t, s, "qf9BRm9Q", "e2e4"); fm == nil || fm.Left != 25000 || fm.Total != 25000 {
		t.Errorf("after White's move: %+v", fm)
	}
	clk.add(7 * time.Second)
	f.pushBoard(t, "qf9BRm9Q", stateLine(t, "e2e4", "started", map[string]any{"wdraw": true}))
	until(t, "the repeated state", func() bool { v, _ := viewOf(t, s, "qf9BRm9Q"); return v.DrawOffer == "white" })
	if v, _ := viewOf(t, s, "qf9BRm9Q"); v.FirstMove == nil || v.FirstMove.Left != 18000 {
		t.Errorf("7 s into Black's wait: %+v", v.FirstMove)
	}
	f.pushBoard(t, "qf9BRm9Q", stateLine(t, "e2e4 e7e5", "started", nil))
	if fm := firstMoveOf(t, s, "qf9BRm9Q", "e2e4 e7e5"); fm != nil {
		t.Errorf("both have moved: %+v", fm)
	}

	// the table: each speed, and Chess960 half as long again
	for _, c := range []struct {
		speed, variant string
		ms             int64
	}{
		{"ultraBullet", "standard", 15000}, {"bullet", "standard", 20000}, {"blitz", "standard", 25000}, {"rapid", "standard", 30000},
		{"classical", "standard", 35000}, {"blitz", "chess960", 37000}, {"ultraBullet", "chess960", 22000}, {"correspondence", "standard", 0},
	} {
		if got := timeForFirstMove(c.speed, c.variant); got != c.ms {
			t.Errorf("timeForFirstMove(%s, %s) = %d, want %d", c.speed, c.variant, got, c.ms)
		}
	}
}

// No first-move countdown against the computer, or when the game has ended.
func TestBoardsFirstMoveNone(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	s.boards.wait = boardWait(&waits{})
	f.send(t, gameLine(t, "gameStart", eventGame("qf9BRm9Q")))
	ai := strings.Replace(started(t, "qf9BRm9Q"), `"black":{"id":"rival","name":"Rival","rating":1800}`, `"black":{"aiLevel":3}`, 1)
	if ai == started(t, "qf9BRm9Q") {
		t.Fatal("the fake game's black player isn't what the test replaces")
	}
	f.pushBoard(t, "qf9BRm9Q", ai)
	if fm := firstMoveOf(t, s, "qf9BRm9Q", ""); fm != nil {
		t.Errorf("against the computer: %+v", fm)
	}
	f.pushBoard(t, "qf9BRm9Q", stateLine(t, "e2e4", "aborted", nil))
	until(t, "the game over", func() bool { v, _ := viewOf(t, s, "qf9BRm9Q"); return v.Status == "aborted" })
	if v, _ := viewOf(t, s, "qf9BRm9Q"); v.FirstMove != nil {
		t.Errorf("an aborted game: %+v", v.FirstMove)
	}
}

// Draw and takeback offers map to their side, and opponentGone to the claim.
func TestBoardsOffersAndGone(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	s.boards.wait = boardWait(&waits{})
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	f.send(t, gameLine(t, "gameStart", eventGame("qf9BRm9Q")))
	f.pushBoard(t, "qf9BRm9Q", started(t, "qf9BRm9Q"))
	f.pushBoard(t, "qf9BRm9Q", stateLine(t, "e2e4", "started", map[string]any{"wdraw": true, "btakeback": true}))
	var m wsMsg
	for m = read(t, c, "lgame"); m.Game == nil || m.Game.DrawOffer != "white" || m.Game.TakebackOffer != "black"; m = read(t, c, "lgame") {
	}
	f.pushBoard(t, "qf9BRm9Q", `{"type":"opponentGone","gone":true,"claimWinInSeconds":10}`)
	for m = read(t, c, "lgame"); m.Game == nil || !m.Game.OpponentGone || m.Game.ClaimWinIn != 10; m = read(t, c, "lgame") {
	}
	if v, ok := viewOf(t, s, "qf9BRm9Q"); !ok || !v.OpponentGone || v.ClaimWinIn != 10 {
		t.Errorf("view = %+v %v", v, ok)
	}
	// 0 seconds means the win can be claimed now: it must not become -1 ("none")
	f.pushBoard(t, "qf9BRm9Q", `{"type":"opponentGone","gone":true,"claimWinInSeconds":0}`)
	for m = read(t, c, "lgame"); m.Game == nil || !m.Game.OpponentGone || m.Game.ClaimWinIn != 0; m = read(t, c, "lgame") {
	}
	if v, ok := viewOf(t, s, "qf9BRm9Q"); !ok || !v.OpponentGone || v.ClaimWinIn != 0 {
		t.Errorf("view with 0 seconds = %+v %v", v, ok)
	}
}

// A broken stream reconnects with a growing back-off, and its new gameFull replaces the state.
func TestBoardsReconnect(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	w := &waits{}
	s.boards.wait = boardWait(w)
	f.send(t, gameLine(t, "gameStart", eventGame("qf9BRm9Q")))
	f.pushBoard(t, "qf9BRm9Q", fullLine(t, "qf9BRm9Q", map[string]any{"moves": "e2e4", "status": "started", "wtime": 1, "btime": 1}))
	until(t, "the first state", func() bool { v, _ := viewOf(t, s, "qf9BRm9Q"); return v.Moves == "e2e4" })
	f.pushBoard(t, "qf9BRm9Q", "__close__")
	until(t, "the back-off", func() bool { return w.has(time.Second) })
	f.pushBoard(t, "qf9BRm9Q", fullLine(t, "qf9BRm9Q", map[string]any{"moves": "d2d4", "status": "started", "wtime": 2, "btime": 2}))
	until(t, "the reconnected state", func() bool { v, _ := viewOf(t, s, "qf9BRm9Q"); return v.Moves == "d2d4" })
}

// Each action reaches its Lichess route; a refusal is a 409 with Lichess's words, a 401 marks the sign-in invalid,
// an unknown game is a 404 and a bad move a 400 with nothing sent.
func TestBoardsActions(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	s.boards.wait = boardWait(&waits{})
	f.send(t, gameLine(t, "gameStart", eventGame("qf9BRm9Q")))
	f.pushBoard(t, "qf9BRm9Q", started(t, "qf9BRm9Q"))
	until(t, "the game", func() bool { return s.boards.playing("qf9BRm9Q") })

	steps := []struct {
		action, body, path string
	}{
		{"move", `{"uci":"e2e4"}`, "/api/board/game/qf9BRm9Q/move/e2e4"},
		{"move", `{"uci":"e7e5","draw":true}`, "/api/board/game/qf9BRm9Q/move/e7e5"},
		{"resign", "", "/api/board/game/qf9BRm9Q/resign"},
		{"abort", "", "/api/board/game/qf9BRm9Q/abort"},
		{"draw", `{"accept":true}`, "/api/board/game/qf9BRm9Q/draw/yes"},
		{"draw", `{"accept":false}`, "/api/board/game/qf9BRm9Q/draw/no"},
		{"takeback", `{"accept":true}`, "/api/board/game/qf9BRm9Q/takeback/yes"},
		{"claim-victory", "", "/api/board/game/qf9BRm9Q/claim-victory"},
		{"claim-draw", "", "/api/board/game/qf9BRm9Q/claim-draw"},
	}
	for i, st := range steps {
		if w := do(s, "POST", "/api/lichess/games/qf9BRm9Q/"+st.action, st.body, jsonHdr); w.Code != http.StatusNoContent {
			t.Fatalf("%s: %d %s", st.action, w.Code, w.Body)
		}
		acts := f.took()
		if len(acts) != i+1 {
			t.Fatalf("%s: %d actions", st.action, len(acts))
		}
		a := acts[i]
		if a.method != http.MethodPost || a.path != st.path {
			t.Errorf("asked %s %s, want POST %s", a.method, a.path, st.path)
		}
		if draw := strings.Contains(st.body, `"draw":true`); draw != strings.Contains(a.query, "offeringDraw=true") {
			t.Errorf("%s %s: query %q", st.action, st.body, a.query)
		}
	}

	// Lichess refuses
	f.answerAction(fakeAnswer{code: http.StatusBadRequest, body: `{"error":"Not your turn, or game already over"}`})
	if w := do(s, "POST", "/api/lichess/games/qf9BRm9Q/move", `{"uci":"e2e4"}`, jsonHdr); w.Code != http.StatusConflict ||
		!strings.Contains(errorOf(t, w.Body), "Lichess refused that: Not your turn, or game already over.") {
		t.Errorf("a refused move: %d %s", w.Code, w.Body)
	}

	// a bad move: 400, nothing sent
	before := len(f.took())
	if w := do(s, "POST", "/api/lichess/games/qf9BRm9Q/move", `{"uci":"e2e9"}`, jsonHdr); w.Code != http.StatusBadRequest {
		t.Errorf("a bad move: %d %s", w.Code, w.Body)
	}
	if after := len(f.took()); after != before {
		t.Errorf("a bad move sent %d requests", after-before)
	}

	// the token is refused
	f.answerAction(fakeAnswer{code: http.StatusUnauthorized})
	if w := do(s, "POST", "/api/lichess/games/qf9BRm9Q/resign", "", jsonHdr); w.Code != http.StatusUnauthorized {
		t.Errorf("a 401: %d %s", w.Code, w.Body)
	}
	until(t, "the sign-in invalid", func() bool { a, ok, _ := s.store.Auth(); return ok && a.Invalid })

	// an unknown game
	if w := do(s, "POST", "/api/lichess/games/noSuchGame/resign", "", jsonHdr); w.Code != http.StatusNotFound {
		t.Errorf("an unknown game: %d %s", w.Code, w.Body)
	}
}

// A finished game is saved once: the export is retried until Lichess gives it, the index gets it, and the view says
// so.
func TestBoardsSavesAFinishedGame(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	w := &waits{}
	s.boards.wait = boardWait(w)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	f.send(t, gameLine(t, "gameStart", eventGame("qf9BRm9Q")))
	f.pushBoard(t, "qf9BRm9Q", started(t, "qf9BRm9Q"))
	until(t, "the game", func() bool { return s.boards.playing("qf9BRm9Q") })
	// the export doesn't have it at first, then does
	f.answerExport("", recordLine(t, "qf9BRm9Q", livePGN))
	f.pushBoard(t, "qf9BRm9Q", stateLine(t, "e2e4 e7e5", "resign", map[string]any{"winner": "white"}))
	var m wsMsg
	for m = read(t, c, "lgame"); m.Game == nil || m.Game.Saved != "li-qf9BRm9Q"; m = read(t, c, "lgame") {
	}
	if m.Game.SaveError != "" {
		t.Errorf("saved with an error: %+v", m.Game)
	}
	if _, ok := s.index.Get("li-qf9BRm9Q"); !ok {
		t.Error("the saved game isn't in the index")
	}
	if !w.has(2 * time.Second) {
		t.Error("the export wasn't retried")
	}
	// a repeated final state saves nothing more
	f.pushBoard(t, "qf9BRm9Q", stateLine(t, "e2e4 e7e5", "resign", map[string]any{"winner": "white"}))
	time.Sleep(100 * time.Millisecond)
	if n := f.count("/api/games/export/_ids"); n != 2 {
		t.Errorf("exported %d times, want 2 (the empty and the game)", n)
	}
}

// A game that leaves the event stream is saved even if it was never streamed (a bullet game); an aborted one isn't.
func TestBoardsSavesRemovedGames(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	f.setPlaying(bulletGame("bullet12"), eventGame("qf9BRm9Q"))
	s, _ := signedIn(t, f)
	s.boards.wait = boardWait(&waits{})
	f.pushBoard(t, "qf9BRm9Q", started(t, "qf9BRm9Q"))
	f.pushBoard(t, "qf9BRm9Q", stateLine(t, "", "aborted", nil))
	until(t, "the aborted state", func() bool { v, _ := viewOf(t, s, "qf9BRm9Q"); return v.Status == "aborted" })
	f.answerExport(recordLine(t, "bullet12", livePGN))
	f.send(t, gameLine(t, "gameFinish", bulletGame("bullet12")))
	f.send(t, gameLine(t, "gameFinish", eventGame("qf9BRm9Q")))
	until(t, "the bullet game saved", func() bool { return savingOf(s, "bullet12") })
	until(t, "its game in the index", func() bool { _, ok := s.index.Get("li-bullet12"); return ok })
	if savingOf(s, "qf9BRm9Q") {
		t.Error("an aborted game was saved")
	}
	if n := f.count("/api/games/export/_ids"); n != 1 {
		t.Errorf("exported %d times, want 1 (the bullet game)", n)
	}
}

// A resync that no longer lists a game (it ended during a gap) saves it too.
func TestBoardsSavesAfterResync(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	f.setPlaying(eventGame("qf9BRm9Q"))
	s, _ := signedIn(t, f)
	s.boards.wait = boardWait(&waits{})
	f.pushBoard(t, "qf9BRm9Q", started(t, "qf9BRm9Q"))
	until(t, "the game", func() bool { return s.boards.playing("qf9BRm9Q") })
	f.answerExport(recordLine(t, "qf9BRm9Q", livePGN))
	f.setPlaying() // it ended while the app wasn't listening
	f.send(t, "__close__")
	until(t, "saved", func() bool { v, _ := viewOf(t, s, "qf9BRm9Q"); return v.Saved == "li-qf9BRm9Q" })
}

// Signing out cancels the streams, tells every window each game is gone, and saves nothing.
func TestBoardsSignOut(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	f.setPlaying(eventGame("qf9BRm9Q"))
	s, _ := signedIn(t, f)
	s.boards.wait = boardWait(&waits{})
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	f.pushBoard(t, "qf9BRm9Q", started(t, "qf9BRm9Q"))
	var m wsMsg
	for m = read(t, c, "lgame"); m.Game == nil || m.Game.ID != "qf9BRm9Q"; m = read(t, c, "lgame") {
	}
	if w := do(s, "DELETE", "/api/lichess/account", "", nil); w.Code != http.StatusNoContent {
		t.Fatalf("sign out: %d %s", w.Code, w.Body)
	}
	if m := read(t, c, "lgame.gone"); m.ID != "qf9BRm9Q" {
		t.Errorf("lgame.gone = %+v", m)
	}
	if n := len(s.boards.views()); n != 0 {
		t.Errorf("%d games after signing out, want 0", n)
	}
	if n := f.count("/api/games/export/_ids"); n != 0 {
		t.Errorf("exported %d times on sign-out, want 0", n)
	}
}

// lgame.saved says whether auto-analysis was queued, and who the opponent was as the saved PGN says it.
func TestBoardsSavedSaysAnalysingAndOpponent(t *testing.T) {
	for _, on := range []bool{true, false} {
		name := map[bool]string{true: "auto on", false: "auto off"}[on]
		t.Run(name, func(t *testing.T) {
			f := &fakeLive{events: make(chan string)}
			s, _ := signedInOn(t, newEngineServer(t), f)
			s.boards.wait = boardWait(&waits{})
			if !on {
				autoOff(t, s)
			}
			c, _ := dialWS(t, s)
			read(t, c, "hello")
			read(t, c, "fairplay")
			f.send(t, gameLine(t, "gameStart", eventGame("qf9BRm9Q")))
			f.pushBoard(t, "qf9BRm9Q", started(t, "qf9BRm9Q"))
			until(t, "the game", func() bool { return s.boards.playing("qf9BRm9Q") })
			f.answerExport(recordLine(t, "qf9BRm9Q", livePGN))
			f.pushBoard(t, "qf9BRm9Q", stateLine(t, "e2e4 e7e5", "resign", map[string]any{"winner": "white"}))
			var m wsMsg
			for m = read(t, c, "lgame.saved"); m.GameID != "qf9BRm9Q"; m = read(t, c, "lgame.saved") {
			}
			if m.Analysing != on {
				t.Errorf("analysing = %v, want %v", m.Analysing, on)
			}
			if m.Opponent != "Rival" {
				t.Errorf("opponent = %q, want Rival", m.Opponent)
			}
		})
	}
}

// opponentOf takes the side that isn't the account, in any case; an unknown account says nothing.
func TestOpponentOf(t *testing.T) {
	pgn := "[White \"Z_sl\"]\n[Black \"Rival\"]\n\n1. e4 *\n"
	if got := opponentOf(pgn, "z_sl"); got != "Rival" {
		t.Errorf("opponentOf = %q, want Rival", got)
	}
	if got := opponentOf(pgn, ""); got != "" {
		t.Errorf("with no account: %q, want nothing", got)
	}
	if got := opponentOf(pgn, "Someone"); got != "" {
		t.Errorf("with another account: %q, want nothing", got)
	}
}

func TestBoardsCap(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	var games []lichess.EventGame
	for i := range 8 {
		games = append(games, eventGame("blitz"+string(rune('a'+i))))
	}
	games = append(games, corrGame("corr0001"))
	f.setPlaying(games...)
	signedIn(t, f)
	until(t, "eight streams", func() bool { return len(f.boardStreams()) >= 8 })
	time.Sleep(100 * time.Millisecond)
	got := f.boardStreams()
	if len(got) != 8 {
		t.Errorf("%d streams: %v", len(got), got)
	}
	if got["corr0001"] {
		t.Error("a correspondence game was streamed before eight real-time ones")
	}
}

// mustHTTP serves s for dialURL, in tests that already have a server object (not dialWS's own).
func mustHTTP(t *testing.T, s *Server) *httptest.Server {
	t.Helper()
	hs := httptest.NewServer(s)
	t.Cleanup(hs.Close)
	return hs
}

// A finished game's place under the cap is given back: the game waiting over it is streamed once that stream ends,
// and a game Lichess has no stream for isn't asked for again and again.
func TestBoardsCapFreed(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	var games []lichess.EventGame
	for i := range 8 {
		games = append(games, eventGame("blitz"+string(rune('a'+i))))
	}
	games = append(games, corrGame("corr0001"))
	f.setPlaying(games...)
	s, _ := signedIn(t, f)
	s.boards.wait = boardWait(&waits{})
	until(t, "eight streams", func() bool { return len(f.boardStreams()) >= 8 })
	f.pushBoard(t, "blitza", started(t, "blitza"))
	f.pushBoard(t, "blitza", stateLine(t, "e2e4", "resign", map[string]any{"winner": "black"}))
	until(t, "the game over", func() bool { v, _ := viewOf(t, s, "blitza"); return v.Status == "resign" })
	f.answerExport(recordLine(t, "blitza", livePGN))
	f.send(t, gameLine(t, "gameFinish", eventGame("blitza")))
	f.pushBoard(t, "blitza", "__close__")
	until(t, "the waiting game streamed", func() bool { return f.boardStreams()["corr0001"] })
	if n := f.count("/api/board/game/stream/blitza"); n != 1 {
		t.Errorf("the finished game's stream was asked for %d times, want 1", n)
	}
}
