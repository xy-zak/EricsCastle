// The accuracy chart (the Library, M4): one side's accuracy game by game, oldest on the left, each game a quiet ink
// dot; a smoothed trend through them in ink; and, when asked for, the same trend in each phase of the game (opening,
// middlegame, endgame) as dashed ink lines. Hovering shows our own card for a game; a click opens it (on a touch
// screen, a second tap on the same game). It looks like the eval graph: ink tones, hairlines, Allo with tabular
// figures, the card framed beside the hairline, the data swept in left to right.
//
//   const c = new AccuracyChart(host, { onPick(id), onPhases(list), phases: ["opening"], phaseKey: "g" })
//                          phaseKey: the view's key for the phase lines, named in their boxes' tooltips
//   c.set(points | null)   points, oldest first, all plain words and numbers (the view writes them):
//                          [{ id, acc, perf: n | null, phases: { opening, middlegame, endgame } (numbers or null),
//                             date: "3 Mar 2026", tick: "Mar 2026" (the x axis's word for it), head: "Won",
//                             sub: "With White against Bob", note: "Blitz" }]
//                          null: nothing drawn
//   c.phases(list)         which phase lines are drawn; c.phases() says which. onPhases(list) after the user ticks one
//   c.destroy()
// It knows nothing about games, the library or the server: plain data in, callbacks out (like EvalGraph). Every
// listener, observer, animation and frame it starts is ended by destroy().
import { esc, motion, withKey } from "../ui.js";
import { t, num } from "../i18n/i18n.js";

export const PHASES = ["opening", "middlegame", "endgame"];
const PHASE_WORD = { opening: t("library.chart.opening"), middlegame: t("library.chart.middlegame"), endgame: t("library.chart.endgame") };
// each phase's dashes, drawn in ink-2 under the trend (colour is rationed: the dashes tell them apart, and the legend
// names them)
const DASH = { opening: "1.5 3", middlegame: "6 3.5", endgame: "11 3 2 3" };
// motion (ms): the draw-in sweep, a phase line fading in
const SWEEP = { expressive: 900, calm: 420 }, FADE = { expressive: 360, calm: 200 };
const EASE = "cubic-bezier(.2, .8, .2, 1)";  // --ease
const NARROW = matchMedia("(max-width: 560px)");
const COARSE = matchMedia("(pointer: coarse)");

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const p2 = (n) => n.toFixed(2);
const f1 = (n) => num(Math.round(n * 10) / 10, 1);
const accText = (v) => (v == null ? "–" : num(Math.round(v)));

// a Gaussian moving average: each value the weighted mean of its neighbours (by their place in the whole list), so
// the trend bends with the games without chasing every one
function smooth(xs, vals, sigma) {
  return xs.map((x) => {
    let s = 0, w = 0;
    for (let j = 0; j < xs.length; j++) {
      const d = xs[j] - x;
      if (Math.abs(d) > 3 * sigma) continue;
      const k = Math.exp(-(d * d) / (2 * sigma * sigma));
      s += k * vals[j];
      w += k;
    }
    return s / w;
  });
}

// a monotone cubic through the points (Fritsch–Carlson, as the eval graph draws): smooth, never overshooting a point
function path(xs, ys) {
  const n = xs.length;
  if (!n) return "";
  if (n === 1) return `M${p2(xs[0])} ${p2(ys[0])}`;
  const s = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) s[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i] || 1);
  m[0] = s[0];
  m[n - 1] = s[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (s[i - 1] * s[i] <= 0) continue;
    const h0 = xs[i] - xs[i - 1], h1 = xs[i + 1] - xs[i];
    m[i] = (3 * (h0 + h1)) / ((2 * h1 + h0) / s[i - 1] + (h1 + 2 * h0) / s[i]);
  }
  let d = `M${p2(xs[0])} ${p2(ys[0])}`;
  for (let i = 0; i < n - 1; i++) {
    const h = (xs[i + 1] - xs[i]) / 3;
    d += `C${p2(xs[i] + h)} ${p2(ys[i] + m[i] * h)} ${p2(xs[i + 1] - h)} ${p2(ys[i + 1] - m[i + 1] * h)} ${p2(xs[i + 1])} ${p2(ys[i + 1])}`;
  }
  return d;
}

