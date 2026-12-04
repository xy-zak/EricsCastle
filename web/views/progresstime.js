// Progress, over time (views/progress.js only): the career card, the rating's journey with its eras, the calendar,
// the hours you play, and how a session goes. Each chart is a function of plain data and a width in px that returns
// its markup (registering hover cards with a Cards), so the view can draw it again at any width.
import {
  esc, t, num, svg, text, scale, ticks, curve, line, clamp, p2, pct, signed, f1, card, kv, scoreClass, scoreOf,
  dayText, dayYear, dayOf, dayDate, monthShort, monthOfDay,
} from "./progresskit.js";
import { has } from "../i18n/i18n.js";

const SITES = { lichess: "Lichess", chesscom: "Chess.com" };
export const speedName = (s) => (s && has("library.speed." + s) ? t("library.speed." + s) : s || "");
export const seriesName = (s) => t("progress.series", { site: SITES[s.site] || s.site, speed: speedName(s.speed) });
const WD = t("progress.weekdays").split(" ");

// the W/D/L bar: three runs in the score boxes' colours, 2 px of paper between them, with the counts beside
export function wdlBar(w, d, l, cls = "") {
  const n = w + d + l || 1;
  const seg = (k, v) => (v ? `<i class="pg-${k}" style="flex-grow:${v / n}"></i>` : "");
  return `<span class="pg-wdl ${cls}" role="img" aria-label="${esc(t("progress.wdlAria", { w: num(w), d: num(d), l: num(l) }))}">${seg("win", w)}${seg("draw", d)}${seg("loss", l)}</span>`;
}

// ── 1. the career card: the games and their results, each rating now, the streaks ──
export function career(p, ratings, today) {
  const n = p.games, score = scoreOf(n, p.wins + p.draws / 2);
  const tiles = ratings.slice(0, 4).map((s) => ratingTile(s, today)).join("");
  const st = p.streaks, cur = st.current;
  const runWords = (r) => (r.n ? t("progress.runDates", { from: dayText(r.from), to: dayText(r.to) }) : "");
  const curWord = cur.n ? t(`progress.streak.now.${cur.kind}`, { n: cur.n, count: num(cur.n) }) : "–";
  return `<div class="pg-career">
    <div class="pg-tile pg-games">
      <p class="label faint">${esc(t("progress.games"))}</p>
      <p class="pg-num num">${num(n)}</p>
      <p class="pg-sub faint">${esc(p.first >= 0 ? t("progress.since", { date: dayText(p.first) }) : "")}</p>
    </div>
    <div class="pg-tile pg-results">
      <p class="label faint">${esc(t("progress.results"))} <span class="pg-score num">${esc(t("progress.scoreIs", { score: pct(score) }))}</span></p>
      ${wdlBar(p.wins, p.draws, p.losses, "pg-wdl-big")}
      <p class="pg-wdl-words">
        <span><i class="pg-key pg-win"></i>${esc(t("progress.won", { n: num(p.wins) }))}</span>
        <span><i class="pg-key pg-draw"></i>${esc(t("progress.drawn", { n: num(p.draws) }))}</span>
        <span><i class="pg-key pg-loss"></i>${esc(t("progress.lost", { n: num(p.losses) }))}</span></p>
    </div>
    <div class="pg-tile pg-streaks">
      <p class="label faint">${esc(t("progress.streaks"))}</p>
      <dl class="pg-dl">
        <dt>${esc(t("progress.streak.current"))}</dt><dd>${esc(curWord)}</dd>
        <dt>${esc(t("progress.streak.win"))}</dt><dd><b class="num">${num(st.win.n)}</b> <span class="faint">${esc(runWords(st.win))}</span></dd>
        <dt>${esc(t("progress.streak.unbeaten"))}</dt><dd><b class="num">${num(st.unbeaten.n)}</b> <span class="faint">${esc(runWords(st.unbeaten))}</span></dd>
        <dt>${esc(t("progress.streak.loss"))}</dt><dd><b class="num">${num(st.loss.n)}</b> <span class="faint">${esc(runWords(st.loss))}</span></dd>
      </dl>
    </div>
  </div>${tiles ? `<div class="pg-career pg-rates">${tiles}</div>` : ""}`;
}

