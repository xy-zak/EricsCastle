// Progress's drawing kit (views/progress.js and its chart modules only): days and months in words, numbers, scales
// and paths, the hover cards' registry, and a small static board for the galleries. Charts are SVG strings drawn at
// their panel's real width in px (no viewBox scaling, so the type keeps its size on a phone), in the app's tokens:
// ink tones everywhere, and the score boxes' colours for a result (won green, drawn grey, lost red), never alone.
import { esc } from "../ui.js";
import { t, num } from "../i18n/i18n.js";
import { MONTHS, longDate } from "../words.js";
import { pieceSVG } from "../board/board.js";
import { round1, round2, tangents } from "../format.js";

export { esc, t, num };

const pad = (n) => String(n).padStart(2, "0");

// days are whole days since 1970-01-01 (the server's, in this browser's time zone)
export const dayDate = (d) => new Date(d * 86400000);
export const dayPGN = (d) => { const x = dayDate(d); return `${x.getUTCFullYear()}.${pad(x.getUTCMonth() + 1)}.${pad(x.getUTCDate())}`; };
export const dayISO = (d) => dayPGN(d).replace(/\./g, "-");
export const dayText = (d) => (d == null || d < 0 ? "?" : longDate(dayPGN(d)));
export const dayYear = (d) => dayDate(d).getUTCFullYear();
export const dayOf = (y, m, day) => Math.round(Date.UTC(y, m, day) / 86400000);
// months are year × 12 + month − 1
export const monthText = (mo) => t("app.date.my", { month: MONTHS[mo % 12], y: Math.floor(mo / 12) });
export const monthShort = (mo) => MONTHS[mo % 12];
export const monthOfDay = (d) => { const x = dayDate(d); return x.getUTCFullYear() * 12 + x.getUTCMonth(); };

// numbers in words: a share (0–1) as a percentage, a signed change, a score
export const pct = (x, digits = 0) => t("progress.pct", { n: digits ? num(x * 100, digits) : num(Math.round(x * 100)) });
export function signed(n, digits) {
  const r = digits ? +n.toFixed(digits) : Math.round(n);
  return (r > 0 ? "+" : r < 0 ? "−" : "±") + num(Math.abs(r), digits);
}
export const scoreOf = (g, s) => (g ? s / g : 0);
export const f1 = (n) => num(round1(n), 1);

export const p2 = (n) => String(round2(n));

// a linear scale: domain [d0, d1] onto range [r0, r1]
export function scale(d0, d1, r0, r1) {
  const k = d1 === d0 ? 0 : (r1 - r0) / (d1 - d0);
  const f = (v) => r0 + (v - d0) * k;
  f.invert = (r) => (k ? d0 + (r - r0) / k : d0);
  return f;
}

