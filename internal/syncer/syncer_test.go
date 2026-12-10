package syncer

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/chesscom"
	"ericscastle/internal/lichess"
	"ericscastle/internal/store"
)

// fakeLichess is Lichess with a player's games in memory, oldest first.
type fakeLichess struct {
	mu      sync.Mutex
	games   []lichess.Synced
	closed  bool
	noUser  bool
	failAt  int                         // > 0: the stream breaks after this many games
	block   chan struct{}               // not nil: the stream stops after its first game until ctx ends
	wait429 time.Duration               // > 0: a 429 waited out before the stream starts
	onWait  func(time.Duration)         // the sync's, as the client gets it
	since   []int64                     // each Games call's Since
	before  func(g lichess.Synced) bool // optional: called before each game goes out
	// optional: User signals it has been called, then waits, so a test can look at the world mid-look-up
	userEntered, userRelease chan struct{}
	afterCancel              chan struct{} // optional: Games waits for it after ctx ends, before returning
}

func (f *fakeLichess) User(ctx context.Context, name string) (lichess.Profile, error) {
	if f.userEntered != nil {
		close(f.userEntered)
		<-f.userRelease
	}
	if f.noUser {
		return lichess.Profile{}, lichess.ErrNoPlayer
	}
	return lichess.Profile{Name: "Z_sl", Title: "FM", URL: "https://lichess.org/@/Z_sl", Closed: f.closed,
		Ratings: map[string]lichess.Rating{"blitz": {Rating: 1900, Games: 300}}}, nil
}

func (f *fakeLichess) ExportIDs(ctx context.Context, ids []string, fn func(lichess.Synced) error) error {
	return nil
}

func (f *fakeLichess) Games(ctx context.Context, user string, opt lichess.GamesOptions, fn func(lichess.Synced) error) error {
	f.mu.Lock()
	f.since = append(f.since, opt.Since)
	games, onWait := f.games, f.onWait
	f.mu.Unlock()
	if f.closed {
		return lichess.ErrNoPlayer
	}
	if f.wait429 > 0 && onWait != nil {
		onWait(f.wait429)
		time.Sleep(f.wait429)
	}
	n := 0
	for _, g := range games {
		if g.CreatedAt < opt.Since {
			continue
		}
		if f.failAt > 0 && n == f.failAt {
			return errors.New("connection reset by peer")
		}
		if err := fn(g); err != nil {
			return err
		}
		n++
		if f.block != nil {
			close(f.block)
			<-ctx.Done()
			if f.afterCancel != nil {
				<-f.afterCancel
			}
			return ctx.Err()
		}
	}
	return nil
}

// lichessGames are n games a minute apart from base (ms), ids g0000001…
func lichessGames(from, n int) []lichess.Synced {
	out := make([]lichess.Synced, n)
	for i := range out {
		id := fmt.Sprintf("g%07d", from+i)
		out[i] = lichess.Synced{ID: id, CreatedAt: 1_700_000_000_000 + int64(from+i)*60_000,
			PGN: fmt.Sprintf("[Event \"Rated blitz game\"]\n[Site \"https://lichess.org/%s\"]\n[Result \"*\"]\n\n1. e4 *\n", id)}
	}
	return out
}

// harness is a syncer on a fresh data folder with fake sites, recording what it tells the app.
type harness struct {
	st     *store.Store
	m      *Syncer
	li     *fakeLichess
	cc     *fakeChessCom
	mu     sync.Mutex
	states []State
	added  []string
	queued [][]string // each Analyse call
	done   chan State // each final state
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := &harness{st: st, li: &fakeLichess{}, cc: &fakeChessCom{}, done: make(chan State, 10)}
	h.m = New(Options{
		Store: st,
		Clients: Clients{
			Lichess: func(w func(time.Duration)) Lichess {
				h.li.mu.Lock()
				h.li.onWait = w
				h.li.mu.Unlock()
				return h.li
			},
			ChessCom: func(func(time.Duration)) ChessCom { return h.cc },
		},
		Added: func(id, _ string) {
			h.mu.Lock()
			h.added = append(h.added, id)
			h.mu.Unlock()
		},
		Analyse: func(ids []string) {
			h.mu.Lock()
			h.queued = append(h.queued, ids)
			h.mu.Unlock()
		},
		OnState: func(s State) {
			h.mu.Lock()
			h.states = append(h.states, s)
			h.mu.Unlock()
			if s.Final() {
				h.done <- s
			}
		},
	})
	t.Cleanup(h.m.Close)
	return h
}

