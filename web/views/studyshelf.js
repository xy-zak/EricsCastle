// The shelf (#/study): every study in one table, with a search and filters for language, topic and source, kept in
// the address (#/study/q=endgame&language=de) so reload, back and forward keep them. Import (choose, drop, paste) and
// Add from Lichess are in studyimport.js; deleting, with Undo, in studykit.js. Below the table is the catalogue (step 9): the
// curated studies not fetched yet, each with a button to get it, which a box in the controls hides. renderShelf draws it
// into the view and returns its cleanup.
import { app } from "../state.js";
import { api, el, esc, button, dropdown, toast } from "../ui.js";
import { isoDate } from "../words.js";
import { t, th, num } from "../i18n/i18n.js";
import { TOPICS, SOURCES, topicName, sourceName, sourceCell, langName, studyTitle, deleteStudy, levelName, lichessURL } from "./studykit.js";
import { importDialog, lichessDialog, wikibooksDialog, dropFiles, pgnFiles } from "./studyimport.js";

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

// the box that hides the catalogue is a convenience for this browser: kept in localStorage, shown the first time
const CAT_KEY = "ericscastle.study.catalogue";
const catShown = () => { try { return localStorage.getItem(CAT_KEY) !== "0"; } catch { return true; } };
const saveCatShown = (on) => { try { localStorage.setItem(CAT_KEY, on ? "1" : "0"); } catch { /* private window: the box still works until the page is left */ } };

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
    this.catAll = [];  // the catalogue's entries not fetched yet (the list route gives them with the studies, local: false)
    this.cat = [];  // the ones the search and filters let through
    this.catOn = catShown();
    root.innerHTML = `
      <section class="page st-head">
        <p class="label faint">${th("app.view.study")}</p>
        <h1 class="page-h">${th("study.title")}</h1>
        <p class="lede">${th("study.lede")}</p>
        <p class="row st-act">
          <button class="do go" type="button" data-import data-tip="${esc(t("study.importTip"))}">${th("study.import")}</button>
          <button class="do go" type="button" data-lichess data-tip="${esc(t("study.addLichessTip"))}">${th("study.addLichess")}</button>
          <button class="do go" type="button" data-wikibooks data-tip="${esc(t("study.addWikibooksTip"))}">${th("study.addWikibooks")}</button>
        </p>
      </section>
      <section class="pad st-shelf" data-shelf>
        <div class="st-controls" data-controls hidden>
          <label class="top-q st-q" data-qbox></label>
          <div class="st-filters" role="group" aria-label="${esc(t("study.filters"))}" data-filters></div>
        </div>
        <p class="st-count faint" data-count role="status" aria-live="polite"></p>
        <div data-body><p class="faint">${th("study.loading")}</p></div>
      </section>
      <section class="st-catalogue" data-catalogue hidden></section>`;
    this.$("[data-import]").addEventListener("click", () => importDialog(() => this.fresh()));
    this.$("[data-lichess]").addEventListener("click", () => lichessDialog(() => this.fresh()));
    this.$("[data-wikibooks]").addEventListener("click", () => wikibooksDialog(() => this.fresh()));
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
      this.take(all.studies || [], list ? list.studies || [] : null);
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
      this.take(anyFilter(this.f) ? null : r.studies || [], r.studies || []);
    } catch (err) {
      if (n === this.seq && !this.ac.signal.aborted) this.fail(err);
      return;
    }
    this.draw();
  }
  // the answers: all (null: keep what we have) and list (null: the same as all), each with the studies on the shelf and the
  // catalogue's entries (local: false) together; they are told apart here
  take(all, list) {
    if (all) {
      this.rawAll = all;
      this.all = all.filter((s) => s.local !== false);
      this.catAll = all.filter((s) => s.local === false);
    }
    const shown = list || this.rawAll;
    this.list = shown.filter((s) => s.local !== false);
    this.cat = shown.filter((s) => s.local === false);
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
    const codes = [...new Set(this.rawAll.map((s) => s.language).filter(Boolean))];
    if (this.f.language && this.f.language !== "none" && !codes.includes(this.f.language)) codes.push(this.f.language);
    codes.sort((a, b) => langName(a).localeCompare(langName(b)));
    const unset = this.rawAll.some((s) => !s.language) || this.f.language === "none";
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
    if (this.catAll.length) {
      const on = el("label", "check st-f st-f-end st-cat-on");
      const box = el("input");
      box.type = "checkbox";
      box.checked = this.catOn;
      box.dataset.catToggle = "";
      box.addEventListener("change", () => {
        this.catOn = box.checked;
        saveCatShown(this.catOn);
        this.drawCatalogue();
      });
      on.append(box, t("study.cat.show"));
      on.dataset.tip = t("study.cat.showTip");
      slots.push(on);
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
    this.$("[data-controls]").hidden = empty && !this.catAll.length;  // the catalogue has something to search too
    this.drawCatalogue();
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
  // ── the catalogue: the curated studies not on the shelf, as a table of their own below the studies ──
  drawCatalogue() {
    const sec = this.$("[data-catalogue]");
    const show = this.catAll.length && (this.catOn || this.f.source === "catalogue");
    sec.hidden = !show;
    if (!show) return sec.replaceChildren();
    const head = el("h2", "bar", t("study.cat.title"));
    const lede = el("p", "lede st-cat-lede", t("study.cat.lede"));
    const inner = el("div", "pad st-cat");
    const n = this.cat.length;
    const count = el("p", "st-count faint", anyFilter(this.f) ? t("study.cat.countOf", { n: num(n), total: num(this.catAll.length) }) : t("study.cat.count", { n, count: num(n) }));
    count.dataset.catCount = "";
    inner.append(lede, count);
    if (n) inner.appendChild(this.catTable());
    else inner.appendChild(el("p", "faint st-cat-none", t("study.cat.none")));
    sec.replaceChildren(head, inner);
  }
  catTable() {
    const wrap = el("div", "st-scroll");
    const table = el("table", "st-table st-cat-table");
    const cols = [["c-title", t("study.col.title")], ["c-author", t("study.col.author")], ["c-lang", t("study.col.language")], ["c-topics", t("study.col.topics")], ["c-level", t("study.col.level")]];
    const head = el("tr");
    for (const [cls, label] of cols) head.appendChild(Object.assign(el("th", cls, label), { scope: "col" }));
    head.appendChild(el("th", "c-act")).appendChild(el("span", "sr", t("study.cat.get")));
    table.appendChild(el("thead")).appendChild(head);
    const tb = table.appendChild(el("tbody"));
    for (const e of this.cat) tb.appendChild(this.catRow(e));
    wrap.appendChild(table);
    return wrap;
  }
  catRow(e) {
    const tr = el("tr");
    tr.dataset.entry = e.catalogue;
    const cell = (cls, ...kids) => {
      const td = el("td", cls);
      td.append(...kids);
      tr.appendChild(td);
      return td;
    };
    const title = el("span", "st-title-txt", studyTitle(e));
    const note = el("span", "st-notyet faint", t("study.cat.notYet"));
    const open = el("a", "st-ext st-cat-open", t("study.cat.view"));
    open.href = lichessURL(e);
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    open.dataset.tip = t("study.openOnLichess");
    const top = el("span", "st-cat-t");
    top.append(title, " ", note);
    const td = cell("c-title", top);
    if (e.description) td.appendChild(el("span", "st-desc faint", e.description));
    td.appendChild(open);
    cell("c-author", e.author || "—");
    cell("c-lang", e.language ? langName(e.language) : "—");
    cell("c-topics", (e.topics || []).map(topicName).join(", ") || "—");
    cell("c-level nw", e.level ? levelName(e.level) : "—").dataset.level = e.level || "";
    const get = button(t("study.cat.get"), () => this.getEntry(e, get), "do go st-get");
    get.setAttribute("aria-label", t("study.cat.getLabel", { title: studyTitle(e) }));
    get.dataset.tip = t("study.cat.getTip");
    get.dataset.get = "";
    cell("c-act", get);
    return tr;
  }
  // one click: fetched like a link is, and then the row is the study on the shelf
  async getEntry(e, btn) {
    btn.disabled = true;
    btn.textContent = t("study.cat.getting");
    let r;
    try {
      r = await api("/api/studies/catalogue/" + encodeURIComponent(e.catalogue), { method: "POST" });
    } catch (err) {
      if (this.ac.signal.aborted) return;
      btn.disabled = false;
      btn.textContent = t("study.cat.get");
      return toast(err.message);
    }
    toast(t(r.existing ? "study.li.existing" : "study.li.added", { title: studyTitle(r.study) }));
    if (this.ac.signal.aborted) return;
    await this.fresh();
    this.$(`tr[data-id="${CSS.escape(r.study.id)}"] .st-title`)?.focus();
  }

  emptyState() {
    const box = el("div", "empty st-empty");
    box.append(el("p", "empty-big", t("study.empty")), el("p", "lede", t("study.emptyText")));
    const row = el("p", "row");
    const imp = button(t("study.import"), () => importDialog(() => this.fresh()), "do go");
    const li = button(t("study.addLichess"), () => lichessDialog(() => this.fresh()), "do go");
    const wb = button(t("study.addWikibooks"), () => wikibooksDialog(() => this.fresh()), "do go");
    row.append(imp, li, wb);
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
