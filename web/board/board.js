// The chessboard (docs/PLAN.md, "the board and its animation"). One container, square, in layers:
//   squares   the container's own background: one repeating gradient, no element per square
//   .b-hl     highlights: last move, check, selected, legal-move dots, marks, the drag target, the keyboard cursor
//   .b-coords coordinates in faint Allo
//   .b-pieces one element per piece, placed with transform: translate(), so moving is compositor-only
//   .b-arrows an SVG for arrows (arrows.js)
//   .b-top    the label badge and capture shards, above the pieces
//   .b-drag   the piece being dragged
// Every piece element keeps a stable identity from one position to the next, which is what lets set() animate any
// jump (one ply or forty) as moves, captures, arrivals and promotions (anim.js has the diff and the presets).
// The board never decides legality: the caller passes dests() and gets onMove(); positions only come in through set().
//
//   const b = new Board(host, { orientation, coords, interactive, movable, dests, pinned, legalDots, onMove, promote, userArrows })
//   b.set(fen, { lastMove, check, animate })   the position (a full FEN or its placement); animates the difference
//   b.flip(orientation?)  b.setOptions({ … })  b.arrows([{ from, to, colour }])  b.marks([{ square, colour }])
//   b.premove(from, to | null)  b.badge(square, labelId | null)  b.askPromotion(square, colour)  b.select(square | null)  b.sqAt(x, y)
//   b.orientation  b.root  b.destroy()
// The options are described at DEFAULTS; docs/ARCHITECTURE.md has the whole contract.
import { motion } from "../ui.js";
import { label, labelMark } from "../analysis/labels.js";
import { parseFen, diff, preset, currentXY, at, sqFR, sqName, FILES } from "./anim.js";
import { clamp } from "../format.js";
import { Arrows } from "./arrows.js";
import { t } from "../i18n/i18n.js";

const SPRITE = new URL("pieces.svg", import.meta.url).href;
// Scrolling fast (a held arrow key repeats every 30–50 ms, a scrubbed graph faster): a position that comes less than
// RAPID ms after the last one is drawn in paced steps of STEP ms. A step that is still gliding isn't interrupted: the
// newest position waits for it and is then drawn as one diff from where the pieces are (several plies at once if
// need be), with no lift, pops, shards or wipes, so nothing restarts half way and the board never jitters. The last
// position is on the board at most one step after the key is let go.
const RAPID = 150, STEP = 90;
// a piece's name ("knight"), and with its colour ("white knight"), for the screen reader and the promotion menu
const pieceType = (type) => t("board.name." + type.toLowerCase());  // type: "K" … "P"
const pieceName = (code) => t("board.piece." + code);                 // code: "wK" … "bP"

// A piece as inline SVG markup, coloured by board.css (.pc-w / .pc-b). code: "wK" … "bP". For the editor's palette,
// the promotion menu and anywhere else a piece is drawn. onBoard: drawn a little smaller in its square (about 96%,
// standing where it did), so the tallest pieces keep some paper above them.
const PIECE_VIEW = { x: -2, y: -3, size: 104 };
const BOARD_VIEW = `${PIECE_VIEW.x} ${PIECE_VIEW.y} ${PIECE_VIEW.size} ${PIECE_VIEW.size}`;
export function pieceSVG(code, cls = "", onBoard = false) {
  return `<svg class="pc-svg pc-${code[0]}${cls ? " " + cls : ""}" viewBox="${onBoard ? BOARD_VIEW : "0 0 100 100"}" aria-hidden="true"><use href="${SPRITE}#${code}" width="100" height="100"/></svg>`;
}

const DEFAULTS = {
  orientation: "white",  // "white" | "black": the side at the bottom
  coords: true,          // files and ranks along the edges
  interactive: false,    // the user may move pieces of the `movable` colour ("white" | "black" | "both" | null)
  movable: null,
  dests: null,           // (square) → the legal destinations of the piece there; without it, any square but its own side's
  pinned: null,          // (square) → whether the piece there is pinned to its king: with no legal moves, it won't lift
  legalDots: true,       // dots on empty destinations, rings on captures
  onMove: null,          // (from, to, promotion?) → answer with set(), or return false (or a promise of false) to refuse
  promote: undefined,    // undefined: the board's own menu; a function (square, colour) → "q"|"r"|"b"|"n"|null: yours;
                         // null: don't ask (onMove gets no promotion)
  userArrows: true,      // false: the user's right-button arrows and marks are hidden, and the right button draws none
};

export class Board {
  constructor(host, opts = {}) {
    this.o = { ...DEFAULTS, ...opts };
    this.pos = new Map();          // square → piece { code, sq, el, svg, at }: what is drawn (can run ahead of set())
    this.truth = { placement: "", last: null, check: null };  // the last set(): an optimistic move reverts to it
    this.last = null;              // the last move shown [from, to]
    this.checkSq = null;
    this.sel = null;               // the picked-up square, and its legal destinations
    this.selDests = null;
    this.cursor = null;            // the keyboard cursor's square
    this.progArrows = []; this.userArrows = [];
    this.progMarks = []; this.userMarks = [];
    this.badgeEl = null;
    this.leaving = new Set();      // elements animating away (captured pieces, old highlights, shards)
    this.lastSetAt = -1e9;
    this.rapid = false;            // the last set() came while scrolling fast
    this.paced = null;             // scrolling fast: { until, timer, next } — the step in flight, the position waiting
    this.drag = null; this.rdrag = null; this.rarm = null; this.promo = null; this.raf = 0;
    this.trySeq = 0;               // the latest tryMove: a slow answer from an older one is ignored
    this.rect = null;              // the board's box on screen, read once and kept until it moves or changes size
    this.dead = false;

    const root = (this.root = document.createElement("div"));
    root.className = "board";
    root.setAttribute("role", "application");
    root.setAttribute("aria-roledescription", t("board.roledescription"));
    root.innerHTML = `<div class="b-hl"></div><div class="b-coords" aria-hidden="true"></div><div class="b-pieces"></div>` +
      `<svg class="b-arrows" viewBox="0 0 800 800" aria-hidden="true"></svg><div class="b-top" aria-hidden="true"></div>` +
      `<div class="b-drag" aria-hidden="true"></div><span class="b-sr" aria-live="polite"></span>`;
    [this.hlL, this.coordL, this.pieceL, this.arrowL, this.topL, this.dragL, this.sr] = root.children;
    this.ar = new Arrows(this.arrowL, (sq) => this.xy(sq), { at: (sq) => this.pos.get(sq)?.code || null, sprite: SPRITE, view: PIECE_VIEW });
    host.appendChild(root);

    // the board wipes in diagonally from a1 when it first appears
    if (motion() !== "off") {
      root.classList.add("b-intro");
      root.addEventListener("animationend", () => root.classList.remove("b-intro"), { once: true });
    }

    this.on = {
      pointerdown: (e) => this.down(e),
      pointermove: (e) => this.move(e),
      pointerup: (e) => this.up(e),
      pointercancel: (e) => this.cancelPointer(e),
      lostpointercapture: (e) => this.cancelPointer(e),
      pointerleave: () => {
        if (!this.drag) this.root.style.cursor = "";
        this.hoverAt = null;
        if (this.rarm && !this.rdrag) { this.rarm.to = null; this.ar.clearPreview(); }
      },
      contextmenu: (e) => e.preventDefault(),
      keydown: (e) => this.key(e),
      focus: () => this.showCursor(),
    };
    for (const [ev, fn] of Object.entries(this.on)) root.addEventListener(ev, fn);
    // the box is cached (hit-testing and interrupted animations read it a lot); a resize or a scroll can change it
    this.ro = new ResizeObserver(() => { this.rect = null; });
    this.ro.observe(root);
    this.onScroll = () => { this.rect = null; };
    addEventListener("scroll", this.onScroll, { passive: true, capture: true });
    this.applyInteractive();
    this.renderCoords();
  }

