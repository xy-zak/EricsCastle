// A tool pane that answers for the position on show (the Study reader's own helper, imported by studyreader.js only):
// the Tablebase and the Wikibooks panes are both "ask something about this position, but only while my tab is shown and
// the position has stood still for a moment, keep the answers, say so while it is on its way, and offer Try again when
// it fails". positionPane does that once.
//
//   positionPane({ box, prefix, key, ask, draw, live, after })
//     box      (use(box) later, when the page that holds it is built) the pane's element, which the pane fills
//     prefix   "tb" or "wb": the classes of its sentences (rd-<prefix>-say) and its words (study.<prefix>.loading,
//              .busy, .unreachable, .retry)
//     key(fen) what the answers are kept by (the tablebase's by the whole FEN, Wikibooks' by the position without counters)
//     ask(fen) a promise of the answer; a failure carries the HTTP status as an Error does (ui.js's api)
//     draw(answer, fen, box)  puts the answer into box (the pane has taken is-loading off it)
//     live(fen)  whether an answer for fen is still wanted: the reader is on screen, its tab is shown, the position is fen
//     after    ms the position stays put before it is asked about (default AFTER)
//   drawTablebase(res, fen, box) is the tablebase pane's draw.
//   → { use(box), show(fen, note), stop() }: show draws what is known now (or note, a sentence, when there is nothing to ask), else
//     asks after `after` ms, the last answer staying, faint, while the next is on its way; stop() drops a request not yet made.
import { el, esc } from "../ui.js";
import { t, th, has, num } from "../i18n/i18n.js";
import { fairSentence } from "../state.js";

export const AFTER = 300;

// the tablebase's answer (GET /api/tablebase) as the pane shows it: the verdict for the side to move with its distances, and the moves, each a button the reader plays (data-uci)
export function drawTablebase(res, fen, box) {
  const white = fen.split(" ")[1] !== "b";
  const camel = (c) => String(c || "").replace(/-(\w)/g, (_, x) => x.toUpperCase());  // "cursed-win" → cursedWin, the catalog's key
  const word = (c) => (has("study.tb.cat." + camel(c)) ? t("study.tb.cat." + camel(c)) : c || "");
  // the distances, as the side that moves has them: how far to the next capture or pawn move (DTZ) and to mate (DTM)
  const dist = (r) => ["dtz", "dtm"].filter((k) => r[k] != null)
    .map((k) => `<span class="rd-tb-d" data-tip="${esc(t("study.tb." + k + "Tip"))}">${esc(t("study.tb." + k, { n: num(Math.abs(r[k])) }))}</span>`).join(" ");
  let h;
  if (res.checkmate) h = `<p class="rd-tb-head" data-tb-result="checkmate">${th("study.tb.checkmate")}</p>`;
  else if (res.stalemate) h = `<p class="rd-tb-head" data-tb-result="stalemate">${th("study.tb.stalemate")}</p>`;
  else if (res.insufficient) h = `<p class="rd-tb-head" data-tb-result="draw">${th("study.tb.insufficient")}</p>`;
  else {
    const tip = has("study.tb.tip." + camel(res.category)) ? `<p class="rd-tb-tip faint">${th("study.tb.tip." + camel(res.category))}</p>` : "";
    h = `<p class="rd-tb-head" data-tb-result="${esc(res.category)}">${th("study.tb.head", { side: t(white ? "study.tb.white" : "study.tb.black"), result: word(res.category) })} ${dist(res)}</p>${tip}`;
  }
  const moves = Array.isArray(res.moves) ? res.moves : [];
  let list = "";
  if (moves.length) {
    list = `<ol class="rd-tb-moves" aria-label="${esc(t("study.tb.moves"))}">${moves.map((m) =>
      `<li><button class="rd-tbm" type="button" data-uci="${esc(m.uci)}" data-tip="${esc(t("study.tb.play", { move: m.san }))}"><span class="rd-tbm-san">${esc(m.san)}</span> <span class="rd-tbm-res">${esc(word(m.category))}</span> <span class="rd-tbm-dist">${dist(m)}</span></button></li>`).join("")}</ol>`;
  } else if (!res.checkmate && !res.stalemate && !res.insufficient) list = `<p class="faint rd-tb-say">${th("study.tb.noMoves")}</p>`;
  box.innerHTML = h + list;
}

// positionPane: see the head of this file
export function positionPane({ box = null, prefix, key, ask, draw, live, after = AFTER }) {
  const say = `rd-${prefix}-say`, memo = new Map();
  let timer = 0, shown = "";

  const paint = (answer, fen) => {
    box.classList.remove("is-loading");
    draw(answer, fen, box);
  };
  const sentence = (text, retry) => {
    box.classList.remove("is-loading");
    const kids = [el("p", say, text)];
    if (retry) {
      const b = el("button", "bk", t(`study.${prefix}.retry`));
      b.type = "button";
      b.dataset.retry = "";
      b.addEventListener("click", () => show(shown));
      const row = el("p", "row");
      row.appendChild(b);
      kids.push(row);
    }
    box.replaceChildren(...kids);
  };
  const fail = (err) => {
    if (err.status === 429 || err.status === 503) sentence(t(`study.${prefix}.busy`), true);
    else if (err.status === 502) sentence(t(`study.${prefix}.unreachable`), true);
    else if (err.status === 403) sentence(err.message || fairSentence());
    else sentence(err.message);
  };

  async function fetchFor(fen) {
    if (!live(fen)) return;
    let answer;
    try {
      answer = await ask(fen);
    } catch (err) {
      if (live(fen)) fail(err);
      return;
    }
    memo.set(key(fen), answer);
    if (live(fen)) paint(answer, fen);
  }

  function show(fen, note = "") {
    clearTimeout(timer);
    shown = fen;
    if (!box || !live(fen)) return;
    if (note) {
      box.classList.remove("is-loading");
      box.replaceChildren(el("p", say + " faint", note));
      return;
    }
    const k = key(fen);
    if (memo.has(k)) return paint(memo.get(k), fen);
    // the last answer stays, faint, while the next is on its way
    box.classList.add("is-loading");
    if (!box.children.length || box.querySelector("." + say)) box.replaceChildren(el("p", say + " faint", t(`study.${prefix}.loading`)));
    timer = setTimeout(() => fetchFor(fen), after);
  }
  return { use: (b) => { box = b; }, show, stop: () => clearTimeout(timer) };
}
