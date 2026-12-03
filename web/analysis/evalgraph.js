// The eval graph (docs/PLAN.md, "Eval bar and graph"): a whole analysed game under the board. White's chances as an
// area split at 50% in two ink tones, drawn in left to right; the notable labels on the line as dots in their colours,
// the hovered and the current move's opening into the move list's glyph square (labelMark);
// the game's phases as quiet bands, each with both sides' accuracy in it; under it, a small graph of the time each
// move took (each side a line, on a square-root time axis), sharing its moves, hairlines and hover. The y axis is Win % or the
// engine's eval (pawns, compressed so ±10 and mates fit), and changes between them smoothly. Hovering shows our own
// card for a move and asks the view to preview it; a click (or a touch lifted after scrubbing) picks it.
//
//   const g = new EvalGraph(host, { onHover(ply | null), onPick(ply), onMode(mode), mode: "win" })
//   g.set(data | null)       data, all from White's point of view except loss and acc (the mover's):
//                            { start: { win, eval },
//                              plies: [{ ply, san, moveNo, side: "w" | "b", win, eval: { cp } | { mate }, label, acc, loss,
//                                        best: { san: [...], eval } }],
//                              phases: { middlegame: ply | null, endgame: ply | null },   the position each starts at
//                              phaseAccuracy: { white: { opening, middlegame, endgame }, black: {...} } | null,
//                              times: [ms | null, one per ply] | null,
//                              labels: [label ids drawn as marks] }  (default: the notable seven)
//                            null: no analysis, just the graph's place
//                            live: an analysis still running: { live: true, total: the game's plies, start, plies:
//                            the positions searched so far (win, eval; no labels), times }. The line grows to the right
//                            on the whole game's scale, with an animated … at its leading edge; no phases and no marks
//                            until the finished analysis is set, when its marks pop in along the line
//   g.cursor(ply | null)     the current position: 0 = the start, k = after plies[k - 1]; null: none (a variation)
//   g.mode("win" | "eval")   the y axis; g.mode() says which. The view binds the key (v); the axis dropdown here calls
//                            onMode after the user picks one, so the view can remember it
//   g.destroy()
// It knows nothing about games, the server or the socket: plain data in, callbacks out (like EvalBar). Every
// listener, observer, animation and frame it starts is ended by destroy().
import { esc, motion, dropdown, withKey } from "../ui.js";
import { label as labelOf, labelMark } from "./labels.js";
import { scoreText } from "./enginepanel.js";
import { t, th, num } from "../i18n/i18n.js";

// the labels drawn on the line, and which wins when two crowd one spot (the other shrinks to a dot)
const NOTABLE = ["book", "brilliant", "great", "miss", "inaccuracy", "mistake", "blunder"];
const RANK = { blunder: 7, brilliant: 6, mistake: 5, miss: 4, great: 3, inaccuracy: 2, book: 1 };
const LEGEND = ["book", "brilliant", "great", "inaccuracy", "mistake", "miss", "blunder"];  // best to worst
// the eval axis: pawns through asinh (linear near 0, logarithmic further out), ±10 at 90% of the half height, a mate
// at the edge. MATE_CP: a cp this big is a mate written as cp (the spec's 10000 − 10 × n)
const EVAL_SOFT = 1.5, EVAL_CAP = 10, EVAL_EDGE = 0.9, MATE_CP = 9000;
const EVAL_TICKS = [10, 3, 0, -3, -10], WIN_TICKS = [100, 50, 0];
const WIN_K = 0.00368208;  // Lichess's win % curve (evalbar.js winPct)
// the time graph: the square root of the time, capped at 1.6 × the 90th percentile so one long think doesn't flatten
// the rest (a capped move gets a ring at the top). TIME_TICKS: the gridlines it may label (ms)
const TIME_Q = 0.9, TIME_OVER = 1.6, TIME_FLOOR = 1000;
const TIME_TICKS = [1000, 5000, 10000, 30000, 60000, 120000, 300000, 600000, 1800000, 3600000];
// motion (ms): the draw-in sweep, a mark's pop, the change of axis
const SWEEP = { expressive: 950, calm: 450 }, POP = { expressive: 460, calm: 220 }, MORPH = { expressive: 520, calm: 280 };
const GROW = 240;  // a live line's new stretch drawn in (shorter than the server's 250 ms between reports)
const EASE = [0.2, 0.8, 0.2, 1];  // --ease
const SPRING = "cubic-bezier(.34, 1.56, .64, 1)";  // --spring

// the dots on the line (rem). evalgraph.css's --eg-s is this over the opened mark's width, so a mark opens from a dot
// exactly this size
const DOT = 0.5625, DOT_NARROW = 0.4375;
const PHASE_WORD = { opening: t("analyse.graph.opening"), middlegame: t("analyse.graph.middlegame"), endgame: t("analyse.graph.endgame") };
const NARROW = matchMedia("(max-width: 560px)");
let seq = 0;

const f1 = (n) => Math.round(n * 10) / 10;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// where an eval or a win % sits, from −1 (Black's edge) to 1 (White's)
const unitWin = (w) => clamp(((w ?? 50) - 50) / 50, -1, 1);
function unitEval(e, w) {
  if (e && e.mate != null) return e.mate > 0 ? 1 : e.mate < 0 ? -1 : (w ?? 50) >= 50 ? 1 : -1;  // mate 0: mated on the board
  let cp = e?.cp;
  if (cp == null) {  // no eval: Lichess's curve backwards from the win %
    const p = clamp(w ?? 50, 0.1, 99.9) / 100;
    cp = Math.log(p / (1 - p)) / WIN_K;
  }
  if (Math.abs(cp) >= MATE_CP) return Math.sign(cp);
  return (EVAL_EDGE * Math.asinh(clamp(cp / 100, -EVAL_CAP, EVAL_CAP) / EVAL_SOFT)) / Math.asinh(EVAL_CAP / EVAL_SOFT);
}
// an eval in words: "+0.34", "−1.20", "+M3", "#"
function evalText(e, w) {
  if (!e) return "";
  if (e.mate === 0 || (e.cp != null && Math.abs(e.cp) >= 9999)) return "#";
  if (e.cp != null && Math.abs(e.cp) >= MATE_CP) return scoreText({ mate: Math.sign(e.cp) * Math.round((10000 - Math.abs(e.cp)) / 10) });
  return scoreText(e);
}
const tickText = (v) => (v > 0 ? "+" + v : v < 0 ? "−" + -v : "0");

