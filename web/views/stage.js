// Shared by Play and Analyse until the real board arrives (M1): an empty board in the board's own colours and
// coordinates, and the move labels as the analysis will show them.
import { esc } from "../ui.js";

// An empty board, a1 dark in the bottom left. It wipes in diagonally from a1 when the view opens.
export function boardPreview() {
  const files = "abcdefgh".split("").map((f, i) => `<span class="coord file" style="--i:${i}">${f}</span>`).join("");
  const ranks = [1, 2, 3, 4, 5, 6, 7, 8].map((r, i) => `<span class="coord rank" style="--i:${i}">${r}</span>`).join("");
  return `<div class="board-preview" role="img" aria-label="An empty chessboard">${files}${ranks}</div>`;
}

// The move labels: glyph, word and colour, never colour alone (docs/PLAN.md, "Labels").
export const LABELS = [
  { id: "brilliant", glyph: "!!", word: "Brilliant", note: "a sound, unforced sacrifice" },
  { id: "great", glyph: "!", word: "Great", note: "the only move that holds" },
  { id: "best", glyph: "★", word: "Best", note: "the engine's first choice" },
  { id: "excellent", glyph: "✓", word: "Excellent", note: "almost as good as best" },
  { id: "good", glyph: "·", word: "Good", note: "a small loss" },
  { id: "book", glyph: "□", word: "Book", note: "opening theory" },
  { id: "inaccuracy", glyph: "?!", word: "Inaccuracy", note: "a slip" },
  { id: "mistake", glyph: "?", word: "Mistake", note: "a real loss" },
  { id: "miss", glyph: "✗", word: "Miss", note: "an opponent's error, not punished" },
  { id: "blunder", glyph: "??", word: "Blunder", note: "a game-changing loss" },
];

export function labelList() {
  return `<ul class="labels">${LABELS.map((l) => `<li><span class="lab lab-${l.id}" aria-hidden="true">${esc(l.glyph)}</span><b>${esc(l.word)}</b><span class="faint">${esc(l.note)}</span></li>`).join("")}</ul>`;
}
