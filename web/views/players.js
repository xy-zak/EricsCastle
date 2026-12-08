// The live sync (the Explorer's second section, views/sync.js): the Lichess and Chess.com accounts whose games are
// kept in step with the library. Lichess and Chess.com side by side (stacked when narrow), each account with its
// title and name (a link to its page there), its main ratings, how many games its syncs added and when it was last
// synced, its auto box ("Auto-sync" for Lichess, which also looks for new games every minute while the app runs;
// "Sync when the app starts" for Chess.com, whose API isn't asked that often), [ Sync ] (or [ Stop ] while one runs)
// and − to remove it (asking first; its games stay). The minute's syncs the server starts itself arrive as
// {t:"sync", auto:true}: they stay quiet (no progress line or Stop, no "nothing new" toast: only the account's
// "synced just now" moves, and games they add get the usual toast; a wait after a 429 and an error still show).
// While a sync runs, a progress line draws in under the account: "1,204 new · up to 4 Mar 2023",
// Chess.com's "March 2023 · 14 of 40 months", a countdown when a site asked us to slow down (429), or "Paused for a
// search" while a search of that site holds it. With no accounts yet the section leads with your own usernames, one
// field per site; + Account opens a small form in place (site, name, It's me, the auto box), and Sync all syncs
// everyone in turn.
//
// It follows the server: GET /api/players, then the socket's {t:"sync"} messages (at most 4 a second per account,
// always with the last one).
import { S, app } from "../state.js";
import { api, el, esc, toast, ask, dropdown, stored } from "../ui.js";
import { MONTHS_LONG, ago, isoDate, speedName } from "../words.js";
import { socket } from "../socket.js";
import { t, th, num } from "../i18n/i18n.js";
import { SITES, ACTIVE, ENDED, keyOf, mmss } from "../accounts.js";
import * as lichess from "../lichess.js";

// the ratings a row shows, the first three an account has, in this order (Lichess: ultraBullet…correspondence;
// Chess.com: bullet, blitz, rapid, daily)
const SPEEDS = ["bullet", "blitz", "rapid", "classical", "daily", "correspondence", "ultraBullet"];
const SHOWN = 3;
const SITE_KEY = "ericscastle.addSite";  // the site the form last added from, remembered per browser
const SEP = t("app.listSep");  // between the parts of a line, as this language writes it

// a string's key for site's accounts: Lichess's auto box says more (its …Lichess twin), for it's checked every minute too
const forSite = (site, key) => (site === "lichess" ? key + "Lichess" : key);
// a sync the server started by itself (its minute's check): the page keeps quiet about it, except for a wait
const quiet = (st) => !!st?.auto && st.state !== "waiting";
const path = (p) => `/api/players/${encodeURIComponent(p.site)}/${encodeURIComponent(p.name)}`;
const isMine = (name) => (S.settings.names || []).some((n) => n.toLowerCase() === String(name || "").toLowerCase());

// "2023-03" → "March 2023", in the app's language
const monthName = (ym) => {
  const [y, m] = String(ym || "").split("-").map(Number);
  if (!y || !m) return "";
  return t("app.date.my", { month: MONTHS_LONG[m - 1], y });
};

export class Players {
  // box: the section's body; signal: the view's
  constructor(box, signal) {
    this.box = box;
    this.signal = signal;
    this.list = null;          // the accounts, in the order added (null until the server has answered)
    this.syncs = new Map();    // site/name → the newest SyncState
    this.waits = new Map();    // site/name → { until, total }: a 429's wait, for its draining line
    this.seq = 0;
    // the socket's messages, counted, and the count at each account's last one: an HTTP answer about an account is
    // older than any message about it that came while it was on its way, and is dropped for it
    this.heard = 0;
    this.heardOf = new Map();  // site/name → this.heard at its last message
    this.timers = {};
    this.first = false;        // the first-run fields stay while one of them has something to say
    this.account = null;       // the Lichess sign-in (AccountView), for the note on its account's row
    this.draw();
    this.bind();
    this.listen();
    this.load();
    this.loadAccount();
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
    for (const p of this.list) {
      const k = keyOf(p.site, p.name);
      if (this.isOld(k, mark)) continue;
      if (!p.sync) { this.syncs.delete(k); continue; }
      this.track(k, p.sync);
    }
    this.drawList();
  }
  later(ms = 300) {
    clearTimeout(this.timers.load);
    this.timers.load = setTimeout(() => this.load(), ms);
  }