  get orientation() { return this.o.orientation; }

  // ── geometry ──
  // a square's column and row on screen, 0–7 from the top left
  xy(sq) {
    const [f, r] = sqFR(sq);
    return this.o.orientation === "black" ? [7 - f, r] : [f, 7 - r];
  }
  sqOf(x, y) {
    if (x < 0 || x > 7 || y < 0 || y > 7) return null;
    return this.o.orientation === "black" ? sqName(7 - x, y) : sqName(x, 7 - y);
  }
  // the square under a point on the screen (client coordinates), or null off the board
  sqAt(cx, cy) {
    const r = this.boardRect();
    return this.sqOf(Math.floor(((cx - r.left) / r.width) * 8), Math.floor(((cy - r.top) / r.height) * 8));
  }
  // the board's box, measured once (the board is a size container: only a resize or a scroll moves it)
  boardRect() { return this.rect || (this.rect = this.root.getBoundingClientRect()); }
  sqPx() { return this.boardRect().width / 8; }
  placeEl(el, sq) {
    const [x, y] = this.xy(sq);
    el.style.left = x * 12.5 + "%";
    el.style.top = y * 12.5 + "%";
    el.dataset.sq = sq;
  }
  hl(cls, sq, layer = this.hlL) {
    const d = document.createElement("div");
    d.className = "hl " + cls;
    this.placeEl(d, sq);
    layer.appendChild(d);
    return d;
  }

  // A premove: the two squares of a move made while it's the other side's turn, in the blue of a plan (not a move).
  // premove(from, to) draws it; premove(null) takes it away. The caller owns it: it is not a move and never touches
  // the position.
  premove(from, to) {
    this.hlL.querySelectorAll(".hl-pre").forEach((e) => e.remove());
    if (!from || !to) return;
    this.hl("hl-pre", from);
    this.hl("hl-pre", to);
  }

  // ── pieces ──
  make(code, sq) {
    const el = document.createElement("div");
    el.className = "pc";
    el.innerHTML = pieceSVG(code, "", true);
    const pc = { code, sq, el, svg: el.firstChild, at: null };
    const [x, y] = this.xy(sq);
    el.style.transform = at(x, y);
    this.pieceL.appendChild(el);
    return pc;
  }

  // Stops whatever a piece is doing and remembers where it is right now, so the next animation starts from there.
  takeOver(pc) {
    const anims = pc.el.getAnimations({ subtree: true });
    if (!anims.length) return;
    if (anims.some((a) => a.effect?.target === pc.el && a.playState !== "finished")) pc.at = currentXY(pc.el, this.sqPx());
    anims.forEach((a) => a.cancel());
    pc.el.classList.remove("mv");
    if (pc.at) pc.el.style.transform = at(...pc.at);
  }

  // Moves a piece's element to square sq: from where it is now, on the move easing, with the lift when asked.
  glide(pc, sq, p, d, delay = 0, lift = false) {
    this.takeOver(pc);
    const [x1, y1] = this.xy(sq);
    const [x0, y0] = pc.at || this.xy(pc.sq);
    pc.sq = sq;
    pc.at = null;
    pc.el.style.transform = at(x1, y1);
    if (!p || (Math.abs(x0 - x1) < 0.001 && Math.abs(y0 - y1) < 0.001)) return null;
    pc.el.classList.add("mv");
    const a = pc.el.animate([{ transform: at(x0, y0) }, { transform: at(x1, y1) }], { duration: d, delay, easing: p.spring, fill: "backwards" });
    a.onfinish = () => pc.el.classList.remove("mv");
    // expressive: the piece lifts (bigger, with a shadow) for the glide and settles as it lands
    if (lift && p.lift && d >= 170) {
      const o = { duration: d, delay, easing: "ease-out", fill: "backwards" };
      pc.svg.animate([{ scale: 1 }, { scale: 1.08, offset: 0.22 }, { scale: 1.08, offset: 0.5 }, { scale: 1 }], o);
      pc.el.animate([{ filter: "drop-shadow(0 0 0 transparent)" }, { filter: "var(--pc-lift)", offset: 0.22 }, { filter: "var(--pc-lift)", offset: 0.5 }, { filter: "drop-shadow(0 0 0 transparent)" }], o);
    }
    return a;
  }

  gone(el, a) {
    this.leaving.add(el);
    const done = () => { el.remove(); this.leaving.delete(el); };
    if (a) a.finished.then(done, done);
    else done();
  }

