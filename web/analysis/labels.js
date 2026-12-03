// The move labels, shared by the move list, the board badges and (from M4) the analysis: glyph, word, colour and
// shape, never colour alone (docs/PLAN.md, "Analysis: pass, win %, accuracy, labels").
import { esc } from "../ui.js";
import { t } from "../i18n/i18n.js";

// word and note are in the catalog (analyse.label.<id>, analyse.labelNote.<id>). colour is a palette token's name.
// outline: drawn as a ring, not filled (a slip). shape: a Vopus point shape for the eval graph (labelShape); the
// marks in the move list and on the board are all the same square.
export const LABELS = [
  { id: "brilliant", glyph: "!!", word: t("analyse.label.brilliant"), note: t("analyse.labelNote.brilliant"), colour: "cyan", shape: "sunburst" },
  { id: "great", glyph: "!", word: t("analyse.label.great"), note: t("analyse.labelNote.great"), colour: "blue", shape: "cookie" },
  { id: "best", glyph: "★", word: t("analyse.label.best"), note: t("analyse.labelNote.best"), colour: "green", shape: "disc" },
  { id: "excellent", glyph: "✓", word: t("analyse.label.excellent"), note: t("analyse.labelNote.excellent"), colour: "ink", shape: "disc" },
  { id: "good", glyph: "·", word: t("analyse.label.good"), note: t("analyse.labelNote.good"), colour: "faint", shape: "disc" },
  { id: "book", glyph: "□", word: t("analyse.label.book"), note: t("analyse.labelNote.book"), colour: "violet", shape: "disc" },
  { id: "inaccuracy", glyph: "?!", word: t("analyse.label.inaccuracy"), note: t("analyse.labelNote.inaccuracy"), colour: "orange", shape: "square", outline: true },
  { id: "mistake", glyph: "?", word: t("analyse.label.mistake"), note: t("analyse.labelNote.mistake"), colour: "orange", shape: "square" },
  { id: "miss", glyph: "✗", word: t("analyse.label.miss"), note: t("analyse.labelNote.miss"), colour: "pink", shape: "square" },
  { id: "blunder", glyph: "??", word: t("analyse.label.blunder"), note: t("analyse.labelNote.blunder"), colour: "del", shape: "diamond" },
];

export const label = (id) => LABELS.find((l) => l.id === id) || null;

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

// A label's mark: a small dot in the label's colour that opens (cls "open", or on the move list's current move) into a
// square with the glyph centred on it. Sized by its CSS (.lab-mark); the dot grows into the square.
export function labelMark(id, cls = "") {
  const l = label(id);
  if (!l) return "";
  return `<span class="lab-mark ${cls}${l.outline ? " lab-outline" : ""}" style="--c: var(--${l.colour})" role="img" aria-label="${esc(l.word)}">` +
    `<i class="lab-box" aria-hidden="true"></i><b aria-hidden="true">${esc(l.glyph)}</b></span>`;
}