// a rating now: the number, its change in 90 days (a glyph and a colour), the last 90 days as a sparkline, and how
// far it is under its peak (a hairline from 400 under the peak up to it, the rating a dot on it)
function ratingTile(s, today) {
  const ch = s.ago90 == null ? null : s.current - s.ago90;
  const recent = s.points.filter((pt) => pt[0] > today - 90);
  const pts = recent.length >= 2 ? recent : s.points.slice(-30);
  let spark = "";
  if (pts.length >= 2) {
    const W = 112, H = 30, x = scale(pts[0][0], pts[pts.length - 1][0], 1, W - 3), lo = Math.min(...pts.map((q) => q[1])), hi = Math.max(...pts.map((q) => q[1]));
    const y = scale(lo, hi === lo ? lo + 1 : hi, H - 3, 3);
    const last = pts[pts.length - 1];
    spark = `<svg class="pg-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path d="${line(pts.map((q) => x(q[0])), pts.map((q) => y(q[1])))}"/><circle cx="${p2(x(last[0]))}" cy="${p2(y(last[1]))}" r="2.5"/></svg>`;
  }
  const under = s.peak.rating - s.current;
  const at = clamp(1 - under / 400, 0, 1);
  const change = ch == null ? `<span class="faint">${esc(t("progress.noChange90"))}</span>`
    : `<span class="pg-ch ${ch > 0 ? "pg-up" : ch < 0 ? "pg-down" : ""}">${ch > 0 ? "▲" : ch < 0 ? "▼" : "■"} ${esc(signed(ch))}</span> <span class="faint">${esc(t("progress.in90"))}</span>`;
  return `<div class="pg-tile pg-rate">
    <p class="label faint">${esc(seriesName(s))} <span class="num">· ${esc(t("progress.gamesN", { n: s.games, count: num(s.games) }))}</span></p>
    <p class="pg-rate-row"><span class="pg-num num">${num(s.current)}</span>${spark}</p>
    <p class="pg-sub">${change}</p>
    <div class="pg-gauge" role="img" aria-label="${esc(under > 0 ? t("progress.underPeak", { n: num(under), peak: num(s.peak.rating), date: dayText(s.peak.day) }) : t("progress.atPeak"))}">
      <span class="pg-gauge-t"><i style="left:${(at * 100).toFixed(1)}%"></i></span>
      <span class="pg-gauge-w faint">${esc(under > 0 ? t("progress.underPeak", { n: num(under), peak: num(s.peak.rating), date: dayText(s.peak.day) }) : t("progress.atPeak"))}</span>
    </div>
  </div>`;
}

