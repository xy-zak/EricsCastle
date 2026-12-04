// Progress, the games (views/progress.js only): your openings (a sunburst of your moves, the families over time,
// their table, where you leave the book), your opponents (expected against actual score, every game by the
// opponent's rating, rivals, upsets) and how games are decided (the flow from move 20 to the result, conversion
// and saves, what lost the losses, how games end, how long they last).
import {
  esc, t, num, svg, text, scale, ticks, curve, arc, clamp, p2, pct, signed, card, kv, scoreClass, scoreOf,
  dayText, dayOf, dayYear, monthText, monthShort,
} from "./progresskit.js";
import { wdlBar } from "./progresstime.js";
import { has } from "../i18n/i18n.js";

// ── 6. the sunburst: your moves as rings, the first move inside, each arc as wide as its games and shaded by your score
//    through it; a click on an arc opens it out to fill the ring (the middle goes back) ──
export function sunburst(root, path, side, W, C, onPath) {
  const size = clamp(W, 240, 520), R = size / 2 - 4, cx = size / 2, cy = size / 2;
  // the node the path leads to: the middle of the drawing
  let node = root;
  const trail = [];
  for (const san of path) {
    const k = node.kids?.find((n) => n.san === san);
    if (!k) break;
    node = k;
    trail.push(san);
  }
  const depth = Math.max(1, maxDepth(node));
  const r0 = R * 0.22, ring = (R - r0) / Math.min(depth, 6);
  const plyOf = trail.length;  // the ply of the middle's first ring
  let b = "";
  const moveText = (moves, from) => moves.map((m, i) => {
    const ply = from + i;
    return (ply % 2 === 0 ? `${ply / 2 + 1}. ` : i === 0 ? `${(ply + 1) / 2}… ` : "") + m;
  }).join(" ");
  const draw = (n, a0, a1, d, moves) => {
    if (!n.kids || d >= 6) return;
    let a = a0;
    for (const k of n.kids) {
      const span = ((a1 - a0) * k.g) / n.g;
      const s = scoreOf(k.g, k.s), seq = [...moves, k.san];
      const inner = r0 + d * ring, outer = inner + ring - 1.5;
      const c = card(moveText([...trail, ...seq], 0), t("progress.gamesN", { n: k.g, count: num(k.g) }),
        kv(t("progress.score"), pct(s)) + " · " + kv(t("progress.share"), pct(k.g / root.g, 1)), `<span class="faint">${esc(t("progress.sun.open"))}</span>`);
      b += `<path class="pg-arc ${scoreClass(s)}" d="${arc(cx, cy, inner, outer, a + 0.004, a + span - 0.004)}" data-path="${esc([...trail, ...seq].join(" "))}" ${C.c(c)}/>`;
      const mid = a + span / 2, len = span * (inner + ring / 2);
      if (len > 26 && ring > 14) {
        const tr = inner + ring / 2, tx = cx + tr * Math.sin(mid), ty = cy - tr * Math.cos(mid);
        b += text(tx, ty + 3.5, k.san, "pg-arc-t");
      }
      draw(k, a, a + span, d + 1, seq);
      a += span;
    }
  };
  draw(node, 0, Math.PI * 2, 0, []);
  // the middle: the side, the games, and the line so far (a click goes back a move)
  const back = trail.length > 0;
  b += `<circle class="pg-sun-mid${back ? " pg-sun-back" : ""}" cx="${cx}" cy="${cy}" r="${p2(r0 - 2)}"${back ? ` data-path="${esc(trail.slice(0, -1).join(" "))}"` : ""}/>`;
  b += text(cx, cy - 4, t(side === "white" ? "progress.asWhite" : "progress.asBlack"), "pg-sun-t");
  b += text(cx, cy + 12, num(node.g), "pg-sun-n");
  if (back) b += text(cx, cy + 26, t("progress.sun.back"), "pg-sun-b");
  C.mount((host, signal) => {
    host.querySelectorAll("[data-path]").forEach((el) => el.addEventListener("click", () => onPath(el.dataset.path ? el.dataset.path.split(" ") : []), { signal }));
  });
  const words = trail.length ? moveText(trail, 0) : "";
  return svg(size, size, t("progress.sun.aria", { side: t(side === "white" ? "progress.asWhite" : "progress.asBlack"), n: num(node.g), line: words }), b, "pg-sun") +
    (words ? `<p class="pg-sun-line num">${esc(words)}</p>` : "");
}
function maxDepth(n) { return n.kids?.length ? 1 + Math.max(...n.kids.map(maxDepth)) : 0; }

