package index

import (
	"cmp"
	"iter"
	"slices"

	"ericscastle/internal/analysis"
)

// Progress by play: accuracy, the clock, style, habits, milestones and bots (progressplay.js draws them).

// accuracy: your accuracy month by month, the errors' heat, and your labels then and now.
func (p *Progress) accuracy(games []*pgame) {
	var analysed []*pgame
	for _, g := range games {
		if g.acc() != nil && g.day >= 0 {
			analysed = append(analysed, g)
		}
	}
	// month by month
	p.Accuracy = []AccMonth{}
	for i := 0; i < len(analysed); {
		mo := monthOf(analysed[i].day)
		j := i
		var all []float64
		ph := map[string][]float64{}
		for ; j < len(analysed) && monthOf(analysed[j].day) == mo; j++ {
			g := analysed[j]
			all = append(all, *g.acc())
			for k, v := range g.phases() {
				ph[k] = append(ph[k], v)
			}
		}
		am := AccMonth{Month: mo, N: len(all), Q: quartiles(all), Phases: map[string]PhaseMonth{}}
		for k, vs := range ph {
			am.Phases[k] = PhaseMonth{N: len(vs), Q: quartiles(vs)}
		}
		p.Accuracy = append(p.Accuracy, am)
		i = j
	}

	// the heat: months while there are few, else quarters, else years
	p.Heat = Heat{Unit: "month", Rows: []HeatRow{}}
	var withMoves []*pgame
	for _, g := range analysed {
		if g.me.Moves != nil {
			withMoves = append(withMoves, g)
		}
	}
	if n := len(withMoves); n > 0 {
		span := monthOf(withMoves[n-1].day) - monthOf(withMoves[0].day) + 1
		period := func(d int) int { return monthOf(d) }
		switch {
		case span > 72:
			p.Heat.Unit = "year"
			period = func(d int) int { return dayTime(d).Year() }
		case span > 18:
			p.Heat.Unit = "quarter"
			period = func(d int) int { return monthOf(d) / 3 }
		}
		for _, g := range withMoves {
			pr := period(g.day)
			rows := p.Heat.Rows
			if len(rows) == 0 || rows[len(rows)-1].Period != pr {
				p.Heat.Rows = append(p.Heat.Rows, HeatRow{Period: pr, Moves: make([]int, MoveBins), Errs: make([]int, MoveBins)})
			}
			r := &p.Heat.Rows[len(p.Heat.Rows)-1]
			r.Games++
			for i := range MoveBins {
				r.Moves[i] += g.me.Moves[i]
				r.Errs[i] += g.me.Errs[i]
			}
		}
	}

	// the labels, then and now
	half := len(analysed) / 2
	p.Labels = LabelSplit{Then: labelTally(analysed[:half]), Now: labelTally(analysed[half:])}
}

func (g *pgame) phases() iter.Seq2[string, float64] {
	return func(yield func(string, float64) bool) {
		pa := g.phase
		if pa == nil || !g.r.Analysed {
			return
		}
		for _, ph := range [...]struct {
			k string
			v *float64
		}{{"opening", pa.Opening}, {"middlegame", pa.Middlegame}, {"endgame", pa.Endgame}} {
			if ph.v != nil && !yield(ph.k, *ph.v) {
				return
			}
		}
	}
}

func labelTally(games []*pgame) LabelTally {
	t := LabelTally{Counts: map[string]int{}, From: -1, To: -1}
	for _, g := range games {
		c := g.counts()
		if c == nil {
			continue
		}
		if t.From < 0 {
			t.From = g.day
		}
		t.To = g.day
		t.Games++
		t.Moves += g.myMoves()
		for _, l := range append(slices.Clone(analysis.Notable), analysis.Book) {
			t.Counts[l] += c.Get(l)
		}
	}
	return t
}

// quartiles are the 25th, 50th and 75th percentiles of vs (linear between neighbours), to one decimal.
func quartiles(vs []float64) [3]float64 {
	s := slices.Clone(vs)
	slices.Sort(s)
	q := func(p float64) float64 {
		if len(s) == 0 {
			return 0
		}
		x := p * float64(len(s)-1)
		i := int(x)
		if i+1 >= len(s) {
			return s[len(s)-1]
		}
		return s[i] + (s[i+1]-s[i])*(x-float64(i))
	}
	return [3]float64{round1(q(.25)), round1(q(.5)), round1(q(.75))}
}

