package index

import (
	"cmp"
	"slices"
	"strings"
)

// Progress by game: the openings, the opponents (expected score, scatter, rivals, upsets), how games were decided
// (progressgames.js draws them).

// The openings' tree: OpenDepth plies deep, a move kept when OpenMin games (and an OpenShare-th of the side's) went
// through it, OpenKids at most under each move.
const (
	OpenDepth = 6
	OpenMin   = 2
	OpenShare = 120
	OpenKids  = 8
	// StreamFamilies is how many families the stream names (the rest are one band); TableRows the table's rows.
	StreamFamilies = 6
	TableRows      = 12
	// ExitMoves: the book-exit histogram counts moves 1 to ExitMoves (the last is that move and later); CastleMoves
	// the same for castling.
	ExitMoves   = 25
	CastleMoves = 25
)

func openingsOf(games []*pgame) Openings {
	o := Openings{White: &Node{}, Black: &Node{}, Table: []OpeningRow{}, Exits: make([]int, ExitMoves)}
	fams := map[string]int{}
	for _, g := range games {
		root := o.Black
		if g.white {
			root = o.White
		}
		root.G++
		root.S += g.score()
		n := root
		for _, san := range g.f.Open[:min(len(g.f.Open), OpenDepth)] {
			var kid *Node
			for _, k := range n.Kids {
				if k.SAN == san {
					kid = k
					break
				}
			}
			if kid == nil {
				kid = &Node{SAN: san}
				n.Kids = append(n.Kids, kid)
			}
			kid.G++
			kid.S += g.score()
			n = kid
		}
		if g.family != "" {
			fams[g.family]++
		}
		if g.f.Book > 0 {
			o.Exits[min((g.f.Book+1)/2, ExitMoves)-1]++
		}
	}
	for _, root := range []*Node{o.White, o.Black} {
		prune(root, max(OpenMin, root.G/OpenShare))
	}

	// the stream: the most played families, month by month
	top := topN(fams, StreamFamilies)
	if len(games) > 0 {
		first, last := -1, -1
		for _, g := range games {
			if g.day >= 0 {
				if first < 0 {
					first = monthOf(g.day)
				}
				last = monthOf(g.day)
			}
		}
		if first >= 0 {
			for mo := first; mo <= last; mo++ {
				o.Months = append(o.Months, mo)
			}
			idx := map[string]int{}
			for i, f := range top {
				idx[f] = i
				o.Stream = append(o.Stream, Family{Name: f, Counts: make([]int, len(o.Months))})
			}
			other := Family{Name: "", Counts: make([]int, len(o.Months))}
			for _, g := range games {
				if g.day < 0 {
					continue
				}
				if i, ok := idx[g.family]; ok && g.family != "" {
					o.Stream[i].Counts[monthOf(g.day)-first]++
				} else {
					other.Counts[monthOf(g.day)-first]++
				}
			}
			o.Stream = append(o.Stream, other)
		}
	}

	// the table: each family's record, your accuracy in it, and how you stood as you left the book
	type row struct {
		OpeningRow
		ecos           map[string]int
		white          int
		accSum, outSum float64
	}
	rows := map[string]*row{}
	for _, g := range games {
		if g.family == "" {
			continue
		}
		r := rows[g.family]
		if r == nil {
			r = &row{OpeningRow: OpeningRow{Name: g.family}, ecos: map[string]int{}}
			rows[g.family] = r
		}
		r.add(g)
		if g.white {
			r.white++
		}
		if g.r.ECO != "" {
			r.ecos[g.r.ECO]++
		}
		if a := g.acc(); a != nil {
			r.accSum += *a
			r.AccN++
		}
		if g.f.BookW != nil {
			r.outSum += g.mine(*g.f.BookW)
			r.OutN++
		}
	}
	for _, name := range topN(fams, TableRows) {
		r := rows[name]
		r.ECO = topKey(r.ecos)
		r.Colour = "black"
		if r.white*2 >= r.G {
			r.Colour = "white"
		}
		if r.AccN > 0 {
			r.Acc = ptr(round1(r.accSum / float64(r.AccN)))
		}
		if r.OutN > 0 {
			r.Out = ptr(round1(r.outSum / float64(r.OutN)))
		}
		o.Table = append(o.Table, r.OpeningRow)
	}
	return o
}

