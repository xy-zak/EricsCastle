// The library: every game in one table with filters, sorting and paging (the table follows the games the accounts'
// syncs bring). Importing (paste, files, drop) starts here; the work is in import.js. The filters live in the address
// (#/library/player=Zak&sort=…), so reload, back and forward keep them. The title page is a view of its own (home.js).
//
// Top to bottom: the words search and Import, then on paper your games or the others' (tabs) and the filters in two
// rows (the game's, then the library's), then the table. Your games are
// plain; everyone else's are grey; the score sits between the players in solid boxes. Every engine is one player
// (Stockfish), its strength in the rating.
//
// Analysis (M4): the Accuracy column (both sides' accuracy, yours or the player's bold, and the notable labels as
// marks), the Analysed and Label filters, the accuracy sort, Analyse all selected (the selection bar's, at most
// MAX_ANALYSE games) and the queue's line (live from the socket's "queue" messages: how far it is, how many wait and
// about how long they take). Your accuracy over time is the Progress tab's now.
import { S, app, analysing } from "../state.js";
import { api, el, esc, motion, toast, ask, dropdown, menuButton, combobox, key, withKey } from "../ui.js";
import { duration, movesOf, resultText, scoreBox, shortDate, speedName, tcText, typedDate } from "../words.js";
import { rangeSlider, nowMonth } from "../range.js";
import { socket } from "../socket.js";
import { queueShape } from "../queue.js";
import { ensureEngine } from "../engine.js";
import { label as labelOf, labelMark } from "../analysis/labels.js";
import { importFiles, pastePGN, pasteFEN } from "./import.js";
import { ENDED, keyOf, syncedWords } from "../accounts.js";
import { t, th, num } from "../i18n/i18n.js";

const PAGE = 100;  // rows a page shows (the pager's step)
const MAX_ANALYSE = 100;  // ticked games Analyse all selected takes at a time (the server refuses more: analysis.go maxAnalyseIDs)
const FILTERS = ["q", "owner", "player", "result", "opening", "speed", "source", "analysed", "label", "favourite", "from", "to"];
const OWNERS = ["", "mine", "others"];
const SPEEDS = ["ultrabullet", "bullet", "blitz", "rapid", "classical", "correspondence", "untimed"];
const SOURCES = { local: t("library.source.local"), import: t("library.source.import"), lichess: "Lichess", chesscom: "Chess.com" };
// the notable labels: the Label filter's choices and the Accuracy column's marks, best to worst
const MARKS = ["brilliant", "great", "inaccuracy", "mistake", "miss", "blunder"];
const SYNC_MS = 2000;  // while a sync brings games, the table follows at most this often
// the table's columns, in order: each side's name with its rating inside the same cell (elo: the rating's own sort),
// the score between them. Sort is the column's sort key, first how it sorts first (dates newest first, the rest A to
// Z), by its tooltip.
const COLUMNS = [
  { sort: "date", label: t("library.col.date"), by: t("library.sortBy.date"), first: "-date", cls: "c-date num" },
  { sort: "white", label: t("app.white"), by: t("library.sortBy.white"), first: "white", cls: "c-player c-w",
    elo: { sort: "whiteElo", label: t("library.col.rating"), by: t("library.sortBy.whiteElo"), first: "-whiteElo" } },
  { sort: "result", label: t("library.col.result"), by: t("library.sortBy.result"), first: "result", cls: "c-score" },
  { sort: "black", label: t("app.black"), by: t("library.sortBy.black"), first: "black", cls: "c-player c-b",
    elo: { sort: "blackElo", label: t("library.col.rating"), by: t("library.sortBy.blackElo"), first: "-blackElo" } },
  { sort: "opening", label: t("library.col.opening"), by: t("library.sortBy.opening"), first: "opening", cls: "c-open" },
  { sort: "speed", label: t("library.col.speed"), by: t("library.sortBy.speed"), first: "speed", cls: "c-speed" },
  { sort: "plies", label: t("library.col.moves"), by: t("library.sortBy.moves"), first: "-plies", cls: "c-moves num" },
  { sort: "accuracy", label: t("library.col.accuracy"), by: t("library.sortBy.accuracy"), first: "-accuracy", cls: "c-acc" },
];
// every sort the columns offer, in their order (a side's name then its rating): keys, validation and the S cycle
const SORTS = COLUMNS.flatMap((c) => [c, ...(c.elo ? [c.elo] : [])]).filter((c) => c.sort);
// a speed's name: every one of SPEEDS has library.speed.<speed>; anything else capitalised as it came
const speedLabel = (s) => speedName(s) || cap(s);

let lib = null;  // the library on screen, for the keys (registered once, below)
// where the games were left (Library.place()), for coming back from another view: the same filters, page, rows,
// cursor and scroll. Only while the page lives: a reload starts again from the address.
let place = null;

export default {
  title: t("app.view.library"),
  render(root, args, { history = false } = {}) {
    root.innerHTML = `
      <section class="db" id="games" aria-labelledby="h-games">
      <div class="bar cur lib-bar"><h1 class="sr" id="h-games">${th("library.games")} <span data-count></span></h1><span class="lib-qhost" data-qhost></span>
        <span class="bar-end"><button class="do go" type="button" data-import data-tip="${esc(withKey(t("library.importTip"), "i"))}">${th("library.importButton")}</button></span>
      </div>
      <input type="file" accept=".pgn,application/x-chess-pgn" multiple hidden data-files>
      <section class="pad lib" data-lib hidden>
        <div class="lib-controls">
          <div class="lib-scope">
            <div class="lib-owner" role="group" aria-label="${esc(t("library.owner.label"))}" data-owners></div>
            <p class="lib-names faint" data-names></p>
          </div>
          <div class="lib-filters" data-filters role="group" aria-label="${esc(t("library.filters"))}"></div>
        </div>
        <div class="lib-act">
          <p class="lib-queue" data-queue role="status" aria-live="polite"></p>
        </div>
        <div class="lib-sel" data-sel role="region" aria-label="${esc(t("library.sel.label"))}" hidden></div>
        <div data-body></div>
        <nav class="lib-pager" data-pager aria-label="${esc(t("library.pages"))}" hidden></nav>
      </section>
      <section class="pad empty" data-empty hidden>
        <p class="empty-big">${th("library.empty")}</p>
        <p class="lede">${th("library.emptyText")}</p>
        <p class="row"><button class="do go" type="button" data-paste data-tip="${esc(withKey(t("library.pasteTip"), "i"))}">${th("library.pasteButton")}</button><button class="bk" type="button" data-choose data-tip="${esc(withKey(t("library.chooseTip"), "i"))}">${th("library.choose")}</button><a class="bk" href="#/play" data-tip="${esc(withKey(t("app.view.play"), "4"))}">${th("library.playGame")}</a><a class="bk" href="#/guide" data-tip="${esc(withKey(t("app.view.guide"), "6"))}">${th("library.howItWorks")}</a></p>
      </section>
      </section>`;
    // Back from another view: the bare #/library (the tab, its key, a link) is the library as it was left, its
    // filters and page put back in the address; the same filters and page (back from a game) are too. Other filters
    // start afresh. Walking the history (back/forward) the address is what was asked for, so a bare #/library there
    // (page 1, say, with page 2 just left) isn't turned into the place it was left at.
    let qs = addrQuery(parseFilters(args[0] || ""), pageOf(args[0] || ""));
    if (place && !args[0] && place.qs && !history) {
      qs = place.qs;
      app.setArgs([qs], { replace: true });
    }
    const kept = place?.qs === qs && place.rows ? place : null;
    lib = new Library(root, qs, kept);
    // back to the place in the games it was left at, after app.js's own scroll to the top (hence the frame)
    if (kept?.y) requestAnimationFrame(() => scrollTo({ top: kept.y, behavior: "instant" }));
    return () => {
      place = lib.place();
      lib.destroy();
      lib = null;
    };
  },
};

// ── the filters, as the address keeps them ──
function parseFilters(qs) {
  const p = new URLSearchParams(qs), f = { sort: p.get("sort") || "-date" };
  for (const k of FILTERS) f[k] = (p.get(k) || "").trim();
  if (!f.opening && p.get("eco")) f.opening = p.get("eco").trim();  // an address from before the Opening field
  if (!OWNERS.includes(f.owner)) f.owner = "";
  if (!SPEEDS.includes(f.speed)) f.speed = "";
  if (!Object.hasOwn(SOURCES, f.source)) f.source = "";
  // the result's words depend on the player filter: won/lost against one, a score without
  if (!(f.player ? ["win", "loss", "draw"] : ["1-0", "0-1", "draw"]).includes(f.result)) f.result = "";
  // a date as the date fields write it; an old partial or broken one is dropped
  for (const k of ["from", "to"]) {
    const d = typedDate(f[k], k === "to");
    f[k] = d === null ? "" : d;
  }
  if (!["", "yes", "no"].includes(f.analysed)) f.analysed = "";
  if (f.label && !MARKS.includes(f.label)) f.label = "";
  if (f.favourite !== "yes") f.favourite = "";
  if (!SORTS.some((c) => f.sort.replace(/^-/, "") === c.sort)) f.sort = "-date";
  return f;
}
function filterQuery(f, { withSort = true } = {}) {
  const p = new URLSearchParams();
  for (const k of FILTERS) if (f[k]) p.set(k, f[k]);
  if (withSort && f.sort !== "-date") p.set("sort", f.sort);
  return p.toString();
}
// the page in the address (1 when it's absent or no number): a view of its own, not a filter, so the API never sees it
const pageOf = (qs) => {
  const n = Math.floor(Number(new URLSearchParams(qs).get("page")));
  return isFinite(n) && n > 1 ? n : 1;
};
const addrQuery = (f, page) => {
  const p = new URLSearchParams(filterQuery(f));
  if (page > 1) p.set("page", String(page));
  return p.toString();
};
const lastPage = (total) => Math.max(1, Math.ceil(total / PAGE));

