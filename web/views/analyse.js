// Analyse: one game, move by move, with the engine. The viewer arrives in M2, the engine in M3, labels in M4.
import { startBoard, labelList } from "./stage.js";

export default {
  title: "Analyse",
  render(root) {
    root.innerHTML = `
      <section class="stage">
        <div class="stage-board"><div class="evalbar" aria-hidden="true"><span></span></div><div class="board-stage"></div></div>
        <div class="stage-side">
          <p class="label faint">Analyse</p>
          <h1 class="stage-h">Every game, move by move.</h1>
          <p class="lede">Open a game from the library to step through it. Stockfish runs on this computer and shows its best lines as arrows, each opening is named as it's played, and every move is labelled.</p>
          ${labelList()}
          <p class="row"><a class="bk" href="#/library">Open a game from the library</a></p>
        </div>
      </section>`;
    return startBoard(root.querySelector(".board-stage"));
  },
};
