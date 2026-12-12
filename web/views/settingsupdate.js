// Settings' updates section (imported only by views/settings.js): this version, the latest and when it was looked
// for, Check for updates, and the button that installs, with its progress, the reasons it can't (a Lichess game, a
// folder it can't write to, a development build, a program installed from a package) and a confirmation when it
// would cut something short. It follows the update state live (onUpdate, update.js) and draws into the section
// settings.js has laid out: updateHTML is its markup, mountUpdate its behaviour.
import { S, fairLocked } from "../state.js";
import { api, ask, el, esc, extLink, toast } from "../ui.js";
import { progressBar } from "../engine.js";
import { onUpdate, checkForUpdates, installUpdate, updateWords, versionName } from "../update.js";
import { ACTIVE } from "../accounts.js";
import { ago } from "../words.js";
import { t, th } from "../i18n/i18n.js";

const para = (cls, text) => el("p", cls, text);

// the section's markup: the heading and its rows (settings.js puts it in the page)
export const updateHTML = () => `<h2 class="bar" id="set-update-h">${th("app.set.update")}</h2>
      <div class="pad set-rows" id="set-update">
        <div class="set-row"><span class="label faint">${th("app.set.thisVersion")}</span><span class="num" data-upd-version>${esc(versionName(S.info.version, true))}</span><p class="faint">${esc(S.info.os)} · ${esc(S.info.arch)}</p></div>
        <div class="set-row"><span class="label faint">${th("app.set.latest")}</span><div class="set-eng-state" data-upd-latest role="status"></div><div class="set-eng-note" data-upd-note></div></div>
        <div class="set-row" data-upd-row hidden><span class="label faint">${th("app.set.updateRow")}</span><div class="set-eng-state" data-upd-state></div><div class="set-eng-note" data-upd-state-note></div></div>
        <div class="set-row"><span class="label faint">${th("app.set.checkUpdates")}</span><label class="check" data-tip="${esc(t("app.set.checkUpdatesBox"))}"><input type="checkbox" data-set="checkUpdates"> ${th("app.set.checkUpdatesBox")}</label><p class="faint">${th("app.set.checkUpdatesNote")}</p></div>
      </div>`;

// Mounts the section's behaviour on the page settings.js has drawn: it follows the update state, and scroll() brings
// the section into view once what is above it has filled in (ready() gives those promises: the engine's first status,
// the trash's answer). scrollTo is settings' own scroll helper (it also serves the Lichess account).
export function mountUpdate(root, { scrollTo, ready }) {
  const $ = (s) => root.querySelector(s);
  const updLatest = $("[data-upd-latest]"), updNote = $("[data-upd-note]");
  const updRow = $("[data-upd-row]"), updState = $("[data-upd-state]"), updStateNote = $("[data-upd-state-note]");
  let upd = null, updBusy = false, dead = false;  // the last state; a click's request on its way
  const httpsLink = (text, href) => (/^https:/i.test(href || "") ? extLink(href, "inl set-link", text) : null);
  const updButton = (text, act, tip, disabled) => {
    const b = el("button", "do", text);
    b.type = "button";
    b.dataset.upd = act;
    b.dataset.tip = tip;
    b.disabled = !!disabled;
    return b;
  };
  function drawUpdate(st) {
    upd = st;
    if (dead || !st) return;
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
      progressBar(updState, { cls: "set-bar", label: t("app.set.updateProgress") }).set(frac, updateWords(st.install));
    } else if (!st.release) {
      updState.append(para("faint", t("app.set.updateDev")));
    } else if (st.available && st.packaged) {  // installed from a package: the new package brings the update
      updState.append(para("faint", t("app.set.updatePackaged")));
      const page = httpsLink(t("app.set.updateDownload"), st.url);
      if (page) updStateNote.append(page);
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
      if (!dead) toast(err.message);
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
      if (dead) return;
      const analysing = !!(queue && (queue.running || queue.queued?.length));
      const syncing = !!players?.players?.some((pl) => pl.sync && ACTIVE.has(pl.sync.state));
      if (analysing || syncing) {
        const text = [t("app.set.updateAskText"), analysing && t("app.set.updateAskAnalysis"), syncing && t("app.set.updateAskSync")].filter(Boolean).join(" ");
        if (!(await ask(t("app.set.updateAskTitle"), text, t("app.set.updateAskButton")))) return;
      }
      await installUpdate();
    } catch (err) {
      if (!dead) toast(err.message);
    } finally {
      updBusy = false;
      drawUpdate(upd);
    }
  }
  const offUpdate = onUpdate(drawUpdate);
  const redrawUpdate = () => drawUpdate(upd);
  document.addEventListener("fairplay", redrawUpdate);  // a Lichess game starts or ends: the button
  const updTick = setInterval(() => { if (document.visibilityState === "visible") redrawUpdate(); }, 30000);  // "checked 2 min ago"
  const onClick = (e) => {
    const upAct = e.target.closest("[data-upd]")?.dataset.upd;
    if (upAct === "check") checkUpdate();
    if (upAct === "install") installUpdateNow();
  };
  root.addEventListener("click", onClick);
  return {
    // #/settings/update (Home's "Update to …"): scroll once the page above the section has filled in, or after a second
    scroll() { scrollTo("#set-update-h", ...ready(), new Promise((r) => setTimeout(r, 1000))); },
    cleanup() {
      dead = true;
      offUpdate();
      clearInterval(updTick);
      document.removeEventListener("fairplay", redrawUpdate);
      root.removeEventListener("click", onClick);
    },
  };
}
