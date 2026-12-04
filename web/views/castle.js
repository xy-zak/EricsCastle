// The title page's castling (library.js only): a big white king on the left and rook on the right, over the title.
// The title page is pinned under the top bar (sticky) for a run of scrolling (.hero-run, after it); over that run the
// pieces castle, scrubbed with the scroll (scrolling back undoes it): the king is picked up and dragged
// right as the rook slides in to meet it; where they meet, the rook hops over the king, the two tilting as they pass,
// and both are put down side by side in the middle, rook then king. Motion lines trail a piece that moves fast. The pieces follow the scroll on springs, so a wheel's jumps become one glide:
// a lifted piece leans into its motion like one dragged by hand, and overshooting the floor squashes it as it lands.
// Each piece stands on its own square (a framed tile that travels, lifts and spins with it). Like the title, they rest
// heavy and thin as the page scrolls, matched to its letters: heavy, the piece is filled black (its inner lines cut in
// white) and its square's frame is as thick as the title's stems; thin, the piece is white with a hairline outline.
//
//   const stop = castle(stage, hero)   stage: the empty .castle element (as wide as the title); hero: the title page,
//                                      followed by its run
//   stop()                             leaving the library: every listener and frame ends
//
// The pieces are the board's own (board/pieces.svg, wK and wR), drawn inline so their stroke can change; keep them in
// step with the sprite.
import { motion } from "../ui.js";

const KING = `<g class="cs-body"><path d="M37 61 C37 68 33 74 30 79 H70 C67 74 63 68 63 61 Z"/><rect x="24" y="79" width="52" height="9" rx="3"/><rect x="32" y="56" width="36" height="7" rx="3.5"/><path d="M33 57 C25 46 24 34 34 30 C41 27 47 30 50 36 C53 30 59 27 66 30 C76 34 75 46 67 57 Z"/><path d="M45.8 4 H54.2 V10.5 H60.5 V18.5 H54.2 V28 H45.8 V18.5 H39.5 V10.5 H45.8 Z"/></g>` +
  `<g class="cs-line"><path d="M36 56 H64"/><path d="M36 63 H64"/><path d="M29 79 H71"/><path d="M50 40 V51"/></g>`;
const ROOK = `<g class="cs-body"><path d="M35 46 H65 L67.5 79 H32.5 Z"/><rect x="24" y="79" width="52" height="9" rx="3"/><path d="M28 15 H38 V23 H45 V15 H55 V23 H62 V15 H72 V40 L66 46 H34 L28 40 Z"/></g>` +
  `<g class="cs-line"><path d="M38 46 H62"/><path d="M29 79 H71"/><path d="M32 23 H68"/></g>`;

// the weights, thin to heavy, as the title goes from its thin end (wght 180) to 900. The piece's outline and lines are in viewBox
// units (of 100); the heavy outline stops short of closing the rook's battlements (7 apart), the black fill does the
// rest. FRAME: the square's frame, as a share of the title's size, the stem of Allo's "l" (0.035em thin, 0.195em heavy)
const BODY = [2.6, 4.4], LINE = [2.2, 3.6], FRAME = [0.035, 0.195];
const INKED = [0.6, 0.72];  // over this short stretch of the weight the fill flips from white to black (between: grey)
// the springs (stiffness, damping ratio) per motion setting; lean: degrees per piece width a second, at most MAX_LEAN
const SPRING = { expressive: [190, 0.52], calm: [150, 0.95] };
const LEAN = { expressive: 3.2, calm: 0 }, MAX_LEAN = 10;
const GAP = 0.08;   // between the castled pair, in piece widths
const LIFT = 0.2;   // how high a dragged piece is held, in piece widths
const HOP = 0.8;    // how high the rook hops over the king
const TILT = 12;    // degrees: how far the rook tilts into its hop as the two pass (the king a little less, the other way)
const TRAIL = [0.7, 3.5];  // motion lines: from this speed (piece widths a second) to full at this one

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smooth = (x) => x * x * (3 - 2 * x);
const inOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
const seg = (p, a, b, e = smooth) => e(clamp((p - a) / (b - a)));
const lerp = (a, b, t) => a + (b - a) * t;

