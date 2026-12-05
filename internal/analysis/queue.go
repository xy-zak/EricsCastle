package analysis

import (
	"context"
	"errors"
	"slices"
	"sync"
	"time"

	"ericscastle/internal/msg"
)

// The queue: one serial queue of passes on the work engine. Each position is its own search, so a bot move (which
// the server's Gate lets go first) waits at most one position's search; the server's Engine also stops the search in
// flight for it and searches that position again (internal/server's gate), so the bot doesn't wait even that long. A game asked for on its own (Analyse game)
// goes to the front; Analyse all and auto-analyse go to the back. Cancelling, a game deleted or changed, an engine
// that goes away and Close all end jobs cleanly.

// Job states, as the WebSocket's analysis message says them.
const (
	StateQueued    = "queued"
	StateRunning   = "running"
	StateDone      = "done"
	StateError     = "error"
	StateCancelled = "cancelled"
)

// ErrGone is what QueueOptions.Load and Save wrap when the game no longer exists (deleted): the job is cancelled.
var ErrGone = errors.New("analysis: the game is gone")

// errReplaced cancels a running job that a new request for the same game (another preset) replaces.
var errReplaced = errors.New("analysis: replaced")

// errEngineGone: the engine stopped being usable, so the whole queue ends.
var errEngineGone = errors.New("analysis: the engine can't be used")

// errKeptChanging: the game's file changed during every pass (maxPasses of them), so no analysis is of it as it is.
var errKeptChanging = msg.New("server.analysis.keptChanging", "This game kept changing while it was being analysed: analyse it again.")

// maxPasses is how many passes a job makes at most when the game's file changes during them.
const maxPasses = 4

// Event is one game's progress.
type Event struct {
	ID     string
	State  string // StateQueued … StateCancelled
	Ply    int    // plies analysed so far
	Plies  int    // the game's plies
	Preset string
	Err    error   // why, for StateError (a sentence)
	Points []Point // StateRunning: the positions searched so far, from the start (a copy), for the growing graph
}

// Running is the job being analysed now.
type Running struct {
	ID     string  `json:"id"`
	Ply    int     `json:"ply"`
	Plies  int     `json:"plies"`
	Preset string  `json:"preset"`
	Points []Point `json:"points"` // the positions searched so far, from the start
}

// State is the queue: the running job, the waiting games in order, whether the running job is an auto job, and why
// it waits (Paused: "fairplay" while a Lichess game is in progress).
type State struct {
	Running *Running `json:"running"`
	Queued  []string `json:"queued"`
	Auto    bool     `json:"auto"`
	Paused  string   `json:"paused,omitempty"`
}

// QueueOptions connect the queue to the app. The callbacks OnEvent and OnQueue are called with the queue's lock held
// (so they arrive in order) and must not call the queue.
type QueueOptions struct {
	Engine Engine
	// Ready is the engine's name when it can be used now, else why not (a sentence).
	Ready func() (string, error)
	// Load reads a game's start and mainline; Save keeps its analysis. Both wrap ErrGone for a deleted game.
	Load func(id string) (Game, error)
	Save func(id string, a *Analysis) error
	// Gate is called before every search and may wait (the bot's move goes first).
	Gate    func(ctx context.Context) error
	OnEvent func(Event)
	OnQueue func(State)
	// Throttle is how often a running job reports its progress at most (default 250 ms: about 4 a second).
	Throttle time.Duration
	// Now is the clock for Analysis.Created (tests); nil is time.Now.
	Now func() time.Time
}

type job struct {
	id     string
	preset string
	auto   bool // auto-analyse: dropped when it's turned off
	notify bool // added on its own (Add, not auto): gets queued and cancelled events (bulk adds send one queue message)
}

type current struct {
	job
	cancel   context.CancelCauseFunc
	ply      int
	plies    int
	points   []Point // the positions searched so far in this pass: points[k] is the one after k moves
	lastSent time.Time
}

// Queue runs analysis jobs one at a time.
type Queue struct {
	opts   QueueOptions
	ctx    context.Context
	stop   context.CancelFunc
	done   chan struct{}
	wake   chan struct{}
	mu     sync.Mutex
	jobs   []job
	cur    *current
	paused string // why searches wait ("fairplay": a Lichess game in progress), or ""
	closed bool
}

// NewQueue starts the queue's worker.
func NewQueue(opts QueueOptions) *Queue {
	if opts.Throttle <= 0 {
		opts.Throttle = 250 * time.Millisecond
	}
	ctx, stop := context.WithCancel(context.Background())
	q := &Queue{opts: opts, ctx: ctx, stop: stop, done: make(chan struct{}), wake: make(chan struct{}, 1)}
	go q.work()
	return q
}

