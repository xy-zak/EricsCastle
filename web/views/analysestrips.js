// AnalyseStrips: the players' strips above and below the board (name, Elo, captured material and the clock at this
// ply), as pure functions of what the view gives them. stripHTML(side, {...}) is one strip's HTML, clockOf(side,
// {...}) the clock a side had at the cursor, and material(startFen, fen, side) what a side has captured since the
// start position and its lead. Imported only by views/analyse.js.
import { pieceSVG } from "../board/board.js";
import { esc } from "../ui.js";
import { clockText, colourName } from "../words.js";
import { t, th } from "../i18n/i18n.js";

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };

// one strip: who played this side (the game's headers, or the colour), their Elo, the pieces they captured and their
// lead, and their clock (or that it is their turn)
export function stripHTML(side, { headers, start, boardFen, turn, clock }) {
  const white = side === "w";
  const name = (white ? headers.White : headers.Black) || colourName(side);
  const elo = white ? headers.WhiteElo : headers.BlackElo;
  const { caps, adv } = material(start, boardFen, side);
  return `<span class="an-who">${pieceSVG(side + "K", "an-king")}<b class="an-name">${esc(name)}</b>${elo && elo !== "?" ? `<span class="faint num">${esc(elo)}</span>` : ""}</span>` +
    `<span class="an-caps" aria-label="${esc(caps.length ? t("analyse.captured", { pieces: caps.map((c) => t("board.name." + c)).join(", ") }) : t("analyse.capturedNone"))}">${caps.map((c) => pieceSVG((white ? "b" : "w") + c.toUpperCase(), "an-cap")).join("")}${adv > 0 ? `<span class="faint num">+${adv}</span>` : ""}</span>` +
    (clock != null ? `<span class="an-clock num${turn ? " turn" : ""}"${turn ? ` aria-label="${esc(t("analyse.toMove"))}"` : ""}>${esc(clockText(clock))}</span>` : turn ? `<span class="an-turn label faint">${th("analyse.toMove")}</span>` : "");
}

// the clock a side had at the cursor: from the last move it made, else the time control's start
export function clockOf(side, { mode, main, start, ply, vi, vr, base }) {
  if (mode !== "game" || !main.some((p) => p.clock != null)) return null;
  const firstMover = start.split(" ")[1] || "w";
  for (let k = vi ? vr.at : ply; k >= 1; k--) {
    const mover = k % 2 === 1 ? firstMover : firstMover === "w" ? "b" : "w";
    if (mover === side && main[k - 1].clock != null) return main[k - 1].clock;
  }
  return base ? base * 1000 : null;
}

// ── material ──
function counts(fen) {
  const c = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const ch of fen.split(" ")[0]) {
    const t = ch.toLowerCase();
    if (t in VALUE) c[ch === t ? "b" : "w"][t]++;
  }
  return c;
}
// what side has captured since the start position (so a set-up position counts from its own material), and its lead
function material(startFen, fen, side) {
  const s = counts(startFen), n = counts(fen), them = side === "w" ? "b" : "w";
  const caps = [];
  for (const t of ["q", "r", "b", "n", "p"]) for (let i = 0; i < s[them][t] - n[them][t]; i++) caps.push(t);
  const sum = (c) => Object.entries(c).reduce((a, [t, k]) => a + VALUE[t] * k, 0);
  const adv = (sum(n[side]) - sum(n[them])) - (sum(s[side]) - sum(s[them]));
  return { caps, adv };
}
