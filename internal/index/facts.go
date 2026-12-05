package index

import (
	"math"
	"strconv"
	"strings"

	"ericscastle/internal/analysis"
	"ericscastle/internal/pgn"
)

// Facts are what Progress needs of a game beyond its Row, worked out once when the game (or its analysis) is read,
// and cached with it in index.json, so the Progress tab never opens a game file to count. Everything in them is
// from the game's own point of view (White's win %, each side's moves): whose side is yours is decided per question,
// as your names can change.
//
// The win % come from the game's analysis when it has a fresh one ("ours"), else from the evaluations Lichess put
// into its PGN ([%eval], when the game was analysed on Lichess: "lichess"). The labels (moves, errors, brilliant
// moves, the book) only ever come from our own analysis.
type Facts struct {
	At    string    `json:"at,omitempty"`    // the start in UTC, "2025-01-04T15:54:53Z", from UTCDate and UTCTime
	Open  []string  `json:"open,omitempty"`  // the first OpenPlies moves' SAN, for a game from the standard start
	Mate  string    `json:"mate,omitempty"`  // the piece that gave mate on the last move: K Q R B N or P
	Evals string    `json:"evals,omitempty"` // where the win % come from: "ours", "lichess", or "" (none)
	Win20 *float64  `json:"win20,omitempty"` // White's win % after move 20 (the last position, in a shorter game)
	End   *float64  `json:"end,omitempty"`   // White's win % in the final position
	Book  int       `json:"book,omitempty"`  // ours: the first move (ply) out of the book; 0 when none was in it
	BookW *float64  `json:"bookw,omitempty"` // ours: White's win % as the book was left (before that move)
	White SideFacts `json:"white"`
	Black SideFacts `json:"black"`
}

// SideFacts are one side's part of a game's Facts.
type SideFacts struct {
	Castled int       `json:"castled,omitempty"` // the move number it castled on (0: never)
	Long    bool      `json:"long,omitempty"`    // castled queenside
	Diff    *int      `json:"diff,omitempty"`    // what the game did to its rating (WhiteRatingDiff / BlackRatingDiff)
	Spent   []float64 `json:"spent,omitempty"`   // a timed game with clocks: the share of its starting time used in each Stretch
	Low     *float64  `json:"low,omitempty"`     // the lowest its clock went, as a share of the starting time
	Hi      *float64  `json:"hi,omitempty"`      // with win %: its best win % in the game (its own view)
	Lo      *float64  `json:"lo,omitempty"`      // and its worst
	Turn    *Turn     `json:"turn,omitempty"`    // with win %: its costliest move
	// ours: its moves in each 10-move MoveBin, and how many of them were errors (a mistake, a miss or a blunder);
	// with clocks, the same by the clock it had as it moved (ClockBins)
	Moves      []int `json:"moves,omitempty"`
	Errs       []int `json:"errs,omitempty"`
	ClockMoves []int `json:"cmoves,omitempty"`
	ClockErrs  []int `json:"cerrs,omitempty"`
	Brilliant  []int `json:"brilliant,omitempty"` // ours: the plies of its Brilliant moves
}

// Turn is a side's costliest move: the win % it gave away, and the phase it was played in.
type Turn struct {
	Ply   int     `json:"ply"`
	Loss  float64 `json:"loss"`
	Phase string  `json:"phase"`
}

const (
	// OpenPlies is how many of a game's first moves Facts keep, for the openings' tree.
	OpenPlies = 8
	// Stretches: the clock's share used in moves 1–10, 11–20, 21–30, 31–40 and 41 on.
	Stretches = 5
	// MoveBins: moves 1–10, 11–20 … 61 on, for where errors happen.
	MoveBins = 7
)

// ClockBins are the bounds of the clock bins, as shares of the starting time: at least half left, a quarter to a
// half, a tenth to a quarter, a twentieth to a tenth, and under a twentieth.
var ClockBins = []float64{0.5, 0.25, 0.1, 0.05}

func clockBin(share float64) int {
	for i, b := range ClockBins {
		if share >= b {
			return i
		}
	}
	return len(ClockBins)
}

// sideOf is White's or Black's part of f.
func sideOf(f *Facts, white bool) *SideFacts {
	if white {
		return &f.White
	}
	return &f.Black
}