// Add queues one game. front puts it first (Analyse game); otherwise it goes last. A game already running or
// queued with the same preset stays where it is (moved to the front when front), and added is false. A game
// running with another preset is restarted with the new one when front. position is how many jobs are ahead of
// it (0: running, or next).
func (q *Queue) Add(id, preset string, front, auto bool) (position int, added bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.closed {
		return 0, false
	}
	if c := q.cur; c != nil && c.id == id {
		if c.preset == preset || !front {
			c.notify = c.notify || front
			return 0, false
		}
		c.cancel(errReplaced)
	}
	ahead := 0
	if q.cur != nil && q.cur.id != id {
		ahead = 1
	}
	if i := slices.IndexFunc(q.jobs, func(j job) bool { return j.id == id }); i >= 0 {
		j := q.jobs[i]
		if !front {
			return ahead + i, false
		}
		same := j.preset == preset
		q.jobs = slices.Delete(q.jobs, i, i+1)
		j.preset, j.auto, j.notify = preset, false, true
		q.jobs = slices.Insert(q.jobs, 0, j)
		q.changed()
		return ahead, !same
	}
	j := job{id: id, preset: preset, auto: auto, notify: !auto}
	if front {
		q.jobs = slices.Insert(q.jobs, 0, j)
		position = ahead
	} else {
		q.jobs = append(q.jobs, j)
		position = ahead + len(q.jobs) - 1
	}
	if j.notify {
		q.event(Event{ID: id, State: StateQueued, Preset: preset})
	}
	q.changed()
	q.poke()
	return position, true
}

// AddMany queues games at the back (Analyse all, auto-analyse), skipping those already queued or running, and
// returns how many it added. It sends one queue message, not one per game. Added by hand (auto false), a game
// already there as an auto job stops being one, so turning auto-analyse off doesn't drop it.
func (q *Queue) AddMany(ids []string, preset string, auto bool) int {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.closed {
		return 0
	}
	have := make(map[string]int, len(q.jobs)+1) // id → its index in q.jobs, or -1 when running
	for i, j := range q.jobs {
		have[j.id] = i
	}
	if q.cur != nil {
		have[q.cur.id] = -1
	}
	n, changed := 0, false
	for _, id := range ids {
		if i, ok := have[id]; ok {
			if !auto {
				if i < 0 && q.cur.auto {
					q.cur.auto, changed = false, true
				} else if i >= 0 && q.jobs[i].auto {
					q.jobs[i].auto, changed = false, true
				}
			}
			continue
		}
		have[id] = len(q.jobs)
		q.jobs = append(q.jobs, job{id: id, preset: preset, auto: auto})
		n++
	}
	if n > 0 || changed {
		q.changed()
	}
	if n > 0 {
		q.poke()
	}
	return n
}

// SetAutoPreset makes the waiting auto jobs use preset (the settings' analysis depth changed). Jobs asked for by
// hand keep theirs, and the running job finishes with its own.
func (q *Queue) SetAutoPreset(preset string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for i := range q.jobs {
		if q.jobs[i].auto {
			q.jobs[i].preset = preset
		}
	}
}

// Cancel ends game id's job, queued or running. It reports whether there was one.
func (q *Queue) Cancel(id string) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.cancelLocked(func(j job) bool { return j.id == id })
}

// CancelAll ends every job.
func (q *Queue) CancelAll() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.cancelLocked(func(job) bool { return true })
}

// DropAuto ends the auto-analyse jobs (auto-analyse was turned off).
func (q *Queue) DropAuto() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.cancelLocked(func(j job) bool { return j.auto })
}

func (q *Queue) cancelLocked(match func(job) bool) bool {
	found := false
	kept := q.jobs[:0]
	for _, j := range q.jobs {
		if !match(j) {
			kept = append(kept, j)
			continue
		}
		found = true
		if j.notify {
			q.event(Event{ID: j.id, State: StateCancelled, Preset: j.preset})
		}
	}
	clear(q.jobs[len(kept):])
	q.jobs = kept
	if c := q.cur; c != nil && match(c.job) {
		found = true
		c.cancel(context.Canceled) // the worker sends its cancelled event
	}
	if found {
		q.changed()
	}
	return found
}

// SetPaused says why the queue's searches wait ("" : they don't). The server sets it while a Lichess game is in
// progress; the UI shows it. The job keeps its place: it goes on when the reason is gone.
func (q *Queue) SetPaused(reason string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.paused == reason {
		return
	}
	q.paused = reason
	q.changed()
}

// State is the queue now.
func (q *Queue) State() State {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.stateLocked()
}

// Has reports whether game id is queued or running.
func (q *Queue) Has(id string) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.cur != nil && q.cur.id == id || slices.ContainsFunc(q.jobs, func(j job) bool { return j.id == id })
}

func (q *Queue) stateLocked() State {
	s := State{Queued: make([]string, 0, len(q.jobs)), Paused: q.paused}
	for _, j := range q.jobs {
		s.Queued = append(s.Queued, j.id)
	}
	if c := q.cur; c != nil {
		s.Running = &Running{ID: c.id, Ply: c.ply, Plies: c.plies, Preset: c.preset, Points: slices.Clone(c.points)}
		s.Auto = c.auto
	}
	return s
}

// Close ends the running job and the worker, and waits for it. Nothing is sent after it.
func (q *Queue) Close() {
	q.mu.Lock()
	if q.closed {
		q.mu.Unlock()
		return
	}
	q.closed = true
	q.jobs = nil
	if q.cur != nil {
		q.cur.cancel(context.Canceled)
	}
	q.mu.Unlock()
	q.stop()
	<-q.done
}

