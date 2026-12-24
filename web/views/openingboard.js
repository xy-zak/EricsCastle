// The title page's board (home.js): four ranks of a chessboard, centred, as wide as the title and standing on it; on
// them the opening of a famous game (homegames.js), from White's side or Black's, picked at random. A play (the click
// on the page, or on the name in the top bar) goes: the grid is plotted in from the click's x (lines racing out to the
// board's edges, the verticals shooting up), the squares colour in as a ripple from the click, the files and ranks
// marked. That side's pieces appear on their starting squares as those fill, then hop, one move after another in the
// order the game left them, to where the opening put them: a piece that went further than these four ranks hops off
// the top, a taken one fades where it stood, and the other side's pieces that came this far drop in from above. Each
// landing outlines its square for a moment. When the last piece lands, a thin line sweeps along the board's foot from
// its middle to both ends and home.js ripples the title's letters from there, and shows the info button (onShow).
// The finished board stays as the page's resting picture. Pointing at a square afterwards inverts it for a moment.
// Over the four ranks the board goes on for a row and a half, fading out, so it reads as half a board, not a cut one.
//
//   const b = board(stage, { onHit, onReset, onShow })   stage: the empty .hm element, the first child of .hero
//   b.play(clientX)      play from this x (a second click mid-way, or once finished: it clears quickly first)
//   b.hover(x, y)        the pointer is at this point (client coordinates); b.leave() it left the page
//   b.stop()             leaving the title page: the frame, the listeners and the observer end
//   onHit(clientX)       the last piece has landed (the title ripples out from clientX);  onReset()  a new play clears
//   onShow(info)         the board is done, or was laid out again once done: { game, side, fen, sans, slot }, slot
//                        the room beside the board's bottom rank, at its right, for the info button, as
//                        { left, top, width, height } in px from the hero's corner
//
// The picture is one canvas drawn from a pure function of the timeline's time (paint, below: lines, fills,
// coordinates, outlines, shadows, the foot's sweep); the pieces are DOM elements (the board's own sprite) moved by
// transform from the same timeline. One requestAnimationFrame loop runs only while something moves. The stage shows
// its phase as data-state (idle, drawing, filling, hopping, done), the game, side and position as data-game, data-side
// and data-fen; each piece is a .hm-p with data-code and data-sq (the square it ends on, "" for a piece that leaves).
// The stage is the board itself: the script sizes it and centres it in the hero.
//
// Motion: "expressive" lifts a piece in an arc as it hops and eases each square in with a slight scale; "calm" is the
// same sequence, plainly eased, shorter, nothing lifted or scaled; "off" shows the finished board at once. Nothing
// bounces, squashes, overshoots (the squares' fill apart) or tilts.
import { motion } from "../ui.js";
import { clamp } from "../format.js";
import { pieceSVG } from "../board/board.js";
import { pick, replay } from "./homegames.js";

export const WAVE_SPEED = 1.5;  // px per ms: how fast the foot's line and the title's ripple travel out from the board

const ROWS = 4;
const FILES = 8;
const CELL = [24, 150];   // the squares' size, px, at least and at most
const SIDE = 44;          // px kept free beside the board on each side (the info button's room at its right)
const GAP = 0.15;         // the board's foot over the title, in the title's font size
const TOP = 12;           // the board's top clear of the top bar, px (the top row is a whole, crisp row)
const LINE = 1.25;        // the grid's hairline, CSS px
const FADE = 1.5;         // squares of board above the four ranks, fading out: the board goes on, it isn't cut off
const FADE_FROM = 0.2;    // how much the fade has taken away just over the top rank (the four ranks themselves are whole)
const ERASE = 320;        // ms to clear a board that is replayed
const CALM = 0.75;        // calm's time scale