// ── 7. the stream: the most played families month by month, stacked round a centre line so the river swells with how
//    much you played and each band with how much of it was that opening (named in its widest month) ──
const STREAM = ["violet", "cyan", "orange", "blue", "pink", "green"];
export function stream(months, bands, W, C) {
  if (!months?.length || months.length < 2) return "";
  const narrow = W < 560, padT = 8, padB = 20, H = narrow ? 170 : 220;
  // three-month smoothing when there are many months, so the river doesn't shiver
  const k = months.length > 36 ? 1 : 0;
  const sm = bands.map((b) => b.counts.map((_, i) => {
    let s = 0, n = 0;
    for (let j = i - k; j <= i + k; j++) if (j >= 0 && j < b.counts.length) { s += b.counts[j]; n++; }
    return s / n;
  }));
  const totals = months.map((_, i) => sm.reduce((a, b) => a + b[i], 0));
  const max = Math.max(1, ...totals);
  const x = scale(0, months.length - 1, 0, W), h = (v) => (v / max) * (H - padT - padB);
  const mid = padT + (H - padT - padB) / 2;
  let b = "";
  let base = months.map((_, i) => mid - h(totals[i]) / 2);
  const xs = months.map((_, i) => x(i));
  bands.forEach((band, bi) => {
    const top = base, bottom = base.map((y0, i) => y0 + h(sm[bi][i]));
    const colour = band.name ? STREAM[bi % STREAM.length] : "line-2";
    const d = curve(xs, top) + "L" + curve([...xs].reverse(), [...bottom].reverse()).slice(1) + "Z";
    const name = band.name || t("progress.otherOpenings");
    const sum = band.counts.reduce((a, c) => a + c, 0);
    b += `<path class="pg-band" style="--c: var(--${colour})" d="${d}" ${C.c(card(name, t("progress.gamesN", { n: sum, count: num(sum) })))}/>`;
    // the name in the band's widest month, when it fits
    let wi = 0;
    sm[bi].forEach((v, i) => { if (v > sm[bi][wi]) wi = i; });
    if (h(sm[bi][wi]) > 13 && band.name && !narrow) {
      const tx = clamp(xs[wi], 50, W - 50);
      b += text(tx, (top[wi] + bottom[wi]) / 2 + 3.5, name.length > 26 ? name.slice(0, 25) + "…" : name, "pg-band-t");
    }
    base = bottom;
  });
  // months: a strip per month to hover, with the month's openings
  const step = xs.length > 1 ? xs[1] - xs[0] : W;
  months.forEach((mo, i) => {
    const lines = bands.map((band, bi) => band.counts[i] ? `<span class="pg-c-sw" style="--c: var(--${band.name ? STREAM[bi % STREAM.length] : "line-2"})"></span>${esc(band.name || t("progress.otherOpenings"))} <b class="num">${num(band.counts[i])}</b>` : "").filter(Boolean);
    const total = bands.reduce((a, band) => a + band.counts[i], 0);
    b += `<rect class="pg-hit" x="${p2(xs[i] - step / 2)}" y="${padT}" width="${p2(step)}" height="${H - padT - padB}" ${C.c(card(monthText(mo), t("progress.gamesN", { n: total, count: num(total) }), ...lines))}/>`;
  });
  const y0 = Math.floor(months[0] / 12), y1 = Math.floor(months[months.length - 1] / 12);
  for (let i = 0; i < months.length; i++) {
    const mo = months[i];
    if (y1 - y0 >= 2 ? mo % 12 === 0 : mo % (narrow ? 4 : 3) === 0) b += text(xs[i], H - 5, y1 - y0 >= 2 ? String(mo / 12) : monthShort(mo));
  }
  return svg(W, H, t("progress.stream.aria", { n: num(bands.filter((x) => x.name).length) }), b, "pg-stream") +
    `<p class="pg-legend">${bands.map((band, bi) => `<span><i class="pg-key" style="--c: var(--${band.name ? STREAM[bi % STREAM.length] : "line-2"})"></i>${esc(band.name || t("progress.otherOpenings"))}</span>`).join("")}</p>`;
}