// ── 2. the rating's journey: every series as a line (the chosen one in ink, the rest faint, each named at its end), the
//    chosen one's eras as bands behind it (climbs and slumps tinted and marked ↗ ↘, plateaus bare →), its new highs as
//    flags along the top, and its peak ringed. Hovering follows the chosen line. ──
const ERA_GLYPH = { climb: "↗", plateau: "→", slump: "↘" };
export function ratingJourney(list, sel, milestones, W, C) {
  const s = list.find((x) => x.key === sel) || list[0];
  if (!s) return "";
  const narrow = W < 560, H = narrow ? 210 : 260, padL = 40, padR = narrow ? 8 : 136, padT = 26, padB = 22;
  const all = list.flatMap((x) => x.points);
  const d0 = Math.min(...all.map((q) => q[0])), d1 = Math.max(...all.map((q) => q[0]));
  let lo = Math.min(...all.map((q) => q[1])), hi = Math.max(...all.map((q) => q[1]));
  lo = Math.floor((lo - 25) / 50) * 50;
  hi = Math.ceil((hi + 25) / 50) * 50;
  const x = scale(d0, d1 === d0 ? d0 + 1 : d1, padL, W - padR), y = scale(lo, hi, H - padB, padT);
  let b = "";
  // eras behind everything
  for (const e of s.eras || []) {
    const x0 = x(e.from), x1 = Math.max(x(e.to), x0 + 1);
    const word = t(`progress.era.${e.kind}`);
    const c = card(word, t("progress.runDates", { from: dayText(e.from), to: dayText(e.to) }),
      `${kv(t("progress.era.rating"), `${num(e.start)} → ${num(e.end)} (${signed(e.end - e.start)})`)}`,
      `${kv(t("progress.games"), num(e.games))} · ${kv(t("progress.score"), pct(scoreOf(e.games, e.score)))} · ${kv(t("progress.perWeek"), f1(e.perWeek))}`,
      e.opening ? kv(t("progress.era.opening"), e.opening) : "");
    // the tint behind the line, and the strip along the top that names the era (its card: the plot's own hover
    // follows the line)
    b += `<rect class="pg-era pg-era-${e.kind}" x="${p2(x0)}" y="${padT - 18}" width="${p2(x1 - x0)}" height="${p2(H - padB - padT + 18)}"/>`;
    b += `<rect class="pg-era-hit" x="${p2(x0)}" y="${padT - 18}" width="${p2(x1 - x0)}" height="16" ${C.c(c)}/>`;
    if (x1 - x0 > 34) b += text((x0 + x1) / 2, padT - 6, `${ERA_GLYPH[e.kind]} ${signed(e.end - e.start)}`, "pg-era-t");
  }
  // grid
  for (const v of ticks(lo, hi, narrow ? 4 : 6)) b += `<line class="pg-grid" x1="${padL}" x2="${p2(W - padR)}" y1="${p2(y(v))}" y2="${p2(y(v))}"/>` + text(padL - 6, y(v) + 3.5, num(v), "pg-ax", "end");
  b += timeAxis(d0, d1, x, H - padB + 14, narrow);
  // the other series, then the chosen one
  const ends = [];
  for (const o of list) {
    if (o.key === s.key || o.points.length < 2) continue;
    b += gapped(o.points, x, y, "pg-line pg-line-o");
    const last = o.points[o.points.length - 1];
    ends.push({ y: y(last[1]), x: x(last[0]), name: seriesName(o), cls: "pg-end-o" });
  }
  b += gapped(s.points, x, y, "pg-line pg-line-s pg-draw");
  const last = s.points[s.points.length - 1];
  ends.push({ y: y(last[1]), x: x(last[0]), name: seriesName(s), cls: "pg-end-s" });
  // the peak, and the new highs as flags along the top
  b += `<circle class="pg-peak" cx="${p2(x(s.peak.day))}" cy="${p2(y(s.peak.rating))}" r="4.5"/>`;
  let lastFlag = -Infinity;
  for (const m of milestones.filter((m) => m.kind === "rating" && m.key === s.key)) {
    const fx = x(m.day);
    if (fx - lastFlag < 30) continue;
    lastFlag = fx;
    b += `<g class="pg-flag" ${C.c(card(t("progress.ms.ratingShort", { n: num(m.n) }), dayText(m.day), esc(t("progress.ms.against", { opp: m.opp }))), m.id)}>` +
      `<line x1="${p2(fx)}" x2="${p2(fx)}" y1="${padT}" y2="${p2(y(m.n))}"/><circle cx="${p2(fx)}" cy="${p2(y(m.n))}" r="2"/>${text(fx, padT - (s.eras?.length ? -9 : 6), num(m.n), "pg-flag-t")}</g>`;
  }
  // names at the lines' ends (wide only), pushed apart
  if (!narrow) {
    ends.sort((a, b2) => a.y - b2.y);
    for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 13);
    for (const e of ends) b += text(W - padR + 8, e.y + 3.5, e.name, `pg-end ${e.cls}`, "start");
  }
  b += `<line class="pg-hl" x1="0" x2="0" y1="${padT}" y2="${H - padB}" visibility="hidden"/><circle class="pg-hp" r="4" visibility="hidden"/>`;
  const aria = t("progress.rating.aria", { name: seriesName(s), from: num(s.points[0][1]), to: num(s.current), peak: num(s.peak.rating), first: dayText(s.points[0][0]), last: dayText(last[0]) });
  C.mount((host, signal, cards) => follow(host, signal, cards, s.points, x, y, (q, i) =>
    card(dayText(q[0]), seriesName(s), kv(t("progress.rating"), num(q[1])) + (i > 0 ? ` <span class="faint">${esc(signed(q[1] - s.points[i - 1][1]))}</span>` : ""))));
  return svg(W, H, aria, b, "pg-rating");
}

