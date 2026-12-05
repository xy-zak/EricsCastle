// Progress, how you play (views/progress.js only): accuracy month by month in each phase, where in a game your errors
// come, your labels then and now, the clock (the panic curve, where the time goes, time trouble), your style as a
// radar, your habits (castling, the pieces that mate), and the highlights (brilliant moves and mates as small
// boards, the milestones, the engines you've beaten).
import {
  esc, t, num, svg, text, scale, ticks, curve, p2, pct, signed, f1, card, kv, moveHist,
  dayText, monthText, monthShort, miniBoard,
} from "./progresskit.js";
import { clamp } from "../format.js";
import { withKey } from "../ui.js";
import { labelMark } from "../analysis/labels.js";
import { pieceSVG } from "../board/board.js";

// ── 17. accuracy month by month: four small charts (the game, then each phase), each the monthly median as a line with
//    the middle half of the games as a band round it ──
const BANDS = ["game", "opening", "middlegame", "endgame"];
export function accuracyBands(months, W, C) {
  if (!months?.length) return "";
  const cols = W < 560 ? 1 : W < 900 ? 2 : 4, gap = 20;
  const cw = (W - gap * (cols - 1)) / cols, H = 130, padL = 26, padB = 18, padT = 18;
  const get = (m, k) => (k === "game" ? { n: m.n, q: m.q } : m.phases[k]);
  let lo = 100;
  for (const m of months) for (const k of BANDS) { const v = get(m, k); if (v?.n) lo = Math.min(lo, v.q[0]); }
  lo = clamp(Math.floor((lo - 5) / 10) * 10, 0, 80);
  return `<div class="pg-multi" style="--cols:${cols}">` + BANDS.map((k) => {
    const pts = months.map((m, i) => ({ m, i, v: get(m, k) })).filter((p) => p.v?.n);
    const name = t(`progress.phase.${k}`);
    if (!pts.length) return `<div class="pg-mini"><p class="label faint">${esc(name)}</p><p class="faint pg-mini-none">${esc(t("progress.notReached"))}</p></div>`;
    const x = scale(0, Math.max(1, months.length - 1), padL + 4, cw - 6), y = scale(lo, 100, H - padB, padT);
    let b = "";
    for (const v of ticks(lo, 100, 3)) b += `<line class="pg-grid" x1="${padL}" x2="${p2(cw)}" y1="${p2(y(v))}" y2="${p2(y(v))}"/>` + text(padL - 4, y(v) + 3.5, num(v), "pg-ax", "end");
    if (pts.length >= 2) {
      const xs = pts.map((p) => x(p.i));
      b += `<path class="pg-iqr" d="${curve(xs, pts.map((p) => y(p.v.q[2])))}L${curve([...xs].reverse(), pts.map((p) => y(p.v.q[0])).reverse()).slice(1)}Z"/>`;
      b += `<path class="pg-line pg-line-s pg-draw" d="${curve(xs, pts.map((p) => y(p.v.q[1])))}"/>`;
    }
    for (const p of pts) {
      b += `<circle class="pg-dot pg-dot-s" cx="${p2(x(p.i))}" cy="${p2(y(p.v.q[1]))}" r="${pts.length > 24 ? 1.5 : 2.5}" ${C.c(card(monthText(p.m.month), name,
        kv(t("progress.acc.median"), f1(p.v.q[1])) + " · " + kv(t("progress.acc.middle"), `${f1(p.v.q[0])}–${f1(p.v.q[2])}`), esc(t("progress.gamesN", { n: p.v.n, count: num(p.v.n) }))))}/>`;
    }
    const first = months[0].month, last = months[months.length - 1].month;
    b += text(padL + 4, H - 4, monthShort(first) + " " + Math.floor(first / 12), "pg-ax", "start") + (months.length > 1 ? text(cw - 6, H - 4, monthShort(last) + " " + Math.floor(last / 12), "pg-ax", "end") : "");
    const lastV = pts[pts.length - 1].v.q[1];
    return `<div class="pg-mini"><p class="label faint">${esc(name)} <b class="num pg-mini-v">${esc(f1(lastV))}</b></p>${svg(cw, H, t("progress.acc.aria", { phase: name, n: f1(lastV) }), b)}</div>`;
  }).join("") + `</div>`;
}

