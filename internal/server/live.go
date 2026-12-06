package server

import (
	"context"
	"errors"
	"log"
	"maps"
	"net/http"
	"slices"
	"sort"
	"sync"
	"time"

	"ericscastle/internal/lichess"
	"ericscastle/internal/msg"
)

// The Live part (M6 Step 3): the Lichess event stream while signed in, the games it says are in progress, and the
// fair-play lock they hold. Lichess forbids any outside help during a game, so while the signed-in account has any
// Lichess game going on (wherever it is played: lichess.org, the phone app, or this app later), every engine and book
// aid is refused by the server, not only hidden by the UI, and every window is told why. Everything comes back when
// the games end.
//
//	GET /api/fairplay   {locked, games: [{id, url, speed, perf, rated, opponent, opponentRating, ai, color, board}], stream}
//
//	server → client  {t:"fairplay", …}   on every change, and to a new connection
//
// The event stream is the only source of what's in progress, kept whole while it is disconnected (a game known to be
// in progress stays locked until Lichess says otherwise): without a sign-in there is nothing to go on, so signing out,
// or a token Lichess refuses, clears the set.

var (
	errFairPlay = msg.New("server.fairplay.locked", "Your Lichess game against {opponent} is in progress: the engine, hints, the explorer and the book are off until it ends.")
)

// fairplayGame is one game going on, as the browser sees it. Clock is its time control ("10+5"; "" when unknown or
// correspondence), and Days its days per turn (0 for a real-time game).
type fairplayGame struct {
	ID             string `json:"id"`
	URL            string `json:"url"`
	Speed          string `json:"speed"`
	Perf           string `json:"perf"`
	Rated          bool   `json:"rated"`
	Opponent       string `json:"opponent"`
	OpponentRating int    `json:"opponentRating"`
	AI             int    `json:"ai"`
	Color          string `json:"color"`
	Board          bool   `json:"board"`
	Clock          string `json:"clock"`
	Days           int    `json:"days"`
}

// fairplayView is the fair-play state: whether a game going on (or a handoff) locks the aids, the games, the stream's
// state (connected, retrying, off) and the handoff, when one is on.
type fairplayView struct {
	Locked  bool           `json:"locked"`
	Games   []fairplayGame `json:"games"`
	Stream  string         `json:"stream"`
	Handoff *handoffView   `json:"handoff"`
}

// clockInfo is a game's time control as the fair-play view says it.
type clockInfo struct {
	Clock string
	Days  int
}

// live is the event stream and the set of games in progress. One goroutine reads the stream; a generation number
// makes a stopped stream's late events harmless (each loop checks it is still the current one).
type live struct {
	srv *Server

	mu     sync.Mutex
	gen    int
	cancel context.CancelFunc
	done   chan struct{} // the current loop's end
	token  string        // the sign-in the stream runs with
	games  map[string]lichess.EventGame
	stream string // "off", "retrying" or "connected"
	held   bool   // the fair-play gate is held (locked)

	clocks      map[string]clockInfo // each game's time control, once known
	clockTrying map[string]bool      // games whose clock is being asked for

	handoff         *handoff      // the handoff, when one is on
	handoffFor      time.Duration // how long it lasts without a game (tests shorten it)
	handoffEvery    time.Duration // how often it syncs the account (tests shorten it)
	lastAccountSync time.Time     // when a sync was last started by …/handoff/sync

	// for tests: a fake clock and wait, so back-off is checked without waiting
	now       func() time.Time
	wait      func(ctx context.Context, d time.Duration) error
	clockWait func(ctx context.Context, d time.Duration) error // the wait between clock look-ups (nil: sleep)
}

func newLive(s *Server) *live {
	return &live{
		srv: s, games: map[string]lichess.EventGame{}, stream: "off", now: time.Now,
		clocks: map[string]clockInfo{}, clockTrying: map[string]bool{},
		handoffFor: handoffFor, handoffEvery: handoffEvery,
	}
}

