// The board's arrow layer: one SVG over the pieces, 800×800 user units (100 a square).
// An arrow is a thin stroke with an open chevron for a head, drawn in the board's line weight. It starts at the edge
// of the piece it is about, which gets an outline in the arrow's colour (on an empty square: a filled dot on the
// centre instead), and points at a ring on the centre of its last square. The user's own arrows are straight; the
// engine's (its lines, hints: wave: true) run straight for a moment, ease into a wave of fixed wavelength and height,
// and ease out again to come in straight to the head. The wave's phase is counted from the centre of the first
// square, so arrows from one square in one direction wave as one line and overlap exactly.
// An arrow draws itself like a pen: the outline is swept round the piece along a soft gradient front, starting and
// ending where the line leaves it, then the line grows out from there to the head and the ring pops on. Going, the
// ring goes, the line un-grows back to the piece and the outline unwinds. When the set changes the arrows that leave
// go first and the new ones draw after; an arrow that comes back while still going draws again from where it is. All
// of it runs as Web Animations, so it can be paused, finished and waited for like the rest of the board's motion.
//
// list items: { from, to, colour, wave?, strength? }. strength (0–1) grades the arrow from weak (mostly transparent)
// to strong (opaque), in the same colour: the engine's lines, weakest to best. A change of strength alone fades over.

const NS = "http://www.w3.org/2000/svg";
const LINE = 4;                   // the stroke, in user units: the width of the mark rings and the pieces' outlines
const HEAD_L = 19, HEAD_W = 13;   // the chevron: its depth along the arrow and its half-width across it
const DOT = 7, RING = 8;          // an empty source's filled dot and the target's ring (to the middle of its stroke)
// the piece's outline: a ring from 2.4 to 6.6 units outside its silhouette (the blur's 25% and 3% contours); the line
// starts on the outline's middle, so the two join
const BLUR = 3.5, OUTLINE_MID = 4.5;
const TIP = 17;                   // the head stops this far short of the target's centre, clear of its ring
const WAVE = 40, AMP = 4.5;       // a wave's wavelength and height: the same for every wavy arrow
const CALM_IN = 16, CALM_OUT = 8; // the straight runs before the wave starts and between its end and the head (less on short arrows)
const FEATHER = 70;               // how long the gradient front of the growing arrow is
const SWEEP_R = 36, SWEEP_SOFT = 5; // the outline's sweep: a pie this far round the square's centre, its front blurred this much
let uid = 0;

// Each piece's silhouette as a radius per direction from its square's centre (in square units, 2° apart), measured
// once from the sprite: the line starts where the piece ends. Until it has loaded, lines start a fixed way out.
const RAYS = 180, RES = 200;
let profiles = null, loading = null;
function loadProfiles(sprite, view) {
  return (loading ||= (async () => {
    const doc = new DOMParser().parseFromString(await (await fetch(sprite)).text(), "image/svg+xml");
    const out = {};
    const k = view.size / 100, cx = view.x + 50 * k, cy = view.y + 50 * k;  // the square's centre, in symbol units
    const c = document.createElement("canvas");
    c.width = c.height = RES;
    const x = c.getContext("2d", { willReadFrequently: true });
    for (const sym of doc.querySelectorAll("symbol")) {
      const img = new Image();
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(
        `<svg xmlns="${NS}" viewBox="0 0 100 100" width="${RES}" height="${RES}" fill="#000" stroke="#000" color="#000">${sym.innerHTML}</svg>`);
      await img.decode();
      x.clearRect(0, 0, RES, RES);
      x.drawImage(img, 0, 0);
      const px = x.getImageData(0, 0, RES, RES).data, r = new Float32Array(RAYS);
      for (let i = 0; i < RAYS; i++) {
        const t = (i / RAYS) * 2 * Math.PI, dx = Math.cos(t), dy = Math.sin(t);
        for (let d = 0; d < 75; d += 0.5) {
          const u = Math.round(((cx + dx * d) * RES) / 100), v = Math.round(((cy + dy * d) * RES) / 100);
          if (u >= 0 && v >= 0 && u < RES && v < RES && px[(v * RES + u) * 4 + 3] > 100) r[i] = d / k;
        }
      }
      out[sym.id] = r;
    }
    profiles = out;
  })().catch(() => { profiles = {}; }));
}
// how far a piece reaches from its centre at angle (radians, screen y down): the widest of the nearest three rays
function reach(code, angle) {
  const r = profiles?.[code];
  if (!r) return 30;
  const i = Math.round(((angle / (2 * Math.PI)) * RAYS + RAYS) % RAYS);
  return Math.max(r[(i + RAYS - 1) % RAYS], r[i % RAYS], r[(i + 1) % RAYS]);
}

