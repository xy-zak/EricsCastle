// Wikibooks' Chess Opening Theory in the Study tab (docs/STUDY.md, step 10; study's own helper, imported by studyreader.js
// and studyimport.js; the lookup, the credit line and the page names are web/wikibooks.js's):
//   wikiPane(res)               the reader's Wikibooks pane for GET /api/wikibooks's page: the text as plain paragraphs
//                               (textContent, never markup), the moves it offers and its theory table (a click plays
//                               them on the board), the attribution and licence, and "Add this opening as a study".
//   wikiAddForm(opts)           the form that makes a study of an opening: a depth, the chapters it will make, + Add.
//                               It is given a page's title (the reader) or asks for an opening's name or its moves (the
//                               shelf's dialog; a name picked from /api/openings/suggest fills the moves).
// The text is CC BY-SA 4.0 Wikibooks contributors' work: everything that shows it shows where it is from and the licence.
import { api, el, button, dropdown, dialog, toast, combobox } from "../ui.js";
import { t, num } from "../i18n/i18n.js";
import { app } from "../state.js";
import { wikiAttribution, wikiPageName } from "../wikibooks.js";
import { studyTitle, closeOf, submitButton, formEnd, shelfChanged } from "./studykit.js";

const enc = encodeURIComponent;
const PREVIEW_AFTER = 300;  // ms after the last key before the moves typed are looked up
const SUGGEST = 20;         // opening names offered as you type

// the reader's pane for the page res (GET /api/wikibooks's page): the reader's click handler plays the moves (data-uci, data-ucis).
export function wikiPane(res) {
  const box = el("div", "rd-wb-body");
  box.dataset.wbPage = res.title;
  const head = el("p", "rd-wb-head");
  if (res.name) head.append(el("b", "rd-wb-name", res.name), " ");
  if (res.eco) head.append(el("span", "rd-wb-eco faint", res.eco));
  if (head.childNodes.length) box.appendChild(head);

  const text = el("div", "rd-wb-text");
  text.tabIndex = 0;
  text.setAttribute("role", "region");
  text.setAttribute("aria-label", t("study.wb.region"));
  for (const para of res.paragraphs || []) text.appendChild(el("p", para.startsWith("• ") ? "rd-wb-li" : "", para));
  if (!text.children.length) text.appendChild(el("p", "faint", t("study.wb.noText")));
  box.appendChild(text);

  if (res.responses?.length) {
    box.appendChild(el("h4", "rd-wb-h", t("study.wb.responses")));
    const ol = el("ol", "rd-wb-moves");
    for (const r of res.responses) {
      const li = el("li");
      const b = el("button", "rd-wbm", "");
      b.type = "button";
      b.dataset.uci = r.uci;  // the reader's click handler plays it
      b.dataset.tip = t("study.wb.play", { move: r.san });
      b.append(el("span", "rd-wbm-san", r.san), " ", el("span", "rd-wbm-name", r.name || ""));
      li.appendChild(b);
      ol.appendChild(li);
    }
    box.appendChild(ol);
  }
  if (res.table?.length) {
    const d = el("details", "rd-wb-table");
    d.appendChild(el("summary", "rd-wb-h", t("study.wb.table")));
    const ul = el("ul", "rd-wb-lines");
    for (const row of res.table) {
      const li = el("li");
      const b = el("button", "rd-wbl", "");
      b.type = "button";
      b.dataset.ucis = row.uci.join(" ");
      b.dataset.tip = t("study.wb.playLine");
      if (row.name) b.append(el("span", "rd-wbl-name", row.name), " ");
      b.append(el("span", "rd-wbl-text", row.text));
      if (row.eval) b.append(" ", el("span", "rd-wbl-eval faint", row.eval));
      li.appendChild(b);
      ul.appendChild(li);
    }
    d.appendChild(ul);
    box.appendChild(d);
  }
  box.appendChild(wikiAttribution(res, "rd-wb-attr", "data-wb-attr"));

  // Add this opening as a study: the form opens in place
  const slot = el("div", "rd-wb-add");
  const open = button(t("study.wb.addOpen"), () => {
    open.hidden = true;
    const f = wikiAddForm({ title: res.title });
    slot.appendChild(f.el);
    f.focus();
  }, "bk");
  open.dataset.wbAddOpen = "";
  open.dataset.tip = t("study.wb.addOpenTip");
  slot.appendChild(open);
  box.appendChild(slot);
  return box;
}

