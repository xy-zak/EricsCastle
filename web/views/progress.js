// Progress (#/progress/<filters>): one player's games taken apart, from /api/stats/progress. The player is you (your
// names in Settings, and the games played here), or one account kept in step by Live sync, or only the games played
// here: with more than one, tabs above the filters switch between them (y). The filters (speed, side, rated, dates)
// live in the address, like the library's, so reload, back and forward keep them.
//
// Top to bottom: the career card; Rating (each site and speed's rating over time, its eras, peak and deepest fall);
// When you play (a calendar year, the hours, how a session goes, the tilt meter); Openings (a sunburst of your moves,
// the families over time, their table, where you leave the book); Opponents (expected against actual score, the
// opponents' ratings, rivals, upsets); How games are decided (move 20 to the result, conversion and saves, what lost
// the losses, how games end and how long they last); Accuracy and errors; The clock; Style and habits; Highlights
// (brilliant moves, mates, milestones, the engines); Then and now. And the year in review, a card at a time (w).
//
// The numbers that need win % (ours, or Lichess's own evaluations) or our own analysis say how many games they rest
// on, and the coverage line offers to analyse the rest. Each chart is drawn at its panel's width (progresskit.js) and
// again when that changes; hovering a mark shows our card, and a mark for a game opens it in Analyse.
import { S, app } from "../state.js";
import { api, el, esc, toast, ask, dropdown, key, withKey, openDropdown, menuButton, motion, stored } from "../ui.js";
import { typedDate } from "../words.js";
import { ensureEngine } from "../engine.js";
import { t, th, num } from "../i18n/i18n.js";
import { Cards, dayYear, moveHist } from "./progresskit.js";
import { career, ratingJourney, ratingFacts, calendar, calendarWords, punchcard, fatigue, tilt, seriesName, speedName } from "./progresstime.js";
import { sunburst, stream, openingTable, expected, expectedWords, scatter, rivals, upsets, flow, rates, autopsy, endings, lengths } from "./progressgames.js";
import { accuracyBands, heat, labelSplit, panic, spent, clockTiles, radar, habits, gallery, milestones, botLadder } from "./progressplay.js";
import { yearInReview, compare, compareTable, PERIODS } from "./progressstory.js";

const FILTERS = ["account", "speed", "colour", "rated", "from", "to"];
const SPEEDS = ["ultrabullet", "bullet", "blitz", "rapid", "classical", "correspondence", "untimed"];
const SITES = { lichess: "Lichess", chesscom: "Chess.com" };
const LOCAL = "ericscastle.progress";  // per browser: the calendar's measure, the then-and-now choice
const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } };
const remembered = () => stored.get(LOCAL, {});
const remember = (patch) => stored.set(LOCAL, { ...remembered(), ...patch });

let live = null;  // the Progress on screen, for the keys

// the section scaffolding the builders share: a panel's host, a section with its heading, a titled sub-section, and the
// sentence for a section that needs more games
const panel = (name, cls = "") => `<div class="pg-panel ${cls}" data-panel="${name}"></div>`;
const sec = (id, title, inner) => `<h2 class="bar" id="pg-${id}-h">${esc(title)}</h2><section class="pad pg-sec" aria-labelledby="pg-${id}-h">${inner}</section>`;
const sub = (title, note, inner, cls = "") => `<div class="pg-sub-sec ${cls}"><h3 class="pg-h3">${esc(title)}</h3>${note ? `<p class="pg-note faint">${esc(note)}</p>` : ""}${inner}</div>`;
const needs = (p, what, have) => `<p class="pg-needs faint">${esc(t(`progress.needs.${what}`, { n: num(have), of: num(p.games) }))}</p>`;

export default {
  title: t("app.view.progress"),
  render(root, args) {
    live = new Progress(root, args[0] || "");
    return () => { live?.destroy(); live = null; };
  },
};

class Progress {
  constructor(root, qs) {
    this.root = root;
    this.ac = new AbortController();
    this.f = Object.fromEntries(FILTERS.map((k) => [k, ""]));
    const q = new URLSearchParams(qs);
    for (const k of FILTERS) this.f[k] = q.get(k) || "";
    const mem = remembered();
    this.p = null;          // the numbers on screen
    this.req = null;        // the request on its way (aborted by a newer one)
    this.panels = new Map();  // name → { host, draw(w), w, cards }
    this.sel = "";          // the rating series shown
    this.year = null;       // the calendar's year
    this.calMode = mem.cal === "net" ? "net" : "games";
    this.side = "white";    // the sunburst's side
    this.sun = { white: [], black: [] };  // the sunburst's path, per side
    this.cmpKind = PERIODS.includes(mem.cmp) ? mem.cmp : PERIODS[0];
    this.msAll = false;
    this.build();
    this.load();
  }
  $(s) { return this.root.querySelector(s); }
  get signal() { return this.ac.signal; }

