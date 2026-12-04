// The Library's players (M5): the Lichess and Chess.com usernames whose games are synced into the library, in the
// aside beside the title page. Lichess and Chess.com side by side (stacked when the aside is narrow), each player
// with their title and name (a link to their page there), their main ratings, how many games their syncs added and
// when they were last synced, [ Sync ] (or [ Stop ] while one runs) and − to remove them (asking first; their games
// stay). While a sync runs, a progress line draws in under the player: "1,204 new · up to 4 Mar 2023", Chess.com's
// "March 2023 · 14 of 40 months", or a countdown when a site asked us to slow down (429). + Player opens a small
// form in place (site, name, It's me), and Sync all syncs everyone in turn.
//
// It follows the server: GET /api/players, then the socket's {t:"sync"} messages (at most 4 a second per player,
// always with the last one). The library (views/library.js) owns it and is told when games arrive, so its table can
// follow (at most every 2 s, and once at the end), and asks it for the summary's words.
import { S, app } from "../state.js";
import { api, el, esc, toast, ask, dropdown, withKey } from "../ui.js";
import { longDate } from "../words.js";
import { socket } from "../socket.js";
import { t, th, num, LANG } from "../i18n/i18n.js";

export const SITES = { lichess: "Lichess", chesscom: "Chess.com" };
// the ratings a row shows, the first three a player has, in this order (Lichess: ultraBullet…correspondence;
// Chess.com: bullet, blitz, rapid, daily)
const SPEEDS = ["bullet", "blitz", "rapid", "classical", "daily", "correspondence", "ultraBullet"];
const SHOWN = 3;
const ACTIVE = new Set(["queued", "running", "waiting"]);
const ENDED = new Set(["done", "error", "cancelled"]);
const SITE_KEY = "ericscastle.addSite";  // the site the form last added from, remembered per browser

const keyOf = (site, name) => site + "/" + String(name || "").toLowerCase();
const path = (p) => `/api/players/${encodeURIComponent(p.site)}/${encodeURIComponent(p.name)}`;
const speedWord = (s) => (s === "daily" ? t("library.pl.daily") : t("library.speed." + s.toLowerCase()));

// how long ago an ISO time was, in words: "just now", "5 min ago", "2 h ago", "yesterday", "3 days ago", "on 4 Mar 2023"
export function ago(iso) {
  const at = Date.parse(iso || "");
  if (!isFinite(at)) return "";
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 60) return t("library.ago.now");
  if (s < 3600) return t("library.ago.min", { n: Math.floor(s / 60) });
  if (s < 86400) return t("library.ago.h", { n: Math.floor(s / 3600) });
  const d = Math.floor(s / 86400);
  if (d < 30) return t("library.ago.d", { n: d, count: num(d) });
  return t("library.ago.on", { date: dateOf(iso) });
}
// an ISO time's day as the library writes dates: "4 Mar 2023"
const dateOf = (iso) => longDate(String(iso || "").slice(0, 10).replace(/-/g, "."));
// "2023-03" → "March 2023", in the app's language
const monthName = (ym) => {
  const [y, m] = String(ym || "").split("-").map(Number);
  if (!y || !m) return "";
  return new Intl.DateTimeFormat(LANG, { month: "long", year: "numeric", timeZone: "UTC" }).format(Date.UTC(y, m - 1, 1));
};
// seconds left as "0:42", "1:05"
const mmss = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
};

export class Players {
  // aside: the <aside class="players">; lib: the library (gamesChanged(final), summary())
  constructor(aside, lib, signal) {
    this.box = aside;
    this.lib = lib;
    this.signal = signal;
    this.list = null;          // the players, in the order added (null until the server has answered)
    this.syncs = new Map();    // site/name → the newest SyncState
    this.waits = new Map();    // site/name → { until, total }: a 429's wait, for its draining line
    this.seq = 0;
    // the socket's messages, counted, and the count at each player's last one: an HTTP answer about a player is
    // older than any message about them that came while it was on its way, and is dropped for it
    this.heard = 0;
    this.heardOf = new Map();  // site/name → this.heard at its last message
    this.timers = {};
    this.draw();
    this.bind();
    this.listen();
    this.load();
    // the times in words stay true while they're on screen; a countdown ticks each second
    this.timers.ago = setInterval(() => { if (document.visibilityState === "visible") this.tick(); }, 30000);
    signal.addEventListener("abort", () => {
      clearInterval(this.timers.ago);
      clearInterval(this.timers.count);
      clearTimeout(this.timers.load);
    });
  }