// ── 8. the openings' table: each family's games, results, your accuracy and how you stood as you left the book; one
//    that leaves the book well but loses anyway is marked ──
export function openingTable(rows) {
  if (!rows?.length) return "";
  const body = rows.map((r) => {
    const s = scoreOf(r.g, r.w + r.d / 2);
    const trap = r.outN >= 3 && r.out >= 50 && s < 0.45;
    const out = r.out == null ? `<span class="faint">–</span>` : `<span class="num">${esc(pct(r.out / 100))}</span> <span class="faint num">(${num(r.outN)})</span>`;
    return `<tr data-opening="${esc(r.name)}" tabindex="0" data-tip="${esc(t("progress.open.rowTip", { name: r.name }))}">
      <td><span class="pg-op-n">${esc(r.name)}</span> <span class="faint">${esc(r.eco)}</span>${trap ? ` <span class="pg-flagged" data-tip="${esc(t("progress.open.trapTip"))}">! ${esc(t("progress.open.trap"))}</span>` : ""}</td>
      <td class="faint">${esc(t(r.colour === "white" ? "progress.mostlyWhite" : "progress.mostlyBlack"))}</td>
      <td class="num">${num(r.g)}</td>
      <td>${wdlBar(r.w, r.d, r.l, "pg-wdl-row")}</td>
      <td class="num"><b>${esc(pct(s))}</b></td>
      <td class="num">${r.acc == null ? `<span class="faint">–</span>` : `${num(Math.round(r.acc))} <span class="faint">(${num(r.accN)})</span>`}</td>
      <td>${out}</td></tr>`;
  }).join("");
  return `<div class="pg-scroll"><table class="pg-table">
    <thead><tr><th>${esc(t("progress.open.col.name"))}</th><th>${esc(t("progress.open.col.side"))}</th><th>${esc(t("progress.games"))}</th><th>${esc(t("progress.results"))}</th>
      <th>${esc(t("progress.score"))}</th><th data-tip="${esc(t("progress.open.accTip"))}">${esc(t("progress.open.col.acc"))}</th><th data-tip="${esc(t("progress.open.outTip"))}">${esc(t("progress.open.col.out"))}</th></tr></thead>
    <tbody>${body}</tbody></table></div>`;
}

// a small column chart over moves 1, 2 … n (the last "and later"), its median marked: book exits, castling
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

// ── 9. expected against actual: Elo's expected score for each rating gap (a dashed curve, as it's a model) and what you
//    really scored (dots as big as the games: filled green above the curve, a red ring under it) ──
export function expected(bins, W, C) {
  const used = bins.filter((b) => b.g >= 3);
  if (used.length < 3) return "";
  const narrow = W < 560, padL = 40, padR = 10, padT = 10, padB = 34, H = narrow ? 200 : 240;
  const x = scale(-400, 400, padL, W - padR), y = scale(0, 1, H - padB, padT);
  const exp = (d) => 1 / (1 + 10 ** (d / 400));
  let b = "";
  for (const v of [0, 0.25, 0.5, 0.75, 1]) b += `<line class="pg-grid" x1="${padL}" x2="${W - padR}" y1="${p2(y(v))}" y2="${p2(y(v))}"/>` + text(padL - 6, y(v) + 3.5, pct(v), "pg-ax", "end");
  for (let d = -400; d <= 400; d += narrow ? 200 : 100) b += text(x(d), H - padB + 14, d > 0 ? `+${d}` : String(d));
  b += text((padL + W - padR) / 2, H - 4, t("progress.expect.axis"), "pg-ax");
  const ds = []; for (let d = -400; d <= 400; d += 10) ds.push(d);
  b += `<path class="pg-model" d="${curve(ds.map(x), ds.map((d) => y(exp(d))))}"/>`;
  const max = Math.max(...used.map((u) => u.g));
  const solid = used.filter((u) => u.g >= 10);  // the line only through bins with games enough to mean something
  b += `<path class="pg-line pg-line-s pg-draw" d="${curve(solid.map((u) => x(u.d)), solid.map((u) => y(u.s / u.g)))}"/>`;
  for (const u of used) {
    const s = u.s / u.g, e = exp(u.d), r = Math.max(3, 9 * Math.sqrt(u.g / max));
    const gap = u.d === 0 ? t("progress.expect.same") : t(u.d > 0 ? "progress.expect.higher" : "progress.expect.lower", { n: num(Math.abs(u.d)) });
    b += `<circle class="pg-xp ${s >= e ? "pg-xp-over" : "pg-xp-under"}${u.g < 10 ? " pg-xp-few" : ""}" cx="${p2(x(u.d))}" cy="${p2(y(s))}" r="${p2(r)}" ${C.c(card(gap, t("progress.gamesN", { n: u.g, count: num(u.g) }),
      kv(t("progress.expect.you"), pct(s)) + " · " + kv(t("progress.expect.elo"), pct(e)), esc(signed((s - e) * 100, 1) + " " + t("progress.expect.points"))))}/>`;
  }
  return svg(W, H, t("progress.expect.aria"), b, "pg-expect");
}