  // A captured piece pops (bigger, then gone, with a little turn) as the mover lands, with four shards of faint ink.
  capture(pc, p, delay, quick) {
    this.takeOver(pc);
    pc.el.classList.add("out");
    if (!p) return this.gone(pc.el);
    if (p.mode === "expressive" && !quick) {
      const turn = (sqFR(pc.sq)[0] % 2 ? -1 : 1) * 14;
      this.gone(pc.el, pc.svg.animate([
        { scale: 1, opacity: 1, rotate: "0deg" },
        { scale: 1.15, opacity: 1, rotate: turn * 0.3 + "deg", offset: 0.3 },
        { scale: 0, opacity: 0, rotate: turn + "deg" },
      ], { duration: 240, delay, easing: "ease-in", fill: "both" }));
      this.shards(pc.sq, delay);
    } else {
      this.gone(pc.el, pc.el.animate({ opacity: [1, 0] }, { duration: p.fade, delay, easing: "ease-out", fill: "both" }));
    }
  }
  shards(sq, delay) {
    for (let i = 0; i < 4; i++) {
      const s = this.hl("b-shard", sq, this.topL);
      const ang = Math.PI / 4 + (i * Math.PI) / 2 + (Math.random() - 0.5) * 0.5;
      const r = 55 + Math.random() * 25;  // % of the shard's square
      const pos = (k) => `translate(${(Math.cos(ang) * k).toFixed(1)}%, ${(Math.sin(ang) * k).toFixed(1)}%) rotate(${((ang * 180) / Math.PI).toFixed(0)}deg)`;
      this.gone(s, s.animate([
        { transform: pos(18) + " scale(1)", opacity: 0.9 },
        { transform: pos(r) + " scale(.4)", opacity: 0 },
      ], { duration: 340, delay: delay + 40, easing: "cubic-bezier(.2,.8,.3,1)", fill: "both" }));
    }
  }
  // A piece that wasn't there (going backwards past a capture) grows in.
  arrive(pc, p, d, delay) {
    if (!p) return;
    if (p.mode === "expressive") pc.svg.animate([{ scale: 0.5, opacity: 0 }, { scale: 1, opacity: 1 }], { duration: d * 1.25, delay, easing: p.spring, fill: "backwards" });
    else pc.svg.animate({ opacity: [0, 1] }, { duration: p.fade, delay, easing: "ease-out", fill: "backwards" });
  }

  // ── set(): the position diff, animated ──
  set(fen, { lastMove = null, check = null, animate = true } = {}) {
    if (this.dead) return;
    const placement = String(fen || "").trim().split(/\s+/)[0] || "";
    const next = parseFen(placement);
    const changed = placement !== this.truth.placement;
    const p = animate ? preset(motion()) : null;
    const now = performance.now(), gap = now - this.lastSetAt;
    if (changed) {
      this.lastSetAt = now;
      this.rapid = !!p && gap < RAPID;
    }
    // stepping a little faster than the animation: each move gets 90% of the time between new positions (90–260 ms);
    // scrolling fast: paced steps (RAPID, STEP)
    const rapid = changed ? this.rapid : false;
    const d = !p ? 0 : rapid ? STEP : gap < p.move ? clamp(gap * 0.9, 90, p.move) : p.move;
    const quick = !!p && d < p.move * 0.8;
    if (changed) {
      if (this.drag) this.endDrag(true);  // the same position again (a view redrawing) leaves a drag alone
      this.closePromo(null);
      this.select(null);
      this.disarm();
      this.pinFade();
      this.userArrows = [];
      this.userMarks = [];
      this.renderArrows(false);
      this.renderMarks();
      this.badge(null);
    }
    const first = !this.pos.size && !this.truth.placement;  // the first position just appears (the board wipes in)
    this.truth = { placement, last: lastMove, check };
    if (!rapid) {
      this.unpace();
      this.apply(next, lastMove, first ? null : p, d, quick);
      this.setLast(lastMove, first ? null : p, d);
      this.setCheck(check, first ? null : p, d);
      return;
    }
    if (this.paced && now < this.paced.until) {  // a step is still gliding: this position waits for it
      this.paced.next = { next, lastMove, check };
      return;
    }
    this.step({ next, lastMove, check }, p);
  }

  // one paced step while scrolling fast: a short glide from wherever the pieces are, everything else at once; then
  // whatever position came in meanwhile, as the next step
  step({ next, lastMove, check }, p) {
    clearTimeout(this.paced?.timer);
    this.apply(next, lastMove, { ...p, spring: p.ease, lift: false }, STEP, true, true);  // eased: no overshoot to restart from
    this.setLast(lastMove, null, 0);
    this.setCheck(check, null, 0);
    const paced = (this.paced = { until: performance.now() + STEP, next: null, timer: 0 });
    paced.timer = setTimeout(() => {
      if (this.dead || this.paced !== paced) return;
      if (paced.next) this.step(paced.next, preset(motion()) || p);
      else this.paced = null;
    }, STEP);
  }
  // the board is about to be used (a press, a key, a move, a flip, an ordinary set()): a position still waiting for
  // its step is put on the board at once
  unpace() {
    const pd = this.paced;
    if (!pd) return;
    this.paced = null;
    clearTimeout(pd.timer);
    if (!pd.next) return;
    this.apply(pd.next.next, pd.next.lastMove, null, 0, true);
    this.setLast(pd.next.lastMove, null, 0);
    this.setCheck(pd.next.check, null, 0);
  }

  // rapid (a paced step): only the glides animate; a captured piece goes and an arriving one is there at once
  apply(next, hint, p, d, quick, rapid = false) {
    const cur = new Map([...this.pos].map(([sq, pc]) => [sq, pc.code]));
    const df = diff(cur, next, hint);
    const old = this.pos, pos = new Map();
    for (const sq of df.stay) pos.set(sq, old.get(sq));
    // multi-ply jumps: everything moves together, staggered 25 ms by distance (expressive, and not while stepping fast)
    const jump = df.moves.length + df.morphs.length + df.arrivals.length > 2;
    const len = (m) => Math.hypot(...sqFR(m.from).map((v, i) => v - sqFR(m.to)[i]));
    const order = [...df.moves].sort((a, b) => len(a) - len(b));
    const delayOf = new Map();
    order.forEach((m, i) => delayOf.set(m.to, jump && p && !quick ? Math.min(i, 8) * p.stagger : 0));
    const land = (sq) => (delayOf.get(sq) || 0) + (p ? d * p.land : 0);

    for (const sq of df.stay) {  // a piece interrupted on its way here carries on from where it is
      const pc = old.get(sq);
      if (pc.el.getAnimations().length) this.glide(pc, sq, p, d, 0);
    }
    for (const m of df.moves) {
      const pc = old.get(m.from);
      pos.set(m.to, pc);
      this.glide(pc, m.to, p, d, delayOf.get(m.to), !quick && !jump);
    }
    for (const sq of df.captures) this.capture(old.get(sq), rapid ? null : p, land(sq), quick);
    for (const m of df.morphs) {  // the pawn glides, then turns into the new piece (or back again)
      const pawn = old.get(m.from);
      this.glide(pawn, m.to, p, d, 0, !quick);
      const np = this.make(m.code, m.to);
      pos.set(m.to, np);
      if (!p || rapid) { this.takeOver(pawn); pawn.el.remove(); continue; }
      pawn.el.classList.add("out");
      const t = d * p.land + 30;
      this.gone(pawn.el, pawn.svg.animate([{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.6 }], { duration: 200, delay: t, easing: "ease-in", fill: "forwards" }));
      np.svg.animate([{ opacity: 0, scale: 0.55 }, { opacity: 1, scale: 1 }], { duration: Math.max(d, 220), delay: t, easing: p.spring, fill: "backwards" });
    }
    for (const sq of df.arrivals) {
      const pc = this.make(next.get(sq), sq);
      pos.set(sq, pc);
      if (!rapid) this.arrive(pc, p, d, p ? d * 0.25 : 0);
    }
    this.pos = pos;
    this.ar.refresh();  // an arrow's outline follows the piece on its first square
  }