func (h *harness) add(t *testing.T, site, name string) {
	t.Helper()
	if err := h.st.AddPlayer(store.Player{Site: site, Name: name}); err != nil {
		t.Fatal(err)
	}
}

// sync starts a sync of the player and waits for its final state.
func (h *harness) sync(t *testing.T, site, name string) State {
	t.Helper()
	if _, err := h.m.Start(site, name); err != nil {
		t.Fatal(err)
	}
	return h.wait(t)
}

func (h *harness) wait(t *testing.T) State {
	t.Helper()
	select {
	case s := <-h.done:
		return s
	case <-time.After(10 * time.Second):
		t.Fatal("no final state")
		return State{}
	}
}

func (h *harness) player(t *testing.T, site, name string) store.Player {
	t.Helper()
	p, err := h.st.Player(site, name)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestLichessFirstSync(t *testing.T) {
	h := newHarness(t)
	h.add(t, store.Lichess, "z_sl")
	h.li.games = lichessGames(0, 4)
	h.li.games[2] = lichess.Synced{ID: "variant1", CreatedAt: h.li.games[2].CreatedAt, Skip: "variant"}
	st := h.sync(t, store.Lichess, "Z_SL")
	if st.State != StateDone || st.Added != 3 || st.Skipped != 1 || st.Seen != 0 || st.Err != nil {
		t.Fatalf("state: %+v", st)
	}
	if want := time.UnixMilli(h.li.games[3].CreatedAt).UTC(); !st.Latest.Equal(want) || st.Started.IsZero() || st.Finished.IsZero() {
		t.Errorf("latest %v, want %v (%+v)", st.Latest, want, st)
	}
	p := h.player(t, store.Lichess, "z_sl")
	if p.Name != "z_sl" || p.Cursor != h.li.games[3].CreatedAt || p.Games != 3 || p.Synced.IsZero() ||
		p.Title != "FM" || p.URL != "https://lichess.org/@/Z_sl" || p.Ratings["blitz"] != 1900 {
		t.Errorf("player: %+v", p)
	}
	if b, err := h.st.ReadGame("li-g0000003"); err != nil || !strings.Contains(string(b), "1. e4") {
		t.Errorf("game: %q %v", b, err)
	}
	if len(h.added) != 3 || len(h.queued) != 0 {
		t.Errorf("added %v, auto-analysed %v (a first sync analyses nothing)", h.added, h.queued)
	}
	if h.li.since[0] != 0 {
		t.Errorf("since = %d, want 0 the first time", h.li.since[0])
	}
	if h.states[0].State != StateQueued || h.states[1].State != StateRunning {
		t.Errorf("states start %+v", h.states[:2])
	}
}

// A stream that breaks keeps what came, saves the cursor, and the next sync goes on from there; a later sync's
// games go to auto-analyse, the newest 20, newest first.
func TestLichessResumesAfterError(t *testing.T) {
	h := newHarness(t)
	h.add(t, store.Lichess, "Z_sl")
	h.li.games = lichessGames(0, 120)
	h.li.failAt = 70
	st := h.sync(t, store.Lichess, "Z_sl")
	if st.State != StateError || st.Added != 70 || !strings.HasPrefix(st.Err.Error(), "Couldn't reach Lichess: connection reset") {
		t.Fatalf("state: %+v %v", st, st.Err)
	}
	p := h.player(t, store.Lichess, "Z_sl")
	if p.Cursor != h.li.games[69].CreatedAt || p.Games != 70 || !p.Synced.IsZero() {
		t.Fatalf("after the error: %+v", p)
	}

	h.li.failAt = 0
	st = h.sync(t, store.Lichess, "Z_sl")
	if st.State != StateDone || st.Added != 50 || st.Seen != 0 {
		t.Fatalf("resumed: %+v", st)
	}
	if h.li.since[1] != p.Cursor+1 {
		t.Errorf("since = %d, want cursor+1 = %d", h.li.since[1], p.Cursor+1)
	}
	if len(h.queued) != 0 {
		t.Errorf("the first sync, resumed, auto-analysed %v", h.queued)
	}

	h.li.games = append(h.li.games, lichessGames(120, 25)...)
	st = h.sync(t, store.Lichess, "Z_sl")
	if st.State != StateDone || st.Added != 25 {
		t.Fatalf("later sync: %+v", st)
	}
	if p := h.player(t, store.Lichess, "Z_sl"); p.Games != 145 || p.Cursor != h.li.games[144].CreatedAt {
		t.Errorf("player: %+v", p)
	}
	if len(h.queued) != 1 || len(h.queued[0]) != MaxAnalyse || h.queued[0][0] != "li-g0000144" || h.queued[0][19] != "li-g0000125" {
		t.Errorf("auto-analysed %v", h.queued)
	}
}

func TestLichessDuplicatesAreSeen(t *testing.T) {
	h := newHarness(t)
	h.add(t, store.Lichess, "Z_sl")
	h.li.games = lichessGames(0, 3)
	h.st.AddGame("li-g0000001", []byte(h.li.games[1].PGN)) // pasted in before, or synced for the opponent
	st := h.sync(t, store.Lichess, "Z_sl")
	if st.State != StateDone || st.Added != 2 || st.Seen != 1 {
		t.Fatalf("state: %+v", st)
	}
	if p := h.player(t, store.Lichess, "Z_sl"); p.Games != 2 || p.Cursor != h.li.games[2].CreatedAt {
		t.Errorf("player: %+v", p)
	}
}

func TestCancelSavesCursor(t *testing.T) {
	h := newHarness(t)
	h.add(t, store.Lichess, "Z_sl")
	h.add(t, store.Lichess, "other")
	h.li.games = lichessGames(0, 10)
	h.li.block = make(chan struct{})
	h.m.Start(store.Lichess, "Z_sl")
	<-h.li.block // one game in, the stream still open
	q, _ := h.m.Start(store.Lichess, "other")
	if q.State != StateQueued {
		t.Fatalf("a second sync while one runs: %+v", q)
	}
	if again, _ := h.m.Start(store.Lichess, "z_SL"); again.State != StateRunning {
		t.Fatalf("starting a running sync again: %+v", again)
	}
	if !h.m.Cancel(store.Lichess, "other") {
		t.Fatal("the queued sync wasn't there to cancel")
	}
	if st := h.wait(t); st.Name != "other" || st.State != StateCancelled {
		t.Fatalf("queued, cancelled: %+v", st)
	}
	if !h.m.Cancel(store.Lichess, "Z_SL") {
		t.Fatal("the running sync wasn't there to cancel")
	}
	if st := h.wait(t); st.Name != "Z_sl" || st.State != StateCancelled || st.Added != 1 || st.Err != nil {
		t.Fatalf("running, cancelled: %+v", st)
	}
	if p := h.player(t, store.Lichess, "Z_sl"); p.Cursor != h.li.games[0].CreatedAt || p.Games != 1 || !p.Synced.IsZero() {
		t.Errorf("player: %+v", p)
	}
	if h.m.Cancel(store.Lichess, "Z_sl") {
		t.Error("cancelled twice")
	}
}

// Forget (the player removed) cancels their sync and drops its state.
func TestForget(t *testing.T) {
	h := newHarness(t)
	h.add(t, store.Lichess, "Z_sl")
	h.li.games = lichessGames(0, 10)
	h.li.block = make(chan struct{})
	h.m.Start(store.Lichess, "Z_sl")
	<-h.li.block
	h.m.Forget(store.Lichess, "z_sl")
	h.st.RemovePlayer(store.Lichess, "Z_sl")
	if st := h.wait(t); st.State != StateCancelled {
		t.Fatalf("state: %+v", st)
	}
	if _, ok := h.m.State(store.Lichess, "Z_sl"); ok {
		t.Error("a removed player's state is kept")
	}
}

func TestLichessWaiting(t *testing.T) {
	h := newHarness(t)
	h.add(t, store.Lichess, "Z_sl")
	h.li.games = lichessGames(0, 2)
	h.li.wait429 = 50 * time.Millisecond
	if st := h.sync(t, store.Lichess, "Z_sl"); st.State != StateDone || st.Added != 2 || !st.WaitUntil.IsZero() {
		t.Fatalf("state: %+v", st)
	}
	i := slices.IndexFunc(h.states, func(s State) bool { return s.State == StateWaiting })
	if i < 0 || h.states[i].WaitUntil.IsZero() {
		t.Fatalf("no waiting state with its time: %+v", h.states)
	}
	if next := h.states[i+1]; next.State != StateRunning || !next.WaitUntil.IsZero() {
		t.Errorf("after waiting: %+v", next)
	}
}

func TestNoSuchPlayer(t *testing.T) {
	h := newHarness(t)
	h.add(t, store.Lichess, "gone")
	h.li.noUser = true
	st := h.sync(t, store.Lichess, "gone")
	if st.State != StateError || !errors.Is(st.Err, ErrNoPlayer) || st.Err.Error() != "There's no Lichess player called “gone”." {
		t.Fatalf("state: %+v %v", st, st.Err)
	}
	if _, err := h.m.Lookup(context.Background(), store.Lichess, "gone"); !errors.Is(err, ErrNoPlayer) {
		t.Errorf("lookup: %v", err)
	}
	if _, err := h.m.Start(store.Lichess, "nobody"); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("start an unlisted player: %v", err)
	}

	h.li.noUser, h.li.closed = false, true // closed: the profile's there, the games aren't
	st = h.sync(t, store.Lichess, "gone")
	if st.State != StateError || st.Err.Error() != "Lichess has closed the account of gone." {
		t.Fatalf("closed: %+v %v", st, st.Err)
	}
}

