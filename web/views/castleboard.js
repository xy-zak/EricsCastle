// The title page's board (home.js): the bottom half of a chessboard, as wide as the window, standing on the title. A
// click on the page plays it: the grid is plotted in from the click's x (lines racing out to both edges, the verticals
// shooting up), the squares colour in as a ripple from the click (dark ones black, light ones white), then a white king
// and rook drop in at the two sides, hop to meet, and castle: the king hops two squares, the rook leaps over it. The
// castled pair flashes and a pulse runs along the board's foot into the title (home.js ripples the letters from the
// same x). The finished board stays as the page's resting picture. Pointing at a square afterwards inverts it for a
// moment.
//
//   const b = board(stage, { onHit, onReset })   stage: the empty .hm element, the first child of .hero
//   b.play(clientX)      play from this x (a second click mid-way, or once finished: it clears quickly first)
//   b.hover(x, y)        the pointer is at this point (client coordinates); b.leave() it left the page
//   b.stop()             leaving the title page: the frame, the listeners and the observer end
//   onHit(clientX)       the rook has landed (the title ripples out from clientX);  onReset()  a new play clears
//
// The picture is one canvas drawn from a pure function of the timeline's time (paint, below: lines, fills, flashes,
// shadows, dust, the pulse); the two pieces are DOM elements (the board's own sprite) moved by transform from the same
// timeline. One requestAnimationFrame loop runs only while something moves. The stage shows its phase as
// data-state (idle, drawing, filling, castling, done) and the pieces' squares as data-king and data-rook (files, 0 at the
// left); the pieces are .hm-k and .hm-r.
//
// Motion: "expressive" overshoots and squashes; "calm" is the same sequence, plainly eased, shorter, no squash;
// "off" shows the finished board at once.
import { motion } from "../ui.js";
import { clamp } from "../format.js";

export const WAVE_SPEED = 1.5;  // px per ms: how fast the pulse and the title's ripple travel out from the castled pair

const SPRITE = new URL("../board/pieces.svg", import.meta.url).href;
const ROWS = 4;
const CELL = [56, 150];   // the squares' target size, px
const GAP = 0.15;         // the board's foot over the title, in the title's font size
const LINE = 1.25;        // the grid's hairline, CSS px
const ERASE = 320;        // ms to clear a board that is replayed
const CALM = 0.75;        // calm's time scale

// the timeline, in ms as expressive plays it (calm plays it in CALM of the time: run.scale)
const T = {
  fillAt: 1050, fillSpread: 620, fillDur: 380,
  pieceAt: 1750, drop: 440,
  king: 400, gap: 70, leap1: 420, leap2: 500, castleK: 560, castleR: 720, castleLag: 300, beat: 150,
  linger: 1150,   // after the rook lands, until the picture is still
  done: 650,      // … until the phase says done
};

const easeOut = (x) => 1 - (1 - x) ** 3;
const smooth = (x) => x * x * (3 - 2 * x);
const back = (x) => 1 + 2.2 * (x - 1) ** 3 + 1.2 * (x - 1) ** 2;  // a little overshoot
const lerp = (a, b, t) => a + (b - a) * t;

const piece = (code) => `<svg class="pc-svg pc-w" viewBox="-2 -3 104 104" aria-hidden="true"><use href="${SPRITE}#${code}" width="100" height="100"/></svg>`;

