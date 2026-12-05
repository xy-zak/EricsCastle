package analysis

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/corentings/chess/v2"

	"ericscastle/internal/pgn"
)

// Label fixtures: whole games analysed by Stockfish 19 (testdata/recorded, made by TestRecordFixtures), labelled
// here without an engine. Famous brilliancies must be Brilliant, plain trades and recaptures must not, and the
// only-moves and misses must be found.

// loadRecorded reads a recorded fixture game.
func loadRecorded(t *testing.T, name string) recorded {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "recorded", name+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var r recorded
	if err := json.Unmarshal(b, &r); err != nil {
		t.Fatal(err)
	}
	return r
}

// buildRecorded labels a recorded fixture game.
func buildRecorded(t *testing.T, name string) (*Analysis, recorded) {
	t.Helper()
	r := loadRecorded(t, name)
	a, err := Build(Game{Start: r.Start, Moves: r.Moves}, r.Results)
	if err != nil {
		t.Fatal(err)
	}
	return a, r
}

// sans are the game's moves as SAN, by ply (1-based: sans[0] is unused).
func sans(t *testing.T, g Game) []string {
	t.Helper()
	_, pos, err := replay(g)
	if err != nil {
		t.Fatal(err)
	}
	out := []string{""}
	for i, u := range g.Moves {
		m, _ := pgn.DecodeUCI(pos[i], u)
		out = append(out, pgn.SAN(pos[i], m))
	}
	return out
}

// moveName is "17... Be6" for ply 34.
func moveName(ply int, san string) string {
	if ply%2 == 1 {
		return fmt.Sprintf("%d. %s", (ply+1)/2, san)
	}
	return fmt.Sprintf("%d... %s", ply/2, san)
}

// TestDumpFixtures prints every fixture move's label and numbers (ERICSCASTLE_DUMP=1), for tuning.
func TestDumpFixtures(t *testing.T) {
	if os.Getenv("ERICSCASTLE_DUMP") != "1" {
		t.Skip("set ERICSCASTLE_DUMP=1 to print the fixtures' labels")
	}
	files, _ := filepath.Glob("testdata/recorded/*.json")
	for _, f := range files {
		name := strings.TrimSuffix(filepath.Base(f), ".json")
		a, r := buildRecorded(t, name)
		g := Game{Start: r.Start, Moves: r.Moves}
		s := sans(t, g)
		_, pos, _ := replay(g)
		fmt.Printf("== %s  accuracy %v/%v  perf %v/%v  phases %d/%d\n", name, deref(a.Accuracy.White), deref(a.Accuracy.Black),
			derefInt(a.Perf.White), derefInt(a.Perf.Black), phaseText(a.Phases.Middlegame), phaseText(a.Phases.Endgame))
		for i, p := range a.Plies {
			best, second := "", ""
			if p.Best != nil {
				best = strings.Join(p.Best.SAN[:min(4, len(p.Best.SAN))], " ")
			}
			if p.Second != nil {
				second = p.Second.SAN[0]
			}
			m, _ := pgn.DecodeUCI(pos[i], r.Moves[i])
			var afterPV []string
			if len(r.Results[i+1].Lines) > 0 {
				afterPV = r.Results[i+1].Lines[0].PV
			}
			sac := Sacrifice(pos[i], m, afterPV)
			fmt.Printf("%-16s %-10s loss %5.1f win %5.1f acc %5.1f sac %2d  best %-22s 2nd %-7s %s\n",
				moveName(p.Ply, s[p.Ply]), p.Label, p.Loss, p.Win, p.Acc, sac, best, second, evalText(p.Best, p.Second))
		}
	}
}

func evalText(b, s *Line) string {
	e := func(l *Line) string {
		if l == nil {
			return "-"
		}
		if l.Eval.Mate != nil {
			return fmt.Sprintf("#%d", *l.Eval.Mate)
		}
		return fmt.Sprintf("%d", *l.Eval.CP)
	}
	return e(b) + "/" + e(s)
}

