// The title page's board (home.js): the bottom half of a chessboard, as wide as the window, standing on the title. A
// play (the click on the page, or on the name in the top bar) goes: the grid is plotted in from the click's x (lines
// racing out to both edges, the verticals shooting up), the squares colour in as a ripple from the click (dark ones
// black, light ones white), and a white king and rook appear on their squares as those fill. The king then steps one
// square at a time, the rook slides along the rank in one or two long glides, each move marked by a thin trace (the
// destination square outlined in the opposite colour, a line behind the piece that draws and retracts). Then the
// castling: the king glides two squares while the rook travels in a shallow arc over its square to the other side,
// both landing on one beat; a thin line sweeps along the board's foot from the pair to both edges, and home.js ripples
// the title's letters from the same x. The finished board stays as the page's resting picture. Pointing at a square
// afterwards inverts it for a moment.
//
//   const b = board(stage, { onHit, onReset })   stage: the empty .hm element, the first child of .hero
//   b.play(clientX)      play from this x (a second click mid-way, or once finished: it clears quickly first)
//   b.hover(x, y)        the pointer is at this point (client coordinates); b.leave() it left the page
//   b.stop()             leaving the title page: the frame, the listeners and the observer end
//   onHit(clientX)       the pair has landed (the title ripples out from clientX);  onReset()  a new play clears
//
// The picture is one canvas drawn from a pure function of the timeline's time (paint, below: lines, fills, traces,
// shadows, the foot's sweep); the two pieces are DOM elements (the board's own sprite) moved by transform from the same
// timeline. One requestAnimationFrame loop runs only while something moves. The stage shows its phase as data-state
// (idle, drawing, filling, castling, done) and the pieces' squares as data-king and data-rook (files, 0 at the left);
// the pieces are .hm-k and .hm-r.
//
// Motion: "expressive" lifts a piece a little as it glides (the rook's castling arc most) and eases each square in
// with a slight scale; "calm" is the same sequence, plainly eased, shorter, nothing lifted or scaled; "off" shows the
// finished board at once. Nothing bounces, squashes, overshoots (the squares' fill apart) or tilts.
import { motion } from "../ui.js";
import { clamp } from "../format.js";

export const WAVE_SPEED = 1.5;  // px per ms: how fast the foot's line and the title's ripple travel out from the castled pair

const SPRITE = new URL("../board/pieces.svg", import.meta.url).href;
const ROWS = 4;
const CELL = [56, 150];   // the squares' target size, px
const GAP = 0.15;         // the board's foot over the title, in the title's font size
const TOP = 12;           // the board's top clear of the top bar, px (the top row is a whole, crisp row)
const LINE = 1.25;        // the grid's hairline, CSS px
const ERASE = 320;        // ms to clear a board that is replayed
const CALM = 0.75;        // calm's time scale

// the timeline, in ms as expressive plays it (calm plays it in CALM of the time: run.scale)
const T = {
  fillAt: 1050, fillSpread: 620, fillDur: 380,
  revealLag: 50, reveal: 300,           // a piece shows on its square from this long after the square starts to fill
  moveAt: 1750,                         // the earliest the pieces move (and the phase says castling)
  step: 190, cadence: 230,              // the king: one square in `step`, a new one every `cadence`
  slide: 340, slidePer: 50, hold: 50,   // the rook: a glide of s squares takes slide + slidePer·s
  beat: 90,                             // between the last step and the castling
  castle: 720,                          // the castling: both pieces, landing together
  hold1: 80, trace: 320, retract: 260,  // a trace stays, fades over trace, its line retracts behind the piece in retract
  done: 700,                            // from the landing until the phase says done
};

const easeOut = (x) => 1 - (1 - x) ** 3;
const smooth = (x) => x * x * (3 - 2 * x);
const quart = (x) => (x < 0.5 ? 8 * x ** 4 : 1 - (-2 * x + 2) ** 4 / 2);  // the glides: a strong ease-in-out
const back = (x) => 1 + 2.2 * (x - 1) ** 3 + 1.2 * (x - 1) ** 2;  // the squares' fill: a little overshoot
const lerp = (a, b, t) => a + (b - a) * t;