// ── the choreography: where each piece is, as a list of events per piece. files are board files (0 at the left) ──
function plan(G, cxFrac) {
  const n = G.cols;
  const d = cxFrac < 0.5 ? 1 : -1;  // the king starts on the side of the click, walking toward the rook
  const edge = Math.abs(cxFrac - 0.5) > 0.25 ? 1 : 0;  // a click far to a side shifts the castled pair toward it
  const F = (u) => (d > 0 ? u : n - 1 - u);  // u: squares from the king's edge
  const kP = Math.max(1, n / 2 - 2 - edge);  // the king's square before castling; the rook's is three on (rP)
  const kHops = Math.min(kP, 4), kStart = kP - kHops;
  const rP = kP + 3, rd = Math.min(n - 1 - rP, 5), rStart = rP + rd;
  const K = [], R = [];
  const drop = (a, at, u) => a.push({ k: "drop", t0: at, dur: T.drop, from: F(u), to: F(u), h: 3 });
  const hop = (a, at, u0, u1, dur, h) => a.push({ k: "hop", t0: at, dur, from: F(u0), to: F(u1), h });
  drop(K, T.pieceAt, kStart);
  drop(R, T.pieceAt + 140, rStart);
  let t = T.pieceAt + T.drop + 120;
  for (let u = kStart; u < kP; u++) { hop(K, t, u, u + 1, T.king, 0.5); t += T.king + T.gap; }
  const kEnd = t - T.gap;
  t = T.pieceAt + 140 + T.drop + 260;
  for (let u = rStart, left = rd; left > 0; ) {
    const s = Math.min(2, left);
    hop(R, t, u, u - s, s === 2 ? T.leap2 : T.leap1, s === 2 ? 0.8 : 0.5);
    t += (s === 2 ? T.leap2 : T.leap1) + T.gap;
    u -= s; left -= s;
  }
  const rEnd = t - T.gap;
  const tc = Math.max(kEnd, rEnd) + T.beat;  // the castling: the king two squares, then the rook over it
  hop(K, tc, kP, kP + 2, T.castleK, 0.85);
  hop(R, tc + T.castleLag, rP, kP + 1, T.castleR, 1.45);
  const hit = tc + T.castleLag + T.castleR * 0.8;  // the rook's landing
  // landings: where and when (a ring and a flash on the square)
  const lands = [];
  for (const [list, who] of [[K, "k"], [R, "r"]]) {
    for (const e of list) lands.push({ t: e.t0 + e.dur * (e.k === "drop" ? 0.72 : 0.8), file: e.to, who, big: e.k === "hop" && e.h > 1 });
  }
  // the squares' fill: a ripple from the click (distance from the click, along the board's foot)
  return {
    n, d, K, R, hit, lands, kFile: F(kP + 2), rFile: F(kP + 1), pair: F(kP + 1.5),
    tFill: T.fillAt, tCast: T.pieceAt, tDone: hit + T.done, end: hit + T.linger,
  };
}

