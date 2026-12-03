// Shared by the Play and Analyse placeholders until they get their real views: the board at the start position,
// and the move labels as the analysis will show them.
import { S } from "../state.js";
import { Board } from "../board/board.js";
export { LABELS, labelList } from "../analysis/labels.js";

export const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// startBoard(host): a non-interactive board at the start position inside host; returns the cleanup (a view's
// render can return it). Put the host in the stage: <div class="board-stage"></div>.
export function startBoard(host) {
  const b = new Board(host, { coords: S.settings?.coords ?? true });
  b.set(START);
  return () => b.destroy();
}