  // ── loading ──
  async load() {
    const seq = ++this.seq, mark = this.heard;
    let res;
    try {
      res = await api("/api/players");
    } catch {
      return;  // the socket's "open" asks again
    }
    if (seq !== this.seq || this.signal.aborted) return;
    this.list = res.players || [];
    let missed = false;  // a sync that ended while the socket was away: the table follows once
    for (const p of this.list) {
      const k = keyOf(p.site, p.name), was = this.syncs.get(k);
      if (this.isOld(k, mark)) continue;
      if (!p.sync) { this.syncs.delete(k); continue; }
      if (was && ACTIVE.has(was.state) && ENDED.has(p.sync.state)) missed = true;
      this.track(k, p.sync);
    }
    this.drawList();
    this.lib.summary();
    if (missed) this.lib.gamesChanged(true);
  }
  later(ms = 300) {
    clearTimeout(this.timers.load);
    this.timers.load = setTimeout(() => this.load(), ms);
  }

  // the socket: each sync's every change. A player we don't know (added in another window): the list again.
  listen() {
    const offs = [
      socket.on("sync", (m) => {
        this.heardOf.set(keyOf(m.site, m.name), ++this.heard);
        this.onSync(m);
      }),
      socket.on("open", () => this.later(0)),
    ];
    this.signal.addEventListener("abort", () => offs.forEach((off) => off()));
  }
  // whether the socket has said something about k since mark (so an answer asked for at mark is older)
  isOld(k, mark) {
    return (this.heardOf.get(k) || 0) > mark;
  }
  // a sync's state from an HTTP answer (asked for at mark), unless the socket has said newer
  answer(st, mark) {
    if (st && !this.signal.aborted && !this.isOld(keyOf(st.site, st.name), mark)) this.onSync(st);
  }
  onSync(m) {
    const k = keyOf(m.site, m.name), was = this.syncs.get(k);
    const st = { ...m };
    delete st.t;
    this.track(k, st);
    const p = this.list?.find((x) => keyOf(x.site, x.name) === k);
    if (!p) return this.later();
    this.drawRow(p);
    this.counting();
    // games arrived (more than this sync had added before): the table follows (the library spaces it out); at the
    // end, once more, and the player's numbers
    const before = was && was.started === st.started && !ENDED.has(was.state) ? was.added || 0 : 0;
    if (ENDED.has(st.state)) {
      if (!was || !ENDED.has(was.state) || was.started !== st.started) this.ended(p, st);  // not the same end twice
    } else if ((st.added || 0) > before) this.lib.gamesChanged(false);
  }
  // a player's newest state; a wait's end and length (from when it was first seen), for its countdown
  track(k, st) {
    this.syncs.set(k, st);
    if (st.state === "waiting" && st.waitUntil) {
      const until = Date.parse(st.waitUntil), w = this.waits.get(k);
      if (!w || w.until !== until) this.waits.set(k, { until, total: Math.max(1000, until - Date.now()) });
    } else this.waits.delete(k);
  }
  ended(p, st) {
    this.lib.gamesChanged(true);
    this.later();
    if (st.state === "done") toast(st.added ? t("library.sync.done", { name: p.name, n: st.added, count: num(st.added) }) : t("library.sync.nothing", { name: p.name }));
  }

