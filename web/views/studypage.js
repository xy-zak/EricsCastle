// A study's page (#/study/<id>): its details (title, author, language, topics, source, licence and the link to
// lichess.org), the chapters as a list (each name a link to the reader, #/study/<id>/<chapter>, the ones read marked),
// and Continue reading (or Start reading), Edit, Download PGN and Delete. A study from Lichess also says when it was
// fetched, whether it has changed on Lichess since (a HEAD, GET /api/studies/<id>/source), and has Fetch again (POST
// .../refresh). When a fetched-again study dropped chapters that had notes of Eric's, the notes are kept and listed at
// the end (the study's `orphans`), with one button to remove them (DELETE .../orphans). renderStudy draws the page into
// the view and returns its cleanup.
import { app, fairLocked, fairSentence } from "../state.js";
import { api, el, button, toast, ask, extLink } from "../ui.js";
import { START } from "../position.js";
import { movesOf } from "../words.js";
import { t, num } from "../i18n/i18n.js";
import { langName, topicName, sourceName, lichessURL, studyTitle, chapterName, dateText, langPicker, topicBoxes, deleteStudy, field, submitButton, badLine } from "./studykit.js";

// the start position's placement: a chapter whose placement is exactly this is "from the start"
const START_PLACEMENT = START.split(" ")[0];

// a study that can be fetched again: from a link, an author's list or the catalogue
const fromLichess = (s) => (s.source?.kind === "lichess" || s.source?.kind === "catalogue") && !!s.source.study;

export function renderStudy(root, id) {
  const page = new Page(root, id);
  return () => page.destroy();
}

class Page {
  constructor(root, id) {
    this.root = root;
    this.id = id;
    this.ac = new AbortController();
    this.s = null;
    this.srcState = null;  // what Lichess said about the study's source: { changed: true | false | null } or { gone: true }; null before it has
    root.append(el("p", "pad faint", t("study.page.loading")));
    this.load();
  }
  async load() {
    let s;
    try {
      s = await api("/api/studies/" + encodeURIComponent(this.id), { signal: this.ac.signal });
    } catch (err) {
      if (this.ac.signal.aborted) return;
      return this.missing(err);
    }
    if (this.ac.signal.aborted) return;
    s.chapters = Array.isArray(s.chapters) ? s.chapters : [];
    this.s = s;
    this.draw();
    this.checkSource();
  }
  missing(err) {
    const box = el("section", "page st-head");
    box.append(this.back(), el("h1", "page-h", err.status === 404 ? t("study.page.missing") : err.message));
    this.root.replaceChildren(box);
  }
  back() {
    const p = el("p", "st-back"), a = el("a", "bk", t("study.page.back"));
    a.href = "#/study";
    a.dataset.back = "";
    p.appendChild(a);
    return p;
  }

  // ── the page: the head with its actions, the details, the chapters ──
  draw() {
    const s = this.s;
    document.title = studyTitle(s) + " · Eric's Castle";
    const head = el("section", "page st-head");
    const h1 = el("h1", "page-h", studyTitle(s));
    h1.dataset.title = "";
    head.append(this.back(), h1);
    if (s.author) head.appendChild(el("p", "lede", t("study.page.by", { author: s.author })));
    const act = el("p", "row st-act");
    const go = this.readButton();
    if (go) act.appendChild(go);
    const edit = button(t("study.page.edit"), () => this.edit(), "do");
    edit.dataset.edit = "";
    const dl = el("a", "bk", t("study.page.download"));
    dl.href = `/api/studies/${encodeURIComponent(s.id)}/pgn`;
    dl.setAttribute("download", "");
    dl.dataset.tip = t("study.page.downloadTip");
    dl.dataset.download = "";
    // the file is behind the fair-play lock (Eric's notes are an aid): during a Lichess game the click says so, rather
    // than saving the server's refusal as a file
    dl.addEventListener("click", (e) => { if (fairLocked()) { e.preventDefault(); toast(fairSentence()); } });
    const del = button(t("study.page.delete"), async () => {
      if (await deleteStudy(s)) app.go("study");
    }, "do stop");
    del.dataset.delete = "";
    act.append(edit, dl, del);
    head.appendChild(act);

    const about = el("section", "st-about");
    about.dataset.about = "";
    this.about = about;
    this.showMeta();
    this.orphanSec = el("section", "st-orphans");
    this.orphanSec.dataset.orphans = "";
    this.drawOrphans();
    this.root.replaceChildren(head, el("h2", "bar", t("study.page.about")), about, el("h2", "bar", t("study.page.chapters", { n: s.chapters.length, count: num(s.chapters.length) })), this.chapters(), this.orphanSec);
    this.head = head;
    this.h1 = h1;
    this.editBtn = edit;
  }

