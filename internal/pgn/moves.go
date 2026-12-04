package pgn

import (
	"strings"

	"github.com/corentings/chess/v2"

	"ericscastle/internal/msg"
)

// The sentences about positions and moves: fragments, which the server puts into sentences of its own (msg).
var (
	errFENFields  = msg.New("server.pgn.fenFields", "a FEN has six fields separated by spaces")
	errFENInvalid = msg.New("server.pgn.fenInvalid", "that isn't a valid FEN")
	errPawnRank   = msg.New("server.pgn.pawnRank", "a pawn can't stand on the first or last rank")
	errKings      = msg.New("server.pgn.kings", "each side needs exactly one king")
	errInCheck    = msg.New("server.pgn.inCheck", "the side that isn't to move is in check")
	errIllegal    = msg.New("server.pgn.illegal", "{move} isn't a legal move here")
	errNotMove    = msg.New("server.pgn.notMove", `"{move}" isn't a move`)
	errAmbiguous  = msg.New("server.pgn.ambiguous", "{move} is ambiguous: more than one piece can make it")
	errNeedsPromo = msg.New("server.pgn.needsPromotion", "{move} needs a promotion piece, e.g. {move}=Q")
	errReplay     = msg.New("server.pgn.replay", "move {n} ({move}) isn't legal in that position")
	errResult     = msg.New("server.pgn.result", `"{result}" isn't a PGN result`)
)

// Position reads a FEN ("" is the standard start). Runs of spaces are
// allowed, and an EPD (the first four fields) gets "0 1" added.
func Position(fen string) (*chess.Position, error) {
	f := strings.Fields(fen)
	switch len(f) {
	case 0:
		f = strings.Fields(StartFEN)
	case 4:
		f = append(f, "0", "1")
	case 6:
	default:
		return nil, errFENFields.With()
	}
	f[2], f[3] = tidyRights(f[0], f[1], f[2], f[3])
	pos := &chess.Position{}
	if err := pos.UnmarshalText([]byte(strings.Join(f, " "))); err != nil {
		return nil, errFENInvalid.With()
	}
	return pos, nil
}

// tidyRights keeps only the castling rights whose king and rook stand on
// their home squares, and the en-passant square only when a pawn of the side
// that just moved stands in front of it with the square and the one behind
// it empty. The chess library would otherwise castle a king that isn't there
// or take en passant onto an empty square. Anything unreadable is left for
// UnmarshalText to refuse.
func tidyRights(placement, turn, castling, ep string) (string, string) {
	board := map[string]byte{}
	ranks := strings.Split(placement, "/")
	if len(ranks) != 8 {
		return castling, ep
	}
	for i, row := range ranks {
		file := 0
		for j := 0; j < len(row); j++ {
			c := row[j]
			if c >= '1' && c <= '8' {
				file += int(c - '0')
				continue
			}
			if file < 8 {
				board[string(rune('a'+file))+string(rune('8'-i))] = c
			}
			file++
		}
	}
	home := map[byte][2]string{'K': {"e1K", "h1R"}, 'Q': {"e1K", "a1R"}, 'k': {"e8k", "h8r"}, 'q': {"e8k", "a8r"}}
	kept := ""
	for i := 0; i < len(castling); i++ {
		h, ok := home[castling[i]]
		if ok && board[h[0][:2]] == h[0][2] && board[h[1][:2]] == h[1][2] && !strings.ContainsRune(kept, rune(castling[i])) {
			kept += string(castling[i])
		}
	}
	if kept == "" && castling != "" {
		kept = "-"
	}
	if len(ep) == 2 && ep[0] >= 'a' && ep[0] <= 'h' {
		// White to move: Black's pawn went from the 7th rank to the 5th, past the 6th
		behind, front, from, pawn := "6", "5", "7", byte('p')
		if turn == "b" {
			behind, front, from, pawn = "3", "4", "2", 'P'
		}
		file := ep[:1]
		if ep[1:] != behind || board[file+front] != pawn || board[file+behind] != 0 || board[file+from] != 0 {
			ep = "-"
		}
	}
	return kept, ep
}

