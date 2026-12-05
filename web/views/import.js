// Importing games, for the Library: PGN text (pasted, or read from files in the browser) goes to the server as it is,
// one request per file, and the server splits, checks and dedupes it. Paste FEN opens a position on the analysis
// board. lib: the library on screen, refreshed after games are added (null is fine).
import { app } from "../state.js";
import { api, el, toast, dialog } from "../ui.js";
import { fullFen, checkPosition } from "../position.js";
import { t, num } from "../i18n/i18n.js";

// items: [{ name, text }]; name is the file's, or "" for pasted text
async function importTexts(lib, items) {
  const sum = { added: [], duplicates: [], errors: [] };
  for (const it of items) {
    if (!it.text.trim()) {
      sum.errors.push({ file: it.name, game: 0, line: 0, message: t("library.import.emptyFile") });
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

export async function importFiles(lib, files) {
  if (!files.length) return;
  toast(files.length === 1 ? t("library.import.reading", { name: files[0].name }) : t("library.import.readingFiles", { count: files.length }));
  const items = await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text().catch(() => "") })));
  importTexts(lib, items);
}

// "38 added · 2 duplicates"; a single new game opens; problems open a list naming the game and the line
function report(lib, { added, duplicates, errors }, byFile) {
  const parts = [];
  if (added.length) parts.push(t("library.import.added", { count: num(added.length) }));
  if (duplicates.length) parts.push(t("library.import.duplicates", { n: duplicates.length, count: num(duplicates.length) }));
  if (errors.length) parts.push(t("library.import.unread", { count: errors.length }));
  if (!parts.length) parts.push(t("library.import.none"));
  if (added.length === 1 && !duplicates.length && !errors.length) {
    toast(t("library.import.single"));
    app.go("analyse", added[0]);
    return;
  }
  // the separator is the language's: Intl.ListFormat would drop the app's " · " idiom the tests know
  toast(parts.join(t("app.listSep")));
  if (lib && added.length) lib.refresh();
  if (errors.length) showErrors(errors, byFile);
}

function showErrors(errors, byFile) {
  const body = el("div", "imp-errors");
  body.appendChild(el("p", "faint", t("library.import.leftOut", { n: errors.length })));
  const table = el("table"), head = el("tr");
  const cols = [t("library.import.game"), t("library.import.line"), t("library.import.problem")];
  if (byFile) cols.unshift(t("library.import.file"));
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
  dialog({ title: t("library.import.unreadTitle", { n: errors.length }), body, cls: "imp-dlg" });
}

// Paste PGN: a dialog with a text area. Ctrl+Enter imports.
export async function pastePGN(lib) {
  const body = el("div", "imp-paste");
  const ta = el("textarea", "field imp-ta");
  ta.placeholder = "[Event \"…\"]\n\n1. e4 e5 2. Nf3 …\n\n" + t("library.paste.many");  // the PGN is an example, the same in every language
  ta.spellcheck = false;
  ta.setAttribute("aria-label", "PGN");
  body.append(ta, el("p", "faint imp-hint", t("library.paste.hint")));
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ta.closest("dialog").querySelector(".ask-row .do")?.click(); }
  });
  const go = dialog({ title: t("library.pastePGN"), body, picks: [[t("library.paste.import"), "do add", true]], cls: "imp-dlg" });
  ta.focus();
  if (!(await go)) return;
  if (!ta.value.trim()) return toast(t("library.paste.nothing"));
  importTexts(lib, [{ name: "", text: ta.value }]);
}

// Paste FEN: a position, checked by chess.js, opens on the analysis board
export async function pasteFEN(text = "", problem = "") {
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
  const go = dialog({ title: t("library.pasteFEN"), text: t("library.fen.text"), body, picks: [[t("library.fen.analyse"), "do", true]], cls: "imp-dlg" });
  input.focus();
  input.select();
  if (!(await go)) return;
  const fen = fullFen(input.value);
  if (!fen) return;
  // the same check as Play's setup: the pieces must allow the castling rights and en passant the FEN claims
  const c = checkPosition(fen);
  if (!c.ok) return pasteFEN(input.value, t("library.fen.bad", { error: c.error.replace(/\.$/, "") }));
  app.go("analyse", "fen", fen);
}
