// The board's motion: the position diff (what moved, morphed, was captured or arrived between two positions), the
// spring easing, and the presets for each motion setting (docs/PLAN.md, "the board and its animation").
// Nothing here touches the DOM except reading a CSS token and a piece's current transform.
import { clamp } from "../format.js";

export const FILES = "abcdefgh";

// "e4" → [4, 3] (file 0–7, rank 0–7); [4, 3] → "e4"
export const sqFR = (sq) => [sq.charCodeAt(0) - 97, sq.charCodeAt(1) - 49];
export const sqName = (f, r) => FILES[f] + (r + 1);

// The placement field of a FEN (a full FEN is fine) → Map("e4" → "wP"). Anything unreadable gives an empty board.
export function parseFen(fen) {
  const map = new Map();
  const rows = String(fen || "").trim().split(/\s+/)[0].split("/");
  if (rows.length !== 8) return map;
  for (let i = 0; i < 8; i++) {
    let f = 0;
    for (const ch of rows[i]) {
      if (ch >= "1" && ch <= "8") { f += +ch; continue; }
      const t = ch.toUpperCase();
      if (!"KQRBNP".includes(t) || f > 7) return new Map();
      map.set(sqName(f, 7 - i), (ch === t ? "w" : "b") + t);
      f++;
    }
    if (f !== 8) return new Map();  // a row that doesn't add up to eight squares is not a position
  }
  return map;
}

const dist2 = (a, b) => {
  const [af, ar] = sqFR(a), [bf, br] = sqFR(b);
  return (af - bf) ** 2 + (ar - br) ** 2;
};

// A pawn of `colour` on its seventh or last rank (the last: the board's own optimistic drop put it there) can turn
// into a piece on the last rank, on its own file or the next one. Going backwards, the piece turns back.
function promotes(pawnSq, pieceSq, colour) {
  const [pf, pr] = sqFR(pawnSq), [qf, qr] = sqFR(pieceSq);
  const last = colour === "w" ? 7 : 0, seventh = colour === "w" ? 6 : 1;
  return qr === last && (pr === seventh || pr === last) && Math.abs(pf - qf) <= 1;
}

// diff(a, b, lastMove): how to get from position a to position b (both Map square → code). PLAN's four rules:
// 1. the same piece on the same square stays;
// 2. vanished and appeared pieces of the same colour and type pair up, nearest first (greedy), and move;
// 3. a pawn that vanished next to the last rank and a piece that appeared on it morph (both ways);
// 4. what is left over is captured (vanished) or arrives (appeared).
// lastMove, when given, pairs its two squares first, so a promotion or a capture-heavy jump stays faithful.
// Castling and en passant come out of this on their own.
export function diff(a, b, lastMove) {
  const out = { stay: [], moves: [], morphs: [], captures: [], arrivals: [] };
  const gone = new Set(), come = new Set();
  for (const [sq, code] of a) (b.get(sq) === code ? out.stay.push(sq) : gone.add(sq));
  for (const [sq, code] of b) if (a.get(sq) !== code) come.add(sq);

  const pair = (from, to) => {
    const ca = a.get(from), cb = b.get(to);
    if (ca === cb) out.moves.push({ from, to, code: cb });
    else out.morphs.push({ from, to, code: cb, was: ca });
    gone.delete(from);
    come.delete(to);
  };
  const morphable = (g, c) => {
    const ca = a.get(g), cb = b.get(c);
    if (ca[0] !== cb[0] || cb[1] === "K" || ca[1] === "K") return false;
    if (ca[1] === "P" && cb[1] !== "P") return promotes(g, c, ca[0]);
    if (cb[1] === "P" && ca[1] !== "P") return promotes(c, g, cb[0]);
    return false;
  };

  if (lastMove) {
    const [f, t] = lastMove;
    if (gone.has(f) && come.has(t) && (a.get(f) === b.get(t) || morphable(f, t))) pair(f, t);
  }
  const greedy = (ok) => {
    const cands = [];
    for (const g of gone) for (const c of come) if (ok(g, c)) cands.push([dist2(g, c), g, c]);
    cands.sort((x, y) => x[0] - y[0]);
    for (const [, g, c] of cands) if (gone.has(g) && come.has(c)) pair(g, c);
  };
  greedy((g, c) => a.get(g) === b.get(c));
  greedy(morphable);
  out.captures = [...gone];
  out.arrivals = [...come];
  return out;
}

// ── easing ──
// A damped spring: spring(t) for t in 0–1, sampled into a CSS linear() easing. ζ 0.67 overshoots by ~6% (PLAN asks
// for ζ≈0.72 and ~6%; 0.72 gives 4%, so the overshoot wins). ω is picked so it has settled (within 0.4%) at t = 1.
const ZETA = 0.67, ZW = Math.log(250), WD = (ZW / ZETA) * Math.sqrt(1 - ZETA * ZETA);
const spring = (t) => (t >= 1 ? 1 : 1 - Math.exp(-ZW * t) * (Math.cos(WD * t) + (ZW / WD) * Math.sin(WD * t)));
let springCache = null;
export function springEasing() {
  if (springCache) return springCache;
  const fallback = cssVar("--spring") || "cubic-bezier(.34,1.56,.64,1)";
  if (!CSS.supports("animation-timing-function", "linear(0, 1)")) return (springCache = fallback);
  const pts = [];
  for (let i = 0; i <= 48; i++) pts.push(+spring(i / 48).toFixed(4));
  return (springCache = `linear(${pts.join(", ")})`);
}

export function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// ── presets, per motion setting (PLAN's motion table). null = "off": nothing animates. ──
// move: ms for one move; land: the fraction of a move at which the piece reaches its square (captures pop, the check
// ring pulses and the badge lands then); stagger: ms between pieces in a multi-ply jump; settle: a drop's settle.
export function preset(mode) {
  if (mode === "off") return null;
  if (mode === "calm") {
    const ease = cssVar("--ease") || "cubic-bezier(.2,.8,.2,1)";
    return { mode, move: 200, ease, spring: ease, lift: false, stagger: 0, land: 0.55, settle: 180, flip: 420, fade: 150 };
  }
  const spring = springEasing();
  return { mode, move: 260, ease: cssVar("--ease") || "cubic-bezier(.2,.8,.2,1)", spring, lift: true, stagger: 25, land: 0.32, settle: 220, flip: 600, fade: 180 };
}

// Where a piece element is right now, in squares from the board's top left corner: mid-animation too. size: the
// square's size in px, when the caller already knows it (the board's cached width), so no layout is read.
export function currentXY(el, size) {
  const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
  const w = size || el.offsetWidth || 1, h = size || el.offsetHeight || 1;
  return [m.e / w, m.f / h];
}

// translate in squares: the piece element is one square big, so 100% is one square
export const at = (x, y, extra = "") => `translate(${+(x * 100).toFixed(3)}%, ${+(y * 100).toFixed(3)}%)${extra}`;
