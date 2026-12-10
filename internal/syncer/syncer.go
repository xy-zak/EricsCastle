// Package syncer brings players' games from Lichess and Chess.com into the library: one sync at a time for the whole
// app (one Lichess stream; Chess.com takes one request at a time anyway), the others queued in order.
//
// A sync is incremental and resumable. Lichess's games stream oldest first from the player's cursor (the newest
// game's CreatedAt handled so far), which is saved every saveEvery games and whenever the sync ends, however it ends.
// Chess.com's come a month at a time: the months after the last one fetched in full, and that one again
// (chesscom.ToFetch); the month is saved as each is finished. A game already in the library is "seen", not added,
// and a game the library can't keep (a variant) is "skipped": both still move the cursor on.
//
// A search of a site's games (internal/search) or a look-up (adding a player) holds the site (Hold): a sync of it
// running then is paused, as a cancel stops it, and goes back to the front of the queue, to resume when the hold is
// released; meanwhile the other site's syncs may run.
//
// The syncer doesn't know the index, the analysis queue or the WebSocket: Options connects it to them.
package syncer

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"ericscastle/internal/chesscom"
	"ericscastle/internal/lichess"
	"ericscastle/internal/msg"
	"ericscastle/internal/store"
)

// Lichess is what a sync asks of Lichess (lichess.Client).
type Lichess interface {
	User(ctx context.Context, name string) (lichess.Profile, error)
	Games(ctx context.Context, user string, opt lichess.GamesOptions, fn func(lichess.Synced) error) error
	ExportIDs(ctx context.Context, ids []string, fn func(lichess.Synced) error) error
}

// ChessCom is what a sync asks of Chess.com (chesscom.Client).
type ChessCom interface {
	Profile(ctx context.Context, user string) (chesscom.Profile, error)
	Archives(ctx context.Context, user string) ([]chesscom.Month, error)
	Games(ctx context.Context, user string, m chesscom.Month) ([]chesscom.Game, error)
	EventName(ctx context.Context, g chesscom.Game) (string, error)
}

// Clients make a client for each sync (and each look-up), so every one is made with the settings of the moment (the
// User-Agent's contact address). onWait, when not nil, is to be told before a 429 is waited out.
type Clients struct {
	Lichess  func(onWait func(time.Duration)) Lichess
	ChessCom func(onWait func(time.Duration)) ChessCom
}

// Options connect the syncer to the app.
type Options struct {
	Store   *store.Store
	Clients Clients
	// Added is told of each game a sync adds, as soon as it's saved, with the PGN text it was saved as (the server
	// puts it in the index without reading it back).
	Added func(id, pgn string)
	// Analyse is given the games a player's sync added, newest first and at most MaxAnalyse of them, when the sync
	// ends (not when it's paused); never on the player's first sync, which may bring ten thousand games. It's
	// called with the syncer's lock held and must not call the syncer.
	Analyse func(ids []string)
	// OnState is told every change of a sync's state. It's called with the syncer's lock held (so states arrive in
	// order) and must not call the syncer.
	OnState func(State)
}

// MaxAnalyse is how many of the games a later sync adds go to auto-analyse at most.
const MaxAnalyse = 20

// saveEvery is how many Lichess games go by between two saves of the cursor.
const saveEvery = 50

// Sync states, as the WebSocket's sync message says them.
const (
	StateQueued    = "queued"
	StateRunning   = "running"
	StateWaiting   = "waiting" // a 429: the site asked us to slow down, until WaitUntil
	StateDone      = "done"
	StateError     = "error"
	StateCancelled = "cancelled"
)