// the timeline, in ms as expressive plays it (calm plays it in CALM of the time: run.scale)
const T = {
  fillAt: 1050, fillSpread: 620, fillDur: 380,
  revealLag: 50, reveal: 300,           // a piece shows on its square from this long after the square starts to fill
  moveAt: 1750,                         // the earliest a piece hops (and the phase says hopping)
  cadence: 140,                         // between one move's hops and the next's
  hop: 330, hopPer: 70,                 // a hop of d squares (as the crow flies) takes hop + hopPer·d
  off: 1.4,                             // squares above the board a piece leaves to or drops in from
  out: 380,                             // a taken piece fades
  hold1: 80, trace: 320,                // a landing's outline stays, then fades over trace
  done: 700,                            // from the last landing until the phase says done
};

const easeOut = (x) => 1 - (1 - x) ** 3;
const smooth = (x) => x * x * (3 - 2 * x);
const cubic = (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);  // a hop's way: ease in and out
const back = (x) => 1 + 2.2 * (x - 1) ** 3 + 1.2 * (x - 1) ** 2;  // the squares' fill: a little overshoot
const lerp = (a, b, t) => a + (b - a) * t;

// a square's column and row on the board (row 0 the top), or null when it isn't on this side's four ranks. From
// White's side a1 is bottom-left; from Black's, h8 is.
function cellOf(sq, side) {
  if (!sq) return null;
  const f = sq.charCodeAt(0) - 97, rank = +sq[1];
  if (side === "w" ? rank > ROWS : rank <= 8 - ROWS) return null;
  return side === "w" ? { i: f, r: ROWS - rank } : { i: 7 - f, r: rank - (9 - ROWS) };
}
const colOf = (sq, side) => (side === "w" ? sq.charCodeAt(0) - 97 : 104 - sq.charCodeAt(0));

// ── the choreography: for every piece that is on these four ranks at the start or the end, its events.
//    fillAt(i, r): when that square starts to fill ──
function plan(G, pk, R, fillAt) {
  const { side } = pk;
  const at = (sq) => cellOf(sq, side);
  const list = [], acts = [];
  R.pieces.forEach((p, idx) => {
    const h = at(p.home), a = at(p.at);
    if (!h && !a) return;
    const pc = { idx, code: p.code, sq: a ? p.at : "", ev: [] };
    let inEnd = 0;
    if (h) {
      const t0 = fillAt(h.i, h.r) + T.revealLag;
      pc.ev.push({ k: "in", t0, dur: T.reveal, i: h.i, r: h.r });
      inEnd = t0 + T.reveal;
    }
    let act = null;
    if (h && a && p.home !== p.at) act = { k: "hop", key: p.last, from: h, to: a };
    else if (h && !a && p.gone) act = { k: "out", key: p.gone, from: h };
    else if (h && !a) act = { k: "exit", key: p.last, from: h, to: { i: colOf(p.at, side), r: -T.off } };
    else if (!h && a) act = { k: "drop", key: p.last, from: { i: a.i, r: -T.off }, to: a };
    if (act) {
      act.ready = inEnd ? inEnd + 60 : 0;
      act.pc = pc;
      if (act.k === "out") act.dur = T.out;
      else {
        const d = Math.hypot(act.to.i - act.from.i, act.to.r - act.from.r);
        act.dur = T.hop + T.hopPer * d;
        act.lift = Math.min(0.9, 0.28 + 0.14 * d);
      }
      acts.push(act);
    }
    list.push(pc);
  });
  // one move after another, in the order the game left them; the pieces of one move (castling) start and land together
  const keys = [...new Set(acts.map((x) => x.key))].sort((a, b) => a - b);
  for (const x of acts) x.t0 = Math.max(T.moveAt + keys.indexOf(x.key) * T.cadence, x.ready);
  const together = () => {
    for (const k of keys) {
      const g = acts.filter((x) => x.key === k && x.k !== "out");
      const t0 = Math.max(...g.map((x) => x.t0)), dur = Math.max(...g.map((x) => x.dur));
      for (const x of g) { x.t0 = t0; x.dur = dur; }
    }
  };
  together();
  // nothing lands on a square before the piece starting there has left it (a piece's last move can come after the
  // move that took its square)
  for (let pass = 0; pass < 8; pass++) {
    let late = false;
    for (const A of acts) {
      if (!A.to || A.k === "exit") continue;
      for (const B of acts) {
        if (B === A || B.from.i !== A.to.i || B.from.r !== A.to.r || B.k === "drop") continue;
        if (A.t0 < B.t0 + 120) { A.t0 = B.t0 + 120; late = true; }
      }
    }
    if (!late) break;
    together();
  }
  let hit = T.moveAt;
  for (const x of acts) {
    const e = { k: x.k, t0: x.t0, dur: x.dur };
    if (x.k === "out") Object.assign(e, { i: x.from.i, r: x.from.r });
    else Object.assign(e, { x0: x.from.i, y0: x.from.r, x1: x.to.i, y1: x.to.r, lift: x.lift });
    x.pc.ev.push(e);
    hit = Math.max(hit, x.t0 + x.dur);
  }
  const mid = FILES / 2;  // the board's middle, in columns: the sweep and the title's ripple start there
  const sweep = G.W / 2 / WAVE_SPEED;  // ms for the foot's line to reach the board's ends
  return { list, hit, mid, tFill: T.fillAt, tHop: T.moveAt, tDone: hit + T.done, end: hit + Math.max(700, sweep + 160) };
}

