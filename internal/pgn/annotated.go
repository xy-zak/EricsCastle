package pgn

import "strings"

// What a game's own text can hold that a plain move list can't show: Analyse's move list is the mainline with the game's
// saved variations (the top-level RAVs, each one line) under it, and one comment under it for the move on show. A game
// with anything more is read as a tree and shown as one.

// TreeOf reads one parsed game as a tree of moves: every variation to any depth, the comments, NAGs and shapes (see
// ParseTree, which reads the same). The tree's warnings say which variations were cut short.
func TreeOf(g *Game) (*Tree, error) {
	t, err := buildTree(g)
	if err != nil {
		return nil, err
	}
	return t, nil
}

// Annotated reports whether the game's text holds something the move list can't show: an annotation glyph (a NAG, or
// a mark like !? after a move), a comment before or after any move or at the start of a variation (the game's own
// opening comment is shown apart, and a [%clk], [%eval] or shape command is not a comment), or a variation inside a
// variation. A game with only saved variations, however many and whatever their first moves, is not annotated.
//
// It reads the text, not the tree: the tree merges a variation that repeats a sibling's first move into it, which would
// make two saved variations that begin alike look like a variation of a variation.
func (g *Game) Annotated() bool {
	l := newLexer(g.Raw)
	depth, moves := 0, 0 // the ( open, and the moves of the game's own line seen
	for {
		tok := l.next()
		switch tok.kind {
		case tEOF:
			return false
		case tOpen:
			if depth++; depth > 1 {
				return true
			}
		case tClose:
			if depth > 0 {
				depth--
			}
		case tNAG:
			return true
		case tComment:
			if (depth > 0 || moves > 0) && readComment(tok.val).text != "" {
				return true
			}
		case tSymbol:
			s := tok.val
			if moveNumber.MatchString(s) {
				continue
			}
			if m := numberedMove.FindStringSubmatch(s); m != nil {
				s = m[1]
			}
			if isResult(s) {
				if depth == 0 {
					return false // the result ends the game
				}
				continue
			}
			if s == "--" || s == "Z0" || s == "e.p." || s == "ep" {
				continue
			}
			if annotation.MatchString(s) {
				if _, ok := glyphNAG[s]; ok {
					return true
				}
				continue
			}
			if san := strings.TrimRight(s, "!?"); san != s {
				if _, ok := glyphNAG[s[len(san):]]; ok {
					return true
				}
			}
			if depth == 0 {
				moves++
			}
		}
	}
}
