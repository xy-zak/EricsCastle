// The library: the title page (its summary names the accounts kept in step, a link to the Explorer; the table follows
// the games their syncs bring), and every game in one table with filters, sorting and
// paging. Importing (paste, files, drop) starts here; the work is in import.js. The filters live in the address (#/library/player=Zak&sort=…),
// so reload, back and forward keep them.
//
// The title page fills the window (castle.js castles its pieces as it's scrolled, titleSteps steps from it to the
// games); the games fill the window after it. Top to bottom there: the words search and Import, your games or the
// others' (tabs), the filters in the table's column order (date, player, result, opening, speed, then where a game
// came from), then the table. The top bar's name opens the title page, its Library tab the games. Your games are
// plain; everyone else's are grey; the score sits between the players in solid boxes. Every engine is one player
// (Stockfish), its strength in the rating.
//
// Analysis (M4): the Accuracy column (both sides' accuracy, yours or the player's bold, and the notable labels as
// marks), the Analysed and Label filters, the accuracy sort, Analyse all and the queue's line (live from the
// socket's "queue" messages), and the accuracy chart for your games or a player's (/api/stats/accuracy).
import { S, app } from "../state.js";
import { api, el, esc, motion, toast, ask, dropdown, menuButton, combobox, key, withKey } from "../ui.js";
import { longDate, resultText, tcText, typedDate, ago } from "../words.js";
import { socket } from "../socket.js";
import { ensureEngine } from "../engine.js";
import { label as labelOf, labelMark } from "../analysis/labels.js";
import { AccuracyChart, PHASES } from "../analysis/accuracychart.js";
import { importFiles, pastePGN, pasteFEN } from "./import.js";
import { ENDED, keyOf, syncedWords } from "./players.js";
import { castle, thinRun } from "./castle.js";
import { t, th, num, has } from "../i18n/i18n.js";

const TITLE = "Eric's Castle";
const PAGE = 100;
const LIMIT = 1000;  // the most rows the server sends at once (index.MaxLimit)
const FILTERS = ["q", "owner", "player", "colour", "result", "opening", "speed", "source", "analysed", "label", "favourite", "from", "to"];
const OWNERS = ["", "mine", "others"];
const SPEEDS = ["ultrabullet", "bullet", "blitz", "rapid", "classical", "correspondence", "untimed"];
const SOURCES = { local: t("library.source.local"), import: t("library.source.import"), lichess: "Lichess", chesscom: "Chess.com" };
// the notable labels: the Label filter's choices and the Accuracy column's marks, best to worst
const MARKS = ["brilliant", "great", "inaccuracy", "mistake", "miss", "blunder"];
const CHART_MIN = 3;  // games the accuracy chart needs before it's drawn (fewer: a quiet line says so)
const SYNC_MS = 2000;  // while a sync brings games, the table follows at most this often
const PHASES_KEY = "ericscastle.chartPhases";  // the chart's phase lines, remembered per browser
// the sortable columns, the way each one sorts first (dates newest first, the rest A to Z), and their sort tooltip
const COLUMNS = [
  { sort: "date", label: t("library.col.date"), by: t("library.sortBy.date"), first: "-date" },
  { sort: "white", label: t("app.white"), by: t("library.sortBy.white"), first: "white" },
  { sort: "whiteElo", label: t("library.col.rating"), by: t("library.sortBy.whiteElo"), first: "-whiteElo", cls: "c-elo num" },
  { sort: "result", label: t("library.col.result"), by: t("library.sortBy.result"), first: "result", cls: "c-score" },
  { sort: "black", label: t("app.black"), by: t("library.sortBy.black"), first: "black" },
  { sort: "blackElo", label: t("library.col.rating"), by: t("library.sortBy.blackElo"), first: "-blackElo", cls: "c-elo num" },
  { sort: "opening", label: t("library.col.opening"), by: t("library.sortBy.opening"), first: "opening" },
  { sort: "speed", label: t("library.col.speed"), by: t("library.sortBy.speed"), first: "speed", cls: "c-speed" },
  { sort: "plies", label: t("library.col.moves"), by: t("library.sortBy.moves"), first: "-plies", cls: "c-moves num" },
  { sort: "accuracy", label: t("library.col.accuracy"), by: t("library.sortBy.accuracy"), first: "-accuracy", cls: "c-acc" },
];
// a speed's name: every one of SPEEDS has library.speed.<speed>; anything else as it came
const speedName = (s) => (s && has("library.speed." + s) ? t("library.speed." + s) : cap(s));

let lib = null;  // the library on screen, for the keys (registered once, below)
let started = false, arrival = null;  // the library shown once already; where the next one should open ("top" | "games")
// where the games were left (Library.place()), for coming back from another view: the same filters, rows, cursor and
// scroll. Only while the page lives: a reload starts again from the address.
let place = null;

// the name in the top bar opens the title page; the Library tab opens the games (on the library already: scrolls there)
document.addEventListener("click", (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest?.('.brand, .tab[data-view="library"]');
  if (!a) return;
  const where = a.classList.contains("brand") ? "top" : "games";
  if (lib) {
    e.preventDefault();  // the filters stay; only the place on the page changes
    lib.steps.go(where);
  } else arrival = where;
});