// a rating's line, broken where no game was played for a long while (45 days, or four times the usual gap between
// its days of play if that's longer), with a faint dotted bridge across: a straight line there would claim a change
// nobody saw
function gapped(pts, x, y, cls) {
  const gaps = pts.slice(1).map((q, i) => q[0] - pts[i][0]).sort((a, b) => a - b);
  const long = Math.max(45, 4 * (gaps[Math.floor(gaps.length / 2)] || 0));
  const lone = cls.includes("pg-line-s") ? "pg-lone pg-lone-s" : "pg-lone";
  let out = "", run = [pts[0]];
  const flush = () => { out += run.length > 1 ? `<path class="${cls}" d="${line(run.map((q) => x(q[0])), run.map((q) => y(q[1])))}"/>` : `<circle class="${lone}" cx="${p2(x(run[0][0]))}" cy="${p2(y(run[0][1]))}" r="2"/>`; };
  for (let i = 1; i < pts.length; i++) {
    if (pts[i][0] - pts[i - 1][0] > long) {
      flush();
      out += `<line class="pg-bridge" x1="${p2(x(pts[i - 1][0]))}" y1="${p2(y(pts[i - 1][1]))}" x2="${p2(x(pts[i][0]))}" y2="${p2(y(pts[i][1]))}"/>`;
      run = [];
    }
    run.push(pts[i]);
  }
  flush();
  return out;
}

// the time axis's words: years when it spans a few, else months
function timeAxis(d0, d1, x, ty, narrow) {
  let out = "";
  const y0 = dayYear(d0), y1 = dayYear(d1);
  if (y1 - y0 >= 2) {
    const step = Math.ceil((y1 - y0 + 1) / (narrow ? 4 : 8));
    for (let yr = y0 + 1; yr <= y1; yr += step) out += `<line class="pg-tick" x1="${p2(x(dayOf(yr, 0, 1)))}" x2="${p2(x(dayOf(yr, 0, 1)))}" y1="${ty - 14}" y2="${ty - 10}"/>` + text(x(dayOf(yr, 0, 1)), ty, String(yr));
  } else {
    const m0 = monthOfDay(d0), m1 = monthOfDay(d1), step = Math.max(1, Math.ceil((m1 - m0 + 1) / (narrow ? 4 : 8)));
    for (let mo = m0 + 1; mo <= m1; mo += step) {
      const d = dayOf(Math.floor(mo / 12), mo % 12, 1);
      out += text(x(d), ty, mo % 12 === 0 ? String(Math.floor(mo / 12)) : monthShort(mo));
    }
  }
  return out;
}

// a line chart's hover: the nearest point to the pointer (or the keyboard's ← →) gets the hairline, the ring and the card
export function follow(host, signal, cards, pts, x, y, cardOf) {
  const svgEl = host.querySelector("svg"), hl = host.querySelector(".pg-hl"), hp = host.querySelector(".pg-hp");
  if (!svgEl || !hl || !pts.length) return;
  const xs = pts.map((q) => x(q[0]));
  let at = -1;
  const show = (i) => {
    at = i;
    const px = xs[i], py = y(pts[i][1]);
    hl.setAttribute("x1", p2(px)); hl.setAttribute("x2", p2(px));
    hp.setAttribute("cx", p2(px)); hp.setAttribute("cy", p2(py));
    hl.setAttribute("visibility", "visible"); hp.setAttribute("visibility", "visible");
    const r = svgEl.getBoundingClientRect();
    cards.show(cardOf(pts[i], i), r.left + px, r.top + py);
  };
  const hide = () => { at = -1; hl.setAttribute("visibility", "hidden"); hp.setAttribute("visibility", "hidden"); cards.hide(); };
  const nearest = (clientX) => {
    const px = clientX - svgEl.getBoundingClientRect().left;
    let lo = 0, hi = xs.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] < px) lo = mid; else hi = mid; }
    return Math.abs(xs[lo] - px) <= Math.abs(xs[hi] - px) ? lo : hi;
  };
  // over a mark with a card of its own (an era's name, a flag), that card instead
  svgEl.addEventListener("pointermove", (e) => {
    if (e.target.closest?.("[data-c]")) { at = -1; hl.setAttribute("visibility", "hidden"); hp.setAttribute("visibility", "hidden"); return; }
    show(nearest(e.clientX));
  }, { signal });
  svgEl.addEventListener("pointerleave", hide, { signal });
  svgEl.tabIndex = 0;
  svgEl.addEventListener("keydown", (e) => {
    const to = { ArrowLeft: at < 0 ? xs.length - 1 : at - 1, ArrowRight: at < 0 ? xs.length - 1 : at + 1, Home: 0, End: xs.length - 1 }[e.key];
    if (to != null) { show(clamp(to, 0, xs.length - 1)); e.preventDefault(); }
    else if (e.key === "Escape" && at >= 0) { hide(); e.preventDefault(); }
  }, { signal });
  svgEl.addEventListener("blur", hide, { signal });
}

