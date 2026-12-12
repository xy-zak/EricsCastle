// Settings: appearance (with the language), the board, the library (your names), analysis (auto-analyse and the
// depth), the data folder, the engine, the Lichess account (sign in or out; #/settings/lichess scrolls to it) with a
// pointer to the Explorer (Live sync, Other games and the contact email), updates (this version, the latest, Check for
// updates, the install, and whether to look on start; #/settings/update scrolls to it) and about.
// The engine section follows the engine's status live (onEngine): its state (with the install dialog via
// ensureEngine, the download's progress, or why it can't start), threads and hash (PATCH /api/settings), the user's
// own engine (POST / DELETE /api/engine/custom), and Stockfish's licence and source.
// The updates section follows the update state live (onUpdate, update.js): the latest version and when it was looked
// for, the Check for updates button (always there), and the button that installs, with its progress, the reasons it
// can't (a Lichess game, a folder it can't write to, a development build) and a confirmation when it would cut
// something short.
import { S, app, THEMES, MOTIONS, PRESETS, languages, fairLocked } from "../state.js";
import { api, ask, dropdown, esc, toast } from "../ui.js";
import { onEngine, ensureEngine, progressWords, mb } from "../engine.js";
import { onUpdate, checkForUpdates, installUpdate, updateWords, versionName } from "../update.js";
import { ACTIVE } from "../accounts.js";
import { loadAccount, onAccount, signOut, startSignin } from "../lichess.js";
import { isoDate, longDate, resultText, ago } from "../words.js";
import { t, th, num } from "../i18n/i18n.js";