// where each piece should be at castling progress p (0 apart, 1 castled), for a stage W wide and pieces s big:
// x from the stage's left, y up from the floor (negative), the turn (degrees), the scale, the lift (for the shadow)
function targets(p, W, s) {
  const c = W / 2, A = c - s - (GAP * s) / 2, B = c + (GAP * s) / 2;  // meeting: king at A, rook at B; castled: swapped
  const kLift = seg(p, 0, 0.1) - seg(p, 0.86, 0.97);
  const rLift = seg(p, 0.1, 0.2) - seg(p, 0.5, 0.58);
  const swap = seg(p, 0.58, 0.86, inOut);
  const kx = lerp(lerp(0, A, seg(p, 0.05, 0.55, inOut)), B, swap);
  const rx = lerp(lerp(W - s, B, seg(p, 0.12, 0.55, inOut)), A, swap);
  const hop = Math.sin(Math.PI * clamp((p - 0.58) / 0.28));
  return {
    // passing: the rook leans left into its hop, the king leans right under it
    k: { x: kx, y: -LIFT * s * kLift, r: TILT * 0.6 * hop, sc: 1 + 0.06 * kLift, lift: kLift },
    r: { x: rx, y: -(0.5 * LIFT * rLift + HOP * hop) * s, r: -TILT * hop, sc: 1 + 0.04 * Math.max(rLift, hop), lift: Math.max(rLift * 0.6, hop) },
  };
}

// the scroll over which the title (and these pieces) thin: the title page's pinned run
export const thinRun = (hero) => Math.max(1, (hero.nextElementSibling?.offsetHeight || hero.offsetHeight * 0.6) * 0.92);