func TestLookup(t *testing.T) {
	h := newHarness(t)
	p, err := h.m.Lookup(context.Background(), store.Lichess, "z_sl")
	if err != nil || p.Name != "Z_sl" || p.Site != store.Lichess || p.Ratings["blitz"] != 1900 || p.Title != "FM" {
		t.Fatalf("lichess: %+v %v", p, err)
	}
	h.cc.profileErr = errors.New("dial tcp: no route to host")
	if _, err := h.m.Lookup(context.Background(), store.ChessCom, "x"); !errors.Is(err, ErrUnreachable) ||
		err.Error() != "Couldn't reach Chess.com: dial tcp: no route to host" {
		t.Fatalf("chesscom down: %v", err)
	}
}

// A look-up while a sync runs pauses the sync first (one request at a time to Lichess), then lets it resume.
func TestLookupPausesSync(t *testing.T) {
	h := newHarness(t)
	h.add(t, store.Lichess, "Z_sl")
	h.li.games = lichessGames(0, 3)
	h.li.block = make(chan struct{})
	h.m.Start(store.Lichess, "Z_sl")
	<-h.li.block // the sync is streaming: its own User call is behind it
	h.li.userEntered, h.li.userRelease = make(chan struct{}), make(chan struct{})
	done := make(chan struct{})
	go func() {
		h.m.Lookup(context.Background(), store.Lichess, "z_sl")
		close(done)
	}()
	<-h.li.userEntered // User is asking, so the sync was stopped first
	if st, _ := h.m.State(store.Lichess, "Z_sl"); st.State != StateQueued || !st.Paused {
		t.Errorf("sync during the look-up: %+v", st)
	}
	h.li.userEntered = nil // the resumed sync's User call mustn't block
	h.li.block = nil
	close(h.li.userRelease)
	<-done
	if st := h.wait(t); st.State != StateDone || st.Added != 3 {
		t.Errorf("resumed: %+v", st)
	}
}

