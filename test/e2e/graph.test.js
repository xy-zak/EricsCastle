// Eval graph test (node graph.test.js <baseURL>, or run.js). Imports /static/analysis/evalgraph.js into a test
// container on the app's page and feeds it made-up analyses: a 40-move game with every label, all three phases and
// clocks; a 150-ply game (a long book run, a crowded stretch, a very long think); a short game with no middlegame, no
// clocks and mate scores; an endgame with no middlegame and missing accuracies. It checks the DOM (marks per label,
// crowding, bands, the time graph), the hover card and the callbacks (mouse, touch scrubbing, keyboard focus),
// the cursor, the axis modes, motion, the empty state and destroy, and takes screenshots in both themes at 1400, 900
// and 390 px (shots/graph-*.png). `ONLY=marks,hover,…` runs a subset.
const fs = require('fs');
const path = require('path');
const { ok, done, launch, watch, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const OUT = __dirname + '/shots/';  // gitignored
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;

const run = (name) => !ONLY || ONLY.includes(name);

// ── made-up analyses, shaped as the view hands them over (M4 spec, "UI shape") ──
const SANS = ('e4 d6 d4 Nf6 Nc3 g6 Be3 Bg7 Qd2 c6 f3 b5 Nge2 Nbd7 Bh6 Bxh6 Qxh6 Bb7 a3 e5 O-O-O Qe7 Kb1 a6 Nc1 O-O-O ' +
  'Nb3 exd4 Rxd4 c5 Rd1 Nb6 g3 Kb8 Na5 Ba8 Bh3 d5 Qf4+ Ka7 Rhe1 d4 Nd5 Nbxd5 exd5 Qd6 Rxd4 cxd4 Re7+ Kb6 Qxd4+ Kxa5 ' +
  'b4+ Ka4 Qc3 Qxd5 Ra7 Bb7 Rxb7 Qc4 Qxf6 Kxa3 Qxa6+ Kxb4 c3+ Kxc3 Qa1+ Kd2 Qb2+ Kd1 Bf1 Rd2 Rd7 Rxd7 Bxc4 bxc4 Qxh8 ' +
  'Rd3 Qa8 c3 Qa4+ Ke1 f4 f5 Kc1 Rd2 Qa7').split(' ');
const LOSS = { book: 0.3, best: 0, excellent: 1.2, good: 3.5, inaccuracy: 7, mistake: 14, miss: 11, blunder: 27, brilliant: 0, great: 0 };
const win = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
const cpOf = (w) => Math.round(Math.log(w / (100 - w)) / 0.00368208);
const accOf = (loss) => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

// game(n, labels, opts): n plies; labels: { ply: id } (the rest best / excellent / good at random); swing: { ply: Δwin
// for the mover } (a brilliant or great move's gain); mates: { ply: mate n from White's view }
function game(n, labels, { seed = 1, phases = { middlegame: null, endgame: null }, times = null, mates = {}, swing = {}, noAcc = [] } = {}) {
  const r = rng(seed), plies = [];
  let w = win(20);
  for (let k = 1; k <= n; k++) {
    const side = k % 2 ? 'w' : 'b';
    const label = labels[k] || ['best', 'best', 'excellent', 'good'][Math.floor(r() * 4)];
    const loss = Math.max(0, LOSS[label] + (label === 'book' || label === 'best' ? 0 : (r() - 0.5) * 2));
    const before = side === 'w' ? w : 100 - w;
    let after = Math.max(0.5, Math.min(99.5, before - loss + (swing[k] || 0) + (r() - 0.5) * 1.5));
    w = side === 'w' ? after : 100 - after;
    let ev = { cp: cpOf(w) };
    if (mates[k] != null) { ev = { mate: mates[k] }; w = mates[k] > 0 || (mates[k] === 0 && side === 'w') ? 100 : 0; }
    const bestSan = label === 'best' || label === 'book' || label === 'brilliant' || label === 'great' ? SANS[(k - 1) % SANS.length] : ['Nf3', 'Qd2', 'Rxe7', 'h4', 'Bxf7+', 'c5'][k % 6];
    plies.push({
      ply: k, san: SANS[(k - 1) % SANS.length], moveNo: Math.ceil(k / 2), side, win: Math.round(w * 10) / 10, eval: ev, label,
      acc: noAcc.includes(k) ? null : Math.round(accOf(loss) * 10) / 10, loss: Math.round(loss * 10) / 10,
      best: { san: [bestSan, 'Nf6', 'Nc3'], eval: { cp: cpOf(Math.max(1, Math.min(99, w + (side === 'w' ? loss : -loss)))) } },
    });
  }
  // phase accuracy: the mean of each side's moves in each phase (the real thing is Lichess's two means; this is a test)
  const phaseOf = (k) => (phases.endgame != null && k - 1 >= phases.endgame ? 'endgame' : phases.middlegame != null && k - 1 >= phases.middlegame ? 'middlegame' : 'opening');
  const pa = { white: {}, black: {} };
  for (const s of ['white', 'black']) for (const ph of ['opening', 'middlegame', 'endgame']) {
    const v = plies.filter((p) => p.side === s[0] && phaseOf(p.ply) === ph && p.acc != null).map((p) => p.acc);
    pa[s][ph] = v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
  }
  return { start: { win: Math.round(win(20) * 10) / 10, eval: { cp: 20 } }, plies, phases, phaseAccuracy: pa, times,
    labels: ['book', 'brilliant', 'great', 'miss', 'inaccuracy', 'mistake', 'blunder'] };
}
function clocks(n, seed, long = {}) {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => (long[i + 1] != null ? long[i + 1] : i < 10 ? Math.round(300 + r() * 1500) : Math.round(1500 + r() ** 2 * 40000)));
}