func (q *Queue) poke() {
	select {
	case q.wake <- struct{}{}:
	default:
	}
}

func (q *Queue) event(e Event) {
	if q.opts.OnEvent != nil && !q.closed {
		q.opts.OnEvent(e)
	}
}

func (q *Queue) changed() {
	if q.opts.OnQueue != nil && !q.closed {
		q.opts.OnQueue(q.stateLocked())
	}
}

func (q *Queue) work() {
	defer close(q.done)
	for {
		q.mu.Lock()
		if q.closed {
			q.mu.Unlock()
			return
		}
		if len(q.jobs) == 0 {
			q.mu.Unlock()
			select {
			case <-q.ctx.Done():
				return
			case <-q.wake:
			}
			continue
		}
		j := q.jobs[0]
		q.jobs = slices.Delete(q.jobs, 0, 1)
		ctx, cancel := context.WithCancelCause(q.ctx)
		q.cur = &current{job: j, cancel: cancel}
		q.mu.Unlock()

		err := q.run(ctx, j)
		cancel(nil)

		q.mu.Lock()
		q.cur = nil
		if errors.Is(err, errEngineGone) {
			// Nothing else can run: the rest of the queue ends too.
			for _, w := range q.jobs {
				if w.notify {
					q.event(Event{ID: w.id, State: StateCancelled, Preset: w.preset})
				}
			}
			q.jobs = nil
		}
		q.changed()
		q.mu.Unlock()
	}
}

// run is one job. It sends the job's events; its error is errEngineGone when the queue should end.
func (q *Queue) run(ctx context.Context, j job) error {
	end := func(state string, why error) {
		q.mu.Lock()
		defer q.mu.Unlock()
		e := Event{ID: j.id, State: state, Preset: j.preset, Err: why}
		if c := q.cur; c != nil {
			e.Ply, e.Plies = c.ply, c.plies
			if state == StateDone {
				e.Ply = c.plies
			}
		}
		q.event(e)
	}
	name, err := q.opts.Ready()
	if err != nil {
		end(StateError, err)
		return errEngineGone
	}
	for attempt := 0; ; attempt++ {
		g, err := q.opts.Load(j.id)
		if err != nil {
			if errors.Is(err, ErrGone) {
				end(StateCancelled, nil)
				return nil
			}
			end(StateError, err)
			return nil
		}
		q.progress(j, 0, len(g.Moves), nil, true)
		pass := Pass{
			Engine: q.opts.Engine, EngineName: name, Preset: j.preset, Gate: q.opts.Gate, Now: q.opts.Now,
			Progress: func(ply, plies int, pt Point) { q.progress(j, ply, plies, &pt, false) },
		}
		cancelled := func() error {
			if !errors.Is(context.Cause(ctx), errReplaced) && q.ctx.Err() == nil {
				end(StateCancelled, nil)
			}
			return nil
		}
		a, err := pass.Run(ctx, g)
		if err != nil {
			if ctx.Err() != nil {
				return cancelled()
			}
			if _, rerr := q.opts.Ready(); rerr != nil {
				end(StateError, rerr)
				return errEngineGone
			}
			end(StateError, err)
			return nil
		}
		// Cancelled (or closed) as the pass ended: nothing is saved.
		if ctx.Err() != nil {
			return cancelled()
		}
		// The game's file may have changed during the pass: analyse it again from the start (a few times at most;
		// then the job ends in an error, saving nothing, as an analysis of an older version would be stale).
		now, err := q.opts.Load(j.id)
		if errors.Is(err, ErrGone) {
			end(StateCancelled, nil)
			return nil
		}
		if err == nil && MovesHash(now) != a.Moves {
			if attempt+1 < maxPasses {
				continue
			}
			end(StateError, errKeptChanging.With())
			return nil
		}
		if ctx.Err() != nil {
			return cancelled()
		}
		if err := q.opts.Save(j.id, a); err != nil {
			if errors.Is(err, ErrGone) {
				end(StateCancelled, nil)
			} else {
				end(StateError, err)
			}
			return nil
		}
		end(StateDone, nil)
		return nil
	}
}

// progress records the running job's ply and the position just searched (pt, none when first: a pass starts again
// from nothing) and reports them, at most every Throttle (and always when first). Every event carries all the points
// so far, so a throttled one loses nothing and a window that comes in late sees the graph as far as it has grown.
func (q *Queue) progress(j job, ply, plies int, pt *Point, first bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	c := q.cur
	if c == nil || c.id != j.id {
		return
	}
	c.ply, c.plies = ply, plies
	if first {
		c.points = nil
	}
	if pt != nil && ply == len(c.points) {
		c.points = append(c.points, *pt)
	}
	if !first && time.Since(c.lastSent) < q.opts.Throttle && ply < plies {
		return
	}
	c.lastSent = time.Now()
	q.event(Event{ID: j.id, State: StateRunning, Ply: ply, Plies: plies, Preset: j.preset, Points: slices.Clone(c.points)})
	q.changed()
}
