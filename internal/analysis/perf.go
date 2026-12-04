package analysis

// The performance rating is an estimate, not a rating: a fixed mapping from a side's game accuracy to an Elo-like
// number, so a game can say "played like ≈1850". There's no published formula for it (Chess.com's "Game Rating" is
// private), so the curve is our own: piecewise linear through the anchor points below, hand-fitted to the rough
// relation between Lichess accuracy and rating that players have measured on large samples of rated games (club
// players around 70–80 %, masters around 90 %, the top engines' level near 100 %). One game is a small sample, so
// the UI always shows it as an estimate ("≈1850"). Clamped to PerfMin..PerfMax; none for a side with fewer than
// PerfMinMoves moves.
const (
	PerfMin      = 400
	PerfMax      = 3200
	PerfMinMoves = 10
)

// perfCurve: accuracy → Elo-like anchor points, in increasing accuracy.
var perfCurve = [][2]float64{
	{0, 400}, {40, 600}, {50, 800}, {60, 1050}, {70, 1350}, {80, 1700},
	{85, 1950}, {90, 2250}, {94, 2600}, {97, 2900}, {100, 3200},
}

// Perf is the performance estimate for a side's game accuracy.
func Perf(accuracy float64) int {
	c := perfCurve
	if accuracy <= c[0][0] {
		return PerfMin
	}
	for i := 1; i < len(c); i++ {
		if accuracy <= c[i][0] {
			a, b := c[i-1], c[i]
			e := a[1] + (accuracy-a[0])/(b[0]-a[0])*(b[1]-a[1])
			return min(max(int(e+0.5), PerfMin), PerfMax)
		}
	}
	return PerfMax
}