const G40 = game(80, { 1: 'book', 2: 'book', 3: 'book', 4: 'book', 5: 'book', 6: 'book', 7: 'book', 8: 'book', 11: 'inaccuracy', 14: 'inaccuracy', 19: 'great',
  22: 'mistake', 25: 'blunder', 27: 'mistake', 30: 'great', 32: 'brilliant', 37: 'inaccuracy', 46: 'blunder', 47: 'miss', 52: 'inaccuracy', 58: 'mistake',
  63: 'great', 70: 'inaccuracy' },
{ seed: 7, phases: { middlegame: 20, endgame: 56 }, times: clocks(80, 3, { 45: 184000, 46: 95000 }), swing: { 32: 12, 19: 6, 30: 5, 63: 5 } });
const crowd = {};
for (let k = 1; k <= 14; k++) crowd[k] = 'book';
const run150 = ['mistake', 'blunder', 'inaccuracy', 'miss', 'mistake', 'inaccuracy', 'blunder', 'great', 'mistake', 'miss', 'inaccuracy', 'blunder', 'mistake', 'inaccuracy'];
run150.forEach((l, i) => { crowd[92 + i] = l; });
Object.assign(crowd, { 30: 'inaccuracy', 41: 'great', 55: 'brilliant', 60: 'mistake', 71: 'inaccuracy', 120: 'blunder', 133: 'great', 140: 'inaccuracy' });
const G150 = game(150, crowd, { seed: 11, phases: { middlegame: 24, endgame: 98 }, times: clocks(150, 5, { 61: 610000 }), swing: { 55: 12 } });
// a miniature: Book, a blunder, then White mates (no middlegame, no clocks)
const SHORT = game(23, { 1: 'book', 2: 'book', 3: 'book', 4: 'book', 9: 'inaccuracy', 12: 'mistake', 16: 'blunder', 19: 'brilliant' },
{ seed: 3, mates: { 17: 4, 18: 4, 19: 3, 20: 2, 21: 2, 22: 1, 23: 0 }, swing: { 19: 3 } });
// an endgame from the start of the game's record (no middlegame), one side's endgame accuracy missing
const ENDG = game(30, { 9: 'mistake', 20: 'blunder' }, { seed: 5, phases: { middlegame: null, endgame: 10 }, times: clocks(30, 9), noAcc: [2, 4, 6] });
ENDG.phaseAccuracy.black.endgame = null;
ENDG.times[4] = null;  // White's 3rd move has no clock: a gap in White's time line

