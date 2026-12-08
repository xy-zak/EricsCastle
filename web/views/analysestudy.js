// Analyse's Book tab, the Study half (docs/STUDY.md, step 11a; analyse's own helper, imported by analyse.js only): under
// the opening's name it lists, for the position on the board,
//   Your studies   the chapters of your studies that reach this position (GET /api/studies/at), each a link to the
//                  reader at exactly that place, #/study/<id>/<chapter>/<path>; five at most, then "+ n more"
//   Wikibooks      the page of Chess Opening Theory for it (GET /api/wikibooks): its name, its first paragraph as plain
//                  text, "Read on Wikibooks" (a new tab), the attribution and licence, and "Read in Study", which
//                  opens the reader at this position in a study of that page (made, one page, if the shelf has none)
// The view owns the Book box and the fair-play lock (while a Lichess game is in progress it draws only the lock and
// never calls show(), so nothing here is asked); it calls show(host, fen, current) after drawing the box. current()
// says whether that draw is still the one on show: a slow answer for an old position never overwrites the new one.
// Answers are kept per position (the studies' after "Read in Study" adds one are asked again), so stepping back and
// forth asks once. A failure is one faint line; the rest of the Book tab never waits for it or breaks with it.
import { api, el, button, toast } from "../ui.js";
import { t, th } from "../i18n/i18n.js";

const SHOWN = 5;  // study rows before "+ n more"
const enc = encodeURIComponent;
const keyOf = (fen) => fen.split(" ").slice(0, 4).join(" ");  // the position without its counters, as the explorer asks

// the reader's address for a hit: #/study/<id>/<chapter>[/<path>]
const readerHash = (h) => "#/study/" + enc(h.id) + "/" + h.chapter + (h.path ? "/" + enc(h.path) : "");

export class BookStudy {
  // alive(): whether Analyse is still the page on show
  constructor(alive) {
    this.alive = alive;
    this.studies = new Map();   // position key → a promise of the hits
    this.wiki = new Map();      // position key → a promise of the page (or null)
    this.expanded = new Set();  // the positions whose rest of the rows is shown
  }

  studiesAt(fen) {
    const key = keyOf(fen);
    if (!this.studies.has(key)) {
      const p = api("/api/studies/at?fen=" + enc(key)).then((r) => r.studies || []);
      p.catch(() => this.studies.delete(key));
      this.studies.set(key, p);
    }
    return this.studies.get(key);
  }
  wikiPage(fen) {
    const key = keyOf(fen);
    if (!this.wiki.has(key)) {
      // no page is an answer ({page: null}, or a 404): nothing to show, and nothing to ask again
      const p = api("/api/wikibooks?fen=" + enc(key)).then((r) => r.page || null, (err) => { if (err.status === 404) return null; throw err; });
      p.catch(() => this.wiki.delete(key));
      this.wiki.set(key, p);
    }
    return this.wiki.get(key);
  }

  // draws the position's studies and Wikibooks page into host as they arrive
  show(host, fen, current) {
    host.replaceChildren();
    const studiesBox = el("div", "an-bks"), wikiBox = el("div", "an-bkw"), failed = el("p", "an-bks-fail faint");
    studiesBox.hidden = wikiBox.hidden = failed.hidden = true;
    failed.textContent = t("analyse.book.studyFailed");
    host.append(studiesBox, wikiBox, failed);
    const live = () => host.isConnected && this.alive() && current();
    const fail = () => { if (live()) failed.hidden = false; };
    this.studiesAt(fen).then((hits) => { if (live()) this.drawStudies(studiesBox, fen, hits); }, fail);
    this.wikiPage(fen).then((page) => { if (live() && page) this.drawWiki(wikiBox, fen, page); }, fail);
  }