// CheckFEN reads fen and checks that it is a position a game can start
// from: one king each, no pawns on the first or last rank, and the side
// that just moved not left in check.
func CheckFEN(fen string) (*chess.Position, error) {
	pos, err := Position(fen)
	if err != nil {
		return nil, err
	}
	kings := map[chess.Color]int{}
	for sq, p := range pos.Board().SquareMap() {
		switch p.Type() {
		case chess.King:
			kings[p.Color()]++
		case chess.Pawn:
			if r := sq.Rank(); r == chess.Rank1 || r == chess.Rank8 {
				return nil, errPawnRank.With()
			}
		}
	}
	if kings[chess.White] != 1 || kings[chess.Black] != 1 {
		return nil, errKings.With()
	}
	// If the side to move attacks the other king, the position is impossible: the side that just moved left
	// its king in check. Attacks are judged without pins: a pinned piece still gives check.
	board := pos.Board()
	for sq, p := range board.SquareMap() {
		if p.Type() == chess.King && p.Color() != pos.Turn() && attacked(board, sq, pos.Turn()) {
			return nil, errInCheck.With()
		}
	}
	return pos, nil
}

// attacked reports whether a piece of color attacks sq by its movement alone, ignoring pins.
func attacked(board *chess.Board, sq chess.Square, color chess.Color) bool {
	file, rank := int(sq.File()), int(sq.Rank())
	at := func(f, r int) (chess.Piece, bool) {
		if f < 0 || f > 7 || r < 0 || r > 7 {
			return chess.NoPiece, false
		}
		return board.Piece(chess.NewSquare(chess.File(f), chess.Rank(r))), true
	}
	// pawns attack one square diagonally forward
	pawnRank := rank - 1
	if color == chess.Black {
		pawnRank = rank + 1
	}
	for _, df := range []int{-1, 1} {
		if p, ok := at(file+df, pawnRank); ok && p.Type() == chess.Pawn && p.Color() == color {
			return true
		}
	}
	for _, d := range [][2]int{{1, 2}, {2, 1}, {-1, 2}, {-2, 1}, {1, -2}, {2, -1}, {-1, -2}, {-2, -1}} {
		if p, ok := at(file+d[0], rank+d[1]); ok && p.Type() == chess.Knight && p.Color() == color {
			return true
		}
	}
	for df := -1; df <= 1; df++ {
		for dr := -1; dr <= 1; dr++ {
			if df == 0 && dr == 0 {
				continue
			}
			if p, ok := at(file+df, rank+dr); ok && p.Type() == chess.King && p.Color() == color {
				return true
			}
		}
	}
	for _, d := range [][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {1, 1}, {1, -1}, {-1, 1}, {-1, -1}} {
		straight := d[0] == 0 || d[1] == 0
		for f, r := file+d[0], rank+d[1]; ; f, r = f+d[0], r+d[1] {
			p, ok := at(f, r)
			if !ok {
				break
			}
			if p == chess.NoPiece {
				continue
			}
			if p.Color() == color {
				switch p.Type() {
				case chess.Queen:
					return true
				case chess.Rook:
					if straight {
						return true
					}
				case chess.Bishop:
					if !straight {
						return true
					}
				}
			}
			break
		}
	}
	return false
}

// FEN writes pos as a FEN, giving the en-passant square only when a pawn
// stands beside the one that just moved (close to chess.js and Lichess,
// which also check that the capture is legal; Key does that too).
func FEN(pos *chess.Position) string { return pos.XFENString() }

// Key is pos as an EPD (board, side to move, castling, en passant), the
// form two positions are compared in: move counters don't matter, and the
// en-passant square counts only when a legal capture there exists.
func Key(pos *chess.Position) string {
	f := strings.Fields(pos.String())
	ep := "-"
	if f[3] != "-" {
		for _, m := range pos.ValidMovesUnsafe() {
			if m.HasTag(chess.EnPassant) {
				ep = f[3]
				break
			}
		}
	}
	return f[0] + " " + f[1] + " " + f[2] + " " + ep
}

// KeyFromFEN is Key for a FEN or EPD.
func KeyFromFEN(fen string) (string, error) {
	pos, err := Position(fen)
	if err != nil {
		return "", err
	}
	return Key(pos), nil
}

// SAN writes m, a legal move in pos, in standard algebraic notation.
func SAN(pos *chess.Position, m *chess.Move) string {
	return chess.AlgebraicNotation{}.Encode(pos, m)
}

// UCI writes m in UCI form, e.g. "e2e4" or "e7e8q".
func UCI(m *chess.Move) string {
	return chess.UCINotation{}.Encode(nil, m)
}

