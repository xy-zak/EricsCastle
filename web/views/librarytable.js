// LibraryTable: the library's table drawing, as pure functions of what they're given: a row (rowHTML), the
// Accuracy cell (accHTML), a row's star (starHTML), which sides a row speaks for (yourSides, sidesOf), the head with
// its sort buttons (headHTML) and the pager under it (drawPager). No state and no DOM of its own: the Library view
// draws what these return, and passes the page and total it knows. Imported only by views/library.js.
import { esc } from "../ui.js";
import { cap, movesOf, resultText, scoreBox, shortDate, speedName, tcText } from "../words.js";
import { label as labelOf, labelMark } from "../analysis/labels.js";
import { t, th, num } from "../i18n/i18n.js";

export const PAGE = 100;  // rows a page shows (the pager's step)
// the notable labels: the Label filter's choices and the Accuracy column's marks, best to worst
export const MARKS = ["brilliant", "great", "inaccuracy", "mistake", "miss", "blunder"];
// the table's columns, in order: each side's name with its rating inside the same cell (elo: the rating's own sort),
// the score between them. Sort is the column's sort key, first how it sorts first (dates newest first, the rest A to
// Z), by its tooltip.
const COLUMNS = [
  { sort: "date", label: t("library.col.date"), by: t("library.sortBy.date"), first: "-date", cls: "c-date num" },
  { sort: "white", label: t("app.white"), by: t("library.sortBy.white"), first: "white", cls: "c-player c-w",
    elo: { sort: "whiteElo", label: t("library.col.rating"), by: t("library.sortBy.whiteElo"), first: "-whiteElo" } },
  { sort: "result", label: t("library.col.result"), by: t("library.sortBy.result"), first: "result", cls: "c-score" },
  { sort: "black", label: t("app.black"), by: t("library.sortBy.black"), first: "black", cls: "c-player c-b",
    elo: { sort: "blackElo", label: t("library.col.rating"), by: t("library.sortBy.blackElo"), first: "-blackElo" } },
  { sort: "opening", label: t("library.col.opening"), by: t("library.sortBy.opening"), first: "opening", cls: "c-open" },
  { sort: "speed", label: t("library.col.speed"), by: t("library.sortBy.speed"), first: "speed", cls: "c-speed" },
  { sort: "plies", label: t("library.col.moves"), by: t("library.sortBy.moves"), first: "-plies", cls: "c-moves num" },
  { sort: "accuracy", label: t("library.col.accuracy"), by: t("library.sortBy.accuracy"), first: "-accuracy", cls: "c-acc" },
];
// every sort the columns offer, in their order (a side's name then its rating): keys, validation
export const SORTS = COLUMNS.flatMap((c) => [c, ...(c.elo ? [c.elo] : [])]).filter((c) => c.sort);
export const lastPage = (total) => Math.max(1, Math.ceil(total / PAGE));
// a speed's name: every one of SPEEDS has library.speed.<speed>; anything else capitalised as it came
export const speedLabel = (s) => speedName(s) || cap(s);