// the board's checkboxes: setting name, and its words in app.set.<name> (the caption), …Box (what the box says) and
// …Note (the note under it)
const BOARD = ["coords", "legalDots", "autoQueen"];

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
        ${BOARD.map((name) => `<div class="set-row"><span class="label faint">${th(`app.set.${name}`)}</span><label class="check" data-tip="${esc(t(`app.set.${name}Box`))}"><input type="checkbox" data-set="${name}"> ${th(`app.set.${name}Box`)}</label><p class="faint">${th(`app.set.${name}Note`)}</p></div>`).join("")}
      </div>
      <h2 class="bar">${th("app.view.library")}</h2>
      <div class="pad set-rows">
        <div class="set-row"><label class="label faint" for="set-names">${th("app.set.names")}</label><input class="field" id="set-names" maxlength="2000" spellcheck="false" autocomplete="off"
          placeholder="${esc(t("app.set.namesPlaceholder"))}" data-tip="${esc(t("app.set.namesTip"))}"><p class="faint">${th("app.set.namesNote")}</p></div>
      </div>
      <h2 class="bar">${th("app.set.analysis")}</h2>
      <div class="pad set-rows">
        <div class="set-row"><span class="label faint">${th("app.set.autoAnalyse")}</span><label class="check" data-tip="${esc(t("app.set.autoAnalyseBox"))}"><input type="checkbox" data-set="autoAnalyse"> ${th("app.set.autoAnalyseBox")}</label><p class="faint">${th("app.set.autoAnalyseNote")}</p></div>
        <div class="set-row"><span class="label faint" id="l-depth">${th("app.set.depth")}</span><span data-slot="depth"></span><p class="faint">${th("app.set.depthNote")}</p></div>
      </div>
      <h2 class="bar">${th("app.set.data")}</h2>
      <div class="pad set-rows">
        <div class="set-row"><span class="label faint">${th("app.set.dataFolder")}</span><code>${esc(S.info.data)}</code><p><button class="bk" type="button" data-reveal data-tip="${esc(t("app.set.key.data"))}">${th("app.set.openFolder")}</button></p></div>
        <div class="set-row set-trash"><span class="label faint">${th("app.set.trash")}</span>
          <span class="set-acts">
            <button class="bk" type="button" data-trash-show aria-expanded="false" data-tip="${esc(t("app.set.key.trash"))}">${th("app.set.trashShow")}</button>
            <button class="do stop" type="button" data-trash-empty>${th("app.set.trashEmptyButton")}</button>
          </span>
          <p class="faint" data-trash-line></p>
          <div class="trash-list" data-trash-list hidden></div>
        </div>
      </div>
      <h2 class="bar">${th("app.set.engine")}</h2>
      <div class="pad set-rows set-eng">
        <div class="set-row"><span class="label faint">Stockfish</span><div class="set-eng-state" role="status"><span class="faint">${th("app.set.asking")}</span></div><div class="set-eng-note"></div></div>
        <div class="set-row"><span class="label faint" id="l-threads">${th("app.set.threads")}</span><span data-slot="threads"></span><p class="faint set-threads-note">${th("app.set.threadsNote")}</p></div>
        <div class="set-row"><span class="label faint" id="l-hash">${th("app.set.hash")}</span><span data-slot="hash"></span><p class="faint">${th("app.set.hashNote")}</p></div>
        <div class="set-row"><label class="label faint" for="set-path">${th("app.set.own")}</label>
          <span class="set-path"><input class="field num" id="set-path" spellcheck="false" autocomplete="off" placeholder="${esc(t("app.set.ownPlaceholder"))}" aria-describedby="set-path-check"
            data-tip="${esc(t("app.set.ownTip"))}"><button class="do" type="button" data-eng="use" data-tip="${esc(t("app.set.useTip"))}">${th("app.set.use")}</button></span>
          <div><p class="faint">${th("app.set.ownNote")}</p><p class="set-check" id="set-path-check" role="status" hidden></p></div></div>
        <div class="set-row"><span class="label faint">${th("app.set.licence")}</span><span class="set-eng-links">${th("app.set.stockfishLicence")}</span><p class="faint">${th("app.set.stockfishNote")}</p></div>
      </div>
      <h2 class="bar" id="set-lichess-h">${th("app.set.sites")}</h2>
      <div class="pad set-rows set-lichess" id="set-lichess">
        <div class="set-row"><span class="label faint" id="l-lichess">${th("app.set.lichess")}</span>
          <span class="set-li" data-signin aria-labelledby="l-lichess"></span>
          <div class="set-li-note" data-signin-note></div></div>
        <div class="set-row"><span class="label faint">${th("app.set.sites")}</span><span><a class="set-link" href="#/explorer" data-tip="${esc(t("app.view.explorer"))}">${th("app.set.sitesHere")}</a></span><p class="faint">${th("app.set.sitesNote")}</p></div>
      </div>
      <h2 class="bar" id="set-update-h">${th("app.set.update")}</h2>
      <div class="pad set-rows" id="set-update">
        <div class="set-row"><span class="label faint">${th("app.set.thisVersion")}</span><span class="num" data-upd-version>${esc(versionName(S.info.version, true))}</span><p class="faint">${esc(S.info.os)} · ${esc(S.info.arch)}</p></div>
        <div class="set-row"><span class="label faint">${th("app.set.latest")}</span><div class="set-eng-state" data-upd-latest role="status"></div><div class="set-eng-note" data-upd-note></div></div>
        <div class="set-row" data-upd-row hidden><span class="label faint">${th("app.set.updateRow")}</span><div class="set-eng-state" data-upd-state></div><div class="set-eng-note" data-upd-state-note></div></div>
        <div class="set-row"><span class="label faint">${th("app.set.checkUpdates")}</span><label class="check" data-tip="${esc(t("app.set.checkUpdatesBox"))}"><input type="checkbox" data-set="checkUpdates"> ${th("app.set.checkUpdatesBox")}</label><p class="faint">${th("app.set.checkUpdatesNote")}</p></div>
      </div>
      <h2 class="bar">${th("app.set.about")}</h2>
      <div class="pad set-rows">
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
    lang.dataset.tip = t("app.set.languageKey");
    theme.addEventListener("change", () => app.setSettings({ theme: theme.value }));
    mot.addEventListener("change", () => app.setSettings({ motion: mot.value }));
    lang.addEventListener("change", () => app.setLanguage(lang.value).then(sync));  // reloads the page once it's saved
    $('[data-slot="theme"]').replaceWith(theme);
    $('[data-slot="motion"]').replaceWith(mot);
    $('[data-slot="lang"]').replaceWith(lang);
    // the analysis depth: the preset Analyse game, Analyse all selected and auto-analyse use
    const depth = dropdown(PRESETS, S.settings.analysisPreset || "standard", { name: t("app.set.depth") });
    depth.setAttribute("aria-labelledby", "l-depth");
    depth.id = "set-depth";
    depth.dataset.tip = t("app.set.depthTip");
    depth.addEventListener("change", () => app.setSettings({ analysisPreset: depth.value }).then(sync));
    $('[data-slot="depth"]').replaceWith(depth);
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
        signinEl.innerHTML = `<button class="do go" type="button" data-signin-go data-tip="${esc(t("sync.in.button"))}">${th("sync.in.button")}</button>`;
        signinNote.innerHTML = `<p class="faint">${th("sync.in.what")}</p><ul class="sy-gains"><li>${th("sync.in.faster")}</li><li>${th("sync.in.explorer")}</li><li>${th("sync.in.play")}</li></ul>`;
        return;
      }
      if (account.invalid) {
        signinEl.innerHTML = `<button class="do go" type="button" data-signin-go data-tip="${esc(t("sync.in.again"))}">${th("sync.in.again")}</button>`;
        signinNote.innerHTML = `<p class="faint">${th("sync.in.invalid")}</p>`;
        return;
      }
      signinEl.innerHTML = `<span>${th("sync.in.as")} <a class="plr-name" href="${esc(account.url)}" target="_blank" rel="noopener noreferrer">${account.title ? `<span class="plr-title">${esc(account.title)}</span>` : ""}${esc(account.username)}</a></span>
        <button class="do stop" type="button" data-signin-out data-tip="${esc(t("sync.in.signOut"))}">${th("sync.in.signOut")}</button>`;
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
    // #/settings/lichess (or #/settings/signin/<outcome>, the sign-in's return) and #/settings/update (Home's "Update to …"):
    // scroll the section into view after the view's entrance animation, as the Explorer does for Other games
    const scrollTo = (heading, ...settled) => {
      const sec = $(heading);
      const enter = document.getAnimations().filter((a) => a.animationName === "view-in").map((a) => a.finished);
      Promise.allSettled([...enter, ...settled]).then(() => { if (!liSignal.aborted) sec.scrollIntoView({ block: "start", behavior: "instant" }); });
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
    let scrollUpdate = () => {};
    if (args[0] === "signin" || args[0] === "lichess") scrollTo("#set-lichess-h");
    // the Updates section is below the trash and the engine, which fill in after the page is drawn and push it down: scroll
    // once they have (or after a second at most), and only then
    if (args[0] === "update") scrollUpdate = () => scrollTo("#set-update-h", engineSeen, trashLoaded, new Promise((r) => setTimeout(r, 1000)));

    let engineFirst;
    const engineSeen = new Promise((r) => (engineFirst = r));  // the engine's first status has been drawn
    let status = null, busy = false, dead = false;  // the engine's last status; a custom path or reset on its way
    // ── the trash: deleted games, kept 30 days, restored here or emptied for good ──
    const trashLine = $("[data-trash-line]"), trashList = $("[data-trash-list]");
    const trashShow = $("[data-trash-show]"), trashEmpty = $("[data-trash-empty]");
    let trashItems = [];
    const drawTrash = () => {
      const n = trashItems.length;
      trashLine.textContent = n ? t("app.set.trashCount", { n, count: num(n) }) : t("app.set.trashNone");
      trashEmpty.disabled = !n;
      if (trashList.hidden) return;
      if (!n) {
        trashList.replaceChildren();  // the line beside the buttons already says it's empty
        return;
      }
      trashList.innerHTML = trashItems.map((it) => `<div class="trash-line" data-key="${esc(it.key)}">` +
        `<span class="faint num">${esc(isoDate(it.deleted))}</span>` +
        `<span>${esc(it.white || "?")} – ${esc(it.black || "?")}</span>` +
        `<span class="faint num">${esc(longDate(it.date) || it.date || "–")}</span>` +
        `<span class="num">${esc(resultText(it.result))}</span>` +
        `<button class="bk" type="button" data-trash-restore="${esc(it.key)}">${th("app.set.trashRestore")}</button></div>`).join("");
    };
    async function loadTrash() {
      try {
        trashItems = (await api("/api/trash")).items || [];
      } catch (err) {
        if (!dead) { trashLine.textContent = err.message; trashEmpty.disabled = true; }
        return;
      }
      if (!dead) drawTrash();
    }
    trashShow.addEventListener("click", () => {
      trashList.hidden = !trashList.hidden;
      trashShow.setAttribute("aria-expanded", String(!trashList.hidden));
      trashShow.textContent = t(trashList.hidden ? "app.set.trashShow" : "app.set.trashHide");
      drawTrash();
    });
    trashEmpty.addEventListener("click", async () => {
      if (!trashItems.length) return;
      if (!(await ask(t("app.set.trashEmptyTitle"), t("app.set.trashEmptyText"), t("app.set.trashEmptyButton"), "do stop"))) return;
      try {
        await api("/api/trash", { method: "DELETE" });
      } catch (err) {
        return toast(err.message);
      }
      toast(t("app.set.trashEmptied"));
      loadTrash();
    });
    trashList.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-trash-restore]");
      if (!b) return;
      let res;
      try {
        res = await api("/api/trash/restore", { method: "POST", body: { keys: [b.dataset.trashRestore] } });
      } catch (err) {
        return toast(err.message);
      }
      const id = res?.restored?.[0];
      if (res?.failed?.length) return toast(res.failed[0].message);
      if (id) toast(t("app.set.trashRestored"), { action: [t("app.set.trashOpen"), () => app.go("analyse", id)] });
      loadTrash();
    });
    const trashLoaded = loadTrash();
    // ── the engine: threads and hash are settings; their choices fill in once the engine says how many cores ──
    const threadOpts = [{ value: 0, text: t("app.set.auto") }];
    const hashOpts = [];
    const threads = dropdown(threadOpts, S.settings.engineThreads ?? 0, { name: t("app.set.threads") });
    const hash = dropdown(hashOpts, S.settings.engineHash ?? 256, { name: t("app.set.hash") });
    threads.setAttribute("aria-labelledby", "l-threads");
    hash.setAttribute("aria-labelledby", "l-hash");
    threads.dataset.tip = t("app.set.threadsTip");
    hash.dataset.tip = t("app.set.hashTip");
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

    // a setting changed elsewhere, or refused by the server: show it as it is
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
    // ── updates: the latest version and when it was looked for, Check for updates, and the install ──
    const updLatest = $("[data-upd-latest]"), updNote = $("[data-upd-note]");
    const updRow = $("[data-upd-row]"), updState = $("[data-upd-state]"), updStateNote = $("[data-upd-state-note]");
    let upd = null, updBusy = false, updDead = false;  // the last state; a click's request on its way
    const httpsLink = (text, href) => (/^https:/i.test(href || "") ? link(text, href) : null);
    const updButton = (text, act, tip, disabled) => {
      const b = action(text, act, tip);
      b.dataset.upd = act;
      delete b.dataset.eng;
      b.disabled = !!disabled;
      return b;
    };
    function drawUpdate(st) {
      upd = st;
      if (updDead || !st) return;
      $("[data-upd-version]").textContent = versionName(st.current, true);  // the program's own word: this window may have been open through an update
      const installing = !!st.install;
      // the latest version, and when it was looked for
      updLatest.replaceChildren();
      const out = st.available || st.noFile;
      if (st.checking) updLatest.append(para(null, t("app.set.checking")));
      else if (st.latest) {
        const line = para(null, t(out ? "app.set.latestOut" : st.release ? "app.set.latestSame" : "app.set.latestDev", { version: versionName(st.latest, true) }));
        const page = httpsLink(t("app.set.releasePage"), st.url);
        if (page && (out || !st.release)) line.append(" ", page);
        updLatest.append(line);
      } else if (!st.error) updLatest.append(para("faint", t("app.set.latestNone")));
      updNote.replaceChildren();
      if (st.error) updNote.append(para("set-bad", st.error));
      if (st.checkedAt && !st.checking) updNote.append(para("faint", t("app.set.checkedAgo", { when: ago(st.checkedAt) })));
      const p = para("set-acts");
      p.append(updButton(t("app.set.checkButton"), "check", t("app.set.checkTip"), st.checking || installing || updBusy));
      updNote.append(p);
      // what to do about it
      updState.replaceChildren();
      updStateNote.replaceChildren();
      updRow.hidden = false;
      if (installing) {
        const frac = st.install.stage === "download" ? (st.install.total > 0 ? Math.min(1, st.install.done / st.install.total) : 0) : 1;
        const bar = document.createElement("div"), fill = document.createElement("i");
        bar.className = "eng-bar set-bar";
        bar.setAttribute("role", "progressbar");
        bar.setAttribute("aria-label", t("app.set.updateProgress"));
        bar.setAttribute("aria-valuenow", String(Math.round(frac * 100)));
        fill.style.width = (frac * 100).toFixed(1) + "%";
        bar.append(fill);
        updState.append(bar, para("faint num set-words", updateWords(st.install)));
      } else if (!st.release) {
        updState.append(para("faint", t("app.set.updateDev")));
      } else if (st.available && !st.canWrite) {
        updState.append(para("set-bad", t("app.set.updateCantWrite")));
        const page = httpsLink(t("app.set.updateDownload"), st.url);
        if (page) updStateNote.append(page);
      } else if (st.available) {
        const locked = fairLocked();
        updState.append(updButton(t("app.set.updateButton", { version: versionName(st.latest) }), "install", t("app.set.updateTip"), locked || updBusy));
        updStateNote.append(para("faint", t(locked ? "app.set.updateFair" : "app.set.updateNote")));
      } else if (st.noFile) {
        updState.append(para("faint", t("app.set.updateNoFile")));
        const page = httpsLink(t("app.set.updateDownload"), st.url);
        if (page) updStateNote.append(page);
      } else {
        updRow.hidden = true;
      }
      if (st.installError && !installing) updStateNote.append(para("set-bad", st.installError));
    }
    async function checkUpdate() {
      if (updBusy) return;
      updBusy = true;
      drawUpdate(upd);
      try {
        await checkForUpdates();
      } catch (err) {
        if (!updDead) toast(err.message);
      } finally {
        updBusy = false;
        drawUpdate(upd);
      }
    }
    // the install; what it would cut short is asked about first (the analysis queue, a sync), and the server refuses it
    // during a Lichess game
    async function installUpdateNow() {
      if (updBusy || !upd?.available) return;
      updBusy = true;
      drawUpdate(upd);
      try {
        const [queue, players] = await Promise.all([api("/api/analysis/queue").catch(() => null), api("/api/players").catch(() => null)]);
        if (updDead) return;
        const analysing = !!(queue && (queue.running || queue.queued?.length));
        const syncing = !!players?.players?.some((pl) => pl.sync && ACTIVE.has(pl.sync.state));
        if (analysing || syncing) {
          const text = [t("app.set.updateAskText"), analysing && t("app.set.updateAskAnalysis"), syncing && t("app.set.updateAskSync")].filter(Boolean).join(" ");
          if (!(await ask(t("app.set.updateAskTitle"), text, t("app.set.updateAskButton")))) return;
        }
        await installUpdate();
      } catch (err) {
        if (!updDead) toast(err.message);
      } finally {
        updBusy = false;
        drawUpdate(upd);
      }
    }
    const offUpdate = onUpdate(drawUpdate);
    const redrawUpdate = () => drawUpdate(upd);
    document.addEventListener("fairplay", redrawUpdate);  // a Lichess game starts or ends: the button
    const updTick = setInterval(() => { if (document.visibilityState === "visible") redrawUpdate(); }, 30000);  // "checked 2 min ago"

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
        if (!st.custom && st.supported) noteEl.append(actionRow(t("app.set.redownload"), "install", t("app.set.redownloadTip")));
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
        if (st.supported && !st.custom) noteEl.append(actionRow(t("app.engine.download"), "install", t("app.set.downloadTip")));
        if (st.custom) noteEl.append(para("faint", t("app.set.brokenOwn")));
      } else {
        stateEl.append(para("faint", t("app.set.missing")));
        noteEl.append(para("faint", !st.supported ? t("app.set.noDownload")
          : st.asset ? t("app.set.missingNoteSize", { version, mb: mb(st.asset.size) }) : t("app.set.missingNote", { version })));
        if (st.error) noteEl.append(para("set-bad", st.error));
        if (st.supported) noteEl.append(actionRow(t("app.engine.download"), "install", t("app.set.downloadTip")));
      }
      // your own engine: Reset when it's in use; neither Use nor Reset while an install owns the engine folder
      const reset = $('[data-eng="reset"]');
      if (st.custom && !reset) $(".set-path").append(action(t("app.set.reset"), "reset", t("app.set.resetTip")));
      if (!st.custom && reset) reset.remove();
      const installing = st.state === "installing";
      $('[data-eng="use"]').disabled = installing;
      const resetNow = $('[data-eng="reset"]');
      if (resetNow) resetNow.disabled = installing;
      if (st.custom && !pathEl.value && document.activeElement !== pathEl) pathEl.value = st.path || "";
      // licence and source
      const links = $(".set-eng-links");
      links.replaceChildren();
      if (st.licence) links.append(link(t("app.set.licenceLink"), st.licence));
      if (st.source) links.append(link(t("app.set.sourceLink"), st.source));
      $(".set-threads-note").textContent = st.cores ? t("app.set.threadsNoteCores", { n: st.cores }) : t("app.set.threadsNote");
      fillChoices(st.cores);
      engineFirst();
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
      const upAct = e.target.closest("[data-upd]")?.dataset.upd;
      if (upAct === "check") checkUpdate();
      if (upAct === "install") installUpdateNow();
    };
    root.addEventListener("click", onClick);
    const onPathKey = (e) => { if (e.key === "Enter") { e.preventDefault(); useCustom(); } };
    pathEl.addEventListener("keydown", onPathKey);
    const off = onEngine(draw);
    scrollUpdate();

    return () => {
      dead = updDead = true;
      off();
      offUpdate();
      clearInterval(updTick);
      document.removeEventListener("fairplay", redrawUpdate);
      liAc.abort();
      root.removeEventListener("click", onClick);
      document.removeEventListener("settings", sync);
    };
  },
};