// DecodeUCI finds the legal move in pos written as uci ("e2e4", "e7e8q").
func DecodeUCI(pos *chess.Position, uci string) (*chess.Move, error) {
	for _, m := range pos.ValidMovesUnsafe() {
		if UCI(&m) == uci {
			return &m, nil
		}
	}
	return nil, errIllegal.With("move", uci)
}

var promoPieces = map[byte]chess.PieceType{'Q': chess.Queen, 'R': chess.Rook, 'B': chess.Bishop, 'N': chess.Knight}

// DecodeSAN finds the legal move in pos written as san. It accepts the
// looseness of hand-written PGN: 0-0 for O-O, missing or extra
// disambiguation, promotion with or without "=", long algebraic (Ng1-f3,
// e2e4), and trailing + # ! ? or e.p.
func DecodeSAN(pos *chess.Position, san string) (*chess.Move, error) {
	s := strings.TrimSuffix(san, "e.p.")
	s = strings.TrimRight(s, "+#!?")
	switch strings.ToUpper(strings.ReplaceAll(s, "0", "O")) {
	case "O-O":
		return castle(pos, chess.KingSideCastle, san)
	case "O-O-O":
		return castle(pos, chess.QueenSideCastle, san)
	}
	bad := errNotMove.With("move", san)

	// promotion: e8=Q, e8Q, e8=q, e8q
	promo := chess.NoPieceType
	if n := len(s); n >= 3 {
		if p, ok := promoPieces[upper(s[n-1])]; ok && (s[n-2] == '=' || s[n-2] >= '1' && s[n-2] <= '8') {
			promo = p
			s = strings.TrimSuffix(s[:n-1], "=")
		}
	}
	if len(s) < 2 {
		return nil, bad
	}
	to := chess.SquareFromString(s[len(s)-2:])
	if to == chess.NoSquare {
		return nil, bad
	}
	s = s[:len(s)-2]

	piece := chess.Pawn
	if s != "" {
		if p, ok := map[byte]chess.PieceType{'K': chess.King, 'Q': chess.Queen, 'R': chess.Rook, 'B': chess.Bishop, 'N': chess.Knight, 'P': chess.Pawn}[s[0]]; ok {
			piece = p
			s = s[1:]
		}
	}
	s = strings.TrimRight(s, "x:-")
	var fromFile, fromRank byte
	for i := 0; i < len(s); i++ {
		switch c := s[i]; {
		case c >= 'a' && c <= 'h' && fromFile == 0:
			fromFile = c
		case c >= '1' && c <= '8' && fromRank == 0:
			fromRank = c
		default:
			return nil, bad
		}
	}

	var found *chess.Move
	for _, m := range pos.ValidMovesUnsafe() {
		if m.S2() != to || m.Promo() != promo || pos.Board().Piece(m.S1()).Type() != piece {
			continue
		}
		from := m.S1().String()
		if fromFile != 0 && from[0] != fromFile || fromRank != 0 && from[1] != fromRank {
			continue
		}
		if found != nil {
			return nil, errAmbiguous.With("move", san)
		}
		mv := m
		found = &mv
	}
	if found == nil {
		if piece == chess.Pawn && promo == chess.NoPieceType && (to.Rank() == chess.Rank8 || to.Rank() == chess.Rank1) {
			return nil, errNeedsPromo.With("move", san)
		}
		return nil, errIllegal.With("move", san)
	}
	return found, nil
}

func castle(pos *chess.Position, side chess.MoveTag, san string) (*chess.Move, error) {
	for _, m := range pos.ValidMovesUnsafe() {
		if m.HasTag(side) {
			return &m, nil
		}
	}
	return nil, errIllegal.With("move", san)
}

func upper(c byte) byte {
	if c >= 'a' && c <= 'z' {
		return c - 'a' + 'A'
	}
	return c
}

// Replay plays uci moves from start ("" is the standard start) and returns
// the position after each, or an error naming the first illegal move.
func Replay(start string, uci []string) ([]*chess.Position, error) {
	pos, err := Position(start)
	if err != nil {
		return nil, err
	}
	out := make([]*chess.Position, 0, len(uci))
	for i, u := range uci {
		m, err := DecodeUCI(pos, u)
		if err != nil {
			return nil, errReplay.With("n", i+1, "move", u)
		}
		pos = pos.Update(m)
		out = append(out, pos)
	}
	return out, nil
}
