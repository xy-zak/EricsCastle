// Progress's two stories (views/progress.js only): the year in review, a card at a time in the app's dialog, and then
// and now, two stretches of time side by side, every number with how it changed. Both ask the server for the same
// numbers as the page, for their own dates.
import { api, esc, dialog, motion } from "../ui.js";
import { t, num, pct, signed, f1, scoreOf, dayText, dayOf, dayISO, monthText, monthOfDay, wdlBar } from "./progresskit.js";
import { WEEKDAYS_LONG } from "../words.js";
import { seriesName } from "./progresstime.js";

// ── the year in review ──
// cards are [label, big, words] (words a sentence; big the number, or a short phrase), from that year's numbers
function yearCards(p, year) {
  const cards = [];
  const score = scoreOf(p.games, p.wins + p.draws / 2);
  cards.push([t("progress.yir.games"), num(p.games), t("progress.yir.gamesWords", { year, w: num(p.wins), d: num(p.draws), l: num(p.losses), score: pct(score) }), wdlBar(p.wins, p.draws, p.losses, "pg-wdl-big")]);
  if (p.days.length) {
    const months = new Map();
    for (const d of p.days) months.set(monthOfDay(d[0]), (months.get(monthOfDay(d[0])) || 0) + d[1]);
    const [bm, bn] = [...months].reduce((a, b) => (b[1] > a[1] ? b : a));
    const busiest = p.days.reduce((a, d) => (d[1] > a[1] ? d : a));
    cards.push([t("progress.yir.days"), num(p.days.length), t("progress.yir.daysWords", { month: monthText(bm), n: num(bn), date: dayText(busiest[0]), most: num(busiest[1]) })]);
  }
  for (const s of (p.ratings || []).slice(0, 2)) {
    if (s.points.length < 2) continue;
    const a = s.points[0][1], b = s.current;
    cards.push([seriesName(s), `${num(a)} → ${num(b)}`, t("progress.yir.ratingWords", { change: signed(b - a), peak: num(s.peak.rating), date: dayText(s.peak.day) })]);
  }
  const top = (p.openings.table || [])[0];
  if (top) cards.push([t("progress.yir.opening"), top.name, t("progress.yir.openingWords", { n: num(top.g), score: pct(scoreOf(top.g, top.w + top.d / 2)) })]);
  const best = p.upsets.best[0];
  if (best) cards.push([t("progress.yir.bestWin"), best.opp, t("progress.yir.bestWinWords", { elo: num(best.oppElo), gap: signed(best.oppElo - best.elo), date: dayText(best.day) }), "", best.id]);
  const rival = p.rivals.nemesis || p.rivals.top[0];
  if (rival) cards.push([t(p.rivals.nemesis ? "progress.rival.nemesis" : "progress.yir.rival"), rival.name, t("progress.yir.rivalWords", { g: num(rival.g), w: num(rival.w), d: num(rival.d), l: num(rival.l) })]);
  if (p.streaks.win.n >= 2) cards.push([t("progress.streak.win"), num(p.streaks.win.n), t("progress.runDates", { from: dayText(p.streaks.win.from), to: dayText(p.streaks.win.to) })]);
  let bw = 0, bh = 0, bg = 0;
  p.punch.forEach((row, w) => row.forEach((c, h) => { if (c.g > bg) { bg = c.g; bw = w; bh = h; } }));
  if (bg) cards.push([t("progress.yir.hour"), `${String(bh).padStart(2, "0")}:00`, t("progress.yir.hourWords", { day: WEEKDAYS_LONG[bw], n: num(bg) })]);
  const acc = p.accuracy || [];
  if (acc.length) {
    const n = acc.reduce((s, m) => s + m.n, 0), med = acc.reduce((s, m) => s + m.q[1] * m.n, 0) / n;
    cards.push([t("progress.yir.accuracy"), f1(med), t("progress.yir.accuracyWords", { n: num(n) })]);
  } else if (p.flow.chances >= 5) {
    cards.push([t("progress.conversion"), pct(p.flow.converted / p.flow.chances), t("progress.conversionWords", { n: num(p.flow.converted), of: num(p.flow.chances) })]);
  }
  const mates = Object.values(p.habits.mates).reduce((s, v) => s + v, 0);
  if (mates) {
    const q = p.habits.mates.Q || 0;
    cards.push([t("progress.yir.mates"), num(mates), t("progress.yir.matesWords", { share: pct(q / mates) })]);
  }
  return cards;
}