// State is a player's sync: where it is and what it has done. Err is the sentence for StateError, said by whoever
// sends the state on (in the app's language at that moment).
type State struct {
	Site      string    `json:"site"`
	Name      string    `json:"name"`
	State     string    `json:"state"`
	Added     int       `json:"added"`
	Seen      int       `json:"seen"`
	Skipped   int       `json:"skipped"`
	Latest    time.Time `json:"latest,omitzero"` // the date of the newest game handled
	Month     string    `json:"month,omitempty"` // Chess.com: the month being fetched, "2023-03"
	Months    [2]int    `json:"months,omitzero"` // Chess.com: the months fetched so far, of how many
	WaitUntil time.Time `json:"waitUntil,omitzero"`
	Paused    bool      `json:"paused,omitempty"` // queued again after a search of its site paused it (Hold)
	Auto      bool      `json:"auto,omitempty"`   // started by Poll, not asked for: the page keeps quiet unless it brings games or fails
	Err       error     `json:"-"`
	Started   time.Time `json:"started,omitzero"`
	Finished  time.Time `json:"finished,omitzero"`
}

// Final is whether the sync has ended (done, error or cancelled).
func (s State) Final() bool {
	return s.State == StateDone || s.State == StateError || s.State == StateCancelled
}

// Sentinels the look-up's and a sync's sentences wrap, so the server can pick a status.
var (
	ErrNoPlayer    = errors.New("syncer: no such player")
	ErrUnreachable = errors.New("syncer: the site can't be reached")
)

var (
	errNoPlayer    = msg.New("server.sync.noPlayer", "There's no {site} player called “{name}”.")
	errClosed      = msg.New("server.sync.closed", "{site} has closed the account of {name}.")
	errUnreachable = msg.New("server.sync.unreachable", "Couldn't reach {site}: {why}")
	errBusy        = msg.New("server.sync.busy", "{site} is refusing requests for now (too many): try again later.")
	errSave        = msg.New("server.sync.save", "Couldn't save game {id}: {why}")
	errShutdown    = msg.New("server.sync.shutdown", "Eric's Castle is shutting down.")
)

// Syncer runs the syncs.
type Syncer struct {
	opt Options

	mu      sync.Mutex
	asking  chan struct{}     // one look-up (WithSite) at a time, so two can't ask a site at once; a send takes the turn
	states  map[string]*State // each player's newest state since the app started, by key
	queue   []*job
	running *job
	held    map[string]int // sites held by searches (Hold) and look-ups, and by how many
	working bool           // the worker goroutine is running
	closed  bool
	wg      sync.WaitGroup
}

type job struct {
	key, site string
	ctx       context.Context
	cancel    context.CancelFunc
	forget    bool          // the player was removed: their state goes when the sync ends
	paused    bool          // a Hold stopped it: it goes back to the queue's front
	finishing bool          // its work is over: a Hold waits for it rather than pausing it
	stopped   chan struct{} // closed once it has run
	added     []string      // a paused sync's games added before, carried into its resumption (auto-analyse)
}

func newJob(k, site string) *job {
	j := &job{key: k, site: site, stopped: make(chan struct{})}
	j.ctx, j.cancel = context.WithCancel(context.Background())
	return j
}

// New makes the syncer. Nothing runs until a sync is started.
func New(opt Options) *Syncer {
	return &Syncer{opt: opt, states: map[string]*State{}, held: map[string]int{}, asking: make(chan struct{}, 1)}
}

func key(site, name string) string { return site + "/" + strings.ToLower(name) }

// State is the player's newest sync state since the app started (false: none).
func (m *Syncer) State(site, name string) (State, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	st, ok := m.states[key(site, name)]
	if !ok {
		return State{}, false
	}
	return *st, true
}