  // The last move's squares wipe in along the move's direction; the old pair wipes out along its own.
  setLast(lm, p, d) {
    const same = (a, b) => (a && b ? a[0] === b[0] && a[1] === b[1] : a === b);
    if (same(lm, this.last) && (!lm || this.hlL.querySelector(".hl-last"))) return;
    const dir = (m) => {
      const [x0, y0] = this.xy(m[0]), [x1, y1] = this.xy(m[1]);
      return [Math.sign(x1 - x0), Math.sign(y1 - y0)];
    };
    const old = [...this.hlL.querySelectorAll(".hl-last")];
    if (p && this.last && old.length) {
      const [dx, dy] = dir(this.last);
      const end = `inset(${dy > 0 ? 100 : 0}% ${dx < 0 ? 100 : 0}% ${dy < 0 ? 100 : 0}% ${dx > 0 ? 100 : 0}%)`;
      for (const e of old) {
        e.classList.remove("hl-last");
        e.classList.add("hl-was");
        e.getAnimations().forEach((a) => a.cancel());
        const kf = p.mode === "expressive" ? { clipPath: ["inset(0% 0% 0% 0%)", end] } : { opacity: [1, 0] };
        this.gone(e, e.animate(kf, { duration: d * 0.9, easing: p.ease, fill: "forwards" }));
      }
    } else old.forEach((e) => e.remove());
    this.last = lm ? [lm[0], lm[1]] : null;
    if (!lm) return;
    const [dx, dy] = dir(lm);
    const start = `inset(${dy < 0 ? 100 : 0}% ${dx > 0 ? 100 : 0}% ${dy > 0 ? 100 : 0}% ${dx < 0 ? 100 : 0}%)`;
    lm.forEach((sq, i) => {
      const e = this.hl("hl-last", sq);
      if (!p) return;
      const kf = p.mode === "expressive" ? { clipPath: [start, "inset(0% 0% 0% 0%)"] } : { opacity: [0, 1] };
      e.animate(kf, { duration: d * 1.1, delay: i ? d * 0.2 : 0, easing: p.ease, fill: "backwards" });
    });
  }

  // Check: the king's square filled red, under the king. It floods out from the centre as the move lands.
  setCheck(sq, p, d) {
    if (sq === this.checkSq && (!sq || this.hlL.querySelector(".hl-check"))) return;
    this.hlL.querySelector(".hl-check")?.remove();
    this.checkSq = sq || null;
    if (!sq) return;
    const e = this.hl("hl-check", sq);
    e.appendChild(document.createElement("i"));
    if (!p) return;
    if (p.mode === "expressive") {
      e.firstChild.animate({ clipPath: ["circle(0% at 50% 50%)", "circle(72% at 50% 50%)"], opacity: [0.4, 1] }, { duration: 380, delay: d * p.land, easing: p.ease, fill: "backwards" });
    } else e.animate({ opacity: [0, 1] }, { duration: 200, delay: d * p.land, fill: "backwards" });
  }

  // ── selection, legal-move dots ──
  canPick(code) {
    const m = this.o.movable;
    return !!this.o.interactive && (m === "both" || m === (code[0] === "w" ? "white" : "black"));
  }
  canMoveTo(from, to) {
    if (!from || !to || from === to) return false;
    if (this.selDests && this.sel === from) return this.selDests.includes(to);
    if (typeof this.o.dests === "function") return (this.o.dests(from) || []).includes(to);
    const pc = this.pos.get(from), there = this.pos.get(to);
    return !!pc && !(there && there.code[0] === pc.code[0]);  // without dests(): anywhere but onto your own piece
  }
  select(sq) {
    if (this.sel) this.pos.get(this.sel)?.el.classList.remove("sel");
    this.sel = sq || null;
    this.selDests = sq && typeof this.o.dests === "function" ? this.o.dests(sq) || [] : null;
    if (sq) this.pos.get(sq)?.el.classList.add("sel");
    this.renderSel(true);
  }
  // animate: the dots pop up in a chain out from the piece, nearest first
  renderSel(animate = false) {
    this.hlL.querySelectorAll(".hl-sel, .hl-dot, .hl-cap").forEach((e) => e.remove());
    if (!this.sel) return;
    this.hl("hl-sel", this.sel);
    if (!this.o.legalDots || !this.selDests) return;
    const p = animate ? preset(motion()) : null, [x0, y0] = this.xy(this.sel);
    for (const to of this.selDests) {
      const e = this.hl(this.pos.has(to) ? "hl-cap" : "hl-dot", to);
      if (!p) continue;
      const [x, y] = this.xy(to), delay = (Math.hypot(x - x0, y - y0) - 1) * (p.mode === "expressive" ? 34 : 16);
      if (p.mode === "expressive") e.animate({ scale: [0, 1], opacity: [0, 1] }, { duration: 300, delay, easing: p.spring, fill: "backwards" });
      else e.animate({ opacity: [0, 1] }, { duration: 140, delay, easing: "ease-out", fill: "backwards" });
    }
  }

  // ── a pinned piece: it has no legal moves because it shields its king ──
  stuck(sq) {
    if (typeof this.o.pinned !== "function" || typeof this.o.dests !== "function") return false;
    return !(this.o.dests(sq) || []).length && !!this.o.pinned(sq);
  }
  // its square flashes yellow and the piece stays put; the yellow fades when the pointer comes up (keys: after a beat)
  pinFlash(sq, pointerId = null) {
    this.pinFade();
    const el = this.hl("hl-pin", sq), p = preset(motion());
    if (p) el.animate({ opacity: [0, 1] }, { duration: p.mode === "expressive" ? 90 : 120, easing: "ease-out", fill: "backwards" });
    this.pin = { el, id: pointerId };
    const type = this.pos.get(sq)?.code[1];
    this.say(t("board.pinned", { piece: type ? pieceType(type) : t("board.aPiece"), square: sq }));
    if (pointerId != null) this.root.setPointerCapture(pointerId);
    else this.pin.timer = setTimeout(() => this.pinFade(), 450);
  }
  pinFade() {
    const pin = this.pin;
    if (!pin) return;
    this.pin = null;
    clearTimeout(pin.timer);
    const p = preset(motion());
    if (!p) { pin.el.remove(); return; }
    pin.el.getAnimations().forEach((a) => a.cancel());
    this.gone(pin.el, pin.el.animate({ opacity: [1, 0] }, { duration: p.mode === "expressive" ? 420 : 240, easing: "ease-out", fill: "forwards" }));
  }

