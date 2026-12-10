// Adding studies to the shelf (study.js's own helper): the Import dialog (PGN files chosen, dropped on the shelf or the
// dialog, or text pasted; one file is one study) with its report, the Add from Lichess dialog, and Add from Wikibooks. Each dialog is the
// app's own (ui.js dialog) around a form of its own, so the answer stays in the dialog: the report of an import, a
// refusal from Lichess in place; it also lists a player's studies to pick from, and the signed-in account's own (step 9).
// Each tells the shelf (shelfChanged) after studies were added, so the shelf on screen draws itself again.
import { api, el, dialog, button, toast, extLink } from "../ui.js";
import { t, num } from "../i18n/i18n.js";
import { app } from "../state.js";
import { isoDate } from "../words.js";
import { loadAccount, signedIn } from "../lichess.js";
import { langPicker, topicBoxes, studyTitle, field, closeOf, submitButton, formEnd, shelfChanged } from "./studykit.js";

// "+ Add from Wikibooks" (the dialog is in studywiki.js, with the reader's "Add this opening as a study")
export { wikibooksDialog } from "./studywiki.js";

// the Import dialog open now, so a file dropped while it is open joins it
let current = null;

// readFiles(files): [{ name, text }]
async function readFiles(files) {
  return Promise.all([...files].map(async (f) => ({ name: f.name, text: await f.text().catch(() => "") })));
}

// dropFiles(files): .pgn files dropped on the shelf: they join the open Import dialog, or open one with them
export async function dropFiles(files) {
  const items = await readFiles(files);
  // a dialog closing is still `current` until its close event has run: a drop in that moment opens a new one
  if (current?.open()) current.add(items);
  else importDialog(items);
}

// a link in a dialog that goes somewhere: the dialog closes as it does
function link(href, cls, text) {
  const a = el("a", cls, text);
  a.href = href;
  a.addEventListener("click", () => closeOf(a));
  return a;
}

export function importDialog(files = []) {
  const body = el("div", "st-imp");
  let items = [...files];  // [{ name, text }]: the files chosen
  let report = null;
  const handle = { open: () => !!body.closest("dialog[open]"), add(more) { items.push(...more); if (!report) form.refresh(); else again(); } };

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
  const titleField = field(meta, t("study.imp.titleField"), titleIn, { cls: "st-field-title", forId: titleIn.id });
  field(meta, t("study.imp.author"), authorIn, { forId: authorIn.id });
  field(meta, t("study.imp.language"), lang.el);
  field(meta, t("study.imp.topics"), topics.el, { cls: "st-field-topics" });

  const { bad, status, row, say } = formEnd(submitButton(t("study.imp.go")));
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
    say("");
  };
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = lang.value();
    if (code === null) return;
    const all = [...items];
    if (paste.value.trim()) all.push({ name: "", text: paste.value });
    if (!all.length) return say(t("study.imp.nothing"));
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
    if (results.some((r) => r.study)) shelfChanged();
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
      p.appendChild(link(app.href("study", added[0].study.id), "do go", t("study.rep.open")));
      box.appendChild(p);
    }
    if (had.length) {
      box.appendChild(el("p", "faint st-l", t("study.rep.alreadyHere")));
      const ul = el("ul", "st-had");
      for (const r of had) {
        const li = el("li");
        li.appendChild(link(app.href("study", r.study.id), "st-ext", studyTitle(r.study)));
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

// ── Add from Lichess: a link; busy while it is fetched; a refusal said in place. On success the study opens. Under the
//    link: the studies of a Lichess player to pick from, and, when signed in, the account's own. ──
export function lichessDialog() {
  const body = el("div", "st-li-box");
  const form = el("form", "st-form st-li");
  form.noValidate = true;
  form.appendChild(el("p", "faint", t("study.li.text")));
  const input = el("input", "field num");
  input.id = "st-li-url";
  input.type = "url";
  input.placeholder = t("study.li.placeholder");
  input.spellcheck = false;
  input.autocomplete = "off";
  input.autocapitalize = "off";
  const label = el("label", "label faint st-l", t("study.li.field"));
  label.htmlFor = input.id;
  const go = submitButton(t("study.li.go"));
  const { bad, status, row, say } = formEnd(go);
  form.append(label, input, bad, row);
  input.addEventListener("input", () => say(""));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = input.value.trim();
    if (!url) {
      say(t("study.li.empty"));
      return input.focus();
    }
    say("");
    input.disabled = go.disabled = true;
    status.textContent = t("study.li.busy");
    form.setAttribute("aria-busy", "true");
    let r;
    try {
      r = await api("/api/studies/lichess", { method: "POST", body: { url } });
    } catch (err) {
      form.removeAttribute("aria-busy");
      input.disabled = go.disabled = false;
      status.textContent = "";
      say(err.message);
      return input.focus();
    }
    shelfChanged();
    toast(t(r.existing ? "study.li.existing" : "study.li.added", { title: studyTitle(r.study) }));
    closeOf(form);
    app.go("study", r.study.id);  // the study's page (a chapter's link opens the reader's chapter once there is one)
  });
  body.append(form, playerStudies(), el("div", "st-yours", ""));
  dialog({ title: t("study.li.title"), body, cls: "st-dlg" });
  input.focus();
  yourStudies(body.lastChild);
}