export const ARROW_COLOURS = ["ink", "green", "blue", "orange", "pink", "violet", "cyan", "faint"];

// strength 0–1 → the arrow's opacity: 1 is opaque, 0 a faint 20%. The whole arrow fades as one, so where its line
// meets its outline nothing doubles up.
export const strengthOpacity = (strength) => +(0.2 + 0.8 * Math.min(1, Math.max(0, strength))).toFixed(3);

const key = (a) => a.from + a.to + (a.colour || "green") + (a.wave ? "~" : "");
const f1 = (v) => v.toFixed(1);
const smooth = (e) => e * e * (3 - 2 * e);

export class Arrows {
  // svg: the layer; xy(square) → [column, row] on screen. pieces: { at(square) → code | null, sprite (URL of
  // pieces.svg), view: { x, y, size } (how the board draws a piece in its square: its viewBox) }
  constructor(svg, xy, pieces = null) {
    this.svg = svg;
    this.xy = xy;
    this.pieces = pieces;
    this.id = `ar${++uid}`;
    this.shown = new Map();  // key → arrow ({ a, g, shaft, head, src, pc, dst, code, wipe, mask, geo, anim, dotAnims })
    this.going = new Map();  // key → arrow, on its way out
    this.preview = null;
    this.n = 0;
    // the front: opaque behind x = −FEATHER, clear past 0, in each wipe's own (moving) coordinates
    this.defs = document.createElementNS(NS, "defs");
    this.defs.innerHTML = `<linearGradient id="${this.id}-f" gradientUnits="userSpaceOnUse" x1="${-FEATHER}" y1="0" x2="0" y2="0">` +
      `<stop offset="0" stop-color="#fff"/><stop offset=".55" stop-color="#fff" stop-opacity=".5"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>` +
      // the outline: two contours of the blurred silhouette make a round-cornered ring, painted with the piece's own
      // (arrow-coloured, spread) paint so it needs no colour of its own
      `<filter id="${this.id}-o" x="-30%" y="-30%" width="160%" height="160%">` +
      `<feGaussianBlur in="SourceAlpha" stdDeviation="${BLUR}" result="b"/>` +
      `<feComponentTransfer in="b" result="o"><feFuncA type="linear" slope="60" intercept="-1.3"/></feComponentTransfer>` +
      `<feComponentTransfer in="b" result="i"><feFuncA type="linear" slope="20" intercept="-4.5"/></feComponentTransfer>` +
      `<feComposite in="o" in2="i" operator="out" result="ring"/>` +
      `<feMorphology in="SourceGraphic" operator="dilate" radius="9" result="paint"/>` +
      `<feComposite in="paint" in2="ring" operator="in"/></filter>` +
      // the soft front of the outline's sweep (a filter region in board units: the pie's stroke is outside its bbox)
      `<filter id="${this.id}-s" filterUnits="userSpaceOnUse" x="-100" y="-100" width="1000" height="1000"><feGaussianBlur stdDeviation="${SWEEP_SOFT}"/></filter>`;
    svg.appendChild(this.defs);
    if (pieces && !profiles) loadProfiles(pieces.sprite, pieces.view).then(() => this.svg.isConnected && this.refresh(true));
  }