  // ── a move made on the board (drag, click-click or keys) ──
  // The piece goes there at once (optimistic); then promotion is asked, then onMove(from, to, promotion?). The caller
  // answers with set() (a capture, castling, en passant or the promotion then animates from here), or returns false
  // (or a promise of false) to refuse, which puts everything back as the last set() had it.
  async tryMove(from, to, dropAt = null) {
    this.unpace();
    const pc = this.pos.get(from);
    if (!pc) return;
    const seq = ++this.trySeq;  // a later move wins over this one's slow answer
    const p = preset(motion());
    const colour = pc.code[0];
    const promo = pc.code[1] === "P" && sqFR(to)[1] === (colour === "w" ? 7 : 0);
    this.select(null);
    const victim = this.pos.get(to);
    this.pos.delete(from);
    this.pos.set(to, pc);
    this.ar.refresh();
    pc.at = dropAt;
    const d = p ? (dropAt ? p.settle : p.move) : 0;
    this.glide(pc, to, p, d, 0, !dropAt);
    if (victim) this.capture(victim, p, p && !dropAt ? d * p.land : 0, false);
    this.setLast([from, to], p, d);
    this.say(victim ? t("board.takes", { piece: pieceType(pc.code[1]), from, to, victim: pieceType(victim.code[1]) }) : t("board.moved", { piece: pieceType(pc.code[1]), from, to }));

    let piece;
    if (promo && this.o.promote !== null) {
      const ask = typeof this.o.promote === "function" ? this.o.promote : (sq, c) => this.askPromotion(sq, c);
      piece = await ask(to, colour === "w" ? "white" : "black");
      if (this.dead || seq !== this.trySeq) return;
      if (!piece) { this.revert(); return; }
    }
    let ok;
    try {
      ok = await this.o.onMove?.(from, to, piece);
    } catch (err) {
      ok = false;
      console.error(err);
    }
    if (ok === false && !this.dead && seq === this.trySeq) this.revert();
  }

  revert() {
    this.unpace();
    const p = preset(motion());
    this.apply(parseFen(this.truth.placement), null, p, p ? p.move : 0, false);
    this.setLast(this.truth.last, p, p ? p.move : 0);
    this.setCheck(this.truth.check, null, 0);
  }

  // ── the promotion menu: framed, on the square, queen nearest the square ──
  // askPromotion(square, colour) → Promise of "q" | "r" | "b" | "n", or null if dismissed (Esc, a click elsewhere).
  askPromotion(square, colour) {
    return new Promise((resolve) => {
      this.closePromo(null);
      const c = String(colour || "w")[0] === "b" ? "b" : "w";
      const [x, y] = this.xy(square);
      const down = y < 4;  // open toward the middle of the board
      const order = down ? ["q", "r", "b", "n"] : ["n", "b", "r", "q"];
      const menu = document.createElement("div");
      menu.className = "b-promo" + (down ? "" : " up");
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", t("board.promoteTo"));
      menu.style.left = x * 12.5 + "%";
      menu.style.top = (down ? y : y - 3) * 12.5 + "%";
      menu.innerHTML = order.map((p) => `<button type="button" role="menuitem" data-p="${p}" aria-label="${pieceType(p)}">${pieceSVG(c + p.toUpperCase())}</button>`).join("");
      this.root.appendChild(menu);
      const buttons = [...menu.querySelectorAll("button")];
      const st = { menu };
      const outside = (e) => { if (!menu.contains(e.target)) st.done(null); };
      st.done = (v) => {
        if (this.promo !== st) return;
        this.promo = null;
        document.removeEventListener("pointerdown", outside, true);
        const hadFocus = menu.contains(document.activeElement);
        const p = preset(motion());
        if (p) menu.animate({ opacity: [1, 0], transform: ["none", "scale(.97)"] }, { duration: 140, easing: "ease-in" }).finished.then(() => menu.remove(), () => menu.remove());
        else menu.remove();
        if (hadFocus && !this.dead) this.root.focus({ preventScroll: true });
        resolve(v);
      };
      menu.addEventListener("click", (e) => {
        const b = e.target.closest("button");
        if (b) st.done(b.dataset.p);
      });
      menu.addEventListener("keydown", (e) => {
        const i = buttons.indexOf(document.activeElement);
        if (e.key === "ArrowDown" || e.key === "ArrowUp") buttons[(i + (e.key === "ArrowDown" ? 1 : 3)) % 4].focus();
        else if (e.key === "Escape") st.done(null);
        else if (e.key === "Tab") buttons[(i + (e.shiftKey ? 3 : 1)) % 4].focus();  // focus stays in the menu
        else return;  // Enter and Space press the focused button, as buttons do
        e.preventDefault();
        e.stopPropagation();
      });
      document.addEventListener("pointerdown", outside, true);
      this.promo = st;
      buttons[order.indexOf("q")].focus({ preventScroll: true });
      const p = preset(motion());
      if (p) {
        menu.animate({ opacity: [0, 1], transform: [`translateY(${down ? -6 : 6}px) scale(.97)`, "none"] }, { duration: 260, easing: p.spring });
        if (p.mode === "expressive") buttons.forEach((b, i) => b.firstChild.animate([{ scale: 0.4, opacity: 0 }, { scale: 1, opacity: 1 }], { duration: 300, delay: 30 + (down ? i : 3 - i) * 35, easing: p.spring, fill: "backwards" }));
      }
    });
  }
  closePromo(v) { this.promo?.done(v); }

