// The board's first appearance: a drawn grid. A paper cover hides the real board (pieces, highlights and all, which are
// already in place underneath, so a set() during the intro needs nothing from here); 9 + 9 ink hairlines are plotted
// on it (the horizontals race out from the origin's file to both edges, the bottom one first; the verticals shoot up from
// the bottom edge, staggered by distance), then the 64 square covers shrink away from their centres in a diagonal wave
// out from the origin, one diagonal after the next as the lines were drawn one after the next, and the lines fade as
// the board's own square edges take over.
//
// One inline SVG per board (viewBox 0–800, stretched: the board's size comes from its container), made only while the
// intro runs and removed after it. Only Web Animations: no frame loop, no timers beyond one fallback. The layer is
// pointer-events: none (board.css), so the board takes clicks and drags from the first frame.
//
// The overlay is in screen space, so the origin is always the viewer's bottom-left square: a1 for White, h8 for a
// flipped board; the board's orientation doesn't change anything here.
//
//   const intro = playIntro(root, { motion })   // motion: "expressive" | "calm" ("off" plays nothing)
//   intro.cancel()                              // removes the layer and stops everything; safe any time, any number of times
const NS = "http://www.w3.org/2000/svg";
const TINY = 140;        // a board narrower than this (px) just fades its cover: thumbnails stay quiet
const STEP = 100;        // a square, in viewBox units
const LINES = 450;       // the grid is drawn by here (ms, at expressive speed); the squares open from here on
const WAVE = 32;         // ms of delay per diagonal out from the origin (14 diagonals: the wave crosses in ~450 ms)
const OPEN = 260;        // one square's opening: short against the wave, so the squares open in turn, not together
const FADE = 600;        // the lines fading out, while the wave crosses

const svgEl = (tag, attrs) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
};

export function playIntro(root, { motion = "expressive" } = {}) {
  const none = { cancel() {} };
  if (motion === "off" || !root.animate) return none;
  const k = motion === "calm" ? 0.7 : 1, expr = motion !== "calm";
  const anims = [];
  let layer = null, timer = 0, done = false;

  const cancel = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    for (const a of anims) a.cancel();
    anims.length = 0;
    layer?.remove();
    layer = null;
  };
  const run = (el, frames, opts) => {
    const a = el.animate(frames, { fill: "both", ...opts });
    anims.push(a);
    return a;
  };

  if (root.getBoundingClientRect().width < TINY) {
    layer = document.createElement("div");
    layer.className = "b-intro b-intro-fade";
    root.appendChild(layer);
    const total = 250 * k;
    run(layer, [{ opacity: 1 }, { opacity: 0 }], { duration: total, easing: "ease-out" });
    timer = setTimeout(cancel, total + 250);
    anims[0].onfinish = cancel;
    return { cancel };
  }

  layer = svgEl("svg", { class: "b-intro", viewBox: "0 0 800 800", preserveAspectRatio: "none", "aria-hidden": "true" });
  const covers = svgEl("g", {}), grid = svgEl("g", {});
  layer.append(covers, grid);
  const at = (i) => Math.min(799.5, Math.max(0.5, i * STEP));  // the outer lines sit inside the frame
  let last = null, lastEnd = 0;
  const track = (a, end) => { if (end >= lastEnd) { lastEnd = end; last = a; } };

  // the grid: from the origin (the bottom-left corner), horizontals first, verticals just behind
  const ease = expr ? "cubic-bezier(.2, .8, .2, 1)" : "cubic-bezier(.4, 0, .2, 1)";
  for (let j = 0; j <= 8; j++) {  // j: lines up from the bottom edge
    const y = at(8 - j);
    const ln = svgEl("line", { class: "il", x1: 0, x2: 800, y1: y, y2: y });
    ln.style.transformOrigin = `${STEP / 2}px ${y}px`;
    grid.appendChild(ln);
    const delay = 18 * j * k, dur = 240 * k;
    run(ln, [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { delay, duration: dur, easing: ease });
  }
  for (let i = 0; i <= 8; i++) {  // i: lines out from the left edge
    const x = at(i);
    const ln = svgEl("line", { class: "il", x1: x, x2: x, y1: 0, y2: 800 });
    ln.style.transformOrigin = `${x}px 800px`;
    grid.appendChild(ln);
    const delay = (20 + 20 * i) * k, dur = 240 * k;
    run(ln, [{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }], { delay, duration: dur, easing: ease });
  }

  run(grid, [{ opacity: 1 }, { opacity: 0 }], { delay: LINES * k, duration: FADE * k, easing: "linear" });  // the lines fade as the squares open

  // the squares: each cover (a hair over its square, so no seams) shrinks away from its centre, diagonal by diagonal
  for (let r = 0; r < 8; r++) {      // r: rows up from the bottom
    for (let c = 0; c < 8; c++) {
      const x = c * STEP, y = (7 - r) * STEP;
      const sq = svgEl("rect", { class: "ic", x: x - 0.5, y: y - 0.5, width: STEP + 1, height: STEP + 1 });
      sq.style.transformOrigin = `${x + STEP / 2}px ${y + STEP / 2}px`;
      covers.appendChild(sq);
      const delay = (LINES + WAVE * (c + r)) * k, dur = OPEN * k;
      const frames = expr
        ? [{ transform: "scale(1)", easing: "ease-out" }, { transform: "scale(1.06)", offset: 0.18, easing: "cubic-bezier(.35, .1, .3, 1)" }, { transform: "scale(0)" }]
        : [{ transform: "scale(1)" }, { transform: "scale(0)" }];
      const a = run(sq, frames, { delay, duration: dur, easing: expr ? "linear" : "cubic-bezier(.4, 0, .2, 1)" });
      track(a, delay + dur);
    }
  }
  root.appendChild(layer);
  // finished: the last cover has gone. A timer backs it up in case an animation is cancelled from outside.
  last.onfinish = cancel;
  timer = setTimeout(cancel, lastEnd + 400);
  return { cancel };
}
