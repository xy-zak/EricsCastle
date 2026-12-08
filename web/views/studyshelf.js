// The shelf (#/study): every study in one table, with a search and filters for language, topic and source, kept in
// the address (#/study/q=endgame&language=de) so reload, back and forward keep them. Import (choose, drop, paste) and
// Add from Lichess are in studyimport.js; deleting, with Undo, in studykit.js. renderShelf draws it into the view and
// returns its cleanup.
import { app } from "../state.js";
import { api, el, esc, button, dropdown } from "../ui.js";
import { isoDate } from "../words.js";
import { t, th, num } from "../i18n/i18n.js";
import { TOPICS, SOURCES, topicName, sourceName, sourceCell, langName, studyTitle, deleteStudy } from "./studykit.js";
import { importDialog, lichessDialog, dropFiles, pgnFiles } from "./studyimport.js";

const FILTERS = ["q", "language", "topic", "source"];

// the address's filters ("q=endgame&language=de") as an object; a topic or source the shelf doesn't have is dropped
function parseFilters(qs) {
  const p = new URLSearchParams(qs), f = {};
  for (const k of FILTERS) f[k] = (p.get(k) || "").trim();
  if (!TOPICS.includes(f.topic)) f.topic = "";
  if (!SOURCES.includes(f.source)) f.source = "";
  return f;
}
function query(f) {
  const p = new URLSearchParams();
  for (const k of FILTERS) if (f[k]) p.set(k, f[k]);
  return p.toString();
}
const anyFilter = (f) => FILTERS.some((k) => f[k]);

export function renderShelf(root, qs) {
  const shelf = new Shelf(root, parseFilters(qs));
  return () => shelf.destroy();
}

class Shelf {
  constructor(root, f) {
    this.root = root;
    this.f = f;
    this.ac = new AbortController();
    this.seq = 0;
    this.all = null;  // every study on the shelf (for the empty state and the language filter's choices)
    this.list = null;  // the ones the search and filters let through
    root.innerHTML = `
      <section class="page st-head">
        <p class="label faint">${th("app.view.study")}</p>
        <h1 class="page-h">${th("study.title")}</h1>
        <p class="lede">${th("study.lede")}</p>
        <p class="row st-act">
          <button class="do go" type="button" data-import data-tip="${esc(t("study.importTip"))}">${th("study.import")}</button>
          <button class="do go" type="button" data-lichess data-tip="${esc(t("study.addLichessTip"))}">${th("study.addLichess")}</button>
        </p>
      </section>
      <section class="pad st-shelf" data-shelf>
        <div class="st-controls" data-controls hidden>
          <label class="top-q st-q" data-qbox></label>
          <div class="st-filters" role="group" aria-label="${esc(t("study.filters"))}" data-filters></div>
        </div>
        <p class="st-count faint" data-count role="status" aria-live="polite"></p>
        <div data-body><p class="faint">${th("study.loading")}</p></div>
      </section>`;
    this.$("[data-import]").addEventListener("click", () => importDialog(() => this.fresh()));
    this.$("[data-lichess]").addEventListener("click", () => lichessDialog(() => this.fresh()));
    this.search();
    this.dropZone();
    document.addEventListener("studies", () => this.fresh(), { signal: this.ac.signal });
    this.fresh();
  }
  $(sel) { return this.root.querySelector(sel); }

  // ── the data: the whole shelf, and what the filters let through (the same request when there are none) ──
  async fresh() {
    const n = ++this.seq;
    try {
      const [all, list] = await Promise.all([
        api("/api/studies"),
        anyFilter(this.f) ? api("/api/studies?" + query(this.f)) : null,
      ]);
      if (n !== this.seq || this.ac.signal.aborted) return;
      this.all = all.studies || [];
      this.list = list ? list.studies || [] : this.all;
    } catch (err) {
      if (n === this.seq && !this.ac.signal.aborted) this.fail(err);
      return;
    }
    this.filters();
    this.draw();
  }
  async reload() {
    const n = ++this.seq;
    try {
      const r = await api("/api/studies" + (anyFilter(this.f) ? "?" + query(this.f) : ""));
      if (n !== this.seq || this.ac.signal.aborted) return;
      this.list = r.studies || [];
      if (!anyFilter(this.f)) this.all = this.list;
    } catch (err) {
      if (n === this.seq && !this.ac.signal.aborted) this.fail(err);
      return;
    }
    this.draw();
  }
  fail(err) {
    this.$("[data-body]").replaceChildren(el("p", "st-bad", err.message));
  }

