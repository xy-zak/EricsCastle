package index

import (
	"cmp"
	"slices"
	"time"
)

// Progress over time: the ratings (their drop and eras), the calendar, sessions (progresstime.js draws them).

// series is a rating's site and speed (a Series's Key, without making the string for every game).
type series struct{ site, speed string }

// ratings are the player's ratings, one Series per site and speed, from the synced games' rating tags.
func ratings(games []*pgame, today int) []Series {
	type acc struct {
		s     *Series
		days  map[int]int
		order []int
		games []*pgame
	}
	by := map[series]*acc{}
	var order []*acc
	for _, g := range games {
		site := g.r.Source
		if site != "lichess" && site != "chesscom" || g.elo <= 0 || g.day < 0 {
			continue
		}
		a := by[series{site, g.r.Speed}]
		if a == nil {
			a = &acc{s: &Series{Key: site + ":" + g.r.Speed, Site: site, Speed: g.r.Speed}, days: map[int]int{}}
			by[series{site, g.r.Speed}] = a
			order = append(order, a)
		}
		after := g.elo
		if g.me.Diff != nil {
			after += *g.me.Diff
		}
		if _, ok := a.days[g.day]; !ok {
			a.order = append(a.order, g.day)
		}
		a.days[g.day] = after
		a.s.Games++
		a.games = append(a.games, g)
	}
	out := []Series{}
	for _, a := range order {
		s := a.s
		for _, d := range a.order {
			s.Points = append(s.Points, [2]int{d, a.days[d]})
		}
		last := s.Points[len(s.Points)-1]
		s.Current = last[1]
		s.Peak = RatingAt{s.Points[0][1], s.Points[0][0]}
		var ago *int
		for _, pt := range s.Points {
			if pt[0] <= today-90 {
				ago = &pt[1]
			}
			if pt[1] > s.Peak.Rating {
				s.Peak = RatingAt{pt[1], pt[0]}
			}
		}
		if ago != nil {
			v := *ago
			s.Ago90 = &v
		}
		s.Drop = drop(s.Points)
		s.Eras = eras(s.Points, a.games)
		out = append(out, *s)
	}
	slices.SortFunc(out, func(a, b Series) int {
		return cmp.Or(cmp.Compare(b.Games, a.Games), cmp.Compare(a.Key, b.Key))
	})
	return out
}

// drop is the deepest fall from a peak in points, and when the peak was reached again; nil when it never fell.
func drop(points [][2]int) *Drop {
	var best *Drop
	peak := points[0]
	for i, pt := range points {
		if pt[1] > peak[1] {
			peak = pt
		}
		if fall := peak[1] - pt[1]; fall > 0 && (best == nil || fall > best.From.Rating-best.To.Rating) {
			best = &Drop{From: RatingAt{peak[1], peak[0]}, To: RatingAt{pt[1], pt[0]}, Recovered: -1}
			for _, later := range points[i+1:] {
				if later[1] >= peak[1] {
					best.Recovered = later[0]
					break
				}
			}
		}
	}
	return best
}

// Era detection: the rating's line split where it bends most (a straight line from one end to the other misses a
// day by more than a bend, eraBend points or more, with eraMinDays days at least on each side; of every bend, the one
// leaving the most eras, eraMost at most), each piece then called a climb or a
// slump when it gains or loses eraMove points, else a plateau, and neighbours of a kind joined.
const (
	eraBend    = 35
	eraMove    = 40
	eraMinDays = 6
	eraMost    = 9
)

func eras(points [][2]int, games []*pgame) []Era {
	if len(points) < 2*eraMinDays {
		return nil
	}
	type piece struct{ a, b int }
	kind := func(pc piece) string {
		switch d := points[pc.b][1] - points[pc.a][1]; {
		case d >= eraMove:
			return "climb"
		case d <= -eraMove:
			return "slump"
		}
		return "plateau"
	}
	// the split with the most eras, eraMost at most, once neighbours of a kind are joined (the eras come and go as the
	// bend grows, so every bend up to a flat line is tried)
	var pieces []piece
	for bend := float64(eraBend); ; bend *= 1.15 {
		cuts := split(points, 0, len(points)-1, bend, nil)
		bounds := append(append([]int{0}, cuts...), len(points)-1)
		var ps []piece
		for i := 0; i+1 < len(bounds); i++ {
			pc := piece{bounds[i], bounds[i+1]}
			if n := len(ps); n > 0 && kind(ps[n-1]) == kind(pc) {
				ps[n-1].b = pc.b
				continue
			}
			ps = append(ps, pc)
		}
		if len(ps) <= eraMost && len(ps) > len(pieces) {
			pieces = ps
		}
		if len(cuts) == 0 {
			break
		}
	}
	out := make([]Era, 0, len(pieces))
	for i, pc := range pieces {
		e := Era{Kind: kind(pc), From: points[pc.a][0], To: points[pc.b][0], Start: points[pc.a][1], End: points[pc.b][1]}
		fams := map[string]int{}
		for _, g := range games {
			// a day on the boundary belongs to the era after it (but the last day to the last era)
			if g.day < e.From || g.day > e.To || g.day == e.To && i < len(pieces)-1 {
				continue
			}
			e.Games++
			e.Score += g.score()
			if g.family != "" {
				fams[g.family]++
			}
		}
		e.Opening = topKey(fams)
		if weeks := float64(e.To-e.From+1) / 7; weeks > 0 {
			e.Speedup = round1(float64(e.Games) / weeks)
		}
		out = append(out, e)
	}
	return out
}

