package analysis

import (
	"github.com/corentings/chess/v2"

	"ericscastle/internal/pgn"
)

// Move labels, decided in the order of docs/PLAN.md's table ("Analysis: pass, win %, accuracy, labels"); the first
// that matches wins: Book, Brilliant, Great, Miss, Best, Excellent, Good, Inaccuracy, Mistake, Blunder. Every loss
// and win % here is the mover's.
//
// The thresholds for Best … Blunder, Great and Miss are the plan's, which follow the shape of Chess.com's
// published label descriptions (support.chess.com, "How are moves classified?") on Lichess's win % scale. Brilliant
// and Great are heuristics (the plan flags them as a tuning risk); their constants were tuned against the fixtures
// in classify_test.go (famous brilliancies, plain trades and recaptures, only-moves, misses), recorded from
// Stockfish 19 in testdata/.
const (
	// Best: the engine's move, or within half a win % of it.
	BestMaxLoss = 0.5
	// Excellent, Good, Inaccuracy, Mistake: loss below these; Blunder: anything more.
	ExcellentMaxLoss  = 2
	GoodMaxLoss       = 5
	InaccuracyMaxLoss = 10
	MistakeMaxLoss    = 20

	// Great: the engine's move, at least GreatGap win % better than the second-best (an only move), with the mover's
	// win % after it between GreatMinWin and GreatMaxWin (not lost, not already won), and not an obvious one: not a
	// plain recapture on the square just captured on, nor any capture straight after the opponent captured (taking
	// material back), nor a way out of check. The plan had a gap of 10 and a top of 97; tuned on the fixtures
	// (Kasparov–Topalov's long forced line made two dozen "only moves" out of checks, king moves and recaptures),
	// the gap is 20, the top 90, and the obvious moves are left out.
	GreatGap    = 20
	GreatMinWin = 10
	GreatMaxWin = 90

	// Miss: the opponent's last move lost at least MissOpponentLoss, and this move (not the engine's) gives back at
	// least MissGiveBack of it relative to the best move, while losing less than MistakeMaxLoss (more is a Blunder).
	MissOpponentLoss = 10
	MissGiveBack     = 5

	// Brilliant: best or practically best (loss at most BrilliantMaxLoss); a real sacrifice (the mover's material,
	// counted P1 N3 B3 R5 Q9, falls by at least SacrificeMin along the engine's line over the next SacrificeWindow
	// plies, followed further while captures go on, up to SacrificeWindowMax, and is still down at the end; or a
	// piece is left en prise: after the move, the static exchange on one of the mover's pieces (the moved one or
	// another, like Fischer's queen after 17... Be6) wins the opponent at least SacrificeMin more than the move
	// itself captured, whether or not the engine's line takes it); not forced (the second-best move doesn't lose
	// SacrificeMin or more along its own line too, and there is a second move); sound (the mover's win % after it
	// at least BrilliantMinWin) and not already clearly winning (before it at most BrilliantMaxWinBefore); not a
	// promotion; and nothing in the first BrilliantMinPly plies.
	BrilliantMaxLoss      = 2
	SacrificeMin          = 2
	SacrificeWindow       = 4
	SacrificeWindowMax    = 8
	BrilliantMinWin       = 45
	BrilliantMaxWinBefore = 90
	BrilliantMinPly       = 8
)

// EngineLine is one line of an engine search: its moves (UCI) and score, from the side to move's point of view.
type EngineLine struct {
	MultiPV int      `json:"multipv"`
	Depth   int      `json:"depth"`
	PV      []string `json:"pv"`
	CP      *int     `json:"cp,omitempty"`
	Mate    *int     `json:"mate,omitempty"`
}

// cp is the line's score in centipawns for the maths.
func (l *EngineLine) cp() int { return CP(l.CP, l.Mate) }

// Move is what Classify looks at for one move.
type Move struct {
	Ply       int             // 1-based
	Before    *chess.Position // the position it was played from
	Played    *chess.Move
	Book      bool        // the position after it is book, and so was every one before
	Best      *EngineLine // the engine's best line from Before (nil if it gave none)
	Second    *EngineLine // its second line (nil when there was only one legal move)
	WinBefore float64     // the mover's win % before the move (the best line's)
	WinAfter  float64     // the mover's win % after it
	Loss      float64     // WinBefore − WinAfter, at least 0
	AfterPV   []string    // the engine's best line from the position after the move (the opponent's reply first)
	PrevLoss  float64     // the opponent's previous move's loss (0 for the first move)
	Prev      *chess.Move // the previous move (nil for the first), in the position before Before
}

// PlayedBest reports whether the move is the engine's best.
func (m *Move) PlayedBest() bool {
	return m.Best != nil && len(m.Best.PV) > 0 && m.Best.PV[0] == pgn.UCI(m.Played)
}

// Classify labels one move.
func Classify(m Move) string {
	best := m.PlayedBest()
	switch {
	case m.Book:
		return Book
	case Brilliancy(m):
		return Brilliant
	case great(m, best):
		return Great
	case !best && m.PrevLoss >= MissOpponentLoss && m.Loss >= MissGiveBack && m.Loss < MistakeMaxLoss:
		return Miss
	case best || m.Loss < BestMaxLoss:
		return Best
	case m.Loss < ExcellentMaxLoss:
		return Excellent
	case m.Loss < GoodMaxLoss:
		return Good
	case m.Loss < InaccuracyMaxLoss:
		return Inaccuracy
	case m.Loss < MistakeMaxLoss:
		return Mistake
	}
	return Blunder
}

