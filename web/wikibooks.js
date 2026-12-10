// What every view that shows Wikibooks' Chess Opening Theory shares (docs/STUDY.md, step 10; imported by the Study reader's
// pane, the shelf's dialog and Analyse's Book tab):
//   wikiPage(fen)          the page for a position (GET /api/wikibooks) as a promise of the page, or of null when the book
//                          has none (the server answers {page: null}: an answer, kept like any other). The answers are kept
//                          per position for the page's life; a failure is not kept, so asking again tries again. The
//                          promise is shared, so it takes no AbortSignal: a view that was left simply ignores it.
//   wikiPageName(title)    a page's title without the book's name: "1. e4/1...e5" ("" for the book's first page)
//   wikiAttribution(page)  the credit line, <p>: "Text from <page> on Wikibooks, by Wikibooks contributors, <licence>."
//                          (CC BY-SA 4.0: everything that shows the text shows where it is from and the licence)
import { api, el, extLink } from "./ui.js";
import { t, th } from "./i18n/i18n.js";
import { fenKey } from "./position.js";

const pages = new Map();  // position key → a promise of the page (or null)

export function wikiPage(fen) {
  const key = fenKey(fen);
  if (!pages.has(key)) {
    const p = api("/api/wikibooks?fen=" + encodeURIComponent(key)).then((r) => r.page || null);
    p.catch(() => pages.delete(key));
    pages.set(key, p);
  }
  return pages.get(key);
}

export const wikiPageName = (title) => String(title || "").replace(/^Chess Opening Theory\/?/, "");

// cls and data are the caller's: the class of the <p> (it is always faint) and the name of the data attribute its tests find it by
export function wikiAttribution(page, cls = "", data = "") {
  const p = el("p", (cls + " faint").trim());
  if (data) p.setAttribute(data, "");
  const a = (href, text) => extLink(href, "st-ext", text).outerHTML;
  p.innerHTML = th("study.wb.attr", {
    page: { html: a(page.url, page.title) },
    authors: t("study.wb.authors"),
    licence: { html: a(page.licenceUrl, page.licence) },
  });
  return p;
}