class Library {
  // kept: the place a library on these filters was left at (place()), to draw again at once
  constructor(root, qs, kept = null) {
    this.root = root;
    this.f = parseFilters(qs);
    this.page = pageOf(qs);   // the page shown (the address's, 1 at first)
    this.rows = [];
    this.total = 0;
    this.all = 0;         // games in the library, whatever the filters
    this.at = -1;         // the row cursor (j/k)
    this.seq = 0;         // the newest request: older answers are dropped
    this.loading = 0;     // refreshes and reloads on their way (again() waits for them)
    this.againSeq = 0;    // the newest again(): older ones are dropped
    this.ac = new AbortController();
    this.$ = (s) => root.querySelector(s);
    // the analysis queue as the socket tells it: the running job, how many wait (and which, from GET), auto or not
    this.queue = { running: null, queued: 0, ids: new Set(), auto: false, left: 0, eta: 0 };
    this.queueSeq = 0;   // the newest queue answer: older ones are dropped
    this.games = new Map();  // id → "White – Black", for the queue's line
    this.timers = {};        // the debounced reloads: rows, queue
    this.facets = {};
    this.syncTimer = 0;      // a sync brought games: the table again, at most every SYNC_MS
    this.syncAt = 0;
    this.sel = new Set();    // the ticked games' ids, kept across paging and sorting (the filters changing clears it)
    this.anchor = -1;        // the row last ticked, where a shift-click's range starts
    this.selAll = null;      // { size, synced }: Select all matching's answer, while the selection is still exactly it
    this.known = new Map();  // id → its row, for every row shown so far (whether a ticked game is synced, a favourite)
    this.search();
    this.buildFilters();
    this.bind();
    this.dropZone();
    this.listen();
    this.syncs = new Map();  // site/name → its sync's last message, to tell when games arrive
    this.followSyncs();
    if (kept) this.restore(kept);
    else this.refresh();
  }

  // where the games are, for coming back to them: the filters and page, the rows with their total and facets, the
  // library's size (all), the cursor's game and the scroll (no rows yet: only the filters)
  place() {
    const qs = addrQuery(this.f, this.page);
    if (!this.lastAll) return { qs };
    return { qs, page: this.page, rows: this.rows, total: this.total, facets: this.facets, all: this.lastAll, cursor: this.rows[this.at]?.id, y: scrollY };
  }
  // back to a place: drawn at once as it was left (so the page can scroll back to it), then fetched fresh with the
  // cursor and the scroll kept (fresh(): the library's size, again(): the rows)
  restore(k) {
    this.all = k.all.total;
    this.lastAll = k.all;
    this.dateDomain();
    this.names();
    this.show({ rows: k.rows, total: k.total, facets: k.facets }, { keep: true, cursor: k.cursor });
    this.fresh();
  }

  // ── loading ──
  // refresh(): the library's size and the page shown again (after an import or on arrival)
  async refresh() {
    if (this.ac.signal.aborted) return;
    const seq = ++this.seq;
    let all, page;
    this.loading++;
    try {
      [all, page] = await Promise.all([api("/api/library?limit=1"), this.fetchPage()]);
    } catch (err) {
      if (seq === this.seq) this.failed(err);
      return;
    } finally {
      this.loading--;
    }
    if (seq !== this.seq) return;
    this.setAll(all);
    this.names();
    this.show(page);
  }
  // the library's size (a GET /api/library?limit=1): when it changed, games came or went, so the date slider's span may have
  setAll(all) {
    const changed = all.total !== this.all;
    this.all = all.total;
    this.lastAll = all;
    if (changed) this.dateDomain();
  }
  fetchPage() {
    const q = filterQuery(this.f), offset = (this.page - 1) * PAGE;
    return api(`/api/library?${q}${q ? "&" : ""}offset=${offset}&limit=${PAGE}`);
  }
  // reload(): the filters changed, so the first page again (the callers put the page back to 1)
  async reload() {
    const seq = ++this.seq;
    this.loading++;
    try {
      const page = await this.fetchPage();
      if (seq === this.seq) this.show(page);
    } catch (err) {
      if (seq === this.seq) this.failed(err);
    } finally {
      this.loading--;
    }
  }
  // again(): the page shown, fresh (an analysis finished), the cursor kept on the same game. It has its own
  // sequence, so it never drops a refresh or a reload; one of those (or a page change) on its way makes it wait its
  // turn, and one that starts while it loads wins (its answer is dropped).
  async again() {
    if (this.ac.signal.aborted) return;
    if (this.loading) return this.later("rows", () => this.again(), 300);
    const seq = this.seq, mine = ++this.againSeq;
    const cur = this.rows[this.at]?.id;
    let page;
    try {
      page = await this.fetchPage();
    } catch {
      return; /* the next change tries again */
    }
    if (seq !== this.seq || mine !== this.againSeq || this.ac.signal.aborted) return;
    this.show(page, { keep: true, cursor: cur });
  }
  // showPage(n): a page of the address (a pager button, a key), a history entry for it; at: where its cursor goes
  // ("first" or "last": a step over the page's edge). Out of range it stops at the first or the last page.
  async goPage(n, { at = null, replace = false } = {}) {
    n = Math.max(1, Math.min(Math.round(n), lastPage(this.total)));
    if (n === this.page && !at) return;
    this.page = n;
    this.address(replace);
    const seq = ++this.seq;
    this.loading++;
    let page;
    try {
      page = await this.fetchPage();
    } catch (err) {
      if (seq === this.seq) this.failed(err);
      return;
    } finally {
      this.loading--;
    }
    if (seq !== this.seq || this.ac.signal.aborted) return;
    this.show(page, { at: at === "first" ? 0 : at === "last" ? page.rows.length - 1 : null, scroll: true });
  }
  failed(err) {
    if (this.ac.signal.aborted) return;
    this.$("[data-lib]").hidden = false;
    this.$("[data-body]").replaceChildren(el("p", "lede", err.message));
  }

  // the accounts' syncs: their games come into the table as they arrive
  followSyncs() {
    const signal = this.ac.signal;
    const offs = [
      socket.on("sync", (m) => {
        const k = keyOf(m.site, m.name), was = this.syncs.get(k);
        this.syncs.set(k, m);
        const before = was && was.started === m.started && !ENDED.has(was.state) ? was.added || 0 : 0;
        if (ENDED.has(m.state)) {
          if (!was || !ENDED.has(was.state) || was.started !== m.started) this.gamesChanged(true);
        } else if ((m.added || 0) > before) this.gamesChanged(false);
      }),
    ];
    signal.addEventListener("abort", () => offs.forEach((off) => off()));
  }

  // a sync brought games: the rows shown again, at most every SYNC_MS while it runs, and once at the
  // end (final)
  gamesChanged(final) {
    if (this.ac.signal.aborted) return;
    const go = () => { this.syncTimer = 0; this.syncAt = Date.now(); this.fresh(); };
    if (final) {
      clearTimeout(this.syncTimer);
      return go();
    }
    if (!this.syncTimer) this.syncTimer = setTimeout(go, Math.max(0, this.syncAt + SYNC_MS - Date.now()));
  }
  // the library's size and the same rows, fresh (again(): the cursor and the scroll kept); an empty library: everything
  async fresh() {
    if (!this.all) return this.refresh();
    let all;
    try {
      all = await api("/api/library?limit=1");
    } catch {
      return;  // the next change tries again
    }
    if (this.ac.signal.aborted) return;
    this.setAll(all);
    this.again();
  }

