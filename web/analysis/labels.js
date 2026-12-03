// The move labels, shared by the move list, the board badges and (from M4) the analysis: glyph, word and colour,
// never colour alone (docs/PLAN.md, "Analysis: pass, win %, accuracy, labels").
import { esc } from "../ui.js";
import { t } from "../i18n/i18n.js";

// word and note are in the catalog (analyse.label.<id>, analyse.labelNote.<id>). colour is a palette token's name.
// outline: drawn as a ring, not filled (a slip). Every mark is the same shape everywhere (the move list, the board,
// the eval graph, the library): a dot, which opens into a rounded square with the glyph when it's the active one.
export const LABELS = [
  { id: "brilliant", glyph: "!!", word: t("analyse.label.brilliant"), note: t("analyse.labelNote.brilliant"), colour: "cyan" },
  { id: "great", glyph: "!", word: t("analyse.label.great"), note: t("analyse.labelNote.great"), colour: "blue" },
  { id: "best", glyph: "★", word: t("analyse.label.best"), note: t("analyse.labelNote.best"), colour: "green" },
  { id: "excellent", glyph: "✓", word: t("analyse.label.excellent"), note: t("analyse.labelNote.excellent"), colour: "ink" },
  { id: "good", glyph: "·", word: t("analyse.label.good"), note: t("analyse.labelNote.good"), colour: "faint" },
  { id: "book", glyph: "□", word: t("analyse.label.book"), note: t("analyse.labelNote.book"), colour: "violet" },
  { id: "inaccuracy", glyph: "?!", word: t("analyse.label.inaccuracy"), note: t("analyse.labelNote.inaccuracy"), colour: "orange", outline: true },
  { id: "mistake", glyph: "?", word: t("analyse.label.mistake"), note: t("analyse.labelNote.mistake"), colour: "orange" },
  { id: "miss", glyph: "✗", word: t("analyse.label.miss"), note: t("analyse.labelNote.miss"), colour: "pink" },
  { id: "blunder", glyph: "??", word: t("analyse.label.blunder"), note: t("analyse.labelNote.blunder"), colour: "del" },
];

export const label = (id) => LABELS.find((l) => l.id === id) || null;

// A label's mark: a small dot in the label's colour that opens (cls "open", or on the move list's current move) into a
// square with the glyph centred on it. Sized by its CSS (.lab-mark); the dot grows into the square.
export function labelMark(id, cls = "") {
  const l = label(id);
  if (!l) return "";
  return `<span class="lab-mark ${cls}${l.outline ? " lab-outline" : ""}" style="--c: var(--${l.colour})" role="img" aria-label="${esc(l.word)}">` +
    `<i class="lab-box" aria-hidden="true"></i><b aria-hidden="true">${esc(l.glyph)}</b></span>`;
}
