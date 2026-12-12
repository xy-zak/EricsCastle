package analysis

import (
	"math"
)

// Lichess's formulas, ported from its source (AGPL; the formulas, not the code):
//   - win %: scalachess chess/eval.scala, WinPercent.fromCentiPawns / winningChances (lila PR #11148);
//   - per-move accuracy: lila modules/analyse/src/main/AccuracyPercent.scala, fromWinPercents;
//   - game accuracy: the same file, gameAccuracy, with scalalib's Maths.standardDeviation (population),
//     weightedMean and harmonicMean.

// The win curve and the mate encoding are the browser's too (web/analysis/evalbar.js), kept in step by
// testdata/contract/wincurve.json.
const (
	winMultiplier = -0.00368208 // winningChances' MULTIPLIER
	cpCeiling     = 1000        // Eval.Cp.CEILING: scores are clamped to ±1000 before win %

	// fromWinPercents: a·e^(−k·loss) + b, fitted by Lichess to sample data, plus 1 ("uncertainty bonus (due to
	// imperfect analysis)"), clamped to 0..100. A move that doesn't lose win % is 100.
	accA     = 103.1668100711649
	accK     = 0.04354415386753951
	accB     = -3.166924740191411
	accBonus = 1

	// gameAccuracy: the volatility window is clamp(moves/10, 2, 8) positions, and its weight the standard deviation
	// of the win % in it, clamped to 0.5..12.
	windowMin, windowMax = 2, 8
	weightMin, weightMax = 0.5, 12

	// MateCP is what a mate counts as in the maths: sign × (MateCP − 10 × moves to mate) (docs/PLAN.md).
	MateCP = 10000
)

// CP is a score in centipawns for the maths, from cp or mate (the side the score is for: positive is good for it).
// A mate in 0 (the side to move is mated) is −MateCP.
func CP(cp, mate *int) int {
	switch {
	case mate != nil:
		m := *mate
		switch {
		case m > 0:
			return MateCP - 10*m
		case m < 0:
			return -MateCP - 10*m
		}
		return -MateCP
	case cp != nil:
		return *cp
	}
	return 0
}

// Win is the win % for a score in centipawns (Lichess: 50 + 50 × (2 / (1 + e^(−0.00368208 × cp)) − 1), cp clamped
// to ±1000).
func Win(cp int) float64 {
	c := float64(min(max(cp, -cpCeiling), cpCeiling))
	chances := 2/(1+math.Exp(winMultiplier*c)) - 1
	return 50 + 50*min(max(chances, -1), 1)
}

// MoveAccuracy is a move's accuracy from the mover's win % before and after it.
func MoveAccuracy(before, after float64) float64 {
	if after >= before {
		return 100
	}
	raw := accA*math.Exp(-accK*(before-after)) + accB + accBonus
	return min(max(raw, 0), 100)
}

// Weights are gameAccuracy's volatility weights, one per move, from the win % (White's point of view) of every
// position: the start, then after each move (len(wins) = moves + 1).
func Weights(wins []float64) []float64 {
	moves := len(wins) - 1
	if moves < 1 {
		return nil
	}
	size := min(max(moves/10, windowMin), windowMax)
	var windows [][]float64
	// Lichess: List.fill(windowSize.atMost(size) - 2)(take(windowSize)) ::: sliding(windowSize)
	for range max(0, min(size, len(wins))-2) {
		windows = append(windows, wins[:min(size, len(wins))])
	}
	if len(wins) <= size {
		windows = append(windows, wins) // Scala's sliding gives one short window when the list is shorter
	} else {
		for i := 0; i+size <= len(wins); i++ {
			windows = append(windows, wins[i:i+size])
		}
	}
	out := make([]float64, moves)
	for i := range out {
		out[i] = min(max(stddev(windows[i]), weightMin), weightMax)
	}
	return out
}

func stddev(xs []float64) float64 {
	if len(xs) == 0 {
		return 0
	}
	mean := 0.0
	for _, x := range xs {
		mean += x
	}
	mean /= float64(len(xs))
	v := 0.0
	for _, x := range xs {
		v += (x - mean) * (x - mean)
	}
	return math.Sqrt(v / float64(len(xs)))
}

// Accuracy is Lichess's mean of the weighted mean and the harmonic mean of some moves' accuracies, each with its
// weight. ok is false for no moves.
func Accuracy(accs, weights []float64) (float64, bool) {
	if len(accs) == 0 {
		return 0, false
	}
	var sum, wsum, inv float64
	for i, a := range accs {
		sum += a * weights[i]
		wsum += weights[i]
		inv += 1 / max(1, a)
	}
	if wsum == 0 {
		return 0, false
	}
	weighted := sum / wsum
	harmonic := float64(len(accs)) / inv
	return (weighted + harmonic) / 2, true
}

// round1 rounds to one decimal.
func round1(x float64) float64 { return math.Round(x*10) / 10 }