func prune(n *Node, least int) {
	n.Kids = slices.DeleteFunc(n.Kids, func(k *Node) bool { return k.G < least })
	slices.SortFunc(n.Kids, func(a, b *Node) int { return cmp.Or(cmp.Compare(b.G, a.G), cmp.Compare(a.SAN, b.SAN)) })
	if len(n.Kids) > OpenKids {
		n.Kids = n.Kids[:OpenKids]
	}
	for _, k := range n.Kids {
		prune(k, least)
	}
}

// topN is c's keys with the highest counts, at most n ("" left out).
func topN(c map[string]int, n int) []string {
	keys := make([]string, 0, len(c))
	for k := range c {
		if k != "" {
			keys = append(keys, k)
		}
	}
	slices.SortFunc(keys, func(a, b string) int { return cmp.Or(cmp.Compare(c[b], c[a]), cmp.Compare(a, b)) })
	return keys[:min(n, len(keys))]
}

// Rivals need RivalMin games to be a nemesis or a favourite; the top list has RivalTop, each with its RivalLast
// last results. Upsets lists UpsetTop each way.
const (
	RivalMin  = 5
	RivalTop  = 6
	RivalLast = 10
	UpsetTop  = 5
	// DiffStep and DiffMost bin the expected-score chart's rating gaps.
	DiffStep = 50
	DiffMost = 400
)

func (p *Progress) opponents(games []*pgame) {
	bins := map[int]*DiffBin{}
	riv := map[string]*Rival{}
	var wins, losses []*pgame
	p.Scatter = Scatter{Day: []int{}, Opp: []int{}, Res: []int{}}
	for _, g := range games {
		if g.oppBot {
			continue
		}
		if g.elo > 0 && g.oppElo > 0 {
			d := g.oppElo - g.elo
			b := min(max(int(roundHalf(float64(d)/DiffStep))*DiffStep, -DiffMost), DiffMost)
			if bins[b] == nil {
				bins[b] = &DiffBin{D: b}
			}
			bins[b].G++
			bins[b].S += g.score()
			switch g.res {
			case 1:
				wins = append(wins, g)
			case -1:
				losses = append(losses, g)
			}
		}
		if g.oppElo > 0 && g.day >= 0 {
			p.Scatter.Day = append(p.Scatter.Day, g.day)
			p.Scatter.Opp = append(p.Scatter.Opp, g.oppElo)
			p.Scatter.Res = append(p.Scatter.Res, g.res)
		}
		k := strings.ToLower(g.opp)
		if k == "" || k == "?" {
			continue
		}
		r := riv[k]
		if r == nil {
			r = &Rival{Name: g.opp}
			riv[k] = r
		}
		r.add(g)
		r.last = append(r.last, "ldw"[g.res+1])
		if len(r.last) > RivalLast {
			r.last = r.last[:copy(r.last, r.last[len(r.last)-RivalLast:])]
		}
		r.Day = g.day
	}
	p.Expect = []DiffBin{}
	for d := -DiffMost; d <= DiffMost; d += DiffStep {
		if b := bins[d]; b != nil {
			p.Expect = append(p.Expect, *b)
		}
	}
	list := make([]*Rival, 0, len(riv))
	for _, r := range riv {
		r.Last = string(r.last)
		list = append(list, r)
	}
	slices.SortFunc(list, func(a, b *Rival) int {
		return cmp.Or(cmp.Compare(b.G, a.G), cmp.Compare(b.Day, a.Day), cmp.Compare(a.Name, b.Name))
	})
	p.Rivals.Top = []Rival{}
	for _, r := range list[:min(RivalTop, len(list))] {
		p.Rivals.Top = append(p.Rivals.Top, *r)
	}
	score := func(r *Rival) float64 { return (float64(r.W) + float64(r.D)/2) / float64(r.G) }
	for _, r := range list {
		if r.G < RivalMin {
			continue
		}
		if s := score(r); s < 0.5 && (p.Rivals.Nemesis == nil || s < score(p.Rivals.Nemesis)) {
			p.Rivals.Nemesis = r
		}
		if s := score(r); s > 0.5 && (p.Rivals.Favourite == nil || s > score(p.Rivals.Favourite)) {
			p.Rivals.Favourite = r
		}
	}

	ref := func(g *pgame) GameRef {
		return GameRef{ID: g.r.ID, Day: g.day, Opp: g.opp, OppElo: g.oppElo, Elo: g.elo, Res: g.res, Colour: g.colour(), Speed: g.r.Speed}
	}
	p.Upsets = Upsets{Best: []GameRef{}, Worst: []GameRef{}}
	for _, g := range topBy(wins, UpsetTop, func(g *pgame) int { return g.oppElo - g.elo }) {
		p.Upsets.Best = append(p.Upsets.Best, ref(g))
	}
	for _, g := range topBy(losses, UpsetTop, func(g *pgame) int { return g.elo - g.oppElo }) {
		p.Upsets.Worst = append(p.Upsets.Worst, ref(g))
	}
}

