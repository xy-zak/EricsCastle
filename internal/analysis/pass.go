package analysis

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/corentings/chess/v2"

	"ericscastle/internal/msg"
	"ericscastle/internal/openings"
	"ericscastle/internal/pgn"
)

// Request is one position for the engine: the start ("" for the standard start, else a FEN in one form) and the
// moves from it, searched to Nodes with MultiPV lines; NewGame for the first position of a pass (ucinewgame).
type Request struct {
	Start   string
	Moves   []string
	Nodes   int64
	MultiPV int
	NewGame bool
}

// Result is an engine search's lines, by MultiPV (scores from the side to move's point of view).
type Result struct {
	Lines []EngineLine `json:"lines"`
}

// Engine searches positions. The server adapts the engine package's Manager (its work process) to it; tests use a
// fake.
type Engine interface {
	Search(ctx context.Context, req Request) (Result, error)
}

// MultiPV is how many lines each position gets: the best and the second (Great and Brilliant need both).
const MultiPV = 2

var (
	errBadGame   = msg.New("server.analysis.badGame", "This game can't be analysed: {why}.")
	errNoPreset  = msg.New("server.analysis.preset", "The analysis depth must be quick, standard or deep.")
	errNoResults = errors.New("analysis: results don't match the game")
)

// ErrPreset is the sentence for an unknown preset.
var ErrPreset error = errNoPreset.With()

// Pass is one game's pass.
type Pass struct {
	Engine     Engine
	EngineName string // for Analysis.Engine
	Preset     string // quick, standard or deep
	// Gate, when set, is called before each position's search and may wait (the bot's move goes first); its
	// error ends the pass.
	Gate func(ctx context.Context) error
	// Progress, when set, is told after each search how many plies are analysed (0..plies), and the searched
	// position's score (the position after ply moves), so the graph can grow as the pass goes.
	Progress func(ply, plies int, pt Point)
	// Now is the clock (tests); nil is time.Now.
	Now func() time.Time
}

