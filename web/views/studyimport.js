// Adding studies to the shelf (study.js's own helper): the Import dialog (PGN files chosen, dropped on the shelf or the
// dialog, or text pasted; one file is one study) with its report, and the Add from Lichess dialog. Each dialog is the
// app's own (ui.js dialog) around a form of its own, so the answer stays in the dialog: the report of an import, a
// refusal from Lichess in place. changed(): the shelf on screen, drawn again after studies were added.
import { api, el, dialog, button, toast } from "../ui.js";
import { t, num } from "../i18n/i18n.js";
import { app } from "../state.js";
import { langPicker, topicBoxes, studyTitle } from "./studykit.js";

// the Import dialog open now, so a file dropped while it is open joins it
let current = null;

// readFiles(files): [{ name, text }]
async function readFiles(files) {
  return Promise.all([...files].map(async (f) => ({ name: f.name, text: await f.text().catch(() => "") })));
}

// pgnFiles(list): the .pgn files among a drop, or a toast saying why none
export function pgnFiles(list) {
  const all = [...list], pgn = all.filter((f) => /\.pgn$/i.test(f.name));
  if (!pgn.length) toast(t(all.length ? "study.imp.onlyPGN" : "study.imp.nothingThere"));
  return pgn;
}

// dropFiles(files, changed): .pgn files dropped on the shelf: they join the open Import dialog, or open one with them
export async function dropFiles(files, changed) {
  const items = await readFiles(files);
  if (current) current.add(items);
  else importDialog(changed, items);
}

const closeOf = (node) => node.closest("dialog")?.close();

// a link in a dialog that goes somewhere: the dialog closes as it does
function link(href, cls, text) {
  const a = el("a", cls, text);
  a.href = href;
  a.addEventListener("click", () => closeOf(a));
  return a;
}

