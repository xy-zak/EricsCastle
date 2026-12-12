// Package speed owns the speed bands a game falls in from its clock, and the library's vocabulary for them:
// ultrabullet, bullet, blitz, rapid, classical, correspondence, untimed. A game's estimated length is
// base + EstimateInc × increment seconds; the bands are its cut-offs. Lichess writes ultraBullet in camelCase,
// so Lichess is the one mapping from a library word to that spelling.
//
// It is a leaf: the standard library only.
package speed

// EstimateInc is the seconds a game is estimated to gain for each second of increment.
const EstimateInc = 40

// The bands' cut-offs, on Estimate's seconds: under 30 ultrabullet, under 180 bullet, under 480 blitz, under
// 1500 rapid, else classical.
const (
	ultraBulletMax = 30
	bulletMax      = 180
	blitzMax       = 480
	rapidMax       = 1500
)

// All is the library's speed vocabulary, fastest first. It is also their sort order.
var All = []string{"ultrabullet", "bullet", "blitz", "rapid", "classical", "correspondence", "untimed"}

// Estimate is a clock's estimated length in seconds: base plus EstimateInc for each second of increment.
func Estimate(base, inc int) int { return base + EstimateInc*inc }

// Band names an estimated length: ultrabullet, bullet, blitz, rapid or classical. Kept in step with the browser's
// copy (web/lichessrules.js) by testdata/contract/speeds.json.
func Band(est int) string {
	switch {
	case est < ultraBulletMax:
		return "ultrabullet"
	case est < bulletMax:
		return "bullet"
	case est < blitzMax:
		return "blitz"
	case est < rapidMax:
		return "rapid"
	}
	return "classical"
}

// Of names a clock's band from its base and increment.
func Of(base, inc int) string { return Band(Estimate(base, inc)) }

// Lichess is a library speed word in Lichess's spelling (its API and explorer write ultraBullet in camelCase).
// A word Lichess has no special spelling for is returned as it is (untimed has no Lichess perf).
func Lichess(name string) string {
	if name == "ultrabullet" {
		return "ultraBullet"
	}
	return name
}