  // ── drawing ──
  show(page, { keep = false, cursor, at = null, scroll = false } = {}) {
    if (this.ac.signal.aborted) return;  // left the library while this was loading
    const empty = this.all === 0;
    this.$("[data-empty]").hidden = !empty;
    this.$("[data-lib]").hidden = empty;
    this.total = page.total;
    this.rows = page.rows;
    this.anchor = -1;  // a new order: a shift-click starts from the row clicked, not an old index
    for (const r of page.rows) {
      this.games.set(r.id, t("library.queue.game", { white: r.white || "?", black: r.black || "?" }));
      this.known.set(r.id, r);
    }
    this.at = keep ? (cursor ? this.rows.findIndex((r) => r.id === cursor) : -1) : -1;
    if (at != null) this.at = Math.max(0, Math.min(at, this.rows.length - 1));
    this.facets = page.facets || {};
    this.qBox.hidden = empty;
    // how many, for a screen reader (the heading's; the page shows the tabs' counts)
    this.$("[data-count]").textContent = FILTERS.some((k) => this.f[k]) ? t("library.countOf", { shown: num(this.total), all: num(this.all) }) : num(this.all);
    this.fillFilters(page.facets || {});
    if (this.page > lastPage(this.total)) return void this.goPage(lastPage(this.total), { replace: true });  // the page shrank under it
    if (empty) return;
    const body = this.$("[data-body]");
    if (!this.total && this.f.owner && !FILTERS.some((k) => k !== "owner" && this.f[k])) {
      // the tab alone: none of yours yet (or nobody else's)
      body.innerHTML = `<div class="lib-none"><p class="empty-big">${th(`library.none.${this.f.owner}`)}</p>
        <p class="lede">${th(`library.none.${this.f.owner}Text`)}</p>
        <p class="row"><a class="bk" href="#/settings" data-tip="${esc(withKey(t("app.view.settings"), "7"))}">${th("library.namesSet")}</a></p></div>`;
    } else if (!this.total) {
      body.innerHTML = `<div class="lib-none"><p class="empty-big">${th("library.noMatch")}</p>
        <p class="lede">${th("library.noMatchText")}</p>
        <p class="row"><button class="bk" type="button" data-clear data-tip="${esc(withKey(t("library.clear"), "c"))}">${th("library.clear")}</button></p></div>`;
    } else {
      const ctx = this.ctx();
      body.innerHTML = `<div class="lib-scroll"><table class="lib-table">${this.headHTML()}<tbody>${this.rows.map((r, i) => rowHTML(r, i, ctx)).join("")}</tbody></table></div>`;
    }
    this.drawPager();
    this.cursor(this.at, !keep && !scroll);
    if (scroll) this.$(".lib-scroll")?.scrollIntoView({ block: "start", behavior: "instant" });
    this.drawQueue();
    this.drawTicks();
  }

  // the pager under the table: the first and last pages and a window around this one, with … between, then how many
  // rows this page shows of the whole. The current page is a button too (aria-current), inked.
  drawPager() {
    const box = this.$("[data-pager]");
    box.hidden = !this.total;
    if (!this.total) return void (box.innerHTML = "");
    const last = lastPage(this.total), cur = this.page;
    const shape = `${cur} ${last} ${this.total}`;
    if (box.dataset.shape === shape) return;
    box.dataset.shape = shape;
    const pages = [...new Set([1, last, cur - 1, cur, cur + 1])].filter((n) => n >= 1 && n <= last).sort((a, b) => a - b);
    const list = [];
    pages.forEach((n, i) => {
      if (i && n - pages[i - 1] > 1) list.push(`<span class="lib-pg-dots faint" aria-hidden="true">…</span>`);
      list.push(`<button class="inl lib-pg${n === cur ? " on" : ""}" type="button" data-page="${n}" aria-label="${esc(t("library.page.go", { n }))}"${n === cur ? ' aria-current="page"' : ""}>${num(n)}</button>`);
    });
    const from = (cur - 1) * PAGE + 1, to = Math.min(this.total, cur * PAGE);
    box.innerHTML =
      `<button class="inl lib-pg-step" type="button" data-page-prev aria-label="${esc(t("library.page.prev"))}" data-tip="${esc(withKey(t("library.page.prev"), "Shift+N"))}"${cur <= 1 ? " disabled" : ""}>‹ <span class="lib-pg-w">${th("library.page.prevShort")}</span></button>` +
      `<span class="lib-pg-list">${list.join("")}</span>` +
      `<button class="inl lib-pg-step" type="button" data-page-next aria-label="${esc(t("library.page.next"))}" data-tip="${esc(withKey(t("library.page.next"), "n"))}"${cur >= last ? " disabled" : ""}><span class="lib-pg-w">${th("library.page.nextShort")}</span> ›</button>` +
      `<span class="faint num lib-pg-n">${th("library.page.range", { from: num(from), to: num(to), total: num(this.total) })}</span>`;
  }
  // what a row needs besides itself: the player filter (whose side is bold, whose marks count), the queue, and the
  // ticked games
  ctx() {
    return { player: this.f.player.toLowerCase(), queue: this.queue, sel: this.sel, here: analysing() };
  }

  headHTML() {
    const [key, desc] = [this.f.sort.replace(/^-/, ""), this.f.sort.startsWith("-")];
    const btn = (c) => {
      const on = c.sort === key;
      const tip = t(on ? "library.sortTipOn" : "library.sortTip", { sort: c.by, next: withKey(t("library.key.sort"), "s"), reverse: withKey(t("library.key.reverse"), "r") });
      return `<button class="th-sort${on ? " on" : ""}" type="button" data-sort="${c.sort}" data-tip="${esc(tip)}">${esc(c.label)}<span class="th-dir" aria-hidden="true">${on ? (desc ? "↓" : "↑") : ""}</span></button>`;
    };
    const cells = COLUMNS.map((c) => {
      const cls = c.cls ? ` class="${c.cls}"` : "";
      const on = c.sort === key || c.elo?.sort === key;
      const aria = on ? ` aria-sort="${desc ? "descending" : "ascending"}"` : "";
      // a side's header: its name and its rating, two sort buttons in one cell
      if (c.elo) return `<th${cls}${aria}>${btn(c)}<span class="th-paren faint" aria-hidden="true"> (</span>${btn(c.elo)}<span class="th-paren faint" aria-hidden="true">)</span></th>`;
      return `<th${cls}${aria}>${btn(c)}</th>`;
    });
    const pick = `<th class="c-pick"><span class="lib-pick"><input type="checkbox" data-tick-page aria-label="${esc(t("library.tickPage"))}" data-tip="${esc(withKey(t("library.tickPage"), "b"))}"><span class="lib-star-gap" aria-hidden="true"></span></span></th>`;
    return `<thead><tr>${pick}${cells.join("")}</tr></thead>`;
  }

  // ── the words search: at the head of the games, beside Import ──
  search() {
    const box = el("label", "top-q lib-q");
    const q = el("input", "field");
    q.type = "search";
    q.placeholder = t("library.search");
    q.setAttribute("aria-label", t("library.key.search"));
    q.autocomplete = "off";
    q.spellcheck = false;
    q.value = this.f.q;
    q.dataset.q = "";
    box.dataset.tip = withKey(t("library.searchTip"), "/");
    box.append(q, el("kbd", null, "/"));
    box.classList.toggle("on", !!this.f.q);
    box.hidden = true;  // until the library has games
    this.$("[data-qhost]").replaceChildren(box);
    this.q = q;
    this.qBox = box;
    this.qTimer = 0;
    const signal = this.ac.signal;
    q.addEventListener("input", () => {
      clearTimeout(this.qTimer);
      box.classList.toggle("on", !!q.value.trim());
      this.qTimer = setTimeout(() => this.setFilter("q", q.value.trim(), { typing: true }), 250);
    }, { signal });
    q.addEventListener("keydown", (e) => {
      if (e.key === "Escape" || e.key === "Enter") q.blur();
    }, { signal });
  }

  // ── your games or the others': tabs above the filters, with their counts ──
  owners(facets) {
    const box = this.$("[data-owners]"), list = facets.owner || [];
    const n = (v) => list.find((x) => x.value === v)?.count || 0;
    const counts = { "": n("mine") + n("others"), mine: n("mine"), others: n("others") };
    box.innerHTML = OWNERS.map((o) => {
      const name = o || "all", on = this.f.owner === o;
      return `<button class="lib-own lib-own-${name}${on ? " on" : ""}" type="button" aria-pressed="${on}" data-owner="${o}" data-tip="${esc(withKey(t(`library.owner.${name}Tip`), "y"))}">` +
        `${th(`library.owner.${name}`)} <span class="num faint">${num(counts[o])}</span></button>`;
    }).join("");
  }
  // who you are, beside the tabs: the names that make a game yours (Settings)
  names() {
    const list = S.settings.names || [];
    const p = this.$("[data-names]");
    p.innerHTML = list.length
      ? `${th("library.names", { names: list.join(", ") })} <a class="inl" href="#/settings">${th("library.namesChange")}</a>`
      : `${th("library.namesNone")} <a class="inl add" href="#/settings">${th("library.namesAdd")}</a>`;
  }