// wikiAddForm({ title, moves: true }): the form that adds a study from Wikibooks. With a title the page is known; with
// moves: true it has a field for an opening's name (suggested as you type; picking one fills the moves) and one for the
// moves, and looks the page up as they are typed. Moves typed must have a page of their own; an opening picked by name
// that has none gets the deepest page on its line, and the form says so. After a study is made (or was there
// already) the shelf is told, a toast says so, any dialog around the form closes and the study opens.
export function wikiAddForm({ title = "", moves = false } = {}) {
  const form = el("form", "st-form rd-wb-form");
  form.noValidate = true;
  form.dataset.wbForm = "";
  let input = null, label = null, found = title, counts = null, depth = "1", timer = 0, seq = 0;
  let nameIn = null, nameBox = null, byName = "";  // the opening picked by name whose moves are in the field, until the moves are typed over

  const page = el("p", "faint st-wb-page");  // the page the moves name
  page.dataset.wbFound = "";
  const depthHost = el("div", "st-field");
  const go = submitButton(t("study.wb.go"));
  go.disabled = true;
  const { bad, status, row, say } = formEnd(go);

  if (moves) {
    input = el("input", "field num");
    input.id = "st-wb-moves";
    input.placeholder = t("study.wb.placeholder");
    input.spellcheck = false;
    input.autocomplete = "off";
    input.autocapitalize = "off";
    label = el("label", "label faint st-l", t("study.wb.field"));
    label.htmlFor = input.id;
    nameIn = el("input", "field");
    nameIn.id = "st-wb-name";
    nameIn.type = "search";
    nameIn.placeholder = t("study.wb.namePlaceholder");
    nameIn.autocapitalize = "off";
    const nameLabel = el("label", "label faint st-l", t("study.wb.nameField"));
    nameLabel.htmlFor = nameIn.id;
    const lines = new Map();  // the names last offered → their moves
    nameBox = combobox(nameIn, {
      // only names that have a line to fill the moves with are offered
      suggest: async (q) => {
        const res = await api(`/api/openings/suggest?q=${enc(q)}&limit=${SUGGEST}`);
        lines.clear();
        const out = [];
        for (const o of res?.openings || []) {
          if (!o.pgn) continue;
          lines.set(o.name, o.pgn);
          out.push({ value: o.name, text: o.name, note: o.eco });
        }
        return out;
      },
      pick: (name) => {
        const pgn = lines.get(name);
        if (!pgn) {  // cleared, or Enter on words that aren't an opening's name: the field goes back to the last name picked
          if (name) nameBox.set(byName);
          return;
        }
        input.value = pgn;
        byName = name;
        clearTimeout(timer);
        go.disabled = true;
        say("");
        preview();
      },
    });
    form.append(el("p", "faint", t("study.wb.addText")), nameLabel, nameIn, label, input);
  } else form.appendChild(el("p", "faint", t("study.wb.addHere")));
  form.append(page, depthHost, bad, row);

  // the depth choice, with the chapters each makes
  function drawDepth() {
    depthHost.replaceChildren();
    if (!counts) return;
    const opts = counts.map((n, d) => ({ value: String(d), text: t("study.wb.depth." + d, { n: num(n) }) }));
    const dd = dropdown(opts, depth, { name: t("study.wb.depth"), cls: "st-wb-depth" });
    dd.dataset.wbDepth = "";
    dd.addEventListener("change", () => { depth = dd.value; });
    const l = el("span", "label faint st-l", t("study.wb.depth"));
    depthHost.append(l, dd);
  }
  async function preview() {
    const n = ++seq;
    const q = !moves ? "title=" + enc(title) : "moves=" + enc(input.value) + (byName ? "&nearest=1" : "");
    let r;
    try {
      r = await api("/api/studies/wikibooks/preview?" + q);
    } catch (err) {
      if (n !== seq) return;
      found = ""; counts = null;
      page.textContent = "";
      go.disabled = true;
      drawDepth();
      return say(err.message);
    }
    if (n !== seq) return;
    say("");
    found = r.title;
    counts = r.counts;
    const name = wikiPageName(r.title) || t("study.wb.start");
    // a line the book has no page for: the deepest page on it, said as such
    if (byName && r.exact === false) page.textContent = t("study.wb.near", { name: byName, page: name });
    else page.textContent = t("study.wb.found", { page: name });
    page.toggleAttribute("data-wb-near", !!byName && r.exact === false);
    go.disabled = false;
    drawDepth();
  }
  if (moves) {
    input.addEventListener("input", () => {
      if (byName) { byName = ""; nameBox.set(""); }  // the moves are typed now, and must have a page of their own
      clearTimeout(timer);
      go.disabled = true;
      say("");
      timer = setTimeout(preview, PREVIEW_AFTER);
    });
    preview();  // "" is the start position: the book's first page
  } else preview();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!found) return;
    say("");
    form.querySelectorAll("input, button").forEach((c) => (c.disabled = true));
    status.textContent = t("study.wb.fetching");
    form.setAttribute("aria-busy", "true");
    let r;
    try {
      r = await api("/api/studies/wikibooks", { method: "POST", body: { title: found, depth: Number(depth) } });
    } catch (err) {
      form.removeAttribute("aria-busy");
      form.querySelectorAll("input, button").forEach((c) => (c.disabled = false));
      status.textContent = "";
      return say(err.message);
    }
    shelfChanged();
    // pages that couldn't be fetched, or didn't fit in 64 chapters, are in errors: the study is there, but not whole
    const missing = r.errors || [], name = studyTitle(r.study);
    if (!r.existing && missing.length) toast(t(missing.length > 1 ? "study.wb.partialMore" : "study.wb.partial", { title: name, what: missing[0].error, n: missing.length - 1 }));
    else toast(t(r.existing ? "study.li.existing" : "study.li.added", { title: name }));
    closeOf(form);
    app.go("study", r.study.id);
  });
  return { el: form, focus: () => (nameIn || go).focus() };
}

// the shelf's "+ Add from Wikibooks" dialog: an opening's name or its moves, the page they name, a depth
export function wikibooksDialog() {
  const body = el("div", "st-wb-box");
  const f = wikiAddForm({ moves: true });
  body.appendChild(f.el);
  body.appendChild(el("p", "faint st-wb-lic", t("study.wb.licence")));
  dialog({ title: t("study.wb.title"), body, cls: "st-dlg" });
  f.focus();
}
