package analysis

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"ericscastle/internal/engine"
	"ericscastle/internal/pgn"
)

// Recorded engine searches for the fixtures: testdata/games.pgn analysed by the real Stockfish, one search per
// position (MultiPV 2), saved as testdata/recorded/<FixtureName>.json so the label tests run without an engine.
// Record them again (after changing the fixtures) with
//
//	ERICSCASTLE_RECORD=1 ERICSCASTLE_STOCKFISH=<path> go test ./internal/analysis -run TestRecordFixtures -timeout 60m
//
// ERICSCASTLE_RECORD_NODES (default 2000000) and ERICSCASTLE_RECORD_THREADS (default 3) set the depth. This test
// alone uses the engine package (a test may: the package itself never imports it).

// recorded is one fixture game and its searches.
type recorded struct {
	Name    string   `json:"name"`
	Engine  string   `json:"engine"`
	Nodes   int64    `json:"nodes"`
	Start   string   `json:"start"`
	Moves   []string `json:"moves"`
	Results []Result `json:"results"`
}

type managerEngine struct{ m *engine.Manager }

func (e managerEngine) Search(ctx context.Context, req Request) (Result, error) {
	res, err := e.m.Search(ctx, engine.Request{FEN: req.Start, Moves: req.Moves, Limits: engine.Limits{Nodes: req.Nodes}, MultiPV: req.MultiPV, NewGame: req.NewGame})
	if err != nil {
		return Result{}, err
	}
	var out Result
	for _, l := range res.Info.Lines {
		pv := l.PV
		if len(pv) > 12 {
			pv = pv[:12]
		}
		out.Lines = append(out.Lines, EngineLine{MultiPV: l.MultiPV, Depth: l.Depth, PV: pv, CP: l.CP, Mate: l.Mate})
	}
	return out, nil
}

// recordingEngine keeps every result.
type recordingEngine struct {
	Engine
	results []Result
}

func (r *recordingEngine) Search(ctx context.Context, req Request) (Result, error) {
	res, err := r.Engine.Search(ctx, req)
	if err == nil {
		r.results = append(r.results, res)
	}
	return res, err
}

func envInt(name string, def int64) int64 {
	if n, err := strconv.ParseInt(os.Getenv(name), 10, 64); err == nil && n > 0 {
		return n
	}
	return def
}

func TestRecordFixtures(t *testing.T) {
	path := os.Getenv("ERICSCASTLE_STOCKFISH")
	if os.Getenv("ERICSCASTLE_RECORD") != "1" || path == "" {
		t.Skip("set ERICSCASTLE_RECORD=1 and ERICSCASTLE_STOCKFISH to record the fixtures")
	}
	nodes := envInt("ERICSCASTLE_RECORD_NODES", 2_000_000)
	m := engine.New(t.TempDir(), engine.Options{Threads: int(envInt("ERICSCASTLE_RECORD_THREADS", 3)), HashMB: 128})
	defer m.Close()
	st, err := m.UseCustom(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile("testdata/games.pgn")
	if err != nil {
		t.Fatal(err)
	}
	games, errs := pgn.Parse(string(b))
	if len(errs) > 0 {
		t.Fatal(errs[0])
	}
	only := os.Getenv("ERICSCASTLE_RECORD_ONLY")
	os.MkdirAll("testdata/recorded", 0o755)
	for _, g := range games {
		name := g.Tags.Get("FixtureName")
		if only != "" && only != name {
			continue
		}
		game := FromPGN(g)
		Presets["record"] = nodes
		rec := &recordingEngine{Engine: managerEngine{m}}
		p := Pass{Engine: rec, EngineName: st.Name, Preset: "record"}
		if _, err := p.Run(context.Background(), game); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		results := rec.results
		if len(results) == len(game.Moves) { // the final mate or stalemate isn't searched
			results = append(results, Result{})
		}
		out, _ := json.MarshalIndent(recorded{Name: name, Engine: st.Name, Nodes: nodes, Start: game.Start, Moves: game.Moves, Results: results}, "", " ")
		if err := os.WriteFile(filepath.Join("testdata/recorded", name+".json"), append(out, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		t.Logf("%s: %d positions", name, len(results))
	}
	delete(Presets, "record")
}
