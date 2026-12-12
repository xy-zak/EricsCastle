// What the Study tab's pieces share (study.js's own helper, imported by studyshelf.js, studyimport.js, studypage.js,
// studywiki.js and studyreader.js only): a study's words (topics, source, a language's name), the language picker and the
// topic boxes the Import dialog and the study page both have, the bits every form of the tab is made of (a labelled field,
// the refusal, status and submit row, closing the dialog around a form), telling the shelf it changed, and deleting a
// study with Undo.
import { api, el, ask, dropdown, toast, extLink } from "../ui.js";
import { isoDate } from "../words.js";
import { t, LANG } from "../i18n/i18n.js";

export const TOPICS = ["opening", "middlegame", "endgame", "tactics", "games", "other"];
export const SOURCES = ["import", "lichess", "wikibooks", "catalogue"];

export const topicName = (k) => t("study.topic." + k);
export const LEVELS = ["beginner", "intermediate", "advanced"];
export const levelName = (k) => (LEVELS.includes(k) ? t("study.level." + k) : k || "—");
export const sourceName = (k) => (SOURCES.includes(k) ? t("study.source." + k) : k || "—");
export const studyTitle = (s) => s.title || t("study.noTitle");
// a chapter's name; one with none is "Chapter 3"
export const chapterName = (c) => c.name || t("study.ch.n", { n: c.number });

// a language's name in the user's language ("Deutsch", "German"): "" is the caller's to word ("Not set"), and a code
// the browser doesn't know stays as it is
let names = null;
export function langName(code) {
  if (!code) return "";
  try {
    names ||= new Intl.DisplayNames([LANG], { type: "language" });
    const n = names.of(code);
    return n && n !== code ? n.charAt(0).toLocaleUpperCase(LANG) + n.slice(1) : code;
  } catch {
    return code;
  }
}

// a time the server gives (an ISO time, or another date the browser can read) as the library writes dates; what can't be
// read stays as it came
export function dateText(v) {
  if (!v) return "";
  const iso = /^\d{4}-\d\d-\d\d/.test(v) ? v : (() => { const d = new Date(v); return isNaN(d) ? "" : d.toISOString(); })();
  return (iso && isoDate(iso)) || String(v);
}

// where a study came from, as a link to lichess.org when it has one (a new tab), else as words
export function lichessURL(s) {
  const src = s.source || {};
  return src.url || ((src.kind === "lichess" || src.kind === "catalogue") && src.study ? `https://lichess.org/study/${src.study}` : "");
}
export function sourceCell(s) {
  const kind = s.source?.kind, url = lichessURL(s);
  if ((kind === "lichess" || kind === "catalogue") && url) {
    const a = extLink(url, "st-ext", sourceName(kind));
    a.dataset.tip = t("study.openOnLichess");
    return a;
  }
  return document.createTextNode(sourceName(kind));
}

// a code a person typed: mirror of store.ValidLang in Go (internal/store/settings.go), the one rule for a study's
// language too: two or three lowercase letters, then at most one region or script subtag ("fr", "pt-BR")
const CODE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/i;

// langPicker(value): a dropdown (Not set, English, Deutsch, Other…) and, under "Other…", a field for a short code.
// value() is the code, "" for not set, or null for a code that isn't one (the field says so, in place).
export function langPicker(value = "", { id = "" } = {}) {
  const box = el("div", "st-lang");
  const opts = [{ value: "", text: t("study.notSet") }, { value: "en", text: langName("en") }, { value: "de", text: langName("de") }];
  if (value && !opts.some((o) => o.value === value)) opts.push({ value, text: langName(value) });
  opts.push({ value: "*other", text: t("study.lang.other") });
  const dd = dropdown(opts, value, { name: t("study.imp.language"), cls: "st-dd" });
  if (id) dd.id = id;
  const code = el("input", "field st-code");
  code.placeholder = t("study.lang.codePlaceholder");
  code.setAttribute("aria-label", t("study.lang.code"));
  code.maxLength = 12;
  code.spellcheck = false;
  code.autocomplete = "off";
  code.hidden = true;
  const bad = el("p", "st-bad", t("study.lang.bad"));
  bad.hidden = true;
  dd.addEventListener("change", () => {
    code.hidden = dd.value !== "*other";
    bad.hidden = true;
    if (!code.hidden) code.focus();
  });
  code.addEventListener("input", () => { bad.hidden = true; });
  box.append(dd, code, bad);
  return {
    el: box,
    dd,
    value() {
      if (dd.value !== "*other") return dd.value;
      const c = code.value.trim();
      if (CODE.test(c)) return c.toLowerCase();
      bad.hidden = false;
      code.focus();
      return null;
    },
  };
}

