// Positions, shared by the views: the start position, FEN helpers, the king in check, and checkPosition(), the one
// place that says whether a FEN is a start worth playing (Play's "From FEN" and the board editor give the same
// reasons in the same words). Legality itself is chess.js's; the board never decides it.
import { Chess, validateFen } from "./vendor/chess.js";
import { parseFen, sqName } from "./board/anim.js";

export const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// A FEN with its missing trailing fields filled in ("… w KQkq -" is common), and its spaces tidied. "" stays "".
export function fullFen(fen) {
  const t = String(fen || "").trim().split(/\s+/).filter(Boolean);
  const fill = ["w", "-", "-", "0", "1"];
  while (t.length && t.length < 6) t.push(fill[t.length - 1]);
  return t.join(" ");
}

// The game's ply count at a position, for move numbers: 0 at the start, odd when Black is to move.
export function startPly(fen) {
  const [, turn, , , , full] = String(fen).split(" ");
  return Math.max(0, ((+full || 1) - 1) * 2 + (turn === "b" ? 1 : 0));
}

// The square of the side to move's king when it is in check (for the board's red ring), else null. chess: a Chess.
export function checkSquare(chess) {
  return chess.inCheck() ? chess.findPiece({ type: "k", color: chess.turn() })[0] || null : null;
}

// What a castling letter needs on its home squares: the king and the rook.
export const CASTLE = {
  K: { king: ["e1", "wK"], rook: ["h1", "wR"], name: "White short (O-O)" },
  Q: { king: ["e1", "wK"], rook: ["a1", "wR"], name: "White long (O-O-O)" },
  k: { king: ["e8", "bK"], rook: ["h8", "bR"], name: "Black short (O-O)" },
  q: { king: ["e8", "bK"], rook: ["a8", "bR"], name: "Black long (O-O-O)" },
};
// pos: Map("e1" → "wK"), as parseFen gives
export const canCastle = (pos, c) => pos.get(CASTLE[c].king[0]) === CASTLE[c].king[1] && pos.get(CASTLE[c].rook[0]) === CASTLE[c].rook[1];

// En passant squares that make sense for the side to move: just behind a pawn that could have come two squares,
// with both squares it crossed empty.
export function epSquares(pos, turn) {
  const [behind, pawnRank, fromRank, pawn] = turn === "w" ? [5, 4, 6, "bP"] : [2, 3, 1, "wP"];
  const out = [];
  for (let f = 0; f < 8; f++) {
    if (pos.get(sqName(f, pawnRank)) === pawn && !pos.has(sqName(f, behind)) && !pos.has(sqName(f, fromRank))) out.push(sqName(f, behind));
  }
  return out;
}

// Map("e4" → "wP") → the FEN's placement field
export function placement(pos) {
  let out = "";
  for (let r = 7; r >= 0; r--) {
    let gap = 0;
    for (let f = 0; f < 8; f++) {
      const code = pos.get(sqName(f, r));
      if (!code) { gap++; continue; }
      if (gap) out += gap;
      gap = 0;
      out += code[0] === "w" ? code[1] : code[1].toLowerCase();
    }
    if (gap) out += gap;
    if (r) out += "/";
  }
  return out;
}

// chess.js's reasons, in our words
const REASONS = [
  [/six space-delimited/, "A FEN needs six parts: the pieces, the side to move, castling, en passant and two move counts."],
  [/move number/, "The move number (the last part) must be 1 or more."],
  [/half move/, "The half-move count (the fifth part) must be 0 or more."],
  [/en-passant square is invalid|illegal en-passant/, "The en passant square doesn't fit: it must be on the sixth rank when White is to move, or the third when Black is."],
  [/castling availability/, "Castling must be written with K, Q, k and q, or - for none."],
  [/side-to-move/, "The side to move must be w or b."],
  [/8 '\/'-delimited rows/, "The pieces need eight ranks, separated by /."],
  [/consecutive number|invalid piece|too many squares/, "One of the ranks doesn't add up to eight squares."],
  [/missing white king/, "White has no king."],
  [/missing black king/, "Black has no king."],
  [/too many white kings/, "White has more than one king."],
  [/too many black kings/, "Black has more than one king."],
  [/pawns are on the edge/, "A pawn can't stand on the first or last rank."],
];

// checkPosition(fen) → { ok: true, fen, chess, over } or { ok: false, error: "<a sentence>" }.
// Legal here means what the server will accept as a start: chess.js's checks, castling rights that the pieces
// allow, an en passant square behind a pawn, and the side not to move not in check. over: "checkmate" or
// "stalemate" when there is nothing left to play.
export function checkPosition(raw) {
  const fen = fullFen(raw);
  if (!fen) return { ok: false, error: "There's no FEN to read." };
  const v = validateFen(fen);
  if (!v.ok) {
    const hit = REASONS.find(([re]) => re.test(v.error));
    return { ok: false, error: hit ? hit[1] : v.error.replace(/^Invalid FEN: /, "") };
  }
  const [place, turn, castling, ep] = fen.split(" ");
  const pos = parseFen(place);
  for (const c of castling.replace("-", "")) {
    if (!canCastle(pos, c)) return { ok: false, error: `${CASTLE[c].name} castling needs the king on ${CASTLE[c].king[0]} and the rook on ${CASTLE[c].rook[0]}.` };
  }
  if (ep !== "-" && !epSquares(pos, turn).includes(ep)) {
    return { ok: false, error: `There's no pawn that could just have passed ${ep}, so en passant on it can't be right.` };
  }
  let chess;
  try {
    chess = new Chess(fen);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  const other = turn === "w" ? "b" : "w";
  const king = chess.findPiece({ type: "k", color: other })[0];
  if (chess.isAttacked(king, turn)) {
    const [mover, idle] = turn === "w" ? ["White", "Black"] : ["Black", "White"];
    return { ok: false, error: `${idle}'s king is in check, but it's ${mover}'s move.` };
  }
  return { ok: true, fen: chess.fen(), chess, over: chess.isCheckmate() ? "checkmate" : chess.isStalemate() ? "stalemate" : null };
}