// the time a move took: "4.2 s", "38 s", "1:05"
function timeText(ms) {
  const s = ms / 1000;
  if (s < 60) return t("analyse.graph.seconds", { n: num(s < 10 ? f1(s) : Math.round(s), s < 10 ? 1 : 0) });
  const r = Math.round(s);
  return Math.floor(r / 60) + ":" + String(r % 60).padStart(2, "0");
}

// the time along --ease at which it has covered p of the way (so a mark pops as the sweep reaches it)
function bez(a, b, s) { return 3 * (1 - s) * (1 - s) * s * a + 3 * (1 - s) * s * s * b + s * s * s; }
function easeTimeAt(p) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 18; i++) {
    const s = (lo + hi) / 2;
    if (bez(EASE[1], EASE[3], s) < p) lo = s; else hi = s;
  }
  return bez(EASE[0], EASE[2], (lo + hi) / 2);
}
const inOut = (p) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2);

// a monotone cubic through the points (Fritsch–Carlson, as d3's curveMonotoneX): smooth, and never overshoots a point
function tangents(xs, ys) {
  const n = xs.length, s = [], m = new Array(n).fill(0);
  if (n < 2) return m;
  for (let i = 0; i < n - 1; i++) s[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i] || 1);
  m[0] = s[0];
  m[n - 1] = s[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (s[i - 1] * s[i] <= 0) continue;
    const h0 = xs[i] - xs[i - 1], h1 = xs[i + 1] - xs[i];
    m[i] = (3 * (h0 + h1)) / ((2 * h1 + h0) / s[i - 1] + (h1 + 2 * h0) / s[i]);
  }
  return m;
}
const p2 = (n) => n.toFixed(2);
function curve(xs, ys, m, a = 0, b = xs.length - 1) {
  let d = `M${p2(xs[a])} ${p2(ys[a])}`;
  for (let i = a; i < b; i++) {
    const h = (xs[i + 1] - xs[i]) / 3;
    d += `C${p2(xs[i] + h)} ${p2(ys[i] + m[i] * h)} ${p2(xs[i + 1] - h)} ${p2(ys[i + 1] - m[i + 1] * h)} ${p2(xs[i + 1])} ${p2(ys[i + 1])}`;
  }
  return d;
}

// a label's dot, D across, centred on 0 0, on a paper halo that lifts it off the line and its neighbours. A slip
// (Inaccuracy) is a ring with labelMark's proportions: the ring 0.3 of the width, so the hole is 0.4 of it.
function dotSVG(l, D) {
  return `<circle class="eg-halo" r="${p2(D / 2 + 1.5)}"/>` +
    (l.outline ? `<circle class="eg-dm" r="${p2(D * 0.35)}" stroke-width="${p2(D * 0.3)}"/>` : `<circle class="eg-dm" r="${p2(D / 2)}"/>`);
}