// topicBoxes(selected): a checkbox for each topic; value() the ticked ones, in the topics' order
export function topicBoxes(selected = []) {
  const box = el("div", "st-topics");
  box.setAttribute("role", "group");
  const boxes = TOPICS.map((k) => {
    const label = el("label", "check"), input = el("input");
    input.type = "checkbox";
    input.value = k;
    input.checked = selected.includes(k);
    label.append(input, topicName(k));
    box.appendChild(label);
    return input;
  });
  return { el: box, value: () => boxes.filter((b) => b.checked).map((b) => b.value) };
}

// ── the bits the tab's forms are made of ──
// closeOf(node): closes the dialog the node is in, if any
export const closeOf = (node) => node.closest("dialog")?.close();

// field(host, label, control, { cls, forId }): a labelled control as the next field of host; forId makes the label a
// <label for> (else the label is a plain span, for a control that is a group)
export function field(host, label, control, { cls = "", forId = "" } = {}) {
  const f = el("div", ("st-field " + cls).trim()), l = el(forId ? "label" : "span", "label faint st-l", label);
  if (forId) l.htmlFor = forId;
  f.append(l, control);
  host.appendChild(f);
  return f;
}

// submitButton(label): the green button that submits its form
export function submitButton(label) {
  const go = el("button", "do go", label);
  go.type = "submit";
  go.dataset.go = "";
  return go;
}

// badLine(): the line a form's refusal is said in (a role=alert paragraph, hidden until say(text) gives it words; say("")
// hides it again)
export function badLine() {
  const bad = el("p", "st-bad");
  bad.setAttribute("role", "alert");
  bad.dataset.bad = "";
  bad.hidden = true;
  return { bad, say: (m) => { bad.textContent = m; bad.hidden = !m; } };
}

// formEnd(go): the end of a form: the refusal's line and, in a row of its own, the status line (role=status) and the
// button go
export function formEnd(go) {
  const status = el("p", "st-status faint");
  status.setAttribute("role", "status");
  const row = el("div", "ask-row");
  row.append(status, go);
  return { ...badLine(), status, row };
}

// the shelf (if it is on screen) draws itself again when it hears this: a study came back, or was changed elsewhere
export const shelfChanged = () => document.dispatchEvent(new CustomEvent("studies"));

// deleteStudy(s): asks, deletes (the files go to the trash), and toasts with Undo, which restores the study.
// Resolves true once it is gone. The shelf is told when it comes back.
export async function deleteStudy(s) {
  if (!(await ask(t("study.del.title", { title: studyTitle(s) }), t("study.del.text"), t("study.del.button"), "do stop"))) return false;
  let r;
  try {
    r = await api("/api/studies/" + encodeURIComponent(s.id), { method: "DELETE" });
  } catch (err) {
    toast(err.message);
    return false;
  }
  toast(t("study.del.done", { title: studyTitle(s) }), { action: [t("study.del.undo"), () => undo(s, r?.key)] });
  return true;
}
async function undo(s, key) {
  try {
    await api("/api/studies/restore", { method: "POST", body: { key } });
  } catch (err) {
    return toast(err.message);
  }
  toast(t("study.restored", { title: studyTitle(s) }));
  shelfChanged();
}