  // ── drawing ──
  draw() {
    this.box.innerHTML = `
      <h2 class="label faint" id="h-players">${th("library.players")}</h2>
      <div class="plr-sites" data-plr-sites hidden>
        ${Object.entries(SITES).map(([site, name]) => `<section class="plr-site" data-plr-site="${site}" aria-label="${esc(name)}">
          <h3 class="label plr-site-h">${esc(name)}</h3><ol class="ruled plr-list" data-plr-list></ol></section>`).join("")}
      </div>
      <p class="plr-none faint" data-plr-none hidden>${th("library.playersNone")}</p>
      <form class="plr-form" data-plr-form hidden autocomplete="off" novalidate>
        <div class="plr-form-row"><span data-slot="site"></span>
          <input class="field" name="name" maxlength="50" spellcheck="false" autocapitalize="off" autocomplete="off"
            aria-label="${esc(t("library.add.name"))}" placeholder="${esc(t("library.add.name"))}" data-tip="${esc(t("library.add.nameTip"))}"></div>
        <label class="check plr-me" data-tip="${esc(t("library.add.meTip"))}"><input type="checkbox" name="me" checked> ${th("library.add.me")}</label>
        <p class="row plr-form-acts"><button class="do add" type="submit" data-tip="${esc(withKey(t("library.add.addTip"), "Enter"))}">${th("library.add.add")}</button><button class="bk" type="button" data-plr-cancel data-tip="${esc(withKey(t("app.cancel"), "Escape"))}">${th("app.cancel")}</button></p>
        <p class="plr-say" data-plr-say role="status" hidden></p>
      </form>
      <p class="row plr-acts"><button class="do add" type="button" data-plr-add data-tip="${esc(withKey(t("library.pl.addTip"), "+"))}">${th("library.addPlayer")}</button><button class="bk" type="button" data-plr-all hidden data-tip="${esc(withKey(t("library.pl.syncAllTip"), "u"))}">${th("library.pl.syncAll")}</button></p>`;
    const $ = (s) => this.box.querySelector(s);
    this.form = $("[data-plr-form]");
    this.nameIn = this.form.elements.name;
    let site = "lichess";
    try { if (SITES[localStorage.getItem(SITE_KEY)]) site = localStorage.getItem(SITE_KEY); } catch { /* the first */ }
    this.site = dropdown(Object.entries(SITES).map(([value, text]) => ({ value, text })), site, { name: t("library.add.site"), cls: "plr-site-dd" });
    this.site.dataset.tip = t("library.add.siteTip");
    $('[data-slot="site"]').replaceWith(this.site);
  }