// Start queues a sync of site's player name (any case) at the back, and returns its state. A player whose sync is
// queued or running already keeps that one. It wraps store.ErrNotFound for a player who isn't listed.
func (m *Syncer) Start(site, name string) (State, error) {
	p, err := m.opt.Store.Player(site, name)
	if err != nil {
		return State{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return State{}, errShutdown.With()
	}
	k := key(p.Site, p.Name)
	// (one running but cancelled is on its way out: a new one queues behind it; one being paused comes back)
	if r := m.running; r != nil && r.key == k && (r.ctx.Err() == nil || r.paused) || slices.ContainsFunc(m.queue, func(j *job) bool { return j.key == k }) {
		if st := m.states[k]; st != nil {
			if st.Auto { // someone asked for it now: it's theirs, with its progress shown
				st.Auto = false
				m.emit(st)
			}
			return *st, nil
		}
		// A job without its state (shouldn't happen): keep the one-job invariant rather than panic.
		st := &State{Site: p.Site, Name: p.Name, State: StateQueued}
		m.states[k] = st
		return *st, nil
	}
	m.queue = append(m.queue, newJob(k, p.Site))
	st := &State{Site: p.Site, Name: p.Name, State: StateQueued}
	m.states[k] = st
	m.emit(st)
	m.kick()
	return *st, nil
}

// Poll queues a sync of every listed player of site whose Auto is on, marked as one nobody asked for (State.Auto), for
// the server's ticker: one tick a minute while the app runs. It queues none when a sync of site is queued, running
// (a wait after a 429 is part of running) or held by a search or a look-up, so polls never stack and a site is never
// asked by two syncs at once; the next tick tries again. It returns how many it queued.
func (m *Syncer) Poll(site string) (int, error) {
	players, err := m.opt.Store.Players()
	if err != nil {
		return 0, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || m.held[site] > 0 || m.running != nil && m.running.site == site || slices.ContainsFunc(m.queue, func(j *job) bool { return j.site == site }) {
		return 0, nil
	}
	n := 0
	for _, p := range players {
		if p.Site != site || !p.Auto {
			continue
		}
		k := key(p.Site, p.Name)
		m.queue = append(m.queue, newJob(k, p.Site))
		st := &State{Site: p.Site, Name: p.Name, State: StateQueued, Auto: true}
		m.states[k] = st
		m.emit(st)
		n++
	}
	m.kick()
	return n, nil
}

// kick starts the worker, with m.mu held, if it isn't running and there's a sync it may run.
func (m *Syncer) kick() {
	if m.working || m.closed || slices.IndexFunc(m.queue, m.runnable) < 0 {
		return
	}
	m.working = true
	m.wg.Add(1)
	go m.work()
}

// runnable is whether j may run now: its site isn't held. With m.mu held.
func (m *Syncer) runnable(j *job) bool { return m.held[j.site] == 0 }

// Hold keeps site's syncs from running until release is called: one running is paused (stopped as a cancel stops
// it, so it saves where it got to) and put back at the front of the queue, queued with Paused set, and Hold
// returns once it has stopped. The other site's syncs go on meanwhile. Holds can overlap; release may be called
// more than once. ctx ends the wait (the hold is then released, and ctx's error returned).
func (m *Syncer) Hold(ctx context.Context, site string) (release func(), err error) {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil, errShutdown.With()
	}
	m.held[site]++
	var once sync.Once
	release = func() {
		once.Do(func() {
			m.mu.Lock()
			defer m.mu.Unlock()
			if m.held[site]--; m.held[site] <= 0 {
				delete(m.held, site)
			}
			m.kick()
		})
	}
	var stopped chan struct{}
	if j := m.running; j != nil && j.site == site {
		if !j.finishing && j.ctx.Err() == nil {
			j.paused = true
			j.cancel()
		}
		stopped = j.stopped
	}
	m.mu.Unlock()
	if stopped != nil {
		select {
		case <-stopped:
		case <-ctx.Done():
			release()
			return nil, ctx.Err()
		}
	}
	return release, nil
}

// Paused is the name of site's player whose sync a Hold paused and is waiting to resume, or "".
func (m *Syncer) Paused(site string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, j := range m.queue {
		if st := m.states[j.key]; j.site == site && st != nil && st.Paused {
			return st.Name
		}
	}
	return ""
}

// Cancel ends site's player name's sync, queued or running (a running one saves where it got to first). It is
// false when there was none.
func (m *Syncer) Cancel(site, name string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.cancel(key(site, name), false)
}

// Forget is Cancel for a player taken off the list: their state goes too.
func (m *Syncer) Forget(site, name string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	k := key(site, name)
	if !m.cancel(k, true) {
		delete(m.states, k)
	}
}

// cancel cancels job k with m.mu held. A queued job ends here; a running one ends in its goroutine.
func (m *Syncer) cancel(k string, forget bool) bool {
	found := false
	if j := m.running; j != nil && j.key == k && (j.ctx.Err() == nil || j.paused) {
		j.forget = forget
		j.paused = false // being paused, it ends cancelled instead
		j.cancel()
		found = true
	}
	i := slices.IndexFunc(m.queue, func(j *job) bool { return j.key == k })
	if i < 0 {
		return found
	}
	m.queue[i].cancel()
	m.queue = slices.Delete(m.queue, i, i+1)
	if st := m.states[k]; st != nil {
		st.State, st.Finished = StateCancelled, Now()
		m.emit(st)
		if forget {
			delete(m.states, k)
		}
	}
	return true
}

// Close cancels every sync and waits for the running one to save where it got to. Nothing starts after it.
func (m *Syncer) Close() {
	m.mu.Lock()
	m.closed = true
	for len(m.queue) > 0 {
		m.cancel(m.queue[0].key, false)
	}
	if m.running != nil {
		m.running.cancel()
	}
	m.mu.Unlock()
	m.wg.Wait()
}

// work runs the queue's syncs one after another, until it's empty.
func (m *Syncer) work() {
	defer m.wg.Done()
	for {
		m.mu.Lock()
		i := slices.IndexFunc(m.queue, m.runnable)
		if i < 0 {
			m.running, m.working = nil, false
			m.mu.Unlock()
			return
		}
		j := m.queue[i]
		m.queue = slices.Delete(m.queue, i, i+1)
		m.running = j
		st := m.states[j.key]
		if st == nil {
			// A job without its state (shouldn't happen): give the run somewhere to write rather than panic.
			st = &State{Site: j.site, Name: strings.TrimPrefix(j.key, j.site+"/"), State: StateQueued}
			m.states[j.key] = st
		}
		if st.State = StateRunning; !st.Paused { // a paused sync resumed keeps its start and its counts
			st.Started = Now()
		}
		st.Paused = false
		r := &run{m: m, job: j, st: st, added: j.added}
		m.emit(st)
		m.mu.Unlock()
		r.run()
		j.cancel()
		close(j.stopped)
	}
}

// emit tells OnState about st (a copy), with m.mu held.
func (m *Syncer) emit(st *State) {
	if m.opt.OnState != nil {
		m.opt.OnState(*st)
	}
}

// Now is a sync's or a search's clock: UTC, to the second.
func Now() time.Time { return time.Now().UTC().Truncate(time.Second) }

// WakeAfter arms *wake to run clear after d, stopping the old timer first. The caller holds the lock that guards
// wake, so a run that ends meanwhile can't leave a timer behind.
func WakeAfter(wake **time.Timer, d time.Duration, clear func()) {
	if *wake != nil {
		(*wake).Stop()
	}
	*wake = time.AfterFunc(d, clear)
}

// run is one sync while it runs.
type run struct {
	m     *Syncer
	job   *job
	st    *State // m.states' entry: read and changed with m.mu held
	p     store.Player
	added []string // the games added, oldest first (a paused sync's before it was paused too)
	ended bool     // the sync's final state is out: a late timer says nothing
	wake  *time.Timer
}

// update changes the run's state with fn and tells OnState. A run whose state has been replaced (a new sync
// queued for the same player after this one was cancelled) says nothing more: the newest request wins.
func (r *run) update(fn func(*State)) {
	r.m.mu.Lock()
	defer r.m.mu.Unlock()
	if r.ended || r.m.states[r.job.key] != r.st {
		return
	}
	fn(r.st)
	r.m.emit(r.st)
}

// waiting is the clients' onWait: the site asked us to slow down (429), so the state says until when. It goes back
// to running when the wait is over, or as soon as a game comes.
func (r *run) waiting(d time.Duration) {
	until := time.Now().Add(d).UTC().Truncate(time.Second)
	r.m.mu.Lock()
	defer r.m.mu.Unlock()
	if r.ended || r.m.states[r.job.key] != r.st {
		return
	}
	r.st.State, r.st.WaitUntil = StateWaiting, until
	r.m.emit(r.st)
	WakeAfter(&r.wake, d, func() {
		r.update(func(st *State) {
			if st.State == StateWaiting {
				st.State, st.WaitUntil = StateRunning, time.Time{}
			}
		})
	})
}

func (r *run) run() {
	ctx := r.job.ctx
	m := r.m
	first := false
	p, err := m.opt.Store.Player(r.st.Site, r.st.Name)
	if err == nil {
		r.p = p
		first = p.Synced.IsZero()
		switch p.Site {
		case store.Lichess:
			err = r.lichess(ctx)
		case store.ChessCom:
			err = r.chesscom(ctx)
		default:
			err = fmt.Errorf("syncer: no site %q", p.Site)
		}
	}
	m.mu.Lock()
	r.job.finishing = true
	m.mu.Unlock()
	if p.Site != "" && err == nil && ctx.Err() == nil {
		_, err = m.opt.Store.UpdatePlayer(p.Site, p.Name, func(p *store.Player) { p.Synced = time.Now().UTC() })
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if r.wake != nil {
		r.wake.Stop()
	}
	st := r.st
	st.WaitUntil = time.Time{}
	if r.job.paused && !m.closed {
		// back to the front of the queue, to go on from where it saved when the hold is released
		j := newJob(r.job.key, r.job.site)
		j.added = r.added
		m.queue = slices.Insert(m.queue, 0, j)
		st.State, st.Paused = StateQueued, true
		m.emit(st)
		r.ended = true
		return
	}
	if !first && len(r.added) > 0 && m.opt.Analyse != nil {
		ids := slices.Clone(r.added[max(0, len(r.added)-MaxAnalyse):])
		slices.Reverse(ids)
		m.opt.Analyse(ids)
	}
	st.Finished = Now()
	switch {
	case ctx.Err() != nil:
		st.State = StateCancelled
	case err != nil:
		st.State, st.Err = StateError, err
	default:
		st.State = StateDone
	}
	if m.states[r.job.key] == st { // not a sync queued since (the player cancelled and started again)
		m.emit(st)
	}
	r.ended = true
	if r.job.forget && m.states[r.job.key] == st { // not a sync queued since (the player added again)
		delete(m.states, r.job.key)
	}
}

// progress counts one game handled, played at t.
func (r *run) progress(count *int, t time.Time) {
	r.update(func(st *State) {
		*count++
		if t.After(st.Latest) {
			st.Latest = t
		}
		if st.State == StateWaiting {
			st.State, st.WaitUntil = StateRunning, time.Time{}
		}
	})
}

// add saves a game the site gave and counts it: added, or seen when it's in the library already. A game whose id
// the store refuses is skipped.
func (r *run) add(id, pgn string, t time.Time) error {
	err := r.m.opt.Store.AddGame(id, []byte(pgn))
	switch {
	case errors.Is(err, store.ErrExists):
		r.progress(&r.st.Seen, t)
	case errors.Is(err, store.ErrInvalid):
		r.progress(&r.st.Skipped, t)
	case err != nil:
		return errSave.With("id", id, "why", err)
	default:
		r.added = append(r.added, id)
		if r.m.opt.Added != nil {
			r.m.opt.Added(id, pgn)
		}
		r.progress(&r.st.Added, t)
	}
	return nil
}

// siteError is err from a site's client as a sentence; ctx's own error and our sentences stay as they are.
func (r *run) siteError(ctx context.Context, err error, closed bool) error {
	return siteError(ctx, err, r.p.Site, r.p.Name, closed)
}

// SiteError is err from a site's client (asked about site's player name) as the sync says it: a sentence wrapping
// ErrNoPlayer or ErrUnreachable. ctx's own error and errors that are sentences already stay as they are.
func SiteError(ctx context.Context, err error, site, name string) error {
	return siteError(ctx, err, site, name, false)
}

func siteError(ctx context.Context, err error, site, name string, closed bool) error {
	var m *msg.Error
	switch {
	case ctx.Err() != nil || errors.As(err, &m):
		return err
	case errors.Is(err, lichess.ErrNoPlayer), errors.Is(err, chesscom.ErrNoPlayer):
		if closed {
			return errClosed.Wrap(ErrNoPlayer, "name", name, "site", store.SiteName(site))
		}
		return errNoPlayer.Wrap(ErrNoPlayer, "name", name, "site", store.SiteName(site))
	case errors.Is(err, lichess.ErrBusy), errors.Is(err, chesscom.ErrBusy):
		return errBusy.Wrap(ErrUnreachable, "site", store.SiteName(site))
	}
	return errUnreachable.Wrap(ErrUnreachable, "site", store.SiteName(site), "why", err)
}

// ratings are a profile's ratings as the library keeps them.
func ratings[R any](in map[string]R, rating func(R) int) map[string]int {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]int, len(in))
	for speed, r := range in {
		out[speed] = rating(r)
	}
	return out
}