  // the Lichess sign-in: asked for once, then kept current by the socket (its note on the account's row follows it)
  async loadAccount() {
    this.account = await lichess.loadAccount(this.signal);
    if (!this.signal.aborted) this.drawList();
  }
  // under a Lichess account's ratings: "Signed in to Lichess with this account · Settings", or that the sign-in expired
  accountNote(p) {
    const a = this.account;
    if (p.site !== "lichess" || !a?.signedIn) return "";
    if (String(p.name).toLowerCase() !== String(a.username || "").toLowerCase()) return "";
    return `<p class="plr-li-note faint">${th(a.invalid ? "sync.pl.signedInExpired" : "sync.pl.signedIn")}</p>`;
  }

  // the socket: each sync's every change. An account we don't know (added in another window): the list again.
  listen() {
    const offs = [
      socket.on("sync", (m) => {
        this.heardOf.set(keyOf(m.site, m.name), ++this.heard);
        this.onSync(m);
      }),
      socket.on("open", () => this.later(0)),
    ];
    const offAccount = lichess.onAccount((m) => {
      this.account = m;
      if (!this.signal.aborted) this.drawList();
    });
    this.signal.addEventListener("abort", () => { offs.forEach((off) => off()); offAccount(); });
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
    if (ENDED.has(st.state) && (!was || !ENDED.has(was.state) || was.started !== st.started)) this.ended(p, st);  // not the same end twice
  }
  // an account's newest state; a wait's end and length (from when it was first seen), for its countdown
  track(k, st) {
    this.syncs.set(k, st);
    if (st.state === "waiting" && st.waitUntil) {
      const until = Date.parse(st.waitUntil), w = this.waits.get(k);
      if (!w || w.until !== until) this.waits.set(k, { until, total: Math.max(1000, until - Date.now()) });
    } else this.waits.delete(k);
  }
  ended(p, st) {
    this.later();
    if (st.state === "done" && (st.added || !st.auto)) toast(st.added ? t("sync.run.done", { name: p.name, n: st.added, count: num(st.added) }) : t("sync.run.nothing", { name: p.name }));
  }

