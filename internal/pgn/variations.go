package pgn

import (
	"strings"

	"ericscastle/internal/msg"
)

// Editing a game's variations in its text: the RAVs a PGN file keeps beside the mainline. Both edits leave every
// other byte as it was: the tags, the mainline's move numbers, comments, clocks and NAGs, and the other RAVs.

var (
	errNoGameInText  = msg.New("server.pgn.noGame", "there's no game in that text")
	errNoSuchMove    = msg.New("server.pgn.variationAt", "there's no move {at} in the game")
	errNoVariation   = msg.New("server.pgn.variationN", "the game has no variation {n}")
	errVariationOpen = msg.New("server.pgn.variationEmpty", "a variation needs at least one move")
)

// AddVariation inserts a variation of uci moves into text, the PGN of one game (also the whole file's text: only its
// first game is edited), leaving from mainline ply at (0 = before the first move), so it replaces mainline move
// at+1. It goes right after that move, after the move's own comments, NAGs and variations, with the move numbers PGN
// gives it ("12... Nf6" when Black starts it).
func AddVariation(text string, at int, uci []string) (string, error) {
	if len(uci) == 0 {
		return "", errVariationOpen.With()
	}
	games, _ := Parse(text)
	if len(games) == 0 {
		return "", errNoGameInText.With()
	}
	g := games[0]
	if at < 0 || at >= len(g.Plies) {
		return "", errNoSuchMove.With("at", at)
	}
	pos, err := Position(g.Start)
	if err != nil {
		return "", err
	}
	for _, p := range g.Plies[:at] {
		m, err := DecodeUCI(pos, p.UCI)
		if err != nil {
			return "", err
		}
		pos = pos.Update(m)
	}
	var words []string
	need := true
	for _, u := range uci {
		m, err := DecodeUCI(pos, u)
		if err != nil {
			return "", err
		}
		words = append(words, MoveNumber(pos, need)...)
		words = append(words, SAN(pos, m))
		need = false
		pos = pos.Update(m)
	}
	rav := "(" + strings.Join(words, " ") + ")"
	i, ok := afterMove(text, at)
	if !ok {
		return "", errNoSuchMove.With("at", at)
	}
	if i > 0 && text[i-1] == '\n' {
		i-- // at the end of the line before, not after its newline
	}
	return splice(text, i, rav), nil
}

// RemoveVariation takes the n-th (1-based) top-level RAV out of text, the PGN of one game, and gives back the text
// with everything else unchanged. Nested RAVs go with their parent.
func RemoveVariation(text string, n int) (string, error) {
	if n >= 1 {
		if start, end, ok := ravenSpan(text, n); ok {
			if end < len(text) && text[end] == ' ' {
				end++
			} else if start > 0 && text[start-1] == ' ' {
				start--
			}
			return text[:start] + text[end:], nil
		}
	}
	return "", errNoVariation.With("n", n)
}

// splice puts s at i in text, keeping one space between it and the text around it.
func splice(text string, i int, s string) string {
	space := func(b byte) bool { return b == ' ' || b == '\t' || b == '\n' || b == '\r' }
	before, after := "", ""
	if i > 0 && !space(text[i-1]) {
		before = " "
	}
	if i < len(text) && !space(text[i]) {
		after = " "
	}
	return text[:i] + before + s + after + text[i:]
}

// afterMove is where in text a variation leaving from ply at belongs: just after mainline move at+1 (after its
// comments, NAGs and RAVs), before the next mainline move or the result. At the end of the game it is after the
// last token. ok is false when the game has no move at.
func afterMove(text string, at int) (int, bool) {
	l := newLexer(text)
	depth, moves, inMoves, num := 0, 0, false, -1
	end := func(i int) (int, bool) {
		if at <= moves {
			return i, true
		}
		return 0, false
	}
	for {
		t := l.next()
		switch t.kind {
		case tEOF:
			return end(len(strings.TrimRight(text, " \t\r\n")))
		case tTag:
			if inMoves { // the next game, or a tag where none may be
				return end(t.start)
			}
		case tOpen:
			inMoves, depth = true, depth+1
		case tClose:
			if depth > 0 {
				depth--
			}
		case tComment, tNAG:
			inMoves = true
		case tSymbol:
			inMoves = true
			if depth > 0 {
				continue
			}
			if isResult(t.val) {
				return end(t.start)
			}
			if moveText(t.val) == "" {
				if moveNumber.MatchString(t.val) || numberedMove.MatchString(t.val) {
					num = t.start // a move number: it goes with the move after it
				}
				continue
			}
			moves++
			if moves > at+1 {
				if num >= 0 {
					return num, true
				}
				return t.start, true
			}
			num = -1
		}
	}
}

// ravenSpan is the byte span of the n-th top-level RAV in text (nested ones are inside it).
func ravenSpan(text string, n int) (start, end int, ok bool) {
	l := newLexer(text)
	depth, count := 0, 0
	for {
		t := l.next()
		switch t.kind {
		case tEOF:
			return 0, 0, false
		case tOpen:
			if depth == 0 {
				count++
				if count == n {
					start = t.start
				}
			}
			depth++
		case tClose:
			if depth > 0 {
				depth--
			}
			if depth == 0 && count == n {
				return start, t.end, true
			}
		}
	}
}
