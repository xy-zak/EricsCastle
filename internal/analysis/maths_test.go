package analysis

import (
	"math"
	"testing"
)

// The expected values were worked out from Lichess's source by hand (with a calculator): scalachess's
// WinPercent.fromCentiPawns and lila's AccuracyPercent.fromWinPercents and gameAccuracy.

func near(a, b, eps float64) bool { return math.Abs(a-b) <= eps }

func TestWin(t *testing.T) {
	for _, c := range []struct {
		cp   int
		want float64
	}{
		{0, 50},
		{100, 59.10258971916128},
		{-100, 40.89741028083871},
		{300, 75.11255009383484},
		{1000, 97.54474363414323},
		{5000, 97.54474363414323}, // clamped to 1000
		{CP(nil, ptr(3)), 97.54474363414323},
		{CP(nil, ptr(-3)), 2.4552563658567763},
	} {
		if got := Win(c.cp); !near(got, c.want, 1e-9) {
			t.Errorf("Win(%d) = %v, want %v", c.cp, got, c.want)
		}
	}
	if CP(nil, ptr(3)) != 9970 || CP(nil, ptr(-3)) != -9970 || CP(nil, ptr(0)) != -10000 || CP(ptr(42), nil) != 42 {
		t.Errorf("mate scores: %d %d %d", CP(nil, ptr(3)), CP(nil, ptr(-3)), CP(nil, ptr(0)))
	}
}

func TestMoveAccuracy(t *testing.T) {
	for _, c := range []struct{ before, after, want float64 }{
		{60, 50, 64.57982845372067}, // 103.1668…·e^(−0.0435…·10) − 3.1669… + 1
		{50, 50, 100},
		{50, 55, 100}, // no loss
		{80, 20, 5.399328234910814},
		{52.2, 49.0, 87.58108944980893},
		{90, 0, 0},
	} {
		if got := MoveAccuracy(c.before, c.after); !near(got, c.want, 1e-9) {
			t.Errorf("MoveAccuracy(%v, %v) = %v, want %v", c.before, c.after, got, c.want)
		}
	}
}

func TestGameAccuracy(t *testing.T) {
	// White's view after each ply of a 12-ply game, the start first (Lichess's gameAccuracy with these cps).
	cps := []int{15, 30, 20, -150, -120, -130, 300, 280, 290, 250, 260, -400, -380}
	wins := make([]float64, len(cps))
	for i, c := range cps {
		wins[i] = Win(c)
	}
	wantWeights := []float64{0.6891631431594334, 0.5, 7.653695527861412, 1.2986080549876924, 0.5, 12,
		0.7009595353635092, 0.5, 1.451543667103671, 0.5, 12, 0.571603433364297}
	weights := Weights(wins)
	if len(weights) != len(wantWeights) {
		t.Fatalf("weights %v", weights)
	}
	for i := range weights {
		if !near(weights[i], wantWeights[i], 1e-9) {
			t.Errorf("weight %d = %v, want %v", i, weights[i], wantWeights[i])
		}
	}
	var accs [2][]float64
	var ws [2][]float64
	for i := 0; i+1 < len(wins); i++ {
		side := i % 2
		before, after := wins[i], wins[i+1]
		if side == 1 {
			before, after = 100-before, 100-after
		}
		accs[side] = append(accs[side], MoveAccuracy(before, after))
		ws[side] = append(ws[side], weights[i])
	}
	white, _ := Accuracy(accs[0], ws[0])
	black, _ := Accuracy(accs[1], ws[1])
	if !near(white, 33.12797174923405, 1e-9) || !near(black, 45.977954269643455, 1e-9) {
		t.Errorf("accuracy = %v / %v, want 33.128 / 45.978", white, black)
	}
	if _, ok := Accuracy(nil, nil); ok {
		t.Error("no moves has an accuracy")
	}
	// A long game's window is moves/10, at most 8.
	long := make([]float64, 201)
	for i := range long {
		long[i] = 50 + float64(i%7)
	}
	if w := Weights(long); len(w) != 200 {
		t.Errorf("200 moves: %d weights", len(w))
	}
}

func TestPerf(t *testing.T) {
	for _, c := range []struct {
		acc  float64
		want int
	}{{0, 400}, {-5, 400}, {50, 800}, {75, 1525}, {90, 2250}, {100, 3200}, {120, 3200}} {
		if got := Perf(c.acc); got != c.want {
			t.Errorf("Perf(%v) = %d, want %d", c.acc, got, c.want)
		}
	}
	prev := 0
	for a := 0.0; a <= 100; a += 0.5 {
		if p := Perf(a); p < prev || p < PerfMin || p > PerfMax {
			t.Fatalf("Perf(%v) = %d after %d", a, p, prev)
		} else {
			prev = p
		}
	}
}
