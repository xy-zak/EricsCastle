package pgn

// What a game's own text can hold that a plain move list can't show: Analyse's move list is the mainline with the game's
// saved variations (the top-level RAVs, each one line) under it, and one comment under it for the move on show. A game
// with anything more is read as a tree and shown as one.

// Annotated reports whether the game's text holds something the move list can't show: an annotation glyph on a move (a
// NAG, or a mark like !? after a move or standing alone after it), a comment before or after any move or at the start of
// a variation (the game's own opening comment is shown apart, and a [%clk], [%eval] or shape command is not a comment),
// or a variation inside a variation. A game with only saved variations, however many and whatever their first moves, is
// not annotated.
//
// It reads the text, not the tree: the tree merges a variation that repeats a sibling's first move into it, which would
// make two saved variations that begin alike look like a variation of a variation. What a token is, it asks classify,
// the same as the tree does; and like the tree it ignores a glyph with no move before it to stand on, and what follows
// a null move in a variation (the tree cuts the variation there). It can't know a move is illegal, as the tree does.
func (g *Game) Annotated() bool {
	l := newLexer(g.Raw)
	depth := 0              // the ( open
	skip := 0               // inside a variation the tree has cut: the ( still to be closed
	moves, varMoves := 0, 0 // the moves of the game's own line seen; of the variation being read
	for {
		tok := l.next()
		if skip > 0 {
			switch tok.kind {
			case tEOF:
				return false
			case tOpen:
				skip++
			case tClose:
				if skip--; skip == 0 {
					depth--
				}
			}
			continue
		}
		switch tok.kind {
		case tEOF:
			return false
		case tOpen:
			if depth++; depth > 1 {
				return true
			}
			varMoves = 0
		case tClose:
			if depth > 0 {
				depth--
			}
		case tComment:
			if (depth > 0 || moves > 0) && readComment(tok.val).text != "" {
				return true
			}
		case tNAG, tSymbol:
			c := classify(tok)
			switch c.kind {
			case clsResult:
				if depth == 0 {
					return false // the result ends the game
				}
			case clsNull:
				if depth > 0 {
					skip = 1
				}
			case clsGlyph:
				if c.isNAG && (depth == 0 && moves > 0 || depth > 0 && varMoves > 0) {
					return true
				}
			case clsMove:
				if c.isNAG {
					return true
				}
				if depth == 0 {
					moves++
				} else {
					varMoves++
				}
			}
		}
	}
}