function pose(ev, t, expr) {
  if (!ev.length || t < ev[0].t0) return null;
  let e = ev[0];
  for (const x of ev) { if (x.t0 <= t) e = x; else break; }
  const u = clamp((t - e.t0) / e.dur), drop = e.k === "drop";
  const a0 = drop ? 0 : 0.18, a1 = drop ? 0.72 : 0.8;
  let x = e.from, up = 0, sy = 1, rot = 0;
  if (u < a0) {  // crouch
    sy = 1 - 0.18 * easeOut(u / a0);
  }
  else if (u < a1) {  // in the air
    const s = (u - a0) / (a1 - a0);
    x = expr ? lerp(e.from, e.to, s) : lerp(e.from, e.to, smooth(s));
    up = drop ? e.h * (1 - s * s) : e.h * 4 * s * (1 - s);
    const stretch = 1 + (drop ? 0.14 : 0.16) * Math.cos(Math.PI * s) ** 2;
    sy = drop ? stretch : lerp(0.82, stretch, smooth(Math.min(1, s / 0.15)));
    if (!drop) rot = Math.sign(e.to - e.from) * Math.min(10, 4 * e.h) * Math.sin(Math.PI * s);
  }
  else {  // landed: squash, then back with a wobble
    const v = (u - a1) / (1 - a1);
    x = e.to;
    sy = 1 - 0.24 * (1 - v) * Math.cos(1.15 * Math.PI * v);
  }
  if (!expr) { sy = 1; rot = 0; }
  return { x, up, sy, sx: 1 + (1 - sy) * 0.55, rot, alpha: drop ? clamp((t - e.t0) / 140) : 1 };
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
    const avail = titleTop - gap - 8;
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
    // flashes on squares: a landing, the castled pair, a hovered square
    const flash = (i, r, a) => {
      if (a <= 0.004) return;
      ctx.globalAlpha = alpha * a;
      ctx.fillStyle = opposite(i, r);
      ctx.fillRect(ex[i], ey[r], ex[i + 1] - ex[i], ey[r + 1] - ey[r]);
      ctx.globalAlpha = alpha;
    };
    for (const L of P.lands) {
      const u = (t - L.t) / 380;
      if (u >= 0 && u < 1) flash(L.file, ROWS - 1, 0.28 * (1 - u) ** 2);
    }
    const hu = (t - P.hit) / 760;
    if (hu >= 0 && hu < 1) {
      const a = (1 - hu) ** 1.6;
      flash(P.kFile, ROWS - 1, 0.95 * a);
      flash(P.rFile, ROWS - 1, 0.95 * a);
    }
    for (const f of flashes) {
      const u = (now - f.t0) / 600;
      if (u >= 0 && u < 1) flash(f.i, f.r, (1 - u) ** 1.8);
    }
    // the grid: hairlines plotted from the click, the bottom one first, the verticals shooting up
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
    // the pieces' shadows, dust and the pulse
    const poses = { k: pose(P.K, t, expr), r: pose(P.R, t, expr) };
    for (const id in poses) {
      const q = poses[id];
      if (!q) continue;
      const rise = clamp(q.up / 1.2), gx = (q.x + 0.5) * cellD, gy = hb - 0.1 * cellD;
      ctx.globalAlpha = alpha * q.alpha * 0.36 * (1 - 0.65 * rise);
      ctx.fillStyle = "#000";
      ctx.beginPath();
      ctx.ellipse(gx, gy, cellD * 0.36 * (1 - 0.4 * rise), cellD * 0.075 * (1 - 0.4 * rise), 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = alpha;
    if (expr) {
      for (const L of P.lands) {
        const u = (t - L.t) / 520;
        if (u < 0 || u >= 1) continue;
        const gx = (L.file + 0.5) * cellD, gy = hb - 0.1 * cellD, e = easeOut(u);
        ctx.strokeStyle = opposite(L.file, ROWS - 1);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.globalAlpha = alpha * 0.7 * (1 - u) ** 1.4 * (L.big ? 1.3 : 1);
        ctx.lineWidth = lw * 1.4;
        ctx.beginPath();
        ctx.ellipse(gx, gy, cellD * (0.18 + (L.big ? 0.62 : 0.46) * e), cellD * (0.05 + 0.15 * e), 0, 0, Math.PI * 2);
        ctx.stroke();
        for (const sgn of [-1, 1]) {  // two puffs of dust flying out along the floor
          ctx.beginPath();
          ctx.arc(gx + sgn * cellD * (0.2 + 0.4 * e), gy - cellD * 0.16 * Math.sin(Math.PI * Math.min(1, u * 1.3)), cellD * 0.05 * (1 - u), 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = alpha;
    }
    // the pulse along the board's foot, out from the castled pair, as fast as the title's ripple
    const dt = (t - P.hit) * sc;  // real ms since the rook landed
    if (dt >= 0) {
      const dpr = G.dpr, px = (P.pair + 0.5) * cellD, len = 260 * dpr, v = WAVE_SPEED * dpr;
      const reach = Math.max(px, cw - px) + len, fade = clamp(1 - (dt * v) / (reach + 200 * dpr));
      if (fade > 0.01 && dt * v < reach) {
        const y = hb + Math.max(0, (ch - hb - lw * 2) / 2);
        for (const sgn of [-1, 1]) {
          const head = px + sgn * dt * v, tail = px + sgn * Math.max(0, dt * v - len);
          const g = ctx.createLinearGradient(tail, 0, head, 0);
          g.addColorStop(0, "transparent");
          g.addColorStop(1, C.ink);
          ctx.fillStyle = g;
          ctx.globalAlpha = alpha * fade;
          ctx.fillRect(Math.round(Math.min(head, tail)), Math.round(y), Math.max(0, Math.round(Math.abs(head - tail))), lw * 2);
        }
        ctx.globalAlpha = alpha;
      }
    }
    // the pieces
    const cell = G.cellC;
    for (const id in els) {
      const q = poses[id], el = els[id];
      if (!q) { el.style.opacity = "0"; continue; }
      el.style.opacity = (alpha * q.alpha).toFixed(3);
      el.style.transform = `translate(${(q.x * cell).toFixed(2)}px, ${(-q.up * cell).toFixed(2)}px) rotate(${q.rot.toFixed(2)}deg) scale(${q.sx.toFixed(4)}, ${q.sy.toFixed(4)})`;
      show(id === "k" ? "king" : "rook", String(fileOf(q.x)));
    }
  }

  // a run's timeline: the lines and squares' start times, from the click
  function build(cxFrac) {
    const P = plan(G, cxFrac), { cols, cw, hb, cellD } = G;
    const cx = clamp(cxFrac, 0, 1) * cw;
    P.hLines = Array.from({ length: ROWS + 1 }, (_, k) => ({ t0: k * 80 }));
    const maxD = Math.max(cx, cw - cx, 1);
    P.vLines = Array.from({ length: cols + 1 }, (_, i) => ({ t0: 260 + (Math.abs(G.ex[i] - cx) / maxD) * 420 }));
    const dmax = Math.hypot(maxD, hb * 0.8) || 1;
    P.order = [];
    for (let r = 0; r < ROWS; r++) {
      for (let i = 0; i < cols; i++) {
        const dist = Math.hypot((i + 0.5) * cellD - cx, (hb - (r + 0.5) * cellD) * 0.8);
        P.order.push({ i, r, t0: T.fillAt + (dist / dmax) * T.fillSpread });
      }
    }
    P.order.sort((a, b) => a.t0 - b.t0);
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