// ShortAt is a clock short of time: under a tenth of the start.
const ShortAt = 0.1

func (p *Progress) clock(games []*pgame) {
	c := Clock{Spent: make([]float64, Stretches), OppSpent: make([]float64, Stretches)}
	nb := len(ClockBins) + 1
	c.Moves, c.Errs, c.OppMoves, c.OppErrs = make([]int, nb), make([]int, nb), make([]int, nb), make([]int, nb)
	for _, g := range games {
		end := ending(g)
		if end == "time" {
			if g.res < 0 {
				c.Flagged++
				if g.f.End != nil {
					c.FlagN++
					if g.mine(*g.f.End) >= FlagWinAt {
						c.FlagWin++
					}
				}
			} else if g.res > 0 {
				c.Flagging++
			}
		}
		if g.me.Spent == nil || g.op.Spent == nil {
			continue
		}
		c.N++
		for i := range Stretches {
			c.Spent[i] += g.me.Spent[i]
			c.OppSpent[i] += g.op.Spent[i]
		}
		if g.me.Low != nil && *g.me.Low < ShortAt {
			c.Short++
		}
		// the bins index both sides' slices, so both must have them (a cache is untrusted input)
		if len(g.me.ClockMoves) == nb && len(g.me.ClockErrs) == nb && len(g.op.ClockMoves) == nb && len(g.op.ClockErrs) == nb {
			for i := range nb {
				c.Moves[i] += g.me.ClockMoves[i]
				c.Errs[i] += g.me.ClockErrs[i]
				c.OppMoves[i] += g.op.ClockMoves[i]
				c.OppErrs[i] += g.op.ClockErrs[i]
			}
		}
	}
	if c.N > 0 {
		for i := range Stretches {
			c.Spent[i] = round3(c.Spent[i] / float64(c.N))
			c.OppSpent[i] = round3(c.OppSpent[i] / float64(c.N))
		}
	}
	p.Clock = c
}

// The style radar's axes, each 0–100: your accuracy in each phase, conversion and saves (from win %), clock
// handling (games not short of time) and clean games (no blunder).
var StyleAxes = []string{"opening", "middlegame", "endgame", "conversion", "defence", "clock", "clean"}

func style(games []*pgame) StyleSplit {
	half := len(games) / 2
	return StyleSplit{Then: styleOf(games[:half]), Now: styleOf(games[half:])}
}

func styleOf(games []*pgame) Style {
	s := Style{Axes: map[string]*float64{}, N: map[string]int{}, From: -1, To: -1, Games: len(games)}
	sum := map[string]float64{}
	add := func(axis string, v float64) { sum[axis] += v; s.N[axis]++ }
	for _, g := range games {
		if g.day >= 0 {
			if s.From < 0 {
				s.From = g.day
			}
			s.To = g.day
		}
		for k, v := range g.phases() {
			add(k, v)
		}
		if g.f.Evals != "" {
			if g.me.Hi != nil && *g.me.Hi >= ChanceAt {
				add("conversion", map[bool]float64{true: 100}[g.res > 0])
			}
			if g.me.Lo != nil && *g.me.Lo <= TroubleAt {
				add("defence", map[bool]float64{true: 100}[g.res >= 0])
			}
		}
		if g.me.Low != nil {
			add("clock", map[bool]float64{true: 100}[*g.me.Low >= ShortAt])
		}
		if c := g.counts(); c != nil {
			add("clean", map[bool]float64{true: 100}[c.Blunder == 0])
		}
	}
	for _, a := range StyleAxes {
		if n := s.N[a]; n >= 3 {
			s.Axes[a] = ptr(round1(sum[a] / float64(n)))
		} else {
			s.Axes[a] = nil
		}
	}
	return s
}

