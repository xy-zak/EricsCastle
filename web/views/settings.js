// Settings: appearance, the board, the data folder, the engine, Lichess (later), and about.
// The engine section follows the engine's status live (onEngine): its state (with the install dialog via
// ensureEngine, the download's progress, or why it can't start), threads and hash (PATCH /api/settings), the user's
// own engine (POST / DELETE /api/engine/custom), and Stockfish's licence and source.
import { S, app, THEMES, MOTIONS } from "../state.js";
import { api, ask, dropdown, openDropdown, esc, key, toast, withKey } from "../ui.js";
import { onEngine, ensureEngine } from "../engine.js";

let live = null;  // the engine section's actions while Settings is on screen, for its keys
const SET = { group: "Settings", view: "settings" };
key({ ...SET, keys: ["o"], label: "Open the data folder", run: () => app.revealData() });

// the board's checkboxes: setting name, key, caption, what the box says, the note under it
const BOARD = [
  ["coords", "c", "Coordinates", "Show coordinates", "Files and ranks in faint type along the board's edges."],
  ["legalDots", "l", "Legal moves", "Show legal-move dots", "Dots on the squares a picked-up piece can go to, rings where it can capture."],
  ["autoQueen", "q", "Promotion", "Always promote to a queen", "Otherwise a menu asks which piece a pawn becomes."],
];
const flipSetting = (name) => app.setSettings({ [name]: !S.settings[name] });
for (const [name, k, , text] of BOARD) key({ ...SET, keys: [k], label: text, run: () => flipSetting(name) });

key({ ...SET, keys: ["d"], label: "Engine: download Stockfish (or download it again)", when: () => !!live?.canInstall(), run: () => live.install() });
// a dropdown out of view: scrolled to at once, and opened once that scroll has happened (a scroll closes the menu)
function openAt(dd) {
  const r = dd.getBoundingClientRect();
  if (r.top >= 0 && r.bottom <= innerHeight) return openDropdown(dd);
  dd.scrollIntoView({ block: "center", behavior: "instant" });
  requestAnimationFrame(() => requestAnimationFrame(() => { if (dd.isConnected) openDropdown(dd); }));
}
key({ ...SET, keys: ["n"], label: "Engine: pick the threads", run: () => live && openAt(live.threads) });
key({ ...SET, keys: ["h"], label: "Engine: pick the hash (memory)", run: () => live && openAt(live.hash) });
key({ ...SET, keys: ["u"], label: "Engine: use my own engine (type its path)", run: () => live?.focusPath() });
key({ ...SET, keys: ["x"], label: "Engine: back to the downloaded Stockfish", when: () => !!live?.status?.custom, run: () => live.reset() });
key({ ...SET, keys: ["g"], label: "Engine: Stockfish's licence (GPL-3)", when: () => !!live?.status?.licence, run: () => live.open("licence") });
key({ ...SET, keys: ["s"], label: "Engine: Stockfish's source code", when: () => !!live?.status?.source, run: () => live.open("source") });