export class EvalGraph {
  constructor(host, { onHover, onPick, onMode, mode = "win" } = {}) {
    this.onHover = onHover;
    this.onPick = onPick;
    this.onMode = onMode;
    this.m = mode === "eval" ? "eval" : "win";
    this.d = null;        // the data, normalised
    this.g = null;        // the geometry of the last layout
    this.ys = null;       // the line's y per position, as drawn now
    this.cur = null;      // the cursor's ply
    this.hov = null;      // the hovered ply
    this.drawn = false;   // drawn in once (the sweep runs on the first set that has room to show)
    this.raf = 0;
    this.press = null;    // a pointer that went down on the graph: { id, touch }
    this.focused = false;
    this.anims = [];
    this.uid = "eg" + ++seq;
    this.ac = new AbortController();
    const signal = this.ac.signal;

    const root = (this.root = document.createElement("div"));
    root.className = "eg eg-empty";
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", t("analyse.graph.name"));
    root.innerHTML = `<div class="eg-grid">
        <div class="eg-mode"></div>
        <div class="eg-phases"></div>
        <div class="eg-yax" aria-hidden="true"></div>
        <div class="eg-cap-time" aria-hidden="true"><span class="eg-cap-w">${esc(t("analyse.graph.time"))}</span><span class="eg-tax"></span></div>
        <div class="eg-chart" role="img">
          <svg class="eg-back" aria-hidden="true"></svg><svg class="eg-data" aria-hidden="true"></svg><svg class="eg-top" aria-hidden="true"></svg>
          <div class="eg-acts" aria-hidden="true"><span class="eg-act eg-act-hov"></span><span class="eg-act eg-act-cur"></span><span class="eg-more"><i></i><i></i><i></i></span></div>
        </div>
        <div class="eg-xax" aria-hidden="true"></div>
        <div class="eg-legend" role="list" aria-label="${esc(t("analyse.graph.legend"))}"></div>
      </div>
      <div class="eg-card" aria-hidden="true"></div>`;
    const $ = (s) => root.querySelector(s);
    this.chart = $(".eg-chart");
    [this.back, this.data, this.top] = this.chart.querySelectorAll("svg");
    this.acts = $(".eg-acts");
    this.more = $(".eg-more");
    this.markerAt = { hov: null, cur: null };
    this.phasesEl = $(".eg-phases");
    this.yax = $(".eg-yax");
    this.xax = $(".eg-xax");
    this.legend = $(".eg-legend");
    this.capTime = $(".eg-cap-time");
    this.tax = $(".eg-tax");
    this.card = $(".eg-card");
    this.chart.setAttribute("aria-label", t("analyse.graph.empty"));

    // the axis: the dropdown kind, as the y axis's title
    this.dd = dropdown([{ value: "win", text: t("analyse.graph.win") }, { value: "eval", text: t("analyse.graph.eval") }], this.m,
      { name: t("analyse.graph.axis"), cls: "label eg-dd" });
    this.dd.dataset.tip = withKey(t("analyse.graph.modeTip"), "v");
    this.dd.addEventListener("change", () => { this.mode(this.dd.value); this.onMode?.(this.m); }, { signal });
    $(".eg-mode").appendChild(this.dd);

    // pointing: a mouse hovers and clicks; a finger (or pen) scrubs and picks where it lifts. pan-y (CSS) keeps the
    // page's vertical scroll, which cancels the scrub
    const c = this.chart;
    c.addEventListener("pointermove", (e) => {
      if (!this.d) return;
      if (e.pointerType === "mouse" || this.press?.id === e.pointerId) this.hover(this.plyAt(e.clientX));
    }, { signal });
    c.addEventListener("pointerleave", (e) => {
      if (e.pointerType !== "mouse") return;
      this.press = null;  // a press dragged off the graph picks nothing
      this.hover(null);
    }, { signal });
    c.addEventListener("pointerdown", (e) => {
      if (!this.d || (e.pointerType === "mouse" && e.button !== 0)) return;
      this.press = { id: e.pointerId, touch: e.pointerType !== "mouse" };
      if (this.press.touch) {
        try { c.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
        this.hover(this.plyAt(e.clientX));
      }
    }, { signal });
    c.addEventListener("pointerup", (e) => {
      const p = this.press;
      if (!p || p.id !== e.pointerId) return;
      this.press = null;
      const ply = this.plyAt(e.clientX);
      if (p.touch) this.hover(null);
      this.onPick?.(ply);
    }, { signal });
    c.addEventListener("pointercancel", () => {
      const p = this.press;
      this.press = null;
      if (p?.touch) this.hover(null);
    }, { signal });
    // the keyboard: focused, the card describes the cursor (the view's ← → move it)
    c.addEventListener("focus", () => { this.focused = c.matches(":focus-visible"); this.showCard(); }, { signal });
    c.addEventListener("blur", () => { this.focused = false; this.showCard(); }, { signal });

    host.appendChild(root);
    // the dropdown as wide as its widest choice, so changing the axis never moves the chart
    const fs = parseFloat(getComputedStyle(this.dd).fontSize) || 12;
    const widest = Math.max(...["win", "eval"].map((v) => { this.dd.value = v; return this.dd.getBoundingClientRect().width; }));
    this.dd.value = this.m;
    if (widest) this.dd.style.minWidth = ((Math.ceil(widest) + 1) / fs).toFixed(3) + "em";
    this.size = [0, 0];
    this.ro = new ResizeObserver(() => {
      const r = this.chart.getBoundingClientRect();
      if (Math.abs(r.width - this.size[0]) < 0.5 && Math.abs(r.height - this.size[1]) < 0.5) return;  // sub-pixel jitter
      this.size = [r.width, r.height];
      this.layout();
    });
    this.ro.observe(this.chart);
  }

  // ── data ──
  set(data) {
    if (this.hov != null) {  // the move under the pointer may be gone: let go of its preview
      this.hov = null;
      this.onHover?.(null);
    }
    this.hideCard();
    const live = !!data?.live && Array.isArray(data.plies);
    const was = this.d && this.g ? { live: this.d.live, N: this.d.N, A: this.d.A, x: this.g.xs[this.d.A] } : null;
    if (!data || !Array.isArray(data.plies) || (!data.plies.length && !live)) {
      this.d = null;
      this.root.classList.add("eg-empty");
      this.chart.setAttribute("aria-label", t("analyse.graph.empty"));
      this.chart.removeAttribute("tabindex");
      this.layout();
      return;
    }
    const plies = data.plies;
    const times = Array.isArray(data.times) && data.times.some((x) => x != null && x >= 0) ? data.times : null;
    const shown = new Set((Array.isArray(data.labels) ? data.labels : NOTABLE).filter((id) => NOTABLE.includes(id)));
    const pts = [{ k: 0, win: data.start?.win ?? 50, eval: data.start?.eval ?? null }];
    plies.forEach((p, i) => {
      const k = i + 1, s = String(p.side || "")[0];
      const side = s === "b" ? "b" : s === "w" ? "w" : k % 2 ? "w" : "b";
      pts.push({
        k, side, san: p.san || "", no: p.moveNo ?? Math.ceil(k / 2), win: p.win ?? pts[i].win, eval: p.eval ?? null,
        label: labelOf(p.label) ? p.label : null, acc: p.acc ?? null, loss: p.loss ?? null, best: p.best || null,
        time: times && times[i] != null && times[i] >= 0 ? times[i] : null,
      });
    });
    // N: the plies the x axis spans (the whole game, also while a live analysis has only reached A of them)
    const A = plies.length, N = Math.max(A, live ? data.total | 0 : 0), ph = data.phases || {};
    const mid = Number.isInteger(ph.middlegame) ? ph.middlegame : null, end = Number.isInteger(ph.endgame) ? ph.endgame : null;
    // the phases as runs of positions [s, e): a move belongs to the phase of the position it was played from
    const bands = [];
    const first = [mid, end].filter((v) => v != null);
    bands.push({ id: "opening", s: 0, e: first.length ? Math.min(...first) : N });
    if (mid != null && (end == null || end > mid)) bands.push({ id: "middlegame", s: mid, e: end ?? N });
    if (end != null) bands.push({ id: "endgame", s: end, e: N });
    if (live) bands.length = 0;  // the phases are known once the analysis is
    const pa = data.phaseAccuracy || {};
    this.d = {
      N, A, live, pts, times, shown,
      bands: bands.filter((b) => b.e > b.s && b.s < N).map((b) => ({ ...b, w: pa.white?.[b.id] ?? null, b: pa.black?.[b.id] ?? null })),
      cap: times ? timeCap(times) : 0,
    };
    if (this.cur != null) this.cur = clamp(this.cur, 0, N);  // a cursor given before the data
    this.markerAt = { hov: null, cur: null };  // the active marks are drawn again for the new data
    this.root.classList.remove("eg-empty");
    this.root.classList.toggle("eg-notime", !times);
    this.root.classList.toggle("eg-live", live);
    this.chart.tabIndex = 0;
    this.chart.setAttribute("aria-label", live ? t("analyse.graph.live", { n: Math.max(0, A), total: N }) : this.summary(data));
    this.renderLegend();
    if (live && !was?.live) this.more.style.transition = "none";  // the … appears at the line's end, not flying there
    this.layout(true);
    if (this.more.style.transition) {
      void this.more.offsetWidth;
      this.more.style.transition = "";
    }
    if (!this.g) return;
    // live: the new stretch of line draws in from where it ended; finished after a live run: the marks pop in
    if (live && was?.live && was.N === N && A > was.A) this.grow(was.x);
    else if (!live && was?.live) this.reveal();
  }

  // the chart's words for a screen reader: what it shows, both accuracies, and the marks
  summary(data) {
    const acc = (v) => (v == null ? "–" : num(Math.round(v)));
    const counts = this.counts();
    const list = LEGEND.filter((id) => counts[id]).map((id) => t("analyse.graph.count", { label: labelOf(id).word, n: counts[id] }));
    return t("analyse.graph.summary", { n: this.d.N, white: acc(data.accuracy?.white ?? this.meanAcc("w")), black: acc(data.accuracy?.black ?? this.meanAcc("b")) }) +
      (list.length ? " " + t("analyse.graph.summaryLabels", { list: list.join(", ") }) : "");
  }
  meanAcc(side) {
    const v = this.d.pts.filter((p) => p.side === side && p.acc != null).map((p) => p.acc);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  }
  counts() {
    const c = {};
    for (const p of this.d.pts) if (p.label && this.d.shown.has(p.label)) c[p.label] = (c[p.label] || 0) + 1;
    return c;
  }

  renderLegend() {
    const counts = this.counts();
    const items = LEGEND.filter((id) => counts[id]).map((id) => {
      const l = labelOf(id);
      return `<span class="eg-lg" role="listitem"><svg class="eg-lg-s${l.outline ? " o" : ""}" viewBox="-6 -6 12 12" style="--c: var(--${l.colour})" aria-hidden="true">${dotSVG(l, 9)}</svg>${esc(l.word)} <span class="num faint">${counts[id]}</span></span>`;
    });
    // the time graph's key: White a light solid line over a tint, Black a darker dashed one
    if (this.d.times) {
      const key = (c) => `<svg class="eg-lg-l" viewBox="0 0 18 8" aria-hidden="true">${c === "w" ? `<rect class="eg-tarea" x="0" y="4" width="18" height="4"/>` : ""}<line class="eg-tline ${c}" x1="0" y1="4" x2="18" y2="4"/></svg>`;
      items.push(`<span class="eg-lg eg-lg-time" role="listitem"><span class="eg-lg-cap">${esc(t("analyse.graph.time"))}</span>${key("w")}${esc(t("app.white"))}${key("b")}${esc(t("app.black"))}</span>`);
    }
    this.legend.innerHTML = items.join("");
  }

  // ── the y axis ──
  mode(m) {
    if (m === undefined) return this.m;
    m = m === "eval" ? "eval" : "win";
    if (m === this.m) return this.m;
    this.m = m;
    this.dd.value = m;
    if (!this.d || !this.g) return this.m;
    const from = this.ys, to = this.ysFor(m);
    const mo = motion();
    if (mo === "off" || !from) {
      this.layout(true);
      return this.m;
    }
    // the axis changes at once, faded in; the line, its area and its marks travel to their new places
    this.renderAxis();
    this.fade([this.yax, this.back.querySelector(".eg-ticks")], MORPH[mo]);
    cancelAnimationFrame(this.raf);
    const dur = MORPH[mo], t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / dur), e = inOut(p);
      this.ys = from.map((y, i) => y + (to[i] - y) * e);
      this.paint();
      if (p < 1) this.raf = requestAnimationFrame(step);
      else { this.raf = 0; this.layout(true); }  // settle: the marks are placed again for the new line
    };
    this.raf = requestAnimationFrame(step);
    return this.m;
  }

  ysFor(m) {
    const g = this.g;
    return this.d.pts.map((p) => g.mid - (m === "eval" ? unitEval(p.eval, p.win) : unitWin(p.win)) * g.half);
  }

  // ── the cursor and hovering ──
  cursor(ply) {
    this.cur = ply == null ? null : this.d ? clamp(Math.round(ply), 0, this.d.N) : Math.round(ply);
    this.marker("cur");
    if (this.hov == null) this.showCard();
  }

  hover(ply) {
    if (ply === this.hov) return;
    this.hov = ply;
    this.marker("hov");
    this.showCard();
    this.onHover?.(ply);
  }

  plyAt(clientX) {
    const g = this.g;
    if (!g || !this.d) return 0;
    const r = this.chart.getBoundingClientRect();
    return clamp(Math.round(((clientX - r.left - g.padX) / (g.W - 2 * g.padX || 1)) * this.d.N), 0, this.d.A);  // only as far as it's drawn
  }

  // ── drawing ──
  // layout(): measure, place everything, and draw (the first time with room: drawn in). Also on every resize.
  layout(force = false) {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    const W = this.chart.clientWidth, H = this.chart.clientHeight;
    if (!this.d) {
      this.g = null;
      this.back.innerHTML = this.data.innerHTML = this.top.innerHTML = "";
      this.phasesEl.innerHTML = this.yax.innerHTML = this.xax.innerHTML = this.legend.innerHTML = "";
      return;
    }
    if (!W || !H) return;
    if (!force && this.g && this.g.W === W && this.g.H === H) return;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const narrow = NARROW.matches, N = this.d.N;
    const top = this.chart.getBoundingClientRect().top;
    const box = (el) => { const r = el.getBoundingClientRect(); return [r.top - top, r.height]; };
    const [, plotH] = box(this.yax);
    const [timeTop, timeH] = this.d.times ? box(this.capTime) : [0, 0];
    const size = rem * (narrow ? DOT_NARROW : DOT);
    const padX = size / 2 + 3, padY = rem * (narrow ? 0.5625 : 0.6875);  // room for a dot at the edges, and an opened mark at the top
    const xs = this.d.pts.map((p) => padX + (N ? p.k / N : 0) * (W - 2 * padX));
    this.g = { W, H, rem, narrow, size, padX, plotH, mid: plotH / 2, half: plotH / 2 - padY, timeTop, timeH, xs, step: (W - 2 * padX) / N };
    this.ys = this.ysFor(this.m);
    this.renderBack();
    this.renderAxis();
    this.renderPhases();
    this.renderData();
    this.top.innerHTML = `<line class="eg-hl eg-hov"/><line class="eg-hl eg-cur"/><circle class="eg-tdot eg-tdot-hov" r="2.75" style="display:none"/><circle class="eg-tdot eg-tdot-cur" r="2.75" style="display:none"/>`;
    this.paint();
    this.marker("hov");
    this.marker("cur");
    this.showCard();
    if (!this.drawn) {
      this.drawn = true;
      this.intro();
    }
  }

  // the time graph's y for a time: its square root, capped, from the baseline up; the top part of its row is room for
  // its caption (the gutter's)
  timeY() {
    const g = this.g, cap = this.d.cap, top = g.timeTop + (g.narrow ? 1.125 : 1.25) * g.rem, bot = g.timeTop + g.timeH - 1;
    return (ms) => bot - Math.sqrt(Math.min(Math.max(ms, 0), cap) / cap) * (bot - top);
  }

  // the static layer: the phase bands, the axis's hairlines, the time graph's
  renderBack() {
    const g = this.g, d = this.d;
    let h = "";
    for (const b of this.bandXs()) if (b.id === "middlegame") h += `<rect class="eg-band" x="${p2(b.x0)}" y="0" width="${p2(b.x1 - b.x0)}" height="${p2(g.H)}"/>`;
    for (const b of this.bandXs()) if (b.x0 > 0) h += `<line class="eg-bound" x1="${p2(b.x0)}" x2="${p2(b.x0)}" y1="0" y2="${p2(g.H)}"/>`;
    h += `<g class="eg-ticks"></g>`;
    if (d.times && g.timeH) {
      // the time graph's axis: its baseline, and a gridline or two with their times in the gutter
      const ty = this.timeY(), base = ty(0), lines = [base];
      const ticks = [];
      for (const ms of [...TIME_TICKS].reverse()) {
        if (ms > d.cap || ticks.length === 2) continue;
        const y = ty(ms);
        if (base - y < 0.75 * g.rem || ticks.some((o) => y - o.y < 0.75 * g.rem)) continue;
        ticks.push({ ms, y });
      }
      for (const k of ticks) lines.push(k.y);
      h += lines.map((y, i) => `<line class="${i ? "eg-tick" : "eg-tbase"}" x1="0" x2="${p2(g.W)}" y1="${p2(y)}" y2="${p2(y)}"/>`).join("");
      const word = (ms) => (ms < 60000 ? t("analyse.graph.tickS", { n: ms / 1000 }) : t("analyse.graph.tickM", { n: ms / 60000 }));
      this.tax.innerHTML = ticks.map((k) => `<span class="num" style="top:${p2(k.y - g.timeTop)}px">${esc(word(k.ms))}</span>`).join("");
    } else this.tax.innerHTML = "";
    this.back.innerHTML = h;
  }

  // the y axis: its numbers in the gutter and its hairlines across the plot
  renderAxis() {
    const g = this.g, ev = this.m === "eval";
    const ticks = (ev ? EVAL_TICKS : WIN_TICKS).map((v) => ({ y: g.mid - (ev ? unitEval({ cp: v * 100 }) : unitWin(v)) * g.half, text: ev ? tickText(v) : String(v), mid: v === (ev ? 0 : 50) }));
    this.back.querySelector(".eg-ticks").innerHTML = ticks.map((k) => `<line class="${k.mid ? "eg-mid" : "eg-tick"}" x1="0" x2="${p2(g.W)}" y1="${p2(k.y)}" y2="${p2(k.y)}"/>`).join("");
    this.yax.innerHTML = ticks.map((k) => `<span class="num" style="top:${p2(k.y)}px">${esc(k.text)}</span>`).join("");
  }

  bandXs() {
    const g = this.g, N = this.d.N, X = (pos) => g.padX + (pos / N) * (g.W - 2 * g.padX);
    return this.d.bands.map((b) => ({ ...b, x0: b.s === 0 ? 0 : clamp(X(b.s + 0.5), 0, g.W), x1: b.e >= N ? g.W : clamp(X(b.e + 0.5), 0, g.W) }));
  }

  // the phases' names and both sides' accuracy in each, over its band (shortened when the band is narrow)
  renderPhases() {
    const g = this.g, acc = (v) => (v == null ? "–" : num(Math.round(v)));
    const side = (c, v) => `<span class="eg-pa"><i class="eg-sw ${c}"></i>${acc(v)}</span>`;
    this.phasesEl.innerHTML = this.bandXs().map((b) => {
      const w = b.x1 - b.x0, fit = w < 2.75 * g.rem ? " eg-ph-none" : w < 6.5 * g.rem ? " eg-ph-tight" : "";
      const words = t("analyse.graph.phaseAcc", { phase: PHASE_WORD[b.id], white: b.w == null ? t("analyse.graph.noAcc") : acc(b.w), black: b.b == null ? t("analyse.graph.noAcc") : acc(b.b) });
      return `<div class="eg-ph eg-ph-${b.id}${b.x0 > 0 ? " eg-ph-rule" : ""}${fit}" style="left:${p2(b.x0)}px;width:${p2(w)}px" role="note" aria-label="${esc(words)}">` +
        `<span class="eg-ph-name" aria-hidden="true">${esc(PHASE_WORD[b.id])}</span><span class="eg-ph-acc num" aria-hidden="true">${side("w", b.w)}${side("b", b.b)}</span></div>`;
    }).join("");
    // the move numbers under it all, as far apart as there's room for
    const pxPerMove = 2 * g.step, every = [1, 2, 5, 10, 20, 25, 50, 100].find((s) => s * pxPerMove >= 2.5 * g.rem) || 100;
    this.xax.innerHTML = this.d.pts.filter((p) => p.k && p.side === "w" && p.no % every === 0)
      .map((p) => `<span class="num" style="left:${p2(g.xs[p.k])}px">${p.no}</span>`).join("");
  }

  // the moving layer: the area and the line (redrawn by paint()), the marks, and the time graph
  renderData() {
    const g = this.g, d = this.d, xs = g.xs, id = this.uid;
    let h = `<defs><clipPath id="${id}-w"><rect x="-50" y="-50" width="${p2(g.W + 100)}" height="${p2(g.mid + 50)}"/></clipPath>` +
      `<clipPath id="${id}-b"><rect x="-50" y="${p2(g.mid)}" width="${p2(g.W + 100)}" height="${p2(g.plotH)}"/></clipPath></defs>` +
      `<path class="eg-area eg-area-w" clip-path="url(#${id}-w)"/><path class="eg-area eg-area-b" clip-path="url(#${id}-b)"/>` +
      `<path class="eg-line"/><g class="eg-books"></g>`;

    // the time graph: each side's moves joined by a line (White light and solid over a tint, Black darker and
    // dashed); a gap where a time is missing; a capped move rings the top; the longest think says how long it was
    if (d.times && g.timeH) {
      const ty = this.timeY(), base = ty(0);
      h += `<g class="eg-times">`;
      for (const c of ["w", "b"]) {
        const runs = [];
        let run = null;
        for (const p of d.pts) {
          if (!p.k || p.side !== c) continue;
          if (p.time == null) { run = null; continue; }
          if (!run) runs.push((run = []));
          run.push(p);
        }
        for (const r of runs) {
          const rx = r.map((p) => xs[p.k]), ry = r.map((p) => ty(p.time));
          const line = r.length > 1 ? curve(rx, ry, tangents(rx, ry)) : `M${p2(rx[0] - 1)} ${p2(ry[0])}H${p2(rx[0] + 1)}`;
          if (c === "w") h += `<path class="eg-tarea" d="${line}L${p2(rx[rx.length - 1])} ${p2(base)}L${p2(rx[0])} ${p2(base)}Z"/>`;
          h += `<path class="eg-tline ${c}" d="${line}"/>`;
        }
        for (const p of d.pts) if (p.k && p.side === c && p.time > d.cap) h += `<circle class="eg-tclip ${c}" cx="${p2(xs[p.k])}" cy="${p2(ty(p.time))}" r="2.5"/>`;
      }
      const long = d.pts.reduce((a, p) => (p.time != null && (!a || p.time > a.time) ? p : a), null);
      if (long && long.time > 0) {
        const x = xs[long.k], right = x < g.W - 3 * g.rem;
        h += `<text class="eg-tlong" x="${p2(right ? x + 6 : x - 6)}" y="${p2(ty(long.time) + 1)}" text-anchor="${right ? "start" : "end"}">${esc(timeText(long.time))}</text>`;
      }
      h += `</g>`;
    }
    h += `<g class="eg-marks"></g>`;
    this.data.innerHTML = h;
    this.lineEl = this.data.querySelector(".eg-line");
    this.areaEls = this.data.querySelectorAll(".eg-area");
    this.placeMarks();
  }

  // the notable labels on the line, each a dot in its colour (Inaccuracy a ring). Book: the line through theory in
  // violet, a dot on each book move when there's room, otherwise where theory ends. Two dots too close: the
  // lower-ranked one shrinks to a small dot (the card still says what it is; hovered, it opens in full).
  placeMarks() {
    const g = this.g, d = this.d, xs = g.xs, ys = this.ys;
    const disc = g.size, marks = [];
    this.runs = [];
    let run = null;
    for (const p of d.pts) {
      const book = p.label === "book" && d.shown.has("book");
      if (book && run && run.b === p.k - 1) run.b = p.k;
      else if (book) this.runs.push((run = { a: p.k, b: p.k }));
      if (!book) run = null;
    }
    const roomy = g.step >= disc + 3;
    for (const r of this.runs) for (let k = roomy ? r.a : r.b; k <= r.b; k++) marks.push({ k, id: "book", rank: RANK.book, s: disc });
    for (const p of d.pts) if (p.label && p.label !== "book" && d.shown.has(p.label)) marks.push({ k: p.k, id: p.label, rank: RANK[p.label], s: g.size });
    const placed = [];
    for (const m of [...marks].sort((a, b) => b.rank - a.rank || a.k - b.k)) {
      m.small = placed.some((o) => Math.hypot(xs[o.k] - xs[m.k], ys[o.k] - ys[m.k]) < ((o.s + m.s) / 2) * 0.8);
      if (!m.small) placed.push(m);
    }
    const order = [...marks].sort((a, b) => (a.small === b.small ? a.rank - b.rank : a.small ? -1 : 1));
    this.data.querySelector(".eg-marks").innerHTML = order.map((m) => {
      const l = labelOf(m.id);
      return `<g class="eg-m${l.outline ? " o" : ""}${m.small ? " eg-small" : ""}" data-k="${m.k}" data-l="${m.id}" style="--c: var(--${l.colour})"><g class="eg-mi">` +
        (m.small ? `<circle class="eg-dot" r="${p2(g.narrow ? 1.75 : 2.25)}"/>` : dotSVG(l, m.s)) + `</g></g>`;
    }).join("");
    this.markEls = [...this.data.querySelectorAll(".eg-m")].map((el) => [el, +el.dataset.k]);
  }

  // the line, its area and everything on it, at this.ys (every frame of a change of axis)
  paint() {
    const g = this.g, xs = g.xs, ys = this.ys, m = tangents(xs, ys);
    const line = curve(xs, ys, m);
    this.lineEl.setAttribute("d", line);
    const area = line + `L${p2(xs[xs.length - 1])} ${p2(g.mid)}L${p2(xs[0])} ${p2(g.mid)}Z`;
    this.areaEls.forEach((a) => a.setAttribute("d", area));
    this.data.querySelector(".eg-books").innerHTML = this.runs.map((r) => `<path class="eg-book" d="${curve(xs, ys, m, r.a - 1, r.b)}"/>`).join("");
    for (const [el, k] of this.markEls) el.setAttribute("transform", `translate(${p2(xs[k])} ${p2(ys[k])})`);
    for (const w of ["hov", "cur"]) this.markerPos(w);
    // live: the … just ahead of the line's leading edge
    if (this.d.live) this.more.style.transform = `translate(${p2(xs[this.d.A] + 0.5 * g.rem)}px, ${p2(ys[this.d.A])}px)`;
  }

  // the hovered and the current ply: a hairline through every band, and on the line the label's mark opened: the very
  // labelMark of the move list and the board, its dot growing into the rounded square with the glyph (their CSS and
  // transition, so motion off is theirs too). Best, Excellent and Good show only here. No label (the start): an ink dot.
  marker(which) {
    if (!this.g || !this.d) return;
    let k = which === "hov" ? this.hov : this.cur;
    if (k != null && k > this.d.A) k = null;  // live: a position the line hasn't reached yet
    const line = this.top.querySelector(".eg-" + which), act = this.acts.querySelector(".eg-act-" + which);
    if (!line) return;
    line.style.display = act.style.display = k == null ? "none" : "";
    const hovering = this.hov != null && this.hov !== this.cur;
    this.top.classList.toggle("eg-hovering", hovering);
    this.acts.classList.toggle("eg-hovering", hovering);
    if (k == null) {
      this.markerAt[which] = null;
      const td = this.top.querySelector(".eg-tdot-" + which);
      if (td) td.style.display = "none";
      return;
    }
    if (this.markerAt[which] !== k) {
      this.markerAt[which] = k;
      const p = this.d.pts[k];
      act.innerHTML = p.label ? labelMark(p.label) : `<i class="eg-act-dot"></i>`;
      const mk = act.firstChild;
      if (mk.classList.contains("lab-mark")) {
        void mk.offsetWidth;  // drawn closed first, so the dot grows into the square
        mk.classList.add("open");
      }
    }
    this.markerPos(which);
  }
  markerPos(which) {
    const k = this.markerAt?.[which];
    if (k == null || !this.g) return;
    const x = this.g.xs[k], y = this.ys[k];
    const line = this.top.querySelector(".eg-" + which);
    if (line) {
      line.setAttribute("x1", p2(x)); line.setAttribute("x2", p2(x));
      line.setAttribute("y1", "0"); line.setAttribute("y2", p2(this.g.H));
    }
    this.acts.querySelector(".eg-act-" + which).style.transform = `translate(${p2(x)}px, ${p2(y)}px)`;
    // on the time graph, a dot on the mover's line
    const td = this.top.querySelector(".eg-tdot-" + which), p = this.d.pts[k];
    if (!td) return;
    const show = this.d.times && this.g.timeH && p.k && p.time != null;
    td.style.display = show ? "" : "none";
    if (show) {
      td.setAttribute("cx", p2(x));
      td.setAttribute("cy", p2(this.timeY()(p.time)));
      td.setAttribute("class", `eg-tdot eg-tdot-${which} ${p.side}`);
    }
  }

  // ── the card ──
  showCard() {
    const k = this.hov ?? (this.focused ? this.cur : null);
    if (k == null || !this.d || !this.g || k > this.d.A) return this.hideCard();
    this.card.innerHTML = this.cardHTML(k);
    this.card.classList.add("on");
    // beside the hairline, on whichever side has room, in the half of the plot away from the line there, so the moves
    // around it stay in sight. Narrow, it sits above the chart, clear of the finger that scrubs.
    const g = this.g, root = this.root.getBoundingClientRect(), chart = this.chart.getBoundingClientRect();
    const x = chart.left - root.left + g.xs[k], w = this.card.offsetWidth, h = this.card.offsetHeight, gap = 0.875 * g.rem;
    const plotTop = chart.top - root.top;
    let left, top;
    if (g.narrow) {
      left = x - w / 2;
      top = plotTop - h - 0.5 * g.rem;
    } else {
      left = x + gap;
      if (left + w > root.width) left = x - gap - w;
      top = this.ys[k] < g.mid ? plotTop + g.plotH - h - 0.25 * g.rem : plotTop + 0.25 * g.rem;
    }
    this.card.style.left = p2(clamp(left, 0, Math.max(0, root.width - w))) + "px";
    this.card.style.top = p2(top) + "px";
  }
  hideCard() { this.card.classList.remove("on"); }

  cardHTML(k) {
    const d = this.d, p = d.pts[k];
    if (!k) {
      return `<p class="eg-c-head"><b>${esc(t("analyse.graph.start"))}</b></p><p class="eg-c-ev"><b class="num">${esc(evalText(p.eval, p.win) || "0.00")}</b></p>`;
    }
    const l = p.label && labelOf(p.label);
    let h = `<p class="eg-c-head"><b class="num">${esc(p.no + (p.side === "w" ? ". " : "… ") + p.san)}</b>` +
      (l ? `<span class="eg-c-lab">${labelMark(l.id, "open")}${esc(l.word)}</span>` : "") + `</p>`;
    h += `<p class="eg-c-ev"><b class="num">${esc(evalText(p.eval, p.win))}</b>` +
      (p.loss != null && p.loss >= 0.05 ? `<span class="faint">${esc(t("analyse.graph.lost", { n: num(f1(p.loss), 1) }))}</span>` : "") + `</p>`;
    const best = p.best?.san?.[0];
    if (best && best !== p.san && p.label !== "book") {
      h += `<p class="eg-c-best">${th("analyse.graph.bestWas", { move: { html: `<b>${esc(best)}</b>` }, eval: evalText(p.best.eval) || "–" })}</p>`;
    }
    const band = d.bands.find((b) => k - 1 >= b.s && k - 1 < b.e);
    const meta = [p.acc != null ? t("analyse.graph.acc", { n: num(Math.round(p.acc)) }) : "", p.time != null ? t("analyse.graph.took", { time: timeText(p.time) }) : ""].filter(Boolean);
    h += `<p class="eg-c-meta">${band ? `<span class="label">${esc(PHASE_WORD[band.id])}</span>` : ""}${meta.map((s) => `<span class="num">${esc(s)}</span>`).join("")}</p>`;
    return h;
  }

  // ── motion ──
  // the first drawing: the data swept in left to right, each mark popping as the sweep reaches it; words fade in
  intro() {
    const mo = motion();
    if (mo === "off") return;
    const dur = SWEEP[mo], g = this.g, span = g.W || 1;
    this.anims.push(this.data.animate([{ clipPath: "inset(-2px 100% -2px 0)" }, { clipPath: "inset(-2px 0 -2px 0)" }], { duration: dur, easing: `cubic-bezier(${EASE})` }));
    for (const [el, k] of this.markEls) {
      const inner = el.firstChild, delay = dur * easeTimeAt(clamp(g.xs[k] / span, 0, 1)) * 0.92;
      const frames = mo === "expressive" ? [{ transform: "scale(0)" }, { transform: "scale(1)" }] : [{ opacity: 0 }, { opacity: 1 }];
      this.anims.push(inner.animate(frames, { duration: POP[mo], delay, easing: mo === "expressive" ? SPRING : "ease-out", fill: "backwards" }));
    }
    this.fade([this.phasesEl, this.xax, this.legend, this.yax], dur * 0.6);
    for (const el of [this.top, this.acts]) this.anims.push(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250, delay: dur * 0.7, fill: "backwards" }));
    this.anims = this.anims.filter((a) => a.playState !== "finished");
  }
  // live: the line's new stretch drawn in, from x0 (where it ended) to its new end; the … follows (its CSS transition)
  grow(x0) {
    if (motion() === "off") return;
    for (const a of this.anims) if (a.id === "grow") a.cancel();
    const W = this.g.W, x1 = this.g.xs[this.d.A];
    if (!(x1 > x0)) return;
    const a = this.data.animate([{ clipPath: `inset(-2px ${p2(Math.max(0, W - x0))}px -2px -2px)` }, { clipPath: `inset(-2px ${p2(Math.max(0, W - x1 - 2))}px -2px -2px)` }],
      { duration: GROW, easing: "ease-out" });
    a.id = "grow";
    this.anims.push(a);
    this.anims = this.anims.filter((x) => x.playState !== "finished");
  }
  // the finished analysis after a live run: the line is already there, so its marks pop in left to right and the
  // phases, the legend and the move numbers fade in
  reveal() {
    const mo = motion();
    if (mo === "off") return;
    const span = this.g.W || 1, dur = SWEEP[mo];
    for (const [el, k] of this.markEls) {
      const frames = mo === "expressive" ? [{ transform: "scale(0)" }, { transform: "scale(1)" }] : [{ opacity: 0 }, { opacity: 1 }];
      this.anims.push(el.firstChild.animate(frames, { duration: POP[mo], delay: dur * clamp(this.g.xs[k] / span, 0, 1) * 0.6, easing: mo === "expressive" ? SPRING : "ease-out", fill: "backwards" }));
    }
    this.fade([this.phasesEl, this.legend, this.data.querySelector(".eg-books")], dur * 0.6);
  }
  fade(els, dur) {
    if (motion() === "off") return;
    for (const el of els) if (el) this.anims.push(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dur, easing: "ease-out" }));
    this.anims = this.anims.filter((a) => a.playState !== "finished");
  }

  destroy() {
    if (!this.ac) return;
    this.ac.abort();
    this.ac = null;
    this.ro.disconnect();
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const a of this.anims) a.cancel();
    this.anims = [];
    if (document.activeElement === this.dd) this.dd.blur();  // closes the shared menu if it's open
    this.root.remove();
    this.d = this.g = null;
  }
}

function timeCap(times) {
  const v = times.filter((x) => x != null && x > 0).sort((a, b) => a - b);
  if (!v.length) return TIME_FLOOR;
  const q = v[Math.min(v.length - 1, Math.floor(v.length * TIME_Q))];
  return Math.max(TIME_FLOOR, Math.min(v[v.length - 1], q * TIME_OVER));
}