  // to: where the head points, [column, row] (fractional while the preview glides); the target square's by default
  geometry(a, code, to = this.xy(a.to)) {
    const [x0, y0] = this.xy(a.from), [x1, y1] = to;
    const cx = x0 * 100 + 50, cy = y0 * 100 + 50, bx = x1 * 100 + 50, by = y1 * 100 + 50;
    const dist = Math.hypot(bx - cx, by - cy) || 1, ux = (bx - cx) / dist, uy = (by - cy) / dist, nx = -uy, ny = ux;
    // from the middle of the piece's outline (keeping room for a short line and its head), or from the centre
    const start = code ? Math.min(reach(code, Math.atan2(uy, ux)) + OUTLINE_MID, dist - TIP - HEAD_L - 8) : 0;
    const sx = cx + ux * start, sy = cy + uy * start;
    const len = dist - TIP - start, tx = sx + ux * len, ty = sy + uy * len;
    let d = `M${f1(sx)} ${f1(sy)} `;
    // a wave between the straight runs, easing in and out at each end. Too short for the full straight runs, they
    // shrink to keep room for it. Its phase is fixed by the distance from the square's centre (a crest 55 units out,
    // the middle of a one-square arrow), not by the arrow's length: two arrows from one square in one direction lie
    // on one another until the shorter one eases out to its head.
    const room = len - HEAD_L, short = room < CALM_IN + CALM_OUT + WAVE / 2;
    const w0 = short ? Math.min(CALM_IN, room * 0.2) : CALM_IN, w1 = room - (short ? Math.min(CALM_OUT, room * 0.1) : CALM_OUT);
    if (a.wave && w1 - w0 >= 6) {
      const span = w1 - w0, ramp = Math.min(WAVE / 2, span / 4), step = Math.min(2, span / 10);
      d += `L${f1(sx + ux * w0)} ${f1(sy + uy * w0)} `;
      for (let t = step; t < span; t += step) {
        const at = w0 + t, off = AMP * Math.sin((2 * Math.PI * (start + at - 45)) / WAVE) * smooth(Math.min(1, t / ramp, (span - t) / ramp));
        d += `L${f1(sx + ux * at + nx * off)} ${f1(sy + uy * at + ny * off)} `;
      }
    }
    d += `L${f1(tx)} ${f1(ty)}`;
    const hx = tx - ux * HEAD_L, hy = ty - uy * HEAD_L;
    const head = `M${f1(hx + nx * HEAD_W)} ${f1(hy + ny * HEAD_W)} L${f1(tx)} ${f1(ty)} L${f1(hx - nx * HEAD_W)} ${f1(hy - ny * HEAD_W)}`;
    // the wipe runs along the arrow from just behind the start to past the tip by the front's length
    const ox = sx - ux * LINE, oy = sy - uy * LINE, run = len + LINE * 2 + FEATHER;
    const deg = f1((Math.atan2(uy, ux) * 180) / Math.PI);
    return { d, head, run, wipe: (g) => `translate(${f1(ox)}px, ${f1(oy)}px) rotate(${deg}deg) translateX(${f1(g * run)}px)`, ox, oy, ux, uy, cx, cy, bx, by, x0, y0, deg };
  }

  build(a, cls) {
    const el = (tag, attrs) => {
      const e = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      return e;
    };
    // the line (shaft and head) is masked by its wipe, the outline (or dot) by its sweep; the ring is unmasked
    const g = el("g", {}), line = el("g", {}), from = el("g", {});
    const shaft = el("path", { class: "ar-shaft" }), head = el("path", { class: "ar-head" });
    const src = el("circle", { class: "ar-src", r: DOT }), dst = el("circle", { class: "ar-dot ar-dst", r: RING });
    const pc = el("use", { class: "ar-pc", filter: `url(#${this.id}-o)` });
    line.append(shaft, head);
    from.append(pc, src);
    g.append(from, line, dst);
    const n = ++this.n, mid = `${this.id}-m${n}`, sid = `${this.id}-w${n}`;
    const mask = el("mask", { id: mid, maskUnits: "userSpaceOnUse", x: -100, y: -100, width: 1000, height: 1000 });
    const wipe = el("rect", { x: -2000, y: -100, width: 2000, height: 200, fill: `url(#${this.id}-f)` });
    mask.appendChild(wipe);
    // the sweep: a pie drawn as one dash of a fat circle's stroke (pathLength 100: dashoffset 100 hides it, 0 shows it all)
    const smask = el("mask", { id: sid, maskUnits: "userSpaceOnUse", x: -100, y: -100, width: 1000, height: 1000 });
    const sweep = el("circle", { r: SWEEP_R, pathLength: 100, fill: "none", stroke: "#fff", "stroke-width": SWEEP_R * 2, "stroke-dasharray": "100 100", filter: `url(#${this.id}-s)` });
    smask.appendChild(sweep);
    this.defs.append(mask, smask);
    line.setAttribute("mask", `url(#${mid})`);
    from.setAttribute("mask", `url(#${sid})`);
    const s = { a, g, shaft, head, src, pc, dst, code: null, wipe, mask, sweep, smask, geo: null, anim: null, sweepAnim: null, dotAnims: [] };
    this.dress(s, a, cls);
    return s;
  }