func habits(games []*pgame) Habits {
	h := Habits{Moves: make([]int, CastleMoves), Mates: map[string]int{}, MatedBy: map[string]int{}}
	var when []int
	for _, g := range games {
		switch {
		case g.me.Castled > 0:
			if g.me.Long {
				h.Long++
			} else {
				h.Short++
			}
			when = append(when, g.me.Castled)
			h.Moves[min(g.me.Castled, CastleMoves)-1]++
		case g.r.Plies >= 40 && len(g.f.Open) > 0:
			h.Never++
		}
		if g.f.Mate != "" {
			if g.res > 0 {
				h.Mates[g.f.Mate]++
			} else if g.res < 0 {
				h.MatedBy[g.f.Mate]++
			}
		}
	}
	if len(when) > 0 {
		slices.Sort(when)
		h.Median = when[len(when)/2]
	}
	return h
}

// Milestones: games counted at these, and ratings in steps of RatingStep (from MilestoneFloor up).
var gameCounts = []int{100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000}

const (
	RatingStep     = 100
	MilestoneFloor = 1000
	// RatingSettle is how many games a rating has before its new highs count (a new rating swings wildly).
	RatingSettle = 20
	// MilestoneMost is how many of the newest milestones are sent.
	MilestoneMost = 80
)

func milestones(games []*pgame) []Milestone {
	out := []Milestone{}
	ms := func(kind string, n int, g *pgame) Milestone {
		return Milestone{Kind: kind, N: n, Day: g.day, ID: g.r.ID, Opp: g.opp}
	}
	beat := MilestoneFloor/RatingStep - 1
	firstWin, firstBrill := false, false
	peaks := map[series]int{}  // the highest step reached
	played := map[series]int{} // the games so far
	run, best := 0, 0
	var bestEnd *pgame
	ci := 0
	for i, g := range games {
		if i == 0 {
			out = append(out, ms("first", 0, g))
		}
		for ci < len(gameCounts) && i+1 == gameCounts[ci] {
			out = append(out, ms("games", gameCounts[ci], g))
			ci++
		}
		if g.res > 0 {
			if !firstWin {
				firstWin = true
				out = append(out, ms("firstWin", 0, g))
			}
			if !g.oppBot && g.oppElo > 0 && g.oppElo/RatingStep > beat {
				beat = g.oppElo / RatingStep
				out = append(out, ms("beat", beat*RatingStep, g))
			}
			run++
			if run > best {
				best, bestEnd = run, g
			}
		} else {
			run = 0
		}
		if !firstBrill && len(g.me.Brilliant) > 0 {
			firstBrill = true
			out = append(out, ms("brilliant", 0, g))
		}
		if site := g.r.Source; (site == "lichess" || site == "chesscom") && g.elo > 0 {
			key := series{site, g.r.Speed}
			after := g.elo
			if g.me.Diff != nil {
				after += *g.me.Diff
			}
			step := after / RatingStep
			played[key]++
			if played[key] <= RatingSettle {
				// a new rating swings while it settles: its peak so far only sets the bar
				peaks[key] = max(peaks[key], step, MilestoneFloor/RatingStep-1)
			} else if step > peaks[key] && after >= MilestoneFloor {
				peaks[key] = step
				m := ms("rating", step*RatingStep, g)
				m.Key = site + ":" + g.r.Speed
				out = append(out, m)
			}
		}
	}
	if best >= 5 && bestEnd != nil {
		out = append(out, ms("streak", best, bestEnd))
	}
	slices.SortStableFunc(out, func(a, b Milestone) int { return cmp.Compare(a.Day, b.Day) })
	if len(out) > MilestoneMost {
		out = append(out[:1], out[len(out)-MilestoneMost+1:]...) // the first game, and the newest
	}
	return out
}

func bots(games []*pgame) []BotTally {
	by := map[string]*BotTally{}
	for _, g := range games {
		if !g.oppBot {
			continue
		}
		t := BotTally{Name: g.opp, Level: g.oppLvl}
		if g.oppLvl == 0 && g.oppElo > 0 {
			t.Elo = (g.oppElo + RatingStep/2) / RatingStep * RatingStep
		}
		key := t.Name + "\x00" + string(rune(t.Elo)) + "\x00" + string(rune(t.Level))
		b := by[key]
		if b == nil {
			b = &t
			by[key] = b
		}
		b.add(g)
	}
	out := make([]BotTally, 0, len(by))
	for _, b := range by {
		out = append(out, *b)
	}
	slices.SortFunc(out, func(a, b BotTally) int {
		return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.Level, b.Level), cmp.Compare(a.Elo, b.Elo))
	})
	return out
}