  // ── the filters, each a label over its control, in two rows: the game itself (who played, the opening, the result,
  //    the speed, when), then the library's own (where it came from, its analysis, its labels, favourites) ──
  buildFilters() {
    const box = this.$("[data-filters]");
    this.dd = {};
    this.opts = {};
    let row = null;
    const newRow = (name) => {
      row = el("div", "lib-frow");
      row.setAttribute("role", "group");
      row.setAttribute("aria-label", name);
      box.appendChild(row);
    };
    const slot = (label, control, cls = "") => {
      const f = el("div", ("lib-f " + cls).trim());
      const l = el(control.id ? "label" : "span", "label faint lib-f-l", label);
      if (control.id) l.htmlFor = control.id;
      f.append(l, control);
      row.appendChild(f);
      return f;
    };
    const dd = (name, label, any, tip, k) => {
      this.opts[name] = [{ value: "", text: any }];
      const d = dropdown(this.opts[name], this.f[name], { name: label, cls: "lib-dd" });
      d.dataset.filter = name;
      if (tip) d.dataset.tip = k ? withKey(tip, k) : tip;
      d.addEventListener("change", () => this.setFilter(name, d.value));
      this.dd[name] = d;
      slot(label, d);
    };
    const field = (name, label, placeholder, tip, k) => {
      const input = el("input", "field lib-in");
      input.id = "lib-" + name;
      input.type = "search";
      input.placeholder = placeholder;
      input.value = this.f[name];
      input.dataset.filter = name;
      // the tip on the label, not the field: under the field, it would cover the suggestions
      slot(label, input, "lib-f-" + name).querySelector(".lib-f-l").dataset.tip = withKey(tip, k);
      return input;
    };


    // the game: the player (either side), the opening, the result, the speed, the dates
    newRow(t("library.filterGame"));
    const pl = field("player", t("library.filter.player"), t("library.playerPlaceholder"), t("library.playerTip"), "p");
    this.player = combobox(pl, { suggest: (q) => this.suggest("player", q), pick: (v) => this.setFilter("player", v), first: true });
    const op = field("opening", t("library.filter.opening"), t("library.openingPlaceholder"), t("library.openingTip"), "o");
    this.opening = combobox(op, { suggest: (q) => this.suggest("opening", q), pick: (v) => this.setFilter("opening", v) });
    dd("result", t("library.filter.result"), t("library.any"));
    dd("speed", t("library.filter.speed"), t("library.any"));
    // the date: one range over the months the library spans, its ends open (no limit)
    this.dateSlider = rangeSlider({ kind: "date", min: nowMonth(), max: nowMonth(), lo: this.f.from || null, hi: this.f.to || null, label: t("library.filter.date"), typed: true, openEnds: true });
    this.dateSlider.set(this.f.from || null, this.f.to || null);  // (the options' lo and hi aren't taken at construction)
    this.dateSlider.addEventListener("change", () => {
      const { lo, hi } = this.dateSlider.value;
      this.setDates(lo || "", hi || "");
    });
    slot(t("library.filter.date"), this.dateSlider, "lib-f-date");

    // the library's own: where a game came from, its analysis and labels, favourites; Clear filters at the end
    newRow(t("library.filterLibrary"));
    dd("source", t("library.filter.source"), t("library.any"));
    dd("analysed", t("library.filter.analysed"), t("library.any"), t("library.analysedTip"));
    dd("label", t("library.filter.label"), t("library.any"), t("library.labelTip"));
    // favourites: a box, with how many there are
    const fav = el("label", "check lib-fav");
    fav.dataset.tip = withKey(t("library.favTip"), "v");
    fav.innerHTML = `<input type="checkbox" data-fav-filter> <span class="lib-fav-s" aria-hidden="true">★</span> <span class="num faint" data-fav-n></span>`;
    fav.querySelector("input").setAttribute("aria-label", t("library.filter.favourite"));
    slot(t("library.filter.favourite"), fav, "lib-f-fav");
    const end = el("div", "lib-f lib-f-end");
    end.innerHTML = `<button class="inl" type="button" data-clear data-tip="${esc(withKey(t("library.clear"), "c"))}">${th("library.clear")}</button>`;
    row.appendChild(end);
  }

  // what the Player and Opening fields offer as you type: the library's players (yours marked, engines too) and
  // openings (with nothing typed, the main families)
  async suggest(field, q) {
    const list = await api(`/api/library/suggest?field=${field}&q=${encodeURIComponent(q)}`);
    if (field === "player") {
      return list.map((x) => ({
        value: x.value, text: x.value, cls: x.bot ? "mi-bot" : "",
        note: [x.mine ? t("library.you") : x.bot ? t("library.bot") : "", num(x.count)].filter(Boolean).join(" · "),
      }));
    }
    return list.map((x) => ({ value: x.value, text: x.value, note: num(x.count) }));
  }

  // the dropdowns' choices from the facets, with their counts as notes (each facet ignores its own filter, so the
  // others stay on offer)
  fillFilters(facets) {
    const count = (list, v) => list?.find((x) => x.value === v)?.count;
    const note = (n) => (n == null ? "" : num(n));
    const set = (name, list) => {
      const o = this.opts[name];
      o.splice(1, o.length - 1, ...list);
      this.dd[name].value = this.f[name];
      this.dd[name].classList.toggle("on", !!this.f[name]);
    };
    this.owners(facets);
    for (const [name, c] of [["player", this.player], ["opening", this.opening]]) {
      const input = this.$(`#lib-${name}`);
      if (document.activeElement !== input) c.set(this.f[name]);
      input.classList.toggle("on", !!this.f[name]);
    }
    this.qBox.classList.toggle("on", !!this.f.q);
    const res = facets.result || [];
    set("result", this.f.player
      ? [{ value: "win", text: t("library.won") }, { value: "loss", text: t("library.lost") }, { value: "draw", text: t("library.drawn"), note: note(count(res, "1/2-1/2")) }]
      : [{ value: "1-0", text: t("library.whiteWon"), note: note(count(res, "1-0")) }, { value: "0-1", text: t("library.blackWon"), note: note(count(res, "0-1")) }, { value: "draw", text: t("library.drawn"), note: note(count(res, "1/2-1/2")) }]);
    const speeds = facets.speed || [];
    set("speed", SPEEDS.filter((s) => count(speeds, s) || this.f.speed === s).map((s) => ({ value: s, text: speedLabel(s), note: note(count(speeds, s)) })));
    const src = facets.source || [];
    set("source", Object.keys(SOURCES).filter((s) => count(src, s) || this.f.source === s).map((s) => ({ value: s, text: SOURCES[s], note: note(count(src, s)) })));
    const an = facets.analysed || [];
    set("analysed", ["yes", "no"].map((v) => ({ value: v, text: t("library.analysed." + v), note: note(count(an, v) || 0) })));
    const lab = facets.label || [];
    set("label", MARKS.map((id) => ({ value: id, text: labelOf(id).word, note: note(count(lab, id) || 0), cls: "mi-lab mi-lab-" + id })));
    const favBox = this.$("[data-fav-filter]"), favN = count(facets.favourite, "yes");
    favBox.checked = !!this.f.favourite;
    favBox.closest(".lib-fav").classList.toggle("on", !!this.f.favourite);
    this.$("[data-fav-n]").textContent = favN == null ? "" : num(favN);
    this.$(".lib-f-end").hidden = !FILTERS.some((k) => k !== "owner" && this.f[k]);
  }

  // ── changing the filters: the address first (so back/forward and reload keep them), then the table ──
  setFilter(name, value, { typing = false } = {}) {
    if (this.f[name] === value) return;
    this.f[name] = value;
    this.page = 1;
    if (name === "player" && !value) {
      // won and lost only mean something for a player
      if (this.f.result === "win" || this.f.result === "loss") this.f.result = "";
    }
    if (name === "player" && value && /^(1-0|0-1)$/.test(this.f.result)) this.f.result = "";
    this.clearSel();
    this.address(typing);
    this.reload();
  }
  // every filter but the tab (your games or the others')
  clear() {
    for (const k of FILTERS) if (k !== "owner") this.f[k] = "";
    this.page = 1;
    this.q.value = "";
    this.player.set("");
    this.opening.set("");
    this.dateSlider?.set(null, null);
    this.clearSel();
    this.address(false);
    this.reload();
  }
  sortBy(col) {
    const c = SORTS.find((x) => x.sort === col);
    if (!c) return;
    const cur = this.f.sort.replace(/^-/, "");
    this.f.sort = cur === col ? (this.f.sort.startsWith("-") ? col : "-" + col) : c.first;
    this.page = 1;
    this.address(false);
    this.reload();
  }
  nextOwner() {
    this.setFilter("owner", OWNERS[(OWNERS.indexOf(this.f.owner) + 1) % OWNERS.length]);
  }
  nextSort() {
    const i = SORTS.findIndex((c) => c.sort === this.f.sort.replace(/^-/, ""));
    this.sortBy(SORTS[(i + 1) % SORTS.length].sort);
  }
  reverse() {
    this.f.sort = this.f.sort.startsWith("-") ? this.f.sort.slice(1) : "-" + this.f.sort;
    this.page = 1;
    this.address(false);
    this.reload();
  }
  address(replace) {
    const qs = addrQuery(this.f, this.page);
    app.setArgs(qs ? [qs] : [], { replace });
  }

