package analysis

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/pgn"
)

// fakeEngine answers every position with lines made by score (the side to move's cp for the position after k
// moves) and the first two legal moves, recording the requests.
type fakeEngine struct {
	mu    sync.Mutex
	reqs  []Request
	score func(k int) int
	delay time.Duration
	fail  error
}

func (f *fakeEngine) Search(ctx context.Context, req Request) (Result, error) {
	f.mu.Lock()
	f.reqs = append(f.reqs, req)
	fail, delay := f.fail, f.delay
	f.mu.Unlock()
	if delay > 0 {
		select {
		case <-time.After(delay):
		case <-ctx.Done():
			return Result{}, ctx.Err()
		}
	}
	if fail != nil {
		return Result{}, fail
	}
	start := req.Start
	pos, err := pgn.Position(start)
	if err != nil {
		return Result{}, err
	}
	after, err := pgn.Replay(start, req.Moves)
	if err != nil {
		return Result{}, err
	}
	if len(after) > 0 {
		pos = after[len(after)-1]
	}
	cp := 0
	if f.score != nil {
		cp = f.score(len(req.Moves))
	}
	var res Result
	for i, m := range pos.ValidMoves() {
		if i >= req.MultiPV {
			break
		}
		res.Lines = append(res.Lines, EngineLine{MultiPV: i + 1, Depth: 12, PV: []string{pgn.UCI(&m)}, CP: ptr(cp - 50*i)})
	}
	return res, nil
}

func (f *fakeEngine) requests() []Request {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.reqs)
}

func TestBuildSynthetic(t *testing.T) {
	g := Game{Moves: []string{"e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"}}
	white := []int{20, 35, 30, -60, -40, 150, 120} // White's view after each ply
	results := make([]Result, len(white))
	for k, cp := range white {
		stm := cp
		if k%2 == 1 {
			stm = -cp
		}
		pv := "b5c6"
		if k < len(g.Moves) {
			pv = g.Moves[k]
		}
		results[k] = Result{Lines: []EngineLine{{MultiPV: 1, Depth: 10, PV: []string{pv}, CP: ptr(stm)}}}
	}
	a, err := Build(g, results)
	if err != nil {
		t.Fatal(err)
	}
	// Lichess's gameAccuracy on these scores, by hand.
	if a.Accuracy.White == nil || *a.Accuracy.White != round1(89.05510327730349) || *a.Accuracy.Black != round1(97.63931706624297) {
		t.Errorf("accuracy = %v / %v, want 89.1 / 97.6", deref(a.Accuracy.White), deref(a.Accuracy.Black))
	}
	// Every eval and win from White's point of view; the start too.
	if *a.Start.Eval.CP != 20 || a.Start.Win != round1(Win(20)) {
		t.Errorf("start = %+v", a.Start)
	}
	for k, p := range a.Plies {
		if p.Ply != k+1 || *p.Eval.CP != white[k+1] || p.Win != round1(Win(white[k+1])) {
			t.Errorf("ply %d: %+v", k+1, p)
		}
	}
	// 2. Nf3 dropped White from 30 to −60 for White (−90 cp): a loss of Win(30) − Win(−60).
	if want := round1(Win(30) - Win(-60)); a.Plies[2].Loss != want || a.Plies[2].Acc != round1(MoveAccuracy(Win(30), Win(-60))) {
		t.Errorf("3rd ply: loss %v acc %v, want %v", a.Plies[2].Loss, a.Plies[2].Acc, want)
	}
	// Book moves, all opening, too few moves for a perf, the hash of the moves.
	if a.Plies[0].Label != Book || a.Counts.White.Book+a.Counts.Black.Book != 6 {
		t.Errorf("labels: %+v", a.Counts)
	}
	if a.Phases.Middlegame != nil || a.Phases.Endgame != nil {
		t.Errorf("phases %+v", a.Phases)
	}
	pa := a.PhaseAccuracy.White
	if pa.Opening == nil || *pa.Opening != *a.Accuracy.White || pa.Middlegame != nil || pa.Endgame != nil {
		t.Errorf("phase accuracy %+v", pa)
	}
	if a.Perf.White != nil || a.Perf.Black != nil {
		t.Errorf("perf for 3 moves: %v %v", a.Perf.White, a.Perf.Black)
	}
	if a.Moves != MovesHash(g) || !a.Fresh(g) || a.Fresh(Game{Moves: g.Moves[:5]}) {
		t.Error("moves hash")
	}
	// Best and second lines with SAN, from the position before, in White's view.
	if b := a.Plies[1].Best; b == nil || b.SAN[0] != "e5" || *b.Eval.CP != 35 || a.Plies[1].Second != nil {
		t.Errorf("best line %+v", a.Plies[1].Best)
	}
	if _, err := Build(g, results[:3]); err == nil {
		t.Error("too few results")
	}
}

