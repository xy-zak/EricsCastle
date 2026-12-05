// What Play's two game screens share: the local game (play.js) and a live Lichess game (playlive.js) draw the same
// strips, clocks and looking-back line, so they look and read the same.
import { el, withKey } from "../ui.js";
import { th, t } from "../i18n/i18n.js";

export const LOW = 20000;  // under 20 s a clock turns red and pulses
export const other = (c) => (c === "w" ? "b" : "w");
export const side = (c) => (c === "w" ? "white" : "black");

// A player's strip above or below the board (pos "top" | "bottom"): their king, name and "to move" chip, and clock.
export const stripHTML = (pos) => `
      <div class="pl-strip" data-pos="${pos}">
        <span class="pl-who"><span class="pl-king"></span><span class="pl-name"></span><span class="pl-turn label">${th("play.toMove")}</span></span>
        <span class="pl-clock num" role="timer" aria-live="off"></span>
      </div>`;

// A quiet button for the status line, acting through the screen's delegated click (data-act).
export function statusButton(text, act, { cls = "bk", tip = "" } = {}) {
  const b = el("button", cls, text);
  b.type = "button";
  b.dataset.act = act;
  if (tip) b.dataset.tip = tip;
  return b;
}

// The status line while looking back at ply `viewing` (0: the start) of `sans`, from a start at `startPly`: which
// move is shown, and Back to the game (data-act "live", End).
export function lookingBack(s, viewing, startPly, sans) {
  const move = `${Math.ceil((startPly + viewing) / 2)}${(startPly + viewing) % 2 ? "." : "…"} ${sans[viewing - 1]}`;
  // the sentence's <b> is its label
  s.innerHTML = (viewing === 0 ? th("play.status.lookingStart") : th("play.status.lookingAt", { move })) + " ";
  for (const b of s.querySelectorAll("b")) b.replaceWith(el("span", "label faint", b.textContent));
  s.append(statusButton(t("play.status.back"), "live", { tip: withKey(t("play.status.back"), "End") }));
}

// The move from `from` to `to` in chess.js's position, as UCI, or "" when there is none. A promotion is the one
// asked for, else a queen.
export function uciOf(chess, from, to, promotion) {
  const moves = chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
  if (!moves.length) return "";
  const m = moves.find((x) => !x.promotion) || moves.find((x) => x.promotion === (promotion || "q")) || moves[0];
  return from + to + (m.promotion || "");
}
