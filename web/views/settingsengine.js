// Settings' engine section (imported only by views/settings.js): Stockfish's state (ready, installing with its
// progress, missing, or broken), threads and hash (PATCH /api/settings), the user's own engine (POST / DELETE
// /api/engine/custom), and its licence and source. It follows the engine's status live (onEngine, engine.js) and
// draws into the section settings.js has laid out: engineHTML is its markup, mountEngine its behaviour.
import { S, app } from "../state.js";
import { api, ask, dropdown, el, esc, extLink, toast } from "../ui.js";
import { onEngine, ensureEngine, progressWords, mb, progressBar } from "../engine.js";
import { t, th } from "../i18n/i18n.js";

const HASHES = [64, 128, 256, 512, 1024, 2048];

const para = (cls, text) => el("p", cls, text);

// the section's markup: the heading and its rows (settings.js puts it in the page)
export const engineHTML = () => `<h2 class="bar">${th("app.set.engine")}</h2>
      <div class="pad set-rows set-eng">
        <div class="set-row"><span class="label faint">Stockfish</span><div class="set-eng-state" role="status"><span class="faint">${th("app.set.asking")}</span></div><div class="set-eng-note"></div></div>
        <div class="set-row"><span class="label faint" id="l-threads">${th("app.set.threads")}</span><span data-slot="threads"></span><p class="faint set-threads-note">${th("app.set.threadsNote")}</p></div>
        <div class="set-row"><span class="label faint" id="l-hash">${th("app.set.hash")}</span><span data-slot="hash"></span><p class="faint">${th("app.set.hashNote")}</p></div>
        <div class="set-row"><label class="label faint" for="set-path">${th("app.set.own")}</label>
          <span class="set-path"><input class="field num" id="set-path" spellcheck="false" autocomplete="off" placeholder="${esc(t("app.set.ownPlaceholder"))}" aria-describedby="set-path-check"
            data-tip="${esc(t("app.set.ownTip"))}"><button class="do" type="button" data-eng="use" data-tip="${esc(t("app.set.useTip"))}">${th("app.set.use")}</button></span>
          <div><p class="faint">${th("app.set.ownNote")}</p><p class="set-check" id="set-path-check" role="status" hidden></p></div></div>
        <div class="set-row"><span class="label faint">${th("app.set.licence")}</span><span class="set-eng-links">${th("app.set.stockfishLicence")}</span><p class="faint">${th("app.set.stockfishNote")}</p></div>
      </div>`;

// Mounts the section's behaviour on the page settings.js has drawn. sync redraws the settings controls (settings.js
// owns them); the answer is fill (the threads and hash choices, from the engine's last status), first (a promise that
// settles when the engine's first status has been drawn: the Updates section waits for it to scroll) and cleanup.
export function mountEngine(root, { sync }) {
  const $ = (s) => root.querySelector(s);
  // ── threads and hash are settings; their choices fill in once the engine says how many cores ──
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

  // ── the engine's state, drawn from its status on every change ──
  let status = null, busy = false, dead = false;  // the engine's last status; a custom path or reset on its way
  let first;
  const seen = new Promise((r) => (first = r));  // the engine's first status has been drawn
  const stateEl = $(".set-eng-state"), noteEl = $(".set-eng-note"), pathEl = $("#set-path"), check = $("#set-path-check");
  function action(text, act, tip) {
    const b = document.createElement("button");
    b.className = "do";
    b.type = "button";
    b.dataset.eng = act;
    b.dataset.tip = tip;
    b.textContent = text;
    return b;
  }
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
      if (!st.custom && st.supported) noteEl.append(actionRow(t("app.set.redownload"), "install", t("app.set.redownloadTip")));
    } else if (st.state === "installing") {
      const p = st.progress, frac = p && p.stage === "download" && p.total > 0 ? Math.min(1, p.done / p.total) : p && p.stage !== "download" ? 1 : 0;
      stateEl.append(para(null, t("app.set.installing")));
      progressBar(stateEl, { cls: "set-bar", label: t("app.engine.downloadLabel") }).set(frac, progressWords(p));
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
    if (st.licence) links.append(extLink(st.licence, "inl set-link", t("app.set.licenceLink")));
    if (st.source) links.append(extLink(st.source, "inl set-link", t("app.set.sourceLink")));
    $(".set-threads-note").textContent = st.cores ? t("app.set.threadsNoteCores", { n: st.cores }) : t("app.set.threadsNote");
    fillChoices(st.cores);
    first();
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

  return {
    fill: () => fillChoices(status?.cores),
    first: seen,
    cleanup() {
      dead = true;
      off();
      root.removeEventListener("click", onClick);
    },
  };
}