// buildFacts works out g's Facts. g is the game as the index read it (ParseHeaders: the SAN as written, the clocks
// and Lichess's evals); full is the same game replayed (pgn.Parse), needed only with a or with Lichess's evals (for
// the phases), else nil; a is its fresh analysis, or nil.
func buildFacts(g *pgn.Game, full *pgn.Game, a *analysis.Analysis) *Facts {
	f := &Facts{}
	t := g.Tags
	if d, tm := t.Get("UTCDate"), t.Get("UTCTime"); len(d) == 10 && len(tm) == 8 && !strings.Contains(d+tm, "?") {
		f.At = strings.ReplaceAll(d, ".", "-") + "T" + tm + "Z"
	}
	standard := g.Start == "" || g.Start == pgn.StartFEN
	blackFirst := !whiteToMoveFirst(g)
	// whiteMoves reports whether ply i (0-based) is White's
	whiteMoves := func(i int) bool { return (i%2 == 0) != blackFirst }
	moveNo := func(i int) int { // the move number of ply i, counted from 1 whatever the start
		if blackFirst {
			return (i+1)/2 + 1
		}
		return i/2 + 1
	}

	// the opening, castling and the mate
	for i, p := range g.Plies {
		san := strings.TrimRight(p.SAN, "!?")
		if standard && i < OpenPlies {
			f.Open = append(f.Open, san)
		}
		s := sideOf(f, whiteMoves(i))
		if c := strings.ReplaceAll(san, "0", "O"); strings.HasPrefix(c, "O-O") && s.Castled == 0 {
			s.Castled, s.Long = moveNo(i), strings.HasPrefix(c, "O-O-O")
		}
	}
	if n := len(g.Plies); n > 0 && strings.HasSuffix(strings.TrimRight(g.Plies[n-1].SAN, "!?"), "#") {
		f.Mate = matePiece(g.Plies[n-1].SAN)
	}
	for _, sd := range []struct {
		tag string
		s   *SideFacts
	}{{"WhiteRatingDiff", &f.White}, {"BlackRatingDiff", &f.Black}} {
		if v, err := strconv.Atoi(strings.TrimPrefix(strings.TrimSpace(t.Get(sd.tag)), "+")); err == nil {
			sd.s.Diff = &v
		}
	}

	// the clocks: what each move used (the clock before it, less the clock after, plus the increment)
	b, i, timed := ClockOf(t.Get("TimeControl"))
	base, inc := float64(b)*1000, float64(i)*1000 // ms
	var before [2]float64                         // ms left before each side's next move, white first
	var spent [2][]float64
	var low [2]float64
	clocks := timed
	if timed {
		before = [2]float64{base, base}
		low = [2]float64{base, base}
		spent = [2][]float64{make([]float64, Stretches), make([]float64, Stretches)}
	}
	clockBefore := make([]float64, len(g.Plies)) // each move's clock before it was played (share of the start); -1 unknown
	for i, p := range g.Plies {
		clockBefore[i] = -1
		if !clocks {
			continue
		}
		if p.Clock == nil {
			if i < len(g.Plies)-1 { // a clock missing in the middle: no clock facts at all
				clocks = false
			}
			continue
		}
		w := 1
		if whiteMoves(i) {
			w = 0
		}
		c := float64(*p.Clock)
		clockBefore[i] = before[w] / base
		used := max(0, before[w]-c+inc)
		spent[w][min((moveNo(i)-1)/10, Stretches-1)] += used / base
		before[w] = c
		low[w] = min(low[w], c)
	}
	if clocks && len(g.Plies) > 1 {
		f.White.Spent, f.Black.Spent = roundAll(spent[0]), roundAll(spent[1])
		f.White.Low, f.Black.Low = ptr(round3(low[0]/base)), ptr(round3(low[1]/base))
	} else {
		clockBefore = nil
	}

	// the win %: ours, else Lichess's
	wins, phases, src := winsOf(g, full, a)
	if wins != nil {
		f.Evals = src
		n := len(wins) - 1
		f.Win20, f.End = ptr(round1(wins[min(40, n)])), ptr(round1(wins[n]))
		for i := range n {
			// every position counts for both sides' best and worst: a mate on your opponent's move is your worst
			for _, white := range []bool{true, false} {
				s := sideOf(f, white)
				v := wins[i+1]
				if !white {
					v = 100 - v
				}
				if s.Hi == nil || v > *s.Hi {
					s.Hi = ptr(round1(v))
				}
				if s.Lo == nil || v < *s.Lo {
					s.Lo = ptr(round1(v))
				}
			}
			white := whiteMoves(i)
			s := sideOf(f, white)
			mine := func(w float64) float64 {
				if white {
					return w
				}
				return 100 - w
			}
			loss := mine(wins[i]) - mine(wins[i+1])
			if a != nil && len(a.Plies) == n {
				loss = a.Plies[i].Loss
			}
			if loss > 0 && (s.Turn == nil || loss > s.Turn.Loss) {
				s.Turn = &Turn{Ply: i + 1, Loss: round1(loss), Phase: analysis.PhaseOf(phases, i+1)}
			}
		}
	}

	// the labels: ours only
	if a != nil && len(a.Plies) == len(g.Plies) {
		for _, s := range []*SideFacts{&f.White, &f.Black} {
			s.Moves, s.Errs = make([]int, MoveBins), make([]int, MoveBins)
			if clockBefore != nil {
				s.ClockMoves, s.ClockErrs = make([]int, len(ClockBins)+1), make([]int, len(ClockBins)+1)
			}
		}
		for i, p := range a.Plies {
			s := sideOf(f, whiteMoves(i))
			b := min((moveNo(i)-1)/10, MoveBins-1)
			err := p.Label == analysis.Mistake || p.Label == analysis.Miss || p.Label == analysis.Blunder
			s.Moves[b]++
			if clockBefore != nil && clockBefore[i] >= 0 {
				s.ClockMoves[clockBin(clockBefore[i])]++
			}
			if err {
				s.Errs[b]++
				if clockBefore != nil && clockBefore[i] >= 0 {
					s.ClockErrs[clockBin(clockBefore[i])]++
				}
			}
			if p.Label == analysis.Brilliant {
				s.Brilliant = append(s.Brilliant, i+1)
			}
			if f.Book == 0 && p.Label != analysis.Book {
				f.Book = i + 1
				w := a.Start.Win
				if i > 0 {
					w = a.Plies[i-1].Win
				}
				f.BookW = ptr(round1(w))
			}
		}
	}
	return f
}