// topBy is the n games with the most by, most first, the earlier game first on a tie (as a stable sort would give),
// without sorting them all.
func topBy(games []*pgame, n int, by func(*pgame) int) []*pgame {
	top := make([]*pgame, 0, n+1)
	for _, g := range games {
		v, i := by(g), len(top)
		for i > 0 && by(top[i-1]) < v {
			i--
		}
		if i < n {
			top = slices.Insert(top, i, g)
			top = top[:min(n, len(top))]
		}
	}
	return top
}

func roundHalf(f float64) float64 {
	if f < 0 {
		return -float64(int(-f + 0.5))
	}
	return float64(int(f + 0.5))
}

// Win % bounds: a game stands winning from WinningAt, losing under LosingAt; a chance is reaching ChanceAt, trouble
// falling to TroubleAt; resigning at PlayableAt or better gave up a playable game; a flag from FlagWinAt or better
// lost a winning one; a costly move gives away TurnAt or more.
const (
	WinningAt  = 66.7
	LosingAt   = 33.3
	ChanceAt   = 80
	TroubleAt  = 20
	PlayableAt = 40
	FlagWinAt  = 60
	TurnAt     = 20
	// LengthBins: game lengths in tens of moves (the last is 101 and on).
	LengthBins = 11
)

// decided: how the games stood after move 20 and how they ended, conversion and saves, what lost the losses, how
// every game ended and how long it was.
func (p *Progress) decided(games []*pgame) {
	p.Flow.At20 = map[string][3]int{"winning": {}, "level": {}, "losing": {}}
	p.Endings = EndingTally{Won: map[string]int{}, Drawn: map[string]int{}, Lost: map[string]int{}}
	p.Lengths = make([][3]int, LengthBins)
	for _, g := range games {
		f := g.f
		col := 1 - g.res // won 0, drawn 1, lost 2
		p.Lengths[min((g.r.Plies+1)/2/10, LengthBins-1)][col]++
		end := ending(g)
		switch g.res {
		case 1:
			p.Endings.Won[end]++
		case 0:
			p.Endings.Drawn[end]++
		default:
			p.Endings.Lost[end]++
		}
		if f.Evals == "" || f.Win20 == nil {
			if g.res < 0 {
				p.Autopsy.Unknown++ // even a loss on time: the causes are shares of the losses that can tell them all
			}
			continue
		}
		p.Flow.N++
		at := "level"
		switch w := g.mine(*f.Win20); {
		case w >= WinningAt:
			at = "winning"
		case w <= LosingAt:
			at = "losing"
		}
		v := p.Flow.At20[at]
		v[col]++
		p.Flow.At20[at] = v
		if g.me.Hi != nil && *g.me.Hi >= ChanceAt {
			p.Flow.Chances++
			if g.res > 0 {
				p.Flow.Converted++
			}
		}
		if g.me.Lo != nil && *g.me.Lo <= TroubleAt {
			p.Flow.Trouble++
			if g.res >= 0 {
				p.Flow.Saved++
			}
		}
		if g.res >= 0 {
			continue
		}
		switch {
		case end == "time":
			p.Autopsy.Time++
		case end == "resignation" && f.End != nil && g.mine(*f.End) >= PlayableAt:
			p.Autopsy.Resigned++
		case g.me.Turn != nil && g.me.Turn.Loss >= TurnAt:
			switch g.me.Turn.Phase {
			case "endgame":
				p.Autopsy.Endgame++
			case "middlegame":
				p.Autopsy.Middlegame++
			default:
				p.Autopsy.Opening++
			}
		default:
			p.Autopsy.Ground++
		}
	}
}

// ending is how g ended, in Endings' words, from its ending tag, else its Termination and its last move.
func ending(g *pgame) string {
	e := g.r.Ending
	switch {
	case e == "timeVsInsufficient":
		return "time"
	case e != "":
		return e
	case g.r.Termination == "Time forfeit":
		return "time"
	case g.f.Mate != "":
		return "checkmate"
	case g.r.Termination == "Abandoned":
		return "abandoned"
	case g.res == 0:
		return "draw"
	case strings.EqualFold(g.r.Termination, "Normal"):
		return "resignation"
	}
	return "other"
}
