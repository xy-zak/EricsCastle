// What Play's two game screens share: the local game (play.js) and a live Lichess game (playlive.js) draw the same
// strips, clocks and looking-back line, so they look and read the same, and premove the same way (against the bot,
// and in a Lichess game).
import { el } from "../ui.js";
import { th, t } from "../i18n/i18n.js";
import { pieceSVG } from "../board/board.js";
import { moveNumber, clockText, colourName } from "../words.js";

export const LOW = 20000;  // under 20 s a clock turns red and pulses
export const other = (c) => (c === "w" ? "b" : "w");
export const side = (c) => (c === "w" ? "white" : "black");

// A player's strip above or below the board (pos "top" | "bottom"): their king, name and "to move" chip, the pieces
// they have taken with the material lead (paintCaps), and clock.
export const stripHTML = (pos) => `
      <div class="pl-strip" data-pos="${pos}">
        <span class="pl-who"><span class="pl-king"></span><span class="pl-name"></span><span class="pl-turn label">${th("play.toMove")}</span><span class="pl-caps" role="img" hidden></span></span>
        <span class="pl-clock num" role="timer" aria-live="off"></span>
      </div>`;

// ── captured pieces and the material lead ──
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const ORDER = ["p", "n", "b", "r", "q"];

// What each side has taken after ply `ply`, and who is ahead, for the strips. `caught[i]` is the piece type that move
// i+1 took ("" for none), made by `startTurn` for the first move and alternating; the lead is read off `fen` (the
// position after that ply), so a game from a custom start, or with a promotion, counts what is on the board.
// → { w: { took: ["p", "n", …], lead }, b: { … } }: `took` is what that side captured (by type, pawns first), `lead`
// the points it is ahead by (0 when level or behind).
export function material(caught, startTurn, fen, ply) {
  const took = { w: [], b: [] };
  for (let i = 0; i < ply; i++) if (caught[i]) took[i % 2 === 0 ? startTurn : other(startTurn)].push(caught[i]);
  const on = { w: 0, b: 0 };
  for (const ch of fen.split(" ")[0]) {
    const v = VALUE[ch.toLowerCase()];
    if (v) on[ch === ch.toLowerCase() ? "b" : "w"] += v;
  }
  const diff = on.w - on.b;
  const out = {};
  for (const c of ["w", "b"]) out[c] = { took: took[c].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)), lead: Math.max(0, c === "w" ? diff : -diff) };
  return out;
}

// The strip's captures: `info` is material()[c] for the side the strip shows. The taken pieces are the other side's,
// drawn small in groups by type (a group's pieces overlap), then "+n" when this side is ahead. The group's label
// says it all in a sentence. Nothing to show: the element is hidden (the strip keeps its height).
export function paintCaps(strip, info) {
  const caps = strip.querySelector(".pl-caps");
  const c = strip.dataset.c, key = c + info.took.join("") + "/" + info.lead;
  if (caps.dataset.key === key) return;
  caps.dataset.key = key;
  caps.hidden = !info.took.length && !info.lead;
  if (caps.hidden) { caps.removeAttribute("aria-label"); return caps.replaceChildren(); }
  const counts = ORDER.map((p) => [p, info.took.filter((x) => x === p).length]).filter(([, n]) => n);
  const pieces = counts.map(([p, n]) => t("board.captured." + p, { n })).join(", ");
  caps.setAttribute("aria-label", !info.took.length ? t("board.captured.lead", { n: info.lead }) : info.lead ? t("board.captured.listLead", { pieces, n: info.lead }) : t("board.captured.list", { pieces }));
  caps.innerHTML = counts.map(([p, n]) => `<span class="pl-cap">${pieceSVG(other(c) + p.toUpperCase()).repeat(n)}</span>`).join("")
    + (info.lead ? `<span class="pl-lead num faint">+${info.lead}</span>` : "");
}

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
  const move = `${moveNumber(startPly + viewing - 1)} ${sans[viewing - 1]}`;
  // the sentence's <b> is its label
  s.innerHTML = (viewing === 0 ? th("play.status.lookingStart") : th("play.status.lookingAt", { move })) + " ";
  for (const b of s.querySelectorAll("b")) b.replaceWith(el("span", "label faint", b.textContent));
  s.append(statusButton(t("play.status.back"), "live"));
}

// The move from `from` to `to` in chess.js's position, as UCI, or "" when there is none. A promotion is the one
// asked for, else a queen.
export function uciOf(chess, from, to, promotion) {
  const moves = chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
  if (!moves.length) return "";
  const m = moves.find((x) => !x.promotion) || moves.find((x) => x.promotion === (promotion || "q")) || moves[0];
  return from + to + (m.promotion || "");
}