export async function yearInReview(year, params) {
  const q = new URLSearchParams(params);
  q.set("from", `${year}-01-01`);
  q.set("to", `${year}-12-31`);
  const body = document.createElement("div");
  body.className = "pg-yir";
  body.innerHTML = `<p class="faint">${esc(t("progress.loading"))}</p>`;
  const shown = dialog({ title: t("progress.yir.title", { year }), body, cls: "pg-yir-dlg" });
  let p;
  try {
    p = await api(`/api/stats/progress?${q}`);
  } catch (err) {
    body.innerHTML = `<p>${esc(err.message)}</p>`;
    return shown;
  }
  const cards = p.games ? yearCards(p, year) : [];
  if (!cards.length) {
    body.innerHTML = `<p class="faint">${esc(t("progress.yir.none", { year }))}</p>`;
    return shown;
  }
  let at = 0;
  const draw = (dir = 0) => {
    const [label, big, words, extra = "", id = ""] = cards[at];
    body.innerHTML = `<div class="pg-yir-card${dir && motion() !== "off" ? (dir > 0 ? " pg-in-r" : " pg-in-l") : ""}">
        <p class="label faint">${esc(label)}</p><p class="pg-yir-big num">${esc(big)}</p>${extra}<p class="pg-yir-w">${esc(words)}</p>
        ${id ? `<a class="bk" href="#/analyse/${encodeURIComponent(id)}" data-yir-open>${esc(t("progress.openGame"))}</a>` : ""}</div>
      <div class="pg-yir-nav">
        <button class="bk" type="button" data-yir="-1" ${at ? "" : "disabled"}>${esc(t("progress.yir.prev"))}</button>
        <span class="pg-yir-dots" aria-label="${esc(t("progress.yir.of", { n: at + 1, of: cards.length }))}">${cards.map((_, i) => `<i class="${i === at ? "on" : ""}"></i>`).join("")}</span>
        <button class="bk" type="button" data-yir="1" ${at < cards.length - 1 ? "" : "disabled"}>${esc(t("progress.yir.next"))}</button>
      </div>`;
    body.querySelector("[data-yir-open]")?.addEventListener("click", () => body.closest("dialog")?.close());
  };
  const go = (d) => { const to = Math.max(0, Math.min(cards.length - 1, at + d)); if (to !== at) { at = to; draw(d); } };
  body.addEventListener("click", (e) => { const b = e.target.closest("[data-yir]"); if (b) go(+b.dataset.yir); });
  body.closest("dialog")?.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight" || e.key === " ") { go(1); e.preventDefault(); }
    if (e.key === "ArrowLeft") { go(-1); e.preventDefault(); }
  });
  draw();
  return shown;
}

// ── then and now ──
// PERIODS: how the two stretches are chosen; each gives [then, now] as [from, to] days, from today and the first and
// last days with a game
export const PERIODS = ["365", "90", "year", "halves"];
export function periods(kind, today, first, last) {
  const y = new Date(today * 86400000).getUTCFullYear();
  switch (kind) {
    case "90": return [[today - 179, today - 90], [today - 89, today]];
    case "year": return [[dayOf(y - 1, 0, 1), dayOf(y - 1, 11, 31)], [dayOf(y, 0, 1), today]];
    case "halves": { const mid = Math.floor((first + last) / 2); return [[first, mid], [mid + 1, last]]; }
    default: return [[today - 729, today - 365], [today - 364, today]];
  }
}

