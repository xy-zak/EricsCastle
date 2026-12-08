// Settings: appearance (with the language), the board, the library (your names), analysis (auto-analyse and the
// depth), the data folder, the engine, the Lichess account (sign in or out; #/settings/lichess scrolls to it) with a
// pointer to the Explorer (Live sync, Other games and the contact email), and about.
// The engine section follows the engine's status live (onEngine): its state (with the install dialog via
// ensureEngine, the download's progress, or why it can't start), threads and hash (PATCH /api/settings), the user's
// own engine (POST / DELETE /api/engine/custom), and Stockfish's licence and source.
import { S, app, THEMES, MOTIONS, PRESETS, languages } from "../state.js";
import { api, ask, dropdown, openDropdown, esc, key, toast, withKey } from "../ui.js";
import { onEngine, ensureEngine, progressWords, mb } from "../engine.js";
import { loadAccount, onAccount, signedIn, signOut, startSignin } from "../lichess.js";
import { isoDate } from "../words.js";
import { t, th } from "../i18n/i18n.js";

let live = null;  // the engine section's actions while Settings is on screen, for its keys
let langDD = null;  // the language's dropdown while Settings is on screen
let depthDD = null;  // the analysis depth's dropdown while Settings is on screen
const SET = { group: t("app.view.settings"), view: "settings" };
key({ ...SET, keys: ["o"], label: t("app.set.key.data"), run: () => app.revealData() });
key({ ...SET, keys: ["i"], label: t("app.set.languageKey"), run: () => langDD && openDropdown(langDD) });

// the board's checkboxes: setting name, key, and its words in app.set.<name> (the caption), …Box (what the box
// says) and …Note (the note under it)
const BOARD = [["coords", "c"], ["legalDots", "l"], ["autoQueen", "q"]];
const flipSetting = (name) => app.setSettings({ [name]: !S.settings[name] });
for (const [name, k] of BOARD) key({ ...SET, keys: [k], label: t(`app.set.${name}Box`), run: () => flipSetting(name) });

key({ ...SET, keys: ["y"], label: t("app.set.key.names"), run: () => { const f = document.getElementById("set-names"); f?.focus(); f?.select(); } });
key({ ...SET, keys: ["a"], label: t("app.set.autoAnalyseBox"), run: () => flipSetting("autoAnalyse") });
key({ ...SET, keys: ["p"], label: t("app.set.key.depth"), run: () => depthDD && openDropdown(depthDD) });
key({ ...SET, keys: ["d"], label: t("app.set.key.install"), when: () => !!live?.canInstall(), run: () => live.install() });
key({ ...SET, keys: ["n"], label: t("app.set.key.threads"), run: () => live && openDropdown(live.threads) });
key({ ...SET, keys: ["h"], label: t("app.set.key.hash"), run: () => live && openDropdown(live.hash) });
key({ ...SET, keys: ["u"], label: t("app.set.key.own"), run: () => live?.focusPath() });
key({ ...SET, keys: ["x"], label: t("app.set.key.reset"), when: () => !!live?.status?.custom && live.status.state !== "installing", run: () => live.reset() });
key({ ...SET, keys: ["g"], label: t("app.set.key.licence"), when: () => !!live?.status?.licence, run: () => live.open("licence") });
key({ ...SET, keys: ["s"], label: t("app.set.key.source"), when: () => !!live?.status?.source, run: () => live.open("source") });
key({ ...SET, keys: ["k"], label: t("app.set.lichessKey"), run: () => live?.signToggle() });

const HASHES = [64, 128, 256, 512, 1024, 2048];