// the rating's facts under the chart: its peak, the deepest fall and whether it's been made good
export function ratingFacts(s, today) {
  if (!s) return "";
  const d = s.drop;
  const dropWords = d ? t(d.recovered >= 0 ? "progress.drop.back" : "progress.drop.notYet", {
    n: num(d.from.rating - d.to.rating), from: dayText(d.from.day), to: dayText(d.to.day), days: num(d.recovered - d.to.day),
  }) : t("progress.drop.none");
  return `<dl class="pg-facts">
    <div><dt class="label faint">${esc(t("progress.now"))}</dt><dd><b class="num">${num(s.current)}</b> <span class="faint">${esc(t("progress.lastPlayed", { date: dayText(s.points[s.points.length - 1][0]) }))}</span></dd></div>
    <div><dt class="label faint">${esc(t("progress.peak"))}</dt><dd><b class="num">${num(s.peak.rating)}</b> <span class="faint">${esc(dayText(s.peak.day))}</span></dd></div>
    <div><dt class="label faint">${esc(t("progress.drop"))}</dt><dd>${esc(dropWords)}</dd></div>
    <div><dt class="label faint">${esc(t("progress.eras"))}</dt><dd>${esc(t("progress.erasCount", { climb: num((s.eras || []).filter((e) => e.kind === "climb").length), slump: num((s.eras || []).filter((e) => e.kind === "slump").length), plateau: num((s.eras || []).filter((e) => e.kind === "plateau").length) }))}</dd></div>
  </dl>`;
}

// ── 3. the calendar: a year of days, a square each, Monday on top; ink for how many games, or (net) green for more
//    wins than losses and red for more losses, graded, grey for even ──
export function calendar(days, year, mode, W, C) {
  const byDay = new Map(days.map((d) => [d[0], d]));
  const start = dayOf(year, 0, 1), end = dayOf(year, 11, 31);
  const padL = 26, padT = 16, gap = 2, blockGap = 14;
  const inYear = days.filter((d) => d[0] >= start && d[0] <= end);
  const counts = inYear.map((d) => d[1]).sort((a, b) => a - b);
  const q = (f) => counts[Math.floor(f * (counts.length - 1))] || 1;
  const cut = [q(0.25), q(0.5), q(0.8)];
  const lvl = (g) => (g <= cut[0] ? 1 : g <= cut[1] ? 2 : g <= cut[2] ? 3 : 4);
  const big = Math.max(3, Math.round(q(0.8) / 3));
  const today = Math.round(Date.now() / 86400000);
  // the year in one strip of weeks, or on a narrow screen in two, three or four (half-years, thirds, quarters),
  // whichever first gives squares big enough to point at
  const blocksOf = (parts) => Array.from({ length: parts }, (_, i) => {
    const m0 = (12 / parts) * i, m1 = (12 / parts) * (i + 1);
    const from = dayOf(year, m0, 1), to = dayOf(year, m1, 1) - 1;
    const lead = (dayDate(from).getUTCDay() + 6) % 7;  // Monday 0
    return { from, to, lead, weeks: Math.ceil((lead + to - from + 1) / 7) };
  });
  let blocks, s;
  for (const parts of [1, 2, 3, 4]) {
    blocks = blocksOf(parts);
    const weeks = Math.max(...blocks.map((bl) => bl.weeks));
    s = clamp(Math.floor((W - padL) / weeks) - gap, 4, 19);
    if (s >= 9) break;
  }
  const blockH = padT + 7 * (s + gap);
  let b = "";
  blocks.forEach((bl, bi) => {
    const top = bi * (blockH + blockGap);
    for (let i = 0; i < 7; i += 2) b += text(padL - 5, top + padT + i * (s + gap) + s - 1, WD[i].slice(0, 3), "pg-ax", "end");
    let lastMonth = -1;
    for (let d = bl.from; d <= bl.to; d++) {
      const k = bl.lead + d - bl.from, col = Math.floor(k / 7), row = k % 7;
      const x = padL + col * (s + gap), y = top + padT + row * (s + gap);
      const mo = dayDate(d).getUTCMonth();
      if (mo !== lastMonth) {
        b += text(x, top + padT - 5, monthShort(year * 12 + mo), "pg-ax", "start");
        lastMonth = mo;
      }
      const e = byDay.get(d);
      let cls = "pg-q0", c = "";
      if (e) {
        const net = e[2] - e[4];
        cls = mode === "net" ? (net >= big ? "pg-s-w2" : net > 0 ? "pg-s-w1" : net === 0 ? "pg-s-0" : net > -big ? "pg-s-l1" : "pg-s-l2") : `pg-q${lvl(e[1])}`;
        c = C.c(card(dayText(d), t("progress.gamesN", { n: e[1], count: num(e[1]) }),
          esc(t("progress.wdlWords", { w: num(e[2]), d: num(e[3]), l: num(e[4]) })), kv(t("progress.net"), signed(net))));
      } else if (d > today) cls = "pg-q-future";
      b += `<rect class="pg-day ${cls}" x="${x}" y="${y}" width="${s}" height="${s}" rx="${s > 8 ? 2 : 1}" ${c}/>`;
    }
  });
  const total = inYear.reduce((a, d) => a + d[1], 0);
  const aria = t("progress.cal.aria", { year, n: total, count: num(total), days: num(inYear.length) });
  const weeks = Math.max(...blocks.map((bl) => bl.weeks));
  return svg(padL + weeks * (s + gap), blocks.length * (blockH + blockGap) - blockGap, aria, b, "pg-cal");
}

