package analysis

import (
	"context"
	"errors"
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
	// Analyse all: to the back, skipping what's queued.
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

// Analyse all (AddMany by hand) over games already there as auto jobs makes them the user's: turning auto-analyse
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