// the expected score's verdict: points per 100 games above or below what Elo expects, over every game with both ratings
export function expectedWords(bins) {
  let g = 0, s = 0, e = 0;
  for (const b of bins) { g += b.g; s += b.s; e += b.g / (1 + 10 ** (b.d / 400)); }
  if (g < 10) return "";
  const d = ((s - e) / g) * 100;
  return t(Math.abs(d) < 0.5 ? "progress.expect.even" : d > 0 ? "progress.expect.over" : "progress.expect.under", { n: num(Math.abs(d), 1), games: num(g) });
}

// ── 10. every game by its opponent's rating over time (a canvas: there may be thousands), coloured by the result, with
//    the opponents' rating smoothed through them in ink ──
export function scatter(sc, W, C) {
  const n = sc.day.length;
  if (n < 5) return "";
  const narrow = W < 560, H = narrow ? 190 : 230, padL = 40, padR = 8, padT = 8, padB = 20;
  const d0 = sc.day[0], d1 = sc.day[n - 1];
  let lo = Infinity, hi = -Infinity;
  for (const o of sc.opp) { lo = Math.min(lo, o); hi = Math.max(hi, o); }
  // the middle 98 %, so a stray 3000 doesn't flatten the rest
  const sorted = [...sc.opp].sort((a, b) => a - b);
  lo = Math.floor((sorted[Math.floor(n * 0.01)] - 50) / 100) * 100;
  hi = Math.ceil((sorted[Math.floor(n * 0.99)] + 50) / 100) * 100;
  const x = scale(d0, d1 === d0 ? d0 + 1 : d1, padL, W - padR), y = scale(lo, hi, H - padB, padT);
  let b = "";
  for (const v of ticks(lo, hi, 4)) b += `<line class="pg-grid" x1="${padL}" x2="${W - padR}" y1="${p2(y(v))}" y2="${p2(y(v))}"/>` + text(padL - 6, y(v) + 3.5, num(v), "pg-ax", "end");
  const y0 = dayYear(d0), y1 = dayYear(d1);
  for (let yr = y0 + 1; yr <= y1; yr += Math.max(1, Math.ceil((y1 - y0) / (narrow ? 4 : 8)))) b += text(x(dayOf(yr, 0, 1)), H - 5, String(yr));
  // the trend: the opponents' rating, a moving average over every game (a fortieth of them, 20 at least), sampled
  const pre = [0];
  for (let i = 0; i < n; i++) pre.push(pre[i] + sc.opp[i]);
  const half = Math.max(10, Math.round(n / 80));
  const every = Math.max(1, Math.floor(n / 300)), idx = [];
  for (let i = 0; i < n; i += every) idx.push(i);
  if (idx[idx.length - 1] !== n - 1) idx.push(n - 1);
  const tr = idx.map((i) => { const a = Math.max(0, i - half), b2 = Math.min(n, i + half + 1); return (pre[b2] - pre[a]) / (b2 - a); });
  b += `<path class="pg-line pg-line-s" d="${curve(idx.map((i) => x(sc.day[i])), tr.map(y))}"/>`;
  b += `<line class="pg-hl" x1="0" x2="0" y1="${padT}" y2="${H - padB}" visibility="hidden"/>`;
  C.mount((host, signal, cards) => {
    const cv = host.querySelector("canvas"), svgEl = host.querySelector("svg");
    const dpr = devicePixelRatio || 1;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    cv.style.width = W + "px"; cv.style.height = H + "px";
    const ctx = cv.getContext("2d");
    ctx.scale(dpr, dpr);
    const col = (cls) => { const s = document.createElement("span"); s.className = cls; host.appendChild(s); const c = getComputedStyle(s).color; s.remove(); return c; };
    const colours = { 1: col("pg-win-c"), 0: col("pg-draw-c"), "-1": col("pg-loss-c") };
    const r = n > 4000 ? 1.1 : n > 1000 ? 1.5 : 2.2;
    ctx.globalAlpha = n > 4000 ? 0.35 : n > 1000 ? 0.5 : 0.75;
    for (const res of [0, -1, 1]) {
      ctx.fillStyle = colours[res];
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        if (sc.res[i] !== res || sc.opp[i] < lo || sc.opp[i] > hi) continue;
        const px = x(sc.day[i]), py = y(sc.opp[i]);
        ctx.moveTo(px + r, py);
        ctx.arc(px, py, r, 0, Math.PI * 2);
      }
      ctx.fill();
    }
    // hovering: the day under the pointer, its games and their opponents
    const hl = host.querySelector(".pg-hl");
    svgEl.addEventListener("pointermove", (e) => {
      const rect = svgEl.getBoundingClientRect(), d = Math.round(x.invert(e.clientX - rect.left));
      let i = sc.day.findIndex((v) => v >= d);
      if (i < 0) i = n - 1;
      const day = sc.day[i];
      let g = 0, s = 0, o = 0;
      for (let j = i; j < n && sc.day[j] === day; j++) { g++; s += (sc.res[j] + 1) / 2; o += sc.opp[j]; }
      hl.setAttribute("x1", p2(x(day))); hl.setAttribute("x2", p2(x(day))); hl.setAttribute("visibility", "visible");
      cards.show(card(dayText(day), t("progress.gamesN", { n: g, count: num(g) }), kv(t("progress.scatter.avg"), num(Math.round(o / g))) + " · " + kv(t("progress.score"), pct(s / g))), rect.left + x(day), e.clientY);
    }, { signal });
    svgEl.addEventListener("pointerleave", () => { hl.setAttribute("visibility", "hidden"); cards.hide(); }, { signal });
  });
  return `<div class="pg-canvas"><canvas aria-hidden="true"></canvas>${svg(W, H, t("progress.scatter.aria", { n: num(n), from: num(Math.round(tr[0])), to: num(Math.round(tr[tr.length - 1])) }), b)}</div>
    <p class="pg-legend"><span><i class="pg-key pg-win"></i>${esc(t("progress.wonWord"))}</span><span><i class="pg-key pg-draw"></i>${esc(t("progress.drawnWord"))}</span><span><i class="pg-key pg-loss"></i>${esc(t("progress.lostWord"))}</span><span><i class="pg-key pg-key-line"></i>${esc(t("progress.scatter.trend"))}</span></p>`;
}