(async () => {
  const { browser, page } = await launch({ viewport: { width: 1400, height: 900 } });
  const errors = watch(page, { response: false, dialog: false, ignoreFailed: () => false });
  await page.goto(BASE);
  await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() !== '');

  // the eval bar's win curve and mate decoding against Go's (testdata/contract/wincurve.json)
  const CURVE = JSON.parse(fs.readFileSync(path.join(__dirname, '../../testdata/contract/wincurve.json'), 'utf8'));
  const curveBad = await page.evaluate(async (CURVE) => {
    const { winPct, evalScore } = await import('/static/analysis/evalbar.js');
    const bad = [];
    for (const c of CURVE.win) if (Math.abs(winPct(c.cp) - c.win) > 1e-5) bad.push(`winPct(${c.cp}) = ${winPct(c.cp)}, want ${c.win}`);
    for (const c of CURVE.mate) {
      const got = evalScore({ cp: c.cp })?.mate;
      if (got !== c.mate) bad.push(`evalScore({cp:${c.cp}}).mate = ${got}, want ${c.mate}`);
    }
    return bad;
  }, CURVE);
  ok(!curveBad.length, 'the eval bar agrees with Go\'s win curve and mate encoding' + (curveBad.length ? ': ' + curveBad.join('; ') : ''));

  await page.evaluate(async (DATA) => {
    const wrap = document.createElement('div');
    wrap.id = 'T';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:20;background:var(--bg);overflow:auto;padding:10rem var(--gutter) 2rem';
    wrap.innerHTML = '<div id="gh"></div>';
    document.body.appendChild(wrap);
    const { EvalGraph } = await import('/static/analysis/evalgraph.js');
    const { timeY } = await import('/static/analysis/evalgeom.js');
    const T = (window.T = { EvalGraph, timeY, DATA, calls: [], g: null });
    T.mk = (data, opts = {}) => {
      T.g?.destroy();
      T.calls = [];
      T.g = new EvalGraph(document.getElementById('gh'), {
        onHover: (p) => T.calls.push(['hover', p]), onPick: (p) => T.calls.push(['pick', p]), onMode: (m) => T.calls.push(['mode', m]), ...opts,
      });
      if (data) T.g.set(DATA[data] || data);
      return T.g;
    };
    T.root = () => document.querySelector('#gh .eg');
    // the client point of ply k on the line
    T.at = (k) => {
      const c = T.root().querySelector('.eg-chart').getBoundingClientRect();
      return { x: c.left + T.g.g.xs[k], y: c.top + T.g.ys[k] };
    };
    T.settled = () => new Promise((r) => {
      const t0 = performance.now();
      const tick = () => ((T.root()?.getAnimations({ subtree: true }).length || T.g?.raf) && performance.now() - t0 < 4000 ? requestAnimationFrame(tick) : r());
      tick();
    });
    // the opened mark on the hovered or the current ply: the move list's labelMark, open, and its look once settled
    T.act = (w) => {
      const m = T.root().querySelector('.eg-act-' + w + ' .lab-mark');
      if (!m) return { dot: !!T.root().querySelector('.eg-act-' + w + ' .eg-act-dot') };
      const box = getComputedStyle(m.querySelector('.lab-box'));
      return { open: m.classList.contains('open'), glyph: m.querySelector('b').textContent, c: m.style.getPropertyValue('--c'), radius: box.borderRadius, scale: box.scale, outline: m.classList.contains('lab-outline') };
    };
    T.marks = () => [...T.root().querySelectorAll('.eg-marks .eg-m')].map((m) => ({ k: +m.dataset.k, l: m.dataset.l, small: m.classList.contains('eg-small') }));
  }, { G40, G150, SHORT, ENDG });

  // the graph and a little around it (narrow, the card sits above the chart: room for it is left over the graph)
  const shotEl = async (name) => {
    const box = await page.evaluate(() => {
      const r = document.getElementById('gh').getBoundingClientRect(), above = innerWidth <= 560 ? 150 : 24;
      return { x: 0, y: Math.max(0, r.top - above), width: innerWidth, height: Math.min(r.height + above + 24, innerHeight - Math.max(0, r.top - above)) };
    });
    await snap(page, OUT + 'graph-' + name + '.png', { clip: box });
  };
  const theme = (t) => page.evaluate((t) => (document.documentElement.dataset.theme = t), t);
  const motionMode = (m) => page.evaluate((m) => (document.documentElement.dataset.motion = m), m);
  const settled = () => page.evaluate(() => T.settled());

  // ── 1. the 40-move game: marks, phases, the time graph ──
  if (run('marks')) {
    await motionMode('off');
    await page.evaluate(() => T.mk('G40'));
    await settled();
    const r = await page.evaluate(() => {
      const root = T.root(), d = T.DATA.G40;
      const want = {};
      for (const p of d.plies) if (p.label !== 'book' && d.labels.includes(p.label)) want[p.label] = (want[p.label] || 0) + 1;
      const got = {};
      for (const m of T.marks()) if (m.l !== 'book') got[m.l] = (got[m.l] || 0) + 1;
      const books = T.marks().filter((m) => m.l === 'book');
      return {
        want, got, books: books.map((m) => m.k), runs: root.querySelectorAll('.eg-book').length,
        smalls: T.marks().filter((m) => m.small).length,
        bestDrawn: T.marks().some((m) => ['best', 'excellent', 'good'].includes(m.l)),
        dots: [...root.querySelectorAll('.eg-marks .eg-m')].every((m) => m.querySelector('circle.eg-dm, circle.eg-dot') && !m.querySelector('path, rect, polygon, text')),
        legendDots: root.querySelectorAll('.eg-legend svg circle.eg-dm').length === root.querySelectorAll('.eg-legend svg').length && !root.querySelector('.eg-legend svg path') &&
          getComputedStyle(root.querySelector('.eg-legend svg.o circle.eg-dm')).fill === getComputedStyle(root).getPropertyValue('--bg').trim() || !!root.querySelector('.eg-legend svg.o circle.eg-dm[stroke-width]'),
        ring: [...root.querySelectorAll('.eg-m[data-l="inaccuracy"] circle.eg-dm')].every((c) => +c.getAttribute('stroke-width') > 0 && getComputedStyle(c).fill !== getComputedStyle(c).stroke),
        outline: [...root.querySelectorAll('.eg-m[data-l="inaccuracy"]')].every((m) => m.classList.contains('o')),
        colour: root.querySelector('.eg-m[data-l="blunder"]').style.getPropertyValue('--c'),
        bands: [...root.querySelectorAll('.eg-ph')].map((b) => b.querySelector('.eg-ph-name').textContent + ' ' + b.querySelector('.eg-ph-acc').textContent),
        bandAria: root.querySelector('.eg-ph-middlegame').getAttribute('aria-label'),
        bandRect: root.querySelectorAll('.eg-band').length, bounds: root.querySelectorAll('.eg-bound').length,
        pa: d.phaseAccuracy,
        strip: !!root.querySelector('.eg-accs, .eg-cap-acc, .eg-lg-tone'),
        tlines: [...root.querySelectorAll('.eg-data .eg-tline')].map((l) => l.classList[1] + (getComputedStyle(l).strokeDasharray !== 'none' ? '-' : '')).join(' '),
        tarea: root.querySelectorAll('.eg-data .eg-tarea').length, clips: root.querySelectorAll('.eg-tclip').length,
        flat: (() => {  // the long think is capped: the ordinary moves aren't flattened by it
          const ty = T.timeY(T.g.g, T.g.d.cap), base = ty(0), hs = d.times.map((ms) => base - ty(ms)).sort((a, b) => a - b);
          return hs[Math.floor(hs.length / 2)] / hs[hs.length - 1];
        })(),
        inBand: (() => {  // every time point is inside the time graph's row, under the eval graph
          const ty = T.timeY(T.g.g, T.g.d.cap), g = T.g.g;
          return d.times.every((ms) => ty(ms) >= g.timeTop && ty(ms) <= g.timeTop + g.timeH) && g.timeTop >= g.plotH;
        })(),
        tax: [...root.querySelectorAll('.eg-tax span')].map((s) => s.textContent).join(' '),
        tcap: root.querySelector('.eg-cap-time .eg-cap-w').textContent,
        tkey: root.querySelector('.eg-lg-time')?.textContent,
        bounds2: [...root.querySelectorAll('.eg-bound')].some((l) => +l.getAttribute('y2') >= T.g.g.timeTop + T.g.g.timeH - 1),
        // the divider: a gap of 0.75–1rem between the plot and the time graph, a hairline across gutter and chart in its middle,
        // nothing of the bands or the hover hairline inside the gap
        gapPx: (T.g.g.timeTop - T.g.g.plotH) / T.g.g.rem,
        divider: (() => {
          const dv = root.querySelector('.eg-div'), cs = getComputedStyle(dv), rd = dv.getBoundingClientRect(), rc = root.querySelector('.eg-chart').getBoundingClientRect(), ry = root.querySelector('.eg-yax').getBoundingClientRect();
          const g = T.g.g, mid = rc.top + (g.plotH + g.timeTop) / 2;
          return { shown: cs.display !== 'none' && parseFloat(cs.borderTopWidth) > 0, across: rd.left <= ry.left + 1 && rd.right >= rc.right - 1, centred: Math.abs(rd.top - mid) < 1.5 };
        })(),
        bandsClearGap: [...root.querySelectorAll('.eg-band, .eg-bound')].every((e) => {
          const g = T.g.g, y0 = +(e.getAttribute('y') ?? e.getAttribute('y1')), y1 = y0 + +(e.getAttribute('height') ?? (e.getAttribute('y2') - y0));
          return y1 <= g.plotH + 0.5 || y0 >= g.timeTop - 0.5;
        }),
        yax: [...root.querySelectorAll('.eg-yax span')].map((s) => s.textContent).join(' '),
        xax: [...root.querySelectorAll('.eg-xax span')].map((s) => s.textContent).join(' '),
        legend: root.querySelector('.eg-legend').textContent,
        aria: root.querySelector('.eg-chart').getAttribute('aria-label'),
        marks: root.querySelector('[data-eg-marks]').textContent,
        dd: root.querySelector('.eg-dd').textContent, tip: root.querySelector('.eg-dd').dataset.tip,
        notime: root.classList.contains('eg-notime'),
      };
    });
    const sameKeys = Object.keys(r.got).sort().join() === Object.keys(r.want).sort().join();
    ok(sameKeys && Object.keys(r.want).every((k) => r.got[k] === r.want[k]),
      `one mark per labelled move, by label (${JSON.stringify(r.got)})`);
    ok(r.runs === 1 && r.books.join(',') === '1,2,3,4,5,6,7,8', `Book: one violet run with a disc on each book move when there's room (${r.books})`);
    ok(!r.bestDrawn, 'Best, Excellent and Good are not drawn on the line');
    ok(r.dots && r.outline && r.ring && r.colour === 'var(--del)', 'every mark on the line is a round dot (Inaccuracy a ring, Blunder in --del)');
    ok(r.legendDots, 'the legend uses the same dots');
    ok(r.smalls === 0, 'nothing crowded in a 40-move game at 1400 px');
    const pr = (v) => (v == null ? '–' : String(Math.round(v)));
    ok(r.bands.length === 3 && r.bands[0] === `Opening ${pr(r.pa.white.opening)}${pr(r.pa.black.opening)}` && r.bands[2].startsWith('Endgame'),
      `three phase bands with both sides' accuracy (${r.bands.join(' | ')})`);
    ok(r.bandAria === `Middlegame: White ${pr(r.pa.white.middlegame)}, Black ${pr(r.pa.black.middlegame)}`, `a band says its accuracies in words (${r.bandAria})`);
    ok(r.bandRect === 2 && r.bounds === 4, 'the middlegame band is filled and two hairlines divide the phases, once in the plot and once in the time graph');
    ok(!r.strip, 'no per-move accuracy strip, and no tone key');
    ok(r.tlines === 'w b-' && r.tarea === 1 && r.inBand, `the time graph: White a solid line over a tint, Black a dashed one, under the eval graph (${r.tlines})`);
    ok(r.clips >= 1 && r.flat > 0.25, `the long think is capped with a ring, the rest not flattened (median/max ${r.flat.toFixed(2)})`);
    ok(/^(\d+[sm] ?){1,2}$/.test(r.tax) && r.tcap === 'Move time', `its own time axis and caption (${r.tcap}: ${r.tax})`);
    ok(r.tkey === 'Move timeWhiteBlack', `the legend keys its two lines (${r.tkey})`);
    ok(r.bounds2, 'the phase dividers run through the time graph too');
    ok(r.gapPx >= 0.7 && r.gapPx <= 1.05, `a gap between the eval graph and the time graph (${r.gapPx.toFixed(2)}rem)`);
    ok(r.divider.shown && r.divider.across && r.divider.centred, `a hairline divider across the gutter and the chart, in the middle of the gap (${JSON.stringify(r.divider)})`);
    ok(r.bandsClearGap, 'the bands and their boundaries stay out of the gap');
    ok(r.yax === '100 50 0', `the win % axis (${r.yax})`);
    const xs = r.xax.split(' ').map(Number);
    ok(xs.length >= 4 && xs.every((v, i) => v === xs[0] * (i + 1)), `move numbers under it, evenly (${r.xax})`);
    ok(/Book 8/.test(r.legend) && /Blunder 2/.test(r.legend) && !/Accuracy/.test(r.legend), `the legend names the marks with counts (${r.legend})`);
    ok(/^White's chances over 80 half-moves\. Accuracy: White \d+, Black \d+\.$/.test(r.aria), `the chart's aria-label sums it up (${r.aria})`);
    ok(/^Marked: Book 8, Brilliant 1/.test(r.marks), `the marks are their own sentence (${r.marks})`);
    ok(r.dd.includes('Win %') && r.tip === 'White\'s chances as win % or as the engine\'s eval', 'the axis dropdown, with its tooltip');
    ok(!r.notime, 'with clocks, the time band is there');
    await motionMode('expressive');
  }

  // ── 2. hovering, clicking, the card ──
  if (run('hover')) {
    await motionMode('off');
    await page.evaluate(() => T.mk('G40'));
    const p26 = await page.evaluate(() => T.at(46));
    await page.mouse.move(p26.x, p26.y + 30);
    await settled();
    let r = await page.evaluate(() => ({
      calls: JSON.stringify(T.calls), on: T.root().querySelector('.eg-card').classList.contains('on'),
      card: T.root().querySelector('.eg-card').innerText.replace(/\s+/g, ' '),
      act: T.act('hov'),
      hl: T.root().querySelector('.eg-hov').getAttribute('x1'), x: T.g.g.xs[46].toFixed(2),
      tdot: (() => { const c = T.root().querySelector('.eg-tdot-hov'); return getComputedStyle(c).display !== 'none' && c.getAttribute('cx') === T.g.g.xs[46].toFixed(2) && c.classList.contains('b'); })(),
    }));
    const p = await page.evaluate(() => T.DATA.G40.plies[45]);
    ok(r.calls === '[["hover",46]]', `hovering calls onHover(46) (${r.calls})`);
    ok(r.on && r.card.includes(`23… ${p.san}`) && r.card.includes('Blunder') && /\d+(\.\d)?% win chance lost/.test(r.card) && r.card.includes(`Best was ${p.best.san[0]}`) && /Took \d/.test(r.card) && r.card.includes('MIDDLEGAME') && r.card.includes('1:35'),
      `the card: move, label, eval, loss, best, time, phase (${r.card})`);
    ok(r.act.open && r.act.glyph === '??' && r.act.c === 'var(--del)' && r.act.radius === '16%' && r.act.scale === '1' && r.hl === r.x && r.tdot,
      `the hovered blunder's dot opens into the move list's square with its glyph (${JSON.stringify(r.act)}), a hairline, a dot on Black's time line`);
    // hovering the time graph is hovering the eval graph: the same ply, card and onHover
    const t40 = await page.evaluate(() => { const c = T.root().querySelector('.eg-chart').getBoundingClientRect(); return { x: c.left + T.g.g.xs[40], y: c.top + T.g.g.timeTop + T.g.g.timeH - 6 }; });
    await page.mouse.move(t40.x, t40.y);
    await settled();
    r = await page.evaluate(() => ({ last: JSON.stringify(T.calls.slice(-1)), card: T.root().querySelector('.eg-card').innerText }));
    ok(r.last === '[["hover",40]]' && r.card.includes('20…'), `hovering the time graph hovers that move (${r.last})`);
    r = await page.evaluate(() => !!T.root().querySelector('.eg-card .lab-mark.open'));
    ok(r, 'the card shows the opened square too');
    // a Best move: not on the line, but opened on the hovered ply; no "Best was"
    const kb = await page.evaluate(() => T.DATA.G40.plies.findIndex((p, i) => i > 30 && p.label === 'best') + 1);
    const pb = await page.evaluate((k) => T.at(k), kb);
    await page.mouse.move(pb.x, pb.y);
    await settled();
    r = await page.evaluate(() => ({ act: T.act('hov'), card: T.root().querySelector('.eg-card').innerText }));
    ok(r.act.open && r.act.glyph === '★' && r.act.c === 'var(--green)' && !r.card.includes('Best was') && r.card.includes('Best'), 'a hovered Best move opens into the green ★ square, and no "Best was"');
    await shotEl('hover-1400-light');
    await page.mouse.click(pb.x, pb.y);
    r = await page.evaluate(() => JSON.stringify(T.calls.slice(-1)));
    ok(r === `[["pick",${kb}]]`, `a click calls onPick (${r})`);
    await page.mouse.move(pb.x, 5);
    await settled();
    r = await page.evaluate(() => ({ last: JSON.stringify(T.calls.slice(-1)), on: T.root().querySelector('.eg-card').classList.contains('on') }));
    ok(r.last === '[["hover",null]]' && !r.on, 'leaving calls onHover(null) and hides the card');
    // an Inaccuracy opens into the outlined square
    const ki = await page.evaluate(() => T.DATA.G40.plies.findIndex((p) => p.label === 'inaccuracy') + 1);
    const pi = await page.evaluate((k) => T.at(k), ki);
    await page.mouse.move(pi.x, pi.y);
    await settled();
    r = await page.evaluate(() => T.act('hov'));
    ok(r.open && r.outline && r.glyph === '?!', 'a hovered Inaccuracy opens into the outlined ?! square');
    // the start position
    const p0 = await page.evaluate(() => T.at(0));
    await page.mouse.move(p0.x + 1, p0.y);
    r = await page.evaluate(() => ({ last: JSON.stringify(T.calls.slice(-1)), card: T.root().querySelector('.eg-card').innerText }));
    ok(r.last === '[["hover",0]]' && r.card.includes('Start position') && r.card.includes('+0.20'), `ply 0 is the start position (${r.card.replace(/\s+/g, ' ')})`);
    ok(await page.evaluate(() => T.act('hov').dot), 'the start (no label) is a plain ink dot');
    await page.mouse.move(p0.x, 5);
    await motionMode('expressive');
  }

  // ── 3. the cursor and the keyboard ──
  if (run('cursor')) {
    await motionMode('off');
    await page.evaluate(() => { T.mk('G40'); T.g.cursor(32); });
    let r = await page.evaluate(() => ({ x: T.root().querySelector('.eg-cur').getAttribute('x1'), want: T.g.g.xs[32].toFixed(2), glyph: T.act('cur').open && T.act('cur').glyph, shown: getComputedStyle(T.root().querySelector('.eg-cur')).display }));
    ok(r.x === r.want && r.glyph === '!!' && r.shown !== 'none', 'cursor(32): an ink hairline there, the Brilliant mark opened');
    await page.evaluate(() => T.g.cursor(null));
    r = await page.evaluate(() => getComputedStyle(T.root().querySelector('.eg-cur')).display);
    ok(r === 'none' && await page.evaluate(() => getComputedStyle(T.root().querySelector('.eg-tdot-cur')).display === 'none'), 'cursor(null) hides it (and its dot on the time graph)');
    await page.evaluate(() => T.g.cursor(500));
    r = await page.evaluate(() => T.g.cur);
    ok(r === 80, 'a cursor past the end is clamped to the last ply');
    // keyboard focus: the card describes the cursor, and follows it
    await page.keyboard.press('Shift');
    await page.evaluate(() => { T.g.cursor(22); T.root().querySelector('.eg-chart').focus(); });
    await settled();
    r = await page.evaluate(() => ({ on: T.root().querySelector('.eg-card').classList.contains('on'), text: T.root().querySelector('.eg-card').innerText }));
    ok(r.on && r.text.includes('Mistake'), 'focused from the keyboard, the card describes the cursor\'s move');
    await page.evaluate(() => T.g.cursor(23));
    r = await page.evaluate(() => T.root().querySelector('.eg-card').innerText);
    const s23 = await page.evaluate(() => T.DATA.G40.plies[22].san);
    ok(r.includes('12. ' + s23), 'and follows the cursor');
    await page.evaluate(() => T.root().querySelector('.eg-chart').blur());
    r = await page.evaluate(() => T.root().querySelector('.eg-card').classList.contains('on'));
    ok(!r, 'blurred, the card goes');
    await motionMode('expressive');
  }

  // ── 4. the axis: win % ↔ eval ──
  if (run('mode')) {
    await motionMode('expressive');
    await page.evaluate(() => T.mk('SHORT'));
    await settled();
    const before = await page.evaluate(() => T.root().querySelector('.eg-line').getAttribute('d'));
    const r0 = await page.evaluate(() => ({ notime: T.root().classList.contains('eg-notime'), bars: T.root().querySelectorAll('.eg-data .eg-tline').length, bands: T.root().querySelectorAll('.eg-ph').length, mode: T.g.mode(),
      div: getComputedStyle(T.root().querySelector('.eg-div')).display, gap: T.root().querySelector('.eg-chart').getBoundingClientRect().height - T.g.g.plotH }));
    ok(r0.notime && r0.bars === 0 && r0.bands === 1 && r0.mode === 'win', 'a short game: no time graph without clocks, one phase band');
    ok(r0.div === 'none' && Math.abs(r0.gap) < 1, `and no divider or gap then (${r0.div}, ${r0.gap.toFixed(1)}px)`);
    const w0 = await page.evaluate(() => T.root().querySelector('.eg-chart').getBoundingClientRect().width);
    await page.evaluate(() => T.g.mode('eval'));
    await page.waitForFunction((before) => !!T.g.raf && T.root().querySelector('.eg-line').getAttribute('d') !== before, before);
    const mid = await page.evaluate(() => ({ raf: !!T.g.raf, d: T.root().querySelector('.eg-line').getAttribute('d') }));
    ok(await page.evaluate((w0) => Math.abs(T.root().querySelector('.eg-chart').getBoundingClientRect().width - w0) < 0.5, w0), 'changing the axis doesn\'t move the chart (the dropdown keeps its width)');
    await settled();
    let r = await page.evaluate(() => ({
      d: T.root().querySelector('.eg-line').getAttribute('d'), yax: [...T.root().querySelectorAll('.eg-yax span')].map((s) => s.textContent).join(' '),
      dd: T.root().querySelector('.eg-dd').textContent, mode: T.g.mode(), calls: JSON.stringify(T.calls),
      mateY: T.g.ys[22], edge: T.g.g.mid - T.g.g.half, tenY: T.g.ys[16],
    }));
    ok(mid.raf && mid.d !== before && mid.d !== r.d, `the change of axis is animated (the line travels; raf ${mid.raf}, unchanged ${mid.d === before}, already final ${mid.d === r.d})`);
    ok(r.yax === '+10 +3 0 −3 −10' && r.dd.includes('Eval') && r.mode === 'eval', `eval mode: pawns on the axis (${r.yax})`);
    ok(r.calls === '[]', 'mode() from the view doesn\'t call onMode');
    ok(Math.abs(r.mateY - r.edge) < 0.5 && r.tenY > r.edge + 1, 'a mate sits at the edge, above +10');
    const pm = await page.evaluate(() => T.at(22));
    await page.mouse.move(pm.x, pm.y);
    r = await page.evaluate(() => T.root().querySelector('.eg-card').innerText);
    ok(r.includes('+M1'), `a mate score reads +M1 (${r.replace(/\s+/g, ' ')})`);
    const pe = await page.evaluate(() => T.at(23));
    await page.mouse.move(pe.x, pe.y);
    r = await page.evaluate(() => T.root().querySelector('.eg-card').innerText);
    ok(r.includes('#'), 'mate on the board reads #');
    await page.mouse.move(pe.x, 3);
    // the dropdown: the user's pick calls onMode
    await page.click('#gh .eg-dd');
    await page.click('.menu .mi:has-text("Win %")');
    await settled();
    r = await page.evaluate(() => ({ calls: JSON.stringify(T.calls.filter((c) => c[0] === 'mode')), mode: T.g.mode() }));
    ok(r.calls === '[["mode","win"]]' && r.mode === 'win', `picking Win % in the dropdown calls onMode("win") (${r.calls})`);
    await page.evaluate(() => T.g.mode('eval'));
    await settled();
    await shotEl('short-eval-1400-light');
  }

  // ── 5. 150 plies: a long book run and a crowded stretch ──
  if (run('crowd')) {
    await motionMode('off');
    await page.evaluate(() => T.mk('G150'));
    const roomy = await page.evaluate(() => T.marks().filter((m) => m.small).length);
    ok(roomy === 0, `at 1400 px the dots of 150 plies all fit (${roomy} shrunk)`);
    await page.evaluate(() => { document.getElementById('gh').style.width = '640px'; });  // a narrow graph: the crowded stretch crowds
    await page.waitForFunction(() => T.root().querySelector('.eg-chart').getBoundingClientRect().width < 700);
    const r = await page.evaluate(() => {
      const ms = T.marks(), big = ms.filter((m) => !m.small && m.l !== 'book');
      const chart = T.root().querySelector('.eg-chart').getBoundingClientRect();
      const ctr = [...T.root().querySelectorAll('.eg-marks .eg-m:not(.eg-small)')].map((el) => { const b = el.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, s: b.width }; });
      let worst = 1e9;
      for (let i = 0; i < ctr.length; i++) for (let j = i + 1; j < ctr.length; j++) worst = Math.min(worst, Math.hypot(ctr[i].x - ctr[j].x, ctr[i].y - ctr[j].y) / ((ctr[i].s + ctr[j].s) / 2));
      const labelled = T.DATA.G150.plies.filter((p) => p.label !== 'book' && T.DATA.G150.labels.includes(p.label)).length;
      return { books: ms.filter((m) => m.l === 'book').map((m) => m.k), smalls: ms.filter((m) => m.small).length, total: ms.filter((m) => m.l !== 'book').length, labelled, worst, blunderBig: big.filter((m) => m.l === 'blunder').length, blunders: ms.filter((m) => m.l === 'blunder').length, inside: ctr.every((c) => c.x >= chart.left - 1 && c.x <= chart.right + 1) };
    });
    ok(r.books.join(',') === '14', `a long book run at 150 plies: the run, and one disc where theory ends (${r.books})`);
    ok(r.total === r.labelled && r.smalls > 0, `every labelled move keeps a mark, crowded ones as dots (${r.smalls} of ${r.total})`);
    ok(r.worst > 0.6, `full marks never pile up (closest pair ${r.worst.toFixed(2)} × size)`);
    ok(r.blunderBig === r.blunders, 'blunders win the crowding: every one is a full mark');
    ok(r.inside, 'every mark is inside the chart');
    // a dot in the crowd opens when hovered
    const k = await page.evaluate(() => T.marks().find((m) => m.small).k);
    const p = await page.evaluate((k) => T.at(k), k);
    await page.mouse.move(p.x, p.y);
    const g = await page.evaluate(() => T.act('hov').open === true);
    ok(g, 'a crowded mark opens in full when hovered');
    await page.evaluate(() => T.g.cursor(100));
    await shotEl('150-crowd-640-light');
    await page.mouse.move(p.x, 3);
    await page.evaluate(() => { document.getElementById('gh').style.width = ''; });
    await page.waitForFunction(() => T.root().querySelector('.eg-chart').getBoundingClientRect().width > 1000);
    const p100 = await page.evaluate(() => T.at(99));
    await page.mouse.move(p100.x, p100.y);
    await shotEl('150-hover-1400-light');
    await page.mouse.move(p100.x, 3);
    await motionMode('expressive');
  }

  // ── 6. touch: drag to scrub, lift to pick ──
  if (run('touch')) {
    await motionMode('off');
    await page.evaluate(() => T.mk('G40'));
    const r = await page.evaluate(() => {
      const c = T.root().querySelector('.eg-chart');
      const ev = (type, k) => c.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: T.at(k).x, clientY: T.at(k).y }));
      ev('pointerdown', 5);
      const down = JSON.stringify(T.calls), cardOn = T.root().querySelector('.eg-card').classList.contains('on');
      ev('pointermove', 9); ev('pointermove', 14);
      ev('pointerup', 14);
      const up = JSON.stringify(T.calls), after = T.root().querySelector('.eg-card').classList.contains('on');
      T.calls = [];
      ev('pointerdown', 20); ev('pointercancel', 20);
      return { down, cardOn, up, after, cancel: JSON.stringify(T.calls), touchAction: getComputedStyle(c).touchAction };
    });
    ok(r.down === '[["hover",5]]' && r.cardOn, 'a finger down previews its move and shows the card');
    ok(r.up === '[["hover",5],["hover",9],["hover",14],["hover",null],["pick",14]]' && !r.after, `dragging scrubs, lifting picks (${r.up})`);
    ok(r.cancel === '[["hover",20],["hover",null]]', 'a scroll (pointercancel) lets go without picking');
    ok(r.touchAction === 'pan-y', 'the page still scrolls vertically over it (touch-action: pan-y)');
    await motionMode('expressive');
  }

  // ── 7. phases that never happen, missing accuracies, the empty state ──
  if (run('edge')) {
    await motionMode('off');
    await page.evaluate(() => T.mk('ENDG'));
    let r = await page.evaluate(() => ({
      bands: [...T.root().querySelectorAll('.eg-ph')].map((b) => b.querySelector('.eg-ph-name').textContent + ' ' + b.querySelector('.eg-ph-acc').textContent),
      aria: T.root().querySelector('.eg-ph-endgame').getAttribute('aria-label'),
      wl: T.root().querySelectorAll('.eg-data .eg-tline.w').length, bl: T.root().querySelectorAll('.eg-data .eg-tline.b').length,
    }));
    ok(r.bands.length === 2 && r.bands[1].startsWith('Endgame') && r.bands[1].endsWith('–'), `no middlegame: opening then endgame, a missing accuracy as – (${r.bands.join(' | ')})`);
    ok(r.aria.endsWith('Black no moves'), `and in words (${r.aria})`);
    ok(r.wl === 2 && r.bl === 1, `a missing time breaks that side's line (White ${r.wl} pieces, Black ${r.bl})`);
    await page.evaluate(() => T.g.set(null));
    r = await page.evaluate(() => ({ empty: T.root().classList.contains('eg-empty'), marks: T.root().querySelectorAll('.eg-m').length, aria: T.root().querySelector('.eg-chart').getAttribute('aria-label') }));
    ok(r.empty && r.marks === 0 && r.aria === 'No analysis yet', 'set(null): just the graph\'s place');
    await shotEl('empty-1400-light');
    await page.evaluate(() => T.g.set(T.DATA.G40));
    r = await page.evaluate(() => ({ empty: T.root().classList.contains('eg-empty'), marks: T.root().querySelectorAll('.eg-m').length }));
    ok(!r.empty && r.marks > 10, 'and drawn again from data');
    await motionMode('expressive');
  }

  // ── 8. motion: the draw-in ──
  if (run('motion')) {
    for (const m of ['expressive', 'calm', 'off']) {
      await motionMode(m);
      await page.evaluate(() => T.mk('G40'));
      const r = await page.evaluate(() => ({ n: T.root().getAnimations({ subtree: true }).length, clip: T.root().querySelector('.eg-data').getAnimations().length }));
      if (m === 'off') ok(r.n === 0, 'motion off: nothing animates');
      else ok(r.clip === 1 && r.n > 10, `${m}: the line sweeps in and the marks pop (${r.n} animations)`);
      if (m === 'expressive') {
        await page.evaluate(() => T.root().getAnimations({ subtree: true }).forEach((a) => { a.pause(); a.currentTime = 380; }));
        await shotEl('drawing-1400-light');
        await page.evaluate(() => T.root().getAnimations({ subtree: true }).forEach((a) => a.finish()));
      }
      await settled();
    }
    // the dot opens into the square with the move list's transition, and not at all with motion off
    for (const m of ['expressive', 'off']) {
      await motionMode(m);
      const n = await page.evaluate(() => { T.g.cursor(10); T.g.cursor(46); return T.root().querySelector('.eg-act-cur .lab-box').getAnimations().length; });
      ok(m === 'off' ? n === 0 : n > 0, `${m}: the active dot ${m === 'off' ? 'opens at once' : 'grows into its square'} (${n} transitions)`);
      await settled();
    }
    // a second set() doesn't draw in again
    await motionMode('expressive');
    await page.evaluate(() => T.g.set(T.DATA.G150));
    const n = await page.evaluate(() => T.root().querySelector('.eg-data').getAnimations().length);
    ok(n === 0, 'a later set() redraws without the sweep');
  }

  // ── 9. screenshots: both themes, 1400 / 900 / 390 ──
  if (run('looks')) {
    await motionMode('off');
    for (const [w, h] of [[1400, 900], [900, 900], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      for (const th of ['light', 'dark']) {
        await theme(th);
        await page.evaluate(() => { T.mk('G40'); T.g.cursor(44); });
        await settled();
        await shotEl(`${w}-${th}`);
        if (w === 1400) {
          await page.evaluate(() => T.g.mode('eval'));
          await shotEl(`eval-${w}-${th}`);
        }
        if (w !== 1400 || th === 'dark') {
          await page.evaluate(() => { T.mk('G150'); T.g.cursor(96); });
          const p = await page.evaluate(() => T.at(100));
          await page.mouse.move(p.x, p.y);
          await page.waitForFunction(() => document.querySelector('#gh .eg-card')?.classList.contains('on'));
          await shotEl(`150-${w}-${th}`);
          await page.mouse.move(p.x, 2);
        }
        const r = await page.evaluate(() => {
          const g = T.root(), sw = document.documentElement.scrollWidth;
          return { over: g.getBoundingClientRect().right > innerWidth + 0.5 || sw > innerWidth, legend: getComputedStyle(g.querySelector('.eg-legend')).display, time: getComputedStyle(g.querySelector('.eg-cap-time')).visibility, lines: g.querySelectorAll('.eg-data .eg-tline').length, key: getComputedStyle(g.querySelector('.eg-lg-time')).display, marksKey: getComputedStyle(g.querySelector('.eg-lg')).display };
        });
        ok(!r.over, `${w} px ${th}: no sideways overflow`);
        if (w === 390) ok(r.time === 'visible' && r.lines > 0 && r.key !== 'none' && r.marksKey === 'none', '390 px: the time graph stays (with its key), the marks\' legend goes');
      }
    }
    await theme('system');
    await page.setViewportSize({ width: 1400, height: 900 });
  }

  // ── 10. destroy ──
  {
    await motionMode('expressive');
    const r = await page.evaluate(async () => {
      T.mk('G40');
      T.g.mode('eval');  // mid-animation
      const root = T.root(), host = document.getElementById('gh');
      T.g.destroy();
      T.g.destroy();
      const anims = root.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length;
      const raf = T.g.raf;
      T.g = null;
      document.getElementById('T').style.width = '700px';  // a resize after destroy draws nothing
      await new Promise((r) => setTimeout(r, 200));  // a negative check: nothing may happen in this time
      return { gone: !root.isConnected && host.children.length === 0, anims, raf };
    });
    ok(r.gone && r.anims === 0 && r.raf === 0, 'destroy removes it, stops its animations and frames (and is safe twice)');
    await page.evaluate(() => document.getElementById('T').remove());
  }

  // ── 11. German: the words fit ──
  if (run('lang')) {
    const res = await page.request.patch(BASE + 'api/settings', { data: { lang: 'de' } });
    ok(res.ok(), 'settings: lang de');
    await page.reload();
    await page.waitForFunction(() => document.documentElement.lang === 'de');
    await motionMode('off');
    await page.evaluate(async (D) => {
      const wrap = document.createElement('div');
      wrap.id = 'T';
      wrap.style.cssText = 'position:fixed;inset:0;z-index:20;background:var(--bg);overflow:auto;padding:2rem var(--gutter)';
      wrap.innerHTML = '<div id="gh"></div>';
      document.body.appendChild(wrap);
      const { EvalGraph } = await import('/static/analysis/evalgraph.js');
      window.G = new EvalGraph(document.getElementById('gh'), {});
      window.G.set(D);
      window.G.cursor(31);
    }, G40);
    const r = await page.evaluate(() => ({ text: document.querySelector('#gh .eg').innerText, aria: document.querySelector('#gh .eg-chart').getAttribute('aria-label') }));
    ok(r.text.includes('MITTELSPIEL') || r.text.includes('Mittelspiel'), 'German: the phases');
    ok(r.aria.startsWith('Die Chancen von Weiß über 80 Halbzüge'), `German: the summary (${r.aria.slice(0, 60)}…)`);
    const p = await page.evaluate(() => { const c = document.querySelector('#gh .eg-chart').getBoundingClientRect(); return { x: c.left + G.g.xs[46], y: c.top + G.ys[46] }; });
    await page.mouse.move(p.x, p.y);
    await page.waitForFunction(() => document.querySelector('#gh .eg-card')?.classList.contains('on'));
    await shotEl('de-1400-light');
    const card = await page.evaluate(() => document.querySelector('#gh .eg-card').innerText);
    ok(card.includes('Patzer') && card.includes('Am besten war') && card.includes('Gewinnchance verloren'), `German: the card (${card.replace(/\s+/g, ' ')})`);
    await page.evaluate(() => { G.destroy(); document.getElementById('T').remove(); });
    await page.request.patch(BASE + 'api/settings', { data: { lang: 'en' } });
  }

  ok(errors.length === 0, 'no console errors' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  done();
})();