// ── 18. where errors come: a row per period, a cell per ten moves, as dark as your errors per 100 moves there ──
// The bins' count is the data's own width (index.MoveBins), so a changed Go constant can't leave a cell unlabelled.
const binLabels = (n) => Array.from({ length: n }, (_, i) => (i < n - 1 ? `${i * 10 + 1}–${i * 10 + 10}` : `${(n - 1) * 10 + 1}+`));
export function heat(h, C) {
  if (!h.rows?.length) return "";
  const BINS = binLabels(h.rows[0].moves.length);
  const rate = (r, i) => (r.moves[i] ? (r.errs[i] / r.moves[i]) * 100 : null);
  const max = Math.max(1, ...h.rows.flatMap((r) => r.moves.map((_, i) => rate(r, i) ?? 0)));
  const period = (p) => (h.unit === "year" ? String(p) : h.unit === "quarter" ? t("progress.quarter", { q: (p % 4) + 1, y: Math.floor(p / 4) }) : monthText(p));
  const head = `<span></span>${BINS.map((b) => `<span class="pg-heat-h faint num">${b}</span>`).join("")}`;
  const rows = h.rows.map((r) => `<span class="pg-heat-p faint">${esc(period(r.period))}</span>` + r.moves.map((m, i) => {
    const v = rate(r, i);
    if (v == null) return `<span class="pg-heat-c pg-heat-0"></span>`;
    const c = card(period(r.period), t("progress.heat.moves", { range: BINS[i] }), kv(t("progress.heat.rate"), f1(v)), esc(t("progress.heat.counts", { errs: num(r.errs[i]), moves: num(m) })));
    return `<span class="pg-heat-c" style="--a:${(0.06 + 0.94 * (v / max)).toFixed(3)}" ${C.c(c)}><b class="num">${m >= 20 ? num(Math.round(v)) : ""}</b></span>`;
  }).join("")).join("");
  return `<div class="pg-heat" role="img" aria-label="${esc(t("progress.heat.aria"))}">${head}${rows}</div>
    <p class="pg-legend"><span class="faint">${esc(t("progress.heat.legend"))}</span><span class="pg-heat-scale"><i style="--a:.06"></i><i style="--a:.35"></i><i style="--a:.65"></i><i style="--a:1"></i></span><span class="faint num">0 – ${num(Math.round(max))}</span></p>`;
}

// ── 19. labels then and now: per label (its dot), your rate per 100 moves in the older half (faint) and the newer
//    (ink), and whether it got better (▲ green) or worse (▼ red) ──
const LABELS = [["brilliant", 1], ["great", 1], ["book", 0], ["inaccuracy", -1], ["mistake", -1], ["miss", -1], ["blunder", -1]];
export function labelSplit(l) {
  if (!l.then.moves || !l.now.moves) return "";
  const rate = (s, k) => ((s.counts[k] || 0) / s.moves) * 100;
  const max = Math.max(0.1, ...LABELS.flatMap(([k]) => [rate(l.then, k), rate(l.now, k)]));
  const rows = LABELS.map(([k, good]) => {
    const a = rate(l.then, k), b = rate(l.now, k), d = b - a;
    const better = good === 0 || Math.abs(d) < 0.05 ? 0 : Math.sign(d) === good ? 1 : -1;
    return `<div class="pg-ls-row">
      <span class="pg-ls-l">${labelMark(k)} ${esc(t(`analyse.label.${k}`))}</span>
      <span class="pg-ls-bars"><i class="pg-ls-then" style="width:${((a / max) * 100).toFixed(1)}%"></i><i class="pg-ls-now" style="width:${((b / max) * 100).toFixed(1)}%"></i></span>
      <span class="pg-ls-v num"><span class="faint">${esc(f1(a))}</span> → <b>${esc(f1(b))}</b></span>
      <span class="pg-ch num ${better > 0 ? "pg-up" : better < 0 ? "pg-down" : "faint"}">${better > 0 ? "▲" : better < 0 ? "▼" : "■"} ${esc(signed(d, 1))}</span>
    </div>`;
  }).join("");
  return `<p class="pg-legend"><span><i class="pg-key pg-key-then"></i>${esc(t("progress.then", { from: dayText(l.then.from), to: dayText(l.then.to), n: num(l.then.games) }))}</span><span><i class="pg-key pg-key-now"></i>${esc(t("progress.nowSpan", { from: dayText(l.now.from), to: dayText(l.now.to), n: num(l.now.games) }))}</span></p>
    <div class="pg-ls">${rows}</div><p class="pg-say faint">${esc(t("progress.per100"))}</p>`;
}

