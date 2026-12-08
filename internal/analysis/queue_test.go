package analysis

import (
	"context"
	"errors"
	"math"
	"reflect"
	"slices"
	"sync"
	"testing"
	"time"
)

// host is the app side of a queue under test: games, saved analyses, events.
type host struct {
	mu      sync.Mutex
	games   map[string]Game
	saved   map[string]*Analysis
	events  []Event
	states  []State
	ready   error
	onLoad  func(id string, n int) // called on each Load (n counts per id)
	onSave  func(id string)        // called as each Save starts
	plies   func(id string) int    // the queue's Plies, when set
	now     func() time.Time       // the queue's clock, when set
	loads   map[string]int
	engine  *fakeEngine
	gateMu  sync.Mutex
	gateErr error
	closed  chan struct{} // a closed gate: searches wait until it's opened
}

var short = Game{Moves: []string{"e2e4", "e7e5", "g1f3", "b8c6"}}

func newHost(ids ...string) *host {
	h := &host{games: map[string]Game{}, saved: map[string]*Analysis{}, loads: map[string]int{}, engine: &fakeEngine{delay: 5 * time.Millisecond}}
	for _, id := range ids {
		h.games[id] = short
	}
	return h
}

func (h *host) queue(t *testing.T) *Queue {
	q := NewQueue(QueueOptions{
		Engine: h.engine,
		Ready: func() (string, error) {
			h.mu.Lock()
			defer h.mu.Unlock()
			return "Fake", h.ready
		},
		Load: func(id string) (Game, error) {
			h.mu.Lock()
			h.loads[id]++
			n, f := h.loads[id], h.onLoad
			h.mu.Unlock()
			if f != nil {
				f(id, n)
			}
			h.mu.Lock()
			defer h.mu.Unlock()
			g, ok := h.games[id]
			if !ok {
				return Game{}, ErrGone
			}
			return g, nil
		},
		Save: func(id string, a *Analysis) error {
			if h.onSave != nil {
				h.onSave(id)
			}
			h.mu.Lock()
			defer h.mu.Unlock()
			if _, ok := h.games[id]; !ok {
				return ErrGone
			}
			h.saved[id] = a
			return nil
		},
		Gate: func(ctx context.Context) error {
			h.gateMu.Lock()
			ch := h.closed
			h.gateMu.Unlock()
			if ch == nil {
				return nil
			}
			select {
			case <-ch:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		},
		OnEvent: func(e Event) {
			h.mu.Lock()
			h.events = append(h.events, e)
			h.mu.Unlock()
		},
		OnQueue: func(s State) {
			h.mu.Lock()
			h.states = append(h.states, s)
			h.mu.Unlock()
		},
		Throttle: 50 * time.Millisecond,
		Plies:    h.plies,
		Now:      h.now,
	})
	t.Cleanup(q.Close)
	return q
}

// waitFor waits until cond holds (checked with the host locked), at most a few seconds.
func (h *host) waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		h.mu.Lock()
		ok := cond()
		h.mu.Unlock()
		if ok {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s; events %+v", what, h.snapshot())
}

func (h *host) snapshot() []Event {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Clone(h.events)
}

// order is the ids in the order they reached state.
func (h *host) order(state string) []string {
	var out []string
	for _, e := range h.snapshot() {
		if e.State == state {
			out = append(out, e.ID)
		}
	}
	return out
}

func (h *host) shut() {
	h.gateMu.Lock()
	h.closed = make(chan struct{})
	h.gateMu.Unlock()
}

func (h *host) open() {
	h.gateMu.Lock()
	if h.closed != nil {
		close(h.closed)
		h.closed = nil
	}
	h.gateMu.Unlock()
}

func TestQueueOrder(t *testing.T) {
	h := newHost("a", "b", "c", "d", "e")
	h.shut() // nothing gets past its first search until opened
	q := h.queue(t)
	if n := q.AddMany([]string{"a", "b", "c"}, "quick", true); n != 3 {
		t.Fatalf("added %d", n)
	}
	h.waitFor(t, "a running", func() bool { return len(h.events) > 0 && h.events[0].State == StateRunning })
	if s := q.State(); s.Running == nil || s.Running.ID != "a" || !slices.Equal(s.Queued, []string{"b", "c"}) || !s.Auto {
		t.Fatalf("state %+v", s)
	}
	// Analyse game: to the front, before the auto jobs; again with the same preset: nothing new.
	if pos, added := q.Add("d", "standard", true, false); !added || pos != 1 {
		t.Errorf("d: position %d, added %v", pos, added)
	}
	if pos, added := q.Add("d", "standard", true, false); added || pos != 1 {
		t.Errorf("d again: position %d, added %v", pos, added)
	}
	if pos, added := q.Add("a", "quick", true, false); added || pos != 0 {
		t.Errorf("a (running) again: position %d, added %v", pos, added)
	}
	// Analyse all selected: to the back, skipping what's queued.
	if n := q.AddMany([]string{"c", "e"}, "quick", false); n != 1 {
		t.Errorf("analyse all added %d", n)
	}
	if pos, _ := q.Add("e", "quick", false, false); pos != 4 {
		t.Errorf("e is %d ahead", pos)
	}
	if s := q.State(); !slices.Equal(s.Queued, []string{"d", "b", "c", "e"}) {
		t.Errorf("queued %v", s.Queued)
	}
	h.open()
	h.waitFor(t, "all done", func() bool { return len(h.saved) == 5 })
	if got := h.order(StateDone); !slices.Equal(got, []string{"a", "d", "b", "c", "e"}) {
		t.Errorf("done in order %v", got)
	}
	if h.saved["d"].Preset != "standard" || h.saved["a"].Preset != "quick" || h.saved["d"].Engine != "Fake" {
		t.Errorf("presets %s %s", h.saved["d"].Preset, h.saved["a"].Preset)
	}
	// Only d was asked for on its own: it alone gets a queued event; every job gets running and done.
	if got := h.order(StateQueued); !slices.Equal(got, []string{"d"}) {
		t.Errorf("queued events %v", got)
	}
	h.waitFor(t, "idle", func() bool { s := h.states[len(h.states)-1]; return s.Running == nil && len(s.Queued) == 0 })
	// The pass runs one search per position, with ucinewgame first.
	reqs := h.engine.requests()
	if len(reqs) != 25 || !reqs[0].NewGame || reqs[1].NewGame || !reqs[5].NewGame {
		t.Errorf("%d searches", len(reqs))
	}
}

func TestQueueCancel(t *testing.T) {
	h := newHost("a", "b", "c")
	h.shut()
	q := h.queue(t)
	q.Add("a", "quick", true, false)
	q.Add("b", "quick", false, false)
	q.AddMany([]string{"c"}, "quick", true)
	h.waitFor(t, "a running", func() bool { return len(h.events) > 1 })
	if !q.Cancel("b") || q.Cancel("zzz") {
		t.Error("cancel queued")
	}
	if !q.Cancel("a") {
		t.Error("cancel running")
	}
	h.waitFor(t, "a cancelled", func() bool {
		return slices.ContainsFunc(h.events, func(e Event) bool { return e.ID == "a" && e.State == StateCancelled })
	})
	if got := h.order(StateCancelled); !slices.Equal(got, []string{"b", "a"}) {
		t.Errorf("cancelled %v", got)
	}
	h.waitFor(t, "c running", func() bool { s := h.states[len(h.states)-1]; return s.Running != nil && s.Running.ID == "c" })
	q.CancelAll()
	h.open()
	h.waitFor(t, "idle", func() bool { s := h.states[len(h.states)-1]; return s.Running == nil && len(s.Queued) == 0 })
	if len(h.saved) != 0 {
		t.Errorf("saved %v", h.saved)
	}
	// A running job asked for again with another preset starts again with it.
	h.shut()
	q.Add("a", "quick", true, false)
	h.waitFor(t, "a running again", func() bool { s := h.states[len(h.states)-1]; return s.Running != nil && s.Running.ID == "a" })
	q.Add("a", "deep", true, false)
	h.open()
	h.waitFor(t, "a saved", func() bool { return h.saved["a"] != nil })
	if h.saved["a"].Preset != "deep" {
		t.Errorf("preset %s", h.saved["a"].Preset)
	}
}

func TestQueueGameGoneOrChanged(t *testing.T) {
	h := newHost("gone", "changed", "fine")
	h.onLoad = func(id string, n int) {
		h.mu.Lock()
		defer h.mu.Unlock()
		switch {
		case id == "gone" && n == 2: // deleted during its pass
			delete(h.games, "gone")
		case id == "changed" && n == 2: // its file changed during its pass: analysed again
			h.games["changed"] = Game{Moves: []string{"d2d4", "d7d5"}}
		}
	}
	q := h.queue(t)
	q.AddMany([]string{"gone", "changed", "fine"}, "quick", false)
	h.waitFor(t, "fine saved", func() bool { return h.saved["fine"] != nil })
	if h.saved["gone"] != nil {
		t.Error("a deleted game's analysis was saved")
	}
	if a := h.saved["changed"]; a == nil || a.Moves != MovesHash(Game{Moves: []string{"d2d4", "d7d5"}}) || len(a.Plies) != 2 {
		t.Errorf("changed game: %+v", a)
	}
	if got := h.order(StateCancelled); !slices.Equal(got, []string{"gone"}) {
		t.Errorf("cancelled %v", got)
	}
	// A game that isn't there at all.
	q.Add("never", "quick", true, false)
	h.waitFor(t, "never cancelled", func() bool {
		return slices.ContainsFunc(h.events, func(e Event) bool { return e.ID == "never" && e.State == StateCancelled })
	})
}

func TestQueueEngineGone(t *testing.T) {
	h := newHost("a", "b", "c")
	h.shut()
	q := h.queue(t)
	q.Add("a", "quick", true, false)
	q.Add("b", "quick", false, false)
	q.AddMany([]string{"c"}, "quick", true)
	h.waitFor(t, "a running", func() bool { return len(h.events) > 1 })
	gone := errors.New("The engine isn't installed yet.")
	h.mu.Lock()
	h.ready = gone
	h.mu.Unlock()
	h.engine.mu.Lock()
	h.engine.fail = gone
	h.engine.mu.Unlock()
	h.open()
	h.waitFor(t, "idle", func() bool { s := h.states[len(h.states)-1]; return s.Running == nil && len(s.Queued) == 0 })
	ev := h.snapshot()
	var errs []Event
	for _, e := range ev {
		if e.State == StateError {
			errs = append(errs, e)
		}
	}
	if len(errs) != 1 || errs[0].ID != "a" || errs[0].Err != gone {
		t.Errorf("errors %+v", errs)
	}
	if got := h.order(StateCancelled); !slices.Equal(got, []string{"b"}) { // c was an auto job: no event of its own
		t.Errorf("cancelled %v", got)
	}
}

func TestQueueDropAutoAndClose(t *testing.T) {
	h := newHost("a", "b", "c")
	h.shut()
	q := h.queue(t)
	q.AddMany([]string{"a", "b"}, "quick", true)
	q.Add("c", "quick", false, false)
	h.waitFor(t, "a running", func() bool { return len(h.events) > 0 })
	q.DropAuto()
	h.waitFor(t, "only c left", func() bool {
		s := h.states[len(h.states)-1]
		return slices.Equal(s.Queued, []string{"c"}) || s.Running != nil && s.Running.ID == "c"
	})
	if !q.Has("c") || q.Has("b") {
		t.Error("Has")
	}
	// Close while c runs: no more events, nothing saved, Close returns.
	h.waitFor(t, "c running", func() bool { s := h.states[len(h.states)-1]; return s.Running != nil && s.Running.ID == "c" })
	n := len(h.snapshot())
	done := make(chan struct{})
	go func() { q.Close(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Close hangs")
	}
	h.open()
	time.Sleep(20 * time.Millisecond)
	if len(h.snapshot()) != n || len(h.saved) != 0 {
		t.Errorf("after Close: %+v", h.snapshot()[n:])
	}
	if pos, added := q.Add("a", "quick", true, false); added || pos != 0 {
		t.Error("added after Close")
	}
}

// Running progress is throttled (Throttle 50 ms here), but the first report and the last always go.
func TestQueueThrottle(t *testing.T) {
	h := newHost()
	long := Game{}
	for range 20 {
		long.Moves = append(long.Moves, "g1f3", "g8f6", "f3g1", "f6g8")
	}
	h.games["long"] = long
	h.engine.delay = 2 * time.Millisecond
	q := h.queue(t)
	start := time.Now()
	q.Add("long", "quick", true, false)
	h.waitFor(t, "saved", func() bool { return h.saved["long"] != nil })
	elapsed := time.Since(start)
	var running []Event
	for _, e := range h.snapshot() {
		if e.State == StateRunning {
			running = append(running, e)
		}
	}
	if max := int(elapsed/(50*time.Millisecond)) + 3; len(running) > max || len(running) < 2 {
		t.Errorf("%d running events in %v (at most %d)", len(running), elapsed, max)
	}
	if running[0].Ply != 0 || running[0].Plies != 80 || running[len(running)-1].Ply != 80 {
		t.Errorf("first %+v last %+v", running[0], running[len(running)-1])
	}
	// every event carries all the points so far (none before the first search), however many were throttled away;
	// the last has every position, as saved
	for _, e := range running[1:] {
		if len(e.Points) != e.Ply+1 {
			t.Errorf("ply %d with %d points", e.Ply, len(e.Points))
		}
	}
	if len(running[0].Points) != 0 {
		t.Errorf("first event's points: %v", running[0].Points)
	}
	a, last := h.saved["long"], running[len(running)-1].Points
	if len(last) != 81 || !reflect.DeepEqual(last[0], a.Start) || !reflect.DeepEqual(last[80], Point{a.Plies[79].Eval, a.Plies[79].Win}) {
		t.Errorf("last points %d: %+v … vs saved %+v", len(last), last[0], a.Start)
	}
	done := h.snapshot()[len(h.snapshot())-1]
	if done.State != StateDone || done.Ply != 80 || done.Plies != 80 || done.Preset != "quick" {
		t.Errorf("done %+v", done)
	}
}

// Analyse all selected (AddMany by hand) over games already there as auto jobs makes them the user's: turning auto-analyse
// off then keeps them, the running one too.
func TestQueueAddManyClaimsAutoJobs(t *testing.T) {
	h := newHost("a", "b", "c")
	h.shut()
	q := h.queue(t)
	q.AddMany([]string{"a", "b", "c"}, "quick", true)
	h.waitFor(t, "a running", func() bool { return len(h.events) > 0 })
	if !q.State().Auto {
		t.Fatal("a isn't an auto job")
	}
	if n := q.AddMany([]string{"a", "b"}, "quick", false); n != 0 {
		t.Errorf("added %d", n)
	}
	h.waitFor(t, "a no longer auto", func() bool { s := h.states[len(h.states)-1]; return s.Running != nil && !s.Auto })
	q.DropAuto()
	if s := q.State(); s.Running == nil || s.Running.ID != "a" || !slices.Equal(s.Queued, []string{"b"}) {
		t.Errorf("after DropAuto: %+v", s)
	}
	h.open()
	h.waitFor(t, "a and b saved", func() bool { return h.saved["a"] != nil && h.saved["b"] != nil })
	if h.saved["c"] != nil {
		t.Error("c (still auto) was analysed")
	}
}

// The settings' depth changed: waiting auto jobs take it; the running one and those asked for by hand keep theirs.
func TestQueueSetAutoPreset(t *testing.T) {
	h := newHost("a", "b", "c", "d")
	h.shut()
	q := h.queue(t)
	q.AddMany([]string{"a", "b"}, "quick", true)
	h.waitFor(t, "a running", func() bool { return len(h.events) > 0 })
	q.AddMany([]string{"c"}, "deep", false)
	q.Add("d", "quick", false, false)
	q.SetAutoPreset("standard")
	h.open()
	h.waitFor(t, "all saved", func() bool { return len(h.saved) == 4 })
	for id, want := range map[string]string{"a": "quick", "b": "standard", "c": "deep", "d": "quick"} {
		if got := h.saved[id].Preset; got != want {
			t.Errorf("%s: preset %s, want %s", id, got, want)
		}
	}
}

// A cancel that comes as the pass ends (after its last search) saves nothing and says cancelled, not done; a game
// whose file changes during every pass ends in an error, saving nothing.
func TestQueueLateCancelAndKeptChanging(t *testing.T) {
	h := newHost("late", "moving")
	var q *Queue
	h.onLoad = func(id string, n int) {
		switch {
		case id == "late" && n == 2: // the load after the pass: the user cancels just then
			q.Cancel("late")
		case id == "moving" && n >= 2:
			h.mu.Lock()
			if n%2 == 0 {
				h.games["moving"] = Game{Moves: []string{"d2d4", "d7d5"}}
			} else {
				h.games["moving"] = short
			}
			h.mu.Unlock()
		}
	}
	q = h.queue(t)
	q.Add("late", "quick", false, false)
	h.waitFor(t, "late cancelled", func() bool {
		return slices.ContainsFunc(h.events, func(e Event) bool { return e.ID == "late" && e.State == StateCancelled })
	})
	q.Add("moving", "quick", false, false)
	h.waitFor(t, "moving ended", func() bool {
		return slices.ContainsFunc(h.events, func(e Event) bool { return e.ID == "moving" && e.State == StateError })
	})
	if len(h.saved) != 0 {
		t.Errorf("saved %v", h.saved)
	}
	for _, e := range h.snapshot() {
		if e.State == StateDone {
			t.Errorf("done event %+v", e)
		}
		if e.State == StateError && (e.Err == nil || e.Err.Error() != "This game kept changing while it was being analysed: analyse it again.") {
			t.Errorf("error %v", e.Err)
		}
	}
	if n := h.loads["moving"]; n != 2*maxPasses { // before and after each pass
		t.Errorf("moving loaded %d times", n)
	}
}

// Now on an idle queue starts the game at once, with a queued event (as Add gives a game asked for on its own).
func TestQueueNowIdle(t *testing.T) {
	h := newHost("a")
	q := h.queue(t)
	if pos, added := q.Now("a", "quick"); pos != 0 || !added {
		t.Errorf("position %d, added %v", pos, added)
	}
	h.waitFor(t, "a saved", func() bool { return h.saved["a"] != nil })
	if got := h.order(StateQueued); !slices.Equal(got, []string{"a"}) {
		t.Errorf("queued events %v", got)
	}
	if got := h.order(StateDone); !slices.Equal(got, []string{"a"}) {
		t.Errorf("done events %v", got)
	}
}

// Now with another game running: that one is interrupted, put back right behind the new one (events: queued, no
// cancelled), and analysed from the start after it, with its own preset.
func TestQueueNowBumps(t *testing.T) {
	h := newHost("a", "b", "c")
	h.shut()
	q := h.queue(t)
	q.Add("a", "deep", true, false)
	q.Add("c", "quick", false, false)
	h.waitFor(t, "a running", func() bool { s := h.states[len(h.states)-1]; return s.Running != nil && s.Running.ID == "a" })
	if pos, added := q.Now("b", "standard"); pos != 0 || !added {
		t.Errorf("position %d, added %v", pos, added)
	}
	// a's pass ends quietly and the line is b (first), a (right behind), c
	h.waitFor(t, "b running", func() bool { s := h.states[len(h.states)-1]; return s.Running != nil && s.Running.ID == "b" })
	if s := q.State(); !slices.Equal(s.Queued, []string{"a", "c"}) || s.Left != 3 {
		t.Errorf("state %+v", s)
	}
	if got := h.order(StateCancelled); len(got) != 0 {
		t.Errorf("cancelled events %v", got)
	}
	// a (asked for on its own) hears it is waiting again, and b that it is queued
	if got := h.order(StateQueued); !slices.Equal(got, []string{"a", "c", "a", "b"}) {
		t.Errorf("queued events %v", got)
	}
	h.open()
	h.waitFor(t, "all saved", func() bool { return len(h.saved) == 3 })
	if got := h.order(StateDone); !slices.Equal(got, []string{"b", "a", "c"}) {
		t.Errorf("done in order %v", got)
	}
	if h.saved["a"].Preset != "deep" || h.saved["b"].Preset != "standard" {
		t.Errorf("presets a %s b %s", h.saved["a"].Preset, h.saved["b"].Preset)
	}
	if h.loads["a"] != 3 { // before the pass it was interrupted in, and before and after the one that finished
		t.Errorf("a loaded %d times", h.loads["a"])
	}
	// the interrupted pass says nothing after the bump, until b is running
	ev := h.snapshot()
	bump := slices.IndexFunc(ev, func(e Event) bool { return e.ID == "b" && e.State == StateQueued })
	for i := bump; i < len(ev) && !(ev[i].ID == "b" && ev[i].State == StateRunning); i++ {
		if ev[i].ID == "a" && ev[i].State == StateRunning {
			t.Errorf("a reported progress after the bump: %+v", ev[i])
		}
	}
}

// An auto job that is bumped has no events of its own, and keeps being an auto job.
func TestQueueNowBumpsAutoJob(t *testing.T) {
	h := newHost("a", "b")
	h.shut()
	q := h.queue(t)
	q.AddMany([]string{"a"}, "quick", true)
	h.waitFor(t, "a running", func() bool { s := h.states[len(h.states)-1]; return s.Running != nil && s.Running.ID == "a" })
	q.Now("b", "quick")
	h.waitFor(t, "b running", func() bool { s := h.states[len(h.states)-1]; return s.Running != nil && s.Running.ID == "b" })
	if got := h.order(StateQueued); !slices.Equal(got, []string{"b"}) {
		t.Errorf("queued events %v", got)
	}
	q.DropAuto() // a is still auto: turning auto-analyse off drops it
	if s := q.State(); len(s.Queued) != 0 || s.Running == nil || s.Running.ID != "b" {
		t.Errorf("state %+v", s)
	}
	h.open()
	h.waitFor(t, "b saved", func() bool { return h.saved["b"] != nil })
	time.Sleep(30 * time.Millisecond)
	if h.saved["a"] != nil {
		t.Error("a was analysed")
	}
}

// Now for a game that waits in the line: it moves first (taking the new preset), and the running one is bumped.
func TestQueueNowQueuedGame(t *testing.T) {
	h := newHost("a", "b", "c", "d")
	h.shut()
	q := h.queue(t)
	q.AddMany([]string{"a", "b", "c", "d"}, "quick", false)
	h.waitFor(t, "a running", func() bool { s := h.states[len(h.states)-1]; return s.Running != nil && s.Running.ID == "a" })
	q.Now("c", "deep")
	h.waitFor(t, "c running", func() bool { s := h.states[len(h.states)-1]; return s.Running != nil && s.Running.ID == "c" })
	if s := q.State(); !slices.Equal(s.Queued, []string{"a", "b", "d"}) || s.Running.Preset != "deep" || s.Left != 4 {
		t.Errorf("state %+v", s)
	}
	h.open()
	h.waitFor(t, "all saved", func() bool { return len(h.saved) == 4 })
	if got := h.order(StateDone); !slices.Equal(got, []string{"c", "a", "b", "d"}) {
		t.Errorf("done in order %v", got)
	}
	if h.saved["c"].Preset != "deep" || h.saved["a"].Preset != "quick" {
		t.Errorf("presets c %s a %s", h.saved["c"].Preset, h.saved["a"].Preset)
	}
}

// Now for the game running: with the same preset nothing changes; with another it starts again with it, and no other
// game is bumped.
func TestQueueNowRunningGame(t *testing.T) {
	h := newHost("a", "b")
	h.shut()
	q := h.queue(t)
	q.Add("a", "quick", true, false)
	q.Add("b", "quick", false, false)
	h.waitFor(t, "a running", func() bool { s := h.states[len(h.states)-1]; return s.Running != nil && s.Running.ID == "a" })
	n := len(h.snapshot())
	if pos, added := q.Now("a", "quick"); pos != 0 || added {
		t.Errorf("same preset: position %d, added %v", pos, added)
	}
	if s := q.State(); s.Running == nil || s.Running.ID != "a" || !slices.Equal(s.Queued, []string{"b"}) || len(h.snapshot()) != n {
		t.Errorf("state %+v, events %+v", s, h.snapshot()[n:])
	}
	if _, added := q.Now("a", "deep"); !added {
		t.Error("another preset: not added")
	}
	h.open()
	h.waitFor(t, "both saved", func() bool { return len(h.saved) == 2 })
	if h.saved["a"].Preset != "deep" || h.saved["b"].Preset != "quick" {
		t.Errorf("presets a %s b %s", h.saved["a"].Preset, h.saved["b"].Preset)
	}
	if got := h.order(StateCancelled); len(got) != 0 {
		t.Errorf("cancelled %v", got)
	}
	if got := h.order(StateDone); !slices.Equal(got, []string{"a", "b"}) {
		t.Errorf("done in order %v", got)
	}
}

// The bumped game can be cancelled while it winds down: it is gone from the line, says cancelled, and isn't analysed.
func TestQueueNowThenCancelBumped(t *testing.T) {
	h := newHost("a", "b")
	h.shut()
	q := h.queue(t)
	q.Add("a", "quick", true, false)
	h.waitFor(t, "a running", func() bool { s := h.states[len(h.states)-1]; return s.Running != nil && s.Running.ID == "a" })
	q.Now("b", "quick")
	if !q.Cancel("a") {
		t.Error("a can't be cancelled")
	}
	h.open()
	h.waitFor(t, "b saved", func() bool { return h.saved["b"] != nil })
	time.Sleep(30 * time.Millisecond)
	if h.saved["a"] != nil || q.Has("a") {
		t.Error("a was kept")
	}
	if got := h.order(StateCancelled); !slices.Equal(got, []string{"a"}) {
		t.Errorf("cancelled %v", got)
	}
}

// A pass that is already saving when it is bumped finishes: its copy in the line is dropped, so it isn't analysed twice.
func TestQueueNowDuringSave(t *testing.T) {
	h := newHost("a", "b")
	var q *Queue
	h.onSave = func(id string) {
		if id == "a" {
			q.Now("b", "quick")
		}
	}
	q = h.queue(t)
	q.Add("a", "quick", true, false)
	h.waitFor(t, "both saved", func() bool { return len(h.saved) == 2 })
	h.waitFor(t, "idle", func() bool { s := h.states[len(h.states)-1]; return s.Running == nil && len(s.Queued) == 0 })
	if got := h.order(StateDone); !slices.Equal(got, []string{"a", "b"}) {
		t.Errorf("done in order %v", got)
	}
	if h.loads["a"] != 2 { // before and after its one pass
		t.Errorf("a loaded %d times", h.loads["a"])
	}
	if got := h.order(StateCancelled); len(got) != 0 {
		t.Errorf("cancelled %v", got)
	}
}

// The time left is about the nodes still to search times the engine's speed.
func TestEtaSeconds(t *testing.T) {
	if got := etaSeconds(0, []work{{10, 1000}}); got != 0 {
		t.Errorf("no rate: %d", got)
	}
	if got := etaSeconds(0.001, nil); got != 0 {
		t.Errorf("nothing to do: %d", got)
	}
	// 2 ms per 1000 nodes: (10 × 1000 + 5 × 4000) nodes at 2e-6 s each = 60 ms, rounded up to a second
	if got := etaSeconds(2e-6, []work{{10, 1000}, {5, 4000}}); got != 1 {
		t.Errorf("rounded up: %d", got)
	}
	if got := etaSeconds(2e-6, []work{{1000, 1_000_000}, {500, 4_000_000}}); got != 6000 {
		t.Errorf("long: %d", got)
	}
	if positionsOf(40, 80) != 41 || positionsOf(0, 80) != 81 {
		t.Errorf("positions %d %d", positionsOf(40, 80), positionsOf(0, 80))
	}
}

func TestAddRate(t *testing.T) {
	r := addRate(0, 10)
	if r != 10 {
		t.Fatalf("first sample: %v", r)
	}
	if r = addRate(r, 20); r != 12 {
		t.Errorf("second sample: %v", r)
	}
	if r = addRate(r, 12); r != 12 {
		t.Errorf("same sample: %v", r)
	}
}

// Left counts the running game and the queued ones; ETA stays out until a search has been timed, then comes from the
// engine's speed (a fake clock, 10 ms between searches) and each game's plies (from Plies, else the average).
func TestQueueLeftAndETA(t *testing.T) {
	h := newHost("a", "b", "c", "d")
	var clock sync.Mutex
	at := time.Unix(1_000_000, 0)
	h.now = func() time.Time { // every call is 10 ms after the one before it
		clock.Lock()
		defer clock.Unlock()
		at = at.Add(10 * time.Millisecond)
		return at
	}
	h.plies = func(id string) int {
		switch id {
		case "c":
			return 10
		case "d":
			return 0 // unknown
		}
		return 4
	}
	q := h.queue(t)
	if s := q.State(); s.Left != 0 || s.ETA != 0 {
		t.Errorf("idle: %+v", s)
	}
	h.shut()
	q.Add("a", "quick", true, false)
	h.waitFor(t, "a running", func() bool { s := h.states[len(h.states)-1]; return s.Running != nil && s.Running.ID == "a" })
	if s := q.State(); s.Left != 1 || s.ETA != 0 {
		t.Errorf("one running, nothing timed: %+v", s)
	}
	h.open()
	h.waitFor(t, "a saved", func() bool { return h.saved["a"] != nil })
	h.waitFor(t, "idle", func() bool { s := h.states[len(h.states)-1]; return s.Running == nil })
	q.mu.Lock()
	rate := q.rate
	q.mu.Unlock()
	if want := 0.010 / 250_000; math.Abs(rate-want) > want/1000 {
		t.Fatalf("rate %v, want %v", rate, want)
	}
	// b runs (nothing searched yet), c and d wait: d's plies are unknown, so the average of b's and c's known ones (4, 10) = 7
	h.shut()
	q.Add("b", "quick", true, false)
	q.AddMany([]string{"c", "d"}, "deep", false)
	h.waitFor(t, "b running", func() bool { s := h.states[len(h.states)-1]; return s.Running != nil && s.Running.ID == "b" })
	s := q.State()
	nodes := float64(5*250_000 + 11*4_000_000 + 8*4_000_000)
	if want := int(math.Ceil(rate * nodes)); s.Left != 3 || s.ETA != want {
		t.Errorf("state %+v, want eta %d", s, want)
	}
	h.open()
}
