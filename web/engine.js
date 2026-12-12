// The engine as the views see it: its status, kept fresh, and the one dialog that installs it.
//
//   engine.status                          the last known Status (null until known): { state: "missing" |
//                                          "installing" | "ready" | "broken", name, path, custom, asset: {name,
//                                          sha256, size}, progress: {stage, done, total}, error, threads, hashMB,
//                                          cores, licence, source, supported, version }
//   const off = onEngine((status) => …)    on every change, and at once if the status is known
//   await ensureEngine("bot")              true if the engine is ready. If not, opens the install dialog and
//                                          resolves true when the engine becomes ready, false if the dialog is
//                                          closed first (the download carries on). Why it's wanted: "bot",
//                                          "hints", "analyse" or "all" (app.engine.why.* in i18n/<lang>/app.js).
//   progressBar(host, {cls, label, wordsCls})  a progress bar and its words, for an install's or an update's progress
//                                          (the install dialog, Settings)
//
// It starts on first use (reading engine.status, onEngine or ensureEngine): GET /api/engine, then the socket's
// "hello" and "engine" messages. Install progress comes over the socket; without it, the dialog asks every second.

import { api, esc, el, button, dialog, toast } from "./ui.js";
import { socket } from "./socket.js";
import { t, th, num } from "./i18n/i18n.js";

let status = null, started = false, seq = 0;
const subs = new Set();

function set(st) {
  if (!st || typeof st.state !== "string") return;
  status = st;
  seq++;
  for (const fn of [...subs]) {
    try { fn(st); } catch (err) { queueMicrotask(() => { throw err; }); }
  }
}

// refresh asks the server; a socket message that arrives meanwhile is newer, so it wins
async function refresh() {
  const mine = ++seq;
  const st = await api("/api/engine");
  if (seq === mine) set(st);
  return status;
}

function start() {
  if (started) return;
  started = true;
  socket.on("hello", (m) => set(m.engine));
  socket.on("engine", (m) => set(m.engine));
  refresh().catch(() => {});
}

export const engine = {
  get status() { start(); return status; },
};

export function onEngine(fn) {
  start();
  subs.add(fn);
  if (status) fn(status);
  return () => subs.delete(fn);
}

let open = null;  // the dialog's promise while it's open, so a second ensureEngine shares it

export async function ensureEngine(why = "") {
  start();
  let st = status;
  if (!st) {
    try { st = await refresh(); } catch (err) { toast(err.message); return false; }
  }
  if (st?.state === "ready") return true;
  return (open ||= installDialog(why).finally(() => { open = null; }));
}

// the install's progress in words: "Downloading · 12.5 of 80 MB", "Unpacking…" (Settings shows it too)
const STAGES = ["download", "verify", "extract", "check"];
export const mb = (n) => num(n / 1048576, n < 10 * 1048576 ? 1 : 0);
export function progressWords(p) {
  const stage = t("app.engine.stage." + (STAGES.includes(p?.stage) ? p.stage : "start"));
  return p?.stage === "download" && p.total > 0 ? t("app.engine.progress", { stage, done: mb(p.done), total: mb(p.total) }) : t("app.engine.waiting", { stage });
}
const WHY = ["bot", "hints", "analyse", "all"];

// A progress bar with its words, for the install dialog and Settings (the engine's download and the update's): the bar
// and the words are made and put in host at once (role and label on the bar), and set(frac, text) sets the fill's
// width, aria-valuenow and the words. cls is added to the bar's class ("set-bar" in Settings); words are hidden by the
// caller that wants them hidden (the dialog), through the returned elements.
export function progressBar(host, { cls = "", label = t("app.engine.downloadLabel"), wordsCls = "faint num set-words" } = {}) {
  const bar = el("div", "eng-bar" + (cls ? " " + cls : ""));
  const fill = el("i");
  const words = el("p", wordsCls);
  bar.append(fill);
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", label);
  host.append(bar, words);
  return {
    el: bar,
    words,
    set(frac, text) {
      fill.style.width = (frac * 100).toFixed(1) + "%";
      bar.setAttribute("aria-valuenow", String(Math.round(frac * 100)));
      words.textContent = text;
    },
  };
}

