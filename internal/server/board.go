package server

import (
	"context"
	"errors"
	"log"
	"net/http"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"ericscastle/internal/lichess"
	"ericscastle/internal/msg"
	"ericscastle/internal/store"
)

// The live games part (M6 Step 4a): one Board API game stream per board-playable game in progress, the state of
// each pushed to every window, the actions of a game proxied to Lichess, and each finished game saved into the
// library and queued for analysis. It builds on the event stream (live.go), which says which games are in progress.
//
//	GET  /api/lichess/games                 {games: [boardView…]}, sorted by id ([] when signed out)
//	POST /api/lichess/games/{id}/{action}   move, resign, abort, draw, takeback, claim-victory, claim-draw → 204
//
//	server → client  {t:"lgame", game: boardView}     on every change, and to a new connection
//	                 {t:"lgame.gone", id}              when a game is dropped
//	                 {t:"lgame.saved", gameId, id?|error?}   a finished game saved (or not)
//
// The first-move countdown: a real-time game against a person can't be left unstarted. Each side has a short time
// for its first move (Lichess's timeForFirstMove: 15 s UltraBullet, 20 Bullet, 25 Blitz, 30 Rapid, 35 Classical,
// Chess960 half as long again), White from the start, Black from White's move, or the game is aborted. Lichess says
// how long is left in the state's "expiration"; boardView.FirstMove passes that on (ms left as of the state, and the
// whole time), and only until both have moved. Should Lichess send none for such a game, the same time is taken from
// the speed table, counted from when the app saw the last move; that is an approximation (a stream that begins in the
// middle of the wait counts from then), so it is used only as a fallback.
//
// A game's stream is the truth (moves, clocks, offers, status); the app never applies a move itself. At most
// maxStreams games are streamed at once, real-time ones before correspondence. A broken stream reconnects with a
// growing back-off; a game that leaves the event stream keeps its stream for a grace, so its last state can come.
// A finished game stays in the view for ten minutes. Signing out stops every stream and forgets every game.

var (
	errNoLiveGame     = msg.New("server.lichess.noGame", "That game isn't in progress here.").With()
	errBadLiveMove    = msg.New("server.lichess.badMove", "That isn't a move, e.g. e2e4 or e7e8q.").With()
	errLiveAction     = msg.New("server.lichess.action", "That isn't one of a game's actions.").With()
	errLichessRefused = msg.New("server.lichess.refused", "Lichess refused that: {why}.")
	errLichessBusy    = msg.New("server.lichess.busy", "Lichess is busy: try again in a minute.").With()
	errLichessFailed  = msg.New("server.lichess.failed", "Lichess couldn't be reached: {why}.")
	errSignInAgain    = msg.New("server.lichess.signInAgain", "Lichess no longer accepts the sign-in: sign in again.").With()
	errGameNotSaved   = msg.New("server.lichess.notSaved", "Lichess didn't give the finished game.").With()
	errGameSaveFailed = msg.New("server.lichess.saveFailed", "The finished game couldn't be saved: {why}.")
)

const (
	maxStreams    = 8
	streamGrace   = 15 * time.Second
	finishedKeep  = 10 * time.Minute
	streamBackoff = 30 * time.Second
)

// boardPlayer is one side of a live game as the browser sees it: a person, or the computer (ai is its level).
type boardPlayer struct {
	Name        string `json:"name"`
	Title       string `json:"title"`
	Rating      int    `json:"rating"`
	Provisional bool   `json:"provisional"`
	AI          int    `json:"ai"`
}

// firstMoveView is the wait for a game's first moves: Total is the time the side to move has for its move, and Left
// how much of it remained when the state in the view arrived (the view's Age ms ago; never negative). Whose move it
// is follows from the number of moves.
type firstMoveView struct {
	Left  int64 `json:"left"`
	Total int64 `json:"total"`
}