const piece = (code) => `<svg class="pc-svg pc-w" viewBox="-2 -3 104 104" aria-hidden="true"><use href="${SPRITE}#${code}" width="100" height="100"/></svg>`;

// a glide's x at progress u (0 to 1), in files
const glideX = (e, u) => lerp(e.from, e.to, quart(clamp(u)));

// ── the choreography: where each piece is, as a list of events per piece. files are board files (0 at the left).
//    fillAt(file): when that file's square on the bottom rank starts to fill ──
function plan(G, cxFrac, fillAt) {
  const n = G.cols;
  const d = cxFrac < 0.5 ? 1 : -1;  // the king starts on the side of the click, walking toward the rook
  const edge = Math.abs(cxFrac - 0.5) > 0.25 ? 1 : 0;  // a click far to a side shifts the castled pair toward it
  const F = (u) => (d > 0 ? u : n - 1 - u);  // u: squares from the king's edge
  const kP = Math.max(1, n / 2 - 2 - edge);  // the king's square before castling; the rook's is three on (rP)
  const kHops = Math.min(kP, 4), kStart = kP - kHops;
  const rP = kP + 3, rd = Math.min(n - 1 - rP, 5), rStart = rP + rd;
  const K = [], R = [];
  const appear = (a, u) => { const t0 = fillAt(F(u)) + T.revealLag; a.push({ k: "in", t0, dur: T.reveal, file: F(u) }); return t0 + T.reveal; };
  // lift: how far up (in squares), grow: the scale gained, skew: where the arc peaks (1: midway; more: later),
  // sh / shA: the shadow's size and strength gained at the peak (negative: it shrinks and lightens)
  const glide = (a, t0, u0, u1, dur, o = {}) => a.push({ k: "glide", t0, dur, from: F(u0), to: F(u1), lift: o.lift ?? 0.08, grow: o.grow ?? 0.04, skew: o.skew ?? 1, sh: o.sh ?? 0.1, shA: o.shA ?? -0.1 });
  // the king: one square at a time, a metronome
  let t = Math.max(T.moveAt, appear(K, kStart) + 60);
  for (let u = kStart; u < kP; u++) { glide(K, t, u, u + 1, T.step); t += T.cadence; }
  const kEnd = t - T.cadence + T.step;
  // the rook: along the rank toward the king, in one or two long glides
  const legs = rd <= 3 ? [rd] : [Math.ceil(rd / 2), Math.floor(rd / 2)];
  t = Math.max(T.moveAt + 100, appear(R, rStart) + 60);
  let at = rStart, rEnd = t;
  for (const s of legs) {
    const dur = T.slide + T.slidePer * s;
    glide(R, t, at, at - s, dur, { lift: 0.06, grow: 0.03 });
    at -= s; rEnd = t + dur; t = rEnd + T.hold;
  }
  // the castling: the king two squares, the rook over its square to the other side of it, landing together
  const tc = Math.max(kEnd, rEnd) + T.beat;
  glide(K, tc, kP, kP + 2, T.castle, { lift: 0.08, grow: 0.04 });
  glide(R, tc, rP, kP + 1, T.castle, { lift: 0.35, grow: 0.06, skew: 1.94, sh: -0.3, shA: -0.55 });
  const hit = tc + T.castle;
  const pair = F(kP + 1.5);  // the pair's two squares are pair ± 0.5
  const px = ((pair + 0.5) * G.cellD) / G.dpr, sweep = Math.max(px, G.W - px) / WAVE_SPEED;  // ms for the foot's line to reach the far edge
  return { n, d, K, R, hit, pair, tFill: T.fillAt, tCast: T.moveAt, tDone: hit + T.done, end: hit + Math.max(700, sweep + 160) };
}

// a piece's pose at time t: x (files), up (squares), s (scale), alpha, and its shadow's size sh and strength shA
function pose(ev, t, expr) {
  if (!ev.length || t < ev[0].t0) return null;
  let e = ev[0];
  for (const x of ev) { if (x.t0 <= t) e = x; else break; }
  const u = clamp((t - e.t0) / e.dur);
  if (e.k === "in") {  // shows on its square: opacity, and a slight scale in
    const a = easeOut(u);
    return { x: e.file, up: 0, s: expr ? 0.94 + 0.06 * a : 1, alpha: a, sh: 1, shA: a };
  }
  const g = quart(u), b = Math.sin(Math.PI * g ** e.skew);  // b: 0 to 1 to 0, once
  return { x: lerp(e.from, e.to, g), up: expr ? e.lift * b : 0, s: expr ? 1 + e.grow * b : 1, alpha: 1, sh: 1 + e.sh * b, shA: 1 + e.shA * b };
}