  dress(s, a, cls = "") {
    s.a = a;
    s.g.setAttribute("class", `ar c-${a.colour || "green"}${a.wave ? " ar-wave" : ""}${cls ? " " + cls : ""}`);
    if (a.strength != null) s.g.style.opacity = strengthOpacity(a.strength);
    else s.g.style.removeProperty("opacity");
  }

  place(s, to) {
    s.code = this.pieces?.at(s.a.from) || null;
    s.geo = this.geometry(s.a, s.code, to);
    s.shaft.setAttribute("d", s.geo.d);
    s.head.setAttribute("d", s.geo.head);
    for (const [c, x, y] of [[s.src, s.geo.cx, s.geo.cy], [s.dst, s.geo.bx, s.geo.by]]) {
      c.setAttribute("cx", f1(x));
      c.setAttribute("cy", f1(y));
    }
    s.sweep.setAttribute("cx", f1(s.geo.cx));
    s.sweep.setAttribute("cy", f1(s.geo.cy));
    s.sweep.setAttribute("transform", `rotate(${s.geo.deg} ${f1(s.geo.cx)} ${f1(s.geo.cy)})`);  // it starts and ends where the line leaves
    s.src.style.display = s.code ? "none" : "";
    s.pc.style.display = s.code ? "" : "none";
    if (s.code) {  // the piece again, exactly over the board's, for its outline
      const v = this.pieces.view, k = 100 / v.size;
      s.pc.setAttribute("href", `${this.pieces.sprite}#${s.code}`);
      s.pc.setAttribute("x", f1(s.geo.x0 * 100 - v.x * k));
      s.pc.setAttribute("y", f1(s.geo.y0 * 100 - v.y * k));
      s.pc.setAttribute("width", +(100 * k).toFixed(3));
      s.pc.setAttribute("height", +(100 * k).toFixed(3));
    }
  }
  // how far the wipe is along its run right now (0–1), mid-animation too
  grown(s) {
    if (!s.geo) return 0;
    const m = new DOMMatrixReadOnly(getComputedStyle(s.wipe).transform);
    return Math.min(1, Math.max(0, ((m.e - s.geo.ox) * s.geo.ux + (m.f - s.geo.oy) * s.geo.uy) / s.geo.run));
  }

  // move the wipe to g (1: all shown, 0: none) from wherever it is now: over ms after delay, or at once (p null).
  // Returns the time it ends, or 0 when there is nothing to animate.
  wipeTo(s, g, p, ms = 0, delay = 0, easing = "linear") {
    const from = p ? this.grown(s) : g;
    s.anim?.cancel();
    s.anim = null;
    const end = s.geo.wipe(g);
    s.wipe.style.transform = end;
    if (!p || Math.abs(from - g) < 0.001) return 0;
    const duration = ms * Math.abs(g - from);
    s.anim = s.wipe.animate({ transform: [s.geo.wipe(from), end] }, { duration, delay, easing, fill: "backwards" });
    return delay + duration;
  }

  // how much of the outline is drawn right now (0–1), mid-animation too
  swept(s) { return Math.min(1, Math.max(0, 1 - parseFloat(getComputedStyle(s.sweep).strokeDashoffset) / 100)); }

  // sweep the outline (or dot) to v (1: drawn all round, 0: none) from wherever it is now, like wipeTo
  sweepTo(s, v, p, ms = 0, delay = 0, easing = "linear") {
    const from = p ? this.swept(s) : v;
    s.sweepAnim?.cancel();
    s.sweepAnim = null;
    s.sweep.style.strokeDashoffset = 100 - v * 100;
    if (!p || Math.abs(from - v) < 0.001) return 0;
    const duration = ms * Math.abs(v - from);
    s.sweepAnim = s.sweep.animate({ strokeDashoffset: [100 - from * 100, 100 - v * 100] }, { duration, delay, easing, fill: "backwards" });
    return delay + duration;
  }

