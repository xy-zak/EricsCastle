// The library: the title page, the Lichess players (M5), and every game in one table with filters, sorting and
// paging. Importing (paste, files, drop) is here too. The filters live in the address (#/library/player=Zak&sort=…),
// so reload, back and forward keep them.
import { app } from "../state.js";
import { api, el, esc, motion, toast, dialog, dropdown, menuButton, key, withKey } from "../ui.js";
import { validateFen } from "../vendor/chess.js";

const TITLE = "Eric's Castle";
const PAGE = 100;
const FILTERS = ["q", "player", "colour", "result", "speed", "eco", "source", "from", "to"];
const SPEEDS = ["ultrabullet", "bullet", "blitz", "rapid", "classical", "correspondence", "untimed"];
const SOURCES = { local: "Played here", import: "Imported", lichess: "Lichess" };
const VOLUMES = { A: "Flank openings", B: "Semi-open games", C: "Open games", D: "Closed games", E: "Indian defences" };
// the sortable columns, and the way each one sorts first (dates newest first, the rest A to Z)
const COLUMNS = [
  { sort: "date", label: "Date", first: "-date" },
  { sort: "white", label: "White", first: "white" },
  { sort: "black", label: "Black", first: "black" },
  { sort: "result", label: "Result", first: "result" },
  { sort: "opening", label: "Opening", first: "opening" },
  { sort: "speed", label: "Speed", first: "speed", cls: "c-speed" },
  { sort: "plies", label: "Moves", first: "-plies", cls: "c-moves num" },
  { label: "Accuracy", cls: "c-acc" },  // from M4
];

let lib = null;  // the library on screen, for the keys (registered once, below)

export default {
  title: "Library",
  render(root, args) {
    root.innerHTML = `
      <section class="hero">
        <div class="hero-main">
          <h1 class="title" aria-label="${TITLE}"></h1>
          <p class="sub">A chess library and analysis room.</p>
          <p class="intro" data-summary>&nbsp;</p>
        </div>
        <aside class="players" aria-labelledby="h-players">
          <h2 class="label faint" id="h-players">Lichess players</h2>
          <ol class="ruled">
            <li class="faint">None yet. Add any Lichess username and its games are synced into the library.</li>
          </ol>
          <p class="row"><button class="do add" type="button" aria-disabled="true" data-soon="Syncing from Lichess" data-tip="Coming soon">+ Player</button></p>
        </aside>
      </section>
      <h2 class="bar cur" id="games">Games <span class="faint num" data-count></span>
        <span class="bar-end"><button class="do add" type="button" data-import data-tip="${withKey("Import games or a position", "i")}">+ Import ⌄</button></span>
      </h2>
      <input type="file" accept=".pgn,application/x-chess-pgn" multiple hidden data-files>
      <section class="pad lib" data-lib hidden>
        <div class="lib-filters" data-filters></div>
        <div data-body></div>
        <p class="row lib-more" data-more hidden></p>
      </section>
      <section class="pad empty" data-empty hidden>
        <p class="empty-big">The library is empty.</p>
        <p class="lede">Import games as PGN (paste them, choose files, or drop <code>.pgn</code> files anywhere on this page), play a game here, or sync from Lichess. Every game is listed by player, opening, result and date, with each player's accuracy once it's analysed.</p>
        <p class="row"><button class="do add" type="button" data-paste data-tip="${withKey("Paste PGN; the Import menu", "i")}">+ Paste PGN</button><button class="bk" type="button" data-choose data-tip="${withKey("Choose .pgn files; the Import menu", "i")}">Choose files</button><a class="bk" href="#/play" data-tip="${withKey("Play", "2")}">Play a game</a><a class="bk" href="#/guide" data-tip="${withKey("Guide", "4")}">How it works</a></p>
      </section>`;
    const stopTitle = thinTitle(root.querySelector(".title"), root.querySelector(".hero"), document.getElementById("brand"));
    lib = new Library(root, args[0] || "");
    return () => {
      stopTitle();
      lib.destroy();
      lib = null;
    };
  },
};

