// What Play's two game screens share: the local game (play.js) and a live Lichess game (playlive.js) draw the same
// strips, clocks and looking-back line, so they look and read the same, and premove the same way (against the bot,
// and in a Lichess game).
import { el, withKey } from "../ui.js";
import { th, t } from "../i18n/i18n.js";
import { Chess } from "../vendor/chess.js";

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

// The position our premoves come from while it's the other side's turn in `chess`: the same with `us` to move and no
// en passant (the other side's last move may not make sense for us). Null when that can't be a position: the game is
// over, or the side to move is in check.
export function premovePosition(chess, us) {
  if (chess.isGameOver() || chess.inCheck()) return null;
  const parts = chess.fen().split(" ");
  parts[1] = us;
  parts[3] = "-";
  try { return new Chess(parts.join(" ")); } catch { return null; }
}

// One premove, as on Lichess: a move picked while it's the other side's turn, shown on the board (Board.premove) and
// played as soon as the turn comes, if it is legal then; one at a time, a new one replacing it. Esc, a right-click or
// a press on an empty square takes it back. The screen calls pick() for a move made on the other side's turn, take()
// when its own turn comes, clear() on a takeback or the end, and draw() after redrawing the board.
export class Premove {
  constructor(board, host) {
    this.board = board;
    this.host = host;
    this.move = null;  // { from, to, uci }
    this.onDown = (e) => {
      if (!this.move) return;
      if (e.button === 2) return this.clear();
      const sq = e.button === 0 && board.sqAt(e.clientX, e.clientY);
      if (sq && !board.pos.get(sq)) this.clear();
    };
    this.onKey = (e) => {
      if (e.key === "Escape" && this.move) { e.preventDefault(); this.clear(); }
    };
    host.addEventListener("pointerdown", this.onDown, true);
    document.addEventListener("keydown", this.onKey);
  }
  // pick(position, from, to): from–to in premovePosition's position as the premove (a promotion is a queen: there's
  // no time to ask); false when it isn't a move there
  pick(position, from, to) {
    const uci = position && uciOf(position, from, to);
    if (!uci) return false;
    this.move = { from, to, uci };
    this.draw();
    return true;
  }
  // take(chess): the premove as a legal move in chess (our turn now), as UCI, or "" when it isn't one; it goes either way
  take(chess) {
    const p = this.move;
    if (!p) return "";
    this.clear();
    return uciOf(chess, p.from, p.to, p.uci[4]);
  }
  clear() {
    this.move = null;
    this.draw();
  }
  draw() { this.board.premove(this.move?.from, this.move?.to); }
  destroy() {
    this.host.removeEventListener("pointerdown", this.onDown, true);
    document.removeEventListener("keydown", this.onKey);
  }
}