// StartLive follows the sign-in: it holds the event stream when there is a valid token and stops when there isn't.
// Called when the server starts (cmd, after UseSites), and again whenever the sign-in changes (sendAccount).
func (s *Server) StartLive() { s.live.follow() }

// follow starts or stops the stream for the sign-in as it is now.
func (l *live) follow() {
	if token := l.srv.lichessToken(); token != "" {
		l.start(token)
	} else {
		l.stop()
	}
}

// start holds the stream with token, unless it already does.
func (l *live) start(token string) {
	l.mu.Lock()
	if l.cancel != nil && l.token == token {
		l.mu.Unlock()
		return
	}
	replaced := l.cancel != nil // another sign-in: the old stream goes
	if l.cancel != nil {
		l.cancel()
	}
	l.gen++
	gen := l.gen
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	l.cancel, l.done, l.token, l.stream = cancel, done, token, "retrying"
	if replaced { // another sign-in: the handoff was for the old one
		l.endHandoffLocked()
		l.hold(len(l.games) > 0)
	}
	l.mu.Unlock()
	if replaced { // and the old account's live games and lobby
		l.srv.boards.stopAll()
		l.srv.challenges.stopAll()
	}
	go l.loop(ctx, gen, token, done)
	l.broadcast()
}

// stop ends the stream and forgets the games: without a sign-in there is nothing to go on. The gate is let go,
// and the live games stop.
func (l *live) stop() {
	l.mu.Lock()
	cancel := l.cancel
	l.cancel, l.token = nil, ""
	if cancel != nil {
		cancel()
	}
	l.gen++
	hadGames, wasStream, hadHandoff := len(l.games) > 0, l.stream != "off", l.handoff != nil
	l.games = map[string]lichess.EventGame{}
	l.stream = "off"
	l.clocks = map[string]clockInfo{}
	l.clockTrying = map[string]bool{}
	l.endHandoffLocked()
	l.hold(false) // under mu, so it can't cross an update's engage
	l.mu.Unlock()
	if hadGames || wasStream || hadHandoff {
		l.broadcast()
	}
	l.srv.boards.stopAll()
	l.srv.challenges.stopAll()
}

// close ends the stream and waits for its goroutine (the app stopping).
func (l *live) close() {
	l.mu.Lock()
	cancel, done := l.cancel, l.done
	l.cancel, l.done = nil, nil
	if cancel != nil {
		cancel()
	}
	l.mu.Unlock()
	l.stop()
	if done != nil {
		<-done
	}
}

// loop holds the stream until ctx ends: connect, back off on errors (1 s, 2 s, 4 s… a minute at most; a 429 waits a
// minute), and ask again.
func (l *live) loop(ctx context.Context, gen int, token string, done chan struct{}) {
	defer close(done)
	backoff := time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		started := l.now()
		err := l.run(ctx, gen, token)
		if ctx.Err() != nil {
			return
		}
		if err == nil {
			err = errors.New("closed by Lichess")
		}
		log.Printf("lichess event stream: %v; connecting again", err) // never the token: the errors don't carry it
		if l.now().Sub(started) > time.Minute {                       // a connection that lasted: start the back-off afresh
			backoff = time.Second
		}
		var d time.Duration
		if errors.Is(err, lichess.ErrBusy) {
			d = time.Minute
		} else {
			d, backoff = backoff, min(2*backoff, time.Minute)
		}
		l.setState(gen, "retrying")
		if l.sleep(ctx, d) != nil {
			return
		}
	}
}

