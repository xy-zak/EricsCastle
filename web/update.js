// Updates as the views see them: the update state, kept fresh, and the toast after a restart (docs/UPDATES.md).
//
//   update.state                          the last known state (null until known): { current, release, latest, url,
//                                         available, noFile, checking, checkedAt?, error?, canWrite, packaged, os, arch,
//                                         install?: { stage, done, total }, installError?, updatedFrom? }
//   const off = onUpdate((state) => …)    on every change, and at once if the state is known
//   await checkForUpdates()               asks GitHub (POST /api/update/check); the state follows by the socket
//   await installUpdate()                 starts the install (POST /api/update/install); progress follows by the socket
//   versionName(v, long)                  a version as the page says it: "1.0.0", or with long "1.0.0 (12 Dec 2026)"
//   updateWords(install)                  the install's progress in words: "Downloading · 12.5 of 80 MB", "Restarting…"
//   watchUpdates()                        app.js starts it: the state is read, and the toast "Updated to 2026.12.20" is
//                                         said once the app has restarted by an update this window saw begin
//
// The state comes from the socket's "update" messages: the first one of every connection, then one on each change. The
// app restarts when an update is in place: the socket closes and comes back by itself, and its first message says
// updatedFrom. This window says so only if it saw the install under way (a window opened later wasn't waiting for it).
import { api, toast } from "./ui.js";
import { socket } from "./socket.js";
import { mb } from "./engine.js";
import { longDate } from "./words.js";
import { t } from "./i18n/i18n.js";

let state = null, started = false, installing = false, expecting = false;
const subs = new Set();

function set(st) {
  if (!st || typeof st.current !== "string") return;
  state = st;
  installing = !!st.install;
  if (st.install?.stage === "restart") expecting = true;
  if (expecting && st.updatedFrom && !st.install && st.updatedFrom !== st.current) {
    expecting = false;
    toast(t("app.update.done", { version: versionName(st.current) }));
  }
  for (const fn of [...subs]) {
    try { fn(st); } catch (err) { queueMicrotask(() => { throw err; }); }
  }
}

function start() {
  if (started) return;
  started = true;
  socket.on("update", set);
  // the server went while an install was under way: it is restarting, and the next state says which version it is
  socket.on("close", () => { if (installing) expecting = true; });
}

export const update = {
  get state() { start(); return state; },
};

export function onUpdate(fn) {
  start();
  subs.add(fn);
  if (state) fn(state);
  return () => subs.delete(fn);
}

export const watchUpdates = start;

export async function checkForUpdates() {
  const st = await api("/api/update/check", { method: "POST", body: {} });
  set(st);
  return st;
}

export async function installUpdate() {
  const st = await api("/api/update/install", { method: "POST", body: {} });
  set(st);
  return st;
}

// A release version is its number and the day it was built, "1.0.0_2026.12.12" (internal/update/version.go). The number
// is what the page says; long adds the date. Anything else (the first release's bare date, "dev") is said as it is.
const NUMBERED = /^(\d+\.\d+\.\d+)_(\d{4})\.(\d{1,2})\.(\d{1,2})$/;
export function versionName(v, long = false) {
  const s = String(v || ""), m = NUMBERED.exec(s);
  if (!m) return s;
  const date = long ? longDate(`${m[2]}.${m[3].padStart(2, "0")}.${m[4].padStart(2, "0")}`) : "";
  return date ? t("app.versionDated", { number: m[1], date }) : m[1];
}

const STAGES = ["download", "verify", "install", "restart"];
export function updateWords(p) {
  const stage = t("app.update.stage." + (STAGES.includes(p?.stage) ? p.stage : "download"));
  return p?.stage === "download" && p.total > 0 ? t("app.engine.progress", { stage, done: mb(p.done), total: mb(p.total) }) : t("app.engine.waiting", { stage });
}