// ── a player's studies (GET /api/studies/lichess/by/<name>): the list, and + Add on each study that isn't on the shelf ──

// one study of the list: its name (a link to lichess.org), when it changed and its topics, and + Add, or that it is here
function studyItem(s, say) {
  const li = el("li", "st-by-i");
  li.dataset.study = s.study;
  const name = extLink("https://lichess.org/study/" + s.study, "st-ext st-by-n", s.name || s.study);
  const meta = el("span", "st-by-m faint", [s.updatedAt ? t("study.by.updated", { date: isoDate(new Date(s.updatedAt).toISOString()) }) : "", ...(s.topics || [])].filter(Boolean).join(" · "));
  const act = el("span", "st-by-a");
  const have = (id) => {
    act.replaceChildren(el("span", "st-have faint", t("study.by.have")), " ", link(app.href("study", id), "st-ext st-by-open", t("study.by.open")));
    li.dataset.local = "";
  };
  if (s.local) have("st-li-" + s.study);
  else {
    const add = button(t("study.by.add"), async () => {
      add.disabled = true;
      add.textContent = t("study.by.adding");
      say("");
      let r;
      try {
        r = await api("/api/studies/lichess", { method: "POST", body: { url: s.study } });
      } catch (err) {
        add.disabled = false;
        add.textContent = t("study.by.add");
        return say(err.message);
      }
      have(r.study.id);
      shelfChanged();
      toast(t(r.existing ? "study.li.existing" : "study.li.added", { title: studyTitle(r.study) }));
    }, "do go st-by-add");
    add.setAttribute("aria-label", t("study.by.addLabel", { name: s.name || s.study }));
    act.appendChild(add);
  }
  li.append(el("span", "st-by-t", ""), act);
  li.firstChild.append(name, " ", meta);
  return li;
}

// the list for name into host; resolves when it is drawn (a failure is said in place)
async function loadStudies(name, host, say, working) {
  say("");
  host.replaceChildren();
  working(true);
  let r;
  try {
    r = await api("/api/studies/lichess/by/" + encodeURIComponent(name));
  } catch (err) {
    working(false);
    return say(err.message);
  }
  working(false);
  const list = r.studies || [];
  if (!list.length) return host.replaceChildren(el("p", "faint st-by-none", t("study.by.none", { name: r.user || name })));
  host.appendChild(el("p", "faint st-by-count", t("study.by.count", { n: list.length, count: num(list.length) })));
  const ul = el("ul", "st-by-list");
  ul.setAttribute("aria-label", t("study.by.listLabel", { name: r.user || name }));
  for (const s of list) ul.appendChild(studyItem(s, say));
  host.appendChild(ul);
}

// "Studies by a Lichess player": a name, and their public studies
function playerStudies() {
  const box = el("form", "st-by");
  box.noValidate = true;
  box.dataset.by = "";
  box.appendChild(el("h3", "st-eh", t("study.by.title")));
  box.appendChild(el("p", "faint", t("study.by.text")));
  const input = el("input", "field");
  input.id = "st-by-name";
  input.placeholder = t("study.by.placeholder");
  input.maxLength = 30;
  input.spellcheck = false;
  input.autocomplete = "off";
  input.autocapitalize = "off";
  const label = el("label", "label faint st-l", t("study.by.field"));
  label.htmlFor = input.id;
  const go = submitButton(t("study.by.go"));
  const { bad, status, row, say } = formEnd(go);
  const host = el("div", "st-by-host");
  box.append(label, input, bad, row, host);
  const working = (on) => { go.disabled = input.disabled = on; status.textContent = on ? t("study.by.busy") : ""; box.toggleAttribute("aria-busy", on); };
  input.addEventListener("input", () => say(""));
  box.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = input.value.trim().replace(/^@/, "");
    if (!name) {
      say(t("study.by.empty"));
      return input.focus();
    }
    loadStudies(name, host, say, working).then(() => { if (!input.disabled) input.focus(); });
  });
  return box;
}

// "Your studies", when signed in: the account's own list, private ones too once the sign-in has study:read. A sign-in
// without it (made before the scope was asked for) says so in a sentence, and where to sign in again; signed out says nothing.
async function yourStudies(host) {
  const account = await loadAccount();
  if (!host.isConnected || !account.signedIn) return;
  const box = el("section", "st-by st-your");
  box.dataset.your = "";
  box.appendChild(el("h3", "st-eh", t("study.your.title")));
  if (!signedIn(account) || !(account.scopes || []).includes("study:read")) {
    const p = el("p", "faint st-again");
    p.dataset.signinAgain = "";
    p.append(t("study.your.again") + " ");
    p.appendChild(link("#/settings/lichess", "st-ext", t("study.your.settings")));
    box.appendChild(p);
    return host.replaceChildren(box);
  }
  box.appendChild(el("p", "faint", t("study.your.text", { name: account.username })));
  const results = el("div", "st-by-host");
  const go = button(t("study.your.go"), () => loadStudies(account.username, results, say, working), "do go");
  go.dataset.yourGo = "";
  const { bad, status, row, say } = formEnd(go);
  const working = (on) => { go.disabled = on; status.textContent = on ? t("study.by.busy") : ""; box.toggleAttribute("aria-busy", on); };
  box.append(bad, row, results);
  host.replaceChildren(box);
}