// WithSite holds the site while fn runs (a running sync pauses, and goes on after), one fn at a time; a second one
// waits for its turn, and gives up when its context ends.
func TestWithSite(t *testing.T) {
	h := newHarness(t)
	h.add(t, store.Lichess, "Z_sl")
	h.li.games = lichessGames(0, 3)
	h.li.block = make(chan struct{})
	h.m.Start(store.Lichess, "Z_sl")
	<-h.li.block
	in, out := make(chan struct{}), make(chan struct{})
	done := make(chan error, 1)
	go func() {
		done <- h.m.WithSite(context.Background(), store.Lichess, func(ctx context.Context) error {
			close(in)
			<-out
			return errors.New("fn's error")
		})
	}()
	<-in
	if st, _ := h.m.State(store.Lichess, "Z_sl"); st.State != StateQueued || !st.Paused {
		t.Errorf("sync while the site is held: %+v", st)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	ran := false
	err := h.m.WithSite(ctx, store.Lichess, func(context.Context) error { ran = true; return nil })
	if !errors.Is(err, context.DeadlineExceeded) || ran {
		t.Errorf("a second one while the first runs: ran %v, %v", ran, err)
	}
	h.li.block = nil
	close(out)
	if err := <-done; err == nil || err.Error() != "fn's error" {
		t.Errorf("WithSite returned %v", err)
	}
	if st := h.wait(t); st.State != StateDone || st.Added != 3 {
		t.Errorf("resumed: %+v", st)
	}
	if err := h.m.WithSite(context.Background(), store.Lichess, func(context.Context) error { return nil }); err != nil {
		t.Errorf("after: %v", err)
	}
}

// Cancelled and started again quickly: the old run's final "cancelled" must not overwrite the new "queued".
func TestRestartAfterCancel(t *testing.T) {
	h := newHarness(t)
	h.add(t, store.Lichess, "Z_sl")
	h.li.games = lichessGames(0, 3)
	h.li.block = make(chan struct{})
	h.li.afterCancel = make(chan struct{})
	h.m.Start(store.Lichess, "Z_sl")
	<-h.li.block
	h.m.Cancel(store.Lichess, "Z_sl")
	if st, _ := h.m.Start(store.Lichess, "Z_sl"); st.State != StateQueued {
		t.Fatalf("restarted: %+v", st)
	}
	h.li.block = nil
	close(h.li.afterCancel)
	for {
		st := h.wait(t)
		if st.State == StateCancelled {
			t.Fatal("the old run's cancelled state came after the new queued one")
		}
		if st.State == StateDone {
			break
		}
	}
}

// fakeChessCom is Chess.com with a player's monthly archives in memory.
type fakeChessCom struct {
	mu         sync.Mutex
	months     map[chesscom.Month][]chesscom.Game
	profileErr error
	failMonth  chesscom.Month // its Games call fails
	fetched    []chesscom.Month
	events     []string // EventName's addresses, in order
}

func (f *fakeChessCom) Profile(ctx context.Context, user string) (chesscom.Profile, error) {
	if f.profileErr != nil {
		return chesscom.Profile{}, f.profileErr
	}
	return chesscom.Profile{Name: "Eric", URL: "https://www.chess.com/member/Eric", Ratings: map[string]chesscom.Rating{"rapid": {Rating: 1500, Games: 9}}}, nil
}

func (f *fakeChessCom) Archives(ctx context.Context, user string) ([]chesscom.Month, error) {
	var out []chesscom.Month
	for m := range f.months {
		out = append(out, m)
	}
	slices.SortFunc(out, func(a, b chesscom.Month) int { return (a.Year*12 + a.Month) - (b.Year*12 + b.Month) })
	return out, nil
}

func (f *fakeChessCom) Games(ctx context.Context, user string, m chesscom.Month) ([]chesscom.Game, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.fetched = append(f.fetched, m)
	if m == f.failMonth {
		return nil, chesscom.ErrBusy
	}
	return f.months[m], nil
}

func (f *fakeChessCom) EventName(ctx context.Context, g chesscom.Game) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.events = append(f.events, g.Tournament)
	return "Titled Tuesday", nil
}

