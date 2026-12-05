// The eval graph's geometry (analysis/evalgraph.js draws it): plain functions of the data and the chart's size,
// returning numbers or SVG path strings. No DOM, so the maths can be read (and tested) on its own.
import { clamp } from "../format.js";
import { evalScore, winCp } from "./evalbar.js";

// the eval axis: pawns through asinh (linear near 0, logarithmic further out), ±10 at 90% of the half height, a mate
// at the edge
const EVAL_SOFT = 1.5, EVAL_CAP = 10, EVAL_EDGE = 0.9;
const EVAL_TICKS = [10, 3, 0, -3, -10], WIN_TICKS = [100, 50, 0];
// the time graph: the square root of the time, capped at 1.6 × the 90th percentile so one long think doesn't flatten
// the rest (a capped move gets a ring at the top). TIME_TICKS: the gridlines it may label (ms)
const TIME_Q = 0.9, TIME_OVER = 1.6, TIME_FLOOR = 1000;
const TIME_TICKS = [1000, 5000, 10000, 30000, 60000, 120000, 300000, 600000, 1800000, 3600000];
export const EASE = [0.2, 0.8, 0.2, 1];  // --ease

// where an eval or a win % sits, from −1 (Black's edge) to 1 (White's)
export const unitWin = (w) => clamp(((w ?? 50) - 50) / 50, -1, 1);
export function unitEval(e, w) {
  const s = evalScore(e), mate = s?.mate;
  if (mate != null) return mate > 0 ? 1 : mate < 0 ? -1 : (w ?? 50) >= 50 ? 1 : -1;  // mate 0: mated on the board
  let cp = s?.cp;
  if (cp == null) {  // no eval: Lichess's curve backwards from the win %
    const p = clamp(w ?? 50, 0.1, 99.9) / 100;
    cp = winCp(p);
  }
  return (EVAL_EDGE * Math.asinh(clamp(cp / 100, -EVAL_CAP, EVAL_CAP) / EVAL_SOFT)) / Math.asinh(EVAL_CAP / EVAL_SOFT);
}
const tickText = (v) => (v > 0 ? "+" + v : v < 0 ? "−" + -v : "0");

// the time along --ease at which it has covered p of the way (so a mark pops as the sweep reaches it)
function bez(a, b, s) { return 3 * (1 - s) * (1 - s) * s * a + 3 * (1 - s) * s * s * b + s * s * s; }
export function easeTimeAt(p) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 18; i++) {
    const s = (lo + hi) / 2;
    if (bez(EASE[1], EASE[3], s) < p) lo = s; else hi = s;
  }
  return bez(EASE[0], EASE[2], (lo + hi) / 2);
}
export const inOut = (p) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2);

export const p2 = (n) => n.toFixed(2);
export function curve(xs, ys, m, a = 0, b = xs.length - 1) {
  let d = `M${p2(xs[a])} ${p2(ys[a])}`;
  for (let i = a; i < b; i++) {
    const h = (xs[i + 1] - xs[i]) / 3;
    d += `C${p2(xs[i] + h)} ${p2(ys[i] + m[i] * h)} ${p2(xs[i + 1] - h)} ${p2(ys[i + 1] - m[i + 1] * h)} ${p2(xs[i + 1])} ${p2(ys[i + 1])}`;
  }
  return d;
}
// the area under the line: the line closed down to the middle
export const areaPath = (line, xs, mid) => line + `L${p2(xs[xs.length - 1])} ${p2(mid)}L${p2(xs[0])} ${p2(mid)}Z`;

// a label's dot, D across, centred on 0 0, on a paper halo that lifts it off the line and its neighbours. A slip
// (Inaccuracy) is a ring with labelMark's proportions: the ring 0.3 of the width, so the hole is 0.4 of it.
export function dotSVG(l, D) {
  return `<circle class="eg-halo" r="${p2(D / 2 + 1.5)}"/>` +
    (l.outline ? `<circle class="eg-dm" r="${p2(D * 0.35)}" stroke-width="${p2(D * 0.3)}"/>` : `<circle class="eg-dm" r="${p2(D / 2)}"/>`);
}