  // the date slider's ends (from, to): both filters set at once, one reload, page 1 (a filter change, so a history
  // entry as any filter's is). Only a released thumb or a typed date gets here, never every step of a drag.
  setDates(lo, hi) {
    if (this.f.from === lo && this.f.to === hi) return;
    this.f.from = lo;
    this.f.to = hi;
    this.page = 1;
    this.clearSel();
    this.address(false);
    this.reload();
  }
  // the slider's domain: from the month of the oldest game to this month, asked once (the oldest first, sort=date)
  async dateDomain() {
    let oldest = "";
    try {
      const j = await api("/api/library?sort=date&limit=1");
      oldest = j.rows?.[0]?.date || "";
    } catch {
      return;  /* the domain stays this month alone */
    }
    if (this.ac.signal.aborted || !this.dateSlider) return;
    const m = /^(\d{4})[.\-/](\d{1,2})/.exec(String(oldest));
    this.dateSlider.setDomain(m ? +m[1] * 12 + (+m[2] - 1) : nowMonth(), nowMonth());
  }

  // ── the row cursor: j/k move it, Enter opens its game ──
  cursor(i, scroll = true) {
    const trs = this.root.querySelectorAll(".lib-table tbody tr");
    trs[this.at]?.classList.remove("cur");
    trs[this.at]?.removeAttribute("aria-selected");
    this.at = Math.max(-1, Math.min(i, this.rows.length - 1));
    const tr = trs[this.at];
    if (!tr) return;
    tr.classList.add("cur");
    tr.setAttribute("aria-selected", "true");
    if (scroll) tr.scrollIntoView({ block: "nearest", behavior: motion() === "off" ? "instant" : "smooth" });
  }
  async step(d) {
    if (!this.rows.length) return;
    if (this.at < 0) return this.cursor(0);
    const next = this.at + d;
    // over the page's edge: the next page's first row, or the previous page's last
    if (next >= this.rows.length && this.page < lastPage(this.total)) return this.goPage(this.page + 1, { at: "first" });
    if (next < 0 && this.page > 1) return this.goPage(this.page - 1, { at: "last" });
    this.cursor(next);
  }
  open(i = this.at) {
    const r = this.rows[i];
    if (r) app.go("analyse", r.id);
  }