export function importDialog(changed, files = []) {
  const body = el("div", "st-imp");
  let items = [...files];  // [{ name, text }]: the files chosen
  let report = null;
  const handle = { add(more) { items.push(...more); if (!report) form.refresh(); else again(); } };

  // ── the form ──
  const form = el("form", "st-form");
  form.noValidate = true;
  form.appendChild(el("p", "faint", t("study.imp.text")));
  const pick = el("div", "st-pick");
  const input = el("input");
  input.type = "file";
  input.accept = ".pgn,application/x-chess-pgn";
  input.multiple = true;
  input.hidden = true;
  input.addEventListener("change", async () => {
    const more = await readFiles(input.files);
    input.value = "";
    items.push(...more);
    form.refresh();
  });
  const choose = button(t("study.imp.choose"), () => input.click(), "bk");
  choose.dataset.choose = "";
  const list = el("ul", "st-files");
  list.setAttribute("aria-label", t("study.imp.chosen"));
  pick.append(choose, input, list);
  const paste = el("textarea", "field imp-ta st-ta");
  paste.placeholder = "[Event \"…\"]\n\n1. e4 e5 2. Nf3 …";  // a PGN, the same in every language
  paste.spellcheck = false;
  paste.id = "st-paste";
  paste.addEventListener("input", () => form.refresh());
  const pasteLabel = el("label", "label faint st-l", t("study.imp.paste"));
  pasteLabel.htmlFor = paste.id;

  const titleIn = el("input", "field");
  titleIn.id = "st-imp-title";
  titleIn.placeholder = t("study.imp.titlePlaceholder");
  titleIn.autocomplete = "off";
  const authorIn = el("input", "field");
  authorIn.id = "st-imp-author";
  authorIn.autocomplete = "off";
  const lang = langPicker("");
  const topics = topicBoxes([]);
  const meta = el("div", "st-fields");
  const field = (label, control, cls = "", forId = "") => {
    const f = el("div", "st-field " + cls), l = el(forId ? "label" : "span", "label faint st-l", label);
    if (forId) l.htmlFor = forId;
    f.append(l, control);
    meta.appendChild(f);
    return f;
  };
  const titleField = field(t("study.imp.titleField"), titleIn, "st-field-title", titleIn.id);
  field(t("study.imp.author"), authorIn, "", authorIn.id);
  field(t("study.imp.language"), lang.el, "");
  field(t("study.imp.topics"), topics.el, "st-field-topics");

  const status = el("p", "st-status faint");
  status.setAttribute("role", "status");
  const bad = el("p", "st-bad");
  bad.setAttribute("role", "alert");
  bad.dataset.bad = "";
  bad.hidden = true;
  const go = el("button", "do go", t("study.imp.go"));
  go.type = "submit";
  go.dataset.go = "";
  const row = el("div", "ask-row");
  row.append(status, go);
  form.append(pick, pasteLabel, paste, el("p", "faint imp-hint", t("study.imp.pasteHint")), el("p", "faint st-opt", t("study.imp.optional")), meta, bad, row);

  // the chosen files, each with a way to take it out; the title is for a single study only
  form.refresh = () => {
    list.replaceChildren(...items.map((it, i) => {
      const li = el("li", "st-file");
      li.append(el("span", "st-file-n", it.name), button("×", () => { items.splice(i, 1); form.refresh(); }, "inl"));
      li.lastChild.setAttribute("aria-label", t("study.imp.remove", { name: it.name }));
      return li;
    }));
    list.hidden = !items.length;
    titleField.hidden = items.length + (paste.value.trim() ? 1 : 0) > 1;
    bad.hidden = true;
  };
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = lang.value();
    if (code === null) return;
    const all = [...items];
    if (paste.value.trim()) all.push({ name: "", text: paste.value });
    if (!all.length) {
      bad.textContent = t("study.imp.nothing");
      bad.hidden = false;
      return;
    }
    const base = { author: authorIn.value.trim() || undefined, language: code || undefined, topics: topics.value().length ? topics.value() : undefined };
    const title = titleIn.value.trim();
    form.querySelectorAll("input, textarea, button").forEach((c) => (c.disabled = true));
    const results = [];
    for (const [i, it] of all.entries()) {
      status.textContent = t("study.imp.working", { n: i + 1, total: all.length });
      if (!it.text.trim()) {
        results.push({ name: it.name, errors: [{ game: 0, line: 0, error: t("study.imp.emptyFile") }] });
        continue;
      }
      try {
        const r = await api("/api/studies/import", { method: "POST", body: { ...base, pgn: it.text, name: it.name || undefined, title: all.length === 1 && title ? title : undefined } });
        results.push({ name: it.name, study: r.study, existing: !!r.existing, errors: r.errors || [] });
      } catch (err) {
        results.push({ name: it.name, errors: [{ game: 0, line: 0, error: err.message }] });
      }
    }
    if (results.some((r) => r.study)) changed();
    items = [];
    show(results, all.length > 1);
  });
  form.refresh();

  // ── what the import found: how many were added, which were there already, each game that was left out ──
  function show(results, byFile) {
    const added = results.filter((r) => r.study && !r.existing), had = results.filter((r) => r.study && r.existing);
    const errors = results.flatMap((r) => r.errors.map((x) => ({ ...x, name: r.name })));
    const box = (report = el("div", "st-report"));
    const sum = el("p", "st-sum");
    const parts = [];
    if (added.length) parts.push(t("study.rep.added", { n: added.length, count: num(added.length) }));
    if (had.length) parts.push(t("study.rep.existing", { n: had.length, count: num(had.length) }));
    if (!parts.length) parts.push(t("study.rep.nothing"));
    sum.textContent = parts.join(t("app.listSep"));
    sum.dataset.sum = "";
    box.appendChild(sum);
    if (added.length === 1) {
      const p = el("p", "st-open");
      p.appendChild(link("#/study/" + encodeURIComponent(added[0].study.id), "do go", t("study.rep.open")));
      box.appendChild(p);
    }
    if (had.length) {
      box.appendChild(el("p", "faint st-l", t("study.rep.alreadyHere")));
      const ul = el("ul", "st-had");
      for (const r of had) {
        const li = el("li");
        li.appendChild(link("#/study/" + encodeURIComponent(r.study.id), "st-ext", studyTitle(r.study)));
        ul.appendChild(li);
      }
      box.appendChild(ul);
    }
    if (errors.length) {
      box.appendChild(el("h3", "st-eh", t("study.rep.errors", { n: errors.length, count: num(errors.length) })));
      box.appendChild(el("p", "faint", t("study.rep.errorsText")));
      const ul = el("ul", "st-errs");
      for (const x of errors) {
        const li = el("li");
        if (byFile && x.name) li.appendChild(el("b", null, x.name + " "));
        li.append(x.game || x.line ? t("study.rep.line.format", { game: x.game || "—", line: x.line || "—", error: x.error }) : x.error);
        ul.appendChild(li);
      }
      box.appendChild(ul);
    }
    const row = el("div", "ask-row");
    row.append(button(t("study.rep.again"), again, "bk"), button(t("study.rep.done"), () => closeOf(box), "do go"));
    box.appendChild(row);
    body.replaceChildren(box);
    box.querySelector(".ask-row .do").focus();
  }
  function again() {
    report = null;
    body.replaceChildren(form);
    form.querySelectorAll("input, textarea, button").forEach((c) => (c.disabled = false));
    status.textContent = "";
    paste.value = "";
    form.refresh();
  }

  body.appendChild(form);
  current = handle;
  dialog({ title: t("study.imp.title"), body, cls: "imp-dlg st-dlg" }).then(() => { if (current === handle) current = null; });
  return handle;
}