  // the ring on the target (after delay, popping on the spring) or off (quickly), from wherever it is now; p null: at
  // once. Returns the time it ends.
  ringTo(s, on, p, delay = 0) {
    const now = p ? +getComputedStyle(s.dst).opacity : on ? 1 : 0;
    for (const a of s.dotAnims) a.cancel();
    s.dotAnims = [];
    const v = on ? 1 : 0;
    s.dst.style.opacity = v;
    s.dst.style.scale = v ? "" : "0";
    if (!p || Math.abs(now - v) < 0.01) return 0;
    const o = on ? { duration: p.mode === "expressive" ? 380 : 160, delay, easing: p.spring, fill: "backwards" } : { duration: 110, delay, easing: "ease-in", fill: "backwards" };
    s.dotAnims.push(s.dst.animate({ opacity: [now, v], scale: [now, v] }, o));
    return delay + o.duration;
  }

  // draw the whole arrow in from wherever it is: the outline sweeps round, the line grows out of it once it is nearly
  // closed, and the ring pops on as the line arrives. Returns nothing; everything is a Web Animation.
  drawIn(s, p, delay = 0) {
    const t = this.times(p);
    const swept = this.sweepTo(s, 1, p, t.sweep, delay, "cubic-bezier(.45,0,.75,.9)");
    const lineAt = swept ? delay + (swept - delay) * 0.85 : delay;
    const grown = this.wipeTo(s, 1, p, t.grow, lineAt, p?.ease);
    this.ringTo(s, true, p, grown ? lineAt + (grown - lineAt) * 0.92 : lineAt);
  }
  // the reverse: the ring goes, the line un-grows to the piece, and the outline unwinds back to where the line left it
  // as the line gets there. Returns the animations (none if it was already gone).
  drawOut(s, p) {
    const t = this.times(p), ease = "cubic-bezier(.5,0,.75,0)";
    const ringOff = this.ringTo(s, false, p), lineAt = ringOff * 0.7;
    const grown = this.wipeTo(s, 0, p, t.shrink, lineAt, ease);
    this.sweepTo(s, 0, p, t.sweep * 0.8, grown ? lineAt + (grown - lineAt) * 0.55 : lineAt, ease);
    return [s.anim, s.sweepAnim, ...s.dotAnims].filter(Boolean);
  }
  times(p) {
    const ex = p?.mode === "expressive";
    return { sweep: ex ? 320 : 170, grow: ex ? 520 : 260, shrink: ex ? 300 : 170 };
  }
  // shown at once, all drawn
  drawn(s) {
    this.wipeTo(s, 1, null);
    this.sweepTo(s, 1, null);
    this.ringTo(s, true, null);
  }

  remove(s) {
    s.anim?.cancel();
    s.sweepAnim?.cancel();
    for (const a of s.dotAnims) a.cancel();
    s.g.remove();
    s.mask.remove();
    s.smask.remove();
  }

  // list: [{ from, to, colour, wave, strength }]; p: the motion preset (null: none), animate: false to just show them
  render(list, p, animate = true) {
    const want = new Map(list.filter((a) => a && a.from && a.to && a.from !== a.to).map((a) => [key(a), a]));
    const anim = animate ? p : null;

    // first the ones that go: the ring goes, the line un-grows to the piece, the outline unwinds, and they are removed
    let leaving = 0;
    for (const [k, s] of [...this.shown]) {
      if (want.has(k)) continue;
      this.shown.delete(k);
      if (!anim) { this.remove(s); continue; }
      s.g.classList.add("ar-out");
      this.going.set(k, s);
      const anims = this.drawOut(s, anim);
      if (!anims.length) { this.going.delete(k); this.remove(s); continue; }
      // the new ones may start once the old lines are in (the outlines unwind as they draw)
      leaving = Math.max(leaving, ...[s.anim, s.dotAnims[0]].filter(Boolean).map((a) => a.effect.getComputedTiming().endTime));
      Promise.all(anims.map((a) => a.finished)).then(() => { if (this.going.get(k) === s) { this.going.delete(k); this.remove(s); } }, () => {});
    }
    // then the ones that stay (a new strength fades over), come back (draw on from where they are) or arrive (draw once
    // the leavers have mostly gone)
    for (const [k, a] of want) {
      let s = this.shown.get(k);
      if (s) { this.dress(s, a); continue; }
      s = this.going.get(k);
      if (s) {
        this.going.delete(k);
        this.dress(s, a);
        s.g.classList.remove("ar-out");
        this.shown.set(k, s);
        this.drawIn(s, anim);
        continue;
      }
      s = this.build(a);
      this.place(s);
      this.svg.appendChild(s.g);
      this.shown.set(k, s);
      if (anim) { this.wipeTo(s, 0, null); this.sweepTo(s, 0, null); this.ringTo(s, false, null); }
      this.drawIn(s, anim, leaving * 0.85);
    }
    // stacked in list order (the last on top), whatever order they arrived in; the preview stays above them all
    const order = [...want.keys()].map((k) => this.shown.get(k).g);
    const now = [...this.svg.children].filter((el) => order.includes(el));
    if (now.some((el, i) => el !== order[i])) {
      for (const g of order) this.svg.appendChild(g);
      if (this.preview) this.svg.appendChild(this.preview.g);
    }
  }

