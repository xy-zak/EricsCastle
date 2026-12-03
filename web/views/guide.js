// The guide: how Eric's Castle works, in short.
import { S } from "../state.js";
import { esc, showKeys } from "../ui.js";

export default {
  title: "Guide",
  render(root) {
    root.innerHTML = `
      <section class="page">
        <p class="label faint">Guide</p>
        <h1 class="page-h">How Eric's Castle works</h1>
        <p class="lede">Eric's Castle is one program on this computer. It runs while its window is open and shows itself in your browser. Nothing is sent anywhere unless you sync from Lichess.</p>
        <div class="guide-cols">
          <section class="guide-card">
            <h2>The views</h2>
            <dl class="ruled-dl">
              <dt>Library</dt><dd>Every game: played here, imported as PGN, or synced from Lichess.</dd>
              <dt>Play</dt><dd>A friend on this screen, or the bot at any strength from 1320 to 3190 Elo.</dd>
              <dt>Analyse</dt><dd>One game, move by move, with the engine's lines, the opening's name and a label on every move.</dd>
              <dt>Settings</dt><dd>Theme, motion, the engine, your Lichess account and the data folder.</dd>
            </dl>
          </section>
          <section class="guide-card">
            <h2>Your data</h2>
            <p>Everything is kept as ordinary files in one folder, safe to back up or copy to another computer:</p>
            <p><code>${esc(S.info.data)}</code></p>
            <p class="faint">Games are standard <code>.pgn</code> files, which open in any chess program. Settings are in <code>config.json</code>.</p>
          </section>
          <section class="guide-card">
            <h2>Keys</h2>
            <p>Every action has a key, named in its tooltip. <kbd>/</kbd> finds anything, <kbd>?</kbd> lists every key, and <kbd>Esc</kbd> closes the top-most thing.</p>
            <p class="row"><button class="bk" type="button" data-keys>Show the keys</button></p>
          </section>
        </div>
      </section>`;
    root.querySelector("[data-keys]").addEventListener("click", showKeys);
  },
};