  // ── drawing ──
  draw() {
    const field = (site) => `<label class="sy-first-f"><span class="label faint">${th("sync.first." + site)}</span>
      <input class="field" name="${site}" maxlength="50" spellcheck="false" autocapitalize="off" autocomplete="off" aria-describedby="sy-first-${site}">
      <span class="plr-bad sy-first-bad" id="sy-first-${site}" role="alert" hidden></span></label>`;
    this.box.innerHTML = `
      <form class="sy-first" data-plr-first hidden autocomplete="off" novalidate>
        <div class="sy-first-row">${field("lichess")}${field("chesscom")}
          <p class="sy-first-go"><button class="do go" type="submit" data-tip="${esc(t("sync.first.addTip"))}">${th("sync.first.add")}</button></p></div>
        <p class="faint sy-first-note">${th("sync.first.note")}</p>
      </form>
      <div class="plr-sites" data-plr-sites hidden>
        ${Object.entries(SITES).map(([site, name]) => `<section class="plr-site" data-plr-site="${site}" aria-label="${esc(name)}">
          <h3 class="label plr-site-h">${esc(name)}</h3><ol class="ruled plr-list" data-plr-list></ol></section>`).join("")}
      </div>
      <form class="plr-form" data-plr-form hidden autocomplete="off" novalidate>
        <div class="plr-form-row"><span data-slot="site"></span>
          <input class="field" name="name" maxlength="50" spellcheck="false" autocapitalize="off" autocomplete="off"
            aria-label="${esc(t("sync.add.name"))}" placeholder="${esc(t("sync.add.name"))}" data-tip="${esc(t("sync.add.nameTip"))}"></div>
        <p class="plr-checks"><label class="check plr-me" data-tip="${esc(t("sync.add.meTip"))}"><input type="checkbox" name="me"> ${th("sync.add.me")}</label>
          <label class="check plr-auto" data-plr-autolabel><input type="checkbox" name="auto" checked> <span></span></label></p>
        <p class="row plr-form-acts"><button class="do go" type="submit" data-tip="${esc(t("sync.add.addTip"))}">${th("sync.add.add")}</button><button class="bk" type="button" data-plr-cancel data-tip="${esc(t("app.cancel"))}">${th("app.cancel")}</button></p>
        <p class="plr-say" data-plr-say role="status" hidden></p>
      </form>
      <p class="row plr-acts" data-plr-acts hidden><button class="do go" type="button" data-plr-add data-tip="${esc(t("sync.pl.addTip"))}">${th("sync.pl.add")}</button><button class="bk" type="button" data-plr-all data-tip="${esc(t("sync.pl.syncAllTip"))}">${th("sync.pl.syncAll")}</button></p>`;
    const $ = (s) => this.box.querySelector(s);
    this.form = $("[data-plr-form]");
    this.firstForm = $("[data-plr-first]");
    this.nameIn = this.form.elements.name;
    let site = "lichess";
    const keptSite = stored.text(SITE_KEY);
    if (SITES[keptSite]) site = keptSite;
    this.site = dropdown(Object.entries(SITES).map(([value, text]) => ({ value, text })), site, { name: t("sync.add.site"), cls: "plr-site-dd" });
    this.site.dataset.tip = t("sync.add.siteTip");
    $('[data-slot="site"]').replaceWith(this.site);
    this.autoLabel();
  }

  // the add form's auto box in words, for the site picked (Lichess: "Auto-sync"; Chess.com: "Sync when the app starts")
  autoLabel() {
    const label = this.form.querySelector("[data-plr-autolabel]"), site = this.site.value;
    label.dataset.tip = t(forSite(site, "sync.add.autoTip"));
    label.querySelector("span").textContent = t(forSite(site, "sync.add.auto"));
  }