  // the two lists from this.list: each player's row (a sync's line stays as it is when it's still the same kind)
  drawList() {
    const list = this.list || [], $ = (s) => this.box.querySelector(s);
    $("[data-plr-sites]").hidden = !list.length;
    $("[data-plr-none]").hidden = !!list.length || !this.form.hidden;
    $("[data-plr-all]").hidden = !list.length;
    for (const site of Object.keys(SITES)) {
      const ol = $(`[data-plr-site="${site}"] [data-plr-list]`), mine = list.filter((p) => p.site === site);
      const keep = new Map([...ol.querySelectorAll("li[data-key]")].map((li) => [li.dataset.key, li]));
      const rows = mine.map((p) => {
        const k = keyOf(p.site, p.name);
        const li = keep.get(k) || el("li", "plr");
        keep.delete(k);
        li.dataset.key = k;
        this.fillRow(li, p);
        return li;
      });
      if (!mine.length) rows.push(el("li", "faint plr-empty", t("library.pl.none")));
      ol.replaceChildren(...rows);
    }
    this.counting();
  }
  drawRow(p) {
    const li = this.box.querySelector(`li[data-key="${CSS.escape(keyOf(p.site, p.name))}"]`);
    if (li) this.fillRow(li, p);
  }
  // a player's row: its head (title, name, Sync or Stop, −), the ratings, what its syncs did, and the sync's line
  fillRow(li, p) {
    const k = keyOf(p.site, p.name), st = this.syncs.get(k), active = !!st && ACTIVE.has(st.state);
    const name = `${p.title ? `<span class="plr-title">${esc(p.title)}</span>` : ""}${esc(p.name)}`;
    const link = p.url
      ? `<a class="plr-name" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" data-tip="${esc(t("library.pl.onSite", { name: p.name, site: SITES[p.site] || p.site }))}">${name}</a>`
      : `<span class="plr-name">${name}</span>`;
    const btn = active
      ? `<button class="bk plr-btn" type="button" data-plr-stop data-tip="${esc(t("library.pl.stopTip", { name: p.name }))}">${th("library.pl.stop")}</button>`
      : `<button class="bk plr-btn" type="button" data-plr-sync data-tip="${esc(t("library.pl.syncTip", { name: p.name }))}">${th("library.pl.sync")}</button>`;
    const rm = `<button class="inl x plr-rm" type="button" data-plr-rm aria-label="${esc(t("library.pl.removeTip", { name: p.name }))}" data-tip="${esc(t("library.pl.removeTip", { name: p.name }))}">−</button>`;
    const r = p.ratings || {};
    const rates = SPEEDS.filter((s) => r[s]).slice(0, SHOWN).map((s) => `<span class="plr-r"><span class="faint">${esc(speedWord(s))}</span> ${esc(String(r[s]))}</span>`).join("");
    // the name has the row's width (the columns are narrow); the actions end the line under the ratings
    const head = `<p class="plr-head">${link}</p>` +
      (rates ? `<p class="plr-rates num">${rates}</p>` : "") +
      `<div class="plr-foot"><span class="plr-when faint num">${this.whenHTML(p)}</span><span class="plr-do">${btn}${rm}</span></div>`;
    // the head again only when it changed, so a button under the pointer (or focused) isn't swapped for nothing
    let top = li.querySelector(":scope > .plr-top");
    if (!top) {
      li.replaceChildren();
      top = el("div", "plr-top");
      li.append(top);
    }
    if (top.dataset.html !== head) {
      const focused = top.contains(document.activeElement) ? document.activeElement.matches("[data-plr-sync], [data-plr-stop]") ? "btn" : "rm" : "";
      top.innerHTML = head;
      top.dataset.html = head;
      if (focused === "btn") top.querySelector(".plr-btn")?.focus();
      if (focused === "rm") top.querySelector(".plr-rm")?.focus();
    }
    this.fillLine(li, p, st);
  }
  whenHTML(p) {
    const parts = [];
    if (p.games) parts.push(th("library.pl.games", { n: p.games, count: num(p.games) }));
    parts.push(p.synced ? `<span data-ago="${esc(p.synced)}">${th("library.pl.synced", { when: ago(p.synced) })}</span>` : th("library.pl.never"));
    return parts.join(" · ");
  }