// ── 20. the panic curve: errors per 100 moves by the time left on the clock, you in ink, your opponents faint ──
export function panic(c, W, C) {
  const total = c.moves.reduce((s, v) => s + v, 0);
  if (total < 30) return "";
  // one point per clock bin (index.ClockBins has one more bin than bounds), named by the catalog's c0, c1…
  const CLOCKS = c.moves.map((_, i) => "c" + i);
  const narrow = W < 560, H = narrow ? 180 : 210, padL = 36, padR = narrow ? 10 : 80, padT = 12, padB = 30;
  const r = (e, m) => (m >= 5 ? (e / m) * 100 : null);
  const mine = c.moves.map((m, i) => r(c.errs[i], m)), theirs = c.oppMoves.map((m, i) => r(c.oppErrs[i], m));
  const hi = Math.max(5, ...mine.filter((v) => v != null), ...theirs.filter((v) => v != null)) * 1.15;
  const x = scale(0, CLOCKS.length - 1, padL + 20, W - padR - 10), y = scale(0, hi, H - padB, padT);
  let b = "";
  for (const v of ticks(0, hi, 4)) b += `<line class="pg-grid" x1="${padL}" x2="${W - padR}" y1="${p2(y(v))}" y2="${p2(y(v))}"/>` + text(padL - 6, y(v) + 3.5, num(v), "pg-ax", "end");
  CLOCKS.forEach((k, i) => { b += text(x(i), H - padB + 14, t(`progress.clock.${k}`)); });
  b += text((padL + W - padR) / 2, H - 3, t("progress.clock.axis"), "pg-ax");
  const series = (vals, cls, who, moves, errs) => {
    const pts = vals.map((v, i) => [i, v]).filter((p) => p[1] != null);
    if (!pts.length) return null;
    b += `<path class="pg-line ${cls} pg-draw" d="${curve(pts.map((p) => x(p[0])), pts.map((p) => y(p[1])))}"/>`;
    for (const [i, v] of pts) b += `<circle class="pg-dot ${cls === "pg-line-s" ? "pg-dot-s" : "pg-dot-o"}" cx="${p2(x(i))}" cy="${p2(y(v))}" r="4" ${C.c(card(who, t(`progress.clock.${CLOCKS[i]}Long`), kv(t("progress.heat.rate"), f1(v)), esc(t("progress.heat.counts", { errs: num(errs[i]), moves: num(moves[i]) }))))}/>`;
    return pts[pts.length - 1];
  };
  const a = series(theirs, "pg-line-o", t("progress.opponents"), c.oppMoves, c.oppErrs);
  const m = series(mine, "pg-line-s", t("progress.you"), c.moves, c.errs);
  if (!narrow) {
    if (m) b += text(x(m[0]) + 10, y(m[1]) + 4, t("progress.you"), "pg-end pg-end-s", "start");
    if (a) b += text(x(a[0]) + 10, y(a[1]) + (m && Math.abs(y(m[1]) - y(a[1])) < 14 ? 16 : 4), t("progress.opponents"), "pg-end pg-end-o", "start");
  }
  return svg(W, H, t("progress.clock.aria"), b, "pg-panic") + (narrow ? `<p class="pg-legend"><span><i class="pg-key pg-key-line"></i>${esc(t("progress.you"))}</span><span><i class="pg-key pg-key-line pg-key-o"></i>${esc(t("progress.opponents"))}</span></p>` : "");
}