func ccGame(n int, m chesscom.Month, rules, tournament string) chesscom.Game {
	return chesscom.Game{
		URL: fmt.Sprintf("https://www.chess.com/game/live/%d", n), Rules: rules, Rated: true,
		EndTime:    time.Date(m.Year, time.Month(m.Month), 10, 12, 0, n, 0, time.UTC).Unix(),
		PGN:        fmt.Sprintf("[Event \"Live Chess\"]\n[Link \"https://www.chess.com/game/live/%d\"]\n[Result \"*\"]\n\n1. d4 *", n),
		White:      chesscom.Player{Username: "Eric", Result: "win"},
		Black:      chesscom.Player{Username: "x", Result: "resigned"},
		Tournament: tournament,
	}
}

func TestChessComMonths(t *testing.T) {
	h := newHarness(t)
	h.add(t, store.ChessCom, "eric")
	sep, oct, nov := chesscom.Month{Year: 2026, Month: 9}, chesscom.Month{Year: 2026, Month: 10}, chesscom.Month{Year: 2026, Month: 11}
	tt := "https://api.chess.com/pub/tournament/titled-tuesday-1"
	h.cc.months = map[chesscom.Month][]chesscom.Game{
		sep: {ccGame(1, sep, "chess", tt), ccGame(2, sep, "chess960", "")},
		oct: {ccGame(3, oct, "chess", tt), ccGame(4, oct, "chess", "")},
		nov: {ccGame(5, nov, "chess", tt)},
	}
	h.cc.failMonth = oct
	st := h.sync(t, store.ChessCom, "eric")
	if st.State != StateError || st.Added != 1 || st.Skipped != 1 || st.Month != "2026-10" || st.Months != [2]int{1, 3} {
		t.Fatalf("broken in October: %+v %v", st, st.Err)
	}
	if st.Err.Error() != "Chess.com is refusing requests for now (too many): try again later." {
		t.Errorf("error: %v", st.Err)
	}
	if p := h.player(t, store.ChessCom, "eric"); p.Month != "2026-09" || p.Games != 1 || !p.Synced.IsZero() || p.Ratings["rapid"] != 1500 {
		t.Fatalf("after September: %+v", p)
	}

	h.cc.failMonth = chesscom.Month{}
	h.cc.fetched = nil
	st = h.sync(t, store.ChessCom, "eric")
	if st.State != StateDone || st.Added != 3 || st.Seen != 1 || st.Skipped != 1 || st.Months != [2]int{3, 3} || st.Month != "2026-11" {
		t.Fatalf("resumed: %+v %v", st, st.Err)
	}
	if !slices.Equal(h.cc.fetched, []chesscom.Month{sep, oct, nov}) { // September again: it was the last one finished
		t.Errorf("fetched %v", h.cc.fetched)
	}
	// The tournament's name is asked for once a sync it's needed in: for game 1 in the first, for games 3 and 5 in
	// the second (game 1, seen, needs none).
	if len(h.cc.events) != 2 {
		t.Errorf("events asked: %v", h.cc.events)
	}
	p := h.player(t, store.ChessCom, "eric")
	if p.Month != "2026-11" || p.Games != 4 || p.Synced.IsZero() || p.Name != "eric" {
		t.Errorf("player: %+v", p)
	}
	b, err := h.st.ReadGame("cc-live-3")
	if err != nil || !strings.Contains(string(b), `[EricsCastleTournament "Titled Tuesday"]`) || !strings.Contains(string(b), `[EricsCastleSource "chesscom:eric"]`) {
		t.Errorf("cc-live-3: %s %v", b, err)
	}
	if _, err := h.st.ReadGame("cc-live-2"); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("the Chess960 game was saved: %v", err)
	}
}