  // ── the page's frame: the head, the accounts, the filters, the coverage, then the sections (filled by fill()) ──
  build() {
    this.root.innerHTML = `
      <section class="page pg-page">
        <p class="label faint">${th("app.view.progress")}</p>
        <h1 class="page-h">${th("progress.title")}</h1>
        <p class="lede">${th("progress.lede")}</p>
        <p class="row pg-acts"><span data-yir-host></span><button class="bk" type="button" data-cmp-jump data-tip="${esc(withKey(t("progress.cmp.tip"), "n"))}">${th("progress.cmp.h")}</button></p>
      </section>
      <div class="pad pg-head lib">
        <div class="lib-scope pg-scope" data-scope hidden><div class="lib-owner" data-accounts role="group" aria-label="${esc(t("progress.accounts"))}"></div></div>
        <p class="pg-whose faint" data-whose hidden></p>
        <div class="lib-filters pg-filters" data-filters></div>
        <p class="pg-cover" data-cover></p>
      </div>
      <div class="pg-body" data-body aria-live="polite"><p class="pad lede faint">${th("progress.loading")}</p></div>
      <div class="pg-card" aria-hidden="true"></div>`;
    this.card = this.$(".pg-card");
    this.buildFilters();
    this.yearButton();
    this.hover();
    // the head's Then and now: scroll to it (and open its menu), as the key does; a link's #anchor would leave the route
    this.$("[data-cmp-jump]").addEventListener("click", () => {
      this.$("#pg-cmp-h")?.scrollIntoView({ block: "start", behavior: "instant" });
      if (this.cmpDD) openDropdown(this.cmpDD);
    }, { signal: this.signal });
    // a change of theme redraws the canvas (its colours are read once); the window's width is the panels' own
    document.addEventListener("settings", () => this.redraw(true), { signal: this.signal });
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.redraw(true), { signal: this.signal });
    this.ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        const p = [...this.panels.values()].find((x) => x.host === e.target);
        if (p && Math.abs(e.contentRect.width - p.w) > 1) this.drawPanel(p);
      }
    });
  }

  buildFilters() {
    const box = this.$("[data-filters]");
    this.dd = {};
    const slot = (label, control, cls = "") => {
      const f = el("div", ("lib-f " + cls).trim());
      f.append(el("span", "label faint lib-f-l", label), control);
      box.appendChild(f);
    };
    const dd = (name, label, opts, tip) => {
      const d = dropdown([{ value: "", text: t("library.any") }, ...opts], this.f[name], { name: label, cls: "lib-dd" });
      d.dataset.tip = tip;
      d.addEventListener("change", () => this.set(name, d.value));
      this.dd[name] = d;
      slot(label, d);
    };
    dd("speed", t("library.filter.speed"), SPEEDS.map((s) => ({ value: s, text: speedName(s) })), withKey(t("progress.f.speedTip"), "s"));
    dd("colour", t("progress.f.side"), [{ value: "white", text: t("progress.asWhite") }, { value: "black", text: t("progress.asBlack") }], withKey(t("progress.f.sideTip"), "o"));
    dd("rated", t("progress.f.rated"), [{ value: "yes", text: t("progress.f.ratedOnly") }, { value: "no", text: t("progress.f.casualOnly") }], withKey(t("progress.f.ratedTip"), "r"));
    const dates = el("span", "lib-dates");
    for (const [name, label] of [["from", t("library.from")], ["to", t("library.to")]]) {
      const input = el("input", "field num");
      input.value = this.f[name];
      input.placeholder = t("library.datePlaceholder");
      input.inputMode = "numeric";
      input.autocomplete = "off";
      input.dataset.date = name;
      input.dataset.tip = t(name === "from" ? "library.fromTip" : "library.toTip");
      input.setAttribute("aria-label", label);
      const commit = () => {
        const v = typedDate(input.value, name === "to");
        if (v === null) { toast(t("progress.f.badDate")); input.value = this.f[name]; return; }
        input.value = v;
        if (v !== this.f[name]) this.set(name, v, { replace: true });
      };
      input.addEventListener("change", commit, { signal: this.signal });
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") input.blur(); if (e.key === "Escape") { input.value = this.f[name]; input.blur(); } }, { signal: this.signal });
      dates.appendChild(input);
      if (name === "from") dates.appendChild(el("span", "faint", "–"));
    }
    slot(t("library.filter.date"), dates, "lib-f-date");
    const end = el("div", "lib-f lib-f-end");
    end.innerHTML = `<button class="inl" type="button" data-clear data-tip="${esc(withKey(t("library.clear"), "c"))}">${th("library.clear")}</button>`;
    end.querySelector("button").addEventListener("click", () => this.clear(), { signal: this.signal });
    box.appendChild(end);
    this.showFilters();
  }
  showFilters() {
    for (const [k, d] of Object.entries(this.dd)) { d.value = this.f[k]; d.classList.toggle("on", !!this.f[k]); }
    this.root.querySelectorAll("[data-date]").forEach((i) => { i.value = this.f[i.dataset.date]; i.classList.toggle("on", !!this.f[i.dataset.date]); });
  }

  // the year in review's button: a menu of the years with games, newest first
  yearButton() {
    const host = this.$("[data-yir-host]");
    const b = el("button", "do", t("progress.yir.button"));
    b.type = "button";
    b.dataset.tip = withKey(t("progress.yir.tip"), "w");
    b.disabled = true;
    host.appendChild(b);
    this.yirBtn = b;
  }
  years() {
    const p = this.p;
    if (!p || p.first < 0) return [];
    const out = [];
    for (let y = dayYear(p.last); y >= dayYear(p.first); y--) if (p.days.some((d) => dayYear(d[0]) === y)) out.push(y);
    return out;
  }
  armYears() {
    const ys = this.years();
    const b = this.yirBtn;
    b.disabled = !ys.length;
    if (!ys.length) return;
    const fresh = el("button", "do", t("progress.yir.button") + " ⌄");
    fresh.type = "button";
    fresh.dataset.tip = b.dataset.tip;
    menuButton(fresh, ys.map((y) => ({ value: String(y), text: String(y), note: t("progress.gamesN", { n: this.gamesIn(y), count: num(this.gamesIn(y)) }) })), (v) => this.review(+v));
    b.replaceWith(fresh);
    this.yirBtn = fresh;
  }
  gamesIn(y) { return this.p.days.filter((d) => dayYear(d[0]) === y).reduce((s, d) => s + d[1], 0); }
  review(year) { return yearInReview(year, this.params()); }

  // ── the filters and the address ──
  params() {
    const q = new URLSearchParams();
    for (const k of FILTERS) if (this.f[k]) q.set(k, this.f[k]);
    const z = zone();
    if (z) q.set("tz", z);
    return q;
  }
  address() {
    const q = new URLSearchParams();
    for (const k of FILTERS) if (this.f[k]) q.set(k, this.f[k]);
    return q.toString().replace(/%3A/gi, ":");
  }
  set(name, value, { replace = false } = {}) {
    if (this.f[name] === value) return;
    this.f[name] = value;
    if (name === "account") this.sel = "";
    app.setArgs(this.address() ? [this.address()] : [], { replace });
    this.showFilters();
    this.load();
  }
  clear() {
    const account = this.f.account;
    for (const k of FILTERS) this.f[k] = "";
    this.f.account = account;
    app.setArgs(this.address() ? [this.address()] : []);
    this.showFilters();
    this.load();
  }

  async load() {
    this.req?.abort();
    const req = (this.req = new AbortController());
    this.root.classList.add("pg-busy");
    let p;
    try {
      p = await api(`/api/stats/progress?${this.params()}`, { signal: req.signal });
    } catch (err) {
      if (req.signal.aborted || this.signal.aborted) return;
      this.root.classList.remove("pg-busy");
      this.failed(err.message);
      return;
    }
    if (req.signal.aborted || this.signal.aborted) return;
    this.root.classList.remove("pg-busy");
    // you have no games of your own (no names in Settings, nothing played here): the first account instead
    if (!this.f.account && !p.accounts.some((a) => a.key === "") && p.accounts.length) return this.set("account", p.accounts[0].key, { replace: true });
    this.p = p;
    if (!p.ratings.some((s) => s.key === this.sel)) this.sel = p.ratings[0]?.key || "";
    const years = this.years();
    if (!years.includes(this.year)) this.year = years[0] ?? new Date().getFullYear();
    this.accounts();
    this.coverage();
    this.armYears();
    this.fill();
  }

  // a failed load: nothing of the old answer stays (the filters do, so it can be tried again)
  failed(message) {
    this.p = null;
    this.cmpReq?.abort();
    for (const pn of this.panels.values()) { this.ro.unobserve(pn.host); pn.ac?.abort(); }
    this.panels.clear();
    this.io?.disconnect();
    this.$("[data-accounts]").replaceChildren();
    this.$("[data-scope]").hidden = true;
    this.$("[data-whose]").hidden = true;
    this.$("[data-cover]").innerHTML = "";
    this.$("[data-yir-host]").replaceChildren();
    this.yearButton();
    this.$("[data-body]").innerHTML = `<p class="pad lede">${esc(message)}</p>`;
  }

  // ── whose games: tabs for you, each account and the games played here, when there's more than one ──
  accounts() {
    const list = this.p.accounts, box = this.$("[data-accounts]");
    this.$("[data-scope]").hidden = list.length < 2;
    box.innerHTML = list.map((a) => {
      const on = this.f.account === a.key;
      return `<button class="lib-own${on ? " on" : ""}" type="button" aria-pressed="${on}" data-account="${esc(a.key)}" data-tip="${esc(withKey(this.accountTip(a), "y"))}">${esc(this.accountName(a))} <span class="num faint">${num(a.games)}</span></button>`;
    }).join("");
    box.querySelectorAll("[data-account]").forEach((b) => b.addEventListener("click", () => this.set("account", b.dataset.account), { signal: this.signal }));
    const cur = list.find((a) => a.key === this.f.account);
    const whose = this.$("[data-whose]");
    whose.hidden = !(cur && cur.key && cur.key !== "local" && !cur.mine);
    if (!whose.hidden) whose.textContent = t("progress.theirs", { name: cur.name });
  }
  accountName(a) {
    if (a.key === "") return t("progress.acct.mine");
    if (a.key === "local") return t("progress.acct.local");
    return t("progress.acct.site", { name: a.name, site: SITES[a.site] || a.site });
  }
  accountTip(a) {
    if (a.key === "") return t("progress.acct.mineTip", { names: (S.settings.names || []).join(", ") || "–" });
    if (a.key === "local") return t("progress.acct.localTip");
    return t(a.synced ? "progress.acct.syncedTip" : "progress.acct.goneTip", { name: a.name, site: SITES[a.site] || a.site });
  }
  nextAccount() {
    const list = this.p?.accounts || [];
    if (list.length < 2) return;
    const i = list.findIndex((a) => a.key === this.f.account);
    this.set("account", list[(i + 1) % list.length].key);
  }

  // the coverage line: what the numbers rest on, and Analyse the rest
  coverage() {
    const c = this.p.coverage, n = this.p.games, box = this.$("[data-cover]");
    if (!n) { box.innerHTML = ""; return; }
    box.innerHTML = `<span>${esc(t("progress.cover.analysed", { n: num(c.analysed), of: num(n) }))}</span>` +
      (c.lichess ? `<span>${esc(t("progress.cover.lichess", { n: num(c.lichess) }))}</span>` : "") +
      (c.unanalysed ? ` <button class="bk" type="button" data-rest data-tip="${esc(withKey(t("progress.cover.restTip"), "a"))}">${esc(t("progress.cover.rest", { n: c.unanalysed, count: num(c.unanalysed) }))}</button>` : "");
    box.querySelector("[data-rest]")?.addEventListener("click", () => this.analyseRest(), { signal: this.signal });
  }
  // Analyse the rest: Analyse all with the library's filters nearest to these (your games, or the account's player on
  // its site, or the games played here; the speed and the dates), unanalysed ones only. Many games ask first.
  async analyseRest(again = false) {
    const n = this.p?.coverage.unanalysed || 0;
    if (!n) return;
    if (!again && n > 100 && !(await ask(t("progress.cover.askTitle", { n, count: num(n) }), t("progress.cover.ask"), t("progress.cover.askYes")))) return;
    const body = { analysed: "no", sort: "-date" };
    const a = this.f.account;
    if (!a) body.owner = "mine";
    else if (a === "local") { body.source = "local"; body.owner = "mine"; }
    else { const [site, name] = a.split(":"); body.source = site; body.player = this.p.accounts.find((x) => x.key === a)?.name || name; if (this.f.colour) body.colour = this.f.colour; }
    for (const k of ["speed", "from", "to"]) if (this.f[k]) body[k] = this.f[k];
    try {
      const res = await api("/api/analyse-all", { method: "POST", body });
      toast(res.queued ? t("library.queue.queued", { n: res.queued, count: num(res.queued) }) : t("library.queue.nothing"), { action: res.queued ? [t("progress.cover.seeQueue"), () => app.go("library", "owner=mine")] : null });
    } catch (err) {
      if (err.status === 409 && !again) {
        if (await ensureEngine("analyse")) this.analyseRest(true);
        return;
      }
      toast(err.message);
    }
  }

  // ── the sections: one builder per section, each its markup and the panels it registers ──
  fill() {
    const p = this.p, body = this.$("[data-body]");
    for (const pn of this.panels.values()) { this.ro.unobserve(pn.host); pn.ac?.abort(); }
    this.panels.clear();
    if (!p.games) return this.empty(body);
    const c = p.coverage;
    const parts = [
      this.pgCareer(p), this.pgRating(p), this.pgWhen(p), this.pgOpenings(p, c), this.pgOpponents(p),
      this.pgDecided(p, c), this.pgAccuracy(p, c), this.pgClock(p, c), this.pgStyle(p), this.pgHighlights(p, c), this.pgCompare(),
    ];
    body.innerHTML = parts.map((x) => x.html).join("");
    for (const x of parts) for (const [name, draw] of x.panels) this.registerPanel(name, draw);
    this.seriesChips();
    this.sideChips();
    this.calendarBar();
    this.compareBar();
    this.redraw();
    // then and now waits until it's scrolled to (two more requests)
    this.cmpSeen = false;
    this.io?.disconnect();
    this.io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting) && !this.cmpSeen) { this.cmpSeen = true; this.runCompare(); } }, { rootMargin: "200px" });
    this.io.observe(body.querySelector("[data-cmp]"));
    body.querySelector("[data-expect-words]").textContent = expectedWords(p.expect);
  }
  // no games (or none matching): the empty page, with how to get some
  empty(body) {
    const names = S.settings.names || [];
    body.innerHTML = `<section class="pad pg-empty"><p class="empty-big">${th(this.anyFilter() ? "progress.empty.filtered" : "progress.empty.none")}</p>
        <p class="lede">${this.anyFilter() ? th("progress.empty.filteredWords") : names.length ? th("progress.empty.noneWords") : th("progress.empty.noNames")}</p>
        <p class="row">${this.anyFilter() ? `<button class="bk" type="button" data-clear2>${th("library.clear")}</button>` : `<a class="bk" href="#/explorer">${th("progress.empty.sync")}</a><a class="bk" href="#/settings">${th("progress.empty.names")}</a>`}</p></section>`;
    body.querySelector("[data-clear2]")?.addEventListener("click", () => this.clear());
  }
  // a panel: its host in the page, its draw function, and how wide it is (w: px)
  registerPanel(name, draw) {
    const host = this.$(`[data-panel="${name}"]`);
    if (!host) return;
    this.panels.set(name, { name, host, draw, w: 0, cards: null });
    this.ro.observe(host);
  }

  pgCareer(p) {
    return { html: `<section class="pad pg-sec pg-career-sec">${panel("career")}</section>`, panels: [["career", () => career(p, p.ratings, p.today)]] };
  }
  pgRating(p) {
    return {
      html: sec("rating", t("progress.h.rating"), p.ratings.length
        ? `<div class="lib-owner pg-series" data-series role="group" aria-label="${esc(t("progress.rating.which"))}"></div>${panel("rating", "pg-wide")}<div data-rating-facts></div>`
        : `<p class="pg-needs faint">${esc(t("progress.needs.ratings"))}</p>`),
      panels: p.ratings.length ? [["rating", (w, C) => ratingJourney(p.ratings, this.sel, p.milestones, w, C)]] : [],
    };
  }
  pgWhen(p) {
    const score = p.games ? (p.wins + p.draws / 2) / p.games : 0.5;
    return {
      html: sec("when", t("progress.h.when"),
        sub(t("progress.cal.h"), "", `<div class="pg-cal-bar"><span class="pg-cal-nav"><button class="bk" type="button" data-year="-1" data-tip="${esc(withKey(t("progress.cal.prev"), "["))}">‹</button><b class="num" data-year-now></b><button class="bk" type="button" data-year="1" data-tip="${esc(withKey(t("progress.cal.next"), "]"))}">›</button></span><span data-cal-mode></span></div>${panel("calendar")}<p class="pg-legend" data-cal-legend></p><p class="pg-say" data-cal-words></p>`) +
        `<div class="pg-grid2">` +
        sub(t("progress.punch.h"), t("progress.punch.note"), panel("punch") + `<p class="pg-legend"><span><i class="pg-key pg-pc-w"></i>${esc(t("progress.punch.well"))}</span><span><i class="pg-key pg-pc-e"></i>${esc(t("progress.punch.even"))}</span><span><i class="pg-key pg-pc-l"></i>${esc(t("progress.punch.badly"))}</span></p>`) +
        sub(t("progress.fatigue.h"), t("progress.fatigue.note", { n: num(p.sessions.count) }), panel("fatigue")) + `</div>` +
        sub(t("progress.tilt.h"), t("progress.tilt.note"), panel("tilt"))),
      panels: [
        ["calendar", (w, C) => calendar(p.days, this.year, this.calMode, p.today, w, C)],
        ["punch", (w, C) => punchcard(p.punch, w, C)],
        ["fatigue", (w, C) => fatigue(p.sessions.fatigue, score, w, C) || this.quiet("fatigue")],
        ["tilt", () => tilt(p.sessions.after, score) || this.quiet("tilt")],
      ],
    };
  }
  pgOpenings(p, c) {
    const analysed = c.analysed > 0;
    return {
      html: sec("openings", t("progress.h.openings"),
        `<div class="pg-grid2 pg-open-top">` + sub(t("progress.sun.h"), t("progress.sun.note"), `<div class="lib-owner pg-sides" data-sides role="group" aria-label="${esc(t("progress.sun.side"))}"></div>${panel("sun", "pg-sun-host")}`) +
        sub(t("progress.stream.h"), t("progress.stream.note"), panel("stream")) + `</div>` +
        sub(t("progress.open.h"), t("progress.open.note"), panel("openTable")) +
        sub(t("progress.exits.h"), t("progress.exits.note"), analysed ? panel("exits") : needs(p, "analysed", c.analysed))),
      panels: [
        ["sun", (w, C) => {
          const root = this.side === "white" ? p.openings.white : p.openings.black;
          return root.g ? sunburst(root, this.sun[this.side], this.side, w, C, (path) => { this.sun[this.side] = path; this.drawPanel(this.panels.get("sun"), true); }) : this.quiet("sun");
        }],
        ["stream", (w, C) => stream(p.openings.months, p.openings.stream, w, C) || this.quiet("stream")],
        ["openTable", () => openingTable(p.openings.table) || this.quiet("openTable")],
        ...(analysed ? [["exits", (w, C) => moveHist(p.openings.exits, w, C, { aria: t("progress.exits.aria"), unit: "progress.onMove" }) || this.quiet("exits")]] : []),
      ],
    };
  }
  pgOpponents(p) {
    return {
      html: sec("opponents", t("progress.h.opponents"),
        `<div class="pg-grid2">` + sub(t("progress.expect.h"), t("progress.expect.note"), panel("expect") + `<p class="pg-say" data-expect-words></p>`) +
        sub(t("progress.scatter.h"), t("progress.scatter.note"), panel("scatter")) + `</div>` +
        sub(t("progress.rival.h"), t("progress.rival.note"), panel("rivals")) +
        sub(t("progress.ups.h"), t("progress.ups.note"), panel("upsets"))),
      panels: [
        ["expect", (w, C) => expected(p.expect, w, C) || this.quiet("expect")],
        ["scatter", (w, C) => scatter(p.scatter, w, C) || this.quiet("scatter")],
        ["rivals", () => rivals(p.rivals) || this.quiet("rivals")],
        ["upsets", () => upsets(p.upsets)],
      ],
    };
  }
  pgDecided(p, c) {
    const evals = c.evals > 0;
    return {
      html: sec("decided", t("progress.h.decided"),
        (evals ? `<div class="pg-grid2 pg-flow-row">` + sub(t("progress.flow.h"), t("progress.flow.note", { n: num(p.flow.n) }), panel("flow")) + sub(t("progress.rates.h"), t("progress.rates.note"), panel("rates")) + `</div>`
          : needs(p, "evals", c.evals)) +
        sub(t("progress.autopsy.h"), t("progress.autopsy.note"), panel("autopsy")) +
        `<div class="pg-grid2">` + sub(t("progress.end.h"), t("progress.end.note"), panel("endings")) + sub(t("progress.len.h"), t("progress.len.note"), panel("lengths")) + `</div>`),
      panels: [
        ...(evals ? [["flow", (w, C) => flow(p.flow, w, C)], ["rates", () => rates(p.flow) || this.quiet("rates")]] : []),
        ["autopsy", (w, C) => autopsy(p.autopsy, C) || this.quiet("autopsy")],
        ["endings", (w, C) => endings(p.endings, w, C) || this.quiet("endings")],
        ["lengths", (w, C) => lengths(p.lengths, w, C) || this.quiet("lengths")],
      ],
    };
  }
  pgAccuracy(p, c) {
    const analysed = c.analysed > 0;
    return {
      html: sec("accuracy", t("progress.h.accuracy"), analysed
        ? sub(t("progress.acc.h"), t("progress.acc.note", { n: num(c.analysed) }), panel("accuracy")) +
          `<div class="pg-grid2">` + sub(t("progress.heat.h"), t("progress.heat.note"), panel("heat")) + sub(t("progress.ls.h"), t("progress.ls.note"), panel("labels")) + `</div>`
        : needs(p, "analysed", c.analysed)),
      panels: analysed ? [
        ["accuracy", (w, C) => accuracyBands(p.accuracy, w, C) || this.quiet("accuracy")],
        ["heat", (w, C) => heat(p.heat, C) || this.quiet("heat")],
        ["labels", () => labelSplit(p.labels) || this.quiet("labels")],
      ] : [],
    };
  }
  pgClock(p, c) {
    const analysed = c.analysed > 0;
    return {
      html: sec("clock", t("progress.h.clock"), p.clock.n
        ? panel("clockTiles") + `<div class="pg-grid2">` + sub(t("progress.spent.h"), t("progress.spent.note", { n: num(p.clock.n) }), panel("spent")) +
          sub(t("progress.clock.h"), t("progress.clock.note"), analysed ? panel("panic") : needs(p, "analysed", c.analysed)) + `</div>`
        : `<p class="pg-needs faint">${esc(t("progress.needs.clocks"))}</p>`),
      panels: p.clock.n ? [
        ["clockTiles", () => clockTiles(p.clock)],
        ["spent", (w, C) => spent(p.clock, C)],
        ...(analysed ? [["panic", (w, C) => panic(p.clock, w, C) || this.quiet("panic")]] : []),
      ] : [],
    };
  }
  pgStyle(p) {
    return {
      html: sec("style", t("progress.h.style"),
        `<div class="pg-grid2">` + sub(t("progress.style.h"), t("progress.style.note"), panel("radar")) + sub(t("progress.habits.h"), "", panel("habits")) + `</div>`),
      panels: [
        ["radar", (w, C) => radar(p.style, w, C) || this.quiet("radar")],
        ["habits", (w, C) => habits(p.habits, w, C) || this.quiet("habits")],
      ],
    };
  }
  pgHighlights(p, c) {
    const analysed = c.analysed > 0;
    return {
      html: sec("highlights", t("progress.h.highlights"),
        sub(t("progress.brill.h"), t("progress.brill.note"), p.brilliant.length ? panel("brilliant") : analysed ? `<p class="pg-needs faint">${esc(t("progress.brill.none"))}</p>` : needs(p, "analysed", c.analysed)) +
        sub(t("progress.mates.h"), t("progress.mates.note"), panel("mates")) +
        `<div class="pg-grid2">` + sub(t("progress.ms.h"), t("progress.ms.note"), panel("milestones")) + (p.bots.length ? sub(t("progress.bots.h"), t("progress.bots.note"), panel("bots")) : "") + `</div>`),
      panels: [
        ...(p.brilliant.length ? [["brilliant", () => gallery(p.brilliant, "brilliant")]] : []),
        ["mates", () => gallery(p.mates, "mate") || this.quiet("mates")],
        ["milestones", () => milestones(p.milestones, (k) => { const s = p.ratings.find((x) => x.key === k); return s ? seriesName(s) : k; }, this.msAll) || this.quiet("milestones")],
        ...(p.bots.length ? [["bots", () => botLadder(p.bots)]] : []),
      ],
    };
  }
  pgCompare() {
    return {
      html: `<h2 class="bar" id="pg-cmp-h">${esc(t("progress.cmp.h"))}</h2><section class="pad pg-sec" aria-labelledby="pg-cmp-h">
        <div class="pg-cmp-bar"><span class="label faint">${esc(t("progress.cmp.compare"))}</span><span data-cmp-kind></span></div><div data-cmp><p class="faint">${esc(t("progress.loading"))}</p></div></section>`,
      panels: [],
    };
  }
  anyFilter() { return FILTERS.some((k) => k !== "account" && this.f[k]); }
  quiet(what) { return `<p class="pg-needs faint">${esc(t(`progress.quiet.${what}`))}</p>`; }

  // redraw(): every panel again (swept in, as for new numbers); colours: only for a change of theme, so nothing moves
  redraw(colours = false) {
    for (const pn of this.panels.values()) this.drawPanel(pn, !colours);
  }
  // drawPanel: the panel's markup at its width, its cards and mounts; the data swept in when it's new
  drawPanel(pn, sweep = false) {
    if (!pn || !pn.host.isConnected) return;
    const w = Math.floor(pn.host.clientWidth);
    if (!w) return;
    pn.w = w;
    pn.ac?.abort();
    pn.ac = new AbortController();
    const C = new Cards();
    pn.cards = C;
    pn.host.innerHTML = pn.draw(w, C) || "";
    for (const fn of C.mounts) fn(pn.host, pn.ac.signal, { show: (html, x, y) => this.showCard(html, x, y), hide: () => this.hideCard() });
    if (sweep && motion() !== "off") {
      const dur = motion() === "calm" ? 420 : 900;
      pn.host.querySelectorAll(".pg-draw").forEach((p) => {
        const len = p.getTotalLength?.() || 0;
        if (len) p.animate([{ strokeDasharray: `${len} ${len}`, strokeDashoffset: len }, { strokeDasharray: `${len} ${len}`, strokeDashoffset: 0 }], { duration: dur, easing: "cubic-bezier(.2, .8, .2, 1)" });
      });
      pn.host.querySelectorAll(".pg-svg, .pg-heat, .pg-waffle, .pg-gallery, .pg-tilt, .pg-career").forEach((s) => s.animate([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: dur * 0.6, easing: "cubic-bezier(.2, .8, .2, 1)" }));
    }
    if (pn.name === "rating") this.$("[data-rating-facts]").innerHTML = ratingFacts(this.p.ratings.find((s) => s.key === this.sel), this.p.today);
    if (pn.name === "calendar") {
      this.$("[data-year-now]").textContent = String(this.year);
      this.$("[data-cal-words]").textContent = calendarWords(this.p.days, this.year);
      const ys = this.years();
      this.root.querySelector('[data-year="-1"]').disabled = !ys.some((y) => y < this.year);
      this.root.querySelector('[data-year="1"]').disabled = !ys.some((y) => y > this.year);
      this.$("[data-cal-legend]").innerHTML = this.calMode === "net"
        ? `<span class="faint">${esc(t("progress.cal.moreLosses"))}</span><span class="pg-scale"><i class="pg-s-l2"></i><i class="pg-s-l1"></i><i class="pg-s-0"></i><i class="pg-s-w1"></i><i class="pg-s-w2"></i></span><span class="faint">${esc(t("progress.cal.moreWins"))}</span>`
        : `<span class="faint">${esc(t("progress.cal.fewer"))}</span><span class="pg-scale"><i class="pg-q0"></i><i class="pg-q1"></i><i class="pg-q2"></i><i class="pg-q3"></i><i class="pg-q4"></i></span><span class="faint">${esc(t("progress.cal.more"))}</span>`;
    }
    if (pn.name === "milestones") pn.host.querySelector("[data-ms-all]")?.addEventListener("click", () => { this.msAll = true; this.drawPanel(pn); }, { signal: pn.ac.signal });
    if (pn.name === "openTable") pn.host.querySelectorAll("[data-opening]").forEach((tr) => {
      const go = () => app.go("library", this.libraryFor({ opening: tr.dataset.opening }));
      tr.addEventListener("click", go, { signal: pn.ac.signal });
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); }, { signal: pn.ac.signal });
    });
    if (pn.name === "rivals") pn.host.querySelectorAll("[data-player]").forEach((b) => b.addEventListener("click", () => app.go("library", `player=${encodeURIComponent(b.dataset.player)}`), { signal: pn.ac.signal }));
  }
  // the library's address for these games, narrowed further
  libraryFor(extra) {
    const q = new URLSearchParams();
    const a = this.f.account;
    if (!a) q.set("owner", "mine");
    else if (a === "local") { q.set("source", "local"); q.set("owner", "mine"); }
    else { q.set("source", a.split(":")[0]); q.set("player", this.p.accounts.find((x) => x.key === a)?.name || a.split(":")[1]); }
    for (const k of ["speed", "from", "to"]) if (this.f[k]) q.set(k, this.f[k]);
    for (const [k, v] of Object.entries(extra)) q.set(k, v);
    return q.toString().replace(/%3A/gi, ":").replace(/\+/g, "%20");
  }

  // ── the controls inside the sections ──
  seriesChips() {
    const box = this.$("[data-series]");
    if (!box) return;
    box.innerHTML = this.p.ratings.map((s) => `<button class="lib-own${s.key === this.sel ? " on" : ""}" type="button" aria-pressed="${s.key === this.sel}" data-key="${esc(s.key)}" data-tip="${esc(withKey(t("progress.rating.pick"), "e"))}">${esc(seriesName(s))} <span class="num faint">${num(s.current)}</span></button>`).join("");
    box.querySelectorAll("[data-key]").forEach((b) => b.addEventListener("click", () => this.pickSeries(b.dataset.key), { signal: this.signal }));
  }
  pickSeries(key) {
    if (!key || key === this.sel) return;
    this.sel = key;
    this.seriesChips();
    this.drawPanel(this.panels.get("rating"), true);
  }
  nextSeries() {
    const list = this.p?.ratings || [];
    if (list.length < 2) return;
    this.pickSeries(list[(list.findIndex((s) => s.key === this.sel) + 1) % list.length].key);
  }
  sideChips() {
    const box = this.$("[data-sides]");
    if (!box) return;
    box.innerHTML = ["white", "black"].map((s) => {
      const root = s === "white" ? this.p.openings.white : this.p.openings.black;
      return `<button class="lib-own${s === this.side ? " on" : ""}" type="button" aria-pressed="${s === this.side}" data-side="${s}" data-tip="${esc(withKey(t("progress.sun.sideTip"), "b"))}">${esc(t(s === "white" ? "progress.asWhite" : "progress.asBlack"))} <span class="num faint">${num(root.g)}</span></button>`;
    }).join("");
    box.querySelectorAll("[data-side]").forEach((b) => b.addEventListener("click", () => this.pickSide(b.dataset.side), { signal: this.signal }));
  }
  pickSide(side) {
    if (side === this.side) return;
    this.side = side;
    this.sideChips();
    this.drawPanel(this.panels.get("sun"), true);
  }
  calendarBar() {
    const host = this.$("[data-cal-mode]");
    if (!host) return;
    const d = dropdown([{ value: "games", text: t("progress.cal.games") }, { value: "net", text: t("progress.cal.net") }], this.calMode, { name: t("progress.cal.measure"), cls: "lib-dd" });
    d.dataset.tip = withKey(t("progress.cal.measureTip"), "h");
    d.addEventListener("change", () => this.setCalMode(d.value));
    host.replaceChildren(d);
    this.calDD = d;
    this.root.querySelectorAll("[data-year]").forEach((b) => b.addEventListener("click", () => this.stepYear(+b.dataset.year), { signal: this.signal }));
  }
  setCalMode(m) {
    this.calMode = m;
    if (this.calDD) this.calDD.value = m;
    remember({ cal: m });
    this.drawPanel(this.panels.get("calendar"));
  }
  stepYear(d) {
    const ys = this.years().filter((y) => (d < 0 ? y < this.year : y > this.year));
    if (!ys.length) return;
    this.year = d < 0 ? Math.max(...ys) : Math.min(...ys);
    this.drawPanel(this.panels.get("calendar"), true);
  }
  // the keys for the clickables inside the sections: each steps to the next control, wrapping round
  stepFocus(selector) {
    const list = [...this.root.querySelectorAll(selector)];
    if (!list.length) return;
    list[(list.indexOf(document.activeElement) + 1) % list.length].focus();
  }
  focusOpening() { this.stepFocus("[data-opening]"); }
  focusRival() { this.stepFocus("[data-player]"); }
  focusSun() { this.panels.get("sun")?.host.querySelector("[data-path]")?.focus(); }
  openMilestones() { this.panels.get("milestones")?.host.querySelector("[data-ms-all]")?.click(); }
  compareBar() {
    const host = this.$("[data-cmp-kind]");
    const d = dropdown(PERIODS.map((k) => ({ value: k, text: t(`progress.cmp.kind.${k}`) })), this.cmpKind, { name: t("progress.cmp.compare"), cls: "lib-dd pg-dd-wide" });
    d.dataset.tip = withKey(t("progress.cmp.kindTip"), "n");
    d.addEventListener("change", () => { this.cmpKind = d.value; remember({ cmp: d.value }); this.runCompare(); });
    host.replaceChildren(d);
    this.cmpDD = d;
  }
  async runCompare() {
    const box = this.$("[data-cmp]"), p = this.p;
    if (!box || !p) return;
    this.cmpReq?.abort();
    const req = (this.cmpReq = new AbortController());
    box.classList.add("pg-busy-box");
    let res;
    try {
      res = await compare(this.params(), this.cmpKind, p.today, p.first, p.last, req.signal);
    } catch (err) {
      if (req.signal.aborted || this.signal.aborted) return;
      box.innerHTML = `<p>${esc(err.message)}</p>`;
      return;
    } finally {
      // a newer request has the box now: it keeps its own busy state
      if (this.cmpReq === req) box.classList.remove("pg-busy-box");
    }
    if (req.signal.aborted || this.signal.aborted) return;
    box.innerHTML = res.then.games || res.now.games ? compareTable(res) : `<p class="faint">${esc(t("progress.cmp.none"))}</p>`;
  }

  // ── the hover cards: one card for the page, filled from the mark's panel; a mark for a game opens it on a click
  //    (on a touch screen, a second tap on the same mark) ──
  hover() {
    const sig = { signal: this.signal };
    let tapped = null;
    const markOf = (e) => e.target.closest?.("[data-c]");
    const htmlOf = (m) => {
      const pn = this.panels.get(m.closest("[data-panel]")?.dataset.panel);
      return pn?.cards?.list[+m.dataset.c] ?? "";
    };
    this.root.addEventListener("pointerover", (e) => {
      const m = markOf(e);
      if (!m || e.pointerType !== "mouse") return;
      this.showCard(htmlOf(m) + (m.dataset.go ? `<p class="faint pg-c-go">${esc(t("progress.clickOpen"))}</p>` : ""), e.clientX, e.clientY);
    }, sig);
    this.root.addEventListener("pointermove", (e) => {
      if (e.pointerType === "mouse" && markOf(e) && this.card.classList.contains("on")) this.placeCard(e.clientX, e.clientY);
    }, sig);
    this.root.addEventListener("pointerout", (e) => {
      const m = markOf(e);
      if (m && !m.contains(e.relatedTarget) && e.pointerType === "mouse") this.hideCard();
    }, sig);
    this.root.addEventListener("pointerdown", (e) => {
      const m = markOf(e);
      if (!m || e.pointerType === "mouse") return;
      if (tapped === m && m.dataset.go) return;  // the second tap: the click below opens it
      tapped = m;
      this.showCard(htmlOf(m) + (m.dataset.go ? `<p class="faint pg-c-go">${esc(t("progress.tapOpen"))}</p>` : ""), e.clientX, e.clientY);
    }, sig);
    this.root.addEventListener("click", (e) => {
      const m = e.target.closest?.("[data-go]");
      if (!m || m.tagName === "A") return;
      if (e.pointerType && e.pointerType !== "mouse" && tapped !== m) return;
      e.preventDefault();
      this.hideCard();
      const args = [m.dataset.go];
      if (m.dataset.ply) args.push(m.dataset.ply);
      app.go("analyse", ...args);
    }, sig);
    addEventListener("scroll", () => { tapped = null; this.hideCard(); }, { passive: true, capture: true, signal: this.signal });
  }
  showCard(html, x, y) {
    if (!html) return this.hideCard();
    this.card.innerHTML = html;
    this.card.classList.add("on");
    this.placeCard(x, y);
  }
  placeCard(x, y) {
    const w = this.card.offsetWidth, h = this.card.offsetHeight, gap = 14;
    let left = x + gap, top = y + gap;
    if (left + w > innerWidth - 8) left = x - gap - w;
    if (top + h > innerHeight - 8) top = y - gap - h;
    this.card.style.left = Math.max(8, left) + "px";
    this.card.style.top = Math.max(8, top) + "px";
  }
  hideCard() { this.card.classList.remove("on"); }

  destroy() {
    this.ac.abort();
    this.req?.abort();
    this.cmpReq?.abort();
    this.ro.disconnect();
    this.io?.disconnect();
    for (const pn of this.panels.values()) pn.ac?.abort();
    this.card.remove();
  }
}