// ── the filters, as the address keeps them ──
function parseFilters(qs) {
  const p = new URLSearchParams(qs), f = { sort: p.get("sort") || "-date" };
  for (const k of FILTERS) f[k] = (p.get(k) || "").trim();
  if (!COLUMNS.some((c) => c.sort && f.sort.replace(/^-/, "") === c.sort)) f.sort = "-date";
  return f;
}
function filterQuery(f, { withSort = true } = {}) {
  const p = new URLSearchParams();
  for (const k of FILTERS) if (f[k]) p.set(k, f[k]);
  if (withSort && f.sort !== "-date") p.set("sort", f.sort);
  return p.toString();
}
const filtered = (f) => FILTERS.some((k) => f[k]);

class Library {
  constructor(root, qs) {
    this.root = root;
    this.f = parseFilters(qs);
    this.rows = [];
    this.total = 0;
    this.all = 0;         // games in the library, whatever the filters
    this.at = -1;         // the row cursor (j/k)
    this.seq = 0;         // the newest request: older answers are dropped
    this.ecoNames = {};   // ECO → an opening name seen in the rows, for the OPENING menu
    this.ac = new AbortController();
    this.$ = (s) => root.querySelector(s);
    this.buildFilters();
    this.bind();
    this.dropZone();
    this.refresh();
  }

