// boardKeysBack: the arrow keys handed back to the screen after a click on the board. Shared by every view with a
// board and keys of its own (Play, its Lichess board, Analyse, the Study reader), so it lives with the board.
// A click or drag on the board focuses it, and a focused board keeps the arrow keys for its own square cursor, so the
// screen's ← → would never run. After a pointer move this hands the keys back to the screen (one more tick, once the
// board has finished with the event); a board reached with Tab keeps them. host: the element the Board is in.
// Returns a function that takes the listener away.
export function boardKeysBack(host) {
  let timer = 0;
  const up = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (host.contains(document.activeElement)) document.activeElement.blur(); });
  };
  host.addEventListener("pointerup", up);
  return () => {
    clearTimeout(timer);
    host.removeEventListener("pointerup", up);
  };
}