// One sync at a time: a second waits for the first.
func TestOneAtATime(t *testing.T) {
	h := newHarness(t)
	h.add(t, store.Lichess, "Z_sl")
	h.add(t, store.ChessCom, "eric")
	h.li.games = lichessGames(0, 10)
	h.li.block = make(chan struct{})
	h.cc.months = map[chesscom.Month][]chesscom.Game{{Year: 2026, Month: 11}: {ccGame(1, chesscom.Month{Year: 2026, Month: 11}, "chess", "")}}
	h.m.Start(store.Lichess, "Z_sl")
	<-h.li.block
	h.m.Start(store.ChessCom, "eric")
	time.Sleep(20 * time.Millisecond)
	if st, _ := h.m.State(store.ChessCom, "eric"); st.State != StateQueued {
		t.Fatalf("Chess.com while Lichess runs: %+v", st)
	}
	h.m.Cancel(store.Lichess, "Z_sl")
	if st := h.wait(t); st.Site != store.Lichess {
		t.Fatalf("first to end: %+v", st)
	}
	if st := h.wait(t); st.Site != store.ChessCom || st.State != StateDone || st.Added != 1 {
		t.Fatalf("then: %+v", st)
	}
}

// A hold on Lichess (a search) pauses its running sync, which saves where it got to and goes back to the front of
// the queue; Chess.com's sync runs meanwhile; released, the Lichess sync goes on from its cursor.
func TestHoldPausesAndResumes(t *testing.T) {
	h := newHarness(t)
	h.add(t, store.Lichess, "Z_sl")
	h.add(t, store.ChessCom, "eric")
	h.st.UpdatePlayer(store.Lichess, "Z_sl", func(p *store.Player) { p.Synced = time.Now() }) // not a first sync: auto-analyse
	h.li.games = lichessGames(0, 10)
	h.li.block = make(chan struct{})
	nov := chesscom.Month{Year: 2026, Month: 11}
	h.cc.months = map[chesscom.Month][]chesscom.Game{nov: {ccGame(1, nov, "chess", "")}}
	h.m.Start(store.Lichess, "Z_sl")
	<-h.li.block
	started, _ := h.m.State(store.Lichess, "Z_sl")

	release, err := h.m.Hold(context.Background(), store.Lichess)
	if err != nil {
		t.Fatal(err)
	}
	st, _ := h.m.State(store.Lichess, "Z_sl")
	if st.State != StateQueued || !st.Paused || st.Added != 1 || !st.Finished.IsZero() || h.m.Paused(store.Lichess) != "Z_sl" {
		t.Fatalf("paused: %+v", st)
	}
	if p := h.player(t, store.Lichess, "Z_sl"); p.Cursor != h.li.games[0].CreatedAt || p.Games != 1 {
		t.Errorf("player when paused: %+v", p)
	}
	if again, _ := h.m.Start(store.Lichess, "Z_sl"); again.State != StateQueued || !again.Paused {
		t.Errorf("started again while paused: %+v", again)
	}
	h.m.Start(store.ChessCom, "eric")
	if st := h.wait(t); st.Site != store.ChessCom || st.State != StateDone {
		t.Fatalf("Chess.com while Lichess is held: %+v", st)
	}
	if st, _ := h.m.State(store.Lichess, "Z_sl"); st.State != StateQueued {
		t.Fatalf("Lichess still held: %+v", st)
	}

	h.li.block = nil
	release()
	release() // twice is harmless
	st = h.wait(t)
	if st.Site != store.Lichess || st.State != StateDone || st.Added != 10 || st.Paused || !st.Started.Equal(started.Started) {
		t.Fatalf("resumed: %+v", st)
	}
	if h.li.since[1] != h.li.games[0].CreatedAt+1 {
		t.Errorf("resumed since %v", h.li.since)
	}
	if p := h.player(t, store.Lichess, "Z_sl"); p.Games != 10 {
		t.Errorf("player: %+v", p)
	}
	// auto-analyse once, at the end, with the games from before the pause too
	if len(h.queued) != 1 || len(h.queued[0]) != 10 || h.queued[0][9] != "li-g0000000" {
		t.Errorf("auto-analysed %v", h.queued)
	}
	if h.m.Paused(store.Lichess) != "" {
		t.Error("still paused")
	}

	// nothing running: at once; a stop while paused ends it cancelled
	release, err = h.m.Hold(context.Background(), store.ChessCom)
	if err != nil {
		t.Fatal(err)
	}
	h.m.Start(store.ChessCom, "eric")
	if !h.m.Cancel(store.ChessCom, "eric") {
		t.Fatal("a held sync can't be cancelled")
	}
	if st := h.wait(t); st.State != StateCancelled {
		t.Fatalf("held, cancelled: %+v", st)
	}
	release()
	h.m.Close()
	if _, err := h.m.Hold(context.Background(), store.Lichess); err == nil {
		t.Error("held after Close")
	}
}