// ── a table row. Every value from a game goes through esc(). ──
// Your games are plain (r-mine); everyone else's are grey. An engine's name is marked Bot (r-bot); your side's name
// carries .you (not bold: nothing in a row is bold but the Accuracy it speaks for). Each name
// is plain; between the two players, each side's score in a solid box: green won, red lost, grey drew.
// your side, as the server says it (row.you: the one rule the filters and sorts use too)
function yourSides(r) {
  return { white: r.you === "white" || r.you === "both", black: r.you === "black" || r.you === "both" };
}
// the sides the Accuracy column speaks for (bold, and whose label marks it counts): the player filter's side when the
// player is in the game, else yours; neither: both sides' marks, nothing bold (as the Label filter counts)
export function sidesOf(r, ctx) {
  if (ctx.player) {
    let white = String(r.white || "").toLowerCase() === ctx.player, black = String(r.black || "").toLowerCase() === ctx.player;
    if (white || black) return { white, black, bold: true };
  }
  const y = yourSides(r);
  return y.white || y.black ? { ...y, bold: true } : { white: true, black: true, bold: false };
}
export function rowHTML(r, i, ctx) {
  const bot = r.whiteBot || r.blackBot;
  const cls = (r.mine ? "r-mine" : "") + (bot ? " r-bot" : "");
  const yours = yourSides(r);
  // a side's cell: its name, an engine's Bot mark, and its rating (or an engine's level) in brackets, faint. The name
  // gives way (…) before the rating does; White's side is right-aligned against the score, Black's starts after it.
  const player = (name, side, isBot, you, elo, level) => {
    const rate = elo ? String(elo) : level ? t("library.level", { n: level }) : "";
    return `<td class="c-player c-${side[0]}"><span class="pn-cell">` +
      `<span class="pn${you ? " you" : ""}">${esc(name || "?")}</span>` +
      (isBot ? ` <span class="lib-bot">${th("library.bot")}</span>` : "") +
      (rate ? ` <span class="pn-elo num">(${esc(rate)})</span>` : "") + `</span></td>`;
  };
  // the score between the players: White's then Black's, each in a solid box for how that side did
  const sc = scoreBox(r.result);
  const score = `<td class="c-score num" aria-label="${esc(resultText(r.result))}">` +
    (sc ? sc.map(([v, o]) => `<span class="sc sc-${o}" aria-hidden="true">${v}</span>`).join("") : `<span class="faint" aria-hidden="true">–</span>`) + `</td>`;
  const tc = tcText(r.base, r.inc);
  const ticked = ctx.sel.has(r.id), here = ctx.here === r.id;
  const rc = (cls + (ticked ? " sel" : "") + (here ? " r-here" : "")).trim();
  return `<tr data-i="${i}" data-id="${esc(r.id)}"${rc ? ` class="${rc}"` : ""}${here ? ` aria-current="true"` : ""}>` +
    `<td class="c-pick"><span class="lib-pick"><input type="checkbox" data-tick${ticked ? " checked" : ""} aria-label="${esc(t("library.tick"))}" data-tip="${esc(t("library.tickTip"))}">${starHTML(r)}</span></td>` +
    `<td class="num c-date"><a href="#/analyse/${encodeURIComponent(r.id)}" tabindex="-1">${esc(shortDate(r.date))}</a>` +
    (here ? `<span class="lib-here" data-tip="${esc(t("library.inAnalyseTip"))}">${th("library.inAnalyse")}</span>` : "") + `</td>` +
    player(r.white, "white", r.whiteBot, yours.white, r.whiteElo, r.whiteLevel) + score +
    player(r.black, "black", r.blackBot, yours.black, r.blackElo, r.blackLevel) +
    `<td class="c-open">${r.opening ? esc(r.opening) : `<span class="faint">—</span>`}${r.eco ? ` <span class="faint num nw">${esc(r.eco)}</span>` : ""}</td>` +
    `<td class="c-speed">${esc(speedLabel(r.speed))}${tc ? ` <span class="faint num">${esc(tc)}</span>` : ""}</td>` +
    `<td class="c-moves num">${movesOf(r.plies)}</td>` +
    accHTML(r, ctx, sidesOf(r, ctx)) + `</tr>`;
}

// ── the Accuracy cell: both sides' accuracy (White's first, as the columns go), the side it speaks for in bold, then
// that side's notable labels as their dots (a count after any but one), which open into their glyphs while the row
// is hovered or under the cursor (labelMark, as the move list's current move); its tooltip has every
// number with one decimal, each side's estimated performance (≈) and labels. Unanalysed: a quiet dash; queued: the
// word; running: a small bar and how far it's got. ──
export function accHTML(r, ctx, sides) {
  const run = ctx.queue.running;
  if (run && run.id === r.id) {
    const pct = run.plies ? Math.round((100 * run.ply) / run.plies) : 0;
    return `<td class="c-acc"><span class="acc-run" data-tip="${esc(t("library.acc.runningTip", { ply: run.ply, plies: run.plies }))}">` +
      `<span class="acc-bar" aria-hidden="true"><i style="width:${pct}%"></i></span><span class="num">${esc(t("library.acc.pct", { pct }))}</span></span></td>`;
  }
  if (!r.analysed || !r.accuracy) {
    if (ctx.queue.ids.has(r.id)) return `<td class="c-acc"><span class="acc-q faint" data-tip="${esc(t("library.acc.queuedTip"))}">${th("library.acc.queued")}</span></td>`;
    return `<td class="c-acc"><span class="acc-none faint" data-tip="${esc(t(r.unanalysable ? "library.acc.cant" : "library.acc.none"))}">—</span></td>`;
  }
  const a = r.accuracy, c = r.counts || {}, pf = r.perf || {};
  const n = (v) => (v == null ? "–" : num(Math.round(v)));
  const side = (v, on) => `<span class="${on && sides.bold ? "you" : ""}">${n(v)}</span>`;
  // the marks: the labels of the sides it speaks for, added up
  const marks = MARKS.map((id) => {
    const k = (sides.white ? c.white?.[id] || 0 : 0) + (sides.black ? c.black?.[id] || 0 : 0);
    return k ? `<span class="acc-mk">${labelMark(id)}${k > 1 ? `<span class="num">${k}</span>` : ""}</span>` : "";
  }).join("");
  // the tooltip
  const d1 = (v) => (v == null ? "–" : num(Math.round(v * 10) / 10, 1));
  const perf = (v) => (v == null ? "–" : "≈" + v);
  const list = (cs) => MARKS.filter((id) => cs?.[id]).map((id) => t("library.acc.count", { label: labelOf(id).word, n: cs[id] })).join(", ");
  let tip = t("library.acc.tip", { white: d1(a.white), black: d1(a.black), wperf: perf(pf.white), bperf: perf(pf.black) });
  for (const [s, word] of [["white", t("app.white")], ["black", t("app.black")]]) {
    const l = list(c[s]);
    if (l) tip += " " + t("library.acc.tipLabels", { side: word, list: l });
  }
  return `<td class="c-acc"><span class="acc" data-tip="${esc(tip)}"><span class="acc-n num">${side(a.white, sides.white)}<span class="acc-sep" aria-hidden="true">·</span>${side(a.black, sides.black)}</span>` +
    (marks ? `<span class="acc-mks">${marks}</span>` : "") + `</span></td>`;
}