  // the arrow being drawn with the right button (not kept until the button comes up). It first appears where it points;
  // after that its head glides after the pointer's square (an exponential ease, a time constant of 60 ms expressive,
  // 40 ms calm; p null: it jumps), so it follows the mouse smoothly instead of snapping square to square.
  showPreview(a, p = null) {
    if (!a || a.from === a.to) { this.clearPreview(); return; }
    const fresh = !this.preview || this.preview.a.from !== a.from;
    if (!this.preview) {
      this.preview = this.build(a, "ar-preview");
      this.svg.appendChild(this.preview.g);
    }
    const pv = this.preview;
    this.dress(pv, a, "ar-preview");
    pv.target = this.xy(a.to);
    pv.tau = p ? (p.mode === "expressive" ? 60 : 40) : 0;
    if (fresh || !pv.tau || !pv.at) {
      cancelAnimationFrame(pv.raf);
      pv.raf = 0;
      pv.at = [...pv.target];
      this.placePreview();
      return;
    }
    if (pv.raf) return;
    let last = performance.now();
    const step = (now) => {
      if (this.preview !== pv) return;
      const k = 1 - Math.exp(-Math.max(0, now - last) / pv.tau);
      last = now;
      pv.at = pv.at.map((v, i) => v + (pv.target[i] - v) * k);
      const done = Math.hypot(pv.at[0] - pv.target[0], pv.at[1] - pv.target[1]) < 0.004;
      if (done) pv.at = [...pv.target];
      this.placePreview();
      pv.raf = done ? 0 : requestAnimationFrame(step);
    };
    pv.raf = requestAnimationFrame(step);
  }
  placePreview() {
    const pv = this.preview;
    // never shorter than a square's worth, so a head gliding past its tail doesn't fold the arrow over
    const [x0, y0] = this.xy(pv.a.from), dx = pv.at[0] - x0, dy = pv.at[1] - y0, d = Math.hypot(dx, dy);
    const to = d >= 0.75 ? pv.at : d === 0 ? pv.target : [x0 + (dx / d) * 0.75, y0 + (dy / d) * 0.75];
    this.place(pv, to);
    this.drawn(pv);
  }
  clearPreview() {
    if (this.preview) { cancelAnimationFrame(this.preview.raf); this.remove(this.preview); }
    this.preview = null;
  }

  // the pieces have changed: an arrow whose first square now holds another piece (or none) is redrawn for it, at once.
  // all: redraw every arrow (the silhouettes have just loaded)
  refresh(all = false) {
    for (const s of this.shown.values()) {
      if (!all && (this.pieces?.at(s.a.from) || null) === s.code) continue;
      this.place(s);
      this.drawn(s);
    }
  }

  // after a flip: everything is redrawn where it now belongs, fading in; the ones on their way out just go
  relayout(p) {
    for (const s of this.going.values()) this.remove(s);
    this.going.clear();
    for (const s of this.shown.values()) {
      this.place(s);
      this.drawn(s);
      if (p) s.g.animate({ opacity: [0, getComputedStyle(s.g).opacity] }, { duration: p.flip * 0.6, delay: p.flip * 0.45, easing: "ease-out", fill: "backwards" });
    }
  }

  clear() {
    for (const s of [...this.shown.values(), ...this.going.values()]) this.remove(s);
    this.shown.clear();
    this.going.clear();
    this.clearPreview();
  }
}