func TestMovesHash(t *testing.T) {
	g := Game{Moves: []string{"e2e4"}}
	if MovesHash(g) != MovesHash(Game{Start: pgn.StartFEN, Moves: []string{"e2e4"}}) {
		t.Error("the standard start, named or not, is one start")
	}
	if MovesHash(g) == MovesHash(Game{Moves: []string{"d2d4"}}) || MovesHash(g) == MovesHash(Game{Start: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", Moves: []string{"e2e4"}}) {
		t.Error("another game, the same hash")
	}
}

// A whole game: Fischer's mate is the result, not a search; phase accuracy uses the whole game's weights.
func TestBuildRecorded(t *testing.T) {
	a, r := buildRecorded(t, "byrne-fischer")
	last := a.Plies[len(a.Plies)-1]
	// (its win % is a mate's, as Lichess counts one: ±1000 cp)
	if last.Eval.CP == nil || *last.Eval.CP != -MateCP || last.Win != round1(Win(-MateCP)) || last.Depth != 0 {
		t.Errorf("final mate: %+v", last)
	}
	if len(r.Results[len(r.Results)-1].Lines) != 0 {
		t.Error("the final mate was searched")
	}
	if a.Perf.White == nil || a.Perf.Black == nil || *a.Perf.Black <= *a.Perf.White {
		t.Errorf("perf %v %v", derefInt(a.Perf.White), derefInt(a.Perf.Black))
	}
	if *a.Accuracy.Black < 90 || *a.Accuracy.White > *a.Accuracy.Black {
		t.Errorf("accuracy %v / %v: Fischer played better", *a.Accuracy.White, *a.Accuracy.Black)
	}
	// Phase accuracy, again from the saved numbers (rounded, so only close).
	wins := []float64{a.Start.Win}
	for _, p := range a.Plies {
		wins = append(wins, p.Win)
	}
	weights := Weights(wins)
	for side, pn := range []*PhaseNumbers{a.PhaseAccuracy.White, a.PhaseAccuracy.Black} {
		for phase, got := range map[string]*float64{"opening": pn.Opening, "middlegame": pn.Middlegame, "endgame": pn.Endgame} {
			var accs, ws []float64
			for i, p := range a.Plies {
				if i%2 == side && PhaseOf(a.Phases, p.Ply) == phase {
					accs = append(accs, p.Acc)
					ws = append(ws, weights[i])
				}
			}
			want, ok := Accuracy(accs, ws)
			if !ok != (got == nil) || ok && !near(*got, want, 0.3) {
				t.Errorf("side %d %s: %v, want %v (%v)", side, phase, deref(got), want, ok)
			}
		}
	}
	// The saved JSON's shape.
	b, _ := json.Marshal(a)
	var m map[string]any
	json.Unmarshal(b, &m)
	for _, k := range []string{"version", "engine", "preset", "nodes", "created", "moves", "accuracy", "phases", "phaseAccuracy", "perf", "counts", "start", "plies"} {
		if _, ok := m[k]; !ok {
			t.Errorf("no %q in the JSON", k)
		}
	}
	ply := m["plies"].([]any)[30].(map[string]any)
	for _, k := range []string{"ply", "eval", "win", "label", "loss", "acc", "depth", "best", "second"} {
		if _, ok := ply[k]; !ok {
			t.Errorf("no %q in a ply", k)
		}
	}
	if counts := m["counts"].(map[string]any)["white"].(map[string]any); len(counts) != 10 {
		t.Errorf("counts: %v", counts)
	}
}

func TestPassRun(t *testing.T) {
	// Fool's mate: the last position is mate, so it isn't searched.
	g := Game{Moves: []string{"f2f3", "e7e5", "g2g4", "d8h4"}}
	f := &fakeEngine{score: func(k int) int { return 10 * k }}
	gates, progress, points := 0, []int{}, []Point{}
	p := Pass{Engine: f, EngineName: "Fake", Preset: "quick",
		Gate:     func(context.Context) error { gates++; return nil },
		Progress: func(ply, plies int, pt Point) { progress = append(progress, ply); points = append(points, pt) },
		Now:      func() time.Time { return time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC) },
	}
	a, err := p.Run(context.Background(), g)
	if err != nil {
		t.Fatal(err)
	}
	reqs := f.requests()
	if len(reqs) != 4 || gates != 4 {
		t.Fatalf("%d searches, %d gates, want 4 (the mate isn't searched)", len(reqs), gates)
	}
	for k, r := range reqs {
		if r.Nodes != 250_000 || r.MultiPV != 2 || r.NewGame != (k == 0) || len(r.Moves) != k || r.Start != "" {
			t.Errorf("request %d: %+v", k, r)
		}
	}
	if !slices.Equal(progress, []int{0, 1, 2, 3}) {
		t.Errorf("progress %v", progress)
	}
	// each progress point is the searched position's score as the analysis saves it
	saved := []Point{a.Start, {a.Plies[0].Eval, a.Plies[0].Win}, {a.Plies[1].Eval, a.Plies[1].Win}, {a.Plies[2].Eval, a.Plies[2].Win}}
	if !reflect.DeepEqual(points, saved) {
		t.Errorf("progress points %+v, want %+v", points, saved)
	}
	if a.Engine != "Fake" || a.Preset != "quick" || a.Nodes != 250_000 || a.Created != "2026-12-03T10:00:00Z" || a.Version != Version {
		t.Errorf("header %+v", a)
	}
	if last := a.Plies[3]; *last.Eval.CP != -MateCP || last.Label == "" {
		t.Errorf("mate: %+v", last)
	}

	// A game from a position sends its start in one form.
	f2 := &fakeEngine{}
	start := "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"
	if _, err := (&Pass{Engine: f2, Preset: "deep"}).Run(context.Background(), Game{Start: start, Moves: []string{"e2e4"}}); err != nil {
		t.Fatal(err)
	}
	if r := f2.requests(); len(r) != 2 || r[0].Start != start || r[0].Nodes != 4_000_000 {
		t.Errorf("from a FEN: %+v", r)
	}

	// Errors: a bad preset, an illegal move, the engine's error, the gate's.
	if _, err := (&Pass{Engine: f, Preset: "huge"}).Run(context.Background(), g); err != ErrPreset {
		t.Errorf("preset: %v", err)
	}
	if _, err := (&Pass{Engine: f, Preset: "quick"}).Run(context.Background(), Game{Moves: []string{"e2e5"}}); err == nil || !strings.Contains(err.Error(), "e2e5") {
		t.Errorf("illegal: %v", err)
	}
	boom := errors.New("boom")
	if _, err := (&Pass{Engine: &fakeEngine{fail: boom}, Preset: "quick"}).Run(context.Background(), g); err != boom {
		t.Errorf("engine error: %v", err)
	}
	stop := errors.New("stop")
	if _, err := (&Pass{Engine: f, Preset: "quick", Gate: func(context.Context) error { return stop }}).Run(context.Background(), g); err != stop {
		t.Errorf("gate error: %v", err)
	}
	// A stalemate at the end isn't searched either, and is 0.
	f3 := &fakeEngine{score: func(int) int { return 900 }}
	a, err = (&Pass{Engine: f3, Preset: "quick"}).Run(context.Background(), Game{Start: "7k/8/4Q1K1/8/8/8/8/8 w - - 0 1", Moves: []string{"e6f7"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(f3.requests()) != 1 || *a.Plies[0].Eval.CP != 0 || a.Plies[0].Win != 50 {
		t.Errorf("stalemate: %d searches, %+v", len(f3.requests()), a.Plies[0])
	}
}

func TestPassChecksStart(t *testing.T) {
	// A start with no white king can't be searched: the server refuses it with CheckFEN before queueing, and a
	// pass run without the server must refuse it too, not hand it to the engine.
	f := &fakeEngine{}
	_, err := (&Pass{Engine: f, Preset: "quick"}).Run(context.Background(), Game{Start: "4k3/8/8/8/8/8/4P3/8 w - - 0 1", Moves: []string{"e2e4"}})
	if err == nil || !strings.Contains(err.Error(), "king") {
		t.Errorf("unusable start: %v", err)
	}
	if len(f.requests()) != 0 {
		t.Errorf("searched %d positions of an unusable start", len(f.requests()))
	}
}