// the calendar's year in a sentence: games, days played, the busiest day, the best run of days
export function calendarWords(days, year) {
  const start = dayOf(year, 0, 1), end = dayOf(year, 11, 31);
  const inYear = days.filter((d) => d[0] >= start && d[0] <= end);
  if (!inYear.length) return t("progress.cal.none", { year });
  const total = inYear.reduce((a, d) => a + d[1], 0);
  const busiest = inYear.reduce((a, d) => (d[1] > a[1] ? d : a));
  let run = 1, best = 1;
  for (let i = 1; i < inYear.length; i++) { run = inYear[i][0] === inYear[i - 1][0] + 1 ? run + 1 : 1; best = Math.max(best, run); }
  return t("progress.cal.words", { n: total, count: num(total), days: num(inYear.length), date: dayText(busiest[0]), most: num(busiest[1]), run: num(best) });
}

// ── 4. the hours: a dot for every weekday and hour, as big as the games played then; filled green when you score well
//    then, a red ring when badly, grey between (three games at least to say) ──
export function punchcard(punch, W, C) {
  const narrow = W < 560, padL = 34, padT = 6, padB = 18, rowH = narrow ? 18 : 24;
  const cw = (W - padL) / 24, H = padT + 7 * rowH + padB;
  const max = Math.max(1, ...punch.flat().map((c) => c.g));
  const rMax = Math.min(cw, rowH) / 2 - 1;
  let b = "";
  for (let h = 0; h < 24; h += narrow ? 6 : 3) b += text(padL + (h + 0.5) * cw, H - 4, String(h));
  punch.forEach((row, wd) => {
    const cy = padT + (wd + 0.5) * rowH;
    b += text(padL - 6, cy + 3.5, WD[wd], "pg-ax", "end");
    b += `<line class="pg-grid" x1="${padL}" x2="${p2(W)}" y1="${p2(cy)}" y2="${p2(cy)}"/>`;
    row.forEach((c, h) => {
      if (!c.g) return;
      const r = Math.max(1.5, rMax * Math.sqrt(c.g / max)), s = c.s / c.g;
      const cls = c.g < 3 ? "pg-pc-few" : s >= 0.53 ? "pg-pc-w" : s <= 0.47 ? "pg-pc-l" : "pg-pc-e";
      const hours = t("progress.hours", { from: `${String(h).padStart(2, "0")}:00`, to: `${String((h + 1) % 24).padStart(2, "0")}:00` });
      b += `<circle class="pg-pc ${cls}" cx="${p2(padL + (h + 0.5) * cw)}" cy="${p2(cy)}" r="${p2(r)}" ${C.c(card(WD[wd], hours, kv(t("progress.games"), num(c.g)) + " · " + kv(t("progress.score"), pct(s))))}/>`;
    });
  });
  return svg(W, H, t("progress.punch.aria"), b, "pg-punch");
}