// boardView is a live game as the API and the WebSocket give it: the game, its players, its state as Lichess last
// sent it (age: ms since), its offers, the first-move countdown while there is one (FirstMove) and the stream's and
// the saving's state. Times are milliseconds.
type boardView struct {
	ID            string             `json:"id"`
	FullID        string             `json:"fullId"`
	URL           string             `json:"url"`
	Color         string             `json:"color"`
	Speed         string             `json:"speed"`
	Perf          string             `json:"perf"`
	Rated         bool               `json:"rated"`
	Variant       string             `json:"variant"`
	InitialFEN    string             `json:"initialFen"`
	Clock         *lichess.GameClock `json:"clock"`
	DaysPerTurn   int                `json:"daysPerTurn"`
	White         boardPlayer        `json:"white"`
	Black         boardPlayer        `json:"black"`
	Moves         string             `json:"moves"`
	WTime         int64              `json:"wtime"`
	BTime         int64              `json:"btime"`
	WInc          int64              `json:"winc"`
	BInc          int64              `json:"binc"`
	Age           int64              `json:"age"`
	Status        string             `json:"status"`
	Winner        string             `json:"winner"`
	DrawOffer     string             `json:"drawOffer"`
	TakebackOffer string             `json:"takebackOffer"`
	OpponentGone  bool               `json:"opponentGone"`
	ClaimWinIn    int                `json:"claimWinIn"`
	FirstMove     *firstMoveView     `json:"firstMove,omitempty"`
	Stream        string             `json:"stream"`
	Saved         string             `json:"saved"`
	SaveError     string             `json:"saveError"`
}

// board is one game followed: the event stream's game, the newest full state, and where its stream and saving are.
type board struct {
	id    string
	ev    lichess.EventGame // the event stream's game: colour, speed, compat, opponent
	inSet bool
	grace bool // it left the set: its stream stays for streamGrace

	ctx     context.Context
	cancel  context.CancelFunc
	running bool

	full      *lichess.GameFull
	state     lichess.GameState
	haveState bool
	at        time.Time // when the newest gameFull or gameState arrived
	plies     int       // the moves of the newest state
	movedAt   time.Time // when the app first saw plies as they are: the fallback's start of the first-move wait

	gone       bool
	claimWinIn int

	over       bool
	finishedAt time.Time
	stream     string

	saved     string
	saveError string
}

// boards is the live games: their streams and states. One goroutine per streamed game; mu guards them all.
type boards struct {
	srv *Server

	ctx    context.Context // the part's lifetime: its waits and saves end with it
	cancel context.CancelFunc

	mu     sync.Mutex
	closed bool
	token  string
	set    []lichess.EventGame // the event stream's set as last followed
	games  map[string]*board
	saving map[string]bool // game ids being saved, or saved: one save per game

	wg    sync.WaitGroup // the streams, the graces and the drops
	saves sync.WaitGroup // the saves

	// for tests: a fake clock and wait, so back-off and grace are checked without waiting
	now  func() time.Time
	wait func(ctx context.Context, d time.Duration) error
}

func newBoards(s *Server) *boards {
	ctx, cancel := context.WithCancel(context.Background())
	return &boards{srv: s, ctx: ctx, cancel: cancel, games: map[string]*board{}, saving: map[string]bool{}, now: time.Now}
}

// follow takes the event stream's new set (games) and the ids that just left it (removed): it starts and stops
// streams to match, keeps a removed game's stream for a grace, tells every window, and saves each removed game.
func (b *boards) follow(token string, games []lichess.EventGame, removed []string) {
	now := b.now()
	b.mu.Lock()
	// a follow from before a sign-out (or a refused token) can come after its stopAll: the sign-in is checked under
	// mu, so it is either followed before stopAll clears it, or not at all
	if b.closed || token == "" || token != b.srv.lichessToken() {
		b.mu.Unlock()
		return
	}
	gone := b.signedInAs(token)
	b.set = slices.Clone(games)
	b.leave(removed)
	b.adopt(games)
	b.schedule(token)
	views := b.listedViews(now)
	statuses := make([]string, len(removed)) // what each removed game is known to have ended as ("" if never seen)
	for i, id := range removed {
		if g := b.games[id]; g != nil {
			statuses[i] = g.status()
		}
	}
	b.mu.Unlock()

	for _, id := range gone {
		b.srv.hub.broadcastJSON(map[string]any{"t": "lgame.gone", "id": id})
	}
	for _, v := range views {
		b.srv.hub.broadcastJSON(map[string]any{"t": "lgame", "game": v})
	}
	for i, id := range removed {
		b.saveLichessGame(id, statuses[i])
	}
}

