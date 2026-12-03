// The engine as the views see it: its status, kept fresh, and the one dialog that installs it.
//
//   engine.status                          the last known Status (null until known): { state: "missing" |
//                                          "installing" | "ready" | "broken", name, path, custom, asset: {name,
//                                          sha256, size}, progress: {stage, done, total}, error, threads, hashMB,
//                                          cores, licence, source, supported, version }
//   const off = onEngine((status) => …)    on every change, and at once if the status is known
//   await ensureEngine("to play the bot")  true if the engine is ready. If not, opens the install dialog and
//                                          resolves true when the engine becomes ready, false if the dialog is
//                                          closed first (the download carries on).
//
// It starts on first use (reading engine.status, onEngine or ensureEngine): GET /api/engine, then the socket's
// "hello" and "engine" messages. Install progress comes over the socket; without it, the dialog asks every second.

import { api, el, button, dialog, toast } from "./ui.js";
import { socket } from "./socket.js";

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

const STAGES = { download: "Downloading", verify: "Checking the download", extract: "Unpacking", check: "Trying it once" };
const mb = (n) => (n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0);

function installDialog(why) {
  const body = el("div", "eng-dlg");
  const intro = el("p");
  const offer = el("p", "eng-offer");
  const bar = el("div", "eng-bar");
  const fill = el("i");
  const words = el("p", "eng-words num");
  const bad = el("p", "eng-bad");
  const row = el("div", "ask-row");
  const go = button("↓ Download", install, "do");
  bar.appendChild(fill);
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", "Download");
  row.appendChild(go);
  body.append(intro, offer, bar, words, bad, row);

  let ok = false, polling = 0;
  const shown = dialog({ title: "Stockfish", body, cls: "eng-ask", closeLabel: "Cancel" });
  const d = body.closest("dialog");

  function draw(st) {
    const installing = st.state === "installing";
    intro.textContent = st.state === "broken"
      ? "The engine can't be started" + (st.error ? ": " + st.error.replace(/\.$/, "") : "") + ". Download Stockfish to use it " + (why || "here") + "."
      : "Eric's Castle uses Stockfish, the free chess engine, " + (why || "for this") + ". It isn't installed yet.";
    offer.replaceChildren();
    if (st.supported && st.asset) {
      offer.append(`Download ${st.version || "Stockfish"} (${Math.round(st.asset.size / 1048576)} MB) · `);
      const a = el("a", "inl", "GPL-3 licence");
      a.href = st.licence;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      offer.append(a, ". It's kept in the data folder.");
    } else {
      offer.textContent = "There's no Stockfish download for this computer; choose an engine of your own in Settings.";
    }
    const p = st.progress;
    bar.hidden = words.hidden = !installing;
    if (installing) {
      const frac = p && p.stage === "download" && p.total > 0 ? Math.min(1, p.done / p.total) : p && p.stage !== "download" ? 1 : 0;
      fill.style.width = (frac * 100).toFixed(1) + "%";
      bar.setAttribute("aria-valuenow", String(Math.round(frac * 100)));
      words.textContent = (STAGES[p?.stage] || "Starting") +
        (p?.stage === "download" && p.total > 0 ? ` · ${mb(p.done)} of ${mb(p.total)} MB` : "…");
    }
    bad.textContent = !installing && st.error && st.state !== "broken" ? st.error : "";
    bad.hidden = !bad.textContent;
    go.hidden = row.hidden = installing || !(st.supported && st.asset);
    if (go.hidden && document.activeElement === go) d?.querySelector(".ask-head button")?.focus();
    go.textContent = st.error || st.state === "broken" ? "↓ Try again" : "↓ Download";
    // without the socket, ask for progress every second
    if (installing && !socket.connected && !polling) polling = setInterval(() => refresh().catch(() => {}), 1000);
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
  if (!go.hidden) go.focus();
  return shown.then(() => {
    off();
    clearInterval(polling);
    if (!ok && status?.state === "installing") toast("Stockfish carries on downloading. Settings shows how far it's got.");
    if (ok) toast((status?.name || "Stockfish") + " is ready.");
    return ok;
  });
}
