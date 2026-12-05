package analysis

import (
	"github.com/corentings/chess/v2"
)

// The phases of a game, ported from scalachess's Divider (core/src/main/scala/Divider.scala, MIT licence,
// github.com/lichess-org/scalachess): the middlegame starts at the first position with at most 10 majors and minors,
// or a sparse back rank (fewer than 4 of a side's pieces on its first rank), or mixedness above 150; the endgame
// starts at the first position with at most 6 majors and minors (looked for only once there is a middlegame). A
// middlegame that would start at or after the endgame is dropped.

const (
	midMajorsMinors = 10  // Divider: majorsAndMinors(board) <= 10
	backrankMin     = 4   // backrankSparse: fewer than 4 pieces on the home rank
	midMixedness    = 150 // mixedness(board) > 150
	endMajorsMinors = 6   // majorsAndMinors(board) <= 6
)

// Divide finds where the middlegame and the endgame start in positions (each position a move was played from: the
// start, then after each move but the last). The values are indexes into positions, which are plies.
func Divide(positions []*chess.Position) Phases {
	var mid, end *int
	for i, p := range positions {
		b := p.Board()
		if majorsAndMinors(b) <= midMajorsMinors || backrankSparse(b) || mixedness(b) > midMixedness {
			mid = ptr(i)
			break
		}
	}
	if mid != nil {
		for i, p := range positions {
			if majorsAndMinors(p.Board()) <= endMajorsMinors {
				end = ptr(i)
				break
			}
		}
	}
	if mid != nil && end != nil && *mid >= *end {
		mid = nil
	}
	return Phases{Middlegame: mid, Endgame: end}
}

// PhasesOf is Divide over g's positions (each one a move was played from), for a game with no analysis of its own
// (Progress reads Lichess's evaluations with it).
func PhasesOf(g Game) (Phases, error) {
	_, positions, err := replay(g)
	if err != nil {
		return Phases{}, err
	}
	return Divide(positions[:len(g.Moves)]), nil
}

// PhaseOf is the phase of the move with ply number ply (1-based): that of the position it was played from.
func PhaseOf(ph Phases, ply int) string {
	from := ply - 1
	switch {
	case ph.Endgame != nil && from >= *ph.Endgame:
		return "endgame"
	case ph.Middlegame != nil && from >= *ph.Middlegame:
		return "middlegame"
	}
	return "opening"
}

func majorsAndMinors(b *chess.Board) int {
	n := 0
	for sq := chess.Square(0); sq < 64; sq++ {
		switch b.Piece(sq).Type() {
		case chess.Queen, chess.Rook, chess.Bishop, chess.Knight:
			n++
		}
	}
	return n
}

func backrankSparse(b *chess.Board) bool {
	white, black := 0, 0
	for f := 0; f < 8; f++ {
		if p := b.Piece(chess.Square(f)); p != chess.NoPiece && p.Color() == chess.White {
			white++
		}
		if p := b.Piece(chess.Square(56 + f)); p != chess.NoPiece && p.Color() == chess.Black {
			black++
		}
	}
	return white < backrankMin || black < backrankMin
}

// mixedness sums a score over every 2×2 region of the board (y is the region's lower rank, 1..7), as Divider's.
func mixedness(b *chess.Board) int {
	acc := 0
	for y := 0; y < 7; y++ {
		for x := 0; x < 7; x++ {
			white, black := 0, 0
			for _, sq := range [4]int{x + 8*y, x + 1 + 8*y, x + 8*(y+1), x + 1 + 8*(y+1)} {
				p := b.Piece(chess.Square(sq))
				switch {
				case p == chess.NoPiece:
				case p.Color() == chess.White:
					white++
				default:
					black++
				}
			}
			acc += mixScore(y+1, white, black)
		}
	}
	return acc
}

func abs(n int) int {
	if n < 0 {
		return -n
	}
	return n
}

func mixScore(y, white, black int) int {
	switch white {
	case 0:
		switch black {
		case 1:
			return 1 + y
		case 2:
			if y < 6 {
				return 2 + (6 - y)
			}
		case 3, 4:
			if y < 7 {
				return 3 + (7 - y)
			}
		}
	case 1:
		switch black {
		case 0:
			return 1 + (8 - y)
		case 1:
			return 5 + abs(4-y)
		case 2:
			return 4 + (7 - y)
		case 3:
			return 5 + (7 - y)
		}
	case 2:
		switch black {
		case 0:
			if y > 2 {
				return 2 + (y - 2)
			}
		case 1:
			return 4 + (y - 1)
		case 2:
			return 7
		}
	case 3:
		switch black {
		case 0:
			if y > 1 {
				return 3 + (y - 1)
			}
		case 1:
			return 5 + (y - 1)
		}
	case 4:
		if black == 0 && y > 1 {
			return 3 + (y - 1) // group of 4 on the home row = 0
		}
	}
	return 0
}