// a piece's pose at time t: x, y (columns and rows, 0 at the top left), up (squares), s (scale), alpha, its shadow's
// size sh and strength shA, and air (it is mid-hop)
function pose(ev, t, expr) {
  if (!ev.length || t < ev[0].t0) return null;
  let e = ev[0];
  for (const x of ev) { if (x.t0 <= t) e = x; else break; }
  const u = clamp((t - e.t0) / e.dur);
  if (e.k === "in") {  // shows on its square: opacity, and a slight scale in
    const a = easeOut(u);
    return { x: e.i, y: e.r, up: 0, s: expr ? 0.94 + 0.06 * a : 1, alpha: a, sh: 1, shA: a, air: false };
  }
  if (e.k === "out") {  // taken: fades where it stood
    const a = 1 - smooth(u);
    return { x: e.i, y: e.r, up: 0, s: expr ? 0.86 + 0.14 * a : 1, alpha: a, sh: 1, shA: a, air: false };
  }
  const g = cubic(u), b = 4 * g * (1 - g);  // b: 0 to 1 to 0, once, highest halfway
  const alpha = e.k === "drop" ? clamp(u / 0.35) : e.k === "exit" ? 1 - clamp((u - 0.55) / 0.45) : 1;
  return {
    x: lerp(e.x0, e.x1, g), y: lerp(e.y0, e.y1, g), up: expr ? e.lift * b : 0, s: expr ? 1 + 0.05 * b : 1, alpha,
    sh: expr ? 1 - 0.3 * b : 1, shA: alpha * (expr ? 1 - 0.55 * b : 1), air: u > 0 && u < 1,
  };
}