// a row's star: filled when it's a favourite (the glyph says it as well as the colour)
export function starHTML(r) {
  const tip = t(r.favourite ? "library.fav.on" : "library.fav.off");
  return `<button class="lib-star${r.favourite ? " on" : ""}" type="button" data-star aria-pressed="${!!r.favourite}" aria-label="${esc(tip)}" data-tip="${esc(tip)}">${r.favourite ? "★" : "☆"}</button>`;
}

// the table's head: each column's sort button (a side's name and its rating, two in one cell), and the tick-all box
export function headHTML(sort) {
  const [key, desc] = [sort.replace(/^-/, ""), sort.startsWith("-")];
  const btn = (c) => {
    const on = c.sort === key;
    const tip = t(on ? "library.sortTipOn" : "library.sortTip", { sort: c.by });
    return `<button class="th-sort${on ? " on" : ""}" type="button" data-sort="${c.sort}" data-tip="${esc(tip)}">${esc(c.label)}<span class="th-dir" aria-hidden="true">${on ? (desc ? "↓" : "↑") : ""}</span></button>`;
  };
  const cells = COLUMNS.map((c) => {
    const cls = c.cls ? ` class="${c.cls}"` : "";
    const on = c.sort === key || c.elo?.sort === key;
    const aria = on ? ` aria-sort="${desc ? "descending" : "ascending"}"` : "";
    // a side's header: its name and its rating, two sort buttons in one cell
    if (c.elo) return `<th${cls}${aria}>${btn(c)}<span class="th-paren faint" aria-hidden="true"> (</span>${btn(c.elo)}<span class="th-paren faint" aria-hidden="true">)</span></th>`;
    return `<th${cls}${aria}>${btn(c)}</th>`;
  });
  const pick = `<th class="c-pick"><span class="lib-pick"><input type="checkbox" data-tick-page aria-label="${esc(t("library.tickPage"))}" data-tip="${esc(t("library.tickPage"))}"><span class="lib-star-gap" aria-hidden="true"></span></span></th>`;
  return `<thead><tr>${pick}${cells.join("")}</tr></thead>`;
}

// the pager under the table: the first and last pages and a window around this one, with … between, then how many
// rows this page shows of the whole. The current page is a button too (aria-current), inked.
export function drawPager(box, page, total) {
  box.hidden = !total;
  if (!total) return void (box.innerHTML = "");
  const last = lastPage(total), cur = page;
  const shape = `${cur} ${last} ${total}`;
  if (box.dataset.shape === shape) return;
  box.dataset.shape = shape;
  const pages = [...new Set([1, last, cur - 1, cur, cur + 1])].filter((n) => n >= 1 && n <= last).sort((a, b) => a - b);
  const list = [];
  pages.forEach((n, i) => {
    if (i && n - pages[i - 1] > 1) list.push(`<span class="lib-pg-dots faint" aria-hidden="true">…</span>`);
    list.push(`<button class="inl lib-pg${n === cur ? " on" : ""}" type="button" data-page="${n}" aria-label="${esc(t("library.page.go", { n }))}"${n === cur ? ' aria-current="page"' : ""}>${num(n)}</button>`);
  });
  const from = (cur - 1) * PAGE + 1, to = Math.min(total, cur * PAGE);
  box.innerHTML =
    `<button class="inl lib-pg-step" type="button" data-page-prev aria-label="${esc(t("library.page.prev"))}" data-tip="${esc(t("library.page.prev"))}"${cur <= 1 ? " disabled" : ""}>‹ <span class="lib-pg-w">${th("library.page.prevShort")}</span></button>` +
    `<span class="lib-pg-list">${list.join("")}</span>` +
    `<button class="inl lib-pg-step" type="button" data-page-next aria-label="${esc(t("library.page.next"))}" data-tip="${esc(t("library.page.next"))}"${cur >= last ? " disabled" : ""}><span class="lib-pg-w">${th("library.page.nextShort")}</span> ›</button>` +
    `<span class="faint num lib-pg-n">${th("library.page.range", { from: num(from), to: num(to), total: num(total) })}</span>`;
}
