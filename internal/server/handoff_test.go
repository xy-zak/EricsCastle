package server

import (
	"net/http"
	"testing"
	"time"

	"ericscastle/internal/store"
)

// The handoff (M6 Step 6a): the aids stay off when the user went to lichess.org to play, until the game is found,
// a sync adds it, or the time is up.

// gameAsks is how many games streams the fake Lichess has been asked for.
func (f *fakeLichess) gameAsks() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.opts)
}

// handoffOn turns the handoff on through its route.
func handoffOn(t *testing.T, s *Server) {
	t.Helper()
	if w := do(s, "POST", "/api/lichess/handoff", `{"kind":"bullet"}`, jsonHdr); w.Code != http.StatusNoContent {
		t.Fatalf("handoff on: %d %s", w.Code, w.Body)
	}
}

// A handoff with no game locks the aids (the queue waits, the bot gate is held), and its sentence says so. A
// gameStart ends the handoff but the game keeps the lock, so nothing unlocks in between.
func TestHandoffLocksWithoutAGame(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	until(t, "the stream", func() bool { return s.live.view().Stream == "connected" })
	handoffOn(t, s)
	v := s.live.view()
	if !v.Locked || len(v.Games) != 0 || v.Handoff == nil {
		t.Fatalf("after the handoff: %+v", v)
	}
	if p := s.queue.State().Paused; p != "fairplay" {
		t.Errorf("the queue is paused %q, want fairplay", p)
	}
	if n := gateCount(s); n != 1 {
		t.Errorf("the gate is held %d times, want 1", n)
	}
	want := "You went to play on lichess.org: the engine, hints, the explorer and the book are off until the game is found, for 15 minutes at most."
	if got := s.say(s.fairPlay()); got != want {
		t.Errorf("the sentence: %q, want %q", got, want)
	}

	f.send(t, gameLine(t, "gameStart", eventGame("qf9BRm9Q")))
	until(t, "the handoff ended by the game", func() bool {
		v := s.live.view()
		return v.Handoff == nil && v.Locked && len(v.Games) == 1
	})
	if p := s.queue.State().Paused; p != "fairplay" {
		t.Errorf("the queue is paused %q with the game on, want fairplay", p)
	}
	if n := gateCount(s); n != 1 {
		t.Errorf("the gate after the gameStart: %d, want 1", n)
	}

	f.send(t, gameLine(t, "gameFinish", eventGame("qf9BRm9Q")))
	until(t, "unlocked after the game", func() bool { return !s.live.view().Locked })
	if p := s.queue.State().Paused; p != "" {
		t.Errorf("the queue is still paused %q", p)
	}
	if n := gateCount(s); n != 0 {
		t.Errorf("the gate after the game: %d, want 0", n)
	}
}

// DELETE ends the handoff: "I'm not playing".
func TestHandoffOff(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	until(t, "the stream", func() bool { return s.live.view().Stream == "connected" })
	handoffOn(t, s)
	if w := do(s, "DELETE", "/api/lichess/handoff", "", nil); w.Code != http.StatusNoContent {
		t.Fatalf("handoff off: %d %s", w.Code, w.Body)
	}
	if v := s.live.view(); v.Locked || v.Handoff != nil {
		t.Errorf("after DELETE: %+v", v)
	}
	if p := s.queue.State().Paused; p != "" {
		t.Errorf("the queue is still paused %q", p)
	}
	if n := gateCount(s); n != 0 {
		t.Errorf("the gate after DELETE: %d, want 0", n)
	}
}

// The handoff ends by itself 15 minutes after the last POST (shortened here).
func TestHandoffExpires(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	until(t, "the stream", func() bool { return s.live.view().Stream == "connected" })
	s.live.handoffFor = 100 * time.Millisecond
	handoffOn(t, s)
	until(t, "the handoff to end", func() bool { return s.live.view().Handoff == nil && !s.live.view().Locked })
	if p := s.queue.State().Paused; p != "" {
		t.Errorf("the queue is still paused %q", p)
	}
}