func deref(p *float64) any {
	if p == nil {
		return nil
	}
	return *p
}

func derefInt(p *int) any {
	if p == nil {
		return nil
	}
	return *p
}

// labelAt is the label of the move named like "17... Be6" in a fixture game, checking the name matches.
func labelAt(t *testing.T, a *Analysis, s []string, ply int, name string) string {
	t.Helper()
	if got := moveName(ply, s[ply]); got != name {
		t.Fatalf("ply %d is %s, not %s", ply, got, name)
	}
	return a.Plies[ply-1].Label
}

func TestLabelFixtures(t *testing.T) {
	for _, c := range []struct {
		game  string
		ply   int
		move  string
		want  string // the label it must have
		never string // or a label it mustn't have
	}{
		// Famous brilliancies: Fischer's queen left en prise and his knight sacrifice, Kasparov's rook sacrifice and
		// the quiet moves that finish it.
		{game: "byrne-fischer", ply: 34, move: "17... Be6", want: Brilliant},
		{game: "byrne-fischer", ply: 22, move: "11... Na4", want: Brilliant},
		{game: "kasparov-topalov", ply: 47, move: "24. Rxd4", want: Brilliant},
		{game: "kasparov-topalov", ply: 71, move: "36. Bf1", want: Brilliant},
		{game: "kasparov-topalov", ply: 73, move: "37. Rd7", want: Brilliant},
		// Only moves: Great.
		{game: "kasparov-topalov", ply: 46, move: "23... Qd6", want: Great},
		{game: "kasparov-topalov", ply: 61, move: "31. Qxf6", want: Great},
		{game: "byrne-fischer", ply: 24, move: "12... Nxc3", want: Great},
		// Only moves that are obvious: out of check, or taking material back.
		{game: "byrne-fischer", ply: 33, move: "17. Kf1", never: Great},
		{game: "kasparov-topalov", ply: 52, move: "26... Kxa5", never: Great},
		{game: "byrne-fischer", ply: 36, move: "18... Bxc4+", never: Great},
		// Misses: the opponent's mistake not punished. Kasparov's 28. Qc3 (28. Ra7 was stronger after 27... Ka4);
		// 5... Bxf2+ instead of taking the knight that 5. Nxe5 gave away.
		{game: "kasparov-topalov", ply: 55, move: "28. Qc3", want: Miss},
		{game: "generated-3", ply: 10, move: "5... Bxf2+", want: Miss},
		// Blunders.
		{game: "lichess-L07dBpjM", ply: 67, move: "34. Bd3", want: Blunder},
		{game: "generated-3", ply: 9, move: "5. Nxe5", want: Blunder},
		// Plain recaptures and trades: never Brilliant.
		{game: "byrne-fischer", ply: 13, move: "7. Qxc4", never: Brilliant},
		{game: "byrne-fischer", ply: 25, move: "13. bxc3", never: Brilliant},
		{game: "kasparov-topalov", ply: 16, move: "8... Bxh6", never: Brilliant},
		{game: "kasparov-topalov", ply: 17, move: "9. Qxh6", never: Brilliant},
		{game: "kasparov-topalov", ply: 44, move: "22... Nbxd5", never: Brilliant},
		{game: "kasparov-topalov", ply: 45, move: "23. exd5", never: Brilliant},
		{game: "lichess-L07dBpjM", ply: 27, move: "14. Bxg7", never: Brilliant},
		{game: "lichess-L07dBpjM", ply: 28, move: "14... Kxg7", never: Brilliant},
		{game: "lichess-L07dBpjM", ply: 59, move: "30. Qxf6+", never: Brilliant},
		{game: "lichess-L07dBpjM", ply: 60, move: "30... Kxf6", never: Brilliant},
		{game: "opera", ply: 7, move: "4. dxe5", never: Brilliant},
		{game: "opera", ply: 9, move: "5. Qxf3", never: Brilliant},
	} {
		a, r := buildRecorded(t, c.game)
		s := sans(t, Game{Start: r.Start, Moves: r.Moves})
		got := labelAt(t, a, s, c.ply, c.move)
		if c.want != "" && got != c.want {
			t.Errorf("%s %s: %s, want %s", c.game, c.move, got, c.want)
		}
		if c.never != "" && got == c.never {
			t.Errorf("%s %s: %s", c.game, c.move, got)
		}
	}
	// Brilliant is rare: none in an ordinary game, none in a game of random moves, none in a game already won (the
	// Opera game's sacrifices come when Morphy is winning anyway), and a handful in the two brilliancies.
	for game, most := range map[string]int{"lichess-L07dBpjM": 0, "generated-3": 0, "opera": 0, "byrne-fischer": 3, "kasparov-topalov": 5} {
		a, _ := buildRecorded(t, game)
		if n := a.Counts.White.Brilliant + a.Counts.Black.Brilliant; n > most {
			t.Errorf("%s: %d brilliant moves, want at most %d", game, n, most)
		}
	}
}