// ── 11. rivals: a card for each opponent you've met most, the record, and the last results as dots (won a filled green
//    dot, drawn a half one, lost a red ring); your nemesis and favourite opponent first ──
export function rivals(r) {
  const one = (x, tag) => {
    const s = scoreOf(x.g, x.w + x.d / 2);
    const dots = [...x.last].map((c) => `<i class="pg-res pg-res-${c}" aria-hidden="true"></i>`).join("");
    return `<li class="pg-rival${tag ? " pg-rival-" + tag : ""}"><button class="pg-rival-b" type="button" data-player="${esc(x.name)}" data-tip="${esc(t("progress.rival.tip", { name: x.name }))}">
      ${tag ? `<span class="label pg-rival-tag">${esc(t(`progress.rival.${tag}`))}</span>` : ""}
      <span class="pg-rival-n">${esc(x.name)}</span>
      <span class="pg-rival-r num">${esc(t("progress.wdlShort", { w: num(x.w), d: num(x.d), l: num(x.l) }))} · <b>${esc(pct(s))}</b></span>
      ${wdlBar(x.w, x.d, x.l, "pg-wdl-row")}
      <span class="pg-rival-last" role="img" aria-label="${esc(t("progress.rival.last", { list: [...x.last].map((c) => t(`progress.res.${c}`)).join(", ") }))}">${dots}</span>
      <span class="pg-rival-d faint">${esc(t("progress.lastMet", { date: dayText(x.day) }))}</span>
    </button></li>`;
  };
  const special = [r.nemesis && one(r.nemesis, "nemesis"), r.favourite && one(r.favourite, "favourite")].filter(Boolean);
  const top = r.top.filter((x) => x.name !== r.nemesis?.name && x.name !== r.favourite?.name).map((x) => one(x));
  if (!special.length && !top.length) return "";
  return `<ul class="pg-rivals">${special.join("")}${top.join("")}</ul>`;
}

