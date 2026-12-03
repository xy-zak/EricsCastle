// The board's arrow layer: one SVG over the pieces, 800×800 user units (100 a square).
// New arrows draw in from tail to head and the head pops; an arrow that is replaced by a similar one (same colour,
// same start or end) reshapes into it instead, so the engine's best move glides between plies; removed arrows fade.

const NS = "http://www.w3.org/2000/svg";
const SHAFT = 15, HEAD_L = 34, HEAD_W = 25;  // in user units: a square is 100
const canMorph = typeof CSS !== "undefined" && CSS.supports("d", "path('M0 0')");

export const ARROW_COLOURS = ["green", "blue", "orange", "pink", "violet", "cyan", "faint"];

export class Arrows {
  // svg: the layer; xy(square) → [column, row] on screen
  constructor(svg, xy) {
    this.svg = svg;
    this.xy = xy;
    this.shown = new Map();  // key → { a, g, shaft, head, tip }
    this.preview = null;
  }

  geometry(from, to) {
    const [x0, y0] = this.xy(from), [x1, y1] = this.xy(to);
    const ax = x0 * 100 + 50, ay = y0 * 100 + 50, bx = x1 * 100 + 50, by = y1 * 100 + 50;
    const len = Math.hypot(bx - ax, by - ay) || 1, ux = (bx - ax) / len, uy = (by - ay) / len;
    const tx = bx - ux * 12, ty = by - uy * 12;  // the tip stops just short of the centre
    const sx = ax + ux * 14, sy = ay + uy * 14;   // and the tail starts just past the piece's middle
    const ex = tx - ux * (HEAD_L - 4), ey = ty - uy * (HEAD_L - 4);
    return {
      d: `M${sx.toFixed(1)} ${sy.toFixed(1)} L${ex.toFixed(1)} ${ey.toFixed(1)}`,
      head: `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) rotate(${(Math.atan2(uy, ux) * 180 / Math.PI).toFixed(2)}deg)`,
      angle: Math.atan2(uy, ux),
    };
  }

  build(a, cls) {
    const g = document.createElementNS(NS, "g");
    g.setAttribute("class", `ar c-${a.colour || "green"} ${cls}`);
    const shaft = document.createElementNS(NS, "path");
    shaft.setAttribute("class", "ar-shaft");
    shaft.setAttribute("pathLength", "1");
    shaft.setAttribute("stroke-width", SHAFT);
    const head = document.createElementNS(NS, "g");
    head.setAttribute("class", "ar-head");
    const tri = document.createElementNS(NS, "path");
    tri.setAttribute("d", `M0 0 L${-HEAD_L} ${-HEAD_W} L${-HEAD_L} ${HEAD_W} Z`);
    head.appendChild(tri);
    g.append(shaft, head);
    return { a, g, shaft, head, tri };
  }

  place(s, geo) {
    s.shaft.setAttribute("d", geo.d);
    s.head.style.transform = geo.head;
    s.angle = geo.angle;
  }

  // list: [{ from, to, colour }]; p: the motion preset (null: none), animate: false to just show them
  render(list, p, animate = true) {
    const key = (a) => a.from + a.to + (a.colour || "green");
    const want = new Map(list.filter((a) => a && a.from && a.to && a.from !== a.to).map((a) => [key(a), a]));
    const leaving = [...this.shown].filter(([k]) => !want.has(k));
    const fresh = [...want].filter(([k]) => !this.shown.has(k));
    const anim = p && animate;

    for (const [k, a] of fresh) {
      const geo = this.geometry(a.from, a.to);
      // a similar arrow on its way out reshapes into this one
      const i = anim && canMorph ? leaving.findIndex(([, s]) => s.a.colour === a.colour && (s.a.from === a.from || s.a.to === a.to)) : -1;
      if (i >= 0) {
        const [[ok, s]] = leaving.splice(i, 1);
        this.shown.delete(ok);
        const oldD = s.shaft.getAttribute("d"), oldHead = s.head.style.transform;
        let turn = geo.angle - s.angle;  // turn the short way round
        while (turn > Math.PI) turn -= 2 * Math.PI;
        while (turn < -Math.PI) turn += 2 * Math.PI;
        const endHead = geo.head.replace(/rotate\([^)]*\)/, `rotate(${((s.angle + turn) * 180 / Math.PI).toFixed(2)}deg)`);
        s.a = a;
        this.place(s, geo);
        s.head.style.transform = endHead;
        s.angle = s.angle + turn;
        const o = { duration: p.move * 1.1, easing: p.spring };
        s.shaft.animate({ d: [`path('${oldD}')`, `path('${geo.d}')`] }, o);
        s.head.animate({ transform: [oldHead, endHead] }, o);
        this.shown.set(k, s);
        continue;
      }
      const s = this.build(a, "");
      this.place(s, geo);
      this.svg.appendChild(s.g);
      this.shown.set(k, s);
      if (anim) drawIn(s, p);
    }
    for (const [k, s] of leaving) {
      this.shown.delete(k);
      if (!anim) { s.g.remove(); continue; }
      s.g.animate({ opacity: [getComputedStyle(s.g).opacity, 0] }, { duration: p.fade, easing: "ease-out" }).finished.then(() => s.g.remove(), () => s.g.remove());
    }
  }

  // the arrow being drawn with the right button (not kept until the button comes up)
  showPreview(a) {
    if (!a || a.from === a.to) { this.clearPreview(); return; }
    if (!this.preview) {
      this.preview = this.build(a, "ar-preview");
      this.svg.appendChild(this.preview.g);
    }
    this.preview.g.setAttribute("class", `ar c-${a.colour} ar-preview`);
    this.place(this.preview, this.geometry(a.from, a.to));
  }
  clearPreview() {
    this.preview?.g.remove();
    this.preview = null;
  }

  // after a flip: everything is redrawn where it now belongs, fading in
  relayout(p) {
    for (const s of this.shown.values()) {
      this.place(s, this.geometry(s.a.from, s.a.to));
      if (p) s.g.animate({ opacity: [0, getComputedStyle(s.g).opacity] }, { duration: p.flip * 0.6, delay: p.flip * 0.45, easing: "ease-out", fill: "backwards" });
    }
  }

  clear() {
    for (const s of this.shown.values()) s.g.remove();
    this.shown.clear();
    this.clearPreview();
  }
}

// tail to head: the shaft's dash runs out (pathLength is 1), then the head pops on the spring
// (calm: the arrow just fades in)
function drawIn(s, p) {
  if (p.mode !== "expressive") {
    s.g.animate({ opacity: [0, getComputedStyle(s.g).opacity] }, { duration: p.fade, easing: "ease-out" });
    return;
  }
  s.shaft.animate({ strokeDashoffset: [1, 0], strokeDasharray: ["1 1", "1 1"] }, { duration: p.move, easing: p.ease });
  s.tri.animate({ transform: ["scale(0)", "scale(1)"], opacity: [0, 1] }, { duration: p.move * 0.8, delay: p.move * 0.7, easing: p.spring, fill: "backwards" });
}