  // the sync's line under the row. Its kind (queued, a Lichess stream, Chess.com's months, a wait, an error) picks its
  // look; the line draws in when it appears or changes kind, and otherwise only its words and its fill move.
  fillLine(li, p, st) {
    let line = li.querySelector(":scope > .plr-prog");
    const kind = !st ? "" : st.state === "error" ? "error" : !ACTIVE.has(st.state) ? "" :
      st.state === "queued" ? "queued" : st.state === "waiting" ? "waiting" : p.site === "chesscom" && st.months ? "months" : "stream";
    if (!kind) return line?.remove();
    if (!line || line.dataset.kind !== kind) {
      line?.remove();
      line = el("div", "plr-prog plr-" + kind);
      line.dataset.kind = kind;
      if (kind === "error") {
        line.innerHTML = `<p class="plr-bad" role="alert"></p>`;
      } else {
        // not a live region: it changes up to 4 times a second (the end is a toast, which is said)
        line.innerHTML = `<p class="plr-prog-t num"></p><div class="an-pbar" role="progressbar" aria-label="${esc(t("library.sync.label", { name: p.name }))}" aria-valuemin="0" aria-valuemax="100"><i></i></div>`;
      }
      li.append(line);
    }
    const text = line.querySelector("p"), bar = line.querySelector(".an-pbar"), fill = bar?.querySelector("i");
    if (kind === "error") return void (text.textContent = st.error || t("library.sync.failed"));
    let words = "", p01 = null;
    if (kind === "queued") words = t("library.sync.queued");
    else if (kind === "waiting") {
      const w = this.waits.get(keyOf(p.site, p.name));
      const left = w ? w.until - Date.now() : 0;
      words = t("library.sync.slow", { site: SITES[p.site] || p.site, time: mmss(left) });
      p01 = w ? Math.max(0, Math.min(1, left / w.total)) : 0;  // the line drains as the wait runs out
    } else {
      const bits = [];
      if (kind === "months") {
        const [done, total] = st.months;
        bits.push(t("library.sync.month", { month: monthName(st.month) || "…", done: num(done), n: total, count: num(total) }));
        p01 = total ? Math.min(1, done / total) : 0;
      }
      if (st.added || kind === "stream") bits.push(t("library.sync.new", { n: st.added || 0, count: num(st.added || 0) }));
      if (st.latest && kind === "stream") bits.push(t("library.sync.upTo", { date: dateOf(st.latest) }));
      words = st.added || st.latest || kind === "months" ? bits.join(" · ") : t("library.sync.start", { site: SITES[p.site] || p.site });
    }
    if (text.textContent !== words) text.textContent = words;
    if (p01 == null) bar.removeAttribute("aria-valuenow");
    else {
      bar.setAttribute("aria-valuenow", String(Math.round(p01 * 100)));
      fill.style.setProperty("--p", p01.toFixed(4));
    }
  }

  // the times in words again (every 30 s), and the summary's
  tick() {
    this.box.querySelectorAll("[data-ago]").forEach((s) => {
      const words = t("library.pl.synced", { when: ago(s.dataset.ago) });
      if (s.textContent !== words) s.textContent = words;
    });
    this.lib.summary();
  }
  // a countdown on screen: tick every second until none is
  counting() {
    const any = [...this.syncs.values()].some((s) => s.state === "waiting");
    if (any && !this.timers.count) {
      this.timers.count = setInterval(() => {
        for (const p of this.list || []) if (this.syncs.get(keyOf(p.site, p.name))?.state === "waiting") this.drawRow(p);
      }, 1000);
    }
    if (!any && this.timers.count) {
      clearInterval(this.timers.count);
      this.timers.count = 0;
    }
  }

  // the summary's words: "3 players · last sync 2 h ago" (none: "no players yet"); [] until the server has answered
  summaryParts() {
    if (!this.list) return [];
    const n = this.list.length;
    if (!n) return [t("library.noPlayers")];
    const parts = [t("library.playerCount", { n, count: num(n) })];
    const last = this.list.map((p) => p.synced).filter(Boolean).sort().pop();
    if (last) parts.push(t("library.lastSync", { when: ago(last) }));
    return parts;
  }

