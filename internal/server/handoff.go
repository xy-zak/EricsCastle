package server

import (
	"context"
	"log"
	"net/http"
	"strings"
	"time"

	"ericscastle/internal/lichess"
	"ericscastle/internal/msg"
	"ericscastle/internal/store"
)

// The handoff (M6 Step 6a): the user was sent to lichess.org to play a game the app can't play (bullet, or a
// challenge the Board API refuses). The event stream should report the game, but in case it doesn't, the aids stay
// off from the moment the user leaves until the game is found. It ends by itself when the stream reports a game that
// wasn't in progress when it began, when a sync of the account during it adds a game, or 15 minutes after the last
// POST; while it is on, the account is synced every two minutes.
//
//	POST   /api/lichess/handoff        {kind: "bullet" | "lobby" | "challenge"} → 204   on (or extended by 15 minutes)
//	DELETE /api/lichess/handoff        → 204   off ("I'm not playing")
//	POST   /api/lichess/handoff/sync   → 202   sync the signed-in account now (at most once per 30 s)
//
// Every change is broadcast as the fair-play message. It isn't persisted: a restart forgets it.

var errHandoff = msg.New("server.fairplay.handoff", "You went to play on lichess.org: the engine, hints, the explorer and the book are off until the game is found, for 15 minutes at most.")

const (
	handoffFor   = 15 * time.Minute // how long a handoff keeps the aids off without a game
	handoffEvery = 2 * time.Minute  // how often the account is synced while a handoff is on
	handoffSync  = 30 * time.Second // how often POST …/handoff/sync may start a sync
)

// handoff is one handoff: when it began and ends, the games already in progress then (a gameStart of any other game
// is the one it was for), its timer, and the context of its account syncs.
type handoff struct {
	since      time.Time
	until      time.Time
	inProgress map[string]bool
	timer      *time.Timer
	cancel     context.CancelFunc
}

// handoffView is the handoff as the API and the WebSocket give it: unix ms.
type handoffView struct {
	Since int64 `json:"since"`
	Until int64 `json:"until"`
}

// startHandoff turns the handoff on, or moves its end 15 minutes on when it is already on.
func (l *live) startHandoff() {
	now := l.now()
	l.mu.Lock()
	wasLocked := len(l.games) > 0 || l.handoff != nil
	h := l.handoff
	if h == nil {
		h = &handoff{since: now, inProgress: map[string]bool{}}
		for id := range l.games {
			h.inProgress[id] = true
		}
		ctx, cancel := context.WithCancel(context.Background())
		h.cancel = cancel
		l.handoff = h
		go l.handoffSyncLoop(ctx, h)
	}
	h.until = now.Add(l.handoffFor)
	if h.timer == nil {
		h.timer = time.AfterFunc(l.handoffFor, func() { l.expireHandoff(h) })
	} else {
		h.timer.Reset(l.handoffFor)
	}
	locked := len(l.games) > 0 || l.handoff != nil
	l.hold(locked)
	l.mu.Unlock()
	if !wasLocked && locked { // a live analysis running in any window stops
		l.srv.hub.stopFairPlay(l.srv.fairPlay())
	}
	l.broadcast()
}

// endHandoff turns the handoff off ("I'm not playing").
func (l *live) endHandoff() {
	l.mu.Lock()
	if l.handoff == nil {
		l.mu.Unlock()
		return
	}
	l.endHandoffLocked()
	l.hold(len(l.games) > 0)
	l.mu.Unlock()
	l.broadcast()
}

// expireHandoff ends h when it is still the handoff, 15 minutes after the last POST. A timer that fired just as a
// POST moved the end on finds the end still ahead and does nothing.
func (l *live) expireHandoff(h *handoff) {
	l.mu.Lock()
	if l.handoff != h || l.now().Before(h.until) {
		l.mu.Unlock()
		return
	}
	l.endHandoffLocked()
	l.hold(len(l.games) > 0)
	l.mu.Unlock()
	l.broadcast()
}

// endHandoffLocked forgets the handoff and stops its timer and its syncs. mu is held.
func (l *live) endHandoffLocked() {
	h := l.handoff
	if h == nil {
		return
	}
	if h.timer != nil {
		h.timer.Stop()
	}
	if h.cancel != nil {
		h.cancel()
	}
	l.handoff = nil
}

// handoffSyncLoop syncs the signed-in account every handoffEvery while h is the handoff.
func (l *live) handoffSyncLoop(ctx context.Context, h *handoff) {
	for {
		t := time.NewTimer(l.handoffEvery)
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-t.C:
		}
		l.mu.Lock()
		still := l.handoff == h
		l.mu.Unlock()
		if !still {
			return
		}
		l.syncAccount()
	}
}