// Poll queues the Lichess players with Auto on, each marked Auto (the page keeps quiet about it); players with Auto
// off and Chess.com's aren't polled; a poll with nothing new is one stream from the cursor and ends done with 0 added.
func TestPoll(t *testing.T) {
	h := newHarness(t)
	for _, p := range []store.Player{
		{Site: store.Lichess, Name: "Z_sl", Auto: true},
		{Site: store.Lichess, Name: "other", Auto: true},
		{Site: store.Lichess, Name: "manual"},
		{Site: store.ChessCom, Name: "eric", Auto: true},
	} {
		if err := h.st.AddPlayer(p); err != nil {
			t.Fatal(err)
		}
	}
	h.li.games = lichessGames(0, 3)
	n, err := h.m.Poll(store.Lichess)
	if err != nil || n != 2 {
		t.Fatalf("polled %d, %v", n, err)
	}
	for range 2 {
		if st := h.wait(t); st.Site != store.Lichess || st.State != StateDone || !st.Auto {
			t.Errorf("polled sync: %+v", st)
		}
	}
	if _, ok := h.m.State(store.Lichess, "manual"); ok {
		t.Error("a player with Auto off was polled")
	}
	if _, ok := h.m.State(store.ChessCom, "eric"); ok {
		t.Error("a Chess.com player was polled")
	}
	if got := h.player(t, store.Lichess, "Z_sl"); got.Games != 3 || got.Synced.IsZero() {
		t.Errorf("player after the first poll: %+v", got)
	}

	// nothing new: from the cursor, quietly (done, 0 added, still marked)
	h.li.since = nil
	if n, err := h.m.Poll(store.Lichess); err != nil || n != 2 {
		t.Fatalf("second poll %d, %v", n, err)
	}
	h.wait(t)
	st := h.wait(t)
	if st.Added != 0 || st.State != StateDone || !st.Auto {
		t.Errorf("quiet poll: %+v", st)
	}
	if want := h.li.games[2].CreatedAt + 1; len(h.li.since) != 2 || h.li.since[0] != want {
		t.Errorf("since %v, want %d", h.li.since, want)
	}

	// Auto off: not polled
	h.st.UpdatePlayer(store.Lichess, "other", func(p *store.Player) { p.Auto = false })
	h.st.UpdatePlayer(store.Lichess, "Z_sl", func(p *store.Player) { p.Auto = false })
	if n, _ := h.m.Poll(store.Lichess); n != 0 {
		t.Errorf("polled %d with Auto off", n)
	}
}