  // ── the search and the filters ──
  search() {
    const box = this.$("[data-qbox]");
    const q = el("input", "field");
    q.type = "search";
    q.placeholder = t("study.search");
    q.setAttribute("aria-label", t("study.search"));
    q.autocomplete = "off";
    q.spellcheck = false;
    q.value = this.f.q;
    q.dataset.q = "";
    box.dataset.tip = t("study.searchTip");
    box.classList.toggle("on", !!this.f.q);
    box.appendChild(q);
    this.q = q;
    this.qBox = box;
    q.addEventListener("input", () => {
      clearTimeout(this.qTimer);
      this.qTimer = setTimeout(() => this.setFilter("q", q.value.trim(), { typing: true }), 220);
    }, { signal: this.ac.signal });
    q.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      clearTimeout(this.qTimer);
      this.setFilter("q", q.value.trim(), { typing: true });
    }, { signal: this.ac.signal });
  }
  // the three dropdowns: language (every language on the shelf, by name, and Not set when some have none), topic, source
  filters() {
    const box = this.$("[data-filters]");
    this.dd = {};
    const codes = [...new Set(this.all.map((s) => s.language).filter(Boolean))];
    if (this.f.language && this.f.language !== "none" && !codes.includes(this.f.language)) codes.push(this.f.language);
    codes.sort((a, b) => langName(a).localeCompare(langName(b)));
    const unset = this.all.some((s) => !s.language) || this.f.language === "none";
    const opts = {
      language: [{ value: "", text: t("study.f.all") }, ...codes.map((c) => ({ value: c, text: langName(c) })), ...(unset ? [{ value: "none", text: t("study.f.notSet") }] : [])],
      topic: [{ value: "", text: t("study.f.all") }, ...TOPICS.map((k) => ({ value: k, text: topicName(k) }))],
      source: [{ value: "", text: t("study.f.all") }, ...SOURCES.map((k) => ({ value: k, text: sourceName(k) }))],
    };
    const slots = [];
    for (const name of ["language", "topic", "source"]) {
      const label = t("study.f." + name);
      const d = dropdown(opts[name], this.f[name], { name: label, cls: "st-dd" });
      d.dataset.filter = name;
      d.addEventListener("change", () => this.setFilter(name, d.value));
      this.dd[name] = d;
      const f = el("div", "st-f");
      f.append(el("span", "label faint st-f-l", label), d);
      slots.push(f);
    }
    const clear = el("div", "st-f st-f-end");
    this.clearBtn = button(t("study.f.clear"), () => this.clear(), "inl");
    this.clearBtn.dataset.clear = "";
    clear.appendChild(this.clearBtn);
    slots.push(clear);
    box.replaceChildren(...slots);
    this.marks();
  }
  // a filter in use is ink and bold, as the library's are
  marks() {
    for (const name of ["language", "topic", "source"]) this.dd?.[name]?.classList.toggle("on", !!this.f[name]);
    if (this.clearBtn) this.clearBtn.hidden = !anyFilter(this.f);
    this.qBox.classList.toggle("on", !!this.f.q);
  }
  setFilter(name, value, { typing = false } = {}) {
    if (this.f[name] === value) return;
    this.f[name] = value;
    this.address(typing);
    this.marks();
    if (this.all) this.reload();
    else this.fresh();
  }
  clear() {
    for (const k of FILTERS) this.f[k] = "";
    this.q.value = "";
    for (const name in this.dd) this.dd[name].value = "";
    this.address(false);
    this.marks();
    if (this.all) this.reload();
    else this.fresh();
  }
  address(replace) {
    const qs = query(this.f);
    app.setArgs(qs ? [qs] : [], { replace });
  }

  // ── drawing: the empty shelf, a filter that matches nothing, or the table ──
  draw() {
    const body = this.$("[data-body]"), empty = !this.all.length;
    this.$("[data-controls]").hidden = empty;
    const count = this.$("[data-count]");
    if (empty) {
      count.textContent = "";
      body.replaceChildren(this.emptyState());
      return;
    }
    const n = this.list.length;
    count.textContent = anyFilter(this.f) ? t("study.countOf", { n: num(n), total: t("study.count", { n: this.all.length, count: num(this.all.length) }) }) : t("study.count", { n, count: num(n) });
    if (!n) {
      const none = el("div", "st-none");
      none.append(el("p", "empty-big", t("study.none")), el("p", "lede", t("study.noneText")));
      none.appendChild(button(t("study.f.clear"), () => this.clear(), "bk"));
      body.replaceChildren(none);
      return;
    }
    body.replaceChildren(this.table());
  }
  emptyState() {
    const box = el("div", "empty st-empty");
    box.append(el("p", "empty-big", t("study.empty")), el("p", "lede", t("study.emptyText")));
    const row = el("p", "row");
    const imp = button(t("study.import"), () => importDialog(() => this.fresh()), "do go");
    const li = button(t("study.addLichess"), () => lichessDialog(() => this.fresh()), "do go");
    row.append(imp, li);
    box.appendChild(row);
    return box;
  }
  table() {
    const wrap = el("div", "st-scroll");
    const table = el("table", "st-table");
    const cols = [
      ["c-title", t("study.col.title")], ["c-author", t("study.col.author")], ["c-lang", t("study.col.language")], ["c-topics", t("study.col.topics")],
      ["c-ch num", t("study.col.chapters")], ["c-src", t("study.col.source")], ["c-added", t("study.col.added")], ["c-read", t("study.col.lastRead")],
    ];
    const head = el("tr");
    for (const [cls, label] of cols) head.appendChild(Object.assign(el("th", cls, label), { scope: "col" }));
    head.appendChild(el("th", "c-act")).appendChild(el("span", "sr", t("study.deleteTip")));
    table.appendChild(el("thead")).appendChild(head);
    const tb = table.appendChild(el("tbody"));
    for (const s of this.list) tb.appendChild(this.row(s));
    wrap.appendChild(table);
    return wrap;
  }
  row(s) {
    const tr = el("tr");
    tr.dataset.id = s.id;
    const cell = (cls, ...kids) => {
      const td = el("td", cls);
      td.append(...kids);
      tr.appendChild(td);
      return td;
    };
    const a = el("a", "st-title", studyTitle(s));
    a.href = "#/study/" + encodeURIComponent(s.id);
    cell("c-title", a);
    cell("c-author", s.author || "—");
    cell("c-lang", s.language ? langName(s.language) : "—");
    cell("c-topics", (s.topics || []).map(topicName).join(", ") || "—");
    cell("c-ch num", num(s.chapters ?? 0)).dataset.l = t("study.col.chapters");  // (the phone's card says what the number is)
    cell("c-src", sourceCell(s));
    cell("c-added nw", s.added ? isoDate(s.added) || "—" : "—");
    cell("c-read nw", s.place?.at ? isoDate(s.place.at) || "—" : "—");  // where the reader last stood
    const del = button(t("study.delete"), async () => {
      if (await deleteStudy(s)) this.fresh();
    }, "do stop st-del");
    del.setAttribute("aria-label", t("study.deleteLabel", { title: studyTitle(s) }));
    del.dataset.tip = t("study.deleteTip");
    cell("c-act", del);
    return tr;
  }

  // ── drop .pgn files anywhere on the shelf: a dashed outline while something is dragged over; they open the Import
  //    dialog, or join it when it is open ──
  dropZone() {
    const veil = el("div", "st-drop");
    veil.innerHTML = `<p><span class="label">${th("study.imp.drop")}</span><span class="faint">${th("study.imp.dropNote")}</span></p>`;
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
        const pgn = pgnFiles(e.dataTransfer.files);
        if (pgn.length) dropFiles(pgn, () => this.fresh());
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