  drawStudies(box, fen, hits) {
    if (!hits.length) return;  // none: no heading either
    box.hidden = false;
    box.replaceChildren(el("p", "an-bk-h label faint", t("analyse.book.studies")));
    const ul = el("ul", "an-bks-list");
    const row = (h) => {
      const li = el("li");
      const a = el("a", "an-bks-a");
      a.href = readerHash(h);
      a.append(el("span", "an-bks-t", h.title), " ", el("span", "an-bks-ch faint", "— " + (h.name || t("analyse.book.studyChapter", { n: h.chapter }))));
      li.appendChild(a);
      return li;
    };
    const key = keyOf(fen);
    const open = this.expanded.has(key) ? hits.length : SHOWN;
    for (const h of hits.slice(0, open)) ul.appendChild(row(h));
    box.appendChild(ul);
    if (hits.length > open) {
      const more = button(t("analyse.book.studyMore", { n: hits.length - open }), () => {
        this.expanded.add(key);
        const start = ul.children.length;
        for (const h of hits.slice(open)) ul.appendChild(row(h));
        more.remove();
        ul.children[start]?.querySelector("a")?.focus();
      }, "an-bks-more");
      more.setAttribute("aria-expanded", "false");
      box.appendChild(more);
    }
  }

  drawWiki(box, fen, page) {
    box.hidden = false;
    box.replaceChildren(el("p", "an-bk-h label faint", t("analyse.book.wiki")));
    const name = el("p", "an-bkw-name");
    name.append(el("b", "", page.name || page.title.replace(/^Chess Opening Theory\/?/, "") || page.title));
    if (page.eco) name.append(" ", el("span", "an-eco faint num", page.eco));
    box.appendChild(name);
    const first = (page.paragraphs || []).find((p) => !p.startsWith("• ")) || (page.paragraphs || [])[0];
    if (first) box.appendChild(el("p", "an-bkw-text", first));  // textContent: the page's words are never markup

    const read = el("a", "an-bkw-read st-ext", t("analyse.book.wikiRead"));
    read.href = page.url;
    read.target = "_blank";
    read.rel = "noopener";
    const say = el("p", "an-bkw-say faint");
    say.setAttribute("role", "status");
    const go = button(t("analyse.book.wikiStudy"), () => this.readInStudy(page, fen, go, say), "an-bkw-go bk");
    go.dataset.bkWikiStudy = "";
    const links = el("p", "an-bkw-links");
    links.append(read, " ", go);
    box.append(links, say, this.attribution(page));
  }

  // "Text from <page> on Wikibooks, by Wikibooks contributors, <licence>." (the reader's words and links)
  attribution(page) {
    const p = el("p", "an-bkw-attr faint");
    p.dataset.bkWikiAttr = "";
    const a = (href, text) => {
      const x = el("a", "st-ext", text);
      x.href = href;
      x.target = "_blank";
      x.rel = "noopener";
      return x.outerHTML;
    };
    p.innerHTML = th("study.wb.attr", { page: { html: a(page.url, page.title) }, authors: t("study.wb.authors"), licence: { html: a(page.licenceUrl, page.licence) } });
    return p;
  }

  // the reader at this position in a study of the page: one the shelf has (a Wikibooks study that reaches the position),
  // else a study of the page alone is made first
  async readInStudy(page, fen, go, say) {
    go.disabled = true;
    go.setAttribute("aria-busy", "true");
    say.textContent = t("analyse.book.wikiBusy");
    try {
      let hit = (await this.studiesAt(fen)).find((h) => h.id.startsWith("st-wb-"));
      if (!hit) {
        const r = await api("/api/studies/wikibooks", { method: "POST", body: { title: page.title, depth: 0 } });
        this.studies.clear();  // the new study reaches other positions too
        const id = r.study.id;
        hit = (await this.studiesAt(fen)).find((h) => h.id === id) || { id, chapter: 1, path: "" };
      }
      if (this.alive()) location.hash = readerHash(hit);
    } catch (err) {
      go.disabled = false;
      go.removeAttribute("aria-busy");
      say.textContent = err.message;
      toast(err.message);
    }
  }
}
