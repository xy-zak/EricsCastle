// Importing games, for the Library: PGN text (pasted, or read from files in the browser) goes to the server as it is,
// one request per file, and the server splits, checks and dedupes it. Paste FEN opens a position on the analysis
// board. lib: the library on screen, refreshed after games are added (null is fine).
import { app } from "../state.js";
import { api, el, toast, dialog } from "../ui.js";
import { validateFen } from "../vendor/chess.js";
import { fullFen } from "../position.js";

// items: [{ name, text }]; name is the file's, or "" for pasted text
async function importTexts(lib, items) {
  const sum = { added: [], duplicates: [], errors: [] };
  for (const it of items) {
    if (!it.text.trim()) {
      sum.errors.push({ file: it.name, game: 0, line: 0, message: "There's nothing in this file." });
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
  toast(files.length === 1 ? `Reading ${files[0].name}…` : `Reading ${files.length} files…`);
  const items = await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text().catch(() => "") })));
  importTexts(lib, items);
}

// "38 added · 2 duplicates"; a single new game opens; problems open a list naming the game and the line
function report(lib, { added, duplicates, errors }, byFile) {
  const parts = [];
  if (added.length) parts.push(`${added.length.toLocaleString("en-GB")} added`);
  if (duplicates.length) parts.push(`${duplicates.length.toLocaleString("en-GB")} ${duplicates.length === 1 ? "duplicate" : "duplicates"}`);
  if (errors.length) parts.push(`${errors.length} couldn't be read`);
  if (!parts.length) parts.push("No games found");
  if (added.length === 1 && !duplicates.length && !errors.length) {
    toast("1 game added. Here it is.");
    app.go("analyse", added[0]);
    return;
  }
  toast(parts.join(" · "));
  if (lib && added.length) lib.refresh();
  if (errors.length) showErrors(errors, byFile);
}

function showErrors(errors, byFile) {
  const body = el("div", "imp-errors");
  body.appendChild(el("p", "faint", errors.length === 1 ? "This game was left out; the rest were imported." : "These games were left out; the rest were imported."));
  const table = el("table"), head = el("tr");
  const cols = byFile ? ["File", "Game", "Line", "Problem"] : ["Game", "Line", "Problem"];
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
  dialog({ title: errors.length === 1 ? "1 game couldn't be read" : `${errors.length} games couldn't be read`, body, cls: "imp-dlg" });
}

// Paste PGN: a dialog with a text area. Ctrl+Enter imports.
export async function pastePGN(lib) {
  const body = el("div", "imp-paste");
  const ta = el("textarea", "field imp-ta");
  ta.placeholder = "[Event \"…\"]\n\n1. e4 e5 2. Nf3 …\n\nOne game or many.";
  ta.spellcheck = false;
  ta.setAttribute("aria-label", "PGN");
  body.append(ta, el("p", "faint imp-hint", "Ctrl+Enter imports."));
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ta.closest("dialog").querySelector(".ask-row .do")?.click(); }
  });
  const go = dialog({ title: "Paste PGN", body, picks: [["+ Import", "do add", true]], cls: "imp-dlg" });
  ta.focus();
  if (!(await go)) return;
  if (!ta.value.trim()) return toast("Nothing to import.");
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
  const go = dialog({ title: "Paste FEN", text: "A position to analyse, as FEN.", body, picks: [["Analyse", "do", true]], cls: "imp-dlg" });
  input.focus();
  input.select();
  if (!(await go)) return;
  const fen = fullFen(input.value);
  if (!fen) return;
  const ok = validateFen(fen);
  if (!ok.ok) return pasteFEN(input.value, "That isn't a position: " + ok.error.replace(/^Invalid FEN: /, "").replace(/\.?$/, "."));
  app.go("analyse", "fen", fen);
}