  // ── loading ──
  // refresh(): the summary and the first page again (after an import or on arrival)
  async refresh() {
    if (this.ac.signal.aborted) return;
    const seq = ++this.seq;
    let all, page;
    try {
      [all, page] = await Promise.all([api("/api/library?limit=1"), this.fetchPage(0)]);
    } catch (err) {
      if (seq === this.seq) this.failed(err);
      return;
    }
    if (seq !== this.seq) return;
    this.all = all.total;
    this.summary(all);
    this.show(page, false);
  }
  fetchPage(offset) {
    const q = filterQuery(this.f);
    return api(`/api/library?${q}${q ? "&" : ""}offset=${offset}&limit=${PAGE}`);
  }
  // reload(): the filters changed, so the first page again (the summary stays)
  async reload() {
    const seq = ++this.seq;
    try {
      const page = await this.fetchPage(0);
      if (seq === this.seq) this.show(page, false);
    } catch (err) {
      if (seq === this.seq) this.failed(err);
    }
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

  summary(all) {
    const n = all.total, newest = all.rows[0]?.date;
    const parts = [`${n.toLocaleString("en-GB")} ${n === 1 ? "game" : "games"}`];
    if (newest) parts.push("newest from " + longDate(newest));
    parts.push("no Lichess players yet");
    this.$("[data-summary]").textContent = parts.join(" · ");
  }

  // ── drawing ──
  show(page, append) {
    if (this.ac.signal.aborted) return;  // left the library while this was loading
    const empty = this.all === 0;
    this.$("[data-empty]").hidden = !empty;
    this.$("[data-lib]").hidden = empty;
    this.total = page.total;
    this.rows = append ? this.rows.concat(page.rows) : page.rows;
    for (const r of page.rows) if (r.eco && r.opening && !this.ecoNames[r.eco]) this.ecoNames[r.eco] = r.opening;
    if (!append) this.at = -1;
    this.$("[data-count]").textContent = filtered(this.f) ? `${this.total.toLocaleString("en-GB")} of ${this.all.toLocaleString("en-GB")}` : this.all.toLocaleString("en-GB");
    this.fillFilters(page.facets || {});
    if (empty) return;
    const body = this.$("[data-body]");
    if (!this.total) {
      body.innerHTML = `<div class="lib-none"><p class="empty-big">No games match.</p>
        <p class="lede">Nothing in the library fits every filter at once. Loosen one, or clear them all.</p>
        <p class="row"><button class="bk" type="button" data-clear data-tip="${withKey("Clear filters", "c")}">Clear filters</button></p></div>`;
    } else if (append && body.querySelector("tbody")) {
      body.querySelector("tbody").insertAdjacentHTML("beforeend", page.rows.map((r, i) => rowHTML(r, this.rows.length - page.rows.length + i)).join(""));
    } else {
      body.innerHTML = `<div class="lib-scroll"><table class="lib-table">${this.headHTML()}<tbody>${this.rows.map(rowHTML).join("")}</tbody></table></div>`;
    }
    const more = this.$("[data-more]");
    more.hidden = !this.total;
    more.innerHTML = this.rows.length < this.total
      ? `<button class="bk" type="button" data-more-btn data-tip="${withKey("Show the next 100", "n")}">More</button><span class="faint num">${this.rows.length.toLocaleString("en-GB")} of ${this.total.toLocaleString("en-GB")}</span>`
      : `<span class="faint num">${this.total === 1 ? "1 game" : `All ${this.total.toLocaleString("en-GB")} games`}</span>`;
    this.cursor(this.at);
  }

  headHTML() {
    const [key, desc] = [this.f.sort.replace(/^-/, ""), this.f.sort.startsWith("-")];
    const cells = COLUMNS.map((c) => {
      const cls = c.cls ? ` class="${c.cls}"` : "";
      if (!c.sort) return `<th${cls}>${c.label}</th>`;
      const on = c.sort === key;
      const aria = on ? ` aria-sort="${desc ? "descending" : "ascending"}"` : "";
      const tip = `Sort by ${c.label.toLowerCase()}${on ? ", the other way" : ""} · S next column, R reverse`;
      return `<th${cls}${aria}><button class="th-sort${on ? " on" : ""}" type="button" data-sort="${c.sort}" data-tip="${tip}">${c.label}<span class="th-dir" aria-hidden="true">${on ? (desc ? "↓" : "↑") : ""}</span></button></th>`;
    });
    return `<thead><tr>${cells.join("")}</tr></thead>`;
  }

  // ── the filter row: six dropdowns from the facets, a date pair and a filter field ──
  buildFilters() {
    const box = this.$("[data-filters]");
    this.dd = {};
    this.opts = {};
    const add = (name, label) => {
      this.opts[name] = [{ value: "", text: label }];
      const d = dropdown(this.opts[name], this.f[name], { name: label, cls: "label lib-dd" });
      d.dataset.filter = name;
      d.addEventListener("change", () => this.setFilter(name, d.value));
      this.dd[name] = d;
      box.appendChild(d);
    };
    add("player", "Player");
    add("colour", "Colour");
    add("result", "Result");
    add("speed", "Speed");
    add("eco", "Opening");
    add("source", "Source");
    const dates = el("span", "lib-dates");
    for (const [name, label, tip] of [["from", "From", "Games on or after this date: 2025, 2025-03 or 2025-03-14"], ["to", "To", "Games on or before this date"]]) {
      const lab = el("label", "lib-date");
      const input = el("input", "field num");
      input.value = this.f[name];
      input.placeholder = "yyyy-mm-dd";
      input.inputMode = "numeric";
      input.autocomplete = "off";
      input.dataset.date = name;
      input.dataset.tip = tip;
      lab.append(el("span", "label faint", label), input);
      dates.appendChild(lab);
    }
    const q = el("input", "field lib-q");
    q.type = "search";
    q.placeholder = "Filter: players, opening, event…";
    q.setAttribute("aria-label", "Filter the games");
    q.autocomplete = "off";
    q.value = this.f.q;
    q.dataset.q = "";
    q.dataset.tip = withKey("Filter by any words", "f");
    box.append(dates, q);
  }

  // the facets' choices, with their counts as notes (each facet ignores its own filter, so the others stay on offer)
  fillFilters(facets) {
    const count = (list, v) => list?.find((x) => x.value === v)?.count;
    const note = (n) => (n == null ? "" : n.toLocaleString("en-GB"));
    const set = (name, list) => {
      const o = this.opts[name];
      o.splice(1, o.length - 1, ...list);
      this.dd[name].value = this.f[name];
      this.dd[name].classList.toggle("on", !!this.f[name]);
    };
    const players = (facets.player || []).map((x) => ({ value: x.value, text: x.value, note: note(x.count) }));
    if (this.f.player && !players.some((o) => o.value.toLowerCase() === this.f.player.toLowerCase())) players.unshift({ value: this.f.player, text: this.f.player });
    set("player", players);
    set("colour", [{ value: "white", text: "As White" }, { value: "black", text: "As Black" }]);
    this.dd.colour.disabled = !this.f.player;
    const res = facets.result || [];
    set("result", this.f.player
      ? [{ value: "win", text: "Won" }, { value: "loss", text: "Lost" }, { value: "draw", text: "Drawn", note: note(count(res, "1/2-1/2")) }]
      : [{ value: "1-0", text: "White won", note: note(count(res, "1-0")) }, { value: "0-1", text: "Black won", note: note(count(res, "0-1")) }, { value: "draw", text: "Drawn", note: note(count(res, "1/2-1/2")) }]);
    const speeds = facets.speed || [];
    set("speed", SPEEDS.filter((s) => count(speeds, s) || this.f.speed === s).map((s) => ({ value: s, text: cap(s), note: note(count(speeds, s)) })));
    set("eco", ecoOptions(facets.eco || [], this.ecoNames, this.f.eco));
    const src = facets.source || [];
    set("source", Object.keys(SOURCES).filter((s) => count(src, s) || this.f.source === s).map((s) => ({ value: s, text: SOURCES[s], note: note(count(src, s)) })));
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
    this.address(typing);
    this.reload();
  }
  clear() {
    for (const k of FILTERS) this.f[k] = "";
    this.$("[data-q]").value = "";
    this.root.querySelectorAll("[data-date]").forEach((i) => (i.value = ""));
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
    const name = input.dataset.date, v = input.value.trim();
    if (!v) return this.setFilter(name, "");
    const m = /^(\d{4})(?:[-./](\d{1,2}))?(?:[-./](\d{1,2}))?$/.exec(v);
    if (!m || (m[2] && (+m[2] < 1 || +m[2] > 12)) || (m[3] && (+m[3] < 1 || +m[3] > 31))) {
      toast("Dates look like 2026-12-03, 2026-12 or 2026.");
      input.value = this.f[name];
      return;
    }
    const y = m[1], end = name === "to";
    const mo = m[2] ? m[2].padStart(2, "0") : end ? "12" : "01";
    const d = m[3] ? m[3].padStart(2, "0") : end ? String(new Date(+y, +mo, 0).getDate()) : "01";
    input.value = `${y}-${mo}-${d}`;
    this.setFilter(name, input.value);
  }

  // ── the row cursor: j/k move it, Enter opens its game ──
  cursor(i) {
    const trs = this.root.querySelectorAll(".lib-table tbody tr");
    trs[this.at]?.classList.remove("cur");
    trs[this.at]?.removeAttribute("aria-selected");
    this.at = Math.max(-1, Math.min(i, this.rows.length - 1));
    const tr = trs[this.at];
    if (!tr) return;
    tr.classList.add("cur");
    tr.setAttribute("aria-selected", "true");
    tr.scrollIntoView({ block: "nearest", behavior: motion() === "off" ? "instant" : "smooth" });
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
    this.qTimer = 0;
    root.addEventListener("click", (e) => {
      const t = e.target;
      if (t.closest("[data-sort]")) return this.sortBy(t.closest("[data-sort]").dataset.sort);
      if (t.closest("[data-clear]")) return this.clear();
      if (t.closest("[data-more-btn]")) return this.more();
      if (t.closest("[data-paste]")) return pastePGN(this);
      if (t.closest("[data-choose]")) return this.$("[data-files]").click();
      const tr = t.closest(".lib-table tbody tr");
      if (tr && !t.closest("a")) this.open(+tr.dataset.i);
    }, { signal });
    root.addEventListener("input", (e) => {
      if (!e.target.matches("[data-q]")) return;
      clearTimeout(this.qTimer);
      this.qTimer = setTimeout(() => this.setFilter("q", e.target.value.trim(), { typing: true }), 250);
    }, { signal });
    root.addEventListener("change", (e) => {
      if (e.target.matches("[data-date]")) this.setDate(e.target);
      if (e.target.matches("[data-files]")) {
        importFiles(this, [...e.target.files]);
        e.target.value = "";
      }
    }, { signal });
    root.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.matches("[data-date]")) e.target.blur();  // change fires on blur
      if (e.key === "Escape" && e.target.matches("[data-q], [data-date]")) e.target.blur();
    }, { signal });
    const imp = this.$("[data-import]");
    menuButton(imp, [
      { value: "pgn", text: "Paste PGN", note: "one game or many" },
      { value: "fen", text: "Paste FEN", note: "a position to analyse" },
      { value: "files", text: "Choose files", note: ".pgn" },
    ], (v) => {
      if (v === "pgn") pastePGN(this);
      else if (v === "fen") pasteFEN();
      else this.$("[data-files]").click();
    });
  }

  // ── drop .pgn files anywhere on the page: a dashed teal outline while something is dragged over ──
  dropZone() {
    const veil = el("div", "lib-drop");
    veil.innerHTML = `<p><span class="label">Drop to import</span><span class="faint">.pgn files, one game or many each</span></p>`;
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
        if (!pgn.length) return toast(list.length ? "Only .pgn files can be imported." : "Nothing to import there.");
        importFiles(this, pgn);
      },
    };
    for (const [k, fn] of Object.entries(on)) addEventListener(k, fn, { signal: this.ac.signal });
    this.ac.signal.addEventListener("abort", () => veil.remove());
  }

  destroy() {
    clearTimeout(this.qTimer);
    this.seq++;
    this.ac.abort();
  }
}