export function castle(stage, hero) {
  // three lines a trail, each a little shorter than the one before; behind the pieces
  const trail = (id) => `<div class="cs-trail cs-t${id}"><i></i><i></i><i></i></div>`;
  stage.innerHTML = trail("k") + trail("r") + `<div class="cs-pc cs-k"><svg viewBox="-17 -21 134 134">${KING}</svg></div><div class="cs-pc cs-r"><svg viewBox="-17 -21 134 134">${ROOK}</svg></div>`;
  const els = { k: stage.querySelector(".cs-k"), r: stage.querySelector(".cs-r") };
  const trails = { k: stage.querySelector(".cs-tk"), r: stage.querySelector(".cs-tr") };
  const keys = ["x", "y", "r", "sc", "lift"];
  const state = { k: null, r: null }, vel = { k: {}, r: {} }, weight = { k: 900, r: 900 };
  let raf = 0, last = 0, start = 0, run = 1, jump = false;  // jump: the next frame puts the pieces in place (a resize)

  // the scroll over which it castles: the run while the title page is pinned. A title page taller than the window
  // pins once its bottom is in sight (a negative top), so all of it can still be read
  const measure = () => {
    const bar = document.querySelector(".top")?.offsetHeight || 56, runEl = hero.nextElementSibling;
    hero.style.setProperty("--hero-top", Math.min(bar, innerHeight - hero.offsetHeight) + "px");
    const pin = parseFloat(getComputedStyle(hero).top) || 0;
    let top = 0;  // by layout: the view's arrival slide is a transform
    for (let e = hero.parentElement; e; e = e.offsetParent) top += e.offsetTop;
    start = Math.max(0, top - pin);
    run = Math.max(1, (runEl?.offsetHeight || 300) * 0.92);
  };
  function frame(now) {
    const dt = Math.min(0.05, last ? (now - last) / 1000 : 1 / 60);
    last = now;
    const mo = motion(), W = stage.clientWidth, s = els.k.offsetWidth || 1;
    const t = targets(clamp((scrollY - start) / run), W, s);
    // the weight follows the title's scroll: heavy to thin in a wave, the king a little before the rook
    const pw = clamp(scrollY / thinRun(hero));
    const f = mo === "off" ? 1 : 1 - Math.exp(-dt * 1000 / 90);
    let moving = false;
    for (const id of ["k", "r"]) {
      const wave = smooth(clamp((pw - (id === "k" ? 0 : 0.4)) / 0.6));
      const w = 900 - 800 * wave;
      weight[id] += (w - weight[id]) * f;
      if (Math.abs(w - weight[id]) > 0.5) moving = true;
      const wn = (weight[id] - 100) / 800;
      els[id].style.setProperty("--cs-body", lerp(BODY[0], BODY[1], wn).toFixed(2));
      els[id].style.setProperty("--cs-line", lerp(LINE[0], LINE[1], wn).toFixed(2));
      els[id].style.setProperty("--cs-frame", lerp(FRAME[0], FRAME[1], wn).toFixed(4));
      els[id].style.setProperty("--cs-ink", (smooth(clamp((wn - INKED[0]) / (INKED[1] - INKED[0]))) * 100).toFixed(1) + "%");

      // the springs: each value pulled toward its target (off: just the target)
      const goal = t[id], cur = (state[id] ||= { ...goal }), v = vel[id];
      if (mo === "off" || !SPRING[mo] || jump) {
        Object.assign(cur, goal);
        for (const key of keys) v[key] = 0;
      }
      else {
        const [k, z] = SPRING[mo], c = 2 * Math.sqrt(k) * z;
        for (const key of keys) {
          const a = k * (goal[key] - cur[key]) - c * (v[key] || 0);
          v[key] = (v[key] || 0) + a * dt;
          cur[key] += v[key] * dt;
          const far = Math.abs(goal[key] - cur[key]) > (key === "r" ? 0.2 : key === "sc" || key === "lift" ? 0.001 : 0.3);
          if (far || Math.abs(v[key]) > (key === "r" ? 2 : 0.5)) moving = true;
        }
      }
      // lean into the motion while held; squash where it overshoots the floor
      const lean = clamp(((v.x || 0) / s) * (LEAN[mo] || 0), -MAX_LEAN, MAX_LEAN) * clamp(cur.lift * 3);
      const under = Math.max(0, cur.y) / s, sy = 1 - Math.min(0.16, under * 2.2), sx = 1 + (1 - sy) * 0.7;
      // it turns about its middle (a square spun about its foot would swing through the title), and squashes on its foot
      const mid = (s / 2).toFixed(2);
      els[id].style.transform = `translate(${cur.x.toFixed(2)}px, ${Math.min(0, cur.y).toFixed(2)}px) translateY(-${mid}px) rotate(${(cur.r + lean).toFixed(2)}deg) translateY(${mid}px) scale(${(cur.sc * sx).toFixed(4)}, ${(cur.sc * sy).toFixed(4)})`;
      els[id].style.setProperty("--cs-lift", clamp(cur.lift).toFixed(3));
      // motion lines: from the piece's middle, pointing back along its way, longer and darker the faster it goes
      const vx = v.x || 0, vy = v.y || 0, speed = Math.hypot(vx, vy) / s;
      const go = clamp((speed - TRAIL[0]) / (TRAIL[1] - TRAIL[0]));
      const tr = trails[id];
      if (go > 0.01) {
        tr.style.opacity = smooth(go).toFixed(3);
        tr.style.setProperty("--cs-len", (0.25 + 0.75 * go).toFixed(3));
        tr.style.transform = `translate(${(cur.x + s / 2).toFixed(2)}px, ${(Math.min(0, cur.y) - s / 2).toFixed(2)}px) rotate(${(Math.atan2(vy, vx) * 180 / Math.PI).toFixed(1)}deg)`;
      }
      else tr.style.opacity = "0";
    }
    jump = false;
    els.r.style.zIndex = t.r.lift > 0.5 || state.r.lift > 0.5 ? "2" : "";  // the rook passes over the king
    raf = moving ? requestAnimationFrame(frame) : 0;
    if (!raf) last = 0;
  }
  const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };
  const resize = () => { measure(); jump = true; kick(); };  // a new size: the pieces are just there, no flying across
  measure();
  addEventListener("scroll", kick, { passive: true });
  addEventListener("resize", resize);
  document.fonts?.ready.then(() => { if (raf !== -1) resize(); });  // the title's font moves the stage once it's in
  kick();
  return () => {
    removeEventListener("scroll", kick);
    removeEventListener("resize", resize);
    cancelAnimationFrame(raf);
    raf = -1;
  };
}