export function board(stage, hooks = {}) {
  stage.innerHTML = `<canvas class="hm-c"></canvas>`;
  const cv = stage.querySelector(".hm-c"), ctx = cv.getContext("2d");
  let G = null;          // the geometry (layout)
  let C = null;          // the colours and the coordinates' font, resolved
  let run = null;        // the timeline on show: { P, pick, R, els, start, scale, cxFrac, cx, finished, hit, shown, t }
  let erase = null;      // a board on its way out: { P, els, t, cx, start }
  let queued = null;     // clientX of the play that follows the erase
  let flashes = [];      // hovered squares: { i, r, t0 }
  let lastSq = "";
  let lastGame = "";     // the game shown last: the next play picks another
  let raf = 0, stopped = false;
  let shown = { state: "" };

  const show = (what, v) => { if (shown[what] !== v) { shown[what] = v; stage.dataset[what] = v; } };
  show("state", "idle");

  // a CSS colour (var(...) with light-dark inside) as the browser resolves it right now
  const colour = (v) => { stage.style.color = v; const c = getComputedStyle(stage).color; stage.style.color = ""; return c; };
  const colours = () => { C = { black: colour("var(--hm-black)"), white: colour("var(--hm-white)"), ink: colour("var(--ink)"), font: getComputedStyle(stage).fontFamily }; };

  // ── the geometry: measured from the title; the squares square and whole device pixels, the board centred ──
  function layout() {
    const hero = stage.parentNode, title = hero?.querySelector(".title");
    if (!title) return null;
    const hr = hero.getBoundingClientRect(), tr = title.getBoundingClientRect();
    const HW = hero.clientWidth, dpr = window.devicePixelRatio || 1;
    const fs = parseFloat(getComputedStyle(title).fontSize) || 100;
    const gap = Math.max(8, Math.round(GAP * fs));
    const titleTop = tr.top - hr.top;
    const avail = titleTop - gap - TOP;
    // as wide as the title (the two one block), no taller than the room over it with the fade, and leaving room at the sides
    const cellD = Math.max(1, Math.round(dpr * clamp(Math.min(avail / (ROWS + FADE), tr.width / FILES, (HW - 2 * SIDE) / FILES), CELL[0], CELL[1])));
    const cw = cellD * FILES, W = cw / dpr, left = Math.round((HW * dpr - cw) / 2) / dpr;
    const ex = Array.from({ length: FILES + 1 }, (_, i) => i * cellD);
    const ey = Array.from({ length: ROWS + 1 }, (_, j) => j * cellD);
    const hb = ey[ROWS], pad = Math.round(gap * dpr), top = titleTop - (hb + pad) / dpr;
    const gh = Math.round(Math.min(FADE * cellD, Math.max(0, (top - TOP) * dpr)));  // the fade over the board, clear of the hero's top
    const ch = gh + hb + pad;
    G = { W, HW, left, dpr, cols: FILES, cw, cellD, cellC: cellD / dpr, ex, ey, hb, pad, gh, gr: Math.ceil(gh / cellD), ch, lw: Math.max(1, Math.round(LINE * dpr)), top };
    stage.style.left = left + "px";
    stage.style.width = W + "px";
    stage.style.top = G.top + "px";
    stage.style.height = (hb + pad) / dpr + "px";
    cv.width = cw; cv.height = ch;
    cv.style.height = ch / dpr + "px";
    cv.style.marginTop = -gh / dpr + "px";  // the canvas reaches up over the stage for the fade
    if (run) size(run.els);
    return G;
  }
  const size = (els) => { for (const el of els.values()) el.style.width = el.style.height = G.cellC + "px"; };

  // ── painting: everything from (plan, time) ──
  function paint(P, els, t, alpha, expr, cx, now, sc) {
    const { cols, cw, ex, ey, hb, ch, cellD, lw, gh } = G;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ctx.setTransform(1, 0, 0, 1, 0, gh);  // y 0: the top rank's top edge; the fade's rows are above it, at negative r
    ctx.globalAlpha = alpha;
    const Y = (r) => r * cellD;
    const dark = (i, r) => (i + (ROWS - 1 - r)) % 2 === 0;  // the bottom-left square of the board is dark
    const opposite = (i, r) => (dark(i, r) ? C.white : C.black);
    const filled = (sq) => clamp((t - sq.t0) / T.fillDur);
    // squares: a ripple out from the click, each growing from its centre
    for (const sq of P.order) {
      const p = filled(sq);
      if (p <= 0) continue;
      const s = expr ? back(p) : easeOut(p), i = sq.i, r = sq.r;
      const mx = (ex[i] + ex[i + 1]) / 2, my = (Y(r) + Y(r + 1)) / 2;
      const x0 = Math.max(0, Math.round(lerp(mx, ex[i], s))), x1 = Math.min(cw, Math.round(lerp(mx, ex[i + 1], s)));  // a square's overshoot stays on the board
      const y0 = Math.max(-gh, Math.round(lerp(my, Y(r), s))), y1 = Math.min(hb, Math.round(lerp(my, Y(r + 1), s)));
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
    // the files along the bottom rank and the ranks up the first file, small, in the square's opposite colour
    const fpx = Math.round(Math.max(9 * G.dpr, cellD * 0.13)), inset = Math.max(3 * G.dpr, Math.round(cellD * 0.06));
    ctx.font = `600 ${fpx}px ${C.font}`;
    const files = P.side === "w" ? "abcdefgh" : "hgfedcba";
    for (const sq of P.order) {
      if (sq.r < 0 || (sq.r !== ROWS - 1 && sq.i !== 0)) continue;
      const p = filled(sq);
      if (p <= 0.4) continue;
      ctx.globalAlpha = alpha * 0.85 * (p - 0.4) / 0.6;
      ctx.fillStyle = opposite(sq.i, sq.r);
      if (sq.r === ROWS - 1) {
        ctx.textAlign = "right"; ctx.textBaseline = "alphabetic";
        ctx.fillText(files[sq.i], ex[sq.i + 1] - inset, ey[ROWS] - inset);
      }
      if (sq.i === 0) {
        ctx.textAlign = "left"; ctx.textBaseline = "top";
        ctx.fillText(String(P.side === "w" ? ROWS - sq.r : 9 - ROWS + sq.r), ex[sq.i] + inset, ey[sq.r] + inset);
      }
    }
    ctx.globalAlpha = alpha;
    // the grid: hairlines plotted from the click, the bottom one first, the verticals shooting up into the fade. The top
    // rank's top line and the two outer verticals are part of it: the four ranks are a whole, crisp half-board
    ctx.fillStyle = C.ink;
    const half = Math.floor(lw / 2);
    P.hLines.forEach((ln, k) => {
      const p = clamp((t - ln.t0) / 520);
      if (p <= 0 || Y(ROWS - k) < -gh) return;
      const e = expr ? easeOut(p) : smooth(p), y = clamp(Y(ROWS - k) - half, -gh, hb - lw);
      const xl = Math.round(cx - cx * e), xr = Math.round(cx + (cw - cx) * e);
      ctx.fillRect(xl, y, xr - xl, lw);
    });
    P.vLines.forEach((ln, i) => {
      const p = clamp((t - ln.t0) / 520);
      if (p <= 0) return;
      const len = Math.round((hb + gh) * (expr ? easeOut(p) : smooth(p))), x = clamp(ex[i] - half, 0, cw - lw);
      ctx.fillRect(x, hb - len, lw, len);
    });
    // the fade: the rows over the board thin out to nothing toward the top
    if (gh > 0) {
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "destination-out";
      const g = ctx.createLinearGradient(0, -gh, 0, 0);
      for (let k = 0; k <= 6; k++) {  // eased: gone at the top, thinning slowly at first
        const u = k / 6;
        g.addColorStop(u, `rgba(0,0,0,${(FADE_FROM + (1 - FADE_FROM) * (1 - u) ** 1.6).toFixed(3)})`);
      }
      ctx.fillStyle = g;
      ctx.fillRect(0, -gh, cw, gh);
      ctx.restore();
    }
    ctx.globalAlpha = alpha;
    // a landing: its square outlined in the opposite colour, drawn round it as the piece hops, then faded
    for (const pc of P.list) {
      for (const e of pc.ev) {
        if (e.k !== "hop" && e.k !== "drop") continue;
        const u = (t - e.t0) / e.dur, after = t - e.t0 - e.dur;
        if (u < 0 || after >= T.trace) continue;
        const a = alpha * (after <= T.hold1 ? 1 : 1 - (after - T.hold1) / (T.trace - T.hold1));
        const i = e.x1, r = e.y1;
        const w = ex[i + 1] - ex[i] - 2 * inset, h = ey[r + 1] - ey[r] - 2 * inset, per = 2 * (w + h), p = smooth(clamp(u));
        if (p > 0 && w > 0) {
          ctx.globalAlpha = a * 0.95;
          ctx.strokeStyle = opposite(i, r);
          ctx.lineWidth = lw;
          ctx.setLineDash([p * per, per]);
          ctx.strokeRect(ex[i] + inset + lw / 2, ey[r] + inset + lw / 2, w - lw, h - lw);
          ctx.setLineDash([]);
        }
      }
    }
    ctx.globalAlpha = alpha;
    // the pieces' soft shadows on the board: they shrink and lighten as a piece rises
    const poses = P.list.map((pc) => pose(pc.ev, t, expr));
    poses.forEach((q) => {
      if (!q || q.y < -0.5 || q.shA <= 0.01) return;
      const gx = (q.x + 0.5) * cellD, gy = (q.y + 1) * cellD - 0.1 * cellD, rx = cellD * 0.36 * q.sh, ry = cellD * 0.085 * q.sh;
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
    });
    ctx.globalAlpha = alpha;
    // the foot's sweep: one thin bright line along the board's foot, out from its middle to both ends, as fast as the
    // title's ripple
    const dt = (t - P.hit) * sc;  // real ms since the last landing
    if (dt >= 0) {
      const dpr = G.dpr, px = P.mid * cellD, len = 240 * dpr, v = WAVE_SPEED * dpr, y = hb + Math.max(2 * dpr, Math.round(G.pad * 0.3));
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
    // the pieces: the lower rows over the upper, a piece in the air over all
    const cell = G.cellC;
    P.list.forEach((pc, k) => {
      const q = poses[k], el = els.get(pc.idx);
      if (!el) return;
      if (!q) { el.style.opacity = "0"; return; }
      el.style.opacity = (alpha * q.alpha).toFixed(3);
      el.style.zIndex = q.air ? ROWS + 2 : 1 + Math.round(clamp(q.y, 0, ROWS - 1));
      el.style.transform = `translate(${(q.x * cell).toFixed(2)}px, ${((q.y - q.up) * cell).toFixed(2)}px) scale(${q.s.toFixed(4)})`;
    });
  }

  // a run's timeline: the lines and squares' start times, from the click; the board's place, and the plan on it
  function build(cxFrac, pk, R) {
    const { cols, cw, hb, cellD } = G;
    const cx = clamp(cxFrac, 0, 1) * cw;
    const maxD = Math.max(cx, cw - cx, 1);
    const dmax = Math.hypot(maxD, hb * 0.8) || 1;
    const fillT = [], order = [];
    for (let r = -G.gr; r < ROWS; r++) {  // the fade's rows too, the ripple reaching them last
      for (let i = 0; i < cols; i++) {
        const dist = Math.hypot((i + 0.5) * cellD - cx, (hb - (r + 0.5) * cellD) * 0.8);
        const t0 = T.fillAt + (dist / dmax) * T.fillSpread;
        order.push({ i, r, t0 });
        if (r >= 0) fillT[r * cols + i] = t0;
      }
    }
    order.sort((a, b) => a.t0 - b.t0);
    const P = plan(G, pk, R, (i, r) => fillT[r * cols + i]);
    Object.assign(P, { side: pk.side, order });
    P.hLines = Array.from({ length: ROWS + 1 + G.gr }, (_, k) => ({ t0: k * 80 }));
    P.vLines = Array.from({ length: cols + 1 }, (_, i) => ({ t0: 260 + (Math.abs(G.ex[i] - cx) / maxD) * 420 }));
    return { P, cx };
  }

  // the pieces of a run, as elements on the stage (made once per play; a new layout moves them)
  function mount(P) {
    const els = new Map();
    for (const pc of P.list) {
      const el = document.createElement("div");
      el.className = "hm-p";
      el.dataset.code = pc.code;
      el.dataset.sq = pc.sq;
      el.innerHTML = pieceSVG(pc.code, "", true);
      stage.appendChild(el);
      els.set(pc.idx, el);
    }
    size(els);
    return els;
  }
  const unmount = (els) => { for (const el of els.values()) el.remove(); };

  const phase = (P, t) => (t < P.tFill ? "drawing" : t < P.tHop ? "filling" : t < P.tDone ? "hopping" : "done");

  // the info button's room: beside the board's bottom rank, at its right, as wide as a square or the room there
  const slot = () => ({ left: G.left + G.W, top: G.top + G.ey[ROWS - 1] / G.dpr, width: Math.min(G.cellC, (G.HW - G.W) / 2), height: G.cellC });
  const tell = () => {
    if (!run || !hooks.onShow) return;
    hooks.onShow({ game: run.pick.game, side: run.pick.side, fen: run.R.fen, sans: run.R.sans, slot: slot() });
  };

  // ── the loop ──
  function frame(now) {
    raf = 0;
    if (stopped) return;
    const mo = motion(), expr = mo === "expressive";
    flashes = flashes.filter((f) => now - f.t0 < 600);
    if (erase) {
      const e = (now - erase.start) / ERASE;
      if (e < 1) paint(erase.P, erase.els, erase.t, 1 - e * e, erase.expr, erase.cx, now, erase.sc);
      else { unmount(erase.els); erase = null; clear(); begin(queued); queued = null; }
    }
    if (run && !erase) {
      let t = run.finished ? run.P.end : (now - run.start) / run.scale;
      if (mo === "off" && !run.finished) { run.finished = true; t = run.P.end; }
      if (t >= run.P.end) { run.finished = true; t = run.P.end; }
      if (!run.hit && t >= run.P.hit && mo !== "off") {
        run.hit = true;
        if (hooks.onHit) hooks.onHit(stage.getBoundingClientRect().left + run.P.mid * G.cellC);
      }
      run.t = t;
      const ph = run.finished && mo === "off" ? "done" : phase(run.P, t);
      show("state", ph);
      paint(run.P, run.els, t, 1, expr, run.cx, now, run.scale);
      if (ph === "done" && !run.shown) { run.shown = true; tell(); }
    }
    if (erase || (run && !run.finished) || flashes.length) raf = requestAnimationFrame(frame);
  }
  const kick = () => { if (!raf && !stopped) raf = requestAnimationFrame(frame); };

  function clear() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    if (run) unmount(run.els);
    run = null;
    show("state", "idle"); show("game", ""); show("side", ""); show("fen", "");
  }

  function begin(x) {
    if (!layout()) return;
    if (!C) colours();
    const rect = stage.getBoundingClientRect();
    const cxFrac = clamp((x - rect.left) / Math.max(1, G.W));
    const pk = pick(lastGame), R = replay(pk.game);
    lastGame = pk.game.id;
    const { P, cx } = build(cxFrac, pk, R);
    const mo = motion();
    run = { P, pick: pk, R, els: mount(P), cx, cxFrac, start: performance.now(), scale: mo === "calm" ? CALM : 1, finished: false, hit: false, shown: false, t: 0 };
    show("game", pk.game.id); show("side", pk.side); show("fen", R.fen);
    lastSq = "";
    if (mo === "off") { run.finished = true; run.hit = true; }
    kick();
  }

  function play(x) {
    if (stopped) return;
    if (hooks.onReset) hooks.onReset();
    if (erase) { queued = x; return; }  // already clearing: the newest click wins
    if (run && run.t > 0 && motion() !== "off") {  // something on show: clear it quickly, then play from here
      erase = { P: run.P, els: run.els, t: run.t, cx: run.cx, sc: run.scale, expr: motion() === "expressive", start: performance.now() };
      queued = x;
      run = null;
      show("state", "idle");
      kick();
    }
    else { clear(); begin(x); }
  }

  function hover(x, y) {
    if (stopped || !run || erase || !G || motion() === "off" || !(run.finished || run.t >= run.P.tFill + T.fillSpread + T.fillDur)) return;
    const rect = stage.getBoundingClientRect(), i = Math.floor((x - rect.left) / G.cellC), r = Math.floor((y - rect.top) / G.cellC);
    if (i < 0 || i >= FILES || r < 0 || r >= ROWS) { lastSq = ""; return; }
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
      if (!run || erase || !layout()) return;
      const { P, cx } = build(run.cxFrac, run.pick, run.R);
      run = { ...run, P, cx };
      if (run.shown) tell();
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