  // ── flip: every piece swings half way round the board's centre to its new place ──
  flip(orientation) {
    const next = orientation || (this.o.orientation === "white" ? "black" : "white");
    if (next === this.o.orientation || this.dead) return;
    this.unpace();
    const p = preset(motion());
    if (this.drag) this.endDrag(false);
    this.closePromo(null);
    for (const el of this.leaving) el.remove();  // whatever was on its way out just goes
    this.leaving.clear();
    const starts = new Map();
    for (const pc of this.pos.values()) {
      this.takeOver(pc);
      starts.set(pc, pc.at || this.xy(pc.sq));
      pc.at = null;
    }
    this.o.orientation = next;
    this.root.dataset.orientation = next;
    for (const [pc, [x0, y0]] of starts) {
      const [x1, y1] = this.xy(pc.sq);
      pc.el.style.transform = at(x1, y1);
      if (!p) continue;
      // Positions on a half turn about the centre (3.5, 3.5), drawn in a little mid-turn, and kept inside the frame
      // (a corner piece is 3.5·√2 out, so on its way round it runs along the edge). A piece caught mid-move drifts
      // onto its square as it goes. No spring: overshooting a half turn would fling the corners sideways.
      const vx = x0 - 3.5, vy = y0 - 3.5, ex = x1 - (3.5 - vx), ey = y1 - (3.5 - vy);
      const frames = [];
      for (let i = 0; i <= 16; i++) {
        const t = i / 16, a = Math.PI * t, k = 1 - 0.15 * Math.sin(a);
        let dx = (vx * Math.cos(a) - vy * Math.sin(a)) * k, dy = (vx * Math.sin(a) + vy * Math.cos(a)) * k;
        const m = Math.max(Math.abs(dx), Math.abs(dy)) / 3.5;
        if (m > 1) { dx /= m; dy /= m; }
        frames.push({ transform: at(3.5 + dx + ex * t, 3.5 + dy + ey * t), offset: t });
      }
      pc.el.classList.add("mv");
      pc.el.animate(frames, { duration: p.flip, easing: p.ease }).onfinish = () => pc.el.classList.remove("mv");
    }
    // highlights, badge, coordinates and arrows move to their new squares and fade back in
    for (const e of this.root.querySelectorAll(".b-hl > [data-sq], .b-top > [data-sq]")) this.placeEl(e, e.dataset.sq);
    this.renderCoords();
    this.ar.relayout(p);
    if (p) for (const l of [this.hlL, this.coordL, this.topL]) l.animate({ opacity: [0, 1] }, { duration: p.flip * 0.5, delay: p.flip * 0.45, easing: "ease-out", fill: "backwards" });
    this.applyInteractive();
  }

  setOptions(opts = {}) {
    const prev = this.o;
    this.o = { ...prev, ...opts, orientation: prev.orientation };
    if (opts.orientation && opts.orientation !== prev.orientation) this.flip(opts.orientation);
    if ("coords" in opts) this.renderCoords();
    if ("interactive" in opts || "movable" in opts || "dests" in opts) {
      if (this.drag) this.endDrag(false);
      this.select(null);
      this.applyInteractive();
    }
    if ("legalDots" in opts) this.renderSel();
    if ("userArrows" in opts && !!opts.userArrows !== !!prev.userArrows) {
      this.disarm();
      this.rdrag = null;
      this.ar.clearPreview();
      this.renderArrows(true);
      this.renderMarks();
    }
  }

  applyInteractive() {
    const live = !!this.o.interactive;
    this.root.classList.toggle("b-live", live);
    if (live) this.root.tabIndex = 0;
    else this.root.removeAttribute("tabindex");
    const black = this.o.orientation === "black";
    this.root.setAttribute("aria-label", live ? t(black ? "board.label.blackLive" : "board.label.whiteLive") : t(black ? "board.label.black" : "board.label.white"));
  }

  renderCoords() {
    this.coordL.replaceChildren();
    if (!this.o.coords) return;
    const black = this.o.orientation === "black";
    let h = "";
    for (let i = 0; i < 8; i++) {
      h += `<span class="b-coord b-file" style="left:${i * 12.5}%">${FILES[black ? 7 - i : i]}</span>`;
      h += `<span class="b-coord b-rank" style="top:${i * 12.5}%">${black ? i + 1 : 8 - i}</span>`;
    }
    this.coordL.innerHTML = h;
  }