// ── a table row. Every value from a game goes through esc(). ──
function rowHTML(r, i) {
  const elo = (n) => (n ? ` <span class="faint num">${n}</span>` : "");
  const tc = tcText(r.timeControl);
  return `<tr data-i="${i}">` +
    `<td class="num"><a href="#/analyse/${encodeURIComponent(r.id)}" tabindex="-1">${esc(shortDate(r.date))}</a></td>` +
    `<td class="c-player">${esc(r.white || "?")}${elo(r.whiteElo)}</td>` +
    `<td class="c-player">${esc(r.black || "?")}${elo(r.blackElo)}</td>` +
    `<td class="num c-res">${esc(resultText(r.result))}</td>` +
    `<td class="c-open">${r.opening ? esc(r.opening) : `<span class="faint">—</span>`}${r.eco ? ` <span class="faint num nw">${esc(r.eco)}</span>` : ""}</td>` +
    `<td class="c-speed">${esc(cap(r.speed))}${tc ? ` <span class="faint num">${esc(tc)}</span>` : ""}</td>` +
    `<td class="c-moves num">${Math.ceil(r.plies / 2)}</td>` +
    `<td class="c-acc faint">—</td></tr>`;
}

// the OPENING menu: the five ECO volumes, then each ECO code seen, with an opening name when one is known
function ecoOptions(list, names, cur) {
  const complete = list.length < 50;  // the server sends the top 50 codes: a volume's sum is only exact below that
  const vol = {};
  for (const x of list) vol[x.value[0]] = (vol[x.value[0]] || 0) + x.count;
  const out = Object.keys(VOLUMES).filter((v) => vol[v] || cur === v)
    .map((v) => ({ value: v, text: `${v} · ${VOLUMES[v]}`, note: complete && vol[v] ? vol[v].toLocaleString("en-GB") : "" }));
  const codes = [...list].sort((a, b) => a.value.localeCompare(b.value));
  for (const x of codes) out.push({ value: x.value, text: names[x.value] ? `${x.value} · ${trim(names[x.value], 34)}` : x.value, note: x.count.toLocaleString("en-GB") });
  if (cur && !out.some((o) => o.value === cur)) out.push({ value: cur, text: cur });
  return out;
}

