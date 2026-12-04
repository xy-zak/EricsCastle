package index

import (
	"cmp"
	"slices"

	"ericscastle/internal/analysis"
)

// Match is every row matching q's filters, in q's order (no paging), with Mine set: what Analyse all queues.
func (x *Index) Match(q Query) []Row {
	m := newMatcher(q)
	var hits []hit
	x.mu.RLock()
	m.fav = x.meta.favs
	for _, e := range x.entries {
		if e.Broken || !matchAll(m, e) {
			continue
		}
		h := hit{Row: x.withMeta(e.Row), time: e.Time}
		h.Mine = m.mine(&e.Row)
		h.acc, h.hasAcc = m.accuracy(&e.Row)
		hits = append(hits, h)
	}
	x.mu.RUnlock()
	sortHits(hits, q.Sort)
	out := make([]Row, len(hits))
	for i, h := range hits {
		out[i] = h.Row
	}
	return out
}

func matchAll(m *matcher, e *entry) bool {
	for d := range dims {
		if !m.match(d, e) {
			return false
		}
	}
	return true
}

// AccuracyPoint is one analysed game on the accuracy-over-time chart, for one side.
type AccuracyPoint struct {
	ID       string                `json:"id"`
	Date     string                `json:"date"`
	Side     string                `json:"side"` // white or black
	Accuracy *float64              `json:"accuracy"`
	Phases   analysis.PhaseNumbers `json:"phases"`
	Perf     *int                  `json:"perf"`
	Opponent string                `json:"opponent"`
	Result   string                `json:"result"`
	Speed    string                `json:"speed"`
}

// AccuracyPoints are the analysed games matching q, oldest first, each for one side: the player filter's side when
// it is set, otherwise your side (in your games). A game with no one side to report (not yours, or yours on both
// sides: a game against a friend here) is left out.
func (x *Index) AccuracyPoints(q Query) []AccuracyPoint {
	m := newMatcher(q)
	type point struct {
		AccuracyPoint
		time string
	}
	var pts []point
	x.mu.RLock()
	m.fav = x.meta.favs
	for _, e := range x.entries {
		r := &e.Row
		if e.Broken || !r.Analysed || r.Accuracy == nil || !matchAll(m, e) {
			continue
		}
		var white, black bool
		switch {
		case q.Player != "":
			white, black = m.sides(r)
		case m.mine(r):
			white, black = m.mySide(r)
		}
		if white == black {
			continue // neither, or both
		}
		p := point{AccuracyPoint{ID: r.ID, Date: r.Date, Result: r.Result, Speed: r.Speed}, e.Time}
		if white {
			p.Side, p.Accuracy, p.Opponent = "white", r.Accuracy.White, r.Black
			if r.Perf != nil {
				p.Perf = r.Perf.White
			}
			if e.PhaseAcc != nil && e.PhaseAcc.White != nil {
				p.Phases = *e.PhaseAcc.White
			}
		} else {
			p.Side, p.Accuracy, p.Opponent = "black", r.Accuracy.Black, r.White
			if r.Perf != nil {
				p.Perf = r.Perf.Black
			}
			if e.PhaseAcc != nil && e.PhaseAcc.Black != nil {
				p.Phases = *e.PhaseAcc.Black
			}
		}
		if p.Accuracy == nil {
			continue
		}
		pts = append(pts, p)
	}
	x.mu.RUnlock()
	slices.SortFunc(pts, func(a, b point) int {
		return cmp.Or(cmp.Compare(a.Date, b.Date), cmp.Compare(a.time, b.time), cmp.Compare(a.ID, b.ID))
	})
	out := make([]AccuracyPoint, len(pts))
	for i, p := range pts {
		out[i] = p.AccuracyPoint
	}
	return out
}
