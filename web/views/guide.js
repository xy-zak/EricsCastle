// The guide: how Eric's Castle works, in short: the views, importing, the keys for each view, and the data folder.
import { S } from "../state.js";
import { esc, keyName, showKeys, withKey } from "../ui.js";

// [keys, what they do]: the keys worth knowing per view (? lists every one, for the view you're in)
const KEYS = {
  Library: [
    [["j", "k"], "move the cursor down and up the table"],
    [["Enter"], "open the game under the cursor"],
    [["f"], "filter by any words; c clears every filter"],
    [["s", "r"], "sort by the next column; reverse the order"],
    [["n"], "show the next 100 games"],
    [["i"], "import: paste PGN or FEN, choose files"],
  ],
  Analyse: [
    [["←", "→"], "step back and forward"],
    [["↑", "↓"], "the start and the end (Home and End too)"],
    [["f"], "flip the board"],
    [["e"], "the engine on or off: the eval bar, the best lines and the best move as an arrow"],
    [["l"], "preview the engine's best line; ← → walk it, Esc comes back"],
    [["b"], "the Book tab, or back to the Engine tab"],
    [["x"], "your arrows on or off (right-drag draws one); the engine's stay"],
    [["⌫"], "back to the game from a variation"],
    [["p"], "set this position up in the board editor"],
  ],
};

export default {
  title: "Guide",
  render(root) {
    root.innerHTML = `
      <section class="page">
        <p class="label faint">Guide</p>
        <h1 class="page-h">How Eric's Castle works</h1>
        <p class="lede">Eric's Castle is one program on this computer. It runs while its window is open and shows itself in your browser. Nothing is sent anywhere unless you sync from Lichess. The one download is Stockfish, from its official release, the first time it's needed.</p>
        <div class="guide-cols">
          <section class="guide-card">
            <h2>The views</h2>
            <dl class="ruled-dl">
              <dt>Library</dt><dd>Every game: played here, imported as PGN, or synced from Lichess. Filter by player, colour, result, speed, opening, source, dates or any words; click a header to sort.</dd>
              <dt>Play</dt><dd>A friend on this screen, or the bot: Stockfish at any strength from 1320 to 3190 Elo, with hints if you allow them. Clocks and takebacks either way, from the start or any position. The bot plays every game out, so it declines draw offers.</dd>
              <dt>Analyse</dt><dd>One game, move by move: the opening's name as it's played, Book moves marked, the clocks and the captured pieces. Move a piece to explore a variation; it isn't saved. Turn the engine on for Stockfish's eval bar and its three best lines; click a move in a line to see that position.</dd>
              <dt>Board editor</dt><dd>Set up any position, then play it or analyse it. Open it from Play's start choice or from Analyse.</dd>
              <dt>Settings</dt><dd>Theme, motion, the board, the data folder, and the engine: its threads and memory, or an engine of your own.</dd>
            </dl>
          </section>
          <section class="guide-card">
            <h2>Importing games</h2>
            <p>Drop <code>.pgn</code> files anywhere on the Library, or use <b>+ Import</b>: paste PGN (one game or thousands), paste a FEN to analyse a position, or choose files.</p>
            <p class="faint">Games you already have are skipped as duplicates. A game that can't be read is listed with its number and line; the rest still come in. Comments, clocks and variations are kept in the file.</p>
          </section>
          <section class="guide-card">
            <h2>Your data</h2>
            <p>Everything is kept as ordinary files in one folder, safe to back up or copy to another computer:</p>
            <p><code>${esc(S.info.data)}</code></p>
            <p class="faint">Each game is a standard <code>.pgn</code> file in <code>games</code>, which opens in any chess program. A deleted game moves to <code>trash</code>. Settings are in <code>config.json</code>.</p>
          </section>
          <section class="guide-card">
            <h2>Keys</h2>
            <p>Every action has a key, named in its tooltip. <kbd>/</kbd> finds anything, <kbd>?</kbd> lists every key for the view you're in, <kbd>1</kbd>–<kbd>5</kbd> change view, and <kbd>Esc</kbd> closes the top-most thing.</p>
            ${Object.entries(KEYS).map(([view, list]) => `
              <h3 class="label faint guide-keys-h">${view}</h3>
              <dl class="ruled-dl guide-keys">${list.map(([ks, what]) => `<dt>${ks.map((k) => `<kbd>${esc(keyName(k))}</kbd>`).join(" ")}</dt><dd>${esc(what)}</dd>`).join("")}</dl>`).join("")}
            <p class="row"><button class="bk" type="button" data-keys data-tip="${withKey("Show the keys", "?")}">Show the keys</button></p>
          </section>
        </div>
      </section>`;
    root.querySelector("[data-keys]").addEventListener("click", showKeys);
  },
};