// ── importing: PGN text goes to the server as it is; it splits, checks and dedupes ──
async function importTexts(lib, items) {  // items: [{ name, text }]
  const sum = { added: [], duplicates: [], errors: [] };
  for (const it of items) {
    if (!it.text.trim()) {
      sum.errors.push({ file: it.name, game: 0, line: 0, message: "There's nothing in this file." });
      continue;
    }
    try {
      const r = await api("/api/games/import", { method: "POST", body: { pgn: it.text } });
      sum.added.push(...r.added);
      sum.duplicates.push(...r.duplicates);
      sum.errors.push(...r.errors.map((x) => ({ ...x, file: it.name })));
    } catch (err) {
      sum.errors.push({ file: it.name, game: 0, line: 0, message: err.message });
    }
  }
  report(lib, sum, items.length > 1 || !!items[0]?.name);
}

async function importFiles(lib, files) {
  if (!files.length) return;
  toast(files.length === 1 ? `Reading ${files[0].name}…` : `Reading ${files.length} files…`);
  const items = await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text().catch(() => "") })));
  importTexts(lib, items);
}

// "38 added · 2 duplicates"; a single new game opens; problems open a list naming the game and the line
function report(lib, { added, duplicates, errors }, byFile) {
  const parts = [];
  if (added.length) parts.push(`${added.length.toLocaleString("en-GB")} added`);
  if (duplicates.length) parts.push(`${duplicates.length.toLocaleString("en-GB")} ${duplicates.length === 1 ? "duplicate" : "duplicates"}`);
  if (errors.length) parts.push(`${errors.length} couldn't be read`);
  if (!parts.length) parts.push("No games found");
  if (added.length === 1 && !duplicates.length && !errors.length) {
    toast("1 game added. Here it is.");
    app.go("analyse", added[0]);
    return;
  }
  toast(parts.join(" · "));
  if (lib && added.length) lib.refresh();
  if (errors.length) showErrors(errors, byFile);
}