// signedInAs makes token the account followed: another account's games go (their ids are returned, to tell every
// window). mu is held.
func (b *boards) signedInAs(token string) (gone []string) {
	if token == b.token {
		return nil
	}
	for id, g := range b.games {
		if g.cancel != nil {
			g.cancel()
		}
		gone = append(gone, id)
		delete(b.games, id)
	}
	b.token = token
	sort.Strings(gone)
	return gone
}

// leave marks the games that left the set: a streamed one keeps its stream for the grace, so its last state can
// come; one never streamed (it was over the cap) is forgotten. mu is held.
func (b *boards) leave(removed []string) {
	for _, id := range removed {
		g := b.games[id]
		if g == nil || !g.inSet {
			continue
		}
		g.inSet, g.grace = false, true
		switch {
		case g.running:
			b.graceAt(id)
		case !g.haveState && !g.over:
			delete(b.games, id)
		}
	}
}

// adopt takes in the set's board-playable games, new ones and known ones (whose event game may have changed). mu
// is held.
func (b *boards) adopt(games []lichess.EventGame) {
	for _, ev := range games {
		if !ev.Compat.Board {
			continue
		}
		g := b.games[ev.GameID]
		if g == nil {
			g = &board{id: ev.GameID, claimWinIn: -1}
			b.games[ev.GameID] = g
		}
		g.ev, g.inSet, g.grace = ev, true, false
	}
}

// schedule streams at most maxStreams games: real-time ones first, then by id. A stream still in its grace keeps
// its place until it ends; a game pushed past the cap has its stream cancelled, and gets it back when a place is
// free (each stream's end follows the set again). mu is held.
func (b *boards) schedule(token string) {
	graces := 0
	var want []*board
	for _, g := range b.games {
		switch {
		case g.running && !g.inSet:
			graces++
		case g.inSet && g.ev.Compat.Board && !g.over:
			want = append(want, g)
		}
	}
	slices.SortFunc(want, func(x, y *board) int {
		xc, yc := x.ev.Speed == "correspondence", y.ev.Speed == "correspondence"
		if xc != yc {
			if xc {
				return 1
			}
			return -1
		}
		return strings.Compare(x.id, y.id)
	})
	slots := max(maxStreams-graces, 0)
	for i, g := range want {
		switch {
		case i >= slots && g.running:
			g.cancel()
		case i < slots && !g.running:
			b.startStream(g, token)
		}
	}
}

// startStream starts g's stream goroutine. When it ends (the game over, cancelled, or no such game), its place is
// free and the set is followed again, so a game waiting over the cap takes it. mu is held (wg.Add before close can
// wait).
func (b *boards) startStream(g *board, token string) {
	g.ctx, g.cancel = context.WithCancel(b.ctx)
	g.running, g.stream = true, "retrying"
	b.wg.Add(1)
	go func() {
		defer b.wg.Done()
		b.run(g, token)
		b.mu.Lock()
		g.running = false
		closed := b.closed
		b.mu.Unlock()
		if !closed {
			b.recheck()
		}
	}()
}

// listed is whether g is in the view: streamed, or with a state to show (a finished game, for a while).
func (g *board) listed() bool { return g.running || g.haveState || g.over }