// ── 12. upsets: the wins against the strongest opponents for your rating, the losses to the weakest ──
export function upsets(u) {
  const list = (rows, best) => rows.length ? `<ol class="pg-ups">${rows.map((g) => `<li><a href="#/analyse/${encodeURIComponent(g.id)}" data-tip="${esc(t("progress.openGame"))}">
      <span class="pg-ups-gap num ${best ? "pg-up" : "pg-down"}">${best ? "▲" : "▼"} ${esc(signed(g.oppElo - g.elo))}</span>
      <span class="pg-ups-who">${esc(t(best ? "progress.ups.beat" : "progress.ups.lostTo", { opp: g.opp, elo: num(g.oppElo) }))}</span>
      <span class="faint">${esc(t("progress.ups.you", { elo: num(g.elo) }))} · ${esc(dayText(g.day))}</span></a></li>`).join("")}</ol>` : `<p class="faint">${esc(t("progress.none"))}</p>`;
  return `<div class="pg-two"><div><h3 class="pg-h3">${esc(t("progress.ups.best"))}</h3>${list(u.best, true)}</div><div><h3 class="pg-h3">${esc(t("progress.ups.worst"))}</h3>${list(u.worst, false)}</div></div>`;
}

// ── 13. the flow: how games stood after move 20 (winning, level, losing) flowing into how they ended, each ribbon as
//    thick as its games, in its result's colour ──
const FROM = ["winning", "level", "losing"], TO = ["won", "drawn", "lost"];
export function flow(f, W, C) {
  if (!f.n) return "";
  const narrow = W < 560, H = narrow ? 220 : 260, padT = 8, padB = 8, nodeW = 10, gap = 10;
  const labelW = narrow ? 70 : 110, x0 = labelW, x1 = W - labelW;
  const inner = H - padT - padB - gap * 2, k = inner / f.n;
  const fromN = FROM.map((s) => f.at20[s].reduce((a, v) => a + v, 0));
  const toN = TO.map((_, j) => FROM.reduce((a, s) => a + f.at20[s][j], 0));
  let y = padT;
  const fromY = fromN.map((v) => { const y0 = y; y += v * k + gap; return y0; });
  y = padT;
  const toY = toN.map((v) => { const y0 = y; y += v * k + gap; return y0; });
  let b = "";
  const fromOff = [...fromY], toOff = [...toY];
  FROM.forEach((s, i) => TO.forEach((r, j) => {
    const v = f.at20[s][j];
    if (!v) return;
    const h = v * k, ya = fromOff[i], yb = toOff[j];
    fromOff[i] += h; toOff[j] += h;
    const mx = (x0 + x1) / 2;
    const d = `M${x0 + nodeW} ${p2(ya)}C${p2(mx)} ${p2(ya)} ${p2(mx)} ${p2(yb)} ${x1} ${p2(yb)}L${x1} ${p2(yb + h)}C${p2(mx)} ${p2(yb + h)} ${p2(mx)} ${p2(ya + h)} ${x0 + nodeW} ${p2(ya + h)}Z`;
    b += `<path class="pg-rib pg-rib-${r}" d="${d}" ${C.c(card(t(`progress.flow.${s}`) + " → " + t(`progress.flow.${r}`), t("progress.gamesN", { n: v, count: num(v) }), kv(t("progress.share"), pct(v / (fromN[i] || 1)))))}/>`;
  }));
  FROM.forEach((s, i) => {
    const h = Math.max(1, fromN[i] * k);
    b += `<rect class="pg-node" x="${x0}" y="${p2(fromY[i])}" width="${nodeW}" height="${p2(h)}"/>`;
    b += text(x0 - 6, fromY[i] + h / 2 - 1, t(`progress.flow.${s}`), "pg-node-t", "end") + text(x0 - 6, fromY[i] + h / 2 + 12, `${num(fromN[i])} · ${pct(fromN[i] / f.n)}`, "pg-ax", "end");
  });
  TO.forEach((r, j) => {
    const h = Math.max(1, toN[j] * k);
    b += `<rect class="pg-node pg-node-${r}" x="${x1}" y="${p2(toY[j])}" width="${nodeW}" height="${p2(h)}"/>`;
    b += text(x1 + nodeW + 6, toY[j] + h / 2 - 1, t(`progress.flow.${r}`), "pg-node-t", "start") + text(x1 + nodeW + 6, toY[j] + h / 2 + 12, `${num(toN[j])} · ${pct(toN[j] / f.n)}`, "pg-ax", "start");
  });
  return svg(W, H, t("progress.flow.aria", { n: num(f.n) }), b, "pg-flow");
}

