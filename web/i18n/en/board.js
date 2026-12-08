// Eric's Castle in English: the chessboard (board/board.js), as a screen reader hears it: the board itself, the
// cursor and the moves made on it, and the promotion menu.
//
// English is the source every other language is translated from (docs/TRANSLATING.md). One entry per line:
// "key": "text", where the key starts with this file's name. {name} is filled in by the code. Squares (e4) are
// never translated.
export default {
  // what kind of thing the board is, said after its role (a chessboard, in the reader's language)
  "board.roledescription": "Chessboard",

  // the board's own label, by the side at the bottom; …Live when its pieces can be moved
  "board.label.white": "Chessboard, white at the bottom",
  "board.label.black": "Chessboard, black at the bottom",
  "board.label.whiteLive": "Chessboard, white at the bottom. Arrow keys move the cursor, Enter picks up and puts down.",
  "board.label.blackLive": "Chessboard, black at the bottom. Arrow keys move the cursor, Enter picks up and puts down.",

  // a piece by its kind alone: the promotion menu's buttons, a move said aloud, a pinned piece
  "board.name.k": "king",
  "board.name.q": "queen",
  "board.name.r": "rook",
  "board.name.b": "bishop",
  "board.name.n": "knight",
  "board.name.p": "pawn",
  "board.aPiece": "Piece",
  // a piece with its colour: the cursor's square, a piece picked up
  "board.piece.wK": "white king",
  "board.piece.wQ": "white queen",
  "board.piece.wR": "white rook",
  "board.piece.wB": "white bishop",
  "board.piece.wN": "white knight",
  "board.piece.wP": "white pawn",
  "board.piece.bK": "black king",
  "board.piece.bQ": "black queen",
  "board.piece.bR": "black rook",
  "board.piece.bB": "black bishop",
  "board.piece.bN": "black knight",
  "board.piece.bP": "black pawn",

  // what the screen reader says as the board is used; {piece} is a board.name or board.piece above
  "board.cursorOn": "{square}, {piece}",
  "board.pickedUp": "Picked up {piece}",
  "board.pickedUpOn": "Picked up {piece} on {square}",
  "board.putBack": "Put back",
  "board.illegal": "Not a legal move",
  "board.moved": "{piece} {from} to {to}",
  "board.takes": "{piece} {from} to {to}, takes {victim}",
  "board.pinned": "{piece} on {square} is pinned to the king",

  // the menu a pawn's promotion asks with
  "board.promoteTo": "Promote to",

  // the pieces a side has taken, said by the strip above or below the board: one sentence with the count of each kind
  // ({n} picks .one or .other), then the whole sentence; {pieces} is those joined by commas, {n} the points ahead
  "board.captured.p.one": "{n} pawn",
  "board.captured.p.other": "{n} pawns",
  "board.captured.n.one": "{n} knight",
  "board.captured.n.other": "{n} knights",
  "board.captured.b.one": "{n} bishop",
  "board.captured.b.other": "{n} bishops",
  "board.captured.r.one": "{n} rook",
  "board.captured.r.other": "{n} rooks",
  "board.captured.q.one": "{n} queen",
  "board.captured.q.other": "{n} queens",
  "board.captured.list": "Captured: {pieces}",
  "board.captured.listLead": "Captured: {pieces} · +{n}",
  "board.captured.lead": "Material lead: +{n}",

  // the move tree for reading studies (analysis/movetree.js): what a glyph after a move says, by its NAG number. The
  // first six are move glyphs, the rest position glyphs ("White" and "Black" are the sides; the glyph is in the text).
  "board.tree.nag.1": "Good move",
  "board.tree.nag.2": "Mistake",
  "board.tree.nag.3": "Brilliant move",
  "board.tree.nag.4": "Blunder",
  "board.tree.nag.5": "Interesting move",
  "board.tree.nag.6": "Dubious move",
  "board.tree.nag.10": "Equal position",
  "board.tree.nag.13": "Unclear position",
  "board.tree.nag.14": "White is slightly better",
  "board.tree.nag.15": "Black is slightly better",
  "board.tree.nag.16": "White is better",
  "board.tree.nag.17": "Black is better",
  "board.tree.nag.18": "White is winning",
  "board.tree.nag.19": "Black is winning",
  "board.tree.nag.22": "White is in zugzwang",
  "board.tree.nag.23": "Black is in zugzwang",
  "board.tree.nag.32": "White is ahead in development",
  "board.tree.nag.33": "Black is ahead in development",
  "board.tree.nag.36": "White has the initiative",
  "board.tree.nag.37": "Black has the initiative",
  "board.tree.nag.40": "White has the attack",
  "board.tree.nag.41": "Black has the attack",
  "board.tree.nag.132": "White has counterplay",
  "board.tree.nag.133": "Black has counterplay",
  "board.tree.nag.138": "White is short of time",
  "board.tree.nag.139": "Black is short of time",
  "board.tree.nag.140": "With the idea",
  "board.tree.nag.146": "Novelty",
};