// ── 5. sessions: your score by the game's place in a session (a dot as big as how often you got that far), and the
//    tilt meter: your score straight after a win, a draw, a loss, two losses or more, against the first of a session ──
export function fatigue(list, overall, W, C) {
  const narrow = W < 560, padL = 40, padR = 10, padT = 12, padB = 22, H = narrow ? 150 : 170;
  const used = list.map((c, i) => ({ ...c, i, s: c.g ? c.s / c.g : null })).filter((c) => c.g);
  if (used.length < 2) return "";
  const vals = used.filter((c) => c.g >= 10).map((c) => c.s);
  const lo = Math.min(0.4, ...vals) - 0.02, hi = Math.max(0.6, ...vals) + 0.02;
  const x = scale(0, list.length - 1, padL + 10, W - padR - 10), y = scale(lo, hi, H - padB, padT);
  const max = Math.max(...used.map((c) => c.g));
  let b = "";
  for (const v of ticks(lo, hi, 4)) b += `<line class="pg-grid" x1="${padL}" x2="${W - padR}" y1="${p2(y(v))}" y2="${p2(y(v))}"/>` + text(padL - 6, y(v) + 3.5, pct(v), "pg-ax", "end");
  b += `<line class="pg-even" x1="${padL}" x2="${W - padR}" y1="${p2(y(overall))}" y2="${p2(y(overall))}"/>` + text(W - padR, y(overall) - 4, t("progress.usual", { score: pct(overall) }), "pg-ax", "end");
  const solid = used.filter((c) => c.g >= 10);
  b += `<path class="pg-line pg-line-s pg-draw" d="${curve(solid.map((c) => x(c.i)), solid.map((c) => y(c.s)))}"/>`;
  for (const c of used) {
    const r = Math.max(2.5, 7 * Math.sqrt(c.g / max));
    const place = c.i === list.length - 1 ? t("progress.placeOn", { n: c.i + 1 }) : t("progress.place", { n: c.i + 1 });
    b += `<circle class="pg-dot${c.g < 10 ? " pg-dot-few" : ""}" cx="${p2(x(c.i))}" cy="${p2(y(c.s))}" r="${p2(r)}" ${C.c(card(place, t("progress.gamesN", { n: c.g, count: num(c.g) }), kv(t("progress.score"), pct(c.s, 1))))}/>`;
    b += text(x(c.i), H - 5, c.i === list.length - 1 ? `${c.i + 1}+` : String(c.i + 1));
  }
  return svg(W, H, t("progress.fatigue.aria", { first: pct(used[0].s), later: pct(used[used.length - 1].s) }), b, "pg-fatigue");
}

const TILT = ["first", "win", "draw", "loss", "losses"];
export function tilt(after, overall) {
  const rows = TILT.filter((k) => after[k]?.g).map((k) => {
    const c = after[k], s = c.s / c.g, d = s - overall;
    return `<div class="pg-tilt-row">
      <span class="pg-tilt-l">${esc(t(`progress.tilt.${k}`))}</span>
      <span class="pg-tilt-bar" role="img" aria-label="${esc(pct(s))}"><i class="${scoreClass(s)}" style="width:${(s * 100).toFixed(1)}%"></i><b style="left:${(overall * 100).toFixed(1)}%"></b></span>
      <span class="pg-tilt-v num"><b>${esc(pct(s))}</b> <span class="faint">${esc(signed(d * 100))}</span></span>
      <span class="pg-tilt-n faint num">${esc(t("progress.gamesN", { n: c.g, count: num(c.g) }))}</span>
    </div>`;
  }).join("");
  const l2 = after.losses, wn = after.win;
  let words = "";
  if (l2?.g >= 10) {
    const d = (l2.s / l2.g - overall) * 100;
    words = t(Math.abs(d) < 1.5 ? "progress.tilt.steady" : d < 0 ? "progress.tilt.tilts" : "progress.tilt.fights", { n: num(Math.abs(Math.round(d))), score: pct(l2.s / l2.g) });
  } else if (wn?.g >= 10) words = t("progress.tilt.afterWin", { score: pct(wn.s / wn.g) });
  return `<div class="pg-tilt">${rows}</div>${words ? `<p class="pg-say">${esc(words)}</p>` : ""}`;
}