// ── Add from Lichess: a link; busy while it is fetched; a refusal said in place. On success the study opens. ──
export function lichessDialog(changed) {
  const body = el("form", "st-form st-li");
  body.noValidate = true;
  body.appendChild(el("p", "faint", t("study.li.text")));
  const input = el("input", "field num");
  input.id = "st-li-url";
  input.type = "url";
  input.placeholder = t("study.li.placeholder");
  input.spellcheck = false;
  input.autocomplete = "off";
  input.autocapitalize = "off";
  const label = el("label", "label faint st-l", t("study.li.field"));
  label.htmlFor = input.id;
  const bad = el("p", "st-bad");
  bad.setAttribute("role", "alert");
  bad.dataset.bad = "";
  bad.hidden = true;
  const status = el("p", "st-status faint");
  status.setAttribute("role", "status");
  const go = el("button", "do go", t("study.li.go"));
  go.type = "submit";
  const row = el("div", "ask-row");
  row.append(status, go);
  body.append(label, input, bad, row);
  input.addEventListener("input", () => { bad.hidden = true; });
  body.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = input.value.trim();
    if (!url) {
      bad.textContent = t("study.li.empty");
      bad.hidden = false;
      return input.focus();
    }
    bad.hidden = true;
    input.disabled = go.disabled = true;
    status.textContent = t("study.li.busy");
    body.setAttribute("aria-busy", "true");
    let r;
    try {
      r = await api("/api/studies/lichess", { method: "POST", body: { url } });
    } catch (err) {
      body.removeAttribute("aria-busy");
      input.disabled = go.disabled = false;
      status.textContent = "";
      bad.textContent = err.message;
      bad.hidden = false;
      return input.focus();
    }
    changed();
    toast(t(r.existing ? "study.li.existing" : "study.li.added", { title: studyTitle(r.study) }));
    closeOf(body);
    app.go("study", r.study.id);  // the study's page (a chapter's link opens the reader's chapter once there is one)
  });
  dialog({ title: t("study.li.title"), body, cls: "st-dlg" });
  input.focus();
}