export function board(stage, hooks = {}) {
  stage.innerHTML = `<canvas class="hm-c"></canvas><div class="hm-p hm-k">${piece("wK")}</div><div class="hm-p hm-r">${piece("wR")}</div>`;
  const cv = stage.querySelector(".hm-c"), ctx = cv.getContext("2d");
  const els = { k: stage.querySelector(".hm-k"), r: stage.querySelector(".hm-r") };
  let G = null;          // the geometry (layout)
  let C = null;          // the colours, resolved
  let run = null;        // the timeline on show: { P, start, scale, cxFrac, cx, finished, hit }
  let erase = null;      // a board on its way out: { P, t, cx, start }
  let queued = null;     // clientX of the play that follows the erase
  let flashes = [];      // hovered squares: { i, r, t0 }
  let lastSq = "";
  let raf = 0, stopped = false;
  let shown = { state: "", k: "", r: "" };

  const show = (what, v) => { if (shown[what] !== v) { shown[what] = v; stage.dataset[what] = v; } };
  show("state", "idle");

  // a CSS colour (var(...) with light-dark inside) as the browser resolves it right now
  const colour = (v) => { stage.style.color = v; const c = getComputedStyle(stage).color; stage.style.color = ""; return c; };
  const colours = () => { C = { black: colour("var(--hm-black)"), white: colour("var(--hm-white)"), ink: colour("var(--ink)") }; };

  // ── the geometry: measured from the title, the squares square and tiled in whole device pixels ──
  function layout() {
    const hero = stage.parentNode, title = hero?.querySelector(".title");
    if (!title) return null;
    const hr = hero.getBoundingClientRect(), tr = title.getBoundingClientRect();
    const W = hero.clientWidth, dpr = window.devicePixelRatio || 1;
    const fs = parseFloat(getComputedStyle(title).fontSize) || 100;
    const gap = Math.max(8, Math.round(GAP * fs));
    const titleTop = tr.top - hr.top;
    const avail = titleTop - gap - TOP;
    let target = clamp(avail / ROWS, CELL[0], CELL[1]);
    let cols = Math.max(6, 2 * Math.round(W / target / 2));
    while (cols < 40 && (W / cols) * ROWS > avail && W / cols > 40) cols += 2;
    const cw = Math.round(W * dpr), cellD = cw / cols;
    const ex = Array.from({ length: cols + 1 }, (_, i) => Math.round(i * cellD));
    const ey = Array.from({ length: ROWS + 1 }, (_, j) => Math.round(j * cellD));
    const hb = ey[ROWS], pad = Math.round(gap * dpr), ch = hb + pad;
    G = { W, dpr, cols, cw, cellD, cellC: cellD / dpr, ex, ey, hb, pad, ch, lw: Math.max(1, Math.round(LINE * dpr)), top: titleTop - ch / dpr };
    stage.style.top = G.top + "px";
    stage.style.height = ch / dpr + "px";
    cv.width = cw; cv.height = ch;
    cv.style.height = ch / dpr + "px";
    for (const k in els) {
      els[k].style.width = els[k].style.height = G.cellC + "px";
      els[k].style.top = (hb - cellD) / dpr + "px";
    }
    stage.dataset.cols = cols;
    return G;
  }

  const fileOf = (x) => Math.max(0, Math.min(G.cols - 1, Math.round(x)));

  // ── painting: everything from (plan, time) ──
  function paint(P, t, alpha, expr, cx, now, sc) {
    const { cols, cw, ex, ey, hb, ch, cellD, lw } = G;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ctx.globalAlpha = alpha;
    const dark = (i, r) => (i + (ROWS - 1 - r)) % 2 === 0;  // a1 is dark
    const opposite = (i, r) => (dark(i, r) ? C.white : C.black);
    // squares: a ripple out from the click, each growing from its centre
    for (const sq of P.order) {
      const p = clamp((t - sq.t0) / T.fillDur);
      if (p <= 0) continue;
      const s = expr ? back(p) : easeOut(p), i = sq.i, r = sq.r;
      const mx = (ex[i] + ex[i + 1]) / 2, my = (ey[r] + ey[r + 1]) / 2;
      const x0 = Math.max(0, Math.round(lerp(mx, ex[i], s))), x1 = Math.min(cw, Math.round(lerp(mx, ex[i + 1], s)));  // a square's overshoot stays on the board
      const y0 = Math.max(0, Math.round(lerp(my, ey[r], s))), y1 = Math.min(hb, Math.round(lerp(my, ey[r + 1], s)));
      ctx.fillStyle = dark(i, r) ? C.black : C.white;
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
    // a hovered square, inverted for a moment
    const flash = (i, r, a) => {
      if (a <= 0.004) return;
      ctx.globalAlpha = alpha * a;
      ctx.fillStyle = opposite(i, r);
      ctx.fillRect(ex[i], ey[r], ex[i + 1] - ex[i], ey[r + 1] - ey[r]);
      ctx.globalAlpha = alpha;
    };
    for (const f of flashes) {
      const u = (now - f.t0) / 600;
      if (u >= 0 && u < 1) flash(f.i, f.r, (1 - u) ** 1.8);
    }
    // the grid: hairlines plotted from the click, the bottom one first, the verticals shooting up. The top line and the
    // two outer verticals are part of it: the board is a whole, crisp half-board
    ctx.fillStyle = C.ink;
    const half = Math.floor(lw / 2);
    P.hLines.forEach((ln, k) => {
      const p = clamp((t - ln.t0) / 520);
      if (p <= 0) return;
      const e = expr ? easeOut(p) : smooth(p), y = clamp(ey[ROWS - k] - half, 0, hb - lw);
      const xl = Math.round(cx - cx * e), xr = Math.round(cx + (cw - cx) * e);
      ctx.fillRect(xl, y, xr - xl, lw);
    });
    P.vLines.forEach((ln, i) => {
      const p = clamp((t - ln.t0) / 520);
      if (p <= 0) return;
      const len = Math.round(hb * (expr ? easeOut(p) : smooth(p))), x = clamp(ex[i] - half, 0, cw - lw);
      ctx.fillRect(x, hb - len, lw, len);
    });
    // the traces of the moves: the destination square outlined in the opposite colour, drawn round it as the piece
    // glides; a line from the origin to the piece that, once it has landed, retracts behind it; both then fade
    const poses = { k: pose(P.K, t, expr), r: pose(P.R, t, expr) };
    const rowY = Math.round(hb - cellD / 2 - lw / 2), inset = Math.max(3 * G.dpr, Math.round(cellD * 0.06));
    for (const list of [P.K, P.R]) {
      for (const e of list) {
        if (e.k !== "glide") continue;
        const u = (t - e.t0) / e.dur, after = t - e.t0 - e.dur;
        if (u < 0 || after >= T.trace) continue;
        const a = alpha * (after <= T.hold1 ? 1 : 1 - (after - T.hold1) / (T.trace - T.hold1));
        const head = glideX(e, u), tail = after <= 0 ? e.from : lerp(e.from, e.to, easeOut(clamp(after / T.retract)));
        // the line, in the opposite colour of each square it crosses
        const xa = Math.min(head, tail), xb = Math.max(head, tail);
        for (let i = Math.max(0, Math.floor((xa + 0.5))), last = Math.min(cols - 1, Math.floor(xb + 0.5)); i <= last; i++) {
          const x0 = Math.max(ex[i], Math.round((xa + 0.5) * cellD)), x1 = Math.min(ex[i + 1], Math.round((xb + 0.5) * cellD));
          if (x1 <= x0) continue;
          ctx.globalAlpha = a * 0.9;
          ctx.fillStyle = opposite(i, ROWS - 1);
          ctx.fillRect(x0, rowY, x1 - x0, lw);
        }
        // the outline
        const w = ex[e.to + 1] - ex[e.to] - 2 * inset, h = ey[ROWS] - ey[ROWS - 1] - 2 * inset, per = 2 * (w + h), p = smooth(clamp(u));
        if (p > 0 && w > 0) {
          ctx.globalAlpha = a * 0.95;
          ctx.strokeStyle = opposite(e.to, ROWS - 1);
          ctx.lineWidth = lw;
          ctx.setLineDash([p * per, per]);
          ctx.strokeRect(ex[e.to] + inset + lw / 2, ey[ROWS - 1] + inset + lw / 2, w - lw, h - lw);
          ctx.setLineDash([]);
        }
      }
    }
    ctx.globalAlpha = alpha;
    // the pieces' soft shadows on the board: they grow a little as a piece glides; the rook's arc lifts it clear
    for (const id in poses) {
      const q = poses[id];
      if (!q) continue;
      const gx = (q.x + 0.5) * cellD, gy = hb - 0.1 * cellD, rx = cellD * 0.36 * q.sh, ry = cellD * 0.085 * q.sh;
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
      g.addColorStop(0, "rgba(0,0,0,0.42)");
      g.addColorStop(0.55, "rgba(0,0,0,0.2)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.save();
      ctx.translate(gx, gy);
      ctx.scale(1, ry / rx);
      ctx.globalAlpha = alpha * q.shA;
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.globalAlpha = alpha;
    // the foot's sweep: one thin bright line along the board's foot, out from the castled pair to both edges, as fast as
    // the title's ripple
    const dt = (t - P.hit) * sc;  // real ms since the pair landed
    if (dt >= 0) {
      const dpr = G.dpr, px = (P.pair + 0.5) * cellD, len = 240 * dpr, v = WAVE_SPEED * dpr, y = hb + Math.max(2 * dpr, Math.round(G.pad * 0.3));
      for (const sgn of [-1, 1]) {
        const lim = sgn < 0 ? 0 : cw, head = px + sgn * Math.min(dt * v, Math.abs(lim - px)), tail = px + sgn * Math.min(Math.max(0, dt * v - len), Math.abs(lim - px));
        if (Math.abs(head - tail) < 1) continue;
        const g = ctx.createLinearGradient(tail, 0, head, 0);
        g.addColorStop(0, "transparent");
        g.addColorStop(0.85, C.ink);
        g.addColorStop(1, C.ink);
        ctx.fillStyle = g;
        ctx.fillRect(Math.round(Math.min(head, tail)), y, Math.max(1, Math.round(Math.abs(head - tail))), lw);
      }
    }
    // the pieces
    const cell = G.cellC;
    for (const id in els) {
      const q = poses[id], el = els[id];
      if (!q) { el.style.opacity = "0"; continue; }
      el.style.opacity = (alpha * q.alpha).toFixed(3);
      el.style.transform = `translate(${(q.x * cell).toFixed(2)}px, ${(-q.up * cell).toFixed(2)}px) scale(${q.s.toFixed(4)})`;
      show(id === "k" ? "king" : "rook", String(fileOf(q.x)));
    }
  }

  // a run's timeline: the lines and squares' start times, from the click
  function build(cxFrac) {
    const { cols, cw, hb, cellD } = G;
    const cx = clamp(cxFrac, 0, 1) * cw;
    const maxD = Math.max(cx, cw - cx, 1);
    const dmax = Math.hypot(maxD, hb * 0.8) || 1;
    const fillT = [], order = [];
    for (let r = 0; r < ROWS; r++) {
      for (let i = 0; i < cols; i++) {
        const dist = Math.hypot((i + 0.5) * cellD - cx, (hb - (r + 0.5) * cellD) * 0.8);
        const t0 = T.fillAt + (dist / dmax) * T.fillSpread;
        order.push({ i, r, t0 });
        fillT[r * cols + i] = t0;
      }
    }
    order.sort((a, b) => a.t0 - b.t0);
    const P = plan(G, cxFrac, (file) => fillT[(ROWS - 1) * cols + file]);
    P.order = order;
    P.hLines = Array.from({ length: ROWS + 1 }, (_, k) => ({ t0: k * 80 }));
    P.vLines = Array.from({ length: cols + 1 }, (_, i) => ({ t0: 260 + (Math.abs(G.ex[i] - cx) / maxD) * 420 }));
    return { P, cx };
  }

  const phase = (P, t) => (t < P.tFill ? "drawing" : t < P.tCast ? "filling" : t < P.tDone ? "castling" : "done");

  // ── the loop ──
  function frame(now) {
    raf = 0;
    if (stopped) return;
    const mo = motion(), expr = mo === "expressive";
    flashes = flashes.filter((f) => now - f.t0 < 600);
    if (erase) {
      const e = (now - erase.start) / ERASE;
      if (e < 1) paint(erase.P, erase.t, 1 - e * e, erase.expr, erase.cx, now, erase.sc);
      else { erase = null; clear(); begin(queued); queued = null; }
    }
    if (run && !erase) {
      let t = run.finished ? run.P.end : (now - run.start) / run.scale;
      if (mo === "off" && !run.finished) { run.finished = true; t = run.P.end; }
      if (t >= run.P.end) { run.finished = true; t = run.P.end; }
      if (!run.hit && t >= run.P.hit && mo !== "off") {
        run.hit = true;
        if (hooks.onHit) hooks.onHit(stage.getBoundingClientRect().left + (run.P.pair + 0.5) * G.cellC);
      }
      run.t = t;
      show("state", run.finished && mo === "off" ? "done" : phase(run.P, t));
      paint(run.P, t, 1, expr, run.cx, now, run.scale);
    }
    if (erase || (run && !run.finished) || flashes.length) raf = requestAnimationFrame(frame);
  }
  const kick = () => { if (!raf && !stopped) raf = requestAnimationFrame(frame); };

  function clear() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    for (const k in els) els[k].style.opacity = "0";
    run = null;
    show("state", "idle"); show("king", ""); show("rook", "");
  }

  function begin(x) {
    if (!layout()) return;
    if (!C) colours();
    const rect = stage.getBoundingClientRect();
    const cxFrac = clamp((x - rect.left) / Math.max(1, G.W));
    const { P, cx } = build(cxFrac);
    const mo = motion();
    run = { P, cx, cxFrac, start: performance.now(), scale: mo === "calm" ? CALM : 1, finished: false, hit: false, t: 0 };
    lastSq = "";
    if (mo === "off") { run.finished = true; run.hit = true; }
    kick();
  }

  function play(x) {
    if (stopped) return;
    if (hooks.onReset) hooks.onReset();
    if (erase) { queued = x; return; }  // already clearing: the newest click wins
    if (run && run.t > 0 && motion() !== "off") {  // something on show: clear it quickly, then play from here
      erase = { P: run.P, t: run.t, cx: run.cx, sc: run.scale, expr: motion() === "expressive", start: performance.now() };
      queued = x;
      run = null;
      show("state", "idle");
      kick();
    }
    else { run = null; begin(x); }
  }

  function hover(x, y) {
    if (stopped || !run || erase || !G || motion() === "off" || !(run.finished || run.t >= run.P.tFill + T.fillSpread + T.fillDur)) return;
    const rect = stage.getBoundingClientRect(), i = Math.floor(((x - rect.left) / G.W) * G.cols), r = Math.floor((y - rect.top) / G.cellC);
    if (i < 0 || i >= G.cols || r < 0 || r >= ROWS) { lastSq = ""; return; }
    const key = i + "," + r;
    if (key === lastSq) return;
    lastSq = key;
    flashes.push({ i, r, t0: performance.now() });
    kick();
  }

  // ── following the page: size, fonts, theme ──
  let rz = 0;
  const relayout = () => {
    if (stopped || !run) return;
    cancelAnimationFrame(rz);
    rz = requestAnimationFrame(() => {
      if (!run || !layout()) return;
      const was = run;
      const { P, cx } = build(was.cxFrac);
      run = { ...was, P, cx };
      kick();
    });
  };
  const retheme = () => { C = null; if (run) { colours(); kick(); } };
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const mo = new MutationObserver(retheme);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  dark.addEventListener("change", retheme);
  addEventListener("resize", relayout);
  document.fonts?.ready.then(relayout);

  return {
    play, hover,
    leave() { lastSq = ""; },
    stop() {
      stopped = true;
      cancelAnimationFrame(raf);
      cancelAnimationFrame(rz);
      removeEventListener("resize", relayout);
      dark.removeEventListener("change", retheme);
      mo.disconnect();
    },
  };
}