function installDialog(why) {
  const body = el("div", "eng-dlg");
  const intro = el("p");
  const offer = el("p", "eng-offer");
  const bad = el("p", "eng-bad");
  const row = el("div", "ask-row");
  const go = button(t("app.engine.download"), install, "do");
  row.appendChild(go);
  body.append(intro, offer);
  const progress = progressBar(body, { wordsCls: "eng-words num" });
  body.append(bad, row);

  let ok = false, polling = 0;
  const poll = () => { if (!polling) polling = setInterval(() => refresh().catch(() => {}), 1000); };
  const shown = dialog({ title: t("app.engine.title"), body, cls: "eng-ask", closeLabel: t("app.cancel") });
  const reason = (fallback) => t(WHY.includes(why) ? "app.engine.why." + why : fallback);
  const d = body.closest("dialog");

  function draw(st) {
    const installing = st.state === "installing";
    intro.textContent = st.state === "broken"
      ? (st.error ? t("app.engine.brokenWhy", { error: st.error.replace(/\.$/, ""), why: reason("app.engine.why.here") }) : t("app.engine.broken", { why: reason("app.engine.why.here") }))
      : t("app.engine.missing", { why: reason("app.engine.why.this") });
    if (st.supported && st.asset) {
      // only a real https link: the URL comes from the server, and a javascript: one would run on click
      const licence = /^https:/i.test(st.licence || "")
        ? `<a class="inl" href="${esc(st.licence)}" target="_blank" rel="noopener noreferrer">${esc(t("app.engine.licence"))}</a>`
        : esc(t("app.engine.licence"));
      offer.innerHTML = th("app.engine.offer", { version: st.version || "Stockfish", mb: Math.round(st.asset.size / 1048576), licence: { html: licence } });
    } else {
      offer.textContent = t("app.engine.noDownload");
    }
    const p = st.progress;
    progress.el.hidden = progress.words.hidden = !installing;
    if (installing) {
      const frac = p && p.stage === "download" && p.total > 0 ? Math.min(1, p.done / p.total) : p && p.stage !== "download" ? 1 : 0;
      progress.set(frac, progressWords(p));
    }
    bad.textContent = !installing && st.error && st.state !== "broken" ? st.error : "";
    bad.hidden = !bad.textContent;
    go.hidden = row.hidden = installing || !(st.supported && st.asset);
    if (go.hidden && document.activeElement === go) d?.querySelector(".ask-head button")?.focus();
    go.textContent = t(st.error || st.state === "broken" ? "app.engine.tryAgain" : "app.engine.download");
    // without the socket, ask for progress every second
    if (installing && !socket.connected) poll();
    if ((!installing || socket.connected) && polling) { clearInterval(polling); polling = 0; }
    if (st.state === "ready") { ok = true; d?.close(); }
  }

  async function install() {
    go.disabled = true;
    try {
      set(await api("/api/engine/install", { method: "POST", body: {} }));
    } catch (err) {
      bad.textContent = err.message;
      bad.hidden = false;
      refresh().catch(() => {});
    } finally {
      go.disabled = false;
    }
  }

  const off = onEngine(draw);
  // a socket that drops mid-install runs no draw: poll from here instead
  const offClose = socket.on("close", () => { if (status?.state === "installing") poll(); });
  if (!go.hidden) go.focus();
  return shown.then(() => {
    off();
    offClose();
    clearInterval(polling);
    if (!ok && status?.state === "installing") toast(t("app.engine.carriesOn"));
    if (ok) toast(t("app.engine.ready", { name: status?.name || "Stockfish" }));
    return ok;
  });
}
