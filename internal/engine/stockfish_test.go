package engine

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// TestRealStockfish runs a real engine when ERICSCASTLE_STOCKFISH is its path. It keeps to one thread, a small
// hash and node limits.
func TestRealStockfish(t *testing.T) {
	path := os.Getenv("ERICSCASTLE_STOCKFISH")
	if path == "" {
		t.Skip("set ERICSCASTLE_STOCKFISH to a Stockfish executable to run this")
	}
	m := New(filepath.Join(t.TempDir(), "engine"), Options{Threads: 1, HashMB: 32})
	defer m.Close()
	s, err := m.UseCustom(ctxT(t), path)
	if err != nil || s.State != "ready" {
		t.Fatalf("UseCustom: %v %+v", err, s)
	}
	t.Logf("engine: %s", s.Name)

	moves := []string{"e2e4", "e7e5", "g1f3", "b8c6", "f1b5"}
	res, err := m.Search(ctxT(t), Request{Moves: moves, Limits: Limits{Nodes: 200000}})
	if err != nil || !legal(t, "", moves, res.Best) || len(res.Info.Lines) != 1 || res.Info.Depth < 5 {
		t.Fatalf("Search: %v %+v", err, res)
	}
	t.Logf("best %s, depth %d, %d nodes", res.Best, res.Info.Depth, res.Info.Nodes)

	// mate in one, from Black's side
	res, err = m.Search(ctxT(t), Request{FEN: "r5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1", Limits: Limits{Nodes: 50000}})
	if err != nil || res.Best != "a8a1" || res.Info.Lines[0].Mate == nil || *res.Info.Lines[0].Mate != 1 {
		t.Errorf("mate in one: %v %+v", err, res)
	}

	// a weak bot still plays legal moves
	res, err = m.Search(ctxT(t), Request{Moves: moves, Elo: 1400, Limits: Limits{MoveTime: 200 * time.Millisecond}})
	if err != nil || !legal(t, "", moves, res.Best) {
		t.Errorf("Elo search: %v %+v", err, res)
	}

	// three lines on the live engine until depth 10
	ctx, cancel := context.WithCancel(ctxT(t))
	var last Info
	err = m.Analyse(ctx, "", 3, func(in Info) {
		last = in
		if in.Depth >= 10 && len(in.Lines) == 3 {
			cancel()
		}
	})
	if err != nil || len(last.Lines) != 3 || last.Depth < 10 {
		t.Errorf("Analyse: %v %+v", err, last)
	}
}