const HASHES = [64, 128, 256, 512, 1024, 2048];
const mb = (n) => (n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0);
const STAGES = { download: "Downloading", verify: "Checking the download", extract: "Unpacking", check: "Trying it once" };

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
      <h2 class="bar">Board</h2>
      <div class="pad set-rows">
        ${BOARD.map(([name, k, caption, text, note]) => `<div class="set-row"><span class="label faint">${caption}</span><label class="check" data-tip="${esc(withKey(text, k))}"><input type="checkbox" data-set="${name}"> ${text}</label><p class="faint">${note}</p></div>`).join("")}
      </div>
      <h2 class="bar">Data</h2>
      <div class="pad set-rows">
        <div class="set-row"><span class="label faint">Data folder</span><code>${esc(S.info.data)}</code><p><button class="bk" type="button" data-reveal data-tip="${withKey("Open the data folder", "o")}">Open folder</button></p></div>
      </div>
      <h2 class="bar">Engine</h2>
      <div class="pad set-rows set-eng">
        <div class="set-row"><span class="label faint">Stockfish</span><div class="set-eng-state" role="status"><span class="faint">Asking the engine…</span></div><div class="set-eng-note"></div></div>
        <div class="set-row"><span class="label faint" id="l-threads">Threads</span><span data-slot="threads"></span><p class="faint set-threads-note">How many of the computer's cores the engine may use. Auto leaves one for everything else.</p></div>
        <div class="set-row"><span class="label faint" id="l-hash">Hash</span><span data-slot="hash"></span><p class="faint">Memory for the engine's search table. More helps long analyses; 256 MB is plenty for most.</p></div>
        <div class="set-row"><label class="label faint" for="set-path">Your own engine</label>
          <span class="set-path"><input class="field num" id="set-path" spellcheck="false" autocomplete="off" placeholder="/full/path/to/engine" aria-describedby="set-path-check"
            data-tip="${esc(withKey("The full path of a UCI engine's program", "u"))}"><button class="do" type="button" data-eng="use" data-tip="Use this engine instead of the download · Enter">Use</button></span>
          <div><p class="faint">Any UCI chess engine on this computer, for when you're offline or have another build.</p><p class="set-check" id="set-path-check" role="status" hidden></p></div></div>
        <div class="set-row"><span class="label faint">Licence</span><span class="set-eng-links">Stockfish: GPL-3</span><p class="faint">Stockfish is free software by the Stockfish developers (GNU GPL version 3), downloaded unchanged from its official release.</p></div>
      </div>
      <h2 class="bar">Lichess</h2>
      <div class="pad set-rows">
        <div class="set-row"><span class="label faint">Account</span><span class="faint">Not signed in</span><p><button class="bk" type="button" aria-disabled="true" data-soon="Signing in to Lichess" data-tip="Coming soon">Sign in</button></p></div>
      </div>
      <h2 class="bar">About</h2>
      <div class="pad set-rows">
        <div class="set-row"><span class="label faint">Version</span><span class="num">${esc(S.info.version)}</span><p class="faint">${esc(S.info.os)} · ${esc(S.info.arch)}</p></div>
        <div class="set-row"><span class="label faint">Licence</span><span>MIT</span><p class="faint">With Allo (SIL Open Font License), chess.js (BSD 2-Clause), the Lichess openings list (CC0) and, once downloaded, Stockfish (GPL-3).</p></div>
      </div>`;

    const $ = (s) => root.querySelector(s);
    const theme = dropdown(THEMES, S.settings.theme, { name: "Theme" });
    const mot = dropdown(MOTIONS, S.settings.motion, { name: "Motion" });
    theme.setAttribute("aria-labelledby", "l-theme");
    mot.setAttribute("aria-labelledby", "l-motion");
    theme.addEventListener("change", () => app.setSettings({ theme: theme.value }));
    mot.addEventListener("change", () => app.setSettings({ motion: mot.value }));
    $('[data-slot="theme"]').replaceWith(theme);
    $('[data-slot="motion"]').replaceWith(mot);
    $("[data-reveal]").addEventListener("click", () => app.revealData());
    const boxes = root.querySelectorAll("[data-set]");
    boxes.forEach((b) => b.addEventListener("change", () => app.setSettings({ [b.dataset.set]: b.checked }).then(sync)));

    let status = null, busy = false, dead = false;  // the engine's last status; a custom path or reset on its way
    // ── the engine: threads and hash are settings; their choices fill in once the engine says how many cores ──
    const threadOpts = [{ value: 0, text: "Auto" }];
    const hashOpts = [];
    const threads = dropdown(threadOpts, S.settings.engineThreads ?? 0, { name: "Threads" });
    const hash = dropdown(hashOpts, S.settings.engineHash ?? 256, { name: "Hash" });
    threads.setAttribute("aria-labelledby", "l-threads");
    hash.setAttribute("aria-labelledby", "l-hash");
    threads.dataset.tip = withKey("The engine's threads", "n");
    hash.dataset.tip = withKey("The engine's hash table, in MB", "h");
    threads.id = "set-threads";
    hash.id = "set-hash";
    threads.addEventListener("change", () => app.setSettings({ engineThreads: threads.value }).then(sync));
    hash.addEventListener("change", () => app.setSettings({ engineHash: hash.value }).then(sync));
    $('[data-slot="threads"]').replaceWith(threads);
    $('[data-slot="hash"]').replaceWith(hash);
    // the choices: Auto and 1..cores; the hash sizes, with the one in use even if it was set by hand
    function fillChoices(cores) {
      const n = Math.max(1, cores || 1), auto = Math.max(1, n - 1);
      threadOpts.length = 0;
      threadOpts.push({ value: 0, text: "Auto", note: `${auto} of ${n}` });
      for (let i = 1; i <= n; i++) threadOpts.push({ value: i, text: String(i) });
      const cur = S.settings.engineHash ?? 256;
      hashOpts.length = 0;
      for (const h of [...new Set([...HASHES, cur])].sort((a, b) => a - b)) hashOpts.push({ value: h, text: `${h} MB` });
      threads.value = S.settings.engineThreads ?? 0;  // redraws its words
      hash.value = cur;
    }
    fillChoices(0);

    // a setting changed elsewhere (T, M, a key or the finder), or refused by the server: show it as it is
    const sync = () => {
      theme.value = S.settings.theme;
      mot.value = S.settings.motion;
      boxes.forEach((b) => (b.checked = !!S.settings[b.dataset.set]));
      fillChoices(status?.cores);
    };
    sync();
    document.addEventListener("settings", sync);

    // ── the engine's state, drawn from its status on every change ──
    const stateEl = $(".set-eng-state"), noteEl = $(".set-eng-note"), pathEl = $("#set-path"), check = $("#set-path-check");
    function link(text, href) {
      const a = document.createElement("a");
      a.className = "inl set-link";
      a.textContent = text;
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      return a;
    }
    function action(text, act, tip) {
      const b = document.createElement("button");
      b.className = "do";
      b.type = "button";
      b.dataset.eng = act;
      b.dataset.tip = tip;
      b.textContent = text;
      return b;
    }
    const para = (cls, text) => {
      const p = document.createElement("p");
      if (cls) p.className = cls;
      if (text != null) p.textContent = text;
      return p;
    };
    const actionRow = (...a) => { const p = para("set-acts"); p.append(action(...a)); return p; };
    function draw(st) {
      status = st;
      stateEl.replaceChildren();
      noteEl.replaceChildren();
      const size = st.asset ? ` (about ${Math.round(st.asset.size / 1048576)} MB, once)` : "";
      if (st.state === "ready") {
        stateEl.append(para("set-eng-name", st.name || "A UCI engine"));
        const code = document.createElement("code");
        code.textContent = st.path || "";
        stateEl.append(code);
        noteEl.append(para("faint", st.custom ? "Your own engine." : "Downloaded from Stockfish's official release; kept in the data folder."));
        if (st.error) noteEl.append(para("set-bad", st.error));
        if (!st.custom && st.supported) noteEl.append(actionRow("↓ Re-download", "install", withKey("Download Stockfish again", "d")));
      } else if (st.state === "installing") {
        const p = st.progress, frac = p && p.stage === "download" && p.total > 0 ? Math.min(1, p.done / p.total) : p && p.stage !== "download" ? 1 : 0;
        const bar = document.createElement("div"), fill = document.createElement("i");
        bar.className = "eng-bar set-bar";
        bar.setAttribute("role", "progressbar");
        bar.setAttribute("aria-label", "Download");
        bar.setAttribute("aria-valuenow", String(Math.round(frac * 100)));
        fill.style.width = (frac * 100).toFixed(1) + "%";
        bar.append(fill);
        stateEl.append(para(null, "Installing"), bar, para("faint num set-words", (STAGES[p?.stage] || "Starting") + (p?.stage === "download" && p.total > 0 ? ` · ${mb(p.done)} of ${mb(p.total)} MB` : "…")));
        noteEl.append(para("faint", `${st.version || "Stockfish"}, from its official release. It carries on if you leave this page.`));
      } else if (st.state === "broken") {
        stateEl.append(para(null, "Can't be started"));
        noteEl.append(para("set-bad", st.error || "The engine can't be started."));
        if (st.supported && !st.custom) noteEl.append(actionRow("↓ Download", "install", withKey("Download Stockfish", "d")));
        if (st.custom) noteEl.append(para("faint", "Fix the path below, or Reset to go back to the download."));
      } else {
        stateEl.append(para("faint", "Not installed"));
        noteEl.append(para("faint", st.supported
          ? `${st.version || "Stockfish"} is downloaded from its official release the first time it's needed${size}.`
          : "There's no Stockfish download for this computer: use an engine of your own below."));
        if (st.error) noteEl.append(para("set-bad", st.error));
        if (st.supported) noteEl.append(actionRow("↓ Download", "install", withKey("Download Stockfish", "d")));
      }
      // your own engine: Reset when it's in use
      const reset = $('[data-eng="reset"]');
      if (st.custom && !reset) $(".set-path").append(action("Reset", "reset", withKey("Back to the downloaded Stockfish", "x")));
      if (!st.custom && reset) reset.remove();
      if (st.custom && !pathEl.value && document.activeElement !== pathEl) pathEl.value = st.path || "";
      // licence and source
      const links = $(".set-eng-links");
      links.replaceChildren();
      if (st.licence) links.append(link("GPL-3 licence", st.licence));
      if (st.source) links.append(link("Source code", st.source));
      for (const a of links.querySelectorAll("a")) a.dataset.tip = withKey(a.textContent, a.textContent.startsWith("GPL") ? "g" : "s");
      $(".set-threads-note").textContent = st.cores
        ? `How many of this computer's ${st.cores} cores the engine may use. Auto leaves one for everything else.`
        : "How many of the computer's cores the engine may use. Auto leaves one for everything else.";
      fillChoices(st.cores);
    }

    function say(bad, text) {
      check.hidden = !text;
      check.classList.toggle("set-bad", bad);
      check.textContent = text;
    }
    async function useCustom() {
      const path = pathEl.value.trim();
      if (busy) return;
      if (!path) { say(true, "Type the full path of the engine's program first."); pathEl.focus(); return; }
      busy = true;
      say(false, "Trying it…");
      try {
        const st = await api("/api/engine/custom", { method: "POST", body: { path } });
        if (dead) return;
        say(false, "");
        draw(st);
        toast(`Using ${st.name || "your engine"}.`);
      } catch (err) {
        if (!dead) say(true, err.message);
      } finally {
        busy = false;
      }
    }
    async function reset() {
      if (busy) return;
      busy = true;
      try {
        const st = await api("/api/engine/custom", { method: "DELETE" });
        if (dead) return;
        pathEl.value = "";
        say(false, "");
        draw(st);
        toast(st.state === "ready" ? `Back to ${st.name || "Stockfish"}.` : "Your own engine is no longer used.");
      } catch (err) {
        if (!dead) toast(err.message);
      } finally {
        busy = false;
      }
    }
    // missing or broken: the install dialog; a working download: ask, then download again (it keeps working meanwhile)
    async function install() {
      if (!status || status.state === "installing") return;
      if (status.state !== "ready") return ensureEngine("for analysis and the bot");
      if (!(await ask("Download Stockfish again?", `It downloads ${status.version || "Stockfish"} again${status.asset ? ` (about ${Math.round(status.asset.size / 1048576)} MB)` : ""} and checks it. The engine you have keeps working until the new one is ready.`, "Download"))) return;
      try {
        const st = await api("/api/engine/install", { method: "POST", body: {} });
        if (!dead) draw(st);
      } catch (err) {
        if (!dead) toast(err.message);
      }
    }

    const onClick = (e) => {
      const act = e.target.closest("[data-eng]")?.dataset.eng;
      if (act === "use") useCustom();
      if (act === "reset") reset();
      if (act === "install") install();
    };
    root.addEventListener("click", onClick);
    const onPathKey = (e) => { if (e.key === "Enter") { e.preventDefault(); useCustom(); } };
    pathEl.addEventListener("keydown", onPathKey);
    const off = onEngine(draw);
    live = {
      threads, hash,
      get status() { return status; },
      canInstall: () => !!status && status.state !== "installing" && status.supported && !status.custom,
      install, reset,
      focusPath: () => { pathEl.scrollIntoView({ block: "nearest", behavior: "instant" }); pathEl.focus(); pathEl.select(); },
      open: (which) => status?.[which] && window.open(status[which], "_blank", "noopener,noreferrer"),
    };

    return () => {
      dead = true;
      live = null;
      off();
      root.removeEventListener("click", onClick);
      document.removeEventListener("settings", sync);
    };
  },
};