// ── 21. where the time goes: you and your opponents, each a bar of the starting time used in each stretch of ten moves
//    (ink, darker for later moves), what's left at the end in paper ──
export function spent(c, C) {
  if (!c.n) return "";
  const row = (who, vals) => {
    const used = vals.reduce((s, v) => s + v, 0), scaleTo = Math.max(1, used);
    const segs = vals.map((v, i) => (v > 0.004 ? `<i class="pg-sp pg-sp-${i}" style="flex-grow:${v / scaleTo}" ${C.c(card(who, t("progress.spent.stretch", { range: t(`progress.spent.s${i}`) }), kv(t("progress.spent.used"), pct(v))))}>${v >= 0.08 ? `<b class="num">${esc(pct(v))}</b>` : ""}</i>` : "")).join("");
    const left = Math.max(0, 1 - used);
    return `<div class="pg-sp-row"><span class="pg-sp-who">${esc(who)}</span><span class="pg-sp-bar">${segs}${left > 0.004 ? `<i class="pg-sp-left" style="flex-grow:${left}"></i>` : ""}</span><span class="pg-sp-sum num faint">${esc(t("progress.spent.of", { n: pct(used) }))}</span></div>`;
  };
  return `<div class="pg-spent">${row(t("progress.you"), c.spent)}${row(t("progress.opponents"), c.oppSpent)}</div>
    <p class="pg-legend">${c.spent.map((_, i) => `<span><i class="pg-key pg-sp-${i}"></i>${esc(t(`progress.spent.s${i}`))}</span>`).join("")}</p>`;
}

export function clockTiles(c) {
  const tile = (label, big, sub) => `<div class="pg-tile"><p class="label faint">${esc(label)}</p><p class="pg-num num">${esc(big)}</p><p class="pg-sub faint">${esc(sub)}</p></div>`;
  return `<div class="pg-tiles">
    ${tile(t("progress.clock.short"), c.n ? pct(c.short / c.n) : "–", t("progress.clock.shortWords", { n: num(c.short), of: num(c.n) }))}
    ${tile(t("progress.clock.flagged"), num(c.flagged), c.flagN ? t("progress.clock.flagWin", { n: num(c.flagWin), of: num(c.flagN) }) : t("progress.clock.flaggedWords"))}
    ${tile(t("progress.clock.flagging"), num(c.flagging), t("progress.clock.flaggingWords"))}
  </div>`;
}