// ── the clocks and the strips ──
// A timed game's clocks for one screen: each side's time left as of `since`. The screen works the times out from its
// own state (a local game's saved clocks and increment; Lichess's times, aged and counted down locally) and hands
// them to set(); this keeps the count and shows it.
export class Clocks {
  constructor() { this.left = { w: 0, b: 0 }; this.since = performance.now(); }
  // both sides' time left now: the count starts here
  set(left) { this.left = { ...left }; this.since = performance.now(); }
  // what side c has left: the side to move's counts down while the game is running
  timeLeft(c, running, turn) {
    const ms = this.left[c] ?? 0;
    return running && c === turn ? Math.max(0, ms - (performance.now() - this.since)) : ms;
  }
  // each strip's clock: its text (none when the game is untimed) and its low-time mark
  paint(strips, { timed, over, running, turn }) {
    for (const s of Object.values(strips || {})) {
      const c = s.dataset.c;
      if (!c) continue;
      const ms = this.timeLeft(c, running, turn), clock = s.querySelector(".pl-clock");
      const text = timed ? clockText(ms) : "";
      if (clock.textContent !== text) clock.textContent = text;
      s.classList.toggle("low", !!timed && ms < LOW && !over);
    }
  }
}

// One strip for side c: its king, its captures and material lead (info is material()[c]), its name, the to-move chip,
// ticking while that side's clock runs, and the clock's spoken label (its time is Clocks.paint's). paintName writes
// the name: plain text in the local game, a button for the player cards in a live one.
export function paintStrip(s, c, info, { turn, over, running, paintName }) {
  s.dataset.c = c;
  paintCaps(s, info);
  s.querySelector(".pl-king").innerHTML = pieceSVG(c + "K");
  paintName(s.querySelector(".pl-name"), c);
  const on = !over && turn === c;
  s.classList.toggle("on", on);
  s.classList.toggle("ticking", on && running);
  s.querySelector(".pl-clock").setAttribute("aria-label", t("play.clock", { colour: colourName(c) }));
}

// ── looking back ──
// The ply to show for a wanted one: clamped to the game, the last ply meaning the live position (null). undefined
// when that is what is shown already, so the caller draws nothing.
export function viewPly(host, ply) {
  if (ply !== null) ply = Math.max(0, Math.min(ply, host.sans.length));
  if (ply === host.sans.length) ply = null;
  return ply === host.viewing ? undefined : ply;
}

// Flip the board and draw again (a live game may have no board yet).
export function flipBoard(host) {
  if (!host.board) return;
  host.board.flip();
  host.render(false);
}

// Where the piece of ours (`us`) on `sq` could go next move by how it moves alone, as Lichess offers premoves: a
// slider along its lines through any piece, a knight its jumps, a pawn one square ahead (two from its start) and both
// diagonals, the king a step or castling while the right is still there. Checks, pins, blockers and whose piece
// stands on the square are left to when the turn comes (Premove.take), since the other side's move can change any of
// them.
export function premoveDests(chess, sq, us) {
  const piece = chess.get(sq);
  if (!piece || piece.color !== us) return [];
  const f = sq.charCodeAt(0) - 97, r = +sq[1] - 1;
  const out = [];
  const add = (df, dr) => {
    const nf = f + df, nr = r + dr;
    if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) out.push(String.fromCharCode(97 + nf) + (nr + 1));
  };
  const lines = (dirs) => { for (const [df, dr] of dirs) for (let k = 1; k < 8; k++) add(df * k, dr * k); };
  const STRAIGHT = [[1, 0], [-1, 0], [0, 1], [0, -1]], DIAGONAL = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  switch (piece.type) {
    case "p": {
      const ahead = us === "w" ? 1 : -1;
      add(0, ahead);
      if (r === (us === "w" ? 1 : 6)) add(0, 2 * ahead);
      add(-1, ahead);
      add(1, ahead);
      break;
    }
    case "n":
      for (const [df, dr] of [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]]) add(df, dr);
      break;
    case "b": lines(DIAGONAL); break;
    case "r": lines(STRAIGHT); break;
    case "q": lines([...STRAIGHT, ...DIAGONAL]); break;
    case "k": {
      for (const [df, dr] of [...STRAIGHT, ...DIAGONAL]) add(df, dr);
      const rights = chess.fen().split(" ")[2], home = us === "w" ? "1" : "8";
      if (sq === "e" + home) {
        if (rights.includes(us === "w" ? "K" : "k")) add(2, 0);
        if (rights.includes(us === "w" ? "Q" : "q")) add(-2, 0);
      }
      break;
    }
  }
  return out;
}

// One premove, as on Lichess: a move picked while it's the other side's turn (anywhere premoveDests allows), shown on
// the board (Board.premove) and played as soon as the turn comes if it is legal then, dropped quietly if not; one at
// a time, a new one replacing it. Esc, a right-click or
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
  // pick(chess, from, to, us, promotion?): from–to as the premove, if premoveDests allows it in chess (the other side
  // to move); a pawn reaching the last rank promotes to the piece the board asked for, else a queen. False when it
  // isn't allowed.
  pick(chess, from, to, us, promotion) {
    if (!premoveDests(chess, from, us).includes(to)) return false;
    const promotes = chess.get(from).type === "p" && to[1] === (us === "w" ? "8" : "1");
    this.move = { from, to, uci: from + to + (promotes ? promotion || "q" : "") };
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