// POST again moves the end 15 minutes on.
func TestHandoffExtends(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	until(t, "the stream", func() bool { return s.live.view().Stream == "connected" })
	s.live.handoffFor = time.Second
	handoffOn(t, s)
	h := s.live.view().Handoff
	if h == nil {
		t.Fatal("no handoff")
	}
	first := h.Until
	time.Sleep(5 * time.Millisecond)
	handoffOn(t, s)
	until(t, "the later end", func() bool {
		h := s.live.view().Handoff
		return h != nil && h.Until > first
	})
	do(s, "DELETE", "/api/lichess/handoff", "", nil)
}

// Signing out ends the handoff too.
func TestHandoffSignOut(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	until(t, "the stream", func() bool { return s.live.view().Stream == "connected" })
	handoffOn(t, s)
	if w := do(s, "DELETE", "/api/lichess/account", "", nil); w.Code != http.StatusNoContent {
		t.Fatalf("sign out: %d %s", w.Code, w.Body)
	}
	if v := s.live.view(); v.Locked || v.Handoff != nil || v.Stream != "off" {
		t.Errorf("after signing out: %+v", v)
	}
}

// While the handoff is on, the account is synced every (shortened) interval, and a sync that adds a game ends it.
func TestHandoffSyncsTheAccount(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	until(t, "the stream", func() bool { return s.live.view().Stream == "connected" })
	fake := withLichess(s, &fakeLichess{games: fakeGames(1)})
	if err := s.store.AddPlayer(store.Player{Site: store.Lichess, Name: "Z_sl"}); err != nil {
		t.Fatal(err)
	}
	s.live.handoffEvery = 20 * time.Millisecond
	handoffOn(t, s)
	until(t, "the account's sync", func() bool { return fake.gameAsks() > 0 })
	until(t, "the handoff ended by the sync", func() bool { return s.live.view().Handoff == nil })
}

// POST …/handoff/sync starts one sync at most per 30 seconds, and always answers 202.
func TestHandoffSyncNowThrottled(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	until(t, "the stream", func() bool { return s.live.view().Stream == "connected" })
	fake := withLichess(s, &fakeLichess{games: fakeGames(1)})
	if err := s.store.AddPlayer(store.Player{Site: store.Lichess, Name: "Z_sl"}); err != nil {
		t.Fatal(err)
	}
	if w := do(s, "POST", "/api/lichess/handoff/sync", "", nil); w.Code != http.StatusAccepted {
		t.Fatalf("sync now: %d %s", w.Code, w.Body)
	}
	until(t, "the sync", func() bool { return fake.gameAsks() > 0 })
	if w := do(s, "POST", "/api/lichess/handoff/sync", "", nil); w.Code != http.StatusAccepted {
		t.Fatalf("sync now again: %d %s", w.Code, w.Body)
	}
	time.Sleep(50 * time.Millisecond)
	if n := fake.gameAsks(); n != 1 {
		t.Errorf("%d syncs in 30 seconds, want 1", n)
	}
}

// Without a sign-in the handoff routes say to sign in again.
func TestHandoffNeedsSignIn(t *testing.T) {
	s := newTestServer(t)
	want := "Lichess no longer accepts the sign-in: sign in again."
	for _, c := range []struct{ method, url, body string }{
		{"POST", "/api/lichess/handoff", `{"kind":"bullet"}`},
		{"DELETE", "/api/lichess/handoff", ""},
		{"POST", "/api/lichess/handoff/sync", ""},
	} {
		w := do(s, c.method, c.url, c.body, jsonHdr)
		if w.Code != http.StatusUnauthorized || errorOf(t, w.Body) != want {
			t.Errorf("%s %s: %d %s, want 401 %q", c.method, c.url, w.Code, w.Body, want)
		}
	}
}