  // ── events: one delegated listener per kind on the view ──
  // The view's root outlives this library (the next view draws into it), so every listener goes with this.ac.
  bind() {
    const root = this.root, signal = this.ac.signal;
    root.addEventListener("click", (e) => {
      const t = e.target;
      if (t.matches("[data-tick]")) return this.tick(+t.closest("tr").dataset.i, t.checked, e.shiftKey);
      if (t.matches("[data-tick-page]")) return this.tickPage(t.checked);
      if (t.closest("[data-star]")) return this.star(+t.closest("tr").dataset.i);
      if (t.closest("[data-sel-all]")) return this.selectAll();
      if (t.closest("[data-sel-analyse]")) return this.analyseSelected();
      if (t.closest("[data-sel-fav]")) return this.favourite(true);
      if (t.closest("[data-sel-unfav]")) return this.favourite(false);
      if (t.closest("[data-sel-del]")) return this.deleteSel();
      if (t.closest("[data-sel-clear]")) return this.clearSel();
      if (t.closest("[data-owner]")) return this.setFilter("owner", t.closest("[data-owner]").dataset.owner);
      if (t.closest("[data-sort]")) return this.sortBy(t.closest("[data-sort]").dataset.sort);
      if (t.closest("[data-clear]")) return this.clear();
      if (t.closest("[data-page]")) return this.goPage(+t.closest("[data-page]").dataset.page);
      if (t.closest("[data-page-prev]")) return this.goPage(this.page - 1);
      if (t.closest("[data-page-next]")) return this.goPage(this.page + 1);
      if (t.closest("[data-cancel-queue]")) return this.cancelQueue();
      if (t.closest("[data-paste]")) return pastePGN(this);
      if (t.closest("[data-choose]")) return this.$("[data-files]").click();
      const tr = t.closest(".lib-table tbody tr");
      if (tr && !t.closest("a, .c-pick")) this.open(+tr.dataset.i);
    }, { signal });
    // Ctrl/⌘+A: every game matching (the keys' registry leaves Ctrl alone; a field keeps its own)
    addEventListener("keydown", (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "a" || e.defaultPrevented) return;
      if (e.target.closest?.("input:not([type=checkbox]), textarea, select, [contenteditable]") || document.querySelector("dialog[open]")) return;
      if (this.$("[data-lib]").hidden) return;
      e.preventDefault();
      this.selectAll();
    }, { signal });
    root.addEventListener("change", (e) => {
      if (e.target.matches("[data-fav-filter]")) this.setFilter("favourite", e.target.checked ? "yes" : "");
      if (e.target.matches("[data-files]")) {
        importFiles(this, [...e.target.files]);
        e.target.value = "";
      }
    }, { signal });
    const imp = this.$("[data-import]");
    menuButton(imp, [
      { value: "pgn", text: t("library.pastePGN"), note: t("library.pastePGNNote") },
      { value: "fen", text: t("library.pasteFEN"), note: t("library.pasteFENNote") },
      { value: "files", text: t("library.choose"), note: ".pgn" },
    ], (v) => {
      if (v === "pgn") pastePGN(this);
      else if (v === "fen") pasteFEN();
      else this.$("[data-files]").click();
    });
  }

  // ── drop .pgn files anywhere on the page: a dashed teal outline while something is dragged over ──
  dropZone() {
    const veil = el("div", "lib-drop");
    veil.innerHTML = `<p><span class="label">${th("library.drop")}</span><span class="faint">${th("library.dropNote")}</span></p>`;
    veil.setAttribute("aria-hidden", "true");
    document.body.appendChild(veil);
    let depth = 0;
    const files = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
    const on = {
      dragenter: (e) => { if (!files(e)) return; e.preventDefault(); depth++; veil.classList.add("on"); },
      dragover: (e) => { if (!files(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; },
      dragleave: (e) => { if (!files(e)) return; depth = Math.max(0, depth - 1); if (!depth) veil.classList.remove("on"); },
      drop: (e) => {
        if (!files(e)) return;
        e.preventDefault();
        depth = 0;
        veil.classList.remove("on");
        const list = [...e.dataTransfer.files];
        const pgn = list.filter((f) => /\.pgn$/i.test(f.name));
        if (!pgn.length) return toast(t(list.length ? "library.onlyPGN" : "library.nothingThere"));
        importFiles(this, pgn);
      },
    };
    for (const [k, fn] of Object.entries(on)) addEventListener(k, fn, { signal: this.ac.signal });
    this.ac.signal.addEventListener("abort", () => veil.remove());
  }

  // ── analysis: Analyse all selected, the queue's line, and the rows it changes ──
  // Analyse all selected: the ticked games that have no analysis, in the table's order, to the back of the queue (the
  // filters and the sort go with the ids, for the order). At most MAX_ANALYSE ticked games, analysed or not: more
  // only says so. Without an engine (409) the install dialog opens, and once it's ready it asks again, once.
  async analyseSelected(again = false, ids = [...this.sel]) {
    if (!ids.length) return;
    if (ids.length > MAX_ANALYSE) return toast(t("library.sel.analyseMax", { max: MAX_ANALYSE }));
    const body = { ids };
    for (const k of FILTERS) if (this.f[k]) body[k] = this.f[k];
    body.sort = this.f.sort;
    try {
      const res = await api("/api/analyse-all", { method: "POST", body });
      if (this.ac.signal.aborted) return;
      toast(res.queued ? t("library.queue.queued", { n: res.queued, count: num(res.queued) }) : t("library.sel.analyseNone"));
      this.loadQueue();
    } catch (err) {
      if (this.ac.signal.aborted) return;
      if (err.status === 409 && !again) {
        if (await ensureEngine("analyse")) this.analyseSelected(true, ids);
        return;
      }
      toast(err.message);
    }
  }
  async cancelQueue() {
    if (!this.queue.running && !this.queue.queued) return;
    try {
      await api("/api/analysis/queue", { method: "DELETE" });
      toast(t("library.queue.cancelled"));
    } catch (err) {
      toast(err.message);
    }
  }

  // the socket: the queue's every change (and its running job's progress); a game analysed on its own (Analyse);
  // after a reconnect, the queue as it is now
  listen() {
    const offs = [
      socket.on("queue", (m) => this.onQueue(m)),
      socket.on("analysis", (m) => { if (m.state === "done") this.later("rows", () => this.again(), 500); }),
      socket.on("open", () => this.loadQueue()),
    ];
    this.ac.signal.addEventListener("abort", () => offs.forEach((off) => off()));
    this.loadQueue();
  }
  later(name, fn, ms) {
    clearTimeout(this.timers[name]);
    this.timers[name] = setTimeout(fn, ms);
  }
  async loadQueue() {
    const seq = ++this.queueSeq;
    let st;
    try {
      st = await api("/api/analysis/queue");
    } catch {
      return;
    }
    if (seq !== this.queueSeq || this.ac.signal.aborted) return;
    const was = this.queue;
    this.queue = { running: st.running, queued: st.queued.length, ids: new Set(st.queued), auto: st.auto, left: st.left || 0, eta: st.eta || 0 };
    this.queueChanged(was, true);
  }
  onQueue(m) {
    const was = this.queue;
    this.queue = { running: m.running, queued: m.queuedCount, ids: was.ids, auto: m.auto, left: m.left || 0, eta: m.eta || 0 };
    // which games wait isn't in the message: ask when the queue's shape changes
    if (queueShape(this.queue) !== queueShape(was)) this.later("queue", () => this.loadQueue(), 300);
    this.queueChanged(was, false);
  }
  queueChanged(was, ids) {
    const now = this.queue, before = was.running?.id, after = now.running?.id;
    // a game that stopped running is done (or cancelled): fetch the rows again for its accuracy
    if (before && before !== after) this.later("rows", () => this.again(), 500);
    if (ids || before !== after) this.redrawCells(); else if (after) this.drawProgress();
    this.drawQueue();
  }
  // every row's Accuracy cell again (running, queued, or neither)
  redrawCells() {
    const ctx = this.ctx();
    this.root.querySelectorAll(".lib-table tbody tr").forEach((tr) => {
      const r = this.rows[+tr.dataset.i];
      if (!r) return;
      const html = accHTML(r, ctx, sidesOf(r, ctx));
      const td = tr.querySelector(".c-acc");
      if (td && td.outerHTML !== html) td.outerHTML = html;
    });
  }
  // the running game's progress: its cell's bar and number, and the queue's line
  drawProgress() {
    const run = this.queue.running;
    if (!run) return;
    const pct = run.plies ? Math.round((100 * run.ply) / run.plies) : 0;
    const tr = this.root.querySelector(`.lib-table tbody tr[data-id="${CSS.escape(run.id)}"]`);
    tr?.querySelector(".acc-bar i")?.style.setProperty("width", pct + "%");
    const n = tr?.querySelector(".acc-run .num");
    if (n) n.textContent = t("library.acc.pct", { pct });
    const run_ = tr?.querySelector(".acc-run");
    if (run_) run_.dataset.tip = t("library.acc.runningTip", { ply: run.ply, plies: run.plies });
  }
  // the line under the filters: what's being analysed (and how far it's got), how many wait and about how long the
  // whole queue takes, and Cancel; with nothing to do, how many of the games here are analysed. The progress and the
  // time have elements of their own, which the socket's messages (4 a second) change without drawing the line again.
  drawQueue() {
    const p = this.$("[data-queue]"), q = this.queue, run = q.running;
    // the analysed facet leaves out its own filter: with that filter set, the table's total is the one that counts
    const an = this.facets.analysed || [], fa = this.f.analysed;
    const yes = fa ? (fa === "yes" ? this.total : 0) : an.find((x) => x.value === "yes")?.count || 0;
    const no = fa ? (fa === "no" ? this.total : 0) : an.find((x) => x.value === "no")?.count || 0;
    const eta = q.eta > 0;
    const shape = run ? `run ${run.id} ${q.auto} ${q.queued} ${eta}` : q.queued ? `wait ${q.queued} ${eta}` : `idle ${yes} ${no} ${S.settings.autoAnalyse}`;
    if (p.dataset.shape === shape) {
      if (run) this.queueProgress(p, run);
      this.queueEta(p);
      return;
    }
    p.dataset.shape = shape;
    p.classList.toggle("on", !!(run || q.queued));
    const left = eta ? `<span class="faint lib-q-eta"></span>` : "";
    const cancel = `<button class="bk" type="button" data-cancel-queue data-tip="${esc(withKey(t("library.queue.cancelTip"), "q"))}">${th("library.queue.cancel")}</button>`;
    if (run) {
      const name = this.games.get(run.id);
      if (!name) this.nameOf(run.id);
      const game = { html: `<a class="lib-q-game" href="#/analyse/${encodeURIComponent(run.id)}">${esc(name || t("library.queue.aGame"))}</a>` };
      p.innerHTML = `<span class="lib-q-what">${th(q.auto ? "library.queue.auto" : "library.queue.running", { game })}</span>` +
        `<span class="lib-q-bar" aria-hidden="true"><i></i></span><span class="num faint lib-q-n"></span>` +
        (q.queued ? `<span class="faint">${th("library.queue.more", { n: q.queued, count: num(q.queued) })}</span>` : "") + left + cancel;
      this.queueProgress(p, run);
    } else if (q.queued) {
      p.innerHTML = `<span class="lib-q-what">${th("library.queue.waiting", { n: q.queued, count: num(q.queued) })}</span>${left}${cancel}`;
    } else {
      p.innerHTML = `<span class="faint">${th("library.queue.idle", { n: yes + no, done: num(yes), count: num(yes + no) })}</span>` +
        (S.settings.autoAnalyse === false ? `<a class="inl" href="#/settings" data-tip="${esc(withKey(t("app.view.settings"), "7"))}">${th("library.queue.autoOff")}</a>` : "");
    }
  }
  queueProgress(p, run) {
    const pct = run.plies ? Math.min(100, (100 * run.ply) / run.plies) : 0;
    const bar = p.querySelector(".lib-q-bar i"), n = p.querySelector(".lib-q-n");
    if (bar) bar.style.width = pct.toFixed(1) + "%";
    if (n) n.textContent = t("library.queue.progress", { ply: run.ply, plies: run.plies });
    this.queueEta(p);
  }
  // "about 25 min left" (the element is there while the time is known)
  queueEta(p) {
    const e = p.querySelector(".lib-q-eta");
    if (!e || !(this.queue.eta > 0)) return;
    const text = t("library.queue.eta", { time: duration(this.queue.eta) });
    if (e.textContent !== text) e.textContent = text;
  }
  // a running game that isn't in the rows shown: its players, once
  async nameOf(id) {
    if (this.games.has(id)) return;
    this.games.set(id, "");
    try {
      const g = await api(`/api/games/${encodeURIComponent(id)}`);
      if (this.ac.signal.aborted) return;
      this.games.set(id, t("library.queue.game", { white: g.row?.white || "?", black: g.row?.black || "?" }));
      const a = this.$(".lib-q-game");
      if (a && this.queue.running?.id === id) a.textContent = this.games.get(id);
    } catch {
      /* gone: it stays "a game" */
    }
  }


  // ── ticking games: the first column; a shift-click ticks the range from the last one ticked ──
  tick(i, on, shift = false) {
    const r = this.rows[i];
    if (!r) return;
    if (shift && this.anchor >= 0 && this.anchor < this.rows.length) {
      for (let k = Math.min(this.anchor, i); k <= Math.max(this.anchor, i); k++) on ? this.sel.add(this.rows[k].id) : this.sel.delete(this.rows[k].id);
    } else if (on) this.sel.add(r.id);
    else this.sel.delete(r.id);
    this.anchor = i;
    this.selAll = null;
    this.drawTicks();
  }
  tickCursor() {
    const r = this.rows[this.at];
    if (r) this.tick(this.at, !this.sel.has(r.id));
  }
  // the header's box: every row on screen
  tickPage(on) {
    for (const r of this.rows) on ? this.sel.add(r.id) : this.sel.delete(r.id);
    this.selAll = null;
    this.drawTicks();
  }
  // Select all matching: every game the filters match, not only the rows shown (GET /api/library/ids)
  async selectAll() {
    let res;
    try {
      res = await api(`/api/library/ids?${filterQuery(this.f)}`);
    } catch (err) {
      return toast(err.message);
    }
    if (this.ac.signal.aborted) return;
    this.sel = new Set(res.ids || []);
    this.selAll = { size: this.sel.size, synced: res.synced || 0 };
    this.drawTicks();
  }
  clearSel() {
    if (!this.sel.size && this.anchor < 0) return;
    this.sel.clear();
    this.anchor = -1;
    this.selAll = null;
    this.drawTicks();
  }
  // the rows' boxes, the header's, and the bar over the table
  drawTicks() {
    if (this.ac.signal.aborted) return;
    let on = 0;
    this.root.querySelectorAll(".lib-table tbody tr").forEach((tr) => {
      const ticked = this.sel.has(tr.dataset.id), box = tr.querySelector("[data-tick]");
      if (box) box.checked = ticked;
      tr.classList.toggle("sel", ticked);
      if (ticked) on++;
    });
    const all = this.root.querySelector("[data-tick-page]");
    if (all) {
      all.checked = !!this.rows.length && on === this.rows.length;
      all.indeterminate = on > 0 && on < this.rows.length;
    }
    this.drawSel();
  }
  // "12 selected · Select all 4,212 matching · Analyse · ★ Favourite · ☆ Unfavourite · Clear · − Delete" (Delete
  // last, as every red action is)
  drawSel() {
    const bar = this.$("[data-sel]"), n = this.sel.size;
    bar.hidden = !n;
    if (!n) return void (bar.dataset.shape = "");
    const shape = `${n} ${this.total}`;  // (n says too many to analyse, too)
    if (bar.dataset.shape === shape) return;
    bar.dataset.shape = shape;
    bar.innerHTML = `<span class="lib-sel-n num">${th("library.sel.count", { n, count: num(n) })}</span>` +
      (this.total > n ? `<button class="inl add" type="button" data-sel-all data-tip="${esc(withKey(t("library.sel.allTip"), "*"))}">${th("library.sel.all", { n: this.total, count: num(this.total) })}</button>` : "") +
      `<span class="lib-sel-do">${this.analyseButton(n)}` +
      `<button class="inl" type="button" data-sel-fav data-tip="${esc(withKey(t("library.sel.favTip"), "f"))}">${th("library.sel.fav")}</button>` +
      `<button class="inl" type="button" data-sel-unfav data-tip="${esc(withKey(t("library.sel.unfavTip"), "u"))}">${th("library.sel.unfav")}</button>` +
      `<button class="inl" type="button" data-sel-clear data-tip="${esc(withKey(t("library.sel.clearTip"), "Escape"))}">${th("library.sel.clear")}</button>` +
      `<button class="do stop" type="button" data-sel-del data-tip="${esc(withKey(t("library.sel.deleteTip"), "Delete"))}">${th("library.sel.delete")}</button></span>`;
  }

  // Analyse all selected: unavailable (aria-disabled, so its tip still shows, and a click only says why) over MAX_ANALYSE
  analyseButton(n) {
    const over = n > MAX_ANALYSE, max = MAX_ANALYSE;
    return `<button class="inl${over ? " off" : ""}" type="button" data-sel-analyse${over ? ` aria-disabled="true"` : ""} ` +
      `data-tip="${esc(withKey(over ? t("library.sel.analyseMax", { max }) : t("library.sel.analyseTip", { max }), "a"))}">${th("library.sel.analyse")}</button>`;
  }

  // ── favourites: the ticked games (or one, its star) ──
  async favourite(on, ids = [...this.sel], words = true) {
    if (!ids.length) return false;
    try {
      await api("/api/games/favourite", { method: "POST", body: { ids, favourite: on } });
    } catch (err) {
      toast(err.message);
      return false;
    }
    if (this.ac.signal.aborted) return false;
    for (const id of ids) { const r = this.known.get(id); if (r) r.favourite = on; }
    if (words) toast(t(on ? "library.sel.faved" : "library.sel.unfaved", { n: ids.length, count: num(ids.length) }));
    this.again();
    return true;
  }
  // f: the ticked games, else the one under the cursor; favourites unless every one is already
  favKey() {
    if (!this.sel.size) return this.star(this.at);
    const ids = [...this.sel];
    this.favourite(!ids.every((id) => this.known.get(id)?.favourite), ids);
  }
  // a row's star: that one game, at once (the server's answer redraws it, or puts it back on a failure)
  star(i) {
    const r = this.rows[i];
    if (!r) return;
    const on = !r.favourite, sel = `.lib-table tbody tr[data-id="${CSS.escape(r.id)}"] [data-star]`;
    const b = this.root.querySelector(sel), hadFocus = b && document.activeElement === b;
    if (b) b.outerHTML = starHTML({ ...r, favourite: on });
    if (hadFocus) this.root.querySelector(sel)?.focus();
    this.favourite(on, [r.id], false).then((ok) => {
      if (this.ac.signal.aborted) return;
      if (ok) return toast(t(on ? "library.fav.added" : "library.fav.removed"));
      const back = this.root.querySelector(sel);  // failed: the error toast is the server's
      if (back) back.outerHTML = starHTML(r);
    });
  }

  // ── deleting the ticked games: asks first, unless every one is synced from an account in Live sync (those stay,
  //    and a toast says how to let them go) ──
  async deleteSel() {
    const ids = [...this.sel];
    if (!ids.length) return;
    const kept = this.keptOf(ids);
    if (kept.exact && kept.n === ids.length) return this.deleteNow(ids);  // nothing would go: the server says whose they are
    const go = ids.length - kept.n;
    const text = kept.n ? t("library.del.textKept", { n: kept.n, count: num(kept.n) }) : t("library.del.text");
    if (!(await ask(t("library.del.title", { n: go, count: num(go) }), text, t("library.del.button"), "do stop"))) return;
    this.deleteNow(ids);
  }
  // how many of ids are synced (protected), and whether that's known for each of them
  keptOf(ids) {
    if (this.selAll && this.selAll.size === ids.length) return { n: this.selAll.synced, exact: true };
    let n = 0, exact = true;
    for (const id of ids) {
      const r = this.known.get(id);
      if (!r) exact = false;
      else if (r.synced) n++;
    }
    return { n, exact };
  }
  async deleteNow(ids) {
    let res;
    try {
      res = await api("/api/games/delete", { method: "POST", body: { ids } });
    } catch (err) {
      return toast(err.message);
    }
    if (this.ac.signal.aborted) return;
    this.clearSel();
    const words = [];
    if (res?.deleted) words.push(t("library.del.done", { n: res.deleted, count: num(res.deleted) }));
    if (res?.kept) {
      words.push(syncedWords(res.accounts || []));
      toast(words.join(" "), { action: [t("library.del.openSync"), () => app.go("explorer")] });
    } else toast(words.join(" ") || t("library.del.done", { n: 0, count: num(0) }));
    this.fresh();
  }

  destroy() {
    clearTimeout(this.qTimer);
    clearTimeout(this.syncTimer);
    for (const k in this.timers) clearTimeout(this.timers[k]);
    this.seq++;
    this.ac.abort();
  }
}


// ── a table row. Every value from a game goes through esc(). ──
// Your games are plain (r-mine); everyone else's are grey. An engine's name is marked Bot (r-bot); your side's name
// carries .you (not bold: nothing in a row is bold but the Accuracy it speaks for). Each name
// is plain; between the two players, each side's score in a solid box: green won, red lost, grey drew.
// your side, as the server says it (row.you: the one rule the filters and sorts use too)
function yourSides(r) {
  return { white: r.you === "white" || r.you === "both", black: r.you === "black" || r.you === "both" };
}
// the sides the Accuracy column speaks for (bold, and whose label marks it counts): the player filter's side when the
// player is in the game, else yours; neither: both sides' marks, nothing bold (as the Label filter counts)
function sidesOf(r, ctx) {
  if (ctx.player) {
    let white = String(r.white || "").toLowerCase() === ctx.player, black = String(r.black || "").toLowerCase() === ctx.player;
    if (white || black) return { white, black, bold: true };
  }
  const y = yourSides(r);
  return y.white || y.black ? { ...y, bold: true } : { white: true, black: true, bold: false };
}
function rowHTML(r, i, ctx) {
  const bot = r.whiteBot || r.blackBot;
  const cls = (r.mine ? "r-mine" : "") + (bot ? " r-bot" : "");
  const yours = yourSides(r);
  // a side's cell: its name, an engine's Bot mark, and its rating (or an engine's level) in brackets, faint. The name
  // gives way (…) before the rating does; White's side is right-aligned against the score, Black's starts after it.
  const player = (name, side, isBot, you, elo, level) => {
    const rate = elo ? String(elo) : level ? t("library.level", { n: level }) : "";
    return `<td class="c-player c-${side[0]}"><span class="pn-cell">` +
      `<span class="pn${you ? " you" : ""}">${esc(name || "?")}</span>` +
      (isBot ? ` <span class="lib-bot">${th("library.bot")}</span>` : "") +
      (rate ? ` <span class="pn-elo num">(${esc(rate)})</span>` : "") + `</span></td>`;
  };
  // the score between the players: White's then Black's, each in a solid box for how that side did
  const sc = scoreBox(r.result);
  const score = `<td class="c-score num" aria-label="${esc(resultText(r.result))}">` +
    (sc ? sc.map(([v, o]) => `<span class="sc sc-${o}" aria-hidden="true">${v}</span>`).join("") : `<span class="faint" aria-hidden="true">–</span>`) + `</td>`;
  const tc = tcText(r.base, r.inc);
  const ticked = ctx.sel.has(r.id), here = ctx.here === r.id;
  const rc = (cls + (ticked ? " sel" : "") + (here ? " r-here" : "")).trim();
  return `<tr data-i="${i}" data-id="${esc(r.id)}"${rc ? ` class="${rc}"` : ""}${here ? ` aria-current="true"` : ""}>` +
    `<td class="c-pick"><span class="lib-pick"><input type="checkbox" data-tick${ticked ? " checked" : ""} aria-label="${esc(t("library.tick"))}" data-tip="${esc(t("library.tickTip"))}">${starHTML(r)}</span></td>` +
    `<td class="num c-date"><a href="#/analyse/${encodeURIComponent(r.id)}" tabindex="-1">${esc(shortDate(r.date))}</a>` +
    (here ? `<span class="lib-here" data-tip="${esc(t("library.inAnalyseTip"))}">${th("library.inAnalyse")}</span>` : "") + `</td>` +
    player(r.white, "white", r.whiteBot, yours.white, r.whiteElo, r.whiteLevel) + score +
    player(r.black, "black", r.blackBot, yours.black, r.blackElo, r.blackLevel) +
    `<td class="c-open">${r.opening ? esc(r.opening) : `<span class="faint">—</span>`}${r.eco ? ` <span class="faint num nw">${esc(r.eco)}</span>` : ""}</td>` +
    `<td class="c-speed">${esc(speedLabel(r.speed))}${tc ? ` <span class="faint num">${esc(tc)}</span>` : ""}</td>` +
    `<td class="c-moves num">${movesOf(r.plies)}</td>` +
    accHTML(r, ctx, sidesOf(r, ctx)) + `</tr>`;
}

// ── the Accuracy cell: both sides' accuracy (White's first, as the columns go), the side it speaks for in bold, then
// that side's notable labels as their dots (a count after any but one), which open into their glyphs while the row
// is hovered or under the cursor (labelMark, as the move list's current move); its tooltip has every
// number with one decimal, each side's estimated performance (≈) and labels. Unanalysed: a quiet dash; queued: the
// word; running: a small bar and how far it's got. ──
function accHTML(r, ctx, sides) {
  const run = ctx.queue.running;
  if (run && run.id === r.id) {
    const pct = run.plies ? Math.round((100 * run.ply) / run.plies) : 0;
    return `<td class="c-acc"><span class="acc-run" data-tip="${esc(t("library.acc.runningTip", { ply: run.ply, plies: run.plies }))}">` +
      `<span class="acc-bar" aria-hidden="true"><i style="width:${pct}%"></i></span><span class="num">${esc(t("library.acc.pct", { pct }))}</span></span></td>`;
  }
  if (!r.analysed || !r.accuracy) {
    if (ctx.queue.ids.has(r.id)) return `<td class="c-acc"><span class="acc-q faint" data-tip="${esc(t("library.acc.queuedTip"))}">${th("library.acc.queued")}</span></td>`;
    return `<td class="c-acc"><span class="acc-none faint" data-tip="${esc(t(r.unanalysable ? "library.acc.cant" : "library.acc.none"))}">—</span></td>`;
  }
  const a = r.accuracy, c = r.counts || {}, pf = r.perf || {};
  const n = (v) => (v == null ? "–" : num(Math.round(v)));
  const side = (v, on) => `<span class="${on && sides.bold ? "you" : ""}">${n(v)}</span>`;
  // the marks: the labels of the sides it speaks for, added up
  const marks = MARKS.map((id) => {
    const k = (sides.white ? c.white?.[id] || 0 : 0) + (sides.black ? c.black?.[id] || 0 : 0);
    return k ? `<span class="acc-mk">${labelMark(id)}${k > 1 ? `<span class="num">${k}</span>` : ""}</span>` : "";
  }).join("");
  // the tooltip
  const d1 = (v) => (v == null ? "–" : num(Math.round(v * 10) / 10, 1));
  const perf = (v) => (v == null ? "–" : "≈" + v);
  const list = (cs) => MARKS.filter((id) => cs?.[id]).map((id) => t("library.acc.count", { label: labelOf(id).word, n: cs[id] })).join(", ");
  let tip = t("library.acc.tip", { white: d1(a.white), black: d1(a.black), wperf: perf(pf.white), bperf: perf(pf.black) });
  for (const [s, word] of [["white", t("app.white")], ["black", t("app.black")]]) {
    const l = list(c[s]);
    if (l) tip += " " + t("library.acc.tipLabels", { side: word, list: l });
  }
  return `<td class="c-acc"><span class="acc" data-tip="${esc(tip)}"><span class="acc-n num">${side(a.white, sides.white)}<span class="acc-sep" aria-hidden="true">·</span>${side(a.black, sides.black)}</span>` +
    (marks ? `<span class="acc-mks">${marks}</span>` : "") + `</span></td>`;
}

// a row's star: filled when it's a favourite (the glyph says it as well as the colour)
function starHTML(r) {
  const tip = withKey(t(r.favourite ? "library.fav.on" : "library.fav.off"), "f");
  return `<button class="lib-star${r.favourite ? " on" : ""}" type="button" data-star aria-pressed="${!!r.favourite}" aria-label="${esc(tip)}" data-tip="${esc(tip)}">${r.favourite ? "★" : "☆"}</button>`;
}

// ── small words ──
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");

// ── the library's keys (registered once; they act on the library on screen) ──
const on = (fn) => () => lib && fn(lib);
key({ keys: ["x"], label: t("library.key.tick"), group: t("app.view.library"), view: "library", when: () => !!lib && lib.at >= 0, run: on((l) => l.tickCursor()) });
key({ keys: ["*", "Ctrl+A"], label: t("library.key.selectAll"), group: t("app.view.library"), view: "library", run: on((l) => l.selectAll()) });
key({ keys: ["f"], label: t("library.key.fav"), group: t("app.view.library"), view: "library", when: () => !!lib && (lib.sel.size > 0 || lib.at >= 0), run: on((l) => l.favKey()) });
key({ keys: ["Delete"], label: t("library.key.delete"), group: t("app.view.library"), view: "library", when: () => !!lib?.sel.size, run: on((l) => l.deleteSel()) });
key({ keys: ["Escape"], label: t("library.key.clearSel"), group: t("app.view.library"), view: "library", when: () => !!lib?.sel.size, run: on((l) => l.clearSel()) });
const notOnControl = () => !document.activeElement?.closest?.("button, a, input, textarea");
const LIB = t("app.view.library");
key({ keys: ["j"], label: t("library.key.next"), group: LIB, view: "library", run: on((l) => l.step(1)) });
key({ keys: ["k"], label: t("library.key.prev"), group: LIB, view: "library", run: on((l) => l.step(-1)) });
key({ keys: ["Enter"], label: t("library.key.open"), group: LIB, view: "library", when: () => lib && lib.at >= 0 && notOnControl(), run: on((l) => l.open()) });
const focus = (input) => { if (!input.closest("[hidden]")) { input.focus(); input.select(); } };
key({ keys: ["/"], label: t("library.key.search"), group: LIB, view: "library", run: on((l) => focus(l.q)) });
// from any other view, / goes to the Library and its search (a view with its own /, the Explorer, keeps it: ui.js)
key({ keys: ["/"], label: t("library.key.searchAny"), group: t("app.keys.anywhere"), run: () => { app.go("library"); requestAnimationFrame(() => lib && focus(lib.q)); } });
key({ keys: ["p"], label: t("library.key.player"), group: LIB, view: "library", run: on((l) => focus(l.$("#lib-player"))) });
key({ keys: ["o"], label: t("library.key.opening"), group: LIB, view: "library", run: on((l) => focus(l.$("#lib-opening"))) });
key({ keys: ["y"], label: t("library.key.owner"), group: LIB, view: "library", run: on((l) => l.nextOwner()) });
key({ keys: ["c"], label: t("library.clear"), group: LIB, view: "library", run: on((l) => l.clear()) });
key({ keys: ["s"], label: t("library.key.sort"), group: LIB, view: "library", run: on((l) => l.nextSort()) });
key({ keys: ["r"], label: t("library.key.reverse"), group: LIB, view: "library", run: on((l) => l.reverse()) });
key({ keys: ["n"], label: t("library.key.nextPage"), group: LIB, view: "library", run: on((l) => l.goPage(l.page + 1)) });
key({ keys: ["n"], shift: true, label: t("library.key.prevPage"), group: LIB, view: "library", run: on((l) => l.goPage(l.page - 1)) });
key({ keys: ["i"], label: t("library.key.import"), group: LIB, view: "library", run: on((l) => { const b = l.$("[data-import]"); b.focus(); b.click(); }) });
key({ keys: ["a"], label: t("library.key.analyseSelected"), group: LIB, view: "library", when: () => !!lib?.sel.size, run: on((l) => l.analyseSelected()) });
key({ keys: ["q"], label: t("library.key.cancelQueue"), group: LIB, view: "library", when: () => !!(lib && (lib.queue.running || lib.queue.queued)), run: on((l) => l.cancelQueue()) });
key({ keys: ["b"], label: t("library.key.tickPage"), group: LIB, view: "library", run: on((l) => { const box = l.$("[data-tick-page]"); box.checked = !box.checked; l.tickPage(box.checked); }) });
key({ keys: ["u"], label: t("library.key.unfav"), group: LIB, view: "library", when: () => !!lib?.sel.size, run: on((l) => l.favourite(false)) });
key({ keys: ["v"], label: t("library.key.favFilter"), group: LIB, view: "library", run: on((l) => l.setFilter("favourite", l.f.favourite ? "" : "yes")) });