// "nice" ticks over [a, b], about n of them
export function ticks(a, b, n = 5) {
  if (b <= a) return [a];
  const raw = (b - a) / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const out = [];
  for (let v = Math.ceil(a / step) * step; v <= b + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

// a monotone cubic through the points (Fritsch–Carlson, as the eval graph and the accuracy chart draw): smooth,
// never overshooting a point
export function curve(xs, ys) {
  const n = xs.length;
  if (!n) return "";
  if (n === 1) return `M${p2(xs[0])} ${p2(ys[0])}`;
  const m = tangents(xs, ys);
  let d = `M${p2(xs[0])} ${p2(ys[0])}`;
  for (let i = 0; i < n - 1; i++) {
    const h = (xs[i + 1] - xs[i]) / 3;
    d += `C${p2(xs[i] + h)} ${p2(ys[i] + m[i] * h)} ${p2(xs[i + 1] - h)} ${p2(ys[i + 1] - m[i + 1] * h)} ${p2(xs[i + 1])} ${p2(ys[i + 1])}`;
  }
  return d;
}
export const line = (xs, ys) => xs.map((x, i) => `${i ? "L" : "M"}${p2(x)} ${p2(ys[i])}`).join("");

// ── chart pieces the Progress modules share (they live here so no chart module imports another) ──
// the W/D/L bar: three runs in the score boxes' colours, 2 px of paper between them, with the counts beside
export function wdlBar(w, d, l, cls = "") {
  const n = w + d + l || 1;
  const seg = (k, v) => (v ? `<i class="pg-${k}" style="flex-grow:${v / n}"></i>` : "");
  return `<span class="pg-wdl ${cls}" role="img" aria-label="${esc(t("progress.wdlAria", { w: num(w), d: num(d), l: num(l) }))}">${seg("win", w)}${seg("draw", d)}${seg("loss", l)}</span>`;
}

// a histogram of counts, one column each, with a median line; median given, else the middle game's column
export function moveHist(counts, Wfull, C, { aria, unit, median: med = null }) {
  const total = counts.reduce((a, c) => a + c, 0);
  if (!total) return "";
  const W = Math.min(Wfull, 720);
  const padB = 18, padT = 18, H = 120, n = counts.length, cw = W / n;
  const max = Math.max(...counts);
  let b = "";
  counts.forEach((c, i) => {
    const h = (c / max) * (H - padT - padB);
    const label = i === n - 1 ? `${i + 1}+` : String(i + 1);
    if (c) b += `<rect class="pg-col" x="${p2(i * cw + 1)}" y="${p2(H - padB - h)}" width="${p2(Math.max(1, cw - 2))}" height="${p2(h)}" rx="1.5" ${C.c(card(t(unit, { n: label }), t("progress.gamesN", { n: c, count: num(c) }), kv(t("progress.share"), pct(c / total))))}/>`;
    if (i % (n > 15 && W < 560 ? 5 : n > 15 ? 2 : 1) === 0 || i === n - 1) b += text(i * cw + cw / 2, H - 5, label);
  });
  let m = med;
  if (m == null) {
    let acc = 0;
    m = counts.findIndex((c) => (acc += c) >= total / 2) + 1;
  }
  const mx = (Math.min(m, n) - 0.5) * cw;
  b += `<line class="pg-med" x1="${p2(mx)}" x2="${p2(mx)}" y1="${padT - 2}" y2="${H - padB}"/>` + text(mx, padT - 6, t("progress.median", { n: num(m) }), "pg-ax", mx > W - 60 ? "end" : mx < 60 ? "start" : "middle");
  return svg(W, H, aria, b, "pg-hist");
}

// an arc of a ring, from angle a0 to a1 (radians, 0 at the top, clockwise), radii r0 (inner) to r1, round (cx, cy)
export function arc(cx, cy, r0, r1, a0, a1) {
  const pt = (r, a) => `${p2(cx + r * Math.sin(a))} ${p2(cy - r * Math.cos(a))}`;
  const big = a1 - a0 > Math.PI ? 1 : 0;
  if (a1 - a0 >= Math.PI * 2 - 1e-6) a1 = a0 + Math.PI * 2 - 1e-4;
  return `M${pt(r1, a0)}A${p2(r1)} ${p2(r1)} 0 ${big} 1 ${pt(r1, a1)}L${pt(r0, a1)}` + (r0 > 0 ? `A${p2(r0)} ${p2(r0)} 0 ${big} 0 ${pt(r0, a0)}Z` : "Z");
}

// a score (0–1) on the win/loss scale: a class from far below even (loss-2) to far above (win-2), and a word
export function scoreClass(s) {
  if (s >= 0.6) return "pg-s-w2";
  if (s >= 0.53) return "pg-s-w1";
  if (s > 0.47) return "pg-s-0";
  if (s > 0.4) return "pg-s-l1";
  return "pg-s-l2";
}

// ── the hover cards: a chart's marks carry data-c (an index into the panel's cards) and maybe data-go (a game to
//    open on a click), registered while the chart's markup is written ──
export class Cards {
  constructor() { this.list = []; this.mounts = []; }
  // the attributes for a mark with this card (HTML), opening game id (and ply) when clicked
  c(html, go = null, ply = null) {
    const i = this.list.push(html) - 1;
    return `data-c="${i}"${go ? ` data-go="${esc(go)}"${ply ? ` data-ply="${ply}"` : ""}` : ""}`;
  }
  // fn(host, signal) runs once the markup is in the page (a chart with its own pointer logic, a canvas)
  mount(fn) { this.mounts.push(fn); }
}

// a card's usual body: a head (bold) with a note at its right, then lines
export function card(head, note, ...lines) {
  return `<p class="pg-c-head"><b>${esc(head)}</b>${note ? `<span>${esc(note)}</span>` : ""}</p>` +
    lines.filter(Boolean).map((l) => `<p>${l}</p>`).join("");
}
// a label and a value, for a card's lines
export const kv = (label, value) => `<span class="label">${esc(label)}</span> <b class="num">${esc(value)}</b>`;

// ── a small board, drawn once (no Board: nothing moves), from your side, with the move's two squares tinted ──
export function miniBoard(fen, uci = "", black = false) {
  const rows = String(fen || "").split(" ")[0].split("/");
  const from = uci.slice(0, 2), to = uci.slice(2, 4);
  let cells = "";
  for (let r = 0; r < 8; r++) {
    const rank = black ? r : 7 - r;
    const row = rows[7 - rank] || "";
    const squares = [];
    for (const ch of row) {
      if (/\d/.test(ch)) for (let i = 0; i < +ch; i++) squares.push("");
      else squares.push(ch);
    }
    for (let c = 0; c < 8; c++) {
      const file = black ? 7 - c : c;
      const sq = "abcdefgh"[file] + (rank + 1);
      const p = squares[file] || "";
      const light = (file + rank) % 2 === 1;
      const code = p ? (p === p.toUpperCase() ? "w" : "b") + p.toUpperCase() : "";
      cells += `<i class="${light ? "mb-l" : "mb-d"}${sq === from || sq === to ? " mb-m" : ""}">${code ? pieceSVG(code, "", true) : ""}</i>`;
    }
  }
  return `<span class="mb" aria-hidden="true">${cells}</span>`;
}

// an SVG at width w and height h, with a role and words for a screen reader
export const svg = (w, h, aria, body, cls = "") =>
  `<svg class="pg-svg ${cls}" width="${p2(w)}" height="${p2(h)}" viewBox="0 0 ${p2(w)} ${p2(h)}" role="img" aria-label="${esc(aria)}">${body}</svg>`;
export const text = (x, y, s, cls = "pg-ax", anchor = "middle", extra = "") =>
  `<text class="${cls}" x="${p2(x)}" y="${p2(y)}" text-anchor="${anchor}"${extra}>${esc(s)}</text>`;