function showErrors(errors, byFile) {
  const body = el("div", "imp-errors");
  body.appendChild(el("p", "faint", errors.length === 1 ? "This game was left out; the rest were imported." : "These games were left out; the rest were imported."));
  const table = el("table"), head = el("tr");
  const cols = byFile ? ["File", "Game", "Line", "Problem"] : ["Game", "Line", "Problem"];
  cols.forEach((c) => head.appendChild(el("th", null, c)));
  table.appendChild(el("thead")).appendChild(head);
  const tb = table.appendChild(el("tbody"));
  for (const x of errors) {
    const tr = el("tr");
    if (byFile) tr.appendChild(el("td", null, x.file || ""));
    tr.append(el("td", "num", x.game ? String(x.game) : "—"), el("td", "num", x.line ? String(x.line) : "—"), el("td", null, x.message));
    tb.appendChild(tr);
  }
  body.appendChild(table);
  dialog({ title: errors.length === 1 ? "1 game couldn't be read" : `${errors.length} games couldn't be read`, body, cls: "imp-dlg" });
}

// Paste PGN: a dialog with a text area. Ctrl+Enter imports.
async function pastePGN(lib) {
  const body = el("div", "imp-paste");
  const ta = el("textarea", "field imp-ta");
  ta.placeholder = "[Event \"…\"]\n\n1. e4 e5 2. Nf3 …\n\nOne game or many.";
  ta.spellcheck = false;
  ta.setAttribute("aria-label", "PGN");
  body.append(ta, el("p", "faint imp-hint", "Ctrl+Enter imports."));
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ta.closest("dialog").querySelector(".ask-row .do")?.click(); }
  });
  const go = dialog({ title: "Paste PGN", body, picks: [["+ Import", "do add", true]], cls: "imp-dlg" });
  ta.focus();
  if (!(await go)) return;
  if (!ta.value.trim()) return toast("Nothing to import.");
  importTexts(lib, [{ name: "", text: ta.value }]);
}

// Paste FEN: a position, checked by chess.js, opens on the analysis board
async function pasteFEN(text = "", problem = "") {
  const body = el("div", "imp-fen");
  const input = el("input", "field num");
  input.value = text;
  input.placeholder = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
  input.setAttribute("aria-label", "FEN");
  input.spellcheck = false;
  input.autocomplete = "off";
  body.appendChild(input);
  if (problem) body.appendChild(el("p", "imp-bad", problem));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); input.closest("dialog").querySelector(".ask-row .do")?.click(); }
  });
  const go = dialog({ title: "Paste FEN", text: "A position to analyse, as FEN.", body, picks: [["Analyse", "do", true]], cls: "imp-dlg" });
  input.focus();
  input.select();
  if (!(await go)) return;
  const fen = fullFen(input.value);
  if (!fen) return;
  const ok = validateFen(fen);
  if (!ok.ok) return pasteFEN(input.value, "That isn't a position: " + ok.error.replace(/^Invalid FEN: /, "").replace(/\.?$/, "."));
  app.go("analyse", "fen", fen);
}
// a FEN with its move counters missing gets them, so "… w KQkq -" is fine
export function fullFen(s) {
  const t = String(s || "").trim().split(/\s+/).filter(Boolean);
  if (!t.length) return "";
  if (t.length === 1) t.push("w");
  if (t.length === 2) t.push("-");
  if (t.length === 3) t.push("-");
  if (t.length === 4) t.push("0");
  if (t.length === 5) t.push("1");
  return t.join(" ");
}