func great(m Move, best bool) bool {
	if !best || m.Second == nil || m.WinAfter < GreatMinWin || m.WinAfter > GreatMaxWin {
		return false
	}
	if Win(m.Best.cp())-Win(m.Second.cp()) < GreatGap {
		return false
	}
	return !takesBack(m) && !outOfCheck(m)
}

// takesBack: the previous move captured and this one captures too (a recapture on the same square, or material
// won back elsewhere).
func takesBack(m Move) bool {
	return m.Prev != nil && isCapture(m.Prev) && isCapture(m.Played)
}

// outOfCheck: the previous move gave check.
func outOfCheck(m Move) bool { return m.Prev != nil && m.Prev.HasTag(chess.Check) }

func isCapture(mv *chess.Move) bool { return mv.HasTag(chess.Capture) || mv.HasTag(chess.EnPassant) }

// Brilliancy reports whether a move passes every Brilliant rule (docs/PLAN.md, "Brilliant needs all of the
// following").
func Brilliancy(m Move) bool {
	if m.Ply <= BrilliantMinPly || m.Played.Promo() != chess.NoPieceType || m.Loss > BrilliantMaxLoss {
		return false
	}
	if m.WinAfter < BrilliantMinWin || m.WinBefore > BrilliantMaxWinBefore {
		return false
	}
	if Sacrifice(m.Before, m.Played, m.AfterPV) < SacrificeMin {
		return false
	}
	// not forced: there is another move, and it doesn't give up as much
	if m.Second == nil || len(m.Second.PV) == 0 {
		return false
	}
	alt, err := pgn.DecodeUCI(m.Before, m.Second.PV[0])
	if err != nil {
		return false
	}
	return lineDeficit(m.Before, alt, m.Second.PV[1:]) < SacrificeMin
}

// Sacrifice is how much material (P1 N3 B3 R5 Q9) the mover gives up with mv from pos: the larger of the deficit
// along line (the engine's line after mv, the opponent's reply first) and what the opponent could win by the
// static exchange on one of the mover's pieces left en prise. 0 or less is no sacrifice.
func Sacrifice(pos *chess.Position, mv *chess.Move, line []string) int {
	return max(lineDeficit(pos, mv, line), enPrise(pos, mv))
}

// lineDeficit: the mover's material before mv minus after mv and line's next SacrificeWindow plies (followed on
// while the last move was a capture, up to SacrificeWindowMax).
func lineDeficit(pos *chess.Position, mv *chess.Move, line []string) int {
	mover := pos.Turn()
	before := balance(pos.Board(), mover)
	p := pos.Update(mv)
	capture := isCapture(mv)
	for n, u := range line {
		if n >= SacrificeWindowMax || n >= SacrificeWindow && !capture {
			break
		}
		next, err := pgn.DecodeUCI(p, u)
		if err != nil {
			break
		}
		capture = isCapture(next)
		p = p.Update(next)
	}
	return before - balance(p.Board(), mover)
}

// enPrise: after mv, the most the opponent wins by the best static exchange on any of the mover's pieces (the king
// aside), less what mv itself captured.
func enPrise(pos *chess.Position, mv *chess.Move) int {
	took := value(pos.Board().Piece(mv.S2()).Type())
	if mv.HasTag(chess.EnPassant) {
		took = 1
	}
	after := pos.Update(mv)
	mover := pos.Turn()
	most := 0
	for sq := chess.Square(0); sq < 64; sq++ {
		p := after.Board().Piece(sq)
		if p == chess.NoPiece || p.Color() != mover || p.Type() == chess.King {
			continue
		}
		most = max(most, see(after, sq, 0))
	}
	return most - took
}

// see is the static exchange on sq for the side to move: what it gains capturing there with its least valuable
// piece, each side free to stop (never below 0). An en passant capture wins the pawn it takes, which isn't on
// sq. The king is chosen last, and its capture ends the exchange: nothing can take a king back.
func see(pos *chess.Position, sq chess.Square, depth int) int {
	target := pos.Board().Piece(sq)
	if depth > 16 {
		return 0
	}
	gain := value(target.Type())
	if target == chess.NoPiece {
		gain = 1 // en passant: the captured pawn stands behind sq
	}
	var attacker *chess.Move
	least := 1 << 10
	for _, mv := range pos.ValidMoves() {
		if mv.S2() != sq || mv.Promo() != chess.NoPieceType && mv.Promo() != chess.Queen {
			continue
		}
		if target == chess.NoPiece && !mv.HasTag(chess.EnPassant) {
			continue
		}
		v := value(pos.Board().Piece(mv.S1()).Type())
		if pos.Board().Piece(mv.S1()).Type() == chess.King {
			v = 1 << 9
		}
		if v < least {
			least, attacker = v, &mv
		}
	}
	if attacker == nil {
		return 0
	}
	return max(0, gain-see(pos.Update(attacker), sq, depth+1))
}

// value is a piece's material: P1 N3 B3 R5 Q9 (the king 0).
func value(t chess.PieceType) int {
	switch t {
	case chess.Pawn:
		return 1
	case chess.Knight, chess.Bishop:
		return 3
	case chess.Rook:
		return 5
	case chess.Queen:
		return 9
	}
	return 0
}

// balance is side's material minus the other side's.
func balance(b *chess.Board, side chess.Color) int {
	n := 0
	for sq := chess.Square(0); sq < 64; sq++ {
		p := b.Piece(sq)
		if p == chess.NoPiece {
			continue
		}
		if p.Color() == side {
			n += value(p.Type())
		} else {
			n -= value(p.Type())
		}
	}
	return n
}
