// AnalyseHeaders: the game's own details in Analyse, the section under the board (event and round, site, date,
// result and how it ended, rated or casual, variant, tournament, time control and speed, opening, the game's
// comment), with its Edit and Delete buttons; and the words a game's data gives for a speed ("blitz") and a PGN
// Termination ("Time forfeit"), in this language when the catalog knows them. headersHTML(game) is the section's
// HTML. Imported only by views/analyse.js (the Book tab's speed chips, analysebook.js, take speedWord from here).
import { esc } from "../ui.js";
import { longDate, resultText, tcText } from "../words.js";
import { t, th, has } from "../i18n/i18n.js";

export function headersHTML(g) {
  const h = g.headers, v = (k) => (h[k] && h[k] !== "?" && h[k] !== "-" ? h[k] : "");
  const rows = [];
  const add = (label, html) => html && rows.push(`<div class="an-prop"><dt class="label faint">${label}</dt><dd>${html}</dd></div>`);
  add(th("analyse.head.event"), esc(v("Event")) + (v("Round") ? ` <span class="faint">${th("analyse.head.round", { round: v("Round") })}</span>` : ""));
  const link = (text) => (/^https?:\/\//i.test(text) ? `<a class="an-link" href="${esc(text)}" target="_blank" rel="noopener noreferrer">${esc(text.replace(/^https?:\/\/(www\.)?/i, ""))}</a>` : esc(text));
  // Chess.com's PGN says Site "Chess.com" and keeps the game's address in Link
  add(th("analyse.head.site"), link(!/^https?:\/\//i.test(v("Site")) && /^https?:\/\//i.test(v("Link")) ? v("Link") : v("Site")));
  add(th("analyse.head.date"), esc(longDate(g.row?.date || v("Date"))));
  // how it ended: the library's own word for a game played here or synced (row.ending), else the PGN's Termination
  const ending = g.row?.ending;
  const ended = ending ? (has("analyse.ending." + ending) ? t("analyse.ending." + ending) : ending) : v("Termination") ? terminationWord(v("Termination")) : "";
  add(th("analyse.head.result"), esc(resultText(g.result)) + (ended ? ` <span class="faint">${esc(ended)}</span>` : ""));
  // rated or casual, the variant and the tournament: known for games played here and synced from Lichess only
  if (g.row?.rated != null) add(th("analyse.head.rated"), th(g.row.rated ? "analyse.rated" : "analyse.casual"));
  if (g.row?.variant) add(th("analyse.head.variant"), esc(has("analyse.variant." + g.row.variant) ? t("analyse.variant." + g.row.variant) : g.row.variant));
  if (g.row?.tournament) add(th("analyse.head.tournament"), g.row.source === "local" ? th("analyse.thisApp") : link(g.row.tournament));
  const tc = tcText(g.row?.base, g.row?.inc);
  add(th("analyse.head.timeControl"), tc ? `<span class="num">${esc(tc)}</span> <span class="faint">${esc(speedWord(g.row?.speed))}</span>` : esc(g.row?.speed === "correspondence" ? speedWord("correspondence") : ""));
  if (g.opening) add(th("analyse.head.opening"), `${esc(g.opening.name)} <span class="faint num">${esc(g.opening.eco)}</span>`);
  return `
    <section class="an-sec an-info" aria-labelledby="an-h-info">
      <h2 class="an-h" id="an-h-info">${th("analyse.about")}</h2>
      <dl class="an-props">${rows.join("")}</dl>
      ${g.comment ? `<p class="an-comment">${esc(g.comment)}</p>` : ""}
      <p class="row an-end"><button class="bk" type="button" data-go="edit" data-tip="${esc(t("analyse.editTip"))}">${th("analyse.edit")}</button><button class="do stop" type="button" data-go="delete" data-tip="${esc(t("analyse.deleteTip"))}">${th("analyse.delete")}</button></p>
    </section>`;
}

// a speed's name from the catalog, whatever its case ("ultraBullet", "blitz"): the catalog's keys are lowercase.
// A speed it has no word for stays as it came, and no speed is "".
export const speedWord = (sp) => {
  const k = "analyse.speed." + String(sp || "").toLowerCase();
  return sp && has(k) ? t(k) : sp || "";
};
function terminationWord(term) {
  const low = term.toLowerCase(), k = "analyse.termination." + low.replace(/ (\w)/g, (_, c) => c.toUpperCase());
  return has(k) ? t(k) : low;
}