// split finds where points[a..b] bends more than bend from the straight line between its ends, recursively.
func split(points [][2]int, a, b int, bend float64, cuts []int) []int {
	if b-a < 2*eraMinDays {
		return cuts
	}
	d0, v0, d1, v1 := float64(points[a][0]), float64(points[a][1]), float64(points[b][0]), float64(points[b][1])
	best, at := 0.0, -1
	for k := a + eraMinDays; k <= b-eraMinDays; k++ {
		line := v0
		if d1 > d0 {
			line = v0 + (v1-v0)*(float64(points[k][0])-d0)/(d1-d0)
		}
		if dev := abs(float64(points[k][1]) - line); dev > best {
			best, at = dev, k
		}
	}
	if at < 0 || best <= bend {
		return cuts
	}
	cuts = split(points, a, at, bend, cuts)
	cuts = append(cuts, at)
	return split(points, at, b, bend, cuts)
}

func abs(f float64) float64 {
	if f < 0 {
		return -f
	}
	return f
}

// calendar: games and results by day, and by weekday and hour.
func (p *Progress) calendar(games []*pgame) {
	p.Days = [][5]int{}
	p.Punch = make([][]Tally, 7)
	for i := range p.Punch {
		p.Punch[i] = make([]Tally, 24)
	}
	for _, g := range games {
		if g.day < 0 {
			continue
		}
		if n := len(p.Days); n == 0 || p.Days[n-1][0] != g.day {
			p.Days = append(p.Days, [5]int{g.day})
		}
		d := &p.Days[len(p.Days)-1]
		d[1]++
		d[2+1-g.res]++ // wins, draws, losses
		if !g.at.IsZero() {
			wd := (int(g.at.Weekday()) + 6) % 7
			p.Punch[wd][g.at.Hour()].add(g)
		}
	}
}

// sessionGap is how long after a game ends the next may start and still be in its session.
const sessionGap = 30 * time.Minute

// FatigueGames is how far the fatigue curve counts places in a session (the last is that place and on).
const FatigueGames = 10

func sessions(games []*pgame) Sessions {
	s := Sessions{Fatigue: make([]Tally, FatigueGames), After: map[string]Tally{}}
	var prev *pgame
	place, losses := 0, 0
	add := func(k string, g *pgame) { t := s.After[k]; t.add(g); s.After[k] = t }
	for _, g := range games {
		if g.at.IsZero() || g.r.Speed == "correspondence" || g.r.Speed == "untimed" {
			prev = nil
			continue
		}
		if prev == nil || g.at.Sub(prev.at) > duration(prev)+sessionGap {
			s.Count++
			place, losses = 0, 0
			add("first", g)
		} else {
			switch {
			case losses >= 2:
				add("losses", g)
			case prev.res < 0:
				add("loss", g)
			case prev.res == 0:
				add("draw", g)
			default:
				add("win", g)
			}
		}
		s.Fatigue[min(place, FatigueGames-1)].add(g)
		place++
		if g.res < 0 {
			losses++
		} else {
			losses = 0
		}
		prev = g
	}
	return s
}

// duration is about how long g took: both clocks' time used, or with no clocks, most of both starting times.
func duration(g *pgame) time.Duration {
	if g.r.Base == 0 {
		return 0
	}
	base := float64(g.r.Base) * 1000
	used := 1.2
	if g.me.Spent != nil && g.op.Spent != nil {
		used = 0
		for i := range g.me.Spent {
			used += g.me.Spent[i] + g.op.Spent[i]
		}
	}
	return time.Duration(used * base * float64(time.Millisecond))
}