// Polls never stack: none is queued while a Lichess sync is queued, running (waiting out a 429 included) or held, nor
// after Close; a sync asked for while a poll's is queued or running
// is the asker's: it loses its Auto mark.
func TestPollSkips(t *testing.T) {
	h := newHarness(t)
	h.add(t, store.Lichess, "Z_sl")
	h.add(t, store.Lichess, "other")
	h.add(t, store.ChessCom, "eric")
	for _, n := range []string{"Z_sl", "other"} {
		h.st.UpdatePlayer(store.Lichess, n, func(p *store.Player) { p.Auto = true })
	}
	h.li.games = lichessGames(0, 10)
	h.li.block = make(chan struct{})

	if n, _ := h.m.Poll(store.Lichess); n != 2 { // Z_sl runs (held after its first game), other waits
		t.Fatalf("polled %d", n)
	}
	<-h.li.block
	if n, _ := h.m.Poll(store.Lichess); n != 0 {
		t.Errorf("polled %d while one runs and one is queued", n)
	}
	st, _ := h.m.State(store.Lichess, "Z_sl")
	if !st.Auto {
		t.Fatalf("running poll: %+v", st)
	}
	if again, _ := h.m.Start(store.Lichess, "Z_sl"); again.Auto { // the user clicked Sync meanwhile
		t.Errorf("asked for, still Auto: %+v", again)
	}
	if st, _ := h.m.State(store.Lichess, "Z_sl"); st.Auto {
		t.Errorf("state after the ask: %+v", st)
	}
	if st, _ := h.m.State(store.Lichess, "other"); !st.Auto || st.State != StateQueued {
		t.Errorf("queued poll: %+v", st)
	}
	h.li.block = nil
	h.m.Cancel(store.Lichess, "Z_sl")
	h.wait(t) // Z_sl cancelled
	h.wait(t) // other done

	// a hold (a search) keeps the poll away
	release, err := h.m.Hold(context.Background(), store.Lichess)
	if err != nil {
		t.Fatal(err)
	}
	if n, _ := h.m.Poll(store.Lichess); n != 0 {
		t.Errorf("polled %d while held", n)
	}
	release()

	// a 429's wait is running: no poll queues more behind it
	h.li.wait429 = 300 * time.Millisecond
	h.m.Start(store.Lichess, "other")
	deadline := time.Now().Add(5 * time.Second)
	for st, _ := h.m.State(store.Lichess, "other"); st.State != StateWaiting && time.Now().Before(deadline); st, _ = h.m.State(store.Lichess, "other") {
		time.Sleep(5 * time.Millisecond)
	}
	if n, _ := h.m.Poll(store.Lichess); n != 0 {
		t.Errorf("polled %d while waiting out a 429", n)
	}
	h.wait(t)

	h.li.wait429 = 0
	if n, _ := h.m.Poll(store.Lichess); n != 2 {
		t.Errorf("polled %d, want 2", n)
	}
	h.wait(t)
	h.wait(t)

	h.m.Close()
	if n, _ := h.m.Poll(store.Lichess); n != 0 {
		t.Errorf("polled %d after Close", n)
	}
}