// WithSite runs fn, which asks site something for a person waiting on the answer (a look-up, a player card), with
// the site held: a running sync of it pauses (saving its cursor) while fn asks, and goes on after. Only one fn runs
// at a time, so two such questions can't be two requests at once; a second waits its turn, as long as ctx allows.
// fn's error, or ctx's if it ended the wait, is returned.
func (m *Syncer) WithSite(ctx context.Context, site string, fn func(ctx context.Context) error) error {
	select {
	case m.asking <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	defer func() { <-m.asking }()
	release, err := m.Hold(ctx, site)
	if err != nil {
		return err
	}
	defer release()
	return fn(ctx)
}

// Lookup asks site about player name, for adding them: the player as the library keeps them, with the site's
// spelling of the name. Its errors are sentences that wrap ErrNoPlayer (no such player) or ErrUnreachable.
func (m *Syncer) Lookup(ctx context.Context, site, name string) (store.Player, error) {
	p := store.Player{Site: site, Name: name}
	err := m.WithSite(ctx, site, func(ctx context.Context) error {
		switch site {
		case store.Lichess:
			prof, err := m.opt.Clients.Lichess(nil).User(ctx, name)
			if err != nil {
				return siteError(ctx, err, site, name, false)
			}
			setLichess(&p, prof)
		case store.ChessCom:
			prof, err := m.opt.Clients.ChessCom(nil).Profile(ctx, name)
			if err != nil {
				return siteError(ctx, err, site, name, false)
			}
			setChessCom(&p, prof)
		default:
			return fmt.Errorf("syncer: no site %q", site)
		}
		return nil
	})
	if err != nil {
		return p, err
	}
	if p.Name == "" || !strings.EqualFold(p.Name, name) {
		p.Name = name // a profile that doesn't spell the name: the one asked for
	}
	return p, nil
}

func setLichess(p *store.Player, prof lichess.Profile) {
	p.Name, p.Title, p.URL = prof.Name, prof.Title, prof.URL
	p.Ratings = ratings(prof.Ratings, func(r lichess.Rating) int { return r.Rating })
}

func setChessCom(p *store.Player, prof chesscom.Profile) {
	p.Name, p.Title, p.URL = prof.Name, prof.Title, prof.URL
	p.Ratings = ratings(prof.Ratings, func(r chesscom.Rating) int { return r.Rating })
}

// refresh saves what a profile says now (title, address, ratings); the name stays as it was listed.
func (r *run) refresh(set func(*store.Player)) error {
	p, err := r.m.opt.Store.UpdatePlayer(r.p.Site, r.p.Name, func(p *store.Player) {
		name := p.Name
		set(p)
		p.Name = name
	})
	if err == nil {
		r.p = p
	}
	return err
}
