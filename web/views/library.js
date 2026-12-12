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
//
// This file is the view: the page, the filters, the address and the paging. Its helpers, each drawing its part:
// the table's rows and pager is librarytable.js, the queue's line libraryqueue.js (Queue), the selection and its bar
// librarysel.js (Selection).
import { S, app, analysing } from "../state.js";
import { api, el, esc, motion, toast, dropdown, menuButton, combobox, key, withKey, pgnDropZone } from "../ui.js";
import { SPEEDS, typedDate } from "../words.js";
import { rangeSlider, nowMonth, dayISO, nowDay } from "../range.js";
import { socket } from "../socket.js";
import { ensureEngine } from "../engine.js";
import { label as labelOf } from "../analysis/labels.js";
import { importFiles, pastePGN, pasteFEN } from "./import.js";
import { ENDED, keyOf } from "../accounts.js";
import { PAGE, SORTS, MARKS, lastPage, speedLabel, headHTML, rowHTML, drawPager } from "./librarytable.js";
import { Queue } from "./libraryqueue.js";
import { Selection, MAX_ANALYSE } from "./librarysel.js";
import { t, th, num } from "../i18n/i18n.js";

const FILTERS = ["q", "owner", "player", "result", "opening", "speed", "source", "analysed", "label", "favourite", "from", "to"];
const OWNERS = ["", "mine", "others"];
const SOURCES = { local: t("library.source.local"), import: t("library.source.import"), lichess: "Lichess", chesscom: "Chess.com" };
const SYNC_MS = 2000;  // while a sync brings games, the table follows at most this often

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
        <span class="bar-end"><button class="do go" type="button" data-import data-tip="${esc(t("library.importTip"))}">${th("library.importButton")}</button></span>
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
        <p class="row"><button class="do go" type="button" data-paste data-tip="${esc(t("library.pasteTip"))}">${th("library.pasteButton")}</button><button class="bk" type="button" data-choose data-tip="${esc(t("library.chooseTip"))}">${th("library.choose")}</button><a class="bk" href="#/play" data-tip="${esc(t("app.view.play"))}">${th("library.playGame")}</a><a class="bk" href="#/guide" data-tip="${esc(t("app.view.guide"))}">${th("library.howItWorks")}</a></p>
      </section>
      </section>`;
    // Back from another view: the bare #/library (the tab, a link) is the library as it was left, its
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

class Library {
  // kept: the place a library on these filters was left at (place()), to draw again at once
  constructor(root, qs, kept = null) {
    this.root = root;
    this.f = parseFilters(qs);
    this.page = pageOf(qs);   // the page shown (the address's, 1 at first)
    this.rows = [];
    this.total = 0;
    this.all = 0;         // games in the library, whatever the filters
    this.at = -1;         // the row cursor: the game last opened, marked when you come back to it
    this.seq = 0;         // the newest request: older answers are dropped
    this.loading = 0;     // refreshes and reloads on their way (again() waits for them)
    this.againSeq = 0;    // the newest again(): older ones are dropped
    this.ac = new AbortController();
    this.$ = (s) => root.querySelector(s);
    // the analysis queue and its line (libraryqueue.js), the ticked games and their bar (librarysel.js)
    this.queue = new Queue(this);
    this.games = new Map();  // id → "White – Black", for the queue's line
    this.timers = {};        // the debounced reloads: rows, queue
    this.facets = {};
    this.syncTimer = 0;      // a sync brought games: the table again, at most every SYNC_MS
    this.syncAt = 0;
    this.selection = new Selection(this);
    this.known = new Map();  // id → its row, for every row shown so far (whether a ticked game is synced, a favourite)
    this.search();
    this.buildFilters();
    this.bind();
    this.dropZone();
    this.queue.listen();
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
  // goPage(n): a page of the address (a pager button), a history entry for it. Out of range it stops at the first or
  // the last page.
  async goPage(n, { replace = false } = {}) {
    n = Math.max(1, Math.min(Math.round(n), lastPage(this.total)));
    if (n === this.page) return;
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
    this.show(page, { scroll: true });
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
  show(page, { keep = false, cursor, scroll = false } = {}) {
    if (this.ac.signal.aborted) return;  // left the library while this was loading
    const empty = this.all === 0;
    this.$("[data-empty]").hidden = !empty;
    this.$("[data-lib]").hidden = empty;
    this.total = page.total;
    this.rows = page.rows;
    this.selection.anchor = -1;  // a new order: a shift-click starts from the row clicked, not an old index
    for (const r of page.rows) {
      this.games.set(r.id, t("library.queue.game", { white: r.white || "?", black: r.black || "?" }));
      this.known.set(r.id, r);
    }
    this.at = keep ? (cursor ? this.rows.findIndex((r) => r.id === cursor) : -1) : -1;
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
        <p class="row"><a class="bk" href="#/settings" data-tip="${esc(t("app.view.settings"))}">${th("library.namesSet")}</a></p></div>`;
    } else if (!this.total) {
      body.innerHTML = `<div class="lib-none"><p class="empty-big">${th("library.noMatch")}</p>
        <p class="lede">${th("library.noMatchText")}</p>
        <p class="row"><button class="bk" type="button" data-clear data-tip="${esc(t("library.clear"))}">${th("library.clear")}</button></p></div>`;
    } else {
      const ctx = this.ctx();
      body.innerHTML = `<div class="lib-scroll"><table class="lib-table">${headHTML(this.f.sort)}<tbody>${this.rows.map((r, i) => rowHTML(r, i, ctx)).join("")}</tbody></table></div>`;
    }
    drawPager(this.$("[data-pager]"), this.page, this.total);
    this.cursor(this.at, !keep && !scroll);
    if (scroll) this.$(".lib-scroll")?.scrollIntoView({ block: "start", behavior: "instant" });
    this.queue.draw();
    this.selection.drawTicks();
  }

  // what a row needs besides itself: the player filter (whose side is bold, whose marks count), the queue, and the
  // ticked games
  ctx() {
    return { player: this.f.player.toLowerCase(), queue: this.queue.q, sel: this.selection.sel, here: analysing() };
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
      return `<button class="lib-own lib-own-${name}${on ? " on" : ""}" type="button" aria-pressed="${on}" data-owner="${o}" data-tip="${esc(t(`library.owner.${name}Tip`))}">` +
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
    const dd = (name, label, any, tip) => {
      this.opts[name] = [{ value: "", text: any }];
      const d = dropdown(this.opts[name], this.f[name], { name: label, cls: "lib-dd" });
      d.dataset.filter = name;
      if (tip) d.dataset.tip = tip;
      d.addEventListener("change", () => this.setFilter(name, d.value));
      this.dd[name] = d;
      slot(label, d);
    };
    const field = (name, label, placeholder, tip) => {
      const input = el("input", "field lib-in");
      input.id = "lib-" + name;
      input.type = "search";
      input.placeholder = placeholder;
      input.value = this.f[name];
      input.dataset.filter = name;
      // the tip on the label, not the field: under the field, it would cover the suggestions
      slot(label, input, "lib-f-" + name).querySelector(".lib-f-l").dataset.tip = tip;
      return input;
    };


    // the game: the player (either side), the opening, the result, the speed, the dates
    newRow(t("library.filterGame"));
    const pl = field("player", t("library.filter.player"), t("library.playerPlaceholder"), t("library.playerTip"));
    this.player = combobox(pl, { suggest: (q) => this.suggest("player", q), pick: (v) => this.setFilter("player", v), first: true });
    const op = field("opening", t("library.filter.opening"), t("library.openingPlaceholder"), t("library.openingTip"));
    this.opening = combobox(op, { suggest: (q) => this.suggest("opening", q), pick: (v) => this.setFilter("opening", v) });
    dd("result", t("library.filter.result"), t("library.any"));
    dd("speed", t("library.filter.speed"), t("library.any"));
    // the date: one range over the months the library spans (its domain comes with dateDomain), its ends open (no limit)
    this.dateSlider = rangeSlider({ kind: "date", min: null, max: null, lo: this.f.from || null, hi: this.f.to || null, label: t("library.filter.date"), typed: true, openEnds: true });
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
    fav.dataset.tip = t("library.favTip");
    fav.innerHTML = `<input type="checkbox" data-fav-filter> <span class="lib-fav-s" aria-hidden="true">★</span> <span class="num faint" data-fav-n></span>`;
    fav.querySelector("input").setAttribute("aria-label", t("library.filter.favourite"));
    slot(t("library.filter.favourite"), fav, "lib-f-fav");
    const end = el("div", "lib-f lib-f-end");
    end.innerHTML = `<button class="inl" type="button" data-clear data-tip="${esc(t("library.clear"))}">${th("library.clear")}</button>`;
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
    this.selection.clear();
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
    this.selection.clear();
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
    this.selection.clear();
    this.address(false);
    this.reload();
  }
  // the slider's domain: from the month of the oldest game with a date to this month, asked of the whole library (no
  // filter), so it only changes with the games themselves. Until it's known the slider is pending.
  async dateDomain() {
    let oldest = "";
    try {
      const j = await api("/api/library?sort=date&limit=1&from=1000-01-01");  // (from: a game with no date isn't the oldest)
      oldest = j.rows?.[0]?.date || "";
    } catch {
      oldest = "";  /* the domain is this month alone */
    }
    if (this.ac.signal.aborted || !this.dateSlider) return;
    // the oldest game's own day where its date has one (a short library gets a scale of days), else its month
    const m = /^(\d{4})(?:[.\-/](\d{1,2}))?(?:[.\-/](\d{1,2}))?/.exec(String(oldest));
    let first = nowMonth();
    if (m && m[3]) first = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    else if (m) first = Math.min(+m[1] * 12 + Math.max(0, Math.min(11, +(m[2] || 1) - 1)), nowMonth());
    if (typeof first === "string" && first > dayISO(nowDay())) first = nowMonth();
    this.dateSlider.setDomain(first, nowMonth());
  }

  // ── the row cursor: the game opened from here, so the way back shows where you were ──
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
  open(i) {
    const r = this.rows[i];
    if (!r) return;
    this.cursor(i, false);  // kept by place(), so the row is marked when you come back
    app.go("analyse", r.id);
  }

  // ── events: one delegated listener per kind on the view ──
  // The view's root outlives this library (the next view draws into it), so every listener goes with this.ac.
  bind() {
    const root = this.root, signal = this.ac.signal;
    root.addEventListener("click", (e) => {
      const t = e.target;
      if (t.matches("[data-tick]")) return this.selection.tick(+t.closest("tr").dataset.i, t.checked, e.shiftKey);
      if (t.matches("[data-tick-page]")) return this.selection.tickPage(t.checked);
      if (t.closest("[data-star]")) return this.selection.star(+t.closest("tr").dataset.i);
      if (t.closest("[data-sel-all]")) return this.selection.selectAll(filterQuery(this.f));
      if (t.closest("[data-sel-analyse]")) return this.analyseSelected();
      if (t.closest("[data-sel-fav]")) return this.selection.favourite(true);
      if (t.closest("[data-sel-unfav]")) return this.selection.favourite(false);
      if (t.closest("[data-sel-del]")) return this.selection.deleteSel();
      if (t.closest("[data-sel-clear]")) return this.selection.clear();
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
    pgnDropZone({ title: t("app.drop.title"), note: t("library.dropNote"), onFiles: (pgn) => importFiles(this, pgn), signal: this.ac.signal });
  }

  // ── analysis: Analyse all selected, the queue's line, and the rows it changes ──
  // Analyse all selected: the ticked games that have no analysis, in the table's order, to the back of the queue (the
  // filters and the sort go with the ids, for the order). At most MAX_ANALYSE ticked games, analysed or not: more
  // only says so. Without an engine (409) the install dialog opens, and once it's ready it asks again, once.
  async analyseSelected(again = false, ids = [...this.selection.sel]) {
    if (!ids.length) return;
    if (ids.length > MAX_ANALYSE) return toast(t("library.sel.analyseMax", { max: MAX_ANALYSE }));
    const body = { ids };
    for (const k of FILTERS) if (this.f[k]) body[k] = this.f[k];
    body.sort = this.f.sort;
    try {
      const res = await api("/api/analyse-all", { method: "POST", body });
      if (this.ac.signal.aborted) return;
      toast(res.queued ? t("library.queue.queued", { n: res.queued, count: num(res.queued) }) : t("library.sel.analyseNone"));
      this.queue.load();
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
    if (!this.queue.q.running && !this.queue.q.queued) return;
    try {
      await api("/api/analysis/queue", { method: "DELETE" });
      toast(t("library.queue.cancelled"));
    } catch (err) {
      toast(err.message);
    }
  }

  // the socket: the queue's every change (and its running job's progress); a game analysed on its own (Analyse);
  // after a reconnect, the queue as it is now
  // a debounced reload, by name (the views and the queue share this.timers)
  later(name, fn, ms) {
    clearTimeout(this.timers[name]);
    this.timers[name] = setTimeout(fn, ms);
  }

  destroy() {
    clearTimeout(this.qTimer);
    clearTimeout(this.syncTimer);
    for (const k in this.timers) clearTimeout(this.timers[k]);
    this.seq++;
    this.ac.abort();
  }
}


// ── the library's keys (registered once; they act on the library on screen) ──
const on = (fn) => () => lib && fn(lib);
const focus = (input) => { if (!input.closest("[hidden]")) { input.focus(); input.select(); } };
key({ keys: ["/"], view: "library", run: on((l) => focus(l.q)) });
// from any other view, / goes to the Library and its search (a view with its own /, the Explorer, keeps it: ui.js)
key({ keys: ["/"], run: () => { app.go("library"); requestAnimationFrame(() => lib && focus(lib.q)); } });