// run is one connection: the games in progress as Lichess lists them now, then the stream's events.
func (l *live) run(ctx context.Context, gen int, token string) error {
	c := &lichess.Client{BaseURL: l.srv.sites.Lichess, UserAgent: l.srv.userAgent(), Token: token}
	playing, err := c.Playing(ctx)
	if err != nil {
		return l.refused(token, err)
	}
	l.replace(gen, playing)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	// The lobby too (its own failure doesn't stop the event stream)
	cgen := l.srv.challenges.resync(ctx, c, token)
	l.setState(gen, "connected")
	err = c.Events(ctx, func(e lichess.Event) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		switch e.Type {
		case "gameStart":
			if e.Game != nil {
				l.apply(gen, *e.Game)
				l.srv.challenges.started(cgen, e.Game.GameID)
			}
		case "gameFinish":
			if e.Game != nil {
				l.finish(gen, e.Game.GameID)
			}
		case "challenge":
			if e.Challenge != nil {
				l.srv.challenges.added(cgen, *e.Challenge, e.Compat)
			}
		case "challengeCanceled":
			if e.Challenge != nil {
				l.srv.challenges.gone(cgen, e.Challenge.ID, "canceled", "", "")
			}
		case "challengeDeclined":
			if e.Challenge != nil {
				l.srv.challenges.gone(cgen, e.Challenge.ID, "declined", e.Challenge.DeclineReason, e.Challenge.DeclineReasonKey)
			}
		}
		return nil
	})
	return l.refused(token, err)
}

// refused marks the sign-in invalid when Lichess refused the token, and gives the error on.
func (l *live) refused(token string, err error) error {
	if errors.Is(err, lichess.ErrUnauthorized) {
		l.srv.markAuthInvalid(token) // stops the stream (follow) and clears the games
	}
	return err
}

