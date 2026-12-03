// Play: against a friend on this screen, or the bot. The board and local play arrive in M1, the bot in M3.
import { startBoard } from "./stage.js";

export default {
  title: "Play",
  render(root) {
    root.innerHTML = `
      <section class="stage">
        <div class="stage-board"><div class="board-stage"></div></div>
        <div class="stage-side">
          <p class="label faint">Play</p>
          <h1 class="stage-h">A friend on this screen, or the bot.</h1>
          <p class="lede">The bot is Stockfish, set to any strength from 1320 to 3190 Elo. Games can have clocks, takebacks and hints, can start from any position, and go into the library when they end.</p>
          <dl class="props">
            <div><dt class="label faint">Opponent</dt><dd>Friend · Bot</dd></div>
            <div><dt class="label faint">Bot strength</dt><dd class="num">1320–3190</dd></div>
            <div><dt class="label faint">Clock</dt><dd>None · 3+2 · 5+3 · 10+5 · 15+10 · custom</dd></div>
            <div><dt class="label faint">Start</dt><dd>Standard · FEN · board editor</dd></div>
          </dl>
          <p class="row"><button class="do" type="button" aria-disabled="true" data-soon="Playing" data-tip="Coming soon">New game</button></p>
        </div>
      </section>`;
    return startBoard(root.querySelector(".board-stage"));
  },
};
