package index

import (
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"

	"ericscastle/internal/store"
)

// progressBench is an index of n made-up games of "me" (the Facts of one real game with clocks and evals, shared),
// spread over five years, with varied results, speeds, openings, opponents and ratings.
func progressBench(b testing.TB, n int) *Index {
	b.Helper()
	st, err := store.Open(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	x := New(st)
	clocks := []int{180, 180, 175, 178, 170, 176, 165, 170, 160, 168, 150, 165}
	text := pgnOf(tg{id: "li-bench000", white: "me", black: "rival", result: "1-0", date: "2026.03.01", utc: "22:40:00",
		tc: "180+0", wElo: 1500, bElo: 1600, sans: castles, clocks: clocks, evals: []string{"0.2", "0.3", "0.25", "0.2", "0.1", "0.3", "0.2", "0.4", "0.3", "0.5", "0.4", "0.6"}})
	g, full := parsed(&testing.T{}, text)
	facts := buildFacts(g, full, nil)
	results := []string{"1-0", "0-1", "1/2-1/2"}
	openings := []string{"Sicilian Defense: Najdorf Variation", "Italian Game", "Queen's Gambit Declined", "French Defense: Winawer Variation", "Caro-Kann Defense"}
	start := time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := range n {
		at := start.Add(time.Duration(i) * 5 * 365 * 24 * time.Hour / time.Duration(n))
		f := *facts
		f.At = at.Format(time.RFC3339)
		white := i%2 == 0
		me, opp := "me", fmt.Sprintf("opp%03d", i%400)
		r := Row{ID: fmt.Sprintf("li-b%07d", i), Result: results[i%3], Speed: Speeds[1+i%4], Date: at.Format("2006.01.02"),
			Source: "lichess", Account: "lichess:me", Opening: openings[i%len(openings)], ECO: "B90", Plies: 12, Base: 180,
			Ending: "resignation", Rated: ptr(i%5 != 0)}
		elo, oppElo := 1400+i%600, 1300+(i*7)%800
		if white {
			r.White, r.Black, r.WhiteElo, r.BlackElo = me, opp, elo, oppElo
		} else {
			r.White, r.Black, r.WhiteElo, r.BlackElo = opp, me, oppElo, elo
		}
		x.entries[r.ID] = &entry{Row: r, Facts: &f, Time: at.Format("15:04:05")}
	}
	return x
}

func BenchmarkProgress(b *testing.B) {
	x := progressBench(b, 50000)
	q := ProgressQuery{Names: []string{"me"}, Loc: time.UTC, Now: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		x.Progress(q)
	}
}

// TestDumpProgress writes Progress's answers for a few queries to $PROGRESS_DUMP (one JSON object), to compare two
// versions of the code: PROGRESS_DUMP=a.json go test -run TestDumpProgress ./internal/index/
func TestDumpProgress(t *testing.T) {
	out := os.Getenv("PROGRESS_DUMP")
	if out == "" {
		t.Skip("PROGRESS_DUMP not set")
	}
	ams, _ := time.LoadLocation("Europe/Amsterdam")
	now := time.Date(2026, 3, 20, 12, 0, 0, 0, time.UTC)
	_, small := progressLibrary(t)
	big := progressBench(t, 20000)
	all := map[string]any{}
	for name, q := range map[string]ProgressQuery{
		"you":     {Names: []string{"me"}, Loc: ams, Now: now},
		"account": {Names: []string{"me"}, Account: "lichess:me", Loc: ams, Now: now},
		"local":   {Names: []string{"me"}, Account: "local", Loc: ams, Now: now},
		"blitz":   {Names: []string{"me"}, Speed: "blitz", Loc: ams, Now: now},
		"dates":   {Names: []string{"me"}, From: "2026-03-02", To: "2026-03-11", Loc: ams, Now: now},
		"black":   {Names: []string{"me"}, Colour: "black", Rated: "yes", Loc: ams, Now: now},
	} {
		all["small-"+name] = small.Progress(q)
		all["big-"+name] = big.Progress(q)
	}
	b, err := json.Marshal(all)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(out, b, 0o644); err != nil {
		t.Fatal(err)
	}
}