// Run analyses g: every position from the start to the end, one search each (so another search can come in
// between), then Build. A final position that is mate or stalemate isn't searched.
func (p *Pass) Run(ctx context.Context, g Game) (*Analysis, error) {
	nodes, ok := Presets[p.Preset]
	if !ok {
		return nil, ErrPreset
	}
	_, positions, err := replay(g)
	if err != nil {
		return nil, err
	}
	engineStart := ""
	if s := strings.TrimSpace(g.Start); s != "" && s != pgn.StartFEN {
		engineStart = pgn.FEN(positions[0])
	}
	n := len(g.Moves)
	results := make([]Result, n+1)
	for k := 0; k <= n; k++ {
		if k == n && over(positions[k]) {
			break
		}
		if p.Gate != nil {
			if err := p.Gate(ctx); err != nil {
				return nil, err
			}
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		res, err := p.Engine.Search(ctx, Request{Start: engineStart, Moves: g.Moves[:k], Nodes: nodes, MultiPV: MultiPV, NewGame: k == 0})
		if err != nil {
			return nil, err
		}
		results[k] = res
		if p.Progress != nil {
			p.Progress(k, n, pointOf(positions[k], res))
		}
	}
	now := time.Now
	if p.Now != nil {
		now = p.Now
	}
	a, err := Build(g, results)
	if err != nil {
		return nil, err
	}
	a.Engine, a.Preset, a.Nodes, a.Created = p.EngineName, p.Preset, nodes, now().UTC().Format(time.RFC3339)
	return a, nil
}

// replay is g's start and every position: positions[0] is the start, positions[k] the one after k moves.
// It checks the start itself (Rule 44), as the server does before queueing a game: a pass can be run
// without the server, so an unusable start must be refused here too.
func replay(g Game) (string, []*chess.Position, error) {
	start := strings.TrimSpace(g.Start)
	if start == pgn.StartFEN {
		start = ""
	}
	pos0, err := pgn.CheckFEN(start)
	if err != nil {
		return "", nil, errBadGame.With("why", err)
	}
	after, err := pgn.Replay(start, g.Moves)
	if err != nil {
		return "", nil, errBadGame.With("why", err)
	}
	return start, append([]*chess.Position{pos0}, after...), nil
}

func over(pos *chess.Position) bool {
	st := pos.Status()
	return st == chess.Checkmate || st == chess.Stalemate
}

// Build makes the analysis of g from its searches: results[k] is the search of the position after k moves (the
// last may be empty when the game ended in mate or stalemate). It fills everything but Engine, Preset, Nodes and
// Created.
func Build(g Game, results []Result) (*Analysis, error) {
	_, positions, err := replay(g)
	if err != nil {
		return nil, err
	}
	n := len(g.Moves)
	if len(results) != n+1 {
		return nil, errNoResults
	}
	// Each position's score: centipawns for the maths from the side to move's view, and as an Eval from White's.
	stm := make([]int, n+1)
	evals := make([]Eval, n+1)
	wins := make([]float64, n+1) // White's win %
	for k, pos := range positions {
		stm[k], evals[k] = score(pos, results[k])
		wins[k] = Win(Flip(stm[k], pos.Turn() == chess.Black))
	}

	a := &Analysis{Version: Version, Moves: MovesHash(g), Plies: make([]Ply, n)}
	a.Start = Point{Eval: evals[0], Win: round1(wins[0])}
	a.Phases = Divide(positions[:n])
	weights := Weights(wins)

	type sideMoves struct{ accs, weights []float64 }
	var bySide [2]sideMoves              // white, black
	var byPhase [2]map[string]*sideMoves // per side, per phase
	byPhase[0], byPhase[1] = map[string]*sideMoves{}, map[string]*sideMoves{}
	inBook := true
	var prevLoss float64
	var prev *chess.Move
	for k := 1; k <= n; k++ {
		before, after := positions[k-1], positions[k]
		mover := before.Turn()
		side := 0
		if mover == chess.Black {
			side = 1
		}
		played, err := pgn.DecodeUCI(before, g.Moves[k-1])
		if err != nil {
			return nil, errBadGame.With("why", err)
		}
		winBefore := Win(stm[k-1])
		winAfter := Win(-stm[k])
		loss := max(0, winBefore-winAfter)
		acc := MoveAccuracy(winBefore, winAfter)

		_, _, book := openings.LookupKey(pgn.Key(after))
		inBook = inBook && book

		lines := results[k-1].Lines
		var bestLine, secondLine *EngineLine
		if len(lines) > 0 {
			bestLine = &lines[0]
		}
		if len(lines) > 1 {
			secondLine = &lines[1]
		}
		var afterPV []string
		if len(results[k].Lines) > 0 {
			afterPV = results[k].Lines[0].PV
		}
		m := Move{
			Ply: k, Before: before, Played: played, Book: inBook, Best: bestLine, Second: secondLine,
			WinBefore: winBefore, WinAfter: winAfter, Loss: loss, AfterPV: afterPV, PrevLoss: prevLoss, Prev: prev,
		}
		label := Classify(m)

		depth := 0
		if len(results[k].Lines) > 0 {
			depth = results[k].Lines[0].Depth
		}
		a.Plies[k-1] = Ply{
			Ply: k, Eval: evals[k], Win: round1(wins[k]), Label: label, Loss: round1(loss), Acc: round1(acc),
			Depth: depth, Best: outLine(before, bestLine), Second: outLine(before, secondLine),
		}
		if side == 0 {
			a.Counts.White.add(label)
		} else {
			a.Counts.Black.add(label)
		}
		w := weights[k-1]
		bySide[side].accs = append(bySide[side].accs, acc)
		bySide[side].weights = append(bySide[side].weights, w)
		ph := PhaseOf(a.Phases, k)
		sm := byPhase[side][ph]
		if sm == nil {
			sm = &sideMoves{}
			byPhase[side][ph] = sm
		}
		sm.accs = append(sm.accs, acc)
		sm.weights = append(sm.weights, w)
		prevLoss, prev = loss, played
	}

	accOf := func(s *sideMoves) *float64 {
		if s == nil {
			return nil
		}
		if v, ok := Accuracy(s.accs, s.weights); ok {
			return ptr(round1(v))
		}
		return nil
	}
	a.Accuracy.White, a.Accuracy.Black = accOf(&bySide[0]), accOf(&bySide[1])
	phases := func(side int) *PhaseNumbers {
		return &PhaseNumbers{
			Opening:    accOf(byPhase[side]["opening"]),
			Middlegame: accOf(byPhase[side]["middlegame"]),
			Endgame:    accOf(byPhase[side]["endgame"]),
		}
	}
	a.PhaseAccuracy.White, a.PhaseAccuracy.Black = phases(0), phases(1)
	perf := func(side int, acc *float64) *int {
		if acc == nil || len(bySide[side].accs) < PerfMinMoves {
			return nil
		}
		return ptr(Perf(*acc))
	}
	a.Perf.White, a.Perf.Black = perf(0, a.Accuracy.White), perf(1, a.Accuracy.Black)
	return a, nil
}

// score is a position's search as centipawns from the side to move's view (for the maths) and as an Eval from
// White's. No lines: mated is MateCP against the side to move; stalemate (or nothing searched) is 0.
func score(pos *chess.Position, res Result) (int, Eval) {
	black := pos.Turn() == chess.Black
	if len(res.Lines) > 0 {
		l := res.Lines[0]
		return l.cp(), whiteEval(l.CP, l.Mate, black)
	}
	if pos.Status() == chess.Checkmate {
		return -MateCP, Eval{CP: ptr(Flip(-MateCP, black))}
	}
	return 0, Eval{CP: ptr(0)}
}

// pointOf is a searched position as the graph draws it: its Eval and White's win %, as Build saves them.
func pointOf(pos *chess.Position, res Result) Point {
	cp, e := score(pos, res)
	return Point{Eval: e, Win: round1(Win(Flip(cp, pos.Turn() == chess.Black)))}
}

// Flip turns a score from the side to move's view into White's (black says Black is to move), or back.
func Flip(v int, black bool) int {
	if black {
		return -v
	}
	return v
}

func whiteEval(cp, mate *int, black bool) Eval {
	var e Eval
	if mate != nil {
		e.Mate = ptr(Flip(*mate, black))
	} else if cp != nil {
		e.CP = ptr(Flip(*cp, black))
	} else {
		e.CP = ptr(0)
	}
	return e
}

// outLine is an engine line from pos as saved: up to MaxLine plies (as far as they're legal), with SAN, and its
// score from White's view.
func outLine(pos *chess.Position, l *EngineLine) *Line {
	if l == nil || len(l.PV) == 0 {
		return nil
	}
	uci := l.PV[:min(len(l.PV), MaxLine)]
	san := SANLine(pos, uci)
	if len(san) == 0 {
		return nil
	}
	return &Line{UCI: append([]string(nil), uci[:len(san)]...), SAN: san, Eval: whiteEval(l.CP, l.Mate, pos.Turn() == chess.Black)}
}

// SANLine writes a line of UCI moves from pos as SAN, stopping at the first move that isn't legal.
func SANLine(pos *chess.Position, uci []string) []string {
	out := make([]string, 0, len(uci))
	for _, u := range uci {
		m, err := pgn.DecodeUCI(pos, u)
		if err != nil {
			break
		}
		out = append(out, pgn.SAN(pos, m))
		pos = pos.Update(m)
	}
	return out
}