  // ── acting ──
  bind() {
    const signal = this.signal;
    this.box.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      const li = b.closest("li[data-key]"), p = li && this.list?.find((x) => keyOf(x.site, x.name) === li.dataset.key);
      if (b.matches("[data-plr-add]")) return this.open();
      if (b.matches("[data-plr-cancel]")) return this.close();
      if (b.matches("[data-plr-all]")) return this.syncAll();
      if (!p) return;
      if (b.matches("[data-plr-sync]")) return this.sync(p);
      if (b.matches("[data-plr-stop]")) return this.stop(p);
      if (b.matches("[data-plr-rm]")) return this.remove(p);
    }, { signal });
    this.form.addEventListener("submit", (e) => { e.preventDefault(); this.add(); }, { signal });
    this.form.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !e.defaultPrevented && this.site.getAttribute("aria-expanded") !== "true") { e.preventDefault(); this.close(); }
    }, { signal });
    this.nameIn.addEventListener("input", () => this.say(""), { signal });
    this.site.addEventListener("change", () => {
      this.say("");
      try { localStorage.setItem(SITE_KEY, this.site.value); } catch { /* not kept */ }
    }, { signal });
  }

  // + Player: the form in place of the button
  open() {
    if (!this.form.hidden) return this.nameIn.focus();
    this.form.hidden = false;
    this.box.querySelector("[data-plr-add]").hidden = true;
    this.box.querySelector("[data-plr-none]").hidden = true;
    this.say("");
    this.nameIn.value = "";
    this.form.elements.me.checked = true;
    this.nameIn.focus({ preventScroll: true });  // a key may be gliding the page up to it
  }
  close() {
    if (this.form.hidden) return;
    const back = this.form.contains(document.activeElement);
    this.form.hidden = true;
    const add = this.box.querySelector("[data-plr-add]");
    add.hidden = false;
    this.box.querySelector("[data-plr-none]").hidden = !!this.list?.length;
    if (back) add.focus();
  }
  say(text, bad = false) {
    const p = this.box.querySelector("[data-plr-say]");
    p.hidden = !text;
    p.textContent = text;
    p.classList.toggle("plr-bad", bad);
  }
  async add() {
    if (this.adding) return;
    const site = this.site.value, name = this.nameIn.value.trim(), me = this.form.elements.me.checked;
    if (!name) {
      this.say(t("library.add.typeName"), true);
      return this.nameIn.focus();
    }
    this.adding = true;
    this.say(t("library.add.checking", { site: SITES[site] }));
    const mark = this.heard;
    let p;
    try {
      p = await api("/api/players", { method: "POST", body: { site, name } });
    } catch (err) {
      if (!this.signal.aborted) {
        this.say(err.message, true);
        this.nameIn.focus();
        this.nameIn.select();
      }
      return;
    } finally {
      this.adding = false;
    }
    if (this.signal.aborted) return;
    // the site's spelling, from its answer; its first sync has started
    if (this.list && !this.list.some((x) => keyOf(x.site, x.name) === keyOf(p.site, p.name))) this.list.push(p);
    if (p.sync && !this.isOld(keyOf(p.site, p.name), mark)) this.track(keyOf(p.site, p.name), p.sync);
    this.close();
    this.drawList();
    this.lib.summary();
    toast(t("library.add.added", { name: p.name }));
    if (me) await this.isMe(p.name);
    this.later();
  }
  // It's me: the name joins Settings → Your names (unless it's there already, in any case)
  async isMe(name) {
    const names = S.settings.names || [];
    if (names.some((n) => n.toLowerCase() === name.toLowerCase())) return;
    await app.setSettings({ names: [...names, name] });
    if (!this.signal.aborted) this.lib.names();
  }

  async sync(p) {
    const mark = this.heard;
    try {
      const st = await api(path(p) + "/sync", { method: "POST" });
      if (st) this.answer({ ...st, site: st.site || p.site, name: st.name || p.name }, mark);
    } catch (err) {
      toast(err.message);
    }
  }
  async stop(p) {
    try {
      await api(path(p) + "/sync", { method: "DELETE" });
    } catch (err) {
      toast(err.message);
    }
  }
  async syncAll() {
    const mark = this.heard;
    try {
      const res = await api("/api/sync", { method: "POST" });
      for (const x of res?.players || []) if (x.sync) this.answer({ ...x.sync, site: x.sync.site || x.site, name: x.sync.name || x.name }, mark);
    } catch (err) {
      toast(err.message);
    }
  }
  // −: asks first; the games stay
  async remove(p) {
    if (!(await ask(t("library.pl.removeTitle", { name: p.name }), t("library.pl.removeText"), t("library.pl.remove"), "do del"))) return;
    try {
      await api(path(p), { method: "DELETE" });
    } catch (err) {
      if (err.status !== 404) return toast(err.message);
    }
    if (this.signal.aborted) return;
    const k = keyOf(p.site, p.name);
    this.list = (this.list || []).filter((x) => keyOf(x.site, x.name) !== k);
    this.syncs.delete(k);
    this.waits.delete(k);
    this.drawList();
    this.lib.summary();
    toast(t("library.pl.removed", { name: p.name }));
  }
}
