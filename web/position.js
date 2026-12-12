// Positions, shared by the views: the start position, FEN helpers, the king in check, and checkPosition(), the one
// place that says whether a FEN is a start worth playing (Play's "From FEN" and the board editor give the same
// reasons in the same words). Legality itself is chess.js's; the board never decides it.
import { Chess, validateFen } from "./vendor/chess.js";
import { parseFen, sqName } from "./board/anim.js";
import { colourName } from "./words.js";
import { t } from "./i18n/i18n.js";

export const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// Whether fen is the start position, as the Go side keeps it (pgn.StartOrEmpty). The whole FEN counts, counters
// too: a game's start is "0 1" there, so a position with other counters is a set-up one.
export const isStart = (fen) => String(fen || "").trim() === START;

// A FEN with its missing trailing fields filled in ("… w KQkq -" is common), and its spaces tidied. "" stays "".
export function fullFen(fen) {
  const t = String(fen || "").trim().split(/\s+/).filter(Boolean);
  const fill = ["w", "-", "-", "0", "1"];
  while (t.length && t.length < 6) t.push(fill[t.length - 1]);
  return t.join(" ");
}

// A position without its counters: the first four FEN fields (the board, the side to move, castling, en passant). It is
// how a position is asked about and looked up wherever the counters don't matter (the explorer, studies, Wikibooks).
export const fenKey = (fen) => String(fen || "").trim().split(/\s+/).slice(0, 4).join(" ");

// The game's ply count at a position, for move numbers: 0 at the start, odd when Black is to move.
export function startPly(fen) {
  const [, turn, , , , full] = String(fen).split(" ");
  return Math.max(0, ((+full || 1) - 1) * 2 + (turn === "b" ? 1 : 0));
}

// The square of the side to move's king when it is in check (for the board's red ring), else null. chess: a Chess.
export function checkSquare(chess) {
  return chess.inCheck() ? chess.findPiece({ type: "k", color: chess.turn() })[0] || null : null;
}

// Whether the piece on square is pinned to its own king: with it off the board, an enemy piece would attack the king
// along the line it was blocking. chess: a Chess (left as it is).
export function pinned(chess, square) {
  const pc = chess.get(square);
  if (!pc || pc.type === "k") return false;
  const king = chess.findPiece({ type: "k", color: pc.color })[0];
  if (!king) return false;
  const them = pc.color === "w" ? "b" : "w";
  const before = new Set(chess.attackers(king, them));
  const c = new Chess(chess.fen(), { skipValidation: true });
  c.remove(square);
  return c.attackers(king, them).some((sq) => !before.has(sq));
}

// What a castling letter needs on its home squares: the king and the rook; and its name, in words.
export const CASTLE = {
  K: { king: ["e1", "wK"], rook: ["h1", "wR"], name: t("play.pos.castle.K") },
  Q: { king: ["e1", "wK"], rook: ["a1", "wR"], name: t("play.pos.castle.Q") },
  k: { king: ["e8", "bK"], rook: ["h8", "bR"], name: t("play.pos.castle.k") },
  q: { king: ["e8", "bK"], rook: ["a8", "bR"], name: t("play.pos.castle.q") },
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
  [/six space-delimited/, t("play.pos.sixParts")],
  [/move number/, t("play.pos.moveNumber")],
  [/half move/, t("play.pos.halfMoves")],
  [/en-passant square is invalid|illegal en-passant/, t("play.pos.epRank")],
  [/castling availability/, t("play.pos.castlingLetters")],
  [/side-to-move/, t("play.pos.sideLetter")],
  [/8 '\/'-delimited rows/, t("play.pos.eightRanks")],
  [/consecutive number|invalid piece|too many squares/, t("play.pos.rankSquares")],
  [/missing white king/, t("play.pos.noWhiteKing")],
  [/missing black king/, t("play.pos.noBlackKing")],
  [/too many white kings/, t("play.pos.whiteKings")],
  [/too many black kings/, t("play.pos.blackKings")],
  [/pawns are on the edge/, t("play.pos.edgePawn")],
];

// checkPosition(fen) → { ok: true, fen, chess, over } or { ok: false, error: "<a sentence>" }.
// Legal here is deliberately stricter than the server about castling and en passant: Go drops rights the pieces
// don't allow (pgn.tidyRights), while a start the user typed should be refused with a sentence rather than quietly
// become a different position. It also checks that the side not to move isn't in check. over: "checkmate" or
// "stalemate" when there is nothing left to play.
export function checkPosition(raw) {
  const fen = fullFen(raw);
  if (!fen) return { ok: false, error: t("play.pos.noFen") };
  const v = validateFen(fen);
  if (!v.ok) {
    const hit = REASONS.find(([re]) => re.test(v.error));
    return { ok: false, error: hit ? hit[1] : v.error.replace(/^Invalid FEN: /, "") };
  }
  const [place, turn, castling, ep] = fen.split(" ");
  const pos = parseFen(place);
  for (const c of castling.replace("-", "")) {
    if (!canCastle(pos, c)) return { ok: false, error: t("play.pos.castleNeeds", { castle: CASTLE[c].name, king: CASTLE[c].king[0], rook: CASTLE[c].rook[0] }) };
  }
  if (ep !== "-" && !epSquares(pos, turn).includes(ep)) {
    return { ok: false, error: t("play.pos.noEp", { square: ep }) };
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
    return { ok: false, error: t(turn === "w" ? "play.pos.checkW" : "play.pos.checkB") };
  }
  return { ok: true, fen: chess.fen(), chess, over: chess.isCheckmate() ? "checkmate" : chess.isStalemate() ? "stalemate" : null };
}

// Replay UCI moves on a game: the ones that were legal, each with its SAN and the FEN after it. A saved or pasted
// line can hold a move that no longer is, so a bad move ends the line instead of throwing. `captured` is the piece
// type the move took ("p", "n" … or "").
export function replayLine(chess, ucis) {
  const moves = [];
  for (const u of ucis || []) {
    let m;
    try { m = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; }
    moves.push({ san: m.san, uci: u, fen: chess.fen(), from: m.from, to: m.to, captured: m.captured || "" });
  }
  return moves;
}

// A usable position in words, for the check line under a FEN: "A legal position, White to move." turn: "w" | "b";
// over: checkPosition's ("checkmate", "stalemate" or null).
export function legalWords(turn, over) {
  const colour = colourName(turn);
  return t(over === "checkmate" ? "play.pos.legalCheckmate" : over === "stalemate" ? "play.pos.legalStalemate" : "play.pos.legal", { colour });
}
// A finished position can't be a start: "It's checkmate already: there's nothing to play."
export const nothingToPlay = (over) => t(over === "checkmate" ? "play.pos.overCheckmate" : "play.pos.overStalemate");
