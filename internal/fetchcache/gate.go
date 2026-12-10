package fetchcache

import (
	"context"
	"errors"
	"sync"
	"time"
)

// DefaultBusyWait is how long a site is left alone after a busy answer when Gate.BusyWait is 0 (Lichess's rule:
// wait a full minute before asking again).
const DefaultBusyWait = time.Minute

// Gate is the manners towards one site, shared by every Cache that asks it: one request at a time, at least Gap
// between two, and after a busy answer (a 429) nothing is asked for a while. A request that can't be asked fails
// fast with Busy: the busy window is checked before waiting for the turn, so a slow request in flight doesn't make
// the others queue behind it just to be refused, and again after getting the turn, as the window may have started
// while waiting.
type Gate struct {
	Now      func() time.Time // nil = time.Now (tests inject a clock)
	BusyWait time.Duration    // 0 = DefaultBusyWait; also the longest a site's own Retry-After is believed
	Gap      time.Duration    // the least time between two requests; 0 = no pause
	// Busy is the error a request gets while the window is open.
	Busy error
	// IsBusy says whether err (from a request) is a busy answer, and how long the site asked to be left alone
	// (0: BusyWait). nil: only errors.Is(err, Busy) is a busy answer.
	IsBusy func(err error) (after time.Duration, busy bool)

	mu        sync.Mutex // guards the fields below
	busyUntil time.Time
	last      time.Time  // when the last request ended
	one       sync.Mutex // one request to the site at a time
}

func (g *Gate) now() time.Time {
	if g.Now != nil {
		return g.Now()
	}
	return time.Now()
}

func (g *Gate) busyWait() time.Duration {
	if g.BusyWait > 0 {
		return g.BusyWait
	}
	return DefaultBusyWait
}

func (g *Gate) busyErr() error {
	if g.Busy != nil {
		return g.Busy
	}
	return errors.New("fetchcache: the site is busy")
}

// RetryAfter is how long is left of the busy window (0: the site may be asked now).
func (g *Gate) RetryAfter() time.Duration {
	g.mu.Lock()
	defer g.mu.Unlock()
	if left := g.busyUntil.Sub(g.now()); left > 0 {
		return left
	}
	return 0
}

// Run asks the site once, as the only request at that moment. answered (may be nil) says whether the answer has
// turned up meanwhile (another request fetched it): then ask isn't called and Run gives nil. In a busy window Run
// gives Busy without ask; ask's own error is given back, and if it is a busy answer the window opens.
func (g *Gate) Run(ctx context.Context, answered func() bool, ask func(context.Context) error) error {
	if g.RetryAfter() > 0 { // fail fast: don't queue behind a request in flight just to be refused
		if answered != nil && answered() {
			return nil
		}
		return g.busyErr()
	}
	g.one.Lock()
	defer g.one.Unlock()
	if answered != nil && answered() {
		return nil
	}
	if g.RetryAfter() > 0 {
		return g.busyErr()
	}
	if err := g.pause(ctx); err != nil {
		return err
	}
	err := ask(ctx)
	g.mu.Lock()
	g.last = g.now()
	g.mu.Unlock()
	if err != nil {
		g.noteBusy(err)
	}
	return err
}

// noteBusy opens the busy window if err is a busy answer: the site's Retry-After when it gave one, capped at
// BusyWait, else BusyWait.
func (g *Gate) noteBusy(err error) {
	var after time.Duration
	busy := false
	if g.IsBusy != nil {
		after, busy = g.IsBusy(err)
	} else {
		busy = g.Busy != nil && errors.Is(err, g.Busy)
	}
	if !busy {
		return
	}
	wait := g.busyWait()
	if after > 0 {
		wait = min(after, wait)
	}
	g.mu.Lock()
	g.busyUntil = g.now().Add(wait)
	g.mu.Unlock()
}

// pause waits until Gap has passed since the last request.
func (g *Gate) pause(ctx context.Context) error {
	if g.Gap <= 0 {
		return nil
	}
	g.mu.Lock()
	wait := g.Gap - g.now().Sub(g.last)
	g.mu.Unlock()
	if wait <= 0 {
		return nil
	}
	t := time.NewTimer(wait)
	defer t.Stop()
	select {
	case <-t.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