  // the two lists from this.list: each account's row (a sync's line stays as it is when it's still the same kind)
  drawList() {
    const list = this.list || [], $ = (s) => this.box.querySelector(s);
    const none = this.list != null && !list.length;
    this.firstForm.hidden = !(none || this.first) || !this.form.hidden;
    $("[data-plr-sites]").hidden = !list.length;
    $("[data-plr-acts]").hidden = !list.length || !this.form.hidden;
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
      if (!mine.length) rows.push(el("li", "faint plr-empty", t("sync.pl.none")));
      ol.replaceChildren(...rows);
    }
    this.counting();
  }
  drawRow(p) {
    const li = this.box.querySelector(`li[data-key="${CSS.escape(keyOf(p.site, p.name))}"]`);
    if (li) this.fillRow(li, p);
  }
  // an account's row: the name with Sync or Stop and −, the ratings, what its syncs did with "Sync when the app
  // starts", and the sync's line
  fillRow(li, p) {
    const k = keyOf(p.site, p.name), st = this.syncs.get(k), active = !!st && ACTIVE.has(st.state) && !quiet(st);
    const name = `${p.title ? `<span class="plr-title">${esc(p.title)}</span>` : ""}${esc(p.name)}`;
    const link = p.url
      ? `<a class="plr-name" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" data-tip="${esc(t("sync.pl.onSite", { name: p.name, site: SITES[p.site] || p.site }))}">${name}</a>`
      : `<span class="plr-name">${name}</span>`;
    const btn = active
      ? `<button class="bk plr-btn" type="button" data-plr-stop data-tip="${esc(t("sync.pl.stopTip", { name: p.name }))}">${th("sync.pl.stop")}</button>`
      : `<button class="bk plr-btn" type="button" data-plr-sync data-tip="${esc(t("sync.pl.syncTip", { name: p.name }))}">${th("sync.pl.sync")}</button>`;
    const rm = `<button class="inl x plr-rm" type="button" data-plr-rm aria-label="${esc(t("sync.pl.removeTip", { name: p.name }))}" data-tip="${esc(t("sync.pl.removeTip", { name: p.name }))}">−</button>`;
    const r = p.ratings || {};
    const rates = SPEEDS.filter((s) => r[s]).slice(0, SHOWN).map((s) => `<span class="plr-r"><span class="faint">${esc(speedName(s))}</span> ${esc(String(r[s]))}</span>`).join("");
    const auto = `<label class="check plr-auto-row" data-tip="${esc(t(forSite(p.site, "sync.pl.autoTip"), { name: p.name }))}"><input type="checkbox" data-plr-auto${p.auto ? " checked" : ""}> ${th(forSite(p.site, "sync.pl.auto"))}</label>`;
    const head = `<div class="plr-headrow"><p class="plr-head">${link}</p><span class="plr-do">${btn}${rm}</span></div>` +
      (rates ? `<p class="plr-rates num">${rates}</p>` : "") + this.accountNote(p) +
      `<div class="plr-foot"><span class="plr-when faint num">${this.whenHTML(p)}</span>${auto}</div>`;
    // the head again only when it changed, so a control under the pointer (or focused) isn't swapped for nothing
    let top = li.querySelector(":scope > .plr-top");
    if (!top) {
      li.replaceChildren();
      top = el("div", "plr-top");
      li.append(top);
    }
    if (top.dataset.html !== head) {
      const f = top.contains(document.activeElement) ? document.activeElement : null;
      const focused = !f ? "" : f.matches("[data-plr-sync], [data-plr-stop]") ? ".plr-btn" : f.matches("[data-plr-auto]") ? "[data-plr-auto]" : ".plr-rm";
      top.innerHTML = head;
      top.dataset.html = head;
      if (focused) top.querySelector(focused)?.focus();
    }
    this.fillLine(li, p, st);
  }
  whenHTML(p) {
    const parts = [];
    if (p.games) parts.push(th("sync.pl.games", { n: p.games, count: num(p.games) }));
    parts.push(p.synced ? `<span data-ago="${esc(p.synced)}">${th("sync.pl.synced", { when: ago(p.synced) })}</span>` : th("sync.pl.never"));
    return parts.join(SEP);
  }

  // the sync's line under the row. Its kind (queued, paused, a Lichess stream, Chess.com's months, a wait, an error)
  // picks its look; the line draws in when it appears or changes kind, and otherwise only its words and fill move.
  fillLine(li, p, st) {
    let line = li.querySelector(":scope > .plr-prog");
    const kind = !st ? "" : st.state === "error" ? "error" : !ACTIVE.has(st.state) || quiet(st) ? "" :
      st.state === "queued" ? (st.paused ? "paused" : "queued") : st.state === "waiting" ? "waiting" : p.site === "chesscom" && st.months ? "months" : "stream";
    if (!kind) return line?.remove();
    if (!line || line.dataset.kind !== kind) {
      line?.remove();
      line = el("div", "plr-prog plr-" + kind);
      line.dataset.kind = kind;
      if (kind === "error") {
        line.innerHTML = `<p class="plr-bad" role="alert"></p>`;
      } else {
        // not a live region: it changes up to 4 times a second (the end is a toast, which is said)
        line.innerHTML = `<p class="plr-prog-t num"></p><div class="an-pbar" role="progressbar" aria-label="${esc(t("sync.run.label", { name: p.name }))}" aria-valuemin="0" aria-valuemax="100"><i></i></div>`;
      }
      li.append(line);
    }
    const text = line.querySelector("p"), bar = line.querySelector(".an-pbar"), fill = bar?.querySelector("i");
    if (kind === "error") return void (text.textContent = st.error || t("sync.run.failed"));
    let words = "", p01 = null;
    if (kind === "queued") words = t("sync.run.queued");
    else if (kind === "paused") words = t("sync.run.paused");
    else if (kind === "waiting") {
      const w = this.waits.get(keyOf(p.site, p.name));
      const left = w ? w.until - Date.now() : 0;
      words = t("sync.run.slow", { site: SITES[p.site] || p.site, time: mmss(left) });
      p01 = w ? Math.max(0, Math.min(1, left / w.total)) : 0;  // the line drains as the wait runs out
    } else {
      const bits = [];
      if (kind === "months") {
        const [done, total] = st.months;
        bits.push(t("sync.run.month", { month: monthName(st.month) || "…", done: num(done), n: total, count: num(total) }));
        p01 = total ? Math.min(1, done / total) : 0;
      }
      if (st.added || kind === "stream") bits.push(t("sync.run.new", { n: st.added || 0, count: num(st.added || 0) }));
      if (st.latest && kind === "stream") bits.push(t("sync.run.upTo", { date: isoDate(st.latest) }));
      words = st.added || st.latest || kind === "months" ? bits.join(SEP) : t("sync.run.start", { site: SITES[p.site] || p.site });
    }
    if (text.textContent !== words) text.textContent = words;
    if (p01 == null) bar.removeAttribute("aria-valuenow");
    else {
      bar.setAttribute("aria-valuenow", String(Math.round(p01 * 100)));
      fill.style.setProperty("--p", p01.toFixed(4));
    }
  }

  // the times in words again (every 30 s)
  tick() {
    this.box.querySelectorAll("[data-ago]").forEach((s) => {
      const words = t("sync.pl.synced", { when: ago(s.dataset.ago) });
      if (s.textContent !== words) s.textContent = words;
    });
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

  // ── acting ──
  bind() {
    const signal = this.signal;
    this.box.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      const p = this.rowOf(b);
      if (b.matches("[data-plr-add]")) return this.open();
      if (b.matches("[data-plr-cancel]")) return this.close();
      if (b.matches("[data-plr-all]")) return this.syncAll();
      if (!p) return;
      if (b.matches("[data-plr-sync]")) return this.sync(p);
      if (b.matches("[data-plr-stop]")) return this.stop(p);
      if (b.matches("[data-plr-rm]")) return this.remove(p);
    }, { signal });
    this.box.addEventListener("change", (e) => {
      if (!e.target.matches("[data-plr-auto]")) return;
      const p = this.rowOf(e.target);
      if (p) this.setAuto(p, e.target.checked, e.target);
    }, { signal });
    this.form.addEventListener("submit", (e) => { e.preventDefault(); this.add(); }, { signal });
    this.firstForm.addEventListener("submit", (e) => { e.preventDefault(); this.addFirst(); }, { signal });
    this.form.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !e.defaultPrevented && this.site.getAttribute("aria-expanded") !== "true") { e.preventDefault(); this.close(); }
    }, { signal });
    this.nameIn.addEventListener("input", () => this.say(""), { signal });
    this.firstForm.addEventListener("input", (e) => this.sayFirst(e.target.name, ""), { signal });
    this.site.addEventListener("change", () => {
      this.say("");
      this.autoLabel();
      this.form.elements.me.checked = !this.hasMine(this.site.value);
      stored.setText(SITE_KEY, this.site.value);
    }, { signal });
  }
  rowOf(node) {
    const li = node.closest("li[data-key]");
    return li && this.list?.find((x) => keyOf(x.site, x.name) === li.dataset.key);
  }
  // whether one of your names has an account on site already (It's me is then left unticked)
  hasMine(site) {
    return (this.list || []).some((p) => p.site === site && isMine(p.name));
  }

  // + Account: the form in place of the buttons (with no accounts yet, your usernames' fields are there instead)
  open() {
    if (this.list && !this.list.length && !this.firstForm.hidden) {
      const f = this.firstForm.elements.lichess;
      f.scrollIntoView({ block: "center", behavior: "instant" });
      return f.focus();
    }
    if (!this.form.hidden) return this.nameIn.focus();
    this.form.hidden = false;
    this.box.querySelector("[data-plr-acts]").hidden = true;
    this.firstForm.hidden = true;
    this.say("");
    this.nameIn.value = "";
    this.form.elements.me.checked = !this.hasMine(this.site.value);
    this.form.elements.auto.checked = true;
    this.autoLabel();
    this.form.scrollIntoView({ block: "nearest", behavior: "instant" });
    this.nameIn.focus({ preventScroll: true });
  }
  close() {
    if (this.form.hidden) return;
    const back = this.form.contains(document.activeElement);
    this.form.hidden = true;
    this.drawList();
    if (back) this.box.querySelector("[data-plr-add]")?.focus();
  }
  say(text, bad = false) {
    const p = this.box.querySelector("[data-plr-say]");
    p.hidden = !text;
    p.textContent = text;
    p.classList.toggle("plr-bad", bad);
  }
  sayFirst(site, text) {
    const p = this.firstForm.querySelector(`#sy-first-${site}`);
    if (!p) return;
    p.hidden = !text;
    p.textContent = text;
    this.firstForm.elements[site].setAttribute("aria-invalid", String(!!text));
  }

  // POST /api/players; the account's view, or the server's sentence thrown
  async post(site, name, auto) {
    const mark = this.heard;
    const p = await api("/api/players", { method: "POST", body: { site, name, auto } });
    if (this.signal.aborted) return p;
    // the site's spelling, from its answer; its first sync has started
    if (this.list && !this.list.some((x) => keyOf(x.site, x.name) === keyOf(p.site, p.name))) this.list.push(p);
    if (p.sync && !this.isOld(keyOf(p.site, p.name), mark)) this.track(keyOf(p.site, p.name), p.sync);
    return p;
  }
  async add() {
    if (this.adding) return;
    const site = this.site.value, name = this.nameIn.value.trim(), me = this.form.elements.me.checked, auto = this.form.elements.auto.checked;
    if (!name) {
      this.say(t("sync.add.typeName"), true);
      return this.nameIn.focus();
    }
    this.adding = true;
    this.say(t("sync.add.checking", { site: SITES[site] }));
    let p;
    try {
      p = await this.post(site, name, auto);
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
    this.close();
    this.drawList();
    toast(t("sync.add.added", { name: p.name }));
    if (me) await this.isMe(p.name);
    this.later();
  }
  // the first run: your own usernames, each one yours and synced when the app starts
  async addFirst() {
    if (this.adding) return;
    const f = this.firstForm.elements;
    const wanted = Object.keys(SITES).map((site) => [site, f[site].value.trim()]).filter(([, n]) => n);
    if (!wanted.length) {
      this.sayFirst("lichess", t("sync.first.typeOne"));
      return f.lichess.focus();
    }
    this.adding = true;
    this.first = true;
    const added = [];
    let bad = null;
    for (const [site, name] of wanted) {
      this.sayFirst(site, "");
      try {
        added.push(await this.post(site, name, true));
        f[site].value = "";
      } catch (err) {
        if (this.signal.aborted) return;
        this.sayFirst(site, err.message);
        bad = bad || f[site];
      }
    }
    this.adding = false;
    if (this.signal.aborted) return;
    this.first = !!bad;
    for (const p of added) await this.isMe(p.name);
    this.drawList();
    if (added.length) toast(t("sync.add.added", { name: added.map((p) => p.name).join(", ") }));
    if (bad) { bad.focus(); bad.select(); }
    this.later();
  }
  // It's me: the name joins Settings → Your names (unless it's there already, in any case)
  async isMe(name) {
    if (isMine(name)) return;
    await app.setSettings({ names: [...(S.settings.names || []), name] });
  }
  // the auto box: PATCH, the box put back if it's refused
  async setAuto(p, on, box) {
    try {
      const v = await api(path(p), { method: "PATCH", body: { auto: on } });
      if (this.signal.aborted) return;
      Object.assign(p, v || { auto: on });
      toast(t(on ? forSite(p.site, "sync.pl.autoOn") : "sync.pl.autoOff", { name: p.name }));
    } catch (err) {
      if (this.signal.aborted) return;
      box.checked = !on;
      toast(err.message);
    }
    this.drawRow(p);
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
    if (!this.list?.length) return;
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
    if (!(await ask(t("sync.pl.removeTitle", { name: p.name }), t("sync.pl.removeText"), t("sync.pl.remove"), "do stop"))) return;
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
    toast(t("sync.pl.removed", { name: p.name }));
  }
}