// listedViews are the views of every listed game, by id. mu is held.
func (b *boards) listedViews(now time.Time) []boardView {
	out := make([]boardView, 0, len(b.games))
	for _, g := range b.games {
		if g.listed() {
			out = append(out, g.view(now))
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// recheck follows the set again, after a grace ended and a stream's place is free.
func (b *boards) recheck() {
	b.mu.Lock()
	token, games, closed := b.token, append([]lichess.EventGame(nil), b.set...), b.closed
	b.mu.Unlock()
	if !closed && token != "" {
		b.follow(token, games, nil)
	}
}

// stopAll ends every stream, forgets every game and tells every window, saving nothing (sign-out, or a refused
// token).
func (b *boards) stopAll() {
	b.mu.Lock()
	ids := make([]string, 0, len(b.games))
	for id, g := range b.games {
		if g.cancel != nil {
			g.cancel()
		}
		ids = append(ids, id)
	}
	clear(b.games)
	b.token, b.set = "", nil
	b.mu.Unlock()
	sort.Strings(ids)
	for _, id := range ids {
		b.srv.hub.broadcastJSON(map[string]any{"t": "lgame.gone", "id": id})
	}
}

// close ends every stream and waits for them and the saves (the app stopping).
func (b *boards) close() {
	b.mu.Lock()
	b.closed = true
	b.mu.Unlock()
	b.stopAll()
	b.cancel()
	b.wg.Wait()
	b.saves.Wait()
}

// run holds one game's stream: connect, back off on errors (1 s, 2 s, 4 s… 30 s at most; a 429 waits a minute),
// and ask again, until the game is over, the stream has no game any more, or the context ends.
func (b *boards) run(g *board, token string) {
	backoff := time.Second
	for {
		if g.ctx.Err() != nil {
			return
		}
		started := b.now()
		err := b.streamOnce(g, token)
		if g.ctx.Err() != nil {
			return
		}
		if errors.Is(err, lichess.ErrNoGame) { // not a game this account can stream: never asked for again
			b.noGame(g.id)
		}
		if b.isOver(g.id) {
			b.setStream(g.id, "finished")
			return
		}
		if errors.Is(err, lichess.ErrUnauthorized) {
			b.srv.markAuthInvalid(token)
			return
		}
		if b.now().Sub(started) > time.Minute { // a connection that lasted: start the back-off afresh
			backoff = time.Second
		}
		d := backoff
		if errors.Is(err, lichess.ErrBusy) {
			d = time.Minute
		} else {
			backoff = min(2*backoff, streamBackoff)
		}
		b.setStream(g.id, "retrying")
		if b.sleep(g.ctx, d) != nil {
			return
		}
	}
}

// streamOnce is one connection: the game's events until it ends.
func (b *boards) streamOnce(g *board, token string) error {
	c := b.srv.lichessClient(token)
	return c.GameStream(g.ctx, g.id, func(e lichess.GameEvent) error {
		b.event(g.id, e)
		return nil
	})
}

// event takes one line of a game stream: the state, offers and opponent, and a finished game saved.
func (b *boards) event(id string, e lichess.GameEvent) {
	now := b.now()
	finished := false
	b.mu.Lock()
	g := b.games[id]
	if g == nil {
		b.mu.Unlock()
		return
	}
	g.stream, g.at = "connected", now
	switch e.Type {
	case "gameFull":
		g.full, g.state, g.haveState = e.Full, e.Full.State, true
	case "gameState":
		g.state, g.haveState = *e.State, true
	case "opponentGone":
		g.gone, g.claimWinIn = e.Gone.Gone, -1
		if g.gone && e.Gone.ClaimWinInSeconds >= 0 {
			g.claimWinIn = e.Gone.ClaimWinInSeconds
		}
	}
	if e.Type != "opponentGone" {
		if n := len(strings.Fields(g.state.Moves)); g.movedAt.IsZero() || n != g.plies {
			g.plies, g.movedAt = n, now
		}
	}
	if !g.over && overStatus(g.status()) {
		g.over, g.finishedAt = true, now
		finished = true
	}
	view, status := g.view(now), g.status()
	if finished {
		b.dropAt(id, now) // wg.Add under mu, before close can wait
	}
	b.mu.Unlock()
	if e.Type == "gameFull" && e.Full != nil {
		b.srv.live.clockFromFull(id, e.Full.Clock, e.Full.DaysPerTurn)
	}
	b.srv.hub.broadcastJSON(map[string]any{"t": "lgame", "game": view})
	if finished {
		b.saveLichessGame(id, status)
	}
}

// noGame marks a game Lichess has no stream for as over, so it isn't streamed again, and drops it later. It is saved
// only if it leaves the event stream's set, like any other game.
func (b *boards) noGame(id string) {
	now := b.now()
	b.mu.Lock()
	defer b.mu.Unlock()
	if g := b.games[id]; g != nil && !g.over {
		g.over, g.finishedAt = true, now
		b.dropAt(id, now)
	}
}

// overStatus is whether a game status means the game is over (created and started aren't; an unknown empty one
// isn't either).
func overStatus(status string) bool {
	return status != "" && status != "created" && status != "started"
}

// status is the game's status: its state's, or the event stream's when no state has come.
func (g *board) status() string {
	if g.state.Status != "" {
		return g.state.Status
	}
	return g.ev.Status.Name
}

// isOver is whether game id has finished.
func (b *boards) isOver(id string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.games[id] != nil && b.games[id].over
}

// setStream records a game's stream state and tells every window.
func (b *boards) setStream(id, state string) {
	b.mu.Lock()
	g := b.games[id]
	if g == nil {
		b.mu.Unlock()
		return
	}
	g.stream = state
	view := g.view(b.now())
	b.mu.Unlock()
	b.srv.hub.broadcastJSON(map[string]any{"t": "lgame", "game": view})
}

// graceAt keeps a game that left the set for streamGrace, then cancels its stream and lets another game take its
// place. mu is held (wg.Add before close can wait).
func (b *boards) graceAt(id string) {
	b.wg.Add(1)
	go func() {
		defer b.wg.Done()
		if b.sleep(b.ctx, streamGrace) != nil {
			return
		}
		b.mu.Lock()
		g := b.games[id]
		if g != nil && !g.inSet && g.grace {
			g.grace = false
			if g.cancel != nil {
				g.cancel()
			}
		}
		b.mu.Unlock()
		b.recheck()
	}()
}

// dropAt forgets a finished game after finishedKeep, telling every window. mu is held.
func (b *boards) dropAt(id string, at time.Time) {
	b.wg.Add(1)
	go func() {
		defer b.wg.Done()
		if b.sleep(b.ctx, finishedKeep) != nil {
			return
		}
		b.mu.Lock()
		g := b.games[id]
		if g == nil || !g.finishedAt.Equal(at) {
			b.mu.Unlock()
			return
		}
		delete(b.games, id)
		b.mu.Unlock()
		b.srv.hub.broadcastJSON(map[string]any{"t": "lgame.gone", "id": id})
	}()
}

// sleep waits d (the test's wait, when set), giving up when ctx ends.
func (b *boards) sleep(ctx context.Context, d time.Duration) error {
	if b.wait != nil {
		return b.wait(ctx, d)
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

// playing is whether the game is one followed now and not finished.
func (b *boards) playing(id string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	g := b.games[id]
	return g != nil && !g.over
}

// views is every game followed, streamed or recently finished, by id.
func (b *boards) views() []boardView {
	now := b.now()
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.listedViews(now)
}

// view is g as the browser sees it now. at is when its newest state came, for the clocks' age.
func (g *board) view(now time.Time) boardView {
	fullID := first(g.ev.FullID, g.id)
	v := boardView{
		ID: g.id, FullID: fullID, URL: "https://lichess.org/" + fullID, Color: g.ev.Color,
		Speed: g.ev.Speed, Perf: g.ev.Perf, Rated: g.ev.Rated, Variant: string(g.ev.Variant),
		InitialFEN: "startpos", ClaimWinIn: -1, Stream: g.stream, Saved: g.saved, SaveError: g.saveError,
	}
	if g.ev.Color == "black" {
		v.White = boardPlayer{Name: g.ev.Opponent.Username, Rating: g.ev.Opponent.Rating, AI: g.ev.Opponent.AI}
	} else {
		v.Black = boardPlayer{Name: g.ev.Opponent.Username, Rating: g.ev.Opponent.Rating, AI: g.ev.Opponent.AI}
	}
	if g.full != nil {
		v.Speed, v.Perf, v.Rated = first(g.full.Speed, v.Speed), first(g.full.Perf.Name, v.Perf), g.full.Rated
		v.Variant, v.InitialFEN = first(g.full.Variant.Key, v.Variant), first(g.full.InitialFEN, v.InitialFEN)
		v.Clock, v.DaysPerTurn = g.full.Clock, g.full.DaysPerTurn
		v.White, v.Black = playerOf(g.full.White), playerOf(g.full.Black)
	}
	if g.haveState {
		v.Moves, v.WTime, v.BTime, v.WInc, v.BInc = g.state.Moves, g.state.WTime, g.state.BTime, g.state.WInc, g.state.BInc
		v.Winner = g.state.Winner
		v.DrawOffer = offer(g.state.WDraw, g.state.BDraw)
		v.TakebackOffer = offer(g.state.WTakeback, g.state.BTakeback)
	}
	v.Status = g.status()
	v.OpponentGone, v.ClaimWinIn = g.gone, g.claimWinIn
	if !g.at.IsZero() {
		v.Age = now.Sub(g.at).Milliseconds()
	}
	v.FirstMove = g.firstMove(v)
	return v
}

// timeForFirstMove is how long each side has for its first move, per speed (Lichess's Game.timeForFirstMove, the
// non-tournament values), in ms; 0 for a speed that has none (correspondence, or an unknown one).
func timeForFirstMove(speed, variant string) int64 {
	var s int64
	switch speed {
	case "ultraBullet":
		s = 15
	case "bullet":
		s = 20
	case "blitz":
		s = 25
	case "rapid":
		s = 30
	case "classical":
		s = 35
	default:
		return 0
	}
	if variant == "chess960" {
		s = s * 3 / 2
	}
	return s * 1000
}

// firstMove is the first-move countdown of v (g as the browser sees it), or nil when there is none: the game is
// over, both sides have moved, or it can't expire (correspondence, or against the computer). Lichess's own
// expiration is used when the state has it; otherwise, for a real-time game against a person whose clock is known,
// the speed's time less what had passed between the app seeing the last move and the newest state.
func (g *board) firstMove(v boardView) *firstMoveView {
	if !g.haveState || (v.Status != "started" && v.Status != "created") || len(strings.Fields(v.Moves)) >= 2 {
		return nil
	}
	if e := g.state.Expiration; e != nil && e.MillisToMove > 0 {
		return &firstMoveView{Left: max(e.MillisToMove-e.IdleMillis, 0), Total: e.MillisToMove}
	}
	if v.Clock == nil || v.DaysPerTurn != 0 || v.White.AI > 0 || v.Black.AI > 0 || g.movedAt.IsZero() {
		return nil
	}
	total := timeForFirstMove(v.Speed, v.Variant)
	if total == 0 {
		return nil
	}
	return &firstMoveView{Left: max(total-g.at.Sub(g.movedAt).Milliseconds(), 0), Total: total}
}

// playerOf is a Lichess game player as the view has it (the computer has a level, not a name).
func playerOf(p lichess.GamePlayer) boardPlayer {
	return boardPlayer{Name: p.Name, Title: p.Title, Rating: p.Rating, Provisional: p.Provisional, AI: p.AILevel}
}

// offer names the side that made an offer (white first when both are set).
func offer(white, black bool) string {
	switch {
	case white:
		return "white"
	case black:
		return "black"
	}
	return ""
}

// saveLichessGame saves a finished game, once per id (the map lives as long as the server). aborted and noStart
// games aren't saved; status may be unknown (a game never streamed), and the export then says.
func (b *boards) saveLichessGame(id, status string) {
	if status == "aborted" || status == "noStart" {
		return
	}
	b.mu.Lock()
	if b.closed || b.saving[id] {
		b.mu.Unlock()
		return
	}
	b.saving[id] = true
	b.saves.Add(1)
	b.mu.Unlock()
	go func() {
		defer b.saves.Done()
		b.save(id)
	}()
}

// exportDelays are the waits between asking Lichess for a just-finished game: it may take a second or two to appear.
var exportDelays = []time.Duration{2 * time.Second, 5 * time.Second, 10 * time.Second, 30 * time.Second}

// save fetches a finished game, adds it to the library, refreshes the index and queues its analysis.
func (b *boards) save(id string) {
	libID := "li-" + id
	token := b.srv.lichessToken()
	if token == "" {
		b.saved(id, "", errSignInAgain, false, "")
		return
	}
	user := ""
	if a, ok, err := b.srv.store.Auth(); err == nil && ok {
		user = a.Username
	}
	c := b.srv.lichessClient(token)
	var g lichess.Synced
	found := false
	for try := 0; ; try++ {
		var err error
		g, found, err = c.ExportGame(b.ctx, id, user)
		if err != nil {
			if errors.Is(err, lichess.ErrUnauthorized) {
				b.srv.markAuthInvalid(token)
			}
			b.saved(id, "", err, false, "")
			return
		}
		if found {
			break
		}
		if try >= len(exportDelays) {
			b.saved(id, "", errGameNotSaved, false, "")
			return
		}
		if b.sleep(b.ctx, exportDelays[try]) != nil {
			return
		}
	}
	if g.Skip != "" { // a variant (or no PGN): nothing to save, and no error
		log.Printf("live game %s: not saved (%s)", id, g.Skip)
		return
	}
	if err := b.srv.store.AddGame(libID, []byte(g.PGN)); err != nil && !errors.Is(err, store.ErrExists) {
		b.saved(id, "", errGameSaveFailed.With("why", err), false, "")
		return
	}
	b.srv.addedGame(libID, g.PGN)
	analysing := b.srv.autoAnalyse([]string{libID}) > 0
	b.saved(id, libID, nil, analysing, opponentOf(g.PGN, user))
}

// opponentOf is the other player's name as a saved game's PGN has it: the side that isn't user (any case). An AI
// side is named as the PGN names it. It is "" when the game doesn't say who user was.
func opponentOf(text, user string) string {
	if user == "" {
		return ""
	}
	g, err := parseFirst([]byte(text))
	if err != nil {
		return ""
	}
	white, black := g.Tags.Get("White"), g.Tags.Get("Black")
	switch {
	case strings.EqualFold(white, user):
		return black
	case strings.EqualFold(black, user):
		return white
	}
	return ""
}

// saved reports a game's saving: in its view when there is one, and to every window (a website game may never
// have been streamed). analysing says whether its auto-analysis was queued, and opponent is the other player.
func (b *boards) saved(id, libID string, err error, analysing bool, opponent string) {
	var view boardView
	have := false
	b.mu.Lock()
	if g := b.games[id]; g != nil {
		if err != nil {
			g.saveError = b.srv.say(err)
		} else {
			g.saved = libID
		}
		view, have = g.view(b.now()), true
	}
	b.mu.Unlock()
	if have {
		b.srv.hub.broadcastJSON(map[string]any{"t": "lgame", "game": view})
	}
	m := map[string]any{"t": "lgame.saved", "gameId": id, "analysing": analysing, "opponent": opponent}
	if err != nil {
		m["error"] = b.srv.say(err)
		log.Printf("live game %s: not saved: %v", id, err) // never the token: the errors don't carry it
	} else {
		m["id"] = libID
		log.Printf("live game %s: saved as %s", id, libID)
	}
	b.srv.hub.broadcastJSON(m)
}

// apiLichessGames is GET /api/lichess/games: every live or recently finished game.
func (s *Server) apiLichessGames(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"games": s.boards.views()})
}

// apiLichessGameAction is POST /api/lichess/games/{id}/{action}: an action proxied to Lichess. It isn't refused by
// the fair-play lock: it is the game itself.
func (s *Server) apiLichessGameAction(w http.ResponseWriter, r *http.Request) {
	id, action := r.PathValue("id"), r.PathValue("action")
	if !s.boards.playing(id) {
		s.fail(w, http.StatusNotFound, errNoLiveGame)
		return
	}
	token := s.lichessToken()
	if token == "" {
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	c := s.lichessClient(token)
	ctx := r.Context()
	var err error
	switch action {
	case "move":
		var body struct {
			UCI  string `json:"uci"`
			Draw bool   `json:"draw"`
		}
		if derr := decodeBody(w, r, &body); derr != nil {
			s.bodyError(w, derr, errExpected.With("example", `{"uci": "e2e4", "draw": true}`))
			return
		}
		if !lichess.ValidMove(body.UCI) {
			s.fail(w, http.StatusBadRequest, errBadLiveMove)
			return
		}
		err = c.BoardMove(ctx, id, body.UCI, body.Draw)
	case "resign":
		err = c.BoardResign(ctx, id)
	case "abort":
		err = c.BoardAbort(ctx, id)
	case "draw", "takeback":
		var body struct {
			Accept bool `json:"accept"`
		}
		if derr := decodeBody(w, r, &body); derr != nil {
			s.bodyError(w, derr, errExpected.With("example", `{"accept": true}`))
			return
		}
		if action == "draw" {
			err = c.BoardDraw(ctx, id, body.Accept)
		} else {
			err = c.BoardTakeback(ctx, id, body.Accept)
		}
	case "claim-victory":
		err = c.BoardClaimVictory(ctx, id)
	case "claim-draw":
		err = c.BoardClaimDraw(ctx, id)
	default:
		s.fail(w, http.StatusBadRequest, errLiveAction)
		return
	}
	s.boardAction(w, token, err)
}

// boardAction answers an action's outcome.
func (s *Server) boardAction(w http.ResponseWriter, token string, err error) {
	if err == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	s.lichessError(w, token, err, errNoLiveGame)
}

// lichessClient is a Lichess client with the app's address for the site and its User-Agent.
func (s *Server) lichessClient(token string) *lichess.Client {
	return &lichess.Client{BaseURL: s.sites.Lichess, UserAgent: s.userAgent(), Token: token}
}