export default {
  title: t("app.view.settings"),
  render(root, args = []) {
    root.innerHTML = `
      <section class="page">
        <p class="label faint">${th("app.view.settings")}</p>
        <h1 class="page-h">${th("app.view.settings")}</h1>
      </section>
      <h2 class="bar">${th("app.set.appearance")}</h2>
      <div class="pad set-rows">
        <div class="set-row"><span class="label faint" id="l-theme">${th("app.set.theme")}</span><span data-slot="theme"></span><p class="faint">${th("app.set.themeNote")}</p></div>
        <div class="set-row"><span class="label faint" id="l-motion">${th("app.set.motion")}</span><span data-slot="motion"></span><p class="faint">${th("app.set.motionNote")}</p></div>
        <div class="set-row"><span class="label faint" id="l-lang">${th("app.set.language")}</span><span data-slot="lang"></span><p class="faint">${th("app.set.languageNote")}</p></div>
      </div>
      <h2 class="bar">${th("app.set.board")}</h2>
      <div class="pad set-rows">
        ${BOARD.map(([name, k]) => `<div class="set-row"><span class="label faint">${th(`app.set.${name}`)}</span><label class="check" data-tip="${esc(withKey(t(`app.set.${name}Box`), k))}"><input type="checkbox" data-set="${name}"> ${th(`app.set.${name}Box`)}</label><p class="faint">${th(`app.set.${name}Note`)}</p></div>`).join("")}
      </div>
      <h2 class="bar">${th("app.view.library")}</h2>
      <div class="pad set-rows">
        <div class="set-row"><label class="label faint" for="set-names">${th("app.set.names")}</label><input class="field" id="set-names" maxlength="2000" spellcheck="false" autocomplete="off"
          placeholder="${esc(t("app.set.namesPlaceholder"))}" data-tip="${esc(withKey(t("app.set.namesTip"), "y"))}"><p class="faint">${th("app.set.namesNote")}</p></div>
      </div>
      <h2 class="bar">${th("app.set.analysis")}</h2>
      <div class="pad set-rows">
        <div class="set-row"><span class="label faint">${th("app.set.autoAnalyse")}</span><label class="check" data-tip="${esc(withKey(t("app.set.autoAnalyseBox"), "a"))}"><input type="checkbox" data-set="autoAnalyse"> ${th("app.set.autoAnalyseBox")}</label><p class="faint">${th("app.set.autoAnalyseNote")}</p></div>
        <div class="set-row"><span class="label faint" id="l-depth">${th("app.set.depth")}</span><span data-slot="depth"></span><p class="faint">${th("app.set.depthNote")}</p></div>
      </div>
      <h2 class="bar">${th("app.set.data")}</h2>
      <div class="pad set-rows">
        <div class="set-row"><span class="label faint">${th("app.set.dataFolder")}</span><code>${esc(S.info.data)}</code><p><button class="bk" type="button" data-reveal data-tip="${esc(withKey(t("app.set.key.data"), "o"))}">${th("app.set.openFolder")}</button></p></div>
      </div>
      <h2 class="bar">${th("app.set.engine")}</h2>
      <div class="pad set-rows set-eng">
        <div class="set-row"><span class="label faint">Stockfish</span><div class="set-eng-state" role="status"><span class="faint">${th("app.set.asking")}</span></div><div class="set-eng-note"></div></div>
        <div class="set-row"><span class="label faint" id="l-threads">${th("app.set.threads")}</span><span data-slot="threads"></span><p class="faint set-threads-note">${th("app.set.threadsNote")}</p></div>
        <div class="set-row"><span class="label faint" id="l-hash">${th("app.set.hash")}</span><span data-slot="hash"></span><p class="faint">${th("app.set.hashNote")}</p></div>
        <div class="set-row"><label class="label faint" for="set-path">${th("app.set.own")}</label>
          <span class="set-path"><input class="field num" id="set-path" spellcheck="false" autocomplete="off" placeholder="${esc(t("app.set.ownPlaceholder"))}" aria-describedby="set-path-check"
            data-tip="${esc(withKey(t("app.set.ownTip"), "u"))}"><button class="do" type="button" data-eng="use" data-tip="${esc(withKey(t("app.set.useTip"), "Enter"))}">${th("app.set.use")}</button></span>
          <div><p class="faint">${th("app.set.ownNote")}</p><p class="set-check" id="set-path-check" role="status" hidden></p></div></div>
        <div class="set-row"><span class="label faint">${th("app.set.licence")}</span><span class="set-eng-links">${th("app.set.stockfishLicence")}</span><p class="faint">${th("app.set.stockfishNote")}</p></div>
      </div>
      <h2 class="bar" id="set-lichess-h">${th("app.set.sites")}</h2>
      <div class="pad set-rows set-lichess" id="set-lichess">
        <div class="set-row"><span class="label faint" id="l-lichess">${th("app.set.lichess")}</span>
          <span class="set-li" data-signin aria-labelledby="l-lichess"></span>
          <div class="set-li-note" data-signin-note></div></div>
        <div class="set-row"><span class="label faint">${th("app.set.sites")}</span><span><a class="set-link" href="#/explorer" data-tip="${esc(withKey(t("app.view.explorer"), "1"))}">${th("app.set.sitesHere")}</a></span><p class="faint">${th("app.set.sitesNote")}</p></div>
      </div>
      <h2 class="bar">${th("app.set.about")}</h2>
      <div class="pad set-rows">
        <div class="set-row"><span class="label faint">${th("app.set.version")}</span><span class="num">${esc(S.info.version)}</span><p class="faint">${esc(S.info.os)} · ${esc(S.info.arch)}</p></div>
        <div class="set-row"><span class="label faint">${th("app.set.licence")}</span><span>MIT</span><p class="faint">${th("app.set.appLicence")}</p></div>
      </div>`;

    const $ = (s) => root.querySelector(s);
    const theme = dropdown(THEMES, S.settings.theme, { name: t("app.set.theme") });
    const mot = dropdown(MOTIONS, S.settings.motion, { name: t("app.set.motion") });
    const lang = dropdown(languages(), S.settings.lang, { name: t("app.set.language") });
    theme.setAttribute("aria-labelledby", "l-theme");
    mot.setAttribute("aria-labelledby", "l-motion");
    lang.setAttribute("aria-labelledby", "l-lang");
    lang.id = "set-lang";
    lang.dataset.tip = withKey(t("app.set.languageKey"), "i");
    theme.addEventListener("change", () => app.setSettings({ theme: theme.value }));
    mot.addEventListener("change", () => app.setSettings({ motion: mot.value }));
    lang.addEventListener("change", () => app.setLanguage(lang.value).then(sync));  // reloads the page once it's saved
    $('[data-slot="theme"]').replaceWith(theme);
    $('[data-slot="motion"]').replaceWith(mot);
    $('[data-slot="lang"]').replaceWith(lang);
    langDD = lang;
    // the analysis depth: the preset Analyse game, Analyse all selected and auto-analyse use
    const depth = dropdown(PRESETS, S.settings.analysisPreset || "standard", { name: t("app.set.depth") });
    depth.setAttribute("aria-labelledby", "l-depth");
    depth.id = "set-depth";
    depth.dataset.tip = withKey(t("app.set.depthTip"), "p");
    depth.addEventListener("change", () => app.setSettings({ analysisPreset: depth.value }).then(sync));
    $('[data-slot="depth"]').replaceWith(depth);
    depthDD = depth;
    $("[data-reveal]").addEventListener("click", () => app.revealData());
    // your names: typed with commas between, saved on leaving the field (or Enter); the server tidies them
    const namesEl = $("#set-names");
    const namesText = () => (S.settings.names || []).join(", ");
    const saveNames = () => {
      const list = namesEl.value.split(",").map((n) => n.trim()).filter(Boolean);
      if (list.join(", ") === namesText()) return (namesEl.value = namesText());
      app.setSettings({ names: list }).then(sync);
    };
    namesEl.addEventListener("blur", saveNames);
    namesEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") namesEl.blur();
      if (e.key === "Escape") { namesEl.value = namesText(); namesEl.blur(); }
    });
    const boxes = root.querySelectorAll("[data-set]");
    boxes.forEach((b) => b.addEventListener("change", () => app.setSettings({ [b.dataset.set]: b.checked }).then(sync)));

    // ── the Lichess account: the sign-in card as a settings row, kept in step by the socket ──
    const liAc = new AbortController(), liSignal = liAc.signal;
    const signinEl = $("[data-signin]"), signinNote = $("[data-signin-note]");
    let account = { signedIn: false };
    const drawSignin = (a) => {
      account = a || { signedIn: false };
      if (!account.signedIn) {
        signinEl.innerHTML = `<button class="do go" type="button" data-signin-go data-tip="${esc(withKey(t("sync.in.button"), "k"))}">${th("sync.in.button")}</button>`;
        signinNote.innerHTML = `<p class="faint">${th("sync.in.what")}</p><ul class="sy-gains"><li>${th("sync.in.faster")}</li><li>${th("sync.in.explorer")}</li><li>${th("sync.in.play")}</li></ul>`;
        return;
      }
      if (account.invalid) {
        signinEl.innerHTML = `<button class="do go" type="button" data-signin-go data-tip="${esc(withKey(t("sync.in.again"), "k"))}">${th("sync.in.again")}</button>`;
        signinNote.innerHTML = `<p class="faint">${th("sync.in.invalid")}</p>`;
        return;
      }
      signinEl.innerHTML = `<span>${th("sync.in.as")} <a class="plr-name" href="${esc(account.url)}" target="_blank" rel="noopener noreferrer">${account.title ? `<span class="plr-title">${esc(account.title)}</span>` : ""}${esc(account.username)}</a></span>
        <button class="do stop" type="button" data-signin-out data-tip="${esc(withKey(t("sync.in.signOut"), "k"))}">${th("sync.in.signOut")}</button>`;
      signinNote.innerHTML = `${account.expires ? `<p class="faint">${th("sync.in.validUntil", { date: isoDate(account.expires) })}</p>` : ""}<p class="faint">${th("sync.in.note")}</p>`;
    };
    signinEl.addEventListener("click", async (e) => {
      const go = e.target.closest("[data-signin-go]");
      if (go) {
        go.disabled = true;
        try {
          await startSignin(liSignal);
        } catch (err) {
          if (!liSignal.aborted) { go.disabled = false; toast(err.message); }
        }
        return;
      }
      const out = e.target.closest("[data-signin-out]");
      if (out) {
        if (!(await ask(t("app.set.signOutTitle"), t("app.set.signOutText"), t("app.set.signOut"), "do stop"))) return;
        out.disabled = true;
        try {
          await signOut(liSignal);
          drawSignin(await loadAccount(liSignal));
        } catch (err) {
          if (!liSignal.aborted) { out.disabled = false; toast(err.message); }
        }
      }
    }, { signal: liSignal });
    const offAccount = onAccount((m) => { if (!liSignal.aborted) drawSignin(m); });
    liSignal.addEventListener("abort", offAccount);
    const accountP = loadAccount(liSignal);
    accountP.then((a) => { if (!liSignal.aborted) drawSignin(a); });
    // #/settings/lichess (or #/settings/signin/<outcome>, the sign-in's return): scroll the section into view after the
    // view's entrance animation, as the Explorer does for Other games
    const scrollLichess = () => {
      const sec = $("#set-lichess-h");
      const enter = document.getAnimations().filter((a) => a.animationName === "view-in").map((a) => a.finished);
      Promise.allSettled(enter).then(() => { if (!liSignal.aborted) sec.scrollIntoView({ block: "start", behavior: "instant" }); });
    };
    if (args[0] === "signin") {
      const outcome = args[1];
      app.setArgs(["lichess"], { replace: true });
      accountP.then((a) => {
        if (liSignal.aborted) return;
        toast(outcome === "ok" ? t("sync.in.ok", { name: a.username || "" })
          : outcome === "denied" ? t("sync.in.denied")
          : outcome === "expired" ? t("sync.in.expired") : t("sync.in.failed"));
      });
    }
    if (args[0] === "signin" || args[0] === "lichess") scrollLichess();

    let status = null, busy = false, dead = false;  // the engine's last status; a custom path or reset on its way
    // ── the engine: threads and hash are settings; their choices fill in once the engine says how many cores ──
    const threadOpts = [{ value: 0, text: t("app.set.auto") }];
    const hashOpts = [];
    const threads = dropdown(threadOpts, S.settings.engineThreads ?? 0, { name: t("app.set.threads") });
    const hash = dropdown(hashOpts, S.settings.engineHash ?? 256, { name: t("app.set.hash") });
    threads.setAttribute("aria-labelledby", "l-threads");
    hash.setAttribute("aria-labelledby", "l-hash");
    threads.dataset.tip = withKey(t("app.set.threadsTip"), "n");
    hash.dataset.tip = withKey(t("app.set.hashTip"), "h");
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
      threadOpts.push({ value: 0, text: t("app.set.auto"), note: t("app.set.autoNote", { auto, n }) });
      for (let i = 1; i <= n; i++) threadOpts.push({ value: i, text: String(i) });
      const cur = S.settings.engineHash ?? 256;
      hashOpts.length = 0;
      for (const h of [...new Set([...HASHES, cur])].sort((a, b) => a - b)) hashOpts.push({ value: h, text: t("app.set.mb", { n: h }) });
      threads.value = S.settings.engineThreads ?? 0;  // redraws its words
      hash.value = cur;
    }
    fillChoices(0);

    // a setting changed elsewhere (T, M or a key), or refused by the server: show it as it is
    const sync = () => {
      theme.value = S.settings.theme;
      if (document.activeElement !== namesEl) namesEl.value = namesText();
      mot.value = S.settings.motion;
      lang.value = S.settings.lang;
      depth.value = S.settings.analysisPreset || "standard";
      boxes.forEach((b) => (b.checked = !!S.settings[b.dataset.set]));
      fillChoices(status?.cores);
    };
    sync();
    document.addEventListener("settings", sync);

    // ── the engine's state, drawn from its status on every change ──
    const stateEl = $(".set-eng-state"), noteEl = $(".set-eng-note"), pathEl = $("#set-path"), check = $("#set-path-check");
    function link(text, href, k) {
      const a = document.createElement("a");
      a.className = "inl set-link";
      a.textContent = text;
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.dataset.tip = withKey(text, k);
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
      const version = st.version || "Stockfish";
      if (st.state === "ready") {
        stateEl.append(para("set-eng-name", st.name || t("app.set.anEngine")));
        const code = document.createElement("code");
        code.textContent = st.path || "";
        stateEl.append(code);
        noteEl.append(para("faint", t(st.custom ? "app.set.yourEngine" : "app.set.downloaded")));
        if (st.error) noteEl.append(para("set-bad", st.error));
        if (!st.custom && st.supported) noteEl.append(actionRow(t("app.set.redownload"), "install", withKey(t("app.set.redownloadTip"), "d")));
      } else if (st.state === "installing") {
        const p = st.progress, frac = p && p.stage === "download" && p.total > 0 ? Math.min(1, p.done / p.total) : p && p.stage !== "download" ? 1 : 0;
        const bar = document.createElement("div"), fill = document.createElement("i");
        bar.className = "eng-bar set-bar";
        bar.setAttribute("role", "progressbar");
        bar.setAttribute("aria-label", t("app.engine.downloadLabel"));
        bar.setAttribute("aria-valuenow", String(Math.round(frac * 100)));
        fill.style.width = (frac * 100).toFixed(1) + "%";
        bar.append(fill);
        stateEl.append(para(null, t("app.set.installing")), bar, para("faint num set-words", progressWords(p)));
        noteEl.append(para("faint", t("app.set.installingNote", { version })));
      } else if (st.state === "broken") {
        stateEl.append(para(null, t("app.set.broken")));
        noteEl.append(para("set-bad", st.error || t("app.set.brokenNote")));
        if (st.supported && !st.custom) noteEl.append(actionRow(t("app.engine.download"), "install", withKey(t("app.set.downloadTip"), "d")));
        if (st.custom) noteEl.append(para("faint", t("app.set.brokenOwn")));
      } else {
        stateEl.append(para("faint", t("app.set.missing")));
        noteEl.append(para("faint", !st.supported ? t("app.set.noDownload")
          : st.asset ? t("app.set.missingNoteSize", { version, mb: mb(st.asset.size) }) : t("app.set.missingNote", { version })));
        if (st.error) noteEl.append(para("set-bad", st.error));
        if (st.supported) noteEl.append(actionRow(t("app.engine.download"), "install", withKey(t("app.set.downloadTip"), "d")));
      }
      // your own engine: Reset when it's in use; neither Use nor Reset while an install owns the engine folder
      const reset = $('[data-eng="reset"]');
      if (st.custom && !reset) $(".set-path").append(action(t("app.set.reset"), "reset", withKey(t("app.set.resetTip"), "x")));
      if (!st.custom && reset) reset.remove();
      const installing = st.state === "installing";
      $('[data-eng="use"]').disabled = installing;
      const resetNow = $('[data-eng="reset"]');
      if (resetNow) resetNow.disabled = installing;
      if (st.custom && !pathEl.value && document.activeElement !== pathEl) pathEl.value = st.path || "";
      // licence and source
      const links = $(".set-eng-links");
      links.replaceChildren();
      if (st.licence) links.append(link(t("app.set.licenceLink"), st.licence, "g"));
      if (st.source) links.append(link(t("app.set.sourceLink"), st.source, "s"));
      $(".set-threads-note").textContent = st.cores ? t("app.set.threadsNoteCores", { n: st.cores }) : t("app.set.threadsNote");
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
      if (!path) { say(true, t("app.set.typePath")); pathEl.focus(); return; }
      busy = true;
      say(false, t("app.set.trying"));
      try {
        const st = await api("/api/engine/custom", { method: "POST", body: { path } });
        if (dead) return;
        say(false, "");
        draw(st);
        toast(t("app.set.using", { name: st.name || t("app.set.yourEngineName") }));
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
        toast(st.state === "ready" ? t("app.set.backTo", { name: st.name || "Stockfish" }) : t("app.set.ownGone"));
      } catch (err) {
        if (!dead) toast(err.message);
      } finally {
        busy = false;
      }
    }
    // missing or broken: the install dialog; a working download: ask, then download again (it keeps working meanwhile)
    async function install() {
      if (!status || status.state === "installing") return;
      if (status.state !== "ready") return ensureEngine("all");
      const version = status.version || "Stockfish";
      const text = status.asset ? t("app.set.againTextSize", { version, mb: mb(status.asset.size) }) : t("app.set.againText", { version });
      if (!(await ask(t("app.set.againTitle"), text, t("app.set.againButton")))) return;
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
      signToggle: () => { if (signedIn(account)) signinEl.querySelector("[data-signin-out]")?.click(); else signinEl.querySelector("[data-signin-go]")?.click(); },
      get status() { return status; },
      canInstall: () => !!status && status.state !== "installing" && status.supported && !status.custom,
      install, reset,
      focusPath: () => { pathEl.scrollIntoView({ block: "nearest", behavior: "instant" }); pathEl.focus(); pathEl.select(); },
      open: (which) => status?.[which] && window.open(status[which], "_blank", "noopener,noreferrer"),
    };

    return () => {
      dead = true;
      live = null;
      langDD = null;
      depthDD = null;
      off();
      liAc.abort();
      root.removeEventListener("click", onClick);
      document.removeEventListener("settings", sync);
    };
  },
};