// Classify's rules, each on a move made up for it (engine lines written by hand).
func TestClassifyRules(t *testing.T) {
	pos := func(fen string) *chess.Position {
		p, err := pgn.Position(fen)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	mv := func(p *chess.Position, u string) *chess.Move {
		m, err := pgn.DecodeUCI(p, u)
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	line := func(cp int, pv ...string) *EngineLine { return &EngineLine{CP: ptr(cp), PV: pv} }
	start := pos("")
	base := Move{Ply: 1, Before: start, Played: mv(start, "e2e4"), Best: line(30, "e2e4"), Second: line(25, "d2d4"), WinBefore: 52, WinAfter: 52}
	with := func(f func(m *Move)) Move {
		m := base
		f(&m)
		return m
	}
	for _, c := range []struct {
		name string
		m    Move
		want string
	}{
		{"book first", with(func(m *Move) { m.Book = true; m.Loss = 30 }), Book},
		{"the engine's move", base, Best},
		{"engine's move with a noisy loss", with(func(m *Move) { m.Loss = 3 }), Best},
		{"other move, tiny loss", with(func(m *Move) { m.Played = mv(start, "d2d4"); m.Loss = 0.3 }), Best},
		{"excellent", with(func(m *Move) { m.Played = mv(start, "d2d4"); m.Loss = 1.9 }), Excellent},
		{"good", with(func(m *Move) { m.Played = mv(start, "d2d4"); m.Loss = 4.9 }), Good},
		{"inaccuracy", with(func(m *Move) { m.Played = mv(start, "d2d4"); m.Loss = 9.9 }), Inaccuracy},
		{"mistake", with(func(m *Move) { m.Played = mv(start, "d2d4"); m.Loss = 19.9 }), Mistake},
		{"blunder", with(func(m *Move) { m.Played = mv(start, "d2d4"); m.Loss = 20 }), Blunder},
		{"miss", with(func(m *Move) { m.Played = mv(start, "d2d4"); m.Loss = 8; m.PrevLoss = 15 }), Miss},
		{"miss needs a real slip", with(func(m *Move) { m.Played = mv(start, "d2d4"); m.Loss = 4; m.PrevLoss = 15 }), Good},
		{"miss but too big", with(func(m *Move) { m.Played = mv(start, "d2d4"); m.Loss = 25; m.PrevLoss = 30 }), Blunder},
		{"miss needs the opponent's slip", with(func(m *Move) { m.Played = mv(start, "d2d4"); m.Loss = 8; m.PrevLoss = 9 }), Inaccuracy},
		{"great: an only move", with(func(m *Move) { m.Second = line(-200, "d2d4") }), Great},
		{"great: not when lost", with(func(m *Move) { m.Second = line(-900, "d2d4"); m.Best = line(-500, "e2e4"); m.WinAfter = 8 }), Best},
		{"great: not when already won", with(func(m *Move) { m.Second = line(300, "d2d4"); m.Best = line(2000, "e2e4"); m.WinAfter = 98 }), Best},
		{"great: no second move", with(func(m *Move) { m.Second = nil }), Best},
	} {
		if got := Classify(c.m); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
	}

	// A plain recapture on the square just captured on isn't Great, however only it is: 3... exd4 4. Nxd4.
	exch := pos("r1bqkbnr/pppp1ppp/2n5/4p3/3PP3/5N2/PPP2PPP/RNBQKB1R b KQkq d3 0 3")
	prev := mv(exch, "e5d4") // exd4
	after := exch.Update(prev)
	re := mv(after, "f3d4") // Nxd4
	m := Move{Ply: 7, Before: after, Played: re, Prev: prev, Best: line(30, "f3d4"), Second: line(-250, "c2c3"), WinBefore: 52, WinAfter: 52}
	if got := Classify(m); got != Best {
		t.Errorf("recapture: %s, want Best", got)
	}
	m.Prev = nil
	if got := Classify(m); got != Great {
		t.Errorf("the same move, not a recapture: %s, want Great", got)
	}

	// Material: a bishop sacrificed on f7 (Bxf7+ Kxf7) is two points down along the line, and hangs.
	q := pos("r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4")
	bxf7 := mv(q, "c4f7")
	if got := Sacrifice(q, bxf7, []string{"e8f7", "f3g5", "f7g8", "d2d3"}); got != 2 {
		t.Errorf("Bxf7+ Kxf7: sacrifice %d, want 2", got)
	}
	// A quiet move gives up nothing.
	if got := Sacrifice(q, mv(q, "d2d3"), []string{"g8f6", "e1g1", "e8g8", "c2c3"}); got != 0 {
		t.Errorf("d3: sacrifice %d", got)
	}
	// An exchange is followed to its end: 4. Nxe5 Nxe5 5. d4 Bxd4 6. Qxd4 Nxc4 7. Qxc4 is even (counted after the
	// captures stop, not in the middle).
	if got := lineDeficit(q, mv(q, "f3e5"), []string{"c6e5", "d2d4", "c5d4", "d1d4", "e5c4", "d4c4", "d7d6"}); got != 0 {
		t.Errorf("Nxe5 exchange: deficit %d, want 0", got)
	}
	// see: a pawn defended by a pawn, attacked by a knight, isn't worth taking.
	s := pos("4k3/8/3p4/4p3/8/5N2/8/4K3 w - - 0 1")
	if got := see(s, chess.E5, 0); got != 0 {
		t.Errorf("see on e5 = %d, want 0", got)
	}
	s = pos("4k3/8/8/4p3/8/5N2/8/4K3 w - - 0 1")
	if got := see(s, chess.E5, 0); got != 1 {
		t.Errorf("see on an undefended e5 = %d, want 1", got)
	}
	// A king doesn't win a defended piece, and does win an undefended one.
	s = pos("4k3/8/4p3/3p4/4K3/8/8/8 w - - 0 1")
	if got := see(s, chess.D5, 0); got != 0 {
		t.Errorf("see on a pawn defended by a pawn, taken by the king = %d, want 0", got)
	}
	s = pos("4k3/8/8/3p4/4K3/8/8/8 w - - 0 1")
	if got := see(s, chess.D5, 0); got != 1 {
		t.Errorf("see on an undefended pawn, taken by the king = %d, want 1", got)
	}
	// An en passant capture wins the pawn it takes, which isn't on the target square.
	s = pos("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1")
	if got := see(s, chess.D6, 0); got != 1 {
		t.Errorf("see on an en passant capture = %d, want 1", got)
	}
}