export class AccuracyChart {
  constructor(host, { onPick, onPhases, phases = [], phaseKey = "" } = {}) {
    this.onPick = onPick;
    this.onPhases = onPhases;
    this.on = new Set(phases.filter((p) => PHASES.includes(p)));
    this.d = null;      // the data, with each phase's trend
    this.g = null;      // the geometry of the last layout
    this.hov = null;    // the game under the pointer (or the keyboard's)
    this.tapped = null; // a touch screen: the game the last tap showed (a second tap opens it)
    this.key = "";      // the games drawn, to sweep in again only when they change
    this.anims = [];
    this.ac = new AbortController();
    const signal = this.ac.signal;

    const root = (this.root = document.createElement("div"));
    root.className = "ac";
    root.innerHTML = `<div class="ac-grid">
        <div class="ac-yax" aria-hidden="true"></div>
        <div class="ac-chart" role="img" tabindex="0">
          <svg class="ac-back" aria-hidden="true"></svg><svg class="ac-data" aria-hidden="true"></svg><svg class="ac-top" aria-hidden="true"></svg>
        </div>
        <div class="ac-xax" aria-hidden="true"></div>
        <div class="ac-legend">
          <span class="ac-lg" aria-hidden="true"><svg class="ac-lg-s" viewBox="0 0 18 10"><line class="ac-trend" x1="1" x2="17" y1="5" y2="5"/></svg>${esc(t("library.chart.trend"))}</span>
          <span class="ac-lg" aria-hidden="true"><svg class="ac-lg-s" viewBox="0 0 18 10"><circle class="ac-pt" cx="9" cy="5" r="2.5"/></svg>${esc(t("library.chart.game"))}</span>
          <span class="ac-tgs" role="group" aria-label="${esc(t("library.chart.phases"))}">${PHASES.map((p) =>
            `<label class="check ac-tg" data-tip="${esc(phaseKey ? withKey(t("library.chart.phaseTip", { phase: PHASE_WORD[p] }), phaseKey) : t("library.chart.phaseTip", { phase: PHASE_WORD[p] }))}"><input type="checkbox" data-phase="${p}">` +
            `<svg class="ac-lg-s" viewBox="0 0 18 10" aria-hidden="true"><line class="ac-ph" x1="1" x2="17" y1="5" y2="5" stroke-dasharray="${DASH[p]}"/></svg>${esc(PHASE_WORD[p])}</label>`).join("")}</span>
        </div>
      </div>
      <div class="ac-card" aria-hidden="true"></div>`;
    const $ = (s) => root.querySelector(s);
    this.chart = $(".ac-chart");
    [this.back, this.data, this.top] = this.chart.querySelectorAll("svg");
    this.yax = $(".ac-yax");
    this.xax = $(".ac-xax");
    this.card = $(".ac-card");
    this.boxes = [...root.querySelectorAll("[data-phase]")];
    this.boxes.forEach((b) => {
      b.checked = this.on.has(b.dataset.phase);
      b.addEventListener("change", () => {
        this.toggle(b.dataset.phase, b.checked);
        this.onPhases?.(this.phases());
      }, { signal });
    });

    // pointing: a mouse hovers and clicks; a finger scrubs, and a second tap on the game it shows opens it
    const c = this.chart;
    let press = null;
    c.addEventListener("pointermove", (e) => {
      if (!this.d) return;
      if (e.pointerType === "mouse" || press?.id === e.pointerId) {
        const i = this.at(e.clientX);
        if (press && i !== press.i) press.moved = true;
        this.hover(i);
      }
    }, { signal });
    c.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") { press = null; this.hover(null); } }, { signal });
    c.addEventListener("pointerdown", (e) => {
      if (!this.d || (e.pointerType === "mouse" && e.button !== 0)) return;
      const i = this.at(e.clientX);
      press = { id: e.pointerId, touch: e.pointerType !== "mouse", i, again: this.tapped === i, moved: false };
      if (press.touch) {
        try { c.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
        this.hover(i);
      }
    }, { signal });
    c.addEventListener("pointerup", (e) => {
      const p = press;
      if (!p || p.id !== e.pointerId) return;
      press = null;
      const i = this.at(e.clientX);
      if (!p.touch) return this.pick(i);
      if (p.again && !p.moved && i === p.i) return this.pick(i);
      this.tapped = i;  // the card stays; tap it again to open
    }, { signal });
    c.addEventListener("pointercancel", () => { if (press?.touch) this.hover(null); press = null; this.tapped = null; }, { signal });
    // the keyboard, while the chart has focus: ← → (Home, End) walk the games, Enter opens one, Esc lets go
    c.addEventListener("keydown", (e) => {
      if (!this.d || e.ctrlKey || e.metaKey || e.altKey) return;
      const n = this.d.pts.length, i = this.hov;
      const to = { ArrowLeft: i == null ? n - 1 : i - 1, ArrowRight: i == null ? n - 1 : i + 1, Home: 0, End: n - 1 }[e.key];
      if (to != null) this.hover(clamp(to, 0, n - 1));
      else if (e.key === "Enter" && i != null) this.pick(i);
      else if (e.key === "Escape" && i != null) this.hover(null);
      else return;
      e.preventDefault();  // the app's keys leave it alone
    }, { signal });
    c.addEventListener("blur", () => { if (!press) this.hover(null); }, { signal });

    host.appendChild(root);
    this.size = [0, 0];
    this.ro = new ResizeObserver(() => {
      const r = this.chart.getBoundingClientRect();
      if (r.width === this.size[0] && r.height === this.size[1]) return;
      this.size = [r.width, r.height];
      this.layout();
    });
    this.ro.observe(this.chart);
  }

  // ── data ──
  set(points) {
    this.hover(null);
    this.tapped = null;
    if (!Array.isArray(points) || !points.length) {
      this.d = null;
      this.key = "";
      this.chart.setAttribute("aria-label", "");
      this.layout();
      return;
    }
    const pts = points.map((p, i) => ({ ...p, i, phases: p.phases || {} }));
    const n = pts.length, sigma = clamp(n / 10, 1.5, 25);
    const xs = pts.map((p) => p.i);
    const trend = smooth(xs, pts.map((p) => p.acc), sigma);
    // each phase's trend through the games that reached it (three at least, or there's no line to draw)
    const lines = {};
    for (const ph of PHASES) {
      const with_ = pts.filter((p) => p.phases[ph] != null);
      lines[ph] = with_.length >= 3 ? { at: with_.map((p) => p.i), v: smooth(with_.map((p) => p.i), with_.map((p) => p.phases[ph]), sigma) } : null;
    }
    // the y axis from 100 down to a round number under the lowest value (phases included, so ticking one doesn't
    // move the axis), never higher than 60
    let min = 100;
    for (const p of pts) {
      min = Math.min(min, p.acc);
      for (const ph of PHASES) if (p.phases[ph] != null) min = Math.min(min, p.phases[ph]);
    }
    const lo = clamp(Math.floor((min - 4) / 10) * 10, 0, 60), range = 100 - lo;
    const step = range <= 40 ? 10 : range <= 60 ? 20 : 25;
    const ticks = [];
    for (let v = 100; v >= lo - 0.01; v -= step) ticks.push(Math.round(v));
    const key = pts.map((p) => p.id).join(" ");
    const fresh = key !== this.key;
    this.key = key;
    this.d = { pts, trend, lines, lo, ticks };
    const avg = pts.reduce((a, p) => a + p.acc, 0) / n;
    this.chart.setAttribute("aria-label", t("library.chart.aria", { n, count: num(n), first: pts[0].date || "?", last: pts[n - 1].date || "?",
      avg: f1(avg), from: f1(trend[0]), to: f1(trend[n - 1]) }));
    this.boxes.forEach((b) => {
      b.disabled = !lines[b.dataset.phase];
      b.closest(".ac-tg").classList.toggle("ac-none", b.disabled);
    });
    this.layout(true, fresh);
  }

  phases(list) {
    if (list === undefined) return PHASES.filter((p) => this.on.has(p));
    this.on = new Set(list.filter((p) => PHASES.includes(p)));
    this.boxes.forEach((b) => (b.checked = this.on.has(b.dataset.phase)));
    if (this.d && this.g) this.renderPhases();
    return this.phases();
  }

  toggle(ph, on) {
    if (on) this.on.add(ph); else this.on.delete(ph);
    if (!this.d || !this.g) return;
    this.renderPhases();
    const el = this.data.querySelector(`.ac-ph-${ph}`), mo = motion();
    if (on && el && mo !== "off") this.anims.push(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE[mo], easing: EASE }));
    this.anims = this.anims.filter((a) => a.playState !== "finished");
  }

  // ── geometry ──
  at(clientX) {
    const g = this.g;
    if (!g || !this.d) return 0;
    const r = this.chart.getBoundingClientRect();
    return clamp(Math.round((clientX - r.left - g.padX) / (g.step || 1)), 0, this.d.pts.length - 1);
  }
  y(v) {
    const g = this.g;
    return g.padY + (1 - (v - this.d.lo) / (100 - this.d.lo)) * (g.H - 2 * g.padY);
  }

  // layout(): measure, then draw everything (swept in when the games are new). Also on every resize.
  layout(force = false, sweep = false) {
    const W = this.chart.clientWidth, H = this.chart.clientHeight;
    if (!this.d) {
      this.g = null;
      this.back.innerHTML = this.data.innerHTML = this.top.innerHTML = this.yax.innerHTML = this.xax.innerHTML = "";
      this.root.classList.add("ac-empty");
      return;
    }
    this.root.classList.remove("ac-empty");
    if (!W || !H) return;
    if (!force && this.g && this.g.W === W && this.g.H === H) return;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const n = this.d.pts.length, narrow = NARROW.matches;
    const padX = rem * 0.5, padY = rem * 0.4;
    const step = n > 1 ? (W - 2 * padX) / (n - 1) : 0;
    const xs = this.d.pts.map((p) => (n > 1 ? padX + p.i * step : W / 2));
    this.g = { W, H, rem, narrow, padX, padY, step, xs, r: clamp(step / 3, narrow ? 1.5 : 1.75, narrow ? 2.5 : 3) };

    // the hairlines and their numbers
    this.back.innerHTML = this.d.ticks.map((v) => `<line class="ac-tick" x1="0" x2="${p2(W)}" y1="${p2(this.y(v))}" y2="${p2(this.y(v))}"/>`).join("");
    this.yax.innerHTML = this.d.ticks.map((v) => `<span class="num" style="top:${p2(this.y(v))}px">${v}</span>`).join("");
    // the dates under it: where the word changes (a new month, say), as far apart as there's room for
    let lastX = -Infinity, lastTick = null, xh = "";
    for (const p of this.d.pts) {
      if (!p.tick || p.tick === lastTick) continue;
      lastTick = p.tick;
      const x = xs[p.i];
      if (x - lastX < rem * (narrow ? 4.75 : 5.5) || x > W - rem * 1.5 && lastX > -Infinity) continue;
      lastX = x;
      xh += `<span style="left:${p2(x)}px">${esc(p.tick)}</span>`;
    }
    this.xax.innerHTML = xh;

    // the data: the phase lines under the trend, the games' dots over it
    const trend = path(xs, this.d.trend.map((v) => this.y(v)));
    this.data.innerHTML = `<g class="ac-phs"></g><path class="ac-trend" d="${trend}"/>` +
      `<g class="ac-pts">${this.d.pts.map((p) => `<circle class="ac-pt" cx="${p2(xs[p.i])}" cy="${p2(this.y(p.acc))}" r="${p2(this.g.r)}"/>`).join("")}</g>`;
    this.renderPhases();
    this.top.innerHTML = `<line class="ac-hl"/><circle class="ac-hp" r="${p2(narrow ? 3.5 : 4)}"/>`;
    this.marker();
    this.showCard();
    if (sweep) this.intro();
  }

  renderPhases() {
    const g = this.g;
    this.data.querySelector(".ac-phs").innerHTML = PHASES.filter((ph) => this.on.has(ph) && this.d.lines[ph]).map((ph) => {
      const l = this.d.lines[ph];
      return `<path class="ac-ph ac-ph-${ph}" stroke-dasharray="${DASH[ph]}" d="${path(l.at.map((i) => g.xs[i]), l.v.map((v) => this.y(v)))}"/>`;
    }).join("");
  }

  // ── the game under the pointer: a hairline, its dot ringed, and the card ──
  hover(i) {
    if (i === this.hov) return;
    this.hov = i;
    this.marker();
    this.showCard();
  }
  pick(i) {
    const p = this.d?.pts[i];
    if (p) this.onPick?.(p.id);
  }
  marker() {
    const line = this.top.querySelector(".ac-hl"), dot = this.top.querySelector(".ac-hp");
    if (!line) return;
    const on = this.hov != null && this.d && this.g;
    line.style.display = dot.style.display = on ? "" : "none";
    if (!on) return;
    const p = this.d.pts[this.hov], x = p2(this.g.xs[p.i]);
    line.setAttribute("x1", x); line.setAttribute("x2", x);
    line.setAttribute("y1", "0"); line.setAttribute("y2", p2(this.g.H));
    dot.setAttribute("cx", x); dot.setAttribute("cy", p2(this.y(p.acc)));
  }

  showCard() {
    const i = this.hov;
    if (i == null || !this.d || !this.g) return this.card.classList.remove("on");
    const p = this.d.pts[i];
    const ph = PHASES.map((k) => `<span><span class="label">${esc(PHASE_WORD[k])}</span> <span class="num">${accText(p.phases[k])}</span></span>`).join("");
    this.card.innerHTML =
      `<p class="ac-c-head"><b>${esc(p.date || "?")}</b>${p.head ? `<span>${esc(p.head)}</span>` : ""}</p>` +
      (p.sub ? `<p class="ac-c-sub">${esc(p.sub)}</p>` : "") +
      `<p class="ac-c-acc"><span><span class="label">${esc(t("library.chart.accuracy"))}</span> <b class="num">${f1(p.acc)}</b></span>` +
      (p.perf != null ? `<span><span class="label">${esc(t("library.chart.perf"))}</span> <b class="num">≈${p.perf}</b></span>` : "") + `</p>` +
      `<p class="ac-c-ph">${ph}</p>` +
      `<p class="ac-c-meta">${p.note ? `<span>${esc(p.note)}</span>` : ""}<span>${esc(t(COARSE.matches ? "library.chart.tapOpen" : "library.chart.clickOpen"))}</span></p>`;
    this.card.classList.add("on");
    // beside the hairline, on whichever side has room, in the half of the plot away from the dot; narrow, above it
    const g = this.g, root = this.root.getBoundingClientRect(), chart = this.chart.getBoundingClientRect();
    const x = chart.left - root.left + g.xs[p.i], w = this.card.offsetWidth, h = this.card.offsetHeight, gap = 0.875 * g.rem;
    const top0 = chart.top - root.top;
    let left, top;
    if (g.narrow) {
      // above the chart, clear of the finger; under it when that would be off the top of the window (or under a bar)
      left = x - w / 2;
      top = chart.top - h - 0.5 * g.rem < 7 * g.rem ? top0 + g.H + 0.5 * g.rem : top0 - h - 0.5 * g.rem;
    } else {
      left = x + gap;
      if (left + w > root.width) left = x - gap - w;
      top = this.y(p.acc) < g.H / 2 ? top0 + g.H - h : top0;
    }
    this.card.style.left = p2(clamp(left, 0, Math.max(0, root.width - w))) + "px";
    this.card.style.top = p2(top) + "px";
  }

  // ── motion: the data swept in left to right, the words faded in ──
  intro() {
    const mo = motion();
    if (mo === "off") return;
    for (const a of this.anims) a.cancel();
    this.anims = [
      this.data.animate([{ clipPath: "inset(-4px 100% -4px 0)" }, { clipPath: "inset(-4px 0 -4px 0)" }], { duration: SWEEP[mo], easing: EASE }),
      ...[this.yax, this.xax].map((el) => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: SWEEP[mo] * 0.6, easing: "ease-out" })),
    ];
  }

  destroy() {
    if (!this.ac) return;
    this.ac.abort();
    this.ac = null;
    this.ro.disconnect();
    for (const a of this.anims) a.cancel();
    this.anims = [];
    this.root.remove();
    this.d = this.g = null;
  }
}