// the numbers compared: [key, value(p), better (1 more is better, −1 less is, 0 neither), format]
const ROWS = [
  ["games", (p) => p.games, 0, (v) => num(v)],
  ["perWeek", (p, span) => (p.games / span) * 7, 0, (v) => f1(v)],
  ["score", (p) => (p.games ? (p.wins + p.draws / 2) / p.games : null), 1, (v) => pct(v, 1)],
  ["opponents", (p) => (p.scatter.opp.length ? p.scatter.opp.reduce((s, v) => s + v, 0) / p.scatter.opp.length : null), 0, (v) => num(Math.round(v))],
  ["expected", (p) => { let g = 0, s = 0, e = 0; for (const b of p.expect) { g += b.g; s += b.s; e += b.g / (1 + 10 ** (b.d / 400)); } return g >= 10 ? ((s - e) / g) * 100 : null; }, 1, (v) => signed(v, 1)],
  ["accuracy", (p) => { const n = p.accuracy.reduce((s, m) => s + m.n, 0); return n ? p.accuracy.reduce((s, m) => s + m.q[1] * m.n, 0) / n : null; }, 1, (v) => f1(v)],
  ["blunders", (p) => { const m = p.labels.then.moves + p.labels.now.moves; return m ? (((p.labels.then.counts.blunder || 0) + (p.labels.now.counts.blunder || 0)) / m) * 100 : null; }, -1, (v) => f1(v)],
  ["conversion", (p) => (p.flow.chances >= 3 ? p.flow.converted / p.flow.chances : null), 1, (v) => pct(v)],
  ["saves", (p) => (p.flow.trouble >= 3 ? p.flow.saved / p.flow.trouble : null), 1, (v) => pct(v)],
  ["short", (p) => (p.clock.n ? p.clock.short / p.clock.n : null), -1, (v) => pct(v)],
  ["streak", (p) => p.streaks.win.n, 1, (v) => num(v)],
];

const PCT = new Set(["score", "conversion", "saves", "short"]), INT = new Set(["games", "streak", "opponents"]);

export async function compare(params, kind, today, first, last, signal) {
  const [a, b] = periods(kind, today, first, last);
  const ask = ([from, to]) => {
    const q = new URLSearchParams(params);
    q.set("from", dayISO(Math.max(0, from)));
    q.set("to", dayISO(Math.max(0, to)));
    return api(`/api/stats/progress?${q}`, { signal });
  };
  const [then, now] = await Promise.all([ask(a), ask(b)]);
  return { then, now, a, b };
}

export function compareTable({ then, now, a, b }) {
  const span = (r) => Math.max(1, r[1] - r[0] + 1);
  const rows = ROWS.map(([key, val, better, fmt]) => {
    const x = val(then, span(a)), y = val(now, span(b));
    const ch = x == null || y == null ? null : y - x;
    const dir = ch == null || better === 0 || Math.abs(ch) < 1e-9 ? 0 : Math.sign(ch) === better ? 1 : -1;
    return `<tr><td>${esc(t(`progress.cmp.${key}`))}</td><td class="num">${x == null ? "–" : esc(fmt(x))}</td><td class="num"><b>${y == null ? "–" : esc(fmt(y))}</b></td>
      <td class="num">${ch == null ? "" : `<span class="pg-ch ${dir > 0 ? "pg-up" : dir < 0 ? "pg-down" : "faint"}">${dir > 0 ? "▲" : dir < 0 ? "▼" : ch ? (ch > 0 ? "↑" : "↓") : "■"} ${esc(PCT.has(key) ? signed(ch * 100, 1) : INT.has(key) ? signed(ch) : signed(ch, Math.abs(ch) < 10 ? 1 : 0))}</span>`}</td></tr>`;
  }).join("");
  // each rating both had: where it ended in each stretch
  const ratings = now.ratings.map((s) => {
    const o = then.ratings.find((x) => x.key === s.key);
    if (!o) return "";
    const ch = s.current - o.current;
    return `<tr><td>${esc(seriesName(s))}</td><td class="num">${num(o.current)}</td><td class="num"><b>${num(s.current)}</b></td><td class="num"><span class="pg-ch ${ch > 0 ? "pg-up" : ch < 0 ? "pg-down" : "faint"}">${ch > 0 ? "▲" : ch < 0 ? "▼" : "■"} ${esc(signed(ch))}</span></td></tr>`;
  }).join("");
  return `<div class="pg-scroll"><table class="pg-table pg-cmp"><thead><tr><th></th>
      <th>${esc(t("progress.cmp.then", { from: dayText(a[0]), to: dayText(a[1]) }))}</th><th>${esc(t("progress.cmp.now", { from: dayText(b[0]), to: dayText(b[1]) }))}</th><th>${esc(t("progress.cmp.change"))}</th></tr></thead>
    <tbody>${rows}${ratings}</tbody></table></div>`;
}