// syncNow starts a sync of the signed-in account, at most once per handoffSync.
func (l *live) syncNow() {
	l.mu.Lock()
	if !l.lastAccountSync.IsZero() && l.now().Sub(l.lastAccountSync) < handoffSync {
		l.mu.Unlock()
		return
	}
	l.lastAccountSync = l.now()
	l.mu.Unlock()
	l.syncAccount()
}

// syncAccount starts the signed-in account's sync. A sign-in normally lists the account as a player; without it
// there is nothing to sync, and this says nothing.
func (l *live) syncAccount() {
	a, ok, err := l.srv.store.Auth()
	if err != nil || !ok || a.Invalid {
		return
	}
	if _, err := l.srv.store.Player(store.Lichess, a.Username); err != nil {
		return
	}
	_, _ = l.srv.sync.Start(store.Lichess, a.Username)
}

// syncAdded ends the handoff when a sync of the signed-in account added a game during it (a website game the event
// stream didn't report).
func (l *live) syncAdded(name string) {
	a, ok, err := l.srv.store.Auth()
	if err != nil || !ok || !strings.EqualFold(a.Username, name) {
		return
	}
	l.mu.Lock()
	if l.handoff == nil {
		l.mu.Unlock()
		return
	}
	l.endHandoffLocked()
	l.hold(len(l.games) > 0)
	l.mu.Unlock()
	l.broadcast()
}

// clockFromFull records a game's time control from its board gameFull: its clock (milliseconds), or its days per
// turn. It is called after the boards part has taken the line, with its lock let go.
func (l *live) clockFromFull(id string, clock *lichess.GameClock, days int) {
	var info clockInfo
	switch {
	case clock != nil:
		info = clockInfo{Clock: clockName(int(clock.Initial/1000), int(clock.Increment/1000))}
	case days > 0:
		info = clockInfo{Days: days}
	default:
		return
	}
	l.setClock(id, info)
}

// setClock records a game's time control when it wasn't known, and tells every window.
func (l *live) setClock(id string, info clockInfo) {
	l.mu.Lock()
	if _, ok := l.games[id]; !ok {
		l.mu.Unlock()
		return
	}
	if _, ok := l.clocks[id]; ok {
		l.mu.Unlock()
		return
	}
	l.clocks[id] = info
	l.mu.Unlock()
	l.broadcast()
}

// lookupClock asks Lichess for a website game's clock once, retrying a failure at most twice, a few seconds apart.
func (l *live) lookupClock(id string) {
	l.mu.Lock()
	if _, ok := l.clocks[id]; ok || l.clockTrying[id] {
		l.mu.Unlock()
		return
	}
	l.clockTrying[id] = true
	token := l.token
	l.mu.Unlock()
	go func() {
		defer func() {
			l.mu.Lock()
			delete(l.clockTrying, id)
			l.mu.Unlock()
		}()
		c := l.srv.lichessClient(token)
		for try := 0; try < 3; try++ {
			if try > 0 {
				if err := l.clockSleep(context.Background(), 3*time.Second); err != nil {
					return
				}
			}
			info, err := c.GameInfo(context.Background(), id)
			if err != nil {
				if try == 2 {
					log.Printf("live game %s: no clock: %v", id, err) // never the token: the errors don't carry it
				}
				continue
			}
			if info.DaysPerTurn > 0 {
				l.setClock(id, clockInfo{Days: info.DaysPerTurn})
			} else {
				l.setClock(id, clockInfo{Clock: clockName(info.Clock.Initial, info.Clock.Increment)})
			}
			return
		}
	}()
}

// clockSleep waits d between clock look-ups (the test's wait, when set).
func (l *live) clockSleep(ctx context.Context, d time.Duration) error {
	if l.clockWait != nil {
		return l.clockWait(ctx, d)
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// apiLichessHandoff is POST /api/lichess/handoff: the aids stay off until the game is found (or 15 minutes).
func (s *Server) apiLichessHandoff(w http.ResponseWriter, r *http.Request) {
	if s.lichessToken() == "" {
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	var body struct {
		Kind string `json:"kind"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errExpected.With("example", `{"kind": "bullet"}`))
		return
	}
	s.live.startHandoff()
	w.WriteHeader(http.StatusNoContent)
}

// apiLichessHandoffOff is DELETE /api/lichess/handoff: "I'm not playing".
func (s *Server) apiLichessHandoffOff(w http.ResponseWriter, r *http.Request) {
	if s.lichessToken() == "" {
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	s.live.endHandoff()
	w.WriteHeader(http.StatusNoContent)
}

// apiLichessHandoffSync is POST /api/lichess/handoff/sync: sync the account now, at most once per 30 s. It answers 202
// either way: the sync may already be running.
func (s *Server) apiLichessHandoffSync(w http.ResponseWriter, r *http.Request) {
	if s.lichessToken() == "" {
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	s.live.syncNow()
	w.WriteHeader(http.StatusAccepted)
}