// ── 22. your style: a radar of seven things, each 0–100, the newer half of your games in ink over the older half's
//    outline ──
const AXES = ["opening", "middlegame", "endgame", "conversion", "defence", "clock", "clean"];
export function radar(st, W, C) {
  const known = AXES.filter((a) => st.now.axes[a] != null || st.then.axes[a] != null);
  if (known.length < 3) return "";
  // room for the axes' names either side: on a narrow screen the web shrinks rather than the words being cut
  const size = clamp(W, 260, 460), cx = size / 2, cy = size / 2 + 4, R = Math.min(size / 2 - 64, size / 2 - 100 + (size - 260) / 5);
  const ang = (i) => (i / AXES.length) * Math.PI * 2;
  const pt = (i, v) => [cx + R * (v / 100) * Math.sin(ang(i)), cy - R * (v / 100) * Math.cos(ang(i))];
  let b = "";
  for (const v of [25, 50, 75, 100]) b += `<polygon class="pg-web" points="${AXES.map((_, i) => pt(i, v).map(p2).join(",")).join(" ")}"/>`;
  AXES.forEach((a, i) => {
    const [x, y] = pt(i, 100), [lx, ly] = pt(i, 122);
    b += `<line class="pg-web" x1="${cx}" y1="${cy}" x2="${p2(x)}" y2="${p2(y)}"/>`;
    const anchor = Math.abs(lx - cx) < 8 ? "middle" : lx > cx ? "start" : "end";
    const nv = st.now.axes[a], tv = st.then.axes[a];
    b += `<g ${C.c(card(t(`progress.style.${a}`), "", esc(t(`progress.style.${a}Note`)), kv(t("progress.style.now"), nv == null ? "–" : f1(nv)) + " · " + kv(t("progress.style.then"), tv == null ? "–" : f1(tv)), esc(t("progress.gamesN", { n: st.now.n[a] || 0, count: num(st.now.n[a] || 0) }))))}>` +
      text(lx, ly, t(`progress.style.${a}`), "pg-node-t", anchor) + text(lx, ly + 13, nv == null ? "–" : num(Math.round(nv)), "pg-ax", anchor) + `</g>`;
  });
  const poly = (s, cls) => {
    const pts = AXES.map((a, i) => (s.axes[a] == null ? null : pt(i, s.axes[a]))).filter(Boolean);
    return pts.length >= 3 ? `<polygon class="${cls}" points="${pts.map((q) => q.map(p2).join(",")).join(" ")}"/>` : "";
  };
  b += poly(st.then, "pg-rad-then") + poly(st.now, "pg-rad-now pg-pop");
  for (const [i, a] of AXES.entries()) if (st.now.axes[a] != null) { const [x, y] = pt(i, st.now.axes[a]); b += `<circle class="pg-dot pg-dot-s" cx="${p2(x)}" cy="${p2(y)}" r="3"/>`; }
  return svg(size, size + 8, t("progress.style.aria", { list: AXES.map((a) => `${t(`progress.style.${a}`)} ${st.now.axes[a] == null ? "–" : Math.round(st.now.axes[a])}`).join(", ") }), b, "pg-radar") +
    `<p class="pg-legend"><span><i class="pg-key pg-key-now"></i>${esc(t("progress.nowSpan", { from: dayText(st.now.from), to: dayText(st.now.to), n: num(st.now.games) }))}</span><span><i class="pg-key pg-key-then-o"></i>${esc(t("progress.then", { from: dayText(st.then.from), to: dayText(st.then.to), n: num(st.then.games) }))}</span></p>`;
}

// ── 23. habits: which way and when you castle, and the pieces that give your mates (white pieces) and the ones that
//    mate you (black) ──
const PIECES = ["Q", "R", "B", "N", "P", "K"];
export function habits(h, W, C) {
  const cas = h.short + h.long + h.never;
  const share = (n) => (cas ? pct(n / cas) : "–");
  const castling = cas ? `<div class="pg-castle">
      <div class="pg-tiles">
        <div class="pg-tile"><p class="label faint">${esc(t("progress.castle.short"))}</p><p class="pg-num num">${esc(share(h.short))}</p><p class="pg-sub faint">O-O · ${num(h.short)}</p></div>
        <div class="pg-tile"><p class="label faint">${esc(t("progress.castle.long"))}</p><p class="pg-num num">${esc(share(h.long))}</p><p class="pg-sub faint">O-O-O · ${num(h.long)}</p></div>
        <div class="pg-tile"><p class="label faint">${esc(t("progress.castle.never"))}</p><p class="pg-num num">${esc(share(h.never))}</p><p class="pg-sub faint">${esc(t("progress.castle.neverWords", { n: num(h.never) }))}</p></div>
      </div>
      <p class="label faint pg-h4">${esc(t("progress.castle.when"))}</p>
      ${moveHist(h.moves, W, C, { aria: t("progress.castle.aria", { n: num(h.median) }), unit: "progress.onMove", median: h.median })}
    </div>` : "";
  const pieces = (m, colour, title) => {
    const total = PIECES.reduce((s, p) => s + (m[p] || 0), 0);
    if (!total) return "";
    const max = Math.max(...PIECES.map((p) => m[p] || 0));
    return `<div class="pg-pieces"><p class="label faint">${esc(title)} <span class="num">· ${num(total)}</span></p><div class="pg-pc-row">${PIECES.filter((p) => m[p]).map((p) =>
      `<div class="pg-pc-col" ${C.c(card(t(`board.name.${p.toLowerCase()}`), t("progress.gamesN", { n: m[p], count: num(m[p]) }), kv(t("progress.share"), pct(m[p] / total))))}>
        <span class="pg-pc-bar"><i style="height:${((m[p] / max) * 100).toFixed(1)}%"></i></span><span class="pg-pc-ic">${pieceSVG(colour + p)}</span><span class="num">${esc(pct(m[p] / total))}</span></div>`).join("")}</div></div>`;
  };
  const mates = pieces(h.mates, "w", t("progress.mates.yours")) + pieces(h.matedBy, "b", t("progress.mates.theirs"));
  if (!castling && !mates) return "";
  return `${castling}${mates ? `<div class="pg-mates">${mates}</div>` : ""}`;
}