  // Continue reading: the chapter and move where the reader stopped; Start reading when it never has (or the chapter is
  // gone). A link, so it can be opened in a new tab; none for a study with no chapters.
  readButton() {
    const s = this.s, p = s.place;
    if (!s.chapters.length) return null;
    const at = p && s.chapters.some((c) => c.number === p.chapter) ? p : null;
    const a = el("a", "do go", t(at ? "study.page.continue" : "study.page.start"));
    a.href = at ? app.href("study", s.id, at.chapter, ...(at.path ? [at.path] : [])) : app.href("study", s.id, s.chapters[0].number);
    a.dataset.read = at ? "continue" : "start";
    if (at) a.dataset.tip = t("study.page.continueTip", { n: at.chapter });
    return a;
  }

  // the details, as a list of terms; a row with nothing to say is left out
  showMeta() {
    const s = this.s, src = s.source || {};
    const dl = el("dl", "st-meta");
    const row = (label, ...kids) => {
      const d = el("div", "st-m");
      const dd = el("dd");
      dd.append(...kids);
      d.append(el("dt", "label faint", label), dd);
      dl.appendChild(d);
    };
    if (s.author) row(t("study.page.author"), s.author);
    row(t("study.page.language"), s.language ? langName(s.language) : t("study.notSet"));
    row(t("study.page.topics"), (s.topics || []).map(topicName).join(", ") || t("study.page.none"));
    row(t("study.page.source"), sourceName(src.kind));
    const url = lichessURL(s);
    if (url) {
      row(t("study.page.lichess"), extLink(url, "st-ext", url.replace(/^https?:\/\//, "")));
    }
    if (s.licence) row(t("study.page.licence"), s.licence);
    if (s.added) row(t("study.page.added"), dateText(s.added));
    if (src.fetched) row(t("study.page.fetched"), dateText(src.fetched));
    if (src.modified) row(t("study.page.modified"), dateText(src.modified));
    this.about.replaceChildren(dl);
    if (fromLichess(s)) this.about.appendChild(this.sourceBox());
  }

  // ── a study from Lichess: asks (once per visit) whether it changed there since it was fetched ──
  async checkSource() {
    if (!fromLichess(this.s)) return;
    try {
      const r = await api(`/api/studies/${encodeURIComponent(this.id)}/source`, { signal: this.ac.signal });
      this.srcState = { changed: r.changed ?? null };
    } catch (err) {
      if (this.ac.signal.aborted) return;
      this.srcState = err.status === 404 ? { gone: true } : { changed: null };  // anything else (offline, busy): no word, Fetch again is still there
    }
    if (this.about?.isConnected && !this.about.querySelector("form")) this.showMeta();
  }
  // what the check found, and Fetch again
  sourceBox() {
    const box = el("div", "st-src");
    box.dataset.src = "";
    const st = this.srcState;
    const note = el("p", "st-src-n");
    note.setAttribute("role", "status");
    if (st?.gone) note.textContent = t("study.src.gone");
    else if (st?.changed === true) {
      note.textContent = t("study.src.changed");
      note.classList.add("st-src-changed");
      note.dataset.changed = "";
    } else if (st?.changed === false) {
      note.textContent = t("study.src.same");
      note.classList.add("faint");
    }
    const again = button(t("study.src.again"), () => this.refresh(again, note), st?.changed ? "do go" : "bk");
    again.dataset.refresh = "";
    again.dataset.tip = t("study.src.againTip");
    box.append(note, again);
    return box;
  }
  async refresh(btn, note) {
    btn.disabled = true;
    btn.textContent = t("study.src.fetching");
    let r;
    try {
      r = await api(`/api/studies/${encodeURIComponent(this.id)}/refresh`, { method: "POST", signal: this.ac.signal });
    } catch (err) {
      if (this.ac.signal.aborted) return;
      btn.disabled = false;
      btn.textContent = t("study.src.again");
      note.textContent = err.message;
      note.classList.add("st-bad");
      return;
    }
    if (this.ac.signal.aborted) return;
    toast(t(r.changed ? "study.src.fetchedNew" : "study.src.fetchedSame", { title: studyTitle(r.study) }));
    this.srcState = { changed: false };
    await this.load();
  }

  // ── Edit: the title, language and topics, saved by PATCH; a refusal said in place ──
  edit() {
    const s = this.s;
    this.editBtn.hidden = true;
    const form = el("form", "st-form st-edit");
    form.noValidate = true;
    const title = el("input", "field");
    title.id = "st-edit-title";
    title.value = s.title || "";
    title.autocomplete = "off";
    const lang = langPicker(s.language || "");
    const topics = topicBoxes(s.topics || []);
    const fields = el("div", "st-fields");
    field(fields, t("study.imp.titleField"), title, { forId: title.id });
    field(fields, t("study.imp.language"), lang.el);
    field(fields, t("study.imp.topics"), topics.el);
    const save = submitButton(t("study.page.save"));
    const { bad, say } = badLine();
    const row = el("div", "st-edit-row");
    row.append(save, button(t("app.cancel"), () => this.cancelEdit(), "bk"));
    form.append(fields, bad, row);
    this.about.replaceChildren(form);
    title.focus();
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = lang.value();
      if (code === null) return;
      save.disabled = true;
      say("");
      try {
        const r = await api("/api/studies/" + encodeURIComponent(s.id), { method: "PATCH", body: { title: title.value.trim(), language: code, topics: topics.value() } });
        const { chapters, ...rest } = r || {};
        Object.assign(this.s, rest, { title: title.value.trim(), language: code, topics: topics.value() });
        if (Array.isArray(chapters)) this.s.chapters = chapters;
      } catch (err) {
        save.disabled = false;
        return say(err.message);
      }
      this.cancelEdit();
      this.h1.textContent = studyTitle(this.s);
      document.title = studyTitle(this.s) + " · Eric's Castle";
    });
  }
  cancelEdit() {
    this.editBtn.hidden = false;
    this.showMeta();
    this.editBtn.focus();
  }

  // ── the chapters: number (with a quiet tick when it has been read), name (a link to the reader at #/study/<id>/<n>),
  //    which side the board is seen from, the position it starts from, the mainline's length in moves, the opening ──
  chapters() {
    const s = this.s;
    if (!s.chapters.length) return el("p", "pad faint", t("study.page.noChapters"));
    const wrap = el("div", "pad st-scroll");
    const table = el("table", "st-table st-chapters");
    const head = el("tr");
    for (const [cls, label] of [["num", t("study.ch.number")], ["", t("study.ch.name")], ["c-seen", t("study.ch.seen")], ["c-pos", t("study.ch.position")], ["num c-moves", t("study.ch.moves")], ["c-open", t("study.ch.opening")]]) {
      head.appendChild(Object.assign(el("th", cls, label), { scope: "col" }));
    }
    table.appendChild(el("thead")).appendChild(head);
    const tb = table.appendChild(el("tbody"));
    const read = new Set(s.readChapters || []);
    for (const c of s.chapters) {
      const tr = el("tr");
      tr.dataset.chapter = c.number;
      const fresh = !c.start || c.start.split(" ")[0] === START_PLACEMENT;  // the game's own start, not a set position
      const black = (c.start || "").split(" ")[1] === "b";
      const open = [c.eco, c.opening].filter((x) => x && x !== "?").join(" · ");
      const cell = (cls, what) => {
        const td = tr.appendChild(el("td", cls));
        td.append(what);
        return td;
      };
      const n = cell("num", String(c.number));
      if (read.has(c.number)) {
        tr.classList.add("read");
        const mark = el("span", "st-read", "✓");
        mark.setAttribute("role", "img");
        mark.setAttribute("aria-label", t("study.ch.read"));
        mark.dataset.tip = t("study.ch.read");
        n.appendChild(mark);
      }
      const name = el("a", "st-title", chapterName(c));
      name.href = app.href("study", s.id, c.number);
      cell("c-name", name);
      cell("c-seen", t(c.orientation === "black" ? "study.ch.sideBlack" : "study.ch.sideWhite"));
      cell("c-pos", fresh ? t("study.ch.start") : t(black ? "study.ch.black" : "study.ch.white"));
      cell("num c-moves", c.plies ? num(movesOf(c.plies)) : "—");
      cell("c-open", open || "—");
      tb.appendChild(tr);
    }
    wrap.appendChild(table);
    return wrap;
  }

  // ── the notes kept from chapters a fetch again removed: their words, and one button that removes them (after asking) ──
  drawOrphans() {
    const sec = this.orphanSec, list = (this.s.orphans || []).filter((o) => o?.text);
    sec.hidden = !list.length;
    if (!list.length) return sec.replaceChildren();
    const ul = el("ul", "st-orph");
    ul.setAttribute("aria-label", t("study.orph.title"));
    for (const o of list) ul.appendChild(el("li", null, o.text));  // textContent: a note is never markup
    const rm = button(t("study.orph.remove"), () => this.removeOrphans(), "do stop");
    rm.dataset.orphansRemove = "";
    const inner = el("div", "pad st-orph-box");
    const row = el("p", "row");
    row.appendChild(rm);
    inner.append(el("p", "lede", t("study.orph.text")), ul, row);
    sec.replaceChildren(el("h2", "bar", t("study.orph.title")), inner);
  }
  async removeOrphans() {
    if (!(await ask(t("study.orph.askTitle"), t("study.orph.askText"), t("study.orph.askButton"), "do stop"))) return;
    try {
      await api(`/api/studies/${encodeURIComponent(this.id)}/orphans`, { method: "DELETE", signal: this.ac.signal });
    } catch (err) {
      if (this.ac.signal.aborted) return;
      return toast(err.message);
    }
    if (this.ac.signal.aborted) return;
    this.s.orphans = [];
    this.drawOrphans();
    toast(t("study.orph.done"));
  }

  destroy() {
    this.ac.abort();
  }
}