  // ── arrows and marks ──
  arrows(list) {
    this.progArrows = Array.isArray(list) ? list : [];
    this.renderArrows(true);
  }
  renderArrows(animate) {
    this.ar.render([...this.progArrows, ...(this.o.userArrows ? this.userArrows : [])], preset(motion()), animate);
  }
  marks(list) {
    this.progMarks = Array.isArray(list) ? list : [];
    this.renderMarks();
  }
  renderMarks() {
    this.hlL.querySelectorAll(".hl-mark:not(.hl-arm)").forEach((e) => e.remove());
    for (const m of [...this.progMarks, ...(this.o.userArrows ? this.userMarks : [])]) if (m && m.square) this.hl(`hl-mark c-${m.colour || "ink"}`, m.square);
  }
  toggle(list, match, item) {
    const i = list.findIndex(match);
    if (i < 0) list.push(item);
    else if (list[i].colour === item.colour) list.splice(i, 1);
    else list[i] = item;
  }
  // a right click without a drag picks a square (a faint ring on it; the arrow follows the pointer); the next right click
  // places the arrow there, or the mark if it is the same square. Esc, a left click or a new position puts it down.
  arm(sq, colour) {
    this.disarm();
    const el = this.hl(`hl-mark hl-arm c-${colour}`, sq);
    const esc = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.disarm(); } };
    document.addEventListener("keydown", esc, true);
    this.rarm = { from: sq, to: sq, colour, el, esc };
    const p = preset(motion());
    if (p) el.animate({ opacity: [0, 1], scale: p.mode === "expressive" ? [0.8, 1] : [1, 1] }, { duration: p.mode === "expressive" ? 260 : 120, easing: p.spring, fill: "backwards" });
  }
  disarm() {
    const r = this.rarm;
    if (!r) return;
    this.rarm = null;
    r.el.remove();
    document.removeEventListener("keydown", r.esc, true);
    if (!this.rdrag) this.ar.clearPreview();
  }

  // ── badge: the current move's label on the corner of its square, a dot that opens into a square with the glyph ──
  badge(square, labelId) {
    // scrolling fast, a badge comes and goes without its pop (it would restart at every step)
    const p = this.rapid && performance.now() - this.lastSetAt < RAPID ? null : preset(motion());
    const old = this.badgeEl;
    this.badgeEl = null;
    if (old) {  // closes back into a dot and goes
      old.removeAttribute("data-sq");
      if (p) {
        old.querySelector("b")?.animate({ opacity: [1, 0] }, { duration: 80, fill: "forwards" });
        this.gone(old, old.querySelector(".lab-box").animate([{ scale: 1, borderRadius: "16%", opacity: 1 }, { scale: 0.3, borderRadius: "50%", opacity: 1, offset: 0.65 }, { scale: 0.3, borderRadius: "50%", opacity: 0 }],
          { duration: p.mode === "expressive" ? 260 : 160, easing: "ease-in", fill: "forwards" }));
      } else old.remove();
    }
    if (!square || !label(labelId)) return;
    const e = this.hl("b-badge", square, this.topL);
    e.innerHTML = labelMark(labelId, "open");
    this.badgeEl = e;
    if (!p) return;
    // if a move is still landing, wait for it
    const since = performance.now() - this.lastSetAt;
    const delay = Math.max(0, p.move * p.land + 40 - since);
    const box = e.querySelector(".lab-box"), glyph = e.querySelector("b");
    if (p.mode === "expressive") {
      box.animate([{ scale: 0, borderRadius: "50%" }, { scale: 0.3, borderRadius: "50%", offset: 0.25 }, { scale: 1, borderRadius: "16%" }], { duration: 520, delay, easing: p.spring, fill: "backwards" });
      glyph.animate({ opacity: [0, 1], scale: [0.5, 1] }, { duration: 300, delay: delay + 180, easing: p.spring, fill: "backwards" });
    } else {
      box.animate({ opacity: [0, 1] }, { duration: p.fade, delay, fill: "backwards" });
      glyph.animate({ opacity: [0, 1] }, { duration: p.fade, delay, fill: "backwards" });
    }
  }

  // ── pointer input: drag, click-click; the right button draws arrows and marks ──
  down(e) {
    if (e.target.closest(".b-promo") || this.dead) return;
    const sq = this.sqAt(e.clientX, e.clientY);
    if (e.button === 2) {
      e.preventDefault();
      if (sq && this.o.userArrows) {
        this.rdrag = { from: sq, to: sq, id: e.pointerId, colour: userColour(e) };
        this.root.setPointerCapture(e.pointerId);
      }
      return;
    }
    if (e.button !== 0 || !e.isPrimary) return;
    this.unpace();
    // a left click clears what the right button drew
    this.disarm();
    if (this.userArrows.length || this.userMarks.length) {
      this.userArrows = [];
      this.userMarks = [];
      this.renderArrows(true);
      this.renderMarks();
    }
    if (!this.o.interactive || !sq) { if (this.sel) this.select(null); return; }
    e.preventDefault();  // no text selection, no native drag; focus is ours to give
    // focused for the keys, but without the focus ring and cursor: those appear once a key is pressed
    this.root.focus({ preventScroll: true, focusVisible: false });
    const pc = this.pos.get(sq);
    const own = pc && this.sel && this.pos.get(this.sel)?.code[0] === pc.code[0];
    if (this.sel && !own && this.canMoveTo(this.sel, sq)) {
      this.tryMove(this.sel, sq);
      return;
    }
    if (pc && this.canPick(pc.code)) {
      if (this.stuck(sq)) { this.select(null); this.pinFlash(sq, e.pointerId); return; }
      const wasSel = this.sel === sq;
      this.select(sq);
      this.cursor = sq;
      this.drag = { from: sq, pc, id: e.pointerId, x0: e.clientX, y0: e.clientY, wasSel, on: false, touch: e.pointerType === "touch" };
      this.root.setPointerCapture(e.pointerId);
      return;
    }
    this.select(null);
  }

  move(e) {
    const rd = this.rdrag;
    if (rd && e.pointerId === rd.id) {
      const sq = this.sqAt(e.clientX, e.clientY);
      if (sq && sq !== rd.to) {
        rd.to = sq;
        this.ar.showPreview({ from: rd.from, to: sq, colour: rd.colour }, preset(motion()));
      }
      return;
    }
    const ra = this.rarm;
    if (ra && !this.drag && e.pointerType === "mouse") {
      const sq = this.sqAt(e.clientX, e.clientY);
      if (sq !== ra.to) {
        ra.to = sq;
        this.ar.showPreview(sq ? { from: ra.from, to: sq, colour: ra.colour } : null, preset(motion()));
      }
    }
    const d = this.drag;
    if (!d || e.pointerId !== d.id) {
      if (!this.o.interactive || e.pointerType !== "mouse") return;
      const sq = this.sqAt(e.clientX, e.clientY), pc = sq && this.pos.get(sq);
      const at = `${sq}|${this.sel}|${this.truth.placement}`;
      if (at === this.hoverAt) return;  // the same square and position: the same cursor (working out a pin takes a moment)
      this.hoverAt = at;
      this.root.style.cursor = pc && this.canPick(pc.code) ? (this.stuck(sq) ? "not-allowed" : "grab") : this.sel && this.canMoveTo(this.sel, sq) ? "pointer" : "";
      return;
    }
    if (!d.on) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 4) return;
      this.startDrag(d);
    }
    d.tx = e.clientX - d.r.left;
    d.ty = e.clientY - d.r.top;
    const sq = this.sqAt(e.clientX, e.clientY);
    if (sq !== d.over) {
      d.over = sq;
      this.hlL.querySelector(".hl-hover")?.remove();
      if (sq && sq !== d.from) this.hl("hl-hover", sq);
    }
  }

  startDrag(d) {
    d.on = true;
    this.rect = this.root.getBoundingClientRect();  // a drag may measure: take the box fresh
    d.r = this.rect;
    d.sq = d.r.width / 8;
    d.ghost = document.createElement("div");
    d.ghost.className = "b-ghost";
    d.ghost.innerHTML = pieceSVG(d.pc.code, "", true);
    this.dragL.appendChild(d.ghost);
    this.takeOver(d.pc);
    const [x, y] = d.pc.at || this.xy(d.pc.sq);
    d.pc.at = null;
    d.cx = x * d.sq;
    d.cy = y * d.sq;
    d.tilt = 0;
    d.tx = d.x0 - d.r.left;
    d.ty = d.y0 - d.r.top;
    d.pc.el.classList.add("origin");
    this.root.classList.add("dragging");
    this.root.style.cursor = "grabbing";
    // the ghost chases the pointer a little behind it, and leans into the direction it travels (±8°). The preset is
    // read once: it costs a getComputedStyle, and it only changes with the motion setting or the theme.
    const p = preset(motion());
    const step = () => {
      const k = !p ? 1 : p.mode === "expressive" ? 0.4 : 0.65;
      const lift = d.touch ? d.sq * 0.45 : 0;  // under a finger, show the piece above it
      const px = d.cx;
      d.cx += (d.tx - d.sq / 2 - d.cx) * k;
      d.cy += (d.ty - d.sq / 2 - lift - d.cy) * k;
      const want = p && p.mode === "expressive" ? clamp((d.cx - px) * 0.8, -8, 8) : 0;
      d.tilt += (want - d.tilt) * 0.25;
      d.ghost.style.transform = `translate(${d.cx.toFixed(1)}px, ${d.cy.toFixed(1)}px) rotate(${d.tilt.toFixed(2)}deg) scale(${d.touch ? 1.3 : p ? 1.08 : 1})`;
      this.raf = requestAnimationFrame(step);
    };
    step();
  }

  // ends a drag: the ghost goes, and the piece is back in its own element where the ghost was.
  // home: fly home (illegal drop, cancel); otherwise just snap.
  endDrag(home) {
    const d = this.drag;
    this.drag = null;
    if (!d) return null;
    cancelAnimationFrame(this.raf);
    if (!d.on) return null;
    const ghostAt = [d.cx / d.sq, d.cy / d.sq];
    d.ghost.remove();
    d.pc.el.classList.remove("origin");
    this.root.classList.remove("dragging");
    this.root.style.cursor = "";
    this.hoverAt = null;
    this.hlL.querySelector(".hl-hover")?.remove();
    if (home && this.pos.get(d.pc.sq) === d.pc) {
      const p = preset(motion());
      d.pc.at = ghostAt;
      this.glide(d.pc, d.pc.sq, p, p ? p.settle : 0);
    }
    return ghostAt;
  }

  up(e) {
    const rd = this.rdrag;
    if (rd && e.pointerId === rd.id) {
      this.rdrag = null;
      this.ar.clearPreview();
      const to = this.sqAt(e.clientX, e.clientY), armed = this.rarm;
      this.disarm();
      if (!to) return;
      // a drag draws its arrow; a click picks the square, or places what was picked: an arrow to here, or on the same
      // square a mark
      let from = rd.from, colour = rd.colour;
      if (to === from) {
        if (!armed) { this.arm(to, colour); return; }
        from = armed.from;
        colour = armed.colour;
      }
      if (to === from) this.toggle(this.userMarks, (m) => m.square === to, { square: to, colour });
      else this.toggle(this.userArrows, (a) => a.from === from && a.to === to, { from, to, colour });
      this.renderMarks();
      this.renderArrows(true);
      return;
    }
    if (this.pin && e.pointerId === this.pin.id) { this.pinFade(); return; }
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    if (!d.on) {  // a click on a piece: picked up, or put down if it already was
      this.drag = null;
      if (d.wasSel) this.select(null);
      return;
    }
    const to = this.sqAt(e.clientX, e.clientY);
    if (to && to !== d.from && this.canMoveTo(d.from, to)) {
      const ghostAt = this.endDrag(false);
      this.tryMove(d.from, to, ghostAt);
    } else {
      this.endDrag(true);  // an illegal drop flies home
      if (to !== d.from) this.select(null);
    }
  }

  cancelPointer(e) {
    if (this.pin && e.pointerId === this.pin.id) this.pinFade();
    if (this.rdrag && e.pointerId === this.rdrag.id) {
      this.rdrag = null;
      this.ar.clearPreview();
    }
    if (this.drag && e.pointerId === this.drag.id) this.endDrag(true);
  }

  // ── keyboard: the arrow keys move a cursor, Enter or Space picks up and puts down, Esc puts back ──
  showCursor() {
    if (!this.o.interactive) return;
    if (!this.cursor) this.cursor = this.sel || this.last?.[1] || (this.o.orientation === "black" ? "e7" : "e2");
    this.renderCursor();
  }
  renderCursor() {
    this.hlL.querySelector(".hl-cur")?.remove();
    if (this.cursor) this.hl("hl-cur", this.cursor);
  }
  key(e) {
    if (e.target !== this.root || !this.o.interactive || e.altKey || e.ctrlKey || e.metaKey) return;
    this.unpace();
    const steps = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    const k = e.key;
    if (steps[k]) {
      if (!this.cursor) this.showCursor();
      const [x, y] = this.xy(this.cursor);
      this.cursor = this.sqOf(clamp(x + steps[k][0], 0, 7), clamp(y + steps[k][1], 0, 7));
      this.renderCursor();
      const pc = this.pos.get(this.cursor);
      this.say(pc ? t("board.cursorOn", { square: this.cursor, piece: pieceName(pc.code) }) : this.cursor);
    } else if (k === "Enter" || k === " ") {
      if (!this.cursor) this.showCursor();
      this.keyPick();
    } else if (k === "Escape" && this.sel) {
      this.select(null);
      this.say(t("board.putBack"));
    } else return;
    e.preventDefault();
    e.stopPropagation();  // the board's keys, not the view's (← → step through moves elsewhere)
  }
  keyPick() {
    const sq = this.cursor, pc = this.pos.get(sq);
    if (this.sel) {
      const mine = this.pos.get(this.sel);
      if (sq === this.sel) { this.select(null); this.say(t("board.putBack")); return; }
      if (pc && mine && pc.code[0] === mine.code[0] && this.canPick(pc.code)) {
        if (this.stuck(sq)) { this.select(null); this.pinFlash(sq); return; }
        this.select(sq); this.say(t("board.pickedUp", { piece: pieceName(pc.code) })); return;
      }
      if (this.canMoveTo(this.sel, sq)) { this.tryMove(this.sel, sq); return; }
      this.say(t("board.illegal"));
      return;
    }
    if (pc && this.canPick(pc.code)) {
      if (this.stuck(sq)) { this.pinFlash(sq); return; }
      this.select(sq); this.say(t("board.pickedUpOn", { piece: pieceName(pc.code), square: sq }));
    }
  }
  say(text) { this.sr.textContent = text; }

  destroy() {
    if (this.dead) return;
    this.closePromo(null);
    this.disarm();
    if (this.pin) clearTimeout(this.pin.timer);
    clearTimeout(this.paced?.timer);
    this.paced = null;
    this.dead = true;
    cancelAnimationFrame(this.raf);
    this.ro?.disconnect();
    removeEventListener("scroll", this.onScroll, { capture: true });
    for (const [ev, fn] of Object.entries(this.on)) this.root.removeEventListener(ev, fn);
    this.root.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    this.root.remove();
    this.pos.clear();
    this.leaving.clear();
  }
}

// right-button colours: ink (the user's own notes, like pen on the page: every bright colour already means something);
// Shift green, Alt blue, Ctrl or ⌘ violet
function userColour(e) {
  return e.shiftKey ? "green" : e.altKey ? "blue" : e.ctrlKey || e.metaKey ? "violet" : "ink";
}
