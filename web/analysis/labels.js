// The move labels, shared by the move list, the board badges and the analysis (docs/PLAN.md, "Labels").
import { esc } from "../ui.js";

// The move labels: glyph, word, colour and shape, never colour alone (docs/PLAN.md, "Labels").
// colour is a palette token's name. shape is the mark's outline: the four Vopus point shapes for the labels that
// matter most, a disc for the rest; outline: drawn as a ring, not filled (a slip).
export const LABELS = [
  { id: "brilliant", glyph: "!!", word: "Brilliant", note: "a sound, unforced sacrifice", colour: "cyan", shape: "sunburst" },
  { id: "great", glyph: "!", word: "Great", note: "the only move that holds", colour: "blue", shape: "cookie" },
  { id: "best", glyph: "★", word: "Best", note: "the engine's first choice", colour: "green", shape: "disc" },
  { id: "excellent", glyph: "✓", word: "Excellent", note: "almost as good as best", colour: "ink", shape: "disc" },
  { id: "good", glyph: "·", word: "Good", note: "a small loss", colour: "faint", shape: "disc" },
  { id: "book", glyph: "□", word: "Book", note: "opening theory", colour: "violet", shape: "disc" },
  { id: "inaccuracy", glyph: "?!", word: "Inaccuracy", note: "a slip", colour: "orange", shape: "square", outline: true },
  { id: "mistake", glyph: "?", word: "Mistake", note: "a real loss", colour: "orange", shape: "square" },
  { id: "miss", glyph: "✗", word: "Miss", note: "an opponent's error, not punished", colour: "pink", shape: "square" },
  { id: "blunder", glyph: "??", word: "Blunder", note: "a game-changing loss", colour: "del", shape: "diamond" },
];

export const label = (id) => LABELS.find((l) => l.id === id) || null;

export function labelList() {
  return `<ul class="labels">${LABELS.map((l) => `<li><span class="lab lab-${l.id}" aria-hidden="true">${esc(l.glyph)}</span><b>${esc(l.word)}</b><span class="faint">${esc(l.note)}</span></li>`).join("")}</ul>`;
}

// The shapes as SVG paths in a 24×24 box, sampled from polar curves: a soft sunburst (12 rays), a cookie (8 scallops),
// a soft square (a superellipse), a puffy diamond (the soft square turned 45°) and a disc.
const SHAPES = {};
function polar(r) {
  let d = "";
  for (let i = 0; i < 96; i++) {
    const a = (i / 96) * 2 * Math.PI, rr = r(a);
    d += (i ? "L" : "M") + (12 + rr * Math.cos(a)).toFixed(2) + " " + (12 + rr * Math.sin(a)).toFixed(2);
  }
  return d + "Z";
}
const superellipse = (R, turn) => (a) => {
  const t = a - turn;
  return R / Math.pow(Math.abs(Math.cos(t)) ** 4 + Math.abs(Math.sin(t)) ** 4, 1 / 4);
};
export function labelShape(shape) {
  if (!SHAPES[shape]) {
    SHAPES[shape] = polar({
      sunburst: (a) => 11.4 * (0.86 + 0.14 * Math.cos(12 * a)),
      cookie: (a) => 11.2 * (0.92 + 0.08 * Math.cos(8 * a)),
      square: superellipse(10, 0),
      diamond: superellipse(10.6, Math.PI / 4),
    }[shape] || (() => 11));
  }
  return SHAPES[shape];
}

// A label's mark as inline SVG: the shape in the label's colour with the glyph on it. Sized by its CSS (.lab-mark).
export function labelMark(id, cls = "") {
  const l = label(id);
  if (!l) return "";
  return `<span class="lab-mark ${cls}${l.outline ? " lab-outline" : ""}" style="--c: var(--${l.colour})" role="img" aria-label="${esc(l.word)}">` +
    `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${labelShape(l.shape)}"/></svg><b aria-hidden="true">${esc(l.glyph)}</b></span>`;
}