// conversion and saves as two big numbers
export function rates(f) {
  const tile = (key, n, of) => `<div class="pg-tile pg-rate-t">
      <p class="label faint">${esc(t(`progress.${key}`))}</p>
      <p class="pg-num num">${of ? esc(pct(n / of)) : "–"}</p>
      <p class="pg-sub faint">${esc(t(`progress.${key}Words`, { n: num(n), of: num(of) }))}</p></div>`;
  return `<div class="pg-tiles">${tile("conversion", f.converted, f.chances)}${tile("saves", f.saved, f.trouble)}</div>`;
}

// ── 14. what lost the losses: a waffle of a hundred squares, each a hundredth of the losses that can tell, in ink
//    tones by cause (named beside, with counts) ──
const CAUSES = ["opening", "middlegame", "endgame", "ground", "time", "resigned"];
export function autopsy(a, C) {
  const known = CAUSES.reduce((s, k) => s + a[k], 0);
  if (!known) return "";
  // a hundred squares shared out by the largest remainders
  const raw = CAUSES.map((k) => (a[k] / known) * 100), cells = raw.map(Math.floor);
  let left = 100 - cells.reduce((s, c) => s + c, 0);
  raw.map((r, i) => [r - Math.floor(r), i]).sort((p, q) => q[0] - p[0]).forEach(([, i]) => { if (left > 0) { cells[i]++; left--; } });
  let sq = "";
  CAUSES.forEach((k, i) => {
    const c = card(t(`progress.cause.${k}`), t("progress.lossesN", { n: a[k], count: num(a[k]) }), kv(t("progress.share"), pct(a[k] / known)), esc(t(`progress.cause.${k}Note`)));
    for (let j = 0; j < cells[i]; j++) sq += `<i class="pg-waf pg-cause-${i}" ${C.c(c)}></i>`;
  });
  const legend = CAUSES.map((k, i) => `<li><i class="pg-key pg-cause-${i}"></i><span>${esc(t(`progress.cause.${k}`))}</span> <b class="num">${esc(pct(a[k] / known))}</b> <span class="faint num">${num(a[k])}</span></li>`).join("");
  return `<div class="pg-autopsy"><div class="pg-waffle" role="img" aria-label="${esc(t("progress.autopsy.aria", { list: CAUSES.map((k) => `${t(`progress.cause.${k}`)} ${pct(a[k] / known)}`).join(", ") }))}">${sq}</div>
    <ul class="pg-causes">${legend}</ul></div>` + (a.unknown ? `<p class="pg-say faint">${esc(t("progress.autopsy.unknown", { n: a.unknown, count: num(a.unknown) }))}</p>` : "");
}