// ── Progress's keys ──
const G = { group: t("app.view.progress"), view: "progress" };
const on = (fn) => () => live && fn(live);
const hasData = () => !!live?.p?.games;
key({ ...G, keys: ["y"], label: t("progress.key.account"), when: () => (live?.p?.accounts.length || 0) > 1, run: on((l) => l.nextAccount()) });
key({ ...G, keys: ["s"], label: t("progress.key.speed"), run: on((l) => openDropdown(l.dd.speed)) });
key({ ...G, keys: ["o"], label: t("progress.key.side"), run: on((l) => openDropdown(l.dd.colour)) });
key({ ...G, keys: ["r"], label: t("progress.key.rated"), run: on((l) => openDropdown(l.dd.rated)) });
key({ ...G, keys: ["c"], label: t("library.clear"), run: on((l) => l.clear()) });
key({ ...G, keys: ["a"], label: t("progress.key.rest"), when: () => !!live?.p?.coverage.unanalysed, run: on((l) => l.analyseRest()) });
key({ ...G, keys: ["e"], label: t("progress.key.series"), when: () => (live?.p?.ratings.length || 0) > 1, run: on((l) => l.nextSeries()) });
key({ ...G, keys: ["["], label: t("progress.cal.prev"), when: hasData, run: on((l) => l.stepYear(-1)) });
key({ ...G, keys: ["]"], label: t("progress.cal.next"), when: hasData, run: on((l) => l.stepYear(1)) });
key({ ...G, keys: ["h"], label: t("progress.key.measure"), when: hasData, run: on((l) => l.setCalMode(l.calMode === "net" ? "games" : "net")) });
key({ ...G, keys: ["b"], label: t("progress.key.sunSide"), when: hasData, run: on((l) => l.pickSide(l.side === "white" ? "black" : "white")) });
key({ ...G, keys: ["w"], label: t("progress.key.review"), when: () => !!live?.years().length, run: on((l) => { l.yirBtn.focus(); l.yirBtn.click(); }) });
key({ ...G, keys: ["n"], label: t("progress.key.compare"), when: hasData, run: on((l) => { l.$("#pg-cmp-h")?.scrollIntoView({ block: "start", behavior: "instant" }); if (l.cmpDD) openDropdown(l.cmpDD); }) });
key({ ...G, keys: ["p"], label: t("progress.open.h"), when: hasData, run: on((l) => l.focusOpening()) });
key({ ...G, keys: ["v"], label: t("progress.rival.h"), when: hasData, run: on((l) => l.focusRival()) });
key({ ...G, keys: ["u"], label: t("progress.sun.h"), when: hasData, run: on((l) => l.focusSun()) });
key({ ...G, keys: ["k"], label: t("progress.ms.h"), when: () => !!live?.p?.milestones?.length, run: on((l) => l.openMilestones()) });