// ── words for values ──
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "2026.11.28" → "28 Nov 2026"; "2026.??.??" → "2026"
export function longDate(d) {
  const [y, m, day] = String(d || "").split(".");
  if (!/^\d{4}$/.test(y || "")) return "";
  if (!/^\d\d$/.test(m || "")) return y;
  return (/^\d\d$/.test(day || "") ? +day + " " : "") + MONTHS[+m - 1] + " " + y;
}
// "2026.11.28" → "2026-11-28", the table's sortable form
function shortDate(d) {
  if (!d) return "—";
  return d.replace(/\./g, "-").replace(/-\?\?/g, "");
}
export function resultText(r) {
  return r === "1/2-1/2" ? "½–½" : r === "1-0" ? "1–0" : r === "0-1" ? "0–1" : "*";
}
// "300+3" → "5+3" (minutes + seconds), as players say it; "-" → ""
export function tcText(tc) {
  const m = /^(\d+)\+(\d+)$/.exec(tc || "");
  if (!m) return "";
  const base = +m[1];
  const min = { 15: "¼", 30: "½", 45: "¾" }[base] || (base % 60 ? (base / 60).toFixed(1) : String(base / 60));
  return `${min}+${m[2]}`;
}
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
const trim = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// ── the library's keys (registered once; they act on the library on screen) ──
const on = (fn) => () => lib && fn(lib);
const notOnControl = () => !document.activeElement?.closest?.("button, a, input, textarea");
key({ keys: ["j"], label: "Next game in the table", group: "Library", view: "library", run: on((l) => l.step(1)) });
key({ keys: ["k"], label: "Previous game in the table", group: "Library", view: "library", run: on((l) => l.step(-1)) });
key({ keys: ["Enter"], label: "Open the game under the cursor", group: "Library", view: "library", when: () => lib && lib.at >= 0 && notOnControl(), run: on((l) => l.open()) });
key({ keys: ["f"], label: "Filter the games", group: "Library", view: "library", run: on((l) => { const q = l.$("[data-q]"); if (!q.closest("[hidden]")) { q.focus(); q.select(); } }) });
key({ keys: ["c"], label: "Clear filters", group: "Library", view: "library", run: on((l) => l.clear()) });
key({ keys: ["s"], label: "Sort by the next column", group: "Library", view: "library", run: on((l) => l.nextSort()) });
key({ keys: ["r"], label: "Reverse the order", group: "Library", view: "library", run: on((l) => l.reverse()) });
key({ keys: ["n"], label: "Show the next 100 games", group: "Library", view: "library", run: on((l) => l.more()) });
key({ keys: ["i"], label: "Import: paste PGN or FEN, choose files", group: "Library", view: "library", run: on((l) => { const b = l.$("[data-import]"); b.focus(); b.click(); }) });

// The title. Allo is variable in weight (wght 100–900) and roundness (ROND 0–100): the title rests heavy and round, and
// thins in a wave from left to right as the page scrolls. It moves only with the scroll. The top bar's name gains
// weight and rounds off as the title leaves (from the VOPUS Design Changelog).
function thinTitle(h, hero, brand) {
  const REST = 900, THIN = 100;
  const spacing = (w) => (-0.045 + (0.045 * (w - THIN)) / (REST - THIN)).toFixed(4) + "em";  // heavy letters get room; thin ones close up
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
    const p = clamp(scrollY / (hero.offsetHeight * 0.55)), n = L.length;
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
