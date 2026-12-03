// Settings: appearance, the data folder, the engine and Lichess (later), and about.
import { S, app, THEMES, MOTIONS } from "../state.js";
import { dropdown, esc, key, withKey } from "../ui.js";

key({ keys: ["o"], label: "Open the data folder", group: "Settings", view: "settings", run: () => app.revealData() });

export default {
  title: "Settings",
  render(root) {
    root.innerHTML = `
      <section class="page">
        <p class="label faint">Settings</p>
        <h1 class="page-h">Settings</h1>
      </section>
      <h2 class="bar">Appearance</h2>
      <div class="pad set-rows">
        <div class="set-row"><span class="label faint" id="l-theme">Theme</span><span data-slot="theme"></span><p class="faint">System follows the computer's light or dark mode. <kbd>T</kbd> switches anywhere.</p></div>
        <div class="set-row"><span class="label faint" id="l-motion">Motion</span><span data-slot="motion"></span><p class="faint">How pieces and panels move. The computer's reduce-motion setting always turns it off. <kbd>M</kbd> switches anywhere.</p></div>
      </div>
      <h2 class="bar">Data</h2>
      <div class="pad set-rows">
        <div class="set-row"><span class="label faint">Data folder</span><code>${esc(S.info.data)}</code><p><button class="bk" type="button" data-reveal data-tip="${withKey("Open the data folder", "o")}">Open folder</button></p></div>
      </div>
      <h2 class="bar">Engine</h2>
      <div class="pad set-rows">
        <div class="set-row"><span class="label faint">Stockfish</span><span class="faint">Not set up yet</span><p class="faint">Stockfish 19 is downloaded from its official release the first time it's needed (about 76 MB, once).</p></div>
      </div>
      <h2 class="bar">Lichess</h2>
      <div class="pad set-rows">
        <div class="set-row"><span class="label faint">Account</span><span class="faint">Not signed in</span><p><button class="bk" type="button" aria-disabled="true" data-soon="Signing in to Lichess" data-tip="Coming soon">Sign in</button></p></div>
      </div>
      <h2 class="bar">About</h2>
      <div class="pad set-rows">
        <div class="set-row"><span class="label faint">Version</span><span class="num">${esc(S.info.version)}</span><p class="faint">${esc(S.info.os)} · ${esc(S.info.arch)}</p></div>
        <div class="set-row"><span class="label faint">Licence</span><span>MIT</span><p class="faint">Type: Allo, under the SIL Open Font License.</p></div>
      </div>`;

    const theme = dropdown(THEMES, S.settings.theme, { name: "Theme" });
    const mot = dropdown(MOTIONS, S.settings.motion, { name: "Motion" });
    theme.setAttribute("aria-labelledby", "l-theme");
    mot.setAttribute("aria-labelledby", "l-motion");
    theme.addEventListener("change", () => app.setSettings({ theme: theme.value }));
    mot.addEventListener("change", () => app.setSettings({ motion: mot.value }));
    root.querySelector('[data-slot="theme"]').replaceWith(theme);
    root.querySelector('[data-slot="motion"]').replaceWith(mot);
    root.querySelector("[data-reveal]").addEventListener("click", () => app.revealData());

    // a setting changed elsewhere (T, M or the finder): show it here too
    const sync = () => { theme.value = S.settings.theme; mot.value = S.settings.motion; };
    document.addEventListener("settings", sync);
    return () => document.removeEventListener("settings", sync);
  },
};