// matePiece is the piece that gave mate on the last move, from its SAN: the promoted piece ("d8=Q#"), the rook of a
// castling mate ("O-O#"), else the piece letter, or P for a pawn.
func matePiece(san string) string {
	san = strings.TrimRight(san, "!?+#")
	if i := strings.IndexByte(san, '='); i >= 0 && i+1 < len(san) {
		return san[i+1 : i+2]
	}
	if strings.HasPrefix(san, "O-O") {
		return "R"
	}
	if c := san[0]; strings.IndexByte("KQRBN", c) >= 0 {
		return string(c)
	}
	return "P"
}

// winsOf is White's win % at the start and after every move (len = moves + 1), the game's phases, and where they came
// from: our analysis, else Lichess's evals (all of them there, but perhaps the last after a mate); nil without either.
func winsOf(g *pgn.Game, full *pgn.Game, a *analysis.Analysis) ([]float64, analysis.Phases, string) {
	n := len(g.Plies)
	if n == 0 {
		return nil, analysis.Phases{}, ""
	}
	if a != nil && len(a.Plies) == n {
		wins := make([]float64, n+1)
		wins[0] = a.Start.Win
		for i, p := range a.Plies {
			wins[i+1] = p.Win
		}
		return wins, a.Phases, "ours"
	}
	if full == nil || len(full.Plies) != n || !(g.Start == "" || g.Start == pgn.StartFEN) {
		return nil, analysis.Phases{}, ""
	}
	wins := make([]float64, n+1)
	wins[0] = analysis.Win(lichessStartCP)
	for i, p := range g.Plies {
		cp, ok := lichessEval(p.Eval)
		switch {
		case ok:
			wins[i+1] = analysis.Win(cp)
		case i == n-1 && strings.HasSuffix(strings.TrimRight(p.SAN, "!?"), "#"):
			wins[i+1] = 0 // the side that moved gave mate
			if plyIsWhite(g, i) {
				wins[i+1] = 100
			}
		case i == n-1:
			wins[i+1] = wins[i] // Lichess leaves the last position out now and then
		default:
			return nil, analysis.Phases{}, ""
		}
	}
	phases, err := analysis.PhasesOf(analysis.FromPGN(full))
	if err != nil {
		return nil, analysis.Phases{}, ""
	}
	return wins, phases, "lichess"
}

// lichessStartCP is the standard start's evaluation, for the win % before the first move of a game Lichess analysed.
const lichessStartCP = 20

func whiteToMoveFirst(g *pgn.Game) bool {
	fs := strings.Fields(g.Start)
	return len(fs) < 2 || fs[1] != "b"
}

func plyIsWhite(g *pgn.Game, i int) bool { return (i%2 == 0) == whiteToMoveFirst(g) }

// HasEvals reports whether g (ParseHeaders) carries Lichess's evaluations: the index replays such a game in full, for
// its phases.
func HasEvals(g *pgn.Game) bool {
	n := len(g.Plies)
	if n == 0 {
		return false
	}
	missing := 0
	for _, p := range g.Plies {
		if p.Eval == "" {
			missing++
		}
	}
	return missing == 0 || missing == 1 && g.Plies[n-1].Eval == ""
}

// lichessEval reads a [%eval] as centipawns from White's view: "0.32" → 32, "#-3" → a mate against White.
func lichessEval(s string) (int, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, false
	}
	if m, ok := strings.CutPrefix(s, "#"); ok {
		v, err := strconv.Atoi(m)
		if err != nil {
			return 0, false
		}
		return analysis.CP(nil, &v), true
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
		return 0, false
	}
	return int(math.Round(v * 100)), true
}

func ptr[T any](v T) *T { return &v }

func round1(x float64) float64 { return math.Round(x*10) / 10 }
func round3(x float64) float64 { return math.Round(x*1000) / 1000 }
func roundAll(xs []float64) []float64 {
	for i, x := range xs {
		xs[i] = round3(x)
	}
	return xs
}