// ── 15. how games end: a butterfly, your losses to the left (red) and your wins to the right (green), by how they
//    ended; the draws in words under it ──
const ENDS = ["checkmate", "resignation", "time", "abandoned"];
export function endings(e, W, C) {
  const other = (m) => Object.entries(m).filter(([k]) => !ENDS.includes(k)).reduce((s, [, v]) => s + v, 0);
  const rows = [...ENDS, "other"].map((k) => ({ k, won: k === "other" ? other(e.won) : e.won[k] || 0, lost: k === "other" ? other(e.lost) : e.lost[k] || 0 })).filter((r) => r.won || r.lost);
  if (!rows.length) return "";
  const narrow = W < 560, labelW = narrow ? 84 : 110, rowH = 26, H = rows.length * rowH + 22, mid = W / 2;
  const max = Math.max(...rows.map((r) => Math.max(r.won, r.lost)));
  const half = (W - labelW) / 2 - 36;
  const len = (v) => (v / max) * half;
  let b = text(mid - labelW / 2, 12, t("progress.end.lost"), "pg-ax", "end") + text(mid + labelW / 2, 12, t("progress.end.won"), "pg-ax", "start");
  rows.forEach((r, i) => {
    const y = 20 + i * rowH, h = rowH - 8;
    b += text(mid, y + h / 2 + 4, t(`progress.ending.${r.k}`), "pg-node-t");
    const lw = len(r.lost), ww = len(r.won);
    b += `<rect class="pg-bar pg-loss" x="${p2(mid - labelW / 2 - lw)}" y="${y}" width="${p2(lw)}" height="${h}" rx="2" ${C.c(card(t("progress.end.lostBy", { how: t(`progress.ending.${r.k}`) }), t("progress.gamesN", { n: r.lost, count: num(r.lost) })))}/>`;
    b += `<rect class="pg-bar pg-win" x="${p2(mid + labelW / 2)}" y="${y}" width="${p2(ww)}" height="${h}" rx="2" ${C.c(card(t("progress.end.wonBy", { how: t(`progress.ending.${r.k}`) }), t("progress.gamesN", { n: r.won, count: num(r.won) })))}/>`;
    if (r.lost) b += text(mid - labelW / 2 - lw - 5, y + h / 2 + 4, num(r.lost), "pg-ax", "end");
    if (r.won) b += text(mid + labelW / 2 + ww + 5, y + h / 2 + 4, num(r.won), "pg-ax", "start");
  });
  const draws = Object.entries(e.drawn).sort((a, b2) => b2[1] - a[1]).map(([k, v]) => t("progress.end.drawItem", { how: t(`progress.ending.${has(`progress.ending.${k}`) ? k : "other"}`), n: num(v) }));
  return svg(W, H, t("progress.end.aria"), b, "pg-ends") + (draws.length ? `<p class="pg-say faint">${esc(t("progress.end.draws", { list: draws.join(" · ") }))}</p>` : "");
}

// ── 16. how long games last: wins rise above the line and losses hang under it, ten moves a column, draws a grey cap
//    on the line ──
export function lengths(rows, W, C) {
  const total = rows.reduce((s, r) => s + r[0] + r[1] + r[2], 0);
  if (!total) return "";
  const narrow = W < 560, H = narrow ? 180 : 210, padB = 18, mid = (H - padB) / 2 + 2, n = rows.length, cw = W / n;
  const max = Math.max(...rows.flatMap((r) => [r[0], r[2]]), 1), k = (mid - 12) / max;
  let b = `<line class="pg-axis" x1="0" x2="${W}" y1="${p2(mid)}" y2="${p2(mid)}"/>`;
  rows.forEach((r, i) => {
    const x = i * cw + 2, w = Math.max(1, cw - 4);
    const label = i === n - 1 ? t("progress.len.on", { n: i * 10 + 1 }) : t("progress.len.range", { from: i * 10 + 1, to: (i + 1) * 10 });
    const c = C.c(card(label, t("progress.gamesN", { n: r[0] + r[1] + r[2], count: num(r[0] + r[1] + r[2]) }), esc(t("progress.wdlWords", { w: num(r[0]), d: num(r[1]), l: num(r[2]) }))));
    if (r[0]) b += `<rect class="pg-bar pg-win" x="${p2(x)}" y="${p2(mid - 1 - r[0] * k)}" width="${p2(w)}" height="${p2(r[0] * k)}" rx="2" ${c}/>`;
    if (r[2]) b += `<rect class="pg-bar pg-loss" x="${p2(x)}" y="${p2(mid + 1)}" width="${p2(w)}" height="${p2(r[2] * k)}" rx="2" ${c}/>`;
    if (r[1]) b += `<rect class="pg-bar pg-draw" x="${p2(x + w * 0.2)}" y="${p2(mid - 2.5)}" width="${p2(w * 0.6)}" height="5" rx="1" ${c}/>`;
    b += text(i * cw + cw / 2, H - 4, i === n - 1 ? `${i * 10 + 1}+` : String((i + 1) * 10));
  });
  return svg(W, H, t("progress.len.aria"), b, "pg-len");
}