export default {
  title: t("app.view.library"),
  render(root, args) {
    root.innerHTML = `
      <div class="hero-track"><section class="hero">
        <div class="hero-main">
          <div class="hero-head"><div class="castle" aria-hidden="true"></div><h1 class="title" aria-label="${TITLE}"></h1></div>
          <p class="sub">${th("library.sub")}</p>
          <p class="intro" data-summary>&nbsp;</p>
        </div>
      </section><div class="hero-run" aria-hidden="true"></div></div>
      <section class="db" id="games" aria-labelledby="h-games">
      <div class="bar cur lib-bar"><h2 class="sr" id="h-games">${th("library.games")} <span data-count></span></h2><span class="lib-qhost" data-qhost></span>
        <span class="bar-end"><button class="do add" type="button" data-import data-tip="${esc(withKey(t("library.importTip"), "i"))}">${th("library.importButton")}</button></span>
      </div>
      <input type="file" accept=".pgn,application/x-chess-pgn" multiple hidden data-files>
      <section class="pad lib" data-lib hidden>
        <div class="lib-scope">
          <div class="lib-owner" role="group" aria-label="${esc(t("library.owner.label"))}" data-owners></div>
          <p class="lib-names faint" data-names></p>
        </div>
        <div class="lib-filters" data-filters role="group" aria-label="${esc(t("library.filters"))}"></div>
        <section class="lib-chart" data-chart hidden aria-labelledby="lib-chart-h">
          <div class="lib-chart-head"><h3 class="label" id="lib-chart-h" data-chart-title></h3><span class="faint num" data-chart-sum></span></div>
          <div data-chart-host></div>
          <p class="lib-chart-empty faint" data-chart-empty hidden></p>
        </section>
        <div class="lib-act">
          <p class="lib-queue" data-queue role="status" aria-live="polite"></p>
          <button class="do" type="button" data-analyse-all data-tip="${esc(withKey(t("library.analyseAllTip"), "a"))}">${th("library.analyseAll")}</button>
        </div>
        <div class="lib-sel" data-sel role="region" aria-label="${esc(t("library.sel.label"))}" hidden></div>
        <div data-body></div>
        <p class="row lib-more" data-more hidden></p>
      </section>
      <section class="pad empty" data-empty hidden>
        <p class="empty-big">${th("library.empty")}</p>
        <p class="lede">${th("library.emptyText")}</p>
        <p class="row"><button class="do add" type="button" data-paste data-tip="${esc(withKey(t("library.pasteTip"), "i"))}">${th("library.pasteButton")}</button><button class="bk" type="button" data-choose data-tip="${esc(withKey(t("library.chooseTip"), "i"))}">${th("library.choose")}</button><a class="bk" href="#/play" data-tip="${esc(withKey(t("app.view.play"), "4"))}">${th("library.playGame")}</a><a class="bk" href="#/guide" data-tip="${esc(withKey(t("app.view.guide"), "6"))}">${th("library.howItWorks")}</a></p>
      </section>
      </section>`;
    const stopTitle = thinTitle(root.querySelector(".title"), root.querySelector(".hero"), document.getElementById("brand"));
    const stopCastle = castle(root.querySelector(".castle"), root.querySelector(".hero"));
    const steps = titleSteps(root);
    // Back from another view: the bare #/library (the tab, its key, a link) is the library as it was left, its
    // filters put back in the address; the same filters (back from a game) are too. Other filters start afresh.
    let qs = filterQuery(parseFilters(args[0] || ""));
    if (place && !args[0] && place.qs) {
      qs = place.qs;
      app.setArgs([qs], { replace: true });
    }
    const kept = place?.qs === qs && place.rows ? place : null;
    lib = new Library(root, qs, kept);
    lib.steps = steps;
    // where it opens: the title page when the app starts or the name is clicked, else (the Library tab, back from a
    // game, its key) the games, or the place in them it was left at. After app.js's own scroll to the top, hence the
    // frame
    const where = arrival ?? (started ? "games" : "top");
    started = true;
    arrival = null;
    if (where === "games") requestAnimationFrame(() => (kept && kept.y > steps.gamesAt() ? scrollTo({ top: kept.y, behavior: "instant" }) : steps.go("games", true)));
    return () => {
      place = lib.place();
      stopTitle();
      stopCastle();
      steps.stop();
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
  if (!["", "yes", "no"].includes(f.analysed)) f.analysed = "";
  if (f.label && !MARKS.includes(f.label)) f.label = "";
  if (f.favourite !== "yes") f.favourite = "";
  if (!COLUMNS.some((c) => c.sort && f.sort.replace(/^-/, "") === c.sort)) f.sort = "-date";
  return f;
}
function filterQuery(f, { withSort = true } = {}) {
  const p = new URLSearchParams();
  for (const k of FILTERS) if (f[k]) p.set(k, f[k]);
  if (withSort && f.sort !== "-date") p.set("sort", f.sort);
  return p.toString();
}

class Library {
  // kept: the place a library on these filters was left at (place()), to draw again at once
  constructor(root, qs, kept = null) {
    this.root = root;
    this.f = parseFilters(qs);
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
    this.queue = { running: null, queued: 0, ids: new Set(), auto: false };
    this.games = new Map();  // id → "White – Black", for the queue's line
    this.timers = {};        // the debounced reloads: rows, queue, chart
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
    this.makeChart();
    this.listen();
    this.accounts = null;    // the accounts in Live sync (GET /api/players), for the summary
    this.syncs = new Map();  // site/name → its sync's last message, to tell when games arrive
    this.followSyncs();
    if (kept) this.restore(kept);
    else this.refresh();
  }

  // where the games are, for coming back to them: the filters, every row loaded with its total and facets, the
  // summary's answer, the chart's, the cursor's game and the scroll (no rows yet: only the filters)
  place() {
    const qs = filterQuery(this.f);
    if (!this.lastAll) return { qs };
    return { qs, rows: this.rows, total: this.total, facets: this.facets, all: this.lastAll, chart: this.chartRes, cursor: this.rows[this.at]?.id, y: scrollY };
  }
  // back to a place: drawn at once as it was left (so the page can scroll back to it), then fetched fresh with the
  // cursor and the scroll kept (fresh(): the summary, again(): the rows and the chart)
  restore(k) {
    this.all = k.all.total;
    this.summary(k.all);
    this.names();
    this.show({ rows: k.rows, total: k.total, facets: k.facets }, false, { keep: true, cursor: k.cursor });
    if (k.chart) this.drawChart(k.chart);
    this.fresh();
  }

  // ── loading ──
  // refresh(): the summary and the first page again (after an import or on arrival)
  async refresh() {
    if (this.ac.signal.aborted) return;
    const seq = ++this.seq;
    let all, page;
    this.loading++;
    try {
      [all, page] = await Promise.all([api("/api/library?limit=1"), this.fetchPage(0)]);
    } catch (err) {
      if (seq === this.seq) this.failed(err);
      return;
    } finally {
      this.loading--;
    }
    if (seq !== this.seq) return;
    this.all = all.total;
    this.summary(all);
    this.names();
    this.show(page, false);
    this.loadChart();
  }
  fetchPage(offset) {
    const q = filterQuery(this.f);
    return api(`/api/library?${q}${q ? "&" : ""}offset=${offset}&limit=${PAGE}`);
  }
  // reload(): the filters changed, so the first page again (the summary stays)
  async reload() {
    const seq = ++this.seq;
    this.loading++;
    try {
      const page = await this.fetchPage(0);
      if (seq === this.seq) this.show(page, false);
    } catch (err) {
      if (seq === this.seq) this.failed(err);
    } finally {
      this.loading--;
    }
    if (seq === this.seq) this.loadChart();
  }
  // again(): the same rows, fresh (an analysis finished): every row shown so far (in pages of up to 1000, the
  // server's most), the cursor (on the same game) and the scroll kept. It has its own sequence, so it never drops a
  // refresh or a reload; one of those (or More) on its way makes it wait its turn, and one that starts while it
  // loads wins (its answer is dropped).
  async again() {
    if (this.ac.signal.aborted) return;
    if (this.loading || this.loadingMore) return this.later("rows", () => this.again(), 300);
    const seq = this.seq, mine = ++this.againSeq;
    const want = Math.max(PAGE, this.rows.length), cur = this.rows[this.at]?.id;
    const q = filterQuery(this.f), base = `/api/library?${q}${q ? "&" : ""}`;
    let pages;
    try {
      const asks = [];
      for (let off = 0; off < want; off += LIMIT) asks.push(api(`${base}offset=${off}&limit=${Math.min(LIMIT, want - off)}`));
      pages = await Promise.all(asks);
    } catch {
      return; /* the next change tries again */
    }
    if (seq !== this.seq || mine !== this.againSeq || this.ac.signal.aborted) return;
    this.show({ ...pages[0], rows: pages.flatMap((p) => p.rows) }, false, { keep: true, cursor: cur });
    this.loadChart();
  }
  async more() {
    if (this.loadingMore || this.rows.length >= this.total) return;
    this.loadingMore = true;
    const seq = this.seq;
    try {
      const page = await this.fetchPage(this.rows.length);
      if (seq === this.seq) this.show(page, true);
    } catch (err) {
      toast(err.message);
    } finally {
      this.loadingMore = false;
    }
  }
  failed(err) {
    if (this.ac.signal.aborted) return;
    this.$("[data-lib]").hidden = false;
    this.$("[data-body]").replaceChildren(el("p", "lede", err.message));
  }

  // the line under the title: "4,212 games · newest from 28 Nov 2026 · 3 accounts · last sync 2 h ago", the accounts'
  // part a link to the Explorer (all: the library's first row and its total; without it, the last one again, as the
  // accounts change)
  summary(all = this.lastAll) {
    if (!all || this.ac.signal.aborted) return;
    this.lastAll = all;
    const n = all.total, newest = all.rows[0]?.date;
    const parts = [esc(t("library.gameCount", { n, count: num(n) }))];
    if (newest) parts.push(esc(t("library.newest", { date: longDate(newest) })));
    if (this.accounts) {
      const k = this.accounts.length, last = this.accounts.map((p) => p.synced).filter(Boolean).sort().pop();
      const words = !k ? t("library.noAccounts") : [t("library.accountCount", { n: k, count: num(k) }), last ? t("library.lastSync", { when: ago(last) }) : ""].filter(Boolean).join(" · ");
      parts.push(`<a class="lib-sum-sync" href="#/explorer" data-tip="${esc(withKey(t("library.syncTip"), "1"))}">${esc(words)}</a>`);
    }
    const html = parts.join(" · "), p = this.$("[data-summary]");
    if (p.dataset.html !== html) {
      p.innerHTML = html;
      p.dataset.html = html;
    }
  }

  // the accounts' syncs: their games come into the table as they arrive, and the summary follows their ends
  followSyncs() {
    const signal = this.ac.signal;
    const offs = [
      socket.on("sync", (m) => {
        const k = keyOf(m.site, m.name), was = this.syncs.get(k);
        this.syncs.set(k, m);
        const before = was && was.started === m.started && !ENDED.has(was.state) ? was.added || 0 : 0;
        if (ENDED.has(m.state)) {
          if (!was || !ENDED.has(was.state) || was.started !== m.started) { this.gamesChanged(true); this.loadAccounts(); }
        } else if ((m.added || 0) > before) this.gamesChanged(false);
      }),
      socket.on("open", () => this.loadAccounts()),
    ];
    signal.addEventListener("abort", () => offs.forEach((off) => off()));
    // "last sync 2 h ago" stays true while it's on screen
    const tick = setInterval(() => { if (document.visibilityState === "visible") this.summary(); }, 30000);
    signal.addEventListener("abort", () => clearInterval(tick));
    this.loadAccounts();
  }
  async loadAccounts() {
    let res;
    try {
      res = await api("/api/players");
    } catch {
      return;  // the socket's "open" asks again
    }
    if (this.ac.signal.aborted) return;
    this.accounts = res.players || [];
    this.summary();
  }

  // a sync brought games: the summary and the rows shown again, at most every SYNC_MS while it runs, and once at the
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
  // the summary and the same rows, fresh (again(): the cursor and the scroll kept); an empty library: everything
  async fresh() {
    if (!this.all) return this.refresh();
    let all;
    try {
      all = await api("/api/library?limit=1");
    } catch {
      return;  // the next change tries again
    }
    if (this.ac.signal.aborted) return;
    this.all = all.total;
    this.summary(all);
    this.again();
  }

  // ── drawing ──
  show(page, append, { keep = false, cursor } = {}) {
    if (this.ac.signal.aborted) return;  // left the library while this was loading
    const empty = this.all === 0;
    this.$("[data-empty]").hidden = !empty;
    this.$("[data-lib]").hidden = empty;
    this.total = page.total;
    this.rows = append ? this.rows.concat(page.rows) : page.rows;
    for (const r of page.rows) {
      this.games.set(r.id, t("library.queue.game", { white: r.white || "?", black: r.black || "?" }));
      this.known.set(r.id, r);
    }
    if (!append && !keep) this.at = -1;
    if (keep) this.at = cursor ? this.rows.findIndex((r) => r.id === cursor) : -1;
    this.facets = page.facets || {};
    this.qBox.hidden = empty;
    // how many, for a screen reader (the heading's; the page shows the tabs' counts)
    this.$("[data-count]").textContent = FILTERS.some((k) => this.f[k]) ? t("library.countOf", { shown: num(this.total), all: num(this.all) }) : num(this.all);
    this.fillFilters(page.facets || {});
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
    } else if (append && body.querySelector("tbody")) {
      const ctx = this.ctx();
      body.querySelector("tbody").insertAdjacentHTML("beforeend", page.rows.map((r, i) => rowHTML(r, this.rows.length - page.rows.length + i, ctx)).join(""));
    } else {
      const ctx = this.ctx();
      body.innerHTML = `<div class="lib-scroll"><table class="lib-table">${this.headHTML()}<tbody>${this.rows.map((r, i) => rowHTML(r, i, ctx)).join("")}</tbody></table></div>`;
    }
    const more = this.$("[data-more]");
    more.hidden = !this.total;
    more.innerHTML = this.rows.length < this.total
      ? `<button class="bk" type="button" data-more-btn data-tip="${esc(withKey(t("library.moreTip", { page: PAGE }), "n"))}">${th("library.more")}</button><span class="faint num">${th("library.countOf", { shown: num(this.rows.length), all: num(this.total) })}</span>`
      : `<span class="faint num">${th("library.allGames", { n: this.total, count: num(this.total) })}</span>`;
    this.cursor(this.at, !keep);
    this.drawQueue();
    this.drawTicks();
  }
  // what a row needs besides itself: the player filter (whose side is bold, whose marks count), the queue, and the
  // ticked games
  ctx() {
    return { player: this.f.player.toLowerCase(), colour: this.f.colour, queue: this.queue, sel: this.sel };
  }

  headHTML() {
    const [key, desc] = [this.f.sort.replace(/^-/, ""), this.f.sort.startsWith("-")];
    const cells = COLUMNS.map((c) => {
      const cls = c.cls ? ` class="${c.cls}"` : "";
      if (!c.sort) return `<th${cls}>${esc(c.label)}</th>`;
      const on = c.sort === key;
      const aria = on ? ` aria-sort="${desc ? "descending" : "ascending"}"` : "";
      const tip = t(on ? "library.sortTipOn" : "library.sortTip", { sort: c.by });
      return `<th${cls}${aria}><button class="th-sort${on ? " on" : ""}" type="button" data-sort="${c.sort}" data-tip="${esc(tip)}">${esc(c.label)}<span class="th-dir" aria-hidden="true">${on ? (desc ? "↓" : "↑") : ""}</span></button></th>`;
    });
    const pick = `<th class="c-pick"><input type="checkbox" data-tick-page aria-label="${esc(t("library.tickPage"))}" data-tip="${esc(t("library.tickPage"))}"></th>`;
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

  // ── the filters, in the table's column order: each a label over its control ──
  buildFilters() {
    const box = this.$("[data-filters]");
    this.dd = {};
    this.opts = {};
    const slot = (label, control, cls = "") => {
      const f = el("div", ("lib-f " + cls).trim());
      const l = el(control.id ? "label" : "span", "label faint lib-f-l", label);
      if (control.id) l.htmlFor = control.id;
      f.append(l, control);
      box.appendChild(f);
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

    // the date: from and to
    const dates = el("span", "lib-dates");
    for (const [name, label, tip] of [["from", t("library.from"), t("library.fromTip")], ["to", t("library.to"), t("library.toTip")]]) {
      const input = el("input", "field num");
      input.value = this.f[name];
      input.placeholder = t("library.datePlaceholder");
      input.inputMode = "numeric";
      input.autocomplete = "off";
      input.dataset.date = name;
      input.dataset.tip = tip;
      input.setAttribute("aria-label", label);
      dates.appendChild(input);
      if (name === "from") dates.appendChild(el("span", "faint", "–"));
    }
    slot(t("library.filter.date"), dates, "lib-f-date");

    // the player (either side), then which side
    const pl = field("player", t("library.filter.player"), t("library.playerPlaceholder"), t("library.playerTip"), "p");
    this.player = combobox(pl, { suggest: (q) => this.suggest("player", q), pick: (v) => this.setFilter("player", v), first: true });
    dd("colour", t("library.filter.colour"), t("library.eitherColour"), t("library.colourTip"));
    dd("result", t("library.filter.result"), t("library.any"));
    const op = field("opening", t("library.filter.opening"), t("library.openingPlaceholder"), t("library.openingTip"), "o");
    this.opening = combobox(op, { suggest: (q) => this.suggest("opening", q), pick: (v) => this.setFilter("opening", v) });
    dd("speed", t("library.filter.speed"), t("library.any"));
    dd("source", t("library.filter.source"), t("library.any"));
    dd("analysed", t("library.filter.analysed"), t("library.any"), t("library.analysedTip"));
    dd("label", t("library.filter.label"), t("library.any"), t("library.labelTip"));
    // favourites: a box, with how many there are
    const fav = el("label", "check lib-fav");
    fav.dataset.tip = t("library.favTip");
    fav.innerHTML = `<input type="checkbox" data-fav-filter> <span class="lib-fav-s" aria-hidden="true">★</span> <span class="num faint" data-fav-n></span>`;
    fav.querySelector("input").setAttribute("aria-label", t("library.filter.favourite"));
    slot(t("library.filter.favourite"), fav, "lib-f-fav");
    const end = el("div", "lib-f lib-f-end");
    end.innerHTML = `<button class="inl" type="button" data-clear data-tip="${esc(withKey(t("library.clear"), "c"))}">${th("library.clear")}</button>`;
    box.appendChild(end);
  }

  // what the Player and Opening fields offer as you type: the library's players (yours marked, engines too) and
  // openings (with nothing typed, the main families)
  async suggest(field, q) {
    const list = await api(`/api/library/suggest?field=${field}&q=${encodeURIComponent(q)}`);
    if (field === "player") {
      return list.map((x) => ({
        value: x.value, text: x.value, cls: x.mine ? "mi-you" : x.bot ? "mi-bot" : "",
        note: [x.mine ? t("library.you") : x.bot ? t("library.bot") : "", num(x.count)].filter(Boolean).join(" · "),
      }));
    }
    return list.map((x) => ({ value: x.value, text: x.value, note: num(x.count), cls: x.family ? "mi-fam" : "" }));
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
    set("colour", [{ value: "white", text: t("library.asWhite") }, { value: "black", text: t("library.asBlack") }]);
    this.dd.colour.disabled = !this.f.player;
    const res = facets.result || [];
    set("result", this.f.player
      ? [{ value: "win", text: t("library.won") }, { value: "loss", text: t("library.lost") }, { value: "draw", text: t("library.drawn"), note: note(count(res, "1/2-1/2")) }]
      : [{ value: "1-0", text: t("library.whiteWon"), note: note(count(res, "1-0")) }, { value: "0-1", text: t("library.blackWon"), note: note(count(res, "0-1")) }, { value: "draw", text: t("library.drawn"), note: note(count(res, "1/2-1/2")) }]);
    const speeds = facets.speed || [];
    set("speed", SPEEDS.filter((s) => count(speeds, s) || this.f.speed === s).map((s) => ({ value: s, text: speedName(s), note: note(count(speeds, s)) })));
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
    if (name === "player" && !value) {
      // colour, won and lost only mean something for a player
      this.f.colour = "";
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
    this.q.value = "";
    this.player.set("");
    this.opening.set("");
    this.root.querySelectorAll("[data-date]").forEach((i) => (i.value = ""));
    this.clearSel();
    this.address(false);
    this.reload();
  }
  sortBy(col) {
    const c = COLUMNS.find((x) => x.sort === col);
    if (!c) return;
    const cur = this.f.sort.replace(/^-/, "");
    this.f.sort = cur === col ? (this.f.sort.startsWith("-") ? col : "-" + col) : c.first;
    this.address(false);
    this.reload();
  }
  nextOwner() {
    this.setFilter("owner", OWNERS[(OWNERS.indexOf(this.f.owner) + 1) % OWNERS.length]);
  }
  nextSort() {
    const cols = COLUMNS.filter((c) => c.sort), i = cols.findIndex((c) => c.sort === this.f.sort.replace(/^-/, ""));
    this.sortBy(cols[(i + 1) % cols.length].sort);
  }
  reverse() {
    this.f.sort = this.f.sort.startsWith("-") ? this.f.sort.slice(1) : "-" + this.f.sort;
    this.address(false);
    this.reload();
  }
  address(replace) {
    const qs = filterQuery(this.f);
    app.setArgs(qs ? [qs] : [], { replace });
  }

  // a typed date: 2025 / 2025-03 / 2025-03-14 (dots and slashes too). From fills in the start, To the end.
  setDate(input) {
    const name = input.dataset.date, v = typedDate(input.value, name === "to");
    if (v == null) {
      toast(t("library.badDate"));
      input.value = this.f[name];
      return;
    }
    input.value = v;
    this.setFilter(name, v);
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
    if (d > 0 && this.at >= this.rows.length - 1 && this.rows.length < this.total) await this.more();
    this.cursor(this.at < 0 ? 0 : this.at + d);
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
      if (t.closest("[data-sel-fav]")) return this.favourite(true);
      if (t.closest("[data-sel-unfav]")) return this.favourite(false);
      if (t.closest("[data-sel-del]")) return this.deleteSel();
      if (t.closest("[data-sel-clear]")) return this.clearSel();
      if (t.closest("[data-owner]")) return this.setFilter("owner", t.closest("[data-owner]").dataset.owner);
      if (t.closest("[data-sort]")) return this.sortBy(t.closest("[data-sort]").dataset.sort);
      if (t.closest("[data-clear]")) return this.clear();
      if (t.closest("[data-more-btn]")) return this.more();
      if (t.closest("[data-analyse-all]")) return this.analyseAll();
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
      if (e.target.matches("[data-date]")) this.setDate(e.target);
      if (e.target.matches("[data-fav-filter]")) this.setFilter("favourite", e.target.checked ? "yes" : "");
      if (e.target.matches("[data-files]")) {
        importFiles(this, [...e.target.files]);
        e.target.value = "";
      }
    }, { signal });
    root.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.matches("[data-date]")) e.target.blur();  // change fires on blur
      if (e.key === "Escape" && e.target.matches("[data-date]")) e.target.blur();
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

  // ── analysis: Analyse all, the queue's line, and the rows it changes ──
  // Analyse all: every game the filters show that has no analysis, in the table's order, to the back of the queue.
  // Without an engine (409) the install dialog opens, and once it's ready it asks again, once.
  async analyseAll(again = false) {
    const body = {};
    for (const k of FILTERS) if (this.f[k]) body[k] = this.f[k];
    body.sort = this.f.sort;
    try {
      const res = await api("/api/analyse-all", { method: "POST", body });
      if (this.ac.signal.aborted) return;
      toast(res.queued ? t("library.queue.queued", { n: res.queued, count: num(res.queued) }) : t("library.queue.nothing"));
      this.loadQueue();
    } catch (err) {
      if (this.ac.signal.aborted) return;
      if (err.status === 409 && !again) {
        if (await ensureEngine("analyse")) this.analyseAll(true);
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
    let st;
    try {
      st = await api("/api/analysis/queue");
    } catch {
      return;
    }
    if (this.ac.signal.aborted) return;
    const was = this.queue;
    this.queue = { running: st.running, queued: st.queued.length, ids: new Set(st.queued), auto: st.auto };
    this.queueChanged(was, true);
  }
  onQueue(m) {
    const was = this.queue;
    this.queue = { running: m.running, queued: m.queued, ids: was.ids, auto: m.auto };
    // which games wait isn't in the message: ask when the count or the running game changes
    if (m.queued !== was.queued || m.running?.id !== was.running?.id) this.later("queue", () => this.loadQueue(), 300);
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
  // the line under the filters: what's being analysed (and how far it's got), how many wait, and Cancel; with
  // nothing to do, how many of the games here are analysed
  drawQueue() {
    const p = this.$("[data-queue]"), q = this.queue, run = q.running;
    // the analysed facet leaves out its own filter: with that filter set, the table's total is the one that counts
    const an = this.facets.analysed || [], fa = this.f.analysed;
    const yes = fa ? (fa === "yes" ? this.total : 0) : an.find((x) => x.value === "yes")?.count || 0;
    const no = fa ? (fa === "no" ? this.total : 0) : an.find((x) => x.value === "no")?.count || 0;
    const btn = this.$("[data-analyse-all]");
    btn.dataset.tip = withKey(no ? t("library.analyseAllTipN", { n: no, count: num(no) }) : t("library.analyseAllNone"), "a");
    const shape = run ? `run ${run.id} ${q.auto} ${q.queued}` : q.queued ? `wait ${q.queued}` : `idle ${yes} ${no} ${S.settings.autoAnalyse}`;
    if (p.dataset.shape === shape) {
      if (run) this.queueProgress(p, run);
      return;
    }
    p.dataset.shape = shape;
    p.classList.toggle("on", !!(run || q.queued));
    const cancel = `<button class="bk" type="button" data-cancel-queue data-tip="${esc(withKey(t("library.queue.cancelTip"), "q"))}">${th("library.queue.cancel")}</button>`;
    if (run) {
      const name = this.games.get(run.id);
      if (!name) this.nameOf(run.id);
      const game = { html: `<a class="lib-q-game" href="#/analyse/${encodeURIComponent(run.id)}">${esc(name || t("library.queue.aGame"))}</a>` };
      p.innerHTML = `<span class="lib-q-what">${th(q.auto ? "library.queue.auto" : "library.queue.running", { game })}</span>` +
        `<span class="lib-q-bar" aria-hidden="true"><i></i></span><span class="num faint lib-q-n"></span>` +
        (q.queued ? `<span class="faint">${th("library.queue.more", { n: q.queued, count: num(q.queued) })}</span>` : "") + cancel;
      this.queueProgress(p, run);
    } else if (q.queued) {
      p.innerHTML = `<span class="lib-q-what">${th("library.queue.waiting", { n: q.queued, count: num(q.queued) })}</span>${cancel}`;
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

  // ── the accuracy chart: for your games (the tab) or a player's (the filter) ──
  makeChart() {
    let phases = [];
    try { phases = JSON.parse(localStorage.getItem(PHASES_KEY) || "[]"); } catch { /* none remembered */ }
    this.chart = new AccuracyChart(this.$("[data-chart-host]"), {
      phases: Array.isArray(phases) ? phases : [],
      phaseKey: "g",
      onPick: (id) => app.go("analyse", id),
      onPhases: (list) => { try { localStorage.setItem(PHASES_KEY, JSON.stringify(list)); } catch { /* not kept */ } },
    });
    this.ac.signal.addEventListener("abort", () => this.chart.destroy());
    this.chartSeq = 0;
  }
  async loadChart() {
    const box = this.$("[data-chart]"), f = this.f;
    const want = f.owner === "mine" || !!f.player;
    const seq = ++this.chartSeq;
    if (!want) {
      box.hidden = true;
      this.chart.set(null);
      this.chartRes = null;
      return;
    }
    let res;
    try {
      res = await api(`/api/stats/accuracy?${filterQuery(f, { withSort: false })}`);
    } catch {
      return;
    }
    if (seq !== this.chartSeq || this.ac.signal.aborted) return;
    this.drawChart(res);
  }
  // the chart from its answer, which is kept for place()
  drawChart(res) {
    const box = this.$("[data-chart]"), f = this.f;
    this.chartRes = res;
    const pts = res.points || [], n = pts.length;
    box.hidden = !n && !this.total;  // no games at all here: the table's own words say so
    if (box.hidden) return this.chart.set(null);
    this.$("[data-chart-title]").textContent = f.player ? t("library.chart.titlePlayer", { player: f.player }) : t("library.chart.title");
    const avg = n ? pts.reduce((a, p) => a + p.accuracy, 0) / n : 0;
    this.$("[data-chart-sum]").textContent = n ? t("library.chart.sum", { n, count: num(n), avg: num(Math.round(avg * 10) / 10, 1) }) : "";
    const empty = this.$("[data-chart-empty]");
    empty.hidden = n >= CHART_MIN;
    this.$("[data-chart-host]").hidden = n < CHART_MIN;
    if (n < CHART_MIN) {
      empty.textContent = f.player ? t("library.chart.emptyPlayer", { player: f.player, min: CHART_MIN }) : t("library.chart.empty", { min: CHART_MIN });
      this.chart.set(null);
      return;
    }
    this.chart.set(pts.map(chartPoint));
  }
  togglePhases() {
    if (this.$("[data-chart]").hidden) return;
    const all = this.chart.phases().length === PHASES.length;
    this.chart.phases(all ? [] : PHASES);
    try { localStorage.setItem(PHASES_KEY, JSON.stringify(this.chart.phases())); } catch { /* not kept */ }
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
  // "12 selected · Select all 4,212 matching · ★ Favourite · ☆ Unfavourite · Clear · − Delete" (Delete last, as
  // every red action is)
  drawSel() {
    const bar = this.$("[data-sel]"), n = this.sel.size;
    bar.hidden = !n;
    if (!n) return void (bar.dataset.shape = "");
    const shape = `${n} ${this.total}`;
    if (bar.dataset.shape === shape) return;
    bar.dataset.shape = shape;
    bar.innerHTML = `<span class="lib-sel-n num">${th("library.sel.count", { n, count: num(n) })}</span>` +
      (this.total > n ? `<button class="inl add" type="button" data-sel-all data-tip="${esc(withKey(t("library.sel.allTip"), "*"))}">${th("library.sel.all", { n: this.total, count: num(this.total) })}</button>` : "") +
      `<span class="lib-sel-do"><button class="bk" type="button" data-sel-fav data-tip="${esc(withKey(t("library.sel.favTip"), "f"))}">${th("library.sel.fav")}</button>` +
      `<button class="bk" type="button" data-sel-unfav data-tip="${esc(t("library.sel.unfavTip"))}">${th("library.sel.unfav")}</button>` +
      `<button class="bk" type="button" data-sel-clear data-tip="${esc(withKey(t("library.sel.clearTip"), "Escape"))}">${th("library.sel.clear")}</button>` +
      `<button class="do del" type="button" data-sel-del data-tip="${esc(withKey(t("library.sel.deleteTip"), "Delete"))}">${th("library.sel.delete")}</button></span>`;
  }

  // ── favourites: the ticked games (or one, its star) ──
  async favourite(on, ids = [...this.sel], words = true) {
    if (!ids.length) return;
    try {
      await api("/api/games/favourite", { method: "POST", body: { ids, favourite: on } });
    } catch (err) {
      return toast(err.message);
    }
    if (this.ac.signal.aborted) return;
    for (const id of ids) { const r = this.known.get(id); if (r) r.favourite = on; }
    if (words) toast(t(on ? "library.sel.faved" : "library.sel.unfaved", { n: ids.length, count: num(ids.length) }));
    this.again();
  }
  // f: the ticked games, else the one under the cursor; favourites unless every one is already
  favKey() {
    if (!this.sel.size) return this.star(this.at);
    const ids = [...this.sel];
    this.favourite(!ids.every((id) => this.known.get(id)?.favourite), ids);
  }
  // a row's star: that one game, at once (the server's answer redraws it)
  star(i) {
    const r = this.rows[i];
    if (!r) return;
    const on = !r.favourite, b = this.root.querySelector(`.lib-table tbody tr[data-i="${i}"] [data-star]`);
    if (b) b.outerHTML = starHTML({ ...r, favourite: on });
    this.favourite(on, [r.id], false);
    toast(t(on ? "library.fav.added" : "library.fav.removed"));
  }

  // ── deleting the ticked games: asks first, unless every one is synced from an account in Live sync (those stay,
  //    and a toast says how to let them go) ──
  async deleteSel() {
    const ids = [...this.sel];
    if (!ids.length) return;
    const kept = this.keptOf(ids);
    if (kept.exact && kept.n === ids.length) return this.deleteNow(ids);  // nothing would go: the server says whose they are
    const go = ids.length - kept.n;
    const text = t("library.del.text") + (kept.n ? " " + t("library.del.kept", { n: kept.n, count: num(kept.n) }) : "");
    if (!(await ask(t("library.del.title", { n: go, count: num(go) }), text, t("library.del.button"), "do del"))) return;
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
    this.chartSeq++;
    this.ac.abort();
  }
}

// a point on the accuracy chart, in words: the date, the result for that side, who it was against
function chartPoint(p) {
  const won = p.result === (p.side === "white" ? "1-0" : "0-1"), lost = p.result === (p.side === "white" ? "0-1" : "1-0");
  const [y, m] = String(p.date || "").split(".");
  return {
    id: p.id, acc: p.accuracy, perf: p.perf ?? null, phases: p.phases || {},
    date: longDate(p.date), tick: longDate(/^\d\d$/.test(m || "") ? `${y}.${m}` : y),
    head: p.result === "1/2-1/2" ? t("library.drawn") : won ? t("library.won") : lost ? t("library.lost") : t("library.chart.unfinished"),
    sub: t(p.side === "white" ? "library.chart.withWhite" : "library.chart.withBlack", { name: p.opponent || "?" }),
    note: speedName(p.speed),
  };
}

// ── a table row. Every value from a game goes through esc(). ──
// Your games are plain (r-mine); everyone else's are grey. An engine's name is marked Bot (r-bot); your side's name
// carries .you (not bold: nothing in a row is bold but the Accuracy it speaks for). Each name
// is plain; between the two players, each side's score in a solid box: green won, red lost, grey drew.
// your side: one of your names, or the person against the bot here (a game for two here has two of you)
function yourSides(r) {
  const names = new Set((S.settings.names || []).map((n) => n.toLowerCase()));
  const you = (name, isBot, otherBot) => !isBot && (names.has(String(name || "").toLowerCase()) || (r.source === "local" && otherBot));
  return { white: you(r.white, r.whiteBot, r.blackBot), black: you(r.black, r.blackBot, r.whiteBot) };
}
// the sides the Accuracy column speaks for (bold, and whose label marks it counts): the player filter's side when the
// player is in the game, else yours; neither: both sides' marks, nothing bold (as the Label filter counts)
function sidesOf(r, ctx) {
  if (ctx.player) {
    let white = String(r.white || "").toLowerCase() === ctx.player, black = String(r.black || "").toLowerCase() === ctx.player;
    if (ctx.colour === "white") black = false;
    if (ctx.colour === "black") white = false;
    if (white || black) return { white, black, bold: true };
  }
  const y = yourSides(r);
  return y.white || y.black ? { ...y, bold: true } : { white: true, black: true, bold: false };
}
function rowHTML(r, i, ctx) {
  const bot = r.whiteBot || r.blackBot;
  const cls = (r.mine ? "r-mine" : "") + (bot ? " r-bot" : "");
  const yours = yourSides(r);
  const player = (name, side, isBot, yours) =>
    `<td class="c-player c-${side[0]}"><span class="pn${yours ? " you" : ""}">${esc(name || "?")}</span>${isBot ? ` <span class="lib-bot">${th("library.bot")}</span>` : ""}</td>`;
  const rating = (side, elo, level) => `<td class="c-elo c-${side}elo num">${elo ? elo : level ? esc(t("library.level", { n: level })) : ""}</td>`;
  // the score between the players: White's then Black's, each in a solid box for how that side did
  const sc = { "1-0": [["1", "win"], ["0", "loss"]], "0-1": [["0", "loss"], ["1", "win"]], "1/2-1/2": [["½", "draw"], ["½", "draw"]] }[r.result];
  const score = `<td class="c-score num" aria-label="${esc(resultText(r.result))}">` +
    (sc ? sc.map(([v, o]) => `<span class="sc sc-${o}" aria-hidden="true">${v}</span>`).join("") : `<span class="faint" aria-hidden="true">–</span>`) + `</td>`;
  const tc = tcText(r.timeControl);
  const ticked = ctx.sel.has(r.id), rc = (cls + (ticked ? " sel" : "")).trim();
  return `<tr data-i="${i}" data-id="${esc(r.id)}"${rc ? ` class="${rc}"` : ""}>` +
    `<td class="c-pick"><input type="checkbox" data-tick${ticked ? " checked" : ""} aria-label="${esc(t("library.tick"))}" data-tip="${esc(t("library.tickTip"))}">${starHTML(r)}</td>` +
    `<td class="num c-date"><a href="#/analyse/${encodeURIComponent(r.id)}" tabindex="-1">${esc(shortDate(r.date))}</a></td>` +
    player(r.white, "white", r.whiteBot, yours.white) + rating("w", r.whiteElo, r.whiteLevel) + score +
    player(r.black, "black", r.blackBot, yours.black) + rating("b", r.blackElo, r.blackLevel) +
    `<td class="c-open">${r.opening ? esc(r.opening) : `<span class="faint">—</span>`}${r.eco ? ` <span class="faint num nw">${esc(r.eco)}</span>` : ""}</td>` +
    `<td class="c-speed">${esc(speedName(r.speed))}${tc ? ` <span class="faint num">${esc(tc)}</span>` : ""}</td>` +
    `<td class="c-moves num">${Math.ceil(r.plies / 2)}</td>` +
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
  const tip = t(r.favourite ? "library.fav.on" : "library.fav.off");
  return `<button class="lib-star${r.favourite ? " on" : ""}" type="button" data-star aria-pressed="${!!r.favourite}" aria-label="${esc(tip)}" data-tip="${esc(tip)}">${r.favourite ? "★" : "☆"}</button>`;
}

// ── small words ──
// "2026.11.28" → "2026-11-28", the table's sortable form
function shortDate(d) {
  if (!d) return "—";
  return d.replace(/\./g, "-").replace(/-\?\?/g, "");
}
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
key({ keys: ["p"], label: t("library.key.player"), group: LIB, view: "library", run: on((l) => focus(l.$("#lib-player"))) });
key({ keys: ["o"], label: t("library.key.opening"), group: LIB, view: "library", run: on((l) => focus(l.$("#lib-opening"))) });
key({ keys: ["y"], label: t("library.key.owner"), group: LIB, view: "library", run: on((l) => l.nextOwner()) });
key({ keys: ["c"], label: t("library.clear"), group: LIB, view: "library", run: on((l) => l.clear()) });
key({ keys: ["s"], label: t("library.key.sort"), group: LIB, view: "library", run: on((l) => l.nextSort()) });
key({ keys: ["r"], label: t("library.key.reverse"), group: LIB, view: "library", run: on((l) => l.reverse()) });
key({ keys: ["n"], label: t("library.key.more", { page: PAGE }), group: LIB, view: "library", run: on((l) => l.more()) });
key({ keys: ["i"], label: t("library.key.import"), group: LIB, view: "library", run: on((l) => { const b = l.$("[data-import]"); b.focus(); b.click(); }) });
key({ keys: ["a"], label: t("library.key.analyseAll"), group: LIB, view: "library", run: on((l) => l.analyseAll()) });
key({ keys: ["q"], label: t("library.key.cancelQueue"), group: LIB, view: "library", when: () => !!(lib && (lib.queue.running || lib.queue.queued)), run: on((l) => l.cancelQueue()) });
key({ keys: ["g"], label: t("library.key.phases"), group: LIB, view: "library", when: () => !!lib && !lib.$("[data-chart]").hidden, run: on((l) => l.togglePhases()) });

// The title page and the games in steps (a wide screen): the title page fills the window, pinned while the castling
// plays over its run, and the games fill it after. Between the two, one turn of the wheel goes all the way: down, the
// title thins and the pieces castle on the way to the games; up from the games' top, back to the heavy title page,
// uncastling on the way. One gesture, one step, at a pace the castling can be seen at. A key, the scrollbar or a
// finger let go between the two goes on the way it was going (or settles on the one it ended near). A scroll nobody made (a focused field brought into view) is left alone. Narrow screens scroll
// freely.
//
// It must never leave a scroll with nowhere to go: a wheel or key is taken only when there is a stop to go to, a list
// or field under the pointer that can scroll keeps its wheel, a turn against a glide turns it round, and a trackpad
// still pushing once a step is done (its glide runs on) steps again, rather than being swallowed until it pauses.
const WIDE = matchMedia("(min-width: 901px)");
const STEP_MS = { through: 1600, near: 700 };  // through the castling's run (slower, so it can be seen); a short way
function titleSteps(root) {
  const run = root.querySelector(".hero-run"), db = root.querySelector(".db");
  let raf = 0, animEnd = 0, animDown = true, lastWheel = 0, wheelDown = true, push = 0, lastY = scrollY, dir = 1;
  let userAt = -1e9, held = false;  // the last key, pointer or touch the user let go of; one held now
  // where an element is on the page, by layout (the view's arrival slide is a transform, which this ignores)
  const docTop = (el) => { let y = 0; for (let e = el; e; e = e.offsetParent) y += e.offsetTop; return y; };
  // the two stops (the title page, the games under the top bar), and where the castling's run ends (castled)
  const stops = () => {
    const bar = document.getElementById("top")?.offsetHeight || 56;
    return [0, Math.max(0, docTop(db) - bar)];
  };
  const castledAt = () => Math.max(0, docTop(run) + run.offsetHeight - innerHeight);
  const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
  function to(y, ms, instant = false) {
    cancelAnimationFrame(raf);
    raf = 0;
    animDown = y > scrollY;
    if (instant || motion() === "off" || Math.abs(y - scrollY) < 2) return scrollTo({ top: y, behavior: "instant" });
    const y0 = scrollY, t0 = performance.now();
    const frame = (now) => {
      const p = Math.min(1, (now - t0) / ms);
      scrollTo({ top: y0 + (y - y0) * ease(p), behavior: "instant" });
      if (p < 1) raf = requestAnimationFrame(frame);
      else { raf = 0; animEnd = performance.now(); }
    };
    raf = requestAnimationFrame(frame);
  }
  // the stop from here, down or up (none: the page scrolls as it would); in the games only up, from their top
  function next(down) {
    const [top, games] = stops(), y = scrollY;
    if (down) return y < games - 1 ? games : null;
    return y <= games + 1 && y > 2 ? top : null;
  }
  // there; how long the way takes (through the castling: slower, so it can be seen)
  function step(down, at = next(down)) {
    if (at == null) return;
    to(at, Math.min(scrollY, at) < castledAt() - 2 ? STEP_MS.through : STEP_MS.near);
  }
  // a list, field or dialog under the pointer that can scroll this way keeps the wheel
  const ownScroll = (el, down) => {
    for (let e = el instanceof Element ? el : null; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
      if (e.matches("dialog, [role=dialog], [role=listbox], [role=menu]")) return true;
      const oy = getComputedStyle(e).overflowY;
      if ((oy === "auto" || oy === "scroll") && e.scrollHeight > e.clientHeight + 1 &&
        (down ? e.scrollTop + e.clientHeight < e.scrollHeight - 1 : e.scrollTop > 0)) return true;
    }
    return false;
  };
  const LINE_PX = 40;  // a wheel that counts in lines (Firefox's): about this many pixels a line
  const wheel = (e) => {
    if (!WIDE.matches || e.ctrlKey || Math.abs(e.deltaY) < Math.abs(e.deltaX) || !e.deltaY) return;
    const down = e.deltaY > 0;
    if (ownScroll(e.target, down)) return;
    const now = performance.now(), gap = now - lastWheel, turned = down !== wheelDown;
    lastWheel = now;
    wheelDown = down;
    if (raf) {  // gliding: the same way, nothing more to do; the other way, turn round
      if (down !== animDown) { const at = next(down); if (at != null) { e.preventDefault(); step(down, at); push = 0; } else return; }
      else e.preventDefault();
      return;
    }
    const at = next(down);
    if (at == null) return;  // nowhere to step to: the page's own scroll
    e.preventDefault();
    const d = Math.abs(e.deltaY) * (e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? innerHeight : 1);
    // a new gesture (a pause, or the other way) or a mouse's notch steps at once; a trackpad still going once the
    // last step is done steps again when it has pushed a notch's worth more (a glide dying out rarely does)
    if (gap > 180 || turned || (d >= 50 && now - animEnd > 120)) { push = 0; step(down, at); return; }
    if (now - animEnd < 150) return;
    push += d;
    if (push > 140) { push = 0; step(down, at); }
  };
  // the scrolling keys step too, while there's a stop their way (not in a field, a menu or a dialog, not with Ctrl/Alt)
  const SCROLL_KEYS = { ArrowDown: true, PageDown: true, " ": true, ArrowUp: false, PageUp: false, Home: false };
  const keyStep = (e) => {
    if (!WIDE.matches || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || !(e.key in SCROLL_KEYS)) return;
    const el = document.activeElement;
    if (el && (el.isContentEditable || el.matches("input, textarea, select, [role=listbox], [role=menu], dialog *") || (e.key === " " && el.matches("button, a, summary")))) return;
    if (document.querySelector("dialog[open]")) return;
    const down = e.key === " " ? !e.shiftKey : SCROLL_KEYS[e.key];
    const at = e.key === "Home" ? (scrollY > 1 && scrollY <= stops()[1] + 1 ? 0 : null) : next(down);
    if (at == null) return;
    e.preventDefault();
    if (raf && down === animDown && e.key !== "Home") return;
    step(down, at);
  };
  const scrolled = () => {
    if (Math.abs(scrollY - lastY) > 0.5) dir = scrollY > lastY ? 1 : -1;
    lastY = scrollY;
  };
  const ended = () => {
    if (!WIDE.matches || raf || held || performance.now() - userAt > 2500) return;
    const st = stops(), y = scrollY;
    if (y <= 1 || y >= st[1] - 1) return;
    const near = st.find((v) => Math.abs(v - y) < innerHeight * 0.15);
    if (near != null) to(near, STEP_MS.near);
    else step(dir > 0);
  };
  const key = (e) => { if (!e.repeat) userAt = performance.now(); };
  // a press counts only if the page scrolled while it was held (the scrollbar dragged, a finger): a click doesn't
  let pressY = 0;
  const press = () => { held = true; pressY = scrollY; };
  const release = () => {
    if (!held) return;
    held = false;
    if (Math.abs(scrollY - pressY) < 2) return;
    userAt = performance.now();
    ended();
  };
  addEventListener("wheel", wheel, { passive: false });
  addEventListener("scroll", scrolled, { passive: true });
  addEventListener("scrollend", ended);
  addEventListener("keydown", key, true);
  addEventListener("keydown", keyStep);
  addEventListener("pointerdown", press, true);
  addEventListener("pointerup", release, true);
  addEventListener("pointercancel", release, true);
  addEventListener("touchstart", press, { passive: true, capture: true });
  addEventListener("touchend", release, { passive: true, capture: true });
  return {
    // "top" | "games": there, gliding (instant: at once)
    go(where, instant = false) {
      const st = stops(), y = where === "games" ? st[1] : 0;
      to(y, Math.min(scrollY, y) < castledAt() - 2 ? STEP_MS.through : STEP_MS.near, instant);
    },
    // the scroll that puts the games under the top bar
    gamesAt: () => stops()[1],
    stop() {
      cancelAnimationFrame(raf);
      removeEventListener("wheel", wheel);
      removeEventListener("scroll", scrolled);
      removeEventListener("scrollend", ended);
      removeEventListener("keydown", key, true);
      removeEventListener("keydown", keyStep);
      removeEventListener("pointerdown", press, true);
      removeEventListener("pointerup", release, true);
      removeEventListener("pointercancel", release, true);
      removeEventListener("touchstart", press, { capture: true });
      removeEventListener("touchend", release, { capture: true });
    },
  };
}

// The title. Allo is variable in weight (wght 100–900) and roundness (ROND 0–100): the title rests heavy and round, and
// thins (to wght 180, a little opened up) in a wave from left to right as the page scrolls through the title page's pinned run (thinRun, shared with
// the castling's pieces, which thin with it). It moves only with the scroll. The top bar's name gains
// weight and rounds off as the title leaves (from the VOPUS Design Changelog).
function thinTitle(h, hero, brand) {
  const REST = 900, THIN = 180;
  const spacing = (w) => (0.012 - (0.012 * (w - THIN)) / (REST - THIN)).toFixed(4) + "em";  // thin letters get a little air
  const set = (node, w, r, opsz) => (node.style.fontVariationSettings = `"wght" ${w.toFixed(1)}, "ROND" ${r.toFixed(1)}` + (opsz ? `, "opsz" ${opsz}` : ""));
  const L = Array.from(TITLE).map((ch) => {
    const s = document.createElement("span");
    s.className = "ch";
    s.setAttribute("aria-hidden", "true");
    s.textContent = ch;
    h.appendChild(s);
    return { el: s, w: REST };
  });
  const setL = (l) => { set(l.el, l.w, 100, 32); l.el.style.letterSpacing = spacing(l.w); };
  L.forEach(setL);
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ease = (x) => x * x * (3 - 2 * x);
  let raf = 0, last = 0, bw = 400, br = 30, hot = false;
  const still = () => motion() === "off";

  function frame(now) {
    const p = clamp(scrollY / thinRun(hero)), n = L.length;
    const f = still() ? 1 : 1 - Math.exp(-Math.min(100, last ? now - last : 16.7) / 90);  // follow by time, not by frame: the same glide at any frame rate
    last = now;
    let moving = false;
    L.forEach((l, i) => {
      const wave = ease(clamp((p - (0.4 * i) / Math.max(1, n - 1)) / 0.6));  // each letter a little after the one before
      const w = REST + (THIN - REST) * wave;
      l.w += (w - l.w) * f;  // follow, never jump
      if (Math.abs(w - l.w) > 0.5) moving = true;
      setL(l);
    });
    const tw = 400 + 250 * p, tr = hot ? 100 : 30 + 70 * p;
    bw += (tw - bw) * f;
    br += (tr - br) * f;
    if (Math.abs(tw - bw) > 0.5 || Math.abs(tr - br) > 0.3) moving = true;
    set(brand, bw, br);
    raf = moving ? requestAnimationFrame(frame) : 0;
    if (!raf) last = 0;
  }
  const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };
  const home = brand.parentNode;
  const on = () => { hot = true; kick(); }, off = () => { hot = false; kick(); };
  addEventListener("scroll", kick, { passive: true });
  home.addEventListener("pointerenter", on);
  home.addEventListener("pointerleave", off);
  kick();

  return () => {  // leaving the library: the top bar's name goes back to rest
    removeEventListener("scroll", kick);
    home.removeEventListener("pointerenter", on);
    home.removeEventListener("pointerleave", off);
    cancelAnimationFrame(raf);
    brand.style.fontVariationSettings = "";
  };
}