// ── the layout's numbers ──
export function timeCap(times) {
  const v = times.filter((x) => x != null && x > 0).sort((a, b) => a - b);
  if (!v.length) return TIME_FLOOR;
  const q = v[Math.min(v.length - 1, Math.floor(v.length * TIME_Q))];
  return Math.max(TIME_FLOOR, Math.min(v[v.length - 1], q * TIME_OVER));
}
export function ysFor(g, pts, m) {
  return pts.map((p) => g.mid - (m === "eval" ? unitEval(p.eval, p.win) : unitWin(p.win)) * g.half);
}
export function bandXs(g, N, bands) {
  const X = (pos) => g.padX + (pos / N) * (g.W - 2 * g.padX);
  return bands.map((b) => ({ ...b, x0: b.s === 0 ? 0 : clamp(X(b.s), 0, g.W), x1: b.e >= N ? g.W : clamp(X(b.e), 0, g.W) }));
}
export function axisTicks(g, m) {
  const ev = m === "eval";
  return (ev ? EVAL_TICKS : WIN_TICKS).map((v) => ({ y: g.mid - (ev ? unitEval({ cp: v * 100 }) : unitWin(v)) * g.half, text: ev ? tickText(v) : String(v), mid: v === (ev ? 0 : 50) }));
}
// the time graph's y for a time: its square root, capped, from the baseline up; the top part of its row is room for
// its caption (the gutter's)
export function timeY(g, cap) {
  const top = g.timeTop + (g.narrow ? 1.125 : 1.25) * g.rem, bot = g.timeTop + g.timeH - 1;
  return (ms) => bot - Math.sqrt(Math.min(Math.max(ms, 0), cap) / cap) * (bot - top);
}
// the time axis's gridlines: the baseline first, then at most two labelled ticks, no closer than a caption apart
export function timeTicks(cap, ty, rem) {
  const base = ty(0), ticks = [];
  for (const ms of [...TIME_TICKS].reverse()) {
    if (ms > cap || ticks.length === 2) continue;
    const y = ty(ms);
    if (base - y < 0.75 * rem || ticks.some((o) => y - o.y < 0.75 * rem)) continue;
    ticks.push({ ms, y });
  }
  return ticks;
}

// the notable labels' marks: a book run as a dot on each book move when there's room, otherwise where theory ends.
// Two dots too close: the lower-ranked one shrinks (the card still says what it is; hovered, it opens in full).
const RANK = { blunder: 7, brilliant: 6, mistake: 5, miss: 4, great: 3, inaccuracy: 2, book: 1 };
export function placeMarks(pts, shown, g, ys) {
  const xs = g.xs, disc = g.size, marks = [], runs = [];
  let run = null;
  for (const p of pts) {
    const book = p.label === "book" && shown.has("book");
    if (book && run && run.b === p.k - 1) run.b = p.k;
    else if (book) runs.push((run = { a: p.k, b: p.k }));
    if (!book) run = null;
  }
  const roomy = g.step >= disc + 3;
  for (const r of runs) for (let k = roomy ? r.a : r.b; k <= r.b; k++) marks.push({ k, id: "book", rank: RANK.book, s: disc });
  for (const p of pts) if (p.label && p.label !== "book" && shown.has(p.label)) marks.push({ k: p.k, id: p.label, rank: RANK[p.label], s: g.size });
  const placed = [];
  for (const m of [...marks].sort((a, b) => b.rank - a.rank || a.k - b.k)) {
    m.small = placed.some((o) => Math.hypot(xs[o.k] - xs[m.k], ys[o.k] - ys[m.k]) < ((o.s + m.s) / 2) * 0.8);
    if (!m.small) placed.push(m);
  }
  // drawn big first, so a small dot never covers an opened mark
  const order = [...marks].sort((a, b) => (a.small === b.small ? a.rank - b.rank : a.small ? -1 : 1));
  return { runs, marks: order };
}