// sleep waits d (the test's wait, when set).
func (l *live) sleep(ctx context.Context, d time.Duration) error {
	if l.wait != nil {
		return l.wait(ctx, d)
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

// replace makes the games in progress exactly games (the answer of /api/account/playing on a new connection). That
// answer has no compat, so a game already known keeps the one its gameStart said; a game new to the set gets its
// compat from the gameStart the event stream sends as it opens.
func (l *live) replace(gen int, games []lichess.EventGame) {
	l.update(gen, func(m map[string]lichess.EventGame) {
		old := maps.Clone(m)
		clear(m)
		for _, g := range games {
			if known, ok := old[g.GameID]; ok {
				g.Compat = known.Compat
			}
			m[g.GameID] = g
		}
	})
}

// apply adds or updates one game (gameStart); a status other than created or started means it has finished. A
// variant's game is a website game whatever its compat says: Lichess marks Chess960, Atomic… board-compatible, but
// the app's board plays standard rules only (from the start or from a position).
func (l *live) apply(gen int, g lichess.EventGame) {
	if !standardRules(g.Variant) {
		g.Compat.Board = false
	}
	switch g.Status.Name {
	case "", "created", "started":
		l.update(gen, func(m map[string]lichess.EventGame) { m[g.GameID] = g })
	default:
		l.finish(gen, g.GameID)
	}
}

// standardRules is whether a game's variant plays by standard chess's rules: standard, or from a position.
func standardRules(v lichess.EventVariant) bool {
	return v == "" || v == "standard" || v == "fromPosition"
}

// finish takes a game out (gameFinish).
func (l *live) finish(gen int, id string) {
	l.update(gen, func(m map[string]lichess.EventGame) { delete(m, id) })
}

// update changes the set, if gen is still the stream's, and then locks or unlocks as it has changed. A gameStart of
// a game that wasn't in progress when the handoff began ends the handoff in the same step (the game holds the lock,
// so it never flickers off). The live games part follows the new set (and the games that left it) afterwards.
func (l *live) update(gen int, f func(map[string]lichess.EventGame)) {
	l.mu.Lock()
	if gen != l.gen {
		l.mu.Unlock()
		return
	}
	before := maps.Clone(l.games)
	beforeLocked := len(before) > 0 || l.handoff != nil
	f(l.games)
	if l.handoff != nil {
		for id := range l.games {
			if _, ok := before[id]; !ok && !l.handoff.inProgress[id] {
				l.endHandoffLocked()
				break
			}
		}
	}
	locked := len(l.games) > 0 || l.handoff != nil
	engage := locked && !beforeLocked
	l.hold(locked)
	token := l.token
	games := slices.Collect(maps.Values(l.games))
	var removed, added []string // the games that just ended (or ended while the stream was down), and the new ones
	for id := range before {
		if _, ok := l.games[id]; !ok {
			removed = append(removed, id)
		}
	}
	for id, g := range l.games {
		if _, ok := before[id]; !ok && !g.Compat.Board {
			added = append(added, id) // a website game: its clock isn't in the event stream
		}
	}
	for _, id := range removed {
		delete(l.clocks, id)
	}
	l.mu.Unlock()
	for _, id := range added {
		l.lookupClock(id)
	}
	if engage { // a live analysis running in any window stops (outside mu: the sentence reads the view)
		l.srv.hub.stopFairPlay(l.srv.fairPlay())
	}
	l.broadcast()
	l.srv.boards.follow(token, games, removed)
}

// hold takes or lets go of the fair-play gate, once each way: held, the analysis queue waits (and an analysis search
// in flight stops, to be searched again afterwards) and says why. Called with mu held, so a stop and an update can't
// interleave an enter and an exit; the gate and the queue take only their own locks and never call back here.
func (l *live) hold(on bool) {
	if on == l.held {
		return
	}
	l.held = on
	if on {
		l.srv.bot.enter()
		l.srv.queue.SetPaused("fairplay")
	} else {
		l.srv.bot.exit()
		l.srv.queue.SetPaused("")
	}
}

// setState records the stream's state, for a connection still current.
func (l *live) setState(gen int, state string) {
	l.mu.Lock()
	if gen != l.gen || l.stream == state {
		l.mu.Unlock()
		return
	}
	l.stream = state
	l.mu.Unlock()
	l.broadcast()
}

// view is the fair-play state now.
func (l *live) view() fairplayView {
	l.mu.Lock()
	defer l.mu.Unlock()
	games := make([]fairplayGame, 0, len(l.games))
	for _, g := range l.games {
		c := l.clocks[g.GameID]
		games = append(games, fairplayGame{
			ID: g.GameID, URL: "https://lichess.org/" + first(g.FullID, g.GameID), Speed: g.Speed, Perf: g.Perf, Rated: g.Rated,
			Opponent: g.Opponent.Username, OpponentRating: g.Opponent.Rating, AI: g.Opponent.AI, Color: g.Color, Board: g.Compat.Board,
			Clock: c.Clock, Days: c.Days,
		})
	}
	sort.Slice(games, func(i, j int) bool { return games[i].ID < games[j].ID })
	var h *handoffView
	if l.handoff != nil {
		h = &handoffView{Since: l.handoff.since.UnixMilli(), Until: l.handoff.until.UnixMilli()}
	}
	return fairplayView{Locked: len(games) > 0 || h != nil, Games: games, Stream: l.stream, Handoff: h}
}

// ids is the set of games in progress now, for a seek to tell the game it starts from one already going on.
func (l *live) ids() map[string]bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := make(map[string]bool, len(l.games))
	for id := range l.games {
		out[id] = true
	}
	return out
}

// message is the fair-play state as the WebSocket sends it.
func (l *live) message() map[string]any {
	v := l.view()
	return map[string]any{"t": "fairplay", "locked": v.Locked, "games": v.Games, "stream": v.Stream, "handoff": v.Handoff}
}

// broadcast tells every window the fair-play state.
func (l *live) broadcast() { l.srv.hub.broadcastJSON(l.message()) }

// fairPlay is nil when nothing locks the aids; else the sentence saying which game (or handoff) does.
func (s *Server) fairPlay() error {
	v := s.live.view()
	if !v.Locked {
		return nil
	}
	if len(v.Games) == 0 && v.Handoff != nil {
		return errHandoff.With()
	}
	opponent := "?"
	if len(v.Games) > 0 && v.Games[0].Opponent != "" {
		opponent = v.Games[0].Opponent
	}
	return errFairPlay.With("opponent", opponent)
}

func (s *Server) apiFairplay(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.live.view())
}

// first is a, or b when a is empty.
func first(a, b string) string {
	if a != "" {
		return a
	}
	return b
}