// ── 24. a gallery: small boards, newest first, along a strip that scrolls sideways; each opens its game at that move ──
export function gallery(list, kind) {
  if (!list?.length) return "";
  return `<ul class="pg-gallery">${list.map((b) => `<li><a class="pg-gal" href="#/analyse/${encodeURIComponent(b.id)}/${b.ply}/${b.colour}" data-tip="${esc(t("progress.openAt", { san: b.san }))}">
    ${miniBoard(b.fen, b.uci, b.colour === "black")}
    <span class="pg-gal-san num"><b>${esc(moveNo(b.ply) + b.san)}</b>${kind === "brilliant" ? " " + labelMark("brilliant") : ""}</span>
    <span class="pg-gal-who">${esc(t("progress.against", { opp: b.opp }))}</span>
    <span class="faint">${esc(dayText(b.day))}</span></a></li>`).join("")}</ul>`;
}
const moveNo = (ply) => (ply % 2 ? `${(ply + 1) / 2}. ` : `${ply / 2}… `);

// ── 25. milestones: a line down the page through your firsts, a year at a time ──
export function milestones(list, seriesName, all = false) {
  if (!list?.length) return "";
  const shown = all ? list : list.slice(-12);
  let year = null, out = "";
  for (const m of shown) {
    const y = new Date(m.day * 86400000).getUTCFullYear();
    if (y !== year) { out += `<li class="pg-ms-y label faint">${y}</li>`; year = y; }
    const words = t(`progress.ms.${m.kind}`, { n: num(m.n || 0), series: m.key ? seriesName(m.key) : "", opp: m.opp || "" });
    out += `<li class="pg-ms pg-ms-${m.kind}"><a href="#/analyse/${encodeURIComponent(m.id)}" data-tip="${esc(t("progress.openGame"))}"><span class="pg-ms-d faint">${esc(dayText(m.day))}</span><span class="pg-ms-w">${esc(words)}</span>${m.opp && m.kind !== "first" ? `<span class="faint">${esc(t("progress.against", { opp: m.opp }))}</span>` : ""}</a></li>`;
  }
  const more = list.length > shown.length ? `<button class="bk pg-ms-more" type="button" data-ms-all data-tip="${esc(withKey(t("progress.ms.h"), "k"))}">${esc(t("progress.ms.all", { n: list.length, count: num(list.length) }))}</button>` : "";
  return `<ol class="pg-ms-list">${out}</ol>${more}`;
}

// ── 26. the engines: a ladder of strengths, the weakest at the bottom, a ✓ on every rung you've beaten ──
export function botLadder(bots) {
  if (!bots?.length) return "";
  const rungs = [...bots].sort((a, b) => (b.elo || b.level * 300) - (a.elo || a.level * 300));
  const best = rungs.find((r) => r.w > 0);
  return (best ? `<p class="pg-say">${esc(t("progress.bots.best", { name: botName(best) }))}</p>` : `<p class="pg-say faint">${esc(t("progress.bots.none"))}</p>`) +
    `<ol class="pg-ladder">${rungs.map((r) => `<li class="${r.w ? "pg-beaten" : ""}"><span class="pg-rung-m" aria-hidden="true">${r.w ? "✓" : ""}</span><span class="pg-rung-n">${esc(botName(r))}</span><span class="num faint">${esc(t("progress.wdlShort", { w: num(r.w), d: num(r.d), l: num(r.l) }))}</span><span class="sr">${esc(r.w ? t("progress.bots.beaten") : t("progress.bots.notYet"))}</span></li>`).join("")}</ol>`;
}
const botName = (r) => (r.level ? t("progress.bots.level", { name: r.name, n: r.level }) : r.elo ? t("progress.bots.elo", { name: r.name, n: num(r.elo) }) : r.name);

