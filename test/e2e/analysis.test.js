// Game analysis in Analyse (M4), against a real Stockfish at the quick preset. Run by run.js (which gives the server
// the dev Stockfish as its engine, 1 thread, 32 MB); or: node analysis.test.js <baseURL> (the suite does the same setup
// itself first, from ERICSCASTLE_STOCKFISH or the dev path). Covers: Analyse game (a) and its progress (the graph growing live), live in a
// second window too (whose place and variation survive the reload), the labels in the move list and the badge, the
// summary per side (accuracy, phases, ≈ perf, counts that jump), the eval graph (hover previews and lets go, a click
// jumps, the cursor follows, v and its memory), n / p and their ends, the better move on a slip (arrow in the label's
// colour, "Best was …", its line previewed by click and h, a move made from it), the export (d downloads, c copies),
// the one Game analysis section (its head, the graph, the summary, the export, in that order), the depth switch (the
// setting itself: Settings shows it, q goes round it, the Analyse button asks at it), Analyse remembering its place
// (another view and back, a reload, the free board's moves and variation, New analysis and z, a game deleted
// meanwhile), Explore other games from this position (w: app.go's address, in a variation, on the free board, the
// site), the keys in ? and the tooltips, Stop, Analyse now (a game waiting behind another starts at once, the other goes back in the line), the engine missing (409 → the install dialog → asked again), a stale
// analysis after a hand edit, motion off, and screenshots light, dark, 900 and 390 px. Views are reached by their
// address, not their tab keys. ONLY=… is not supported: the steps build on each other. Fails on any console error or
// unexpected failed request.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ok, done, wait, frames, still, until, launch, watch, request, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const OUT = __dirname + '/shots/';  // gitignored
const STOCKFISH = process.env.ERICSCASTLE_STOCKFISH || path.join(os.homedir(), '.cache/ericscastle-dev/stockfish/stockfish-linux-arm64-universal');

async function call(method, route, body) {
  const res = await request(BASE, route, { method, body });
  if (res.status >= 400) throw new Error(`${method} ${route}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

const GAME = 'li-AnAlYs01';     // 15 plies, a bishop thrown away (4. Bxf7+) and a queen (5... Qg5), clocks, 180+2
const CANCEL = 'li-QwErTy12';   // 20 plies, for Stop
const SHORT = 'li-zzzzYYYY';    // 8 plies, for the missing engine and the stale analysis
const SLIPS = ['inaccuracy', 'mistake', 'miss', 'blunder'];
const COLOUR = { inaccuracy: 'orange', mistake: 'orange', miss: 'pink', blunder: 'del' };
const WORD = { brilliant: 'Brilliant', great: 'Great', best: 'Best', excellent: 'Excellent', good: 'Good', book: 'Book', inaccuracy: 'Inaccuracy', mistake: 'Mistake', miss: 'Miss', blunder: 'Blunder' };

(async () => {
  // ── setup: the engine, the quick preset, no auto-analyse (the suite starts each analysis itself), the games ──
  await call('PATCH', 'api/settings', { engineThreads: 1, engineHash: 32, motion: 'expressive', theme: 'system', autoAnalyse: false, analysisPreset: 'quick' });
  await call('POST', 'api/engine/custom', { path: STOCKFISH });
  await call('DELETE', 'api/analysis/queue');
  for (const f of ['analysis-short.pgn', 'lichess-one.pgn']) await call('POST', 'api/games/import', { pgn: fs.readFileSync(__dirname + '/fixtures/' + f, 'utf8') });
  const game = await call('GET', 'api/games/' + GAME);
  ok(game.plies.length === 15 && !game.analysis, 'the fixture game is in the library, not analysed');

  const { browser, ctx, page } = await launch({ viewport: { width: 1360, height: 860 }, permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true });
  const errors = [];
  let expect409 = false, expect404 = false;  // the engine removed on purpose; a game deleted on purpose
  const watchPage = (page, name) => watch(page, {
    errors, name,
    expected: (status) => (expect409 && status === 409) || (expect404 && status === 404),
    // the socket and the download's blob end on purpose; an openings lookup still on its way when the suite reloads
    // the page is aborted by the browser (the Book tab takes a failed lookup as no answer)
    ignoreFailed: (url, text) => /\/ws$/.test(url) || url.startsWith('blob:') || (url.includes('/api/openings?') && text === 'net::ERR_ABORTED'),
  });
  watchPage(page, 'A');
  const shot = (name, p = page, full = false) => snap(p, OUT + name + '.png', { fullPage: full });

  // the board's placement as drawn (pieces by where they are on screen)
  const placement = (p = page) => p.evaluate(() => {
    const b = document.querySelector('.board'), r = b.getBoundingClientRect(), black = b.dataset.orientation === 'black';
    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    for (const pc of b.querySelectorAll('.pc:not(.out)')) {
      const pr = pc.getBoundingClientRect();
      const x = Math.round((pr.left - r.left) / (r.width / 8)), y = Math.round((pr.top - r.top) / (r.height / 8));
      const f = black ? 7 - x : x, rk = black ? y : 7 - y, code = pc.querySelector('use').getAttribute('href').split('#')[1];
      grid[7 - rk][f] = code[0] === 'w' ? code[1] : code[1].toLowerCase();
    }
    return grid.map((row) => { let s = '', e = 0; for (const c of row) { if (!c) { e++; continue; } if (e) { s += e; e = 0; } s += c; } return s + (e || ''); }).join('/');
  });
  const settled = async (p = page) => { await still(p); await frames(p); return placement(p); };
  const center = (sq, p = page) => p.evaluate((sq) => {
    const b = document.querySelector('.board'), r = b.getBoundingClientRect(), black = b.dataset.orientation === 'black';
    const f = sq.charCodeAt(0) - 97, rk = +sq[1] - 1, x = black ? 7 - f : f, y = black ? rk : 7 - rk;
    return { x: r.left + (x + 0.5) * r.width / 8, y: r.top + (y + 0.5) * r.height / 8 };
  }, sq);
  const click = async (sq, p = page) => { const c = await center(sq, p); await p.mouse.click(c.x, c.y); await frames(p); };
  const after = (fen, ucis, p = page) => p.evaluate(async ([fen, ucis]) => {
    const { Chess } = await import('/static/vendor/chess.js');
    const c = new Chess(fen);
    for (const u of ucis) c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    return c.fen().split(' ')[0];
  }, [fen, ucis]);
  const cur = (p = page) => p.evaluate(() => +(document.querySelector('.movelist .ml-m.cur')?.dataset.ply || 0));
  const toastText = (p = page) => p.evaluate(() => document.querySelector('.toast.on')?.textContent || '');
  const arrows = (p = page) => p.evaluate(() => [...document.querySelectorAll('.b-arrows .ar:not(.ar-preview):not(.ar-out)')].map((a) => a.getAttribute('class')));
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const fenAt = (g, k) => (k ? g.plies[k - 1].fen : g.start || START_FEN);

  // ── not analysed: the sentence and [ Analyse game ], an empty graph slot ──
  await page.goto(BASE + '#/analyse/' + GAME);
  await page.waitForSelector('.an-review .do[data-go="analyse"]');
  const depthOn = (p = page) => p.evaluate(() => [...document.querySelectorAll('.an-depth [aria-checked="true"]')].map((b) => b.textContent).join());
  ok(/Not analysed yet/.test(await page.textContent('.an-review')) && await depthOn() === 'Quick', 'not analysed: says so; the depth beside the button is the setting\'s (Quick)');
  ok(/· A$/.test(await page.getAttribute('.an-review .do[data-go="analyse"]', 'data-tip')), '[ Analyse game ]\'s tooltip names a');
  ok(!!(await page.$('.an-review .an-graph .eg.eg-empty')), 'the eval graph: a low empty place in the section');
  ok(!!(await page.$('.an-review [data-go="explore"]')) && /· W$/.test(await page.getAttribute('.an-review [data-go="explore"]', 'data-tip')) && !(await page.$('[data-go="download"]')),
    'not analysed: Explore other games (w) stands alone in the export\'s place');
  ok((await arrows()).length === 0, 'no better move without an analysis');
  await page.keyboard.press('n');
  await page.waitForFunction(() => /hasn't been analysed/.test(document.querySelector('.toast.on')?.textContent || ''));
  ok(/hasn't been analysed/.test(await toastText()), 'n before analysing: "This game hasn\'t been analysed yet."');

  // a second window on the same game, at ply 3 with a variation (3... d6)
  const pageB = await ctx.newPage();
  watchPage(pageB, 'B');
  await pageB.goto(BASE + '#/analyse/' + GAME);
  await pageB.waitForSelector('.an-review .do[data-go="analyse"]');
  for (let i = 0; i < 3; i++) await pageB.keyboard.press('ArrowRight');
  await pageB.waitForFunction(() => document.querySelector('.movelist .ml-m.cur')?.dataset.ply === '3');
  await click('d7', pageB); await click('d6', pageB);
  ok(await pageB.isVisible('[data-varrow]'), 'window B: exploring 3… d6');

  // ── a: analyse; the progress, here and in window B ──
  await page.bringToFront();
  await page.keyboard.press('a');
  const sawProgress = await page.waitForFunction(() => /Analysing… \d+ of 15 moves · Quick/.test(document.querySelector('[data-prog-t]')?.textContent || ''), null, { timeout: 30000 }).then(() => true, () => false);
  ok(sawProgress, 'a: "Analysing… n of 15 moves · Quick": ' + (await page.textContent('.an-review')).replace(/\s+/g, ' ').trim().slice(0, 80));
  ok(/· A$/.test(await page.getAttribute('[data-go="stop"]', 'data-tip').catch(() => '')), 'with [ Stop ] (a)');
  // the graph grows as it goes: live, with the … at its tip and no label marks, until the analysis is done
  const live = await page.waitForFunction(() => document.querySelector('.eg-live') && getComputedStyle(document.querySelector('.eg-more')).display !== 'none', null, { timeout: 30000 }).then(() => true, () => false);
  const liveMarks = await page.evaluate(() => document.querySelectorAll('.an-graph .eg-m').length);
  ok(live && liveMarks === 0, `the graph grows live with an animated … and no labels yet (${liveMarks} marks)`);
  await shot('analysis-progress');
  ok(await pageB.waitForSelector('.an-prog', { timeout: 10000 }).then(() => true, () => false), 'window B shows the progress too');
  const finished = await page.waitForSelector('.an-sum', { timeout: 120000 }).then(() => true, () => false);
  ok(finished, 'the analysis finishes and the summary shows');
  ok(await page.waitForFunction(() => !document.querySelector('.eg-live') && document.querySelectorAll('.an-graph .eg-m').length > 0, null, { timeout: 10000 }).then(() => true, () => false),
    'done: the graph is no longer live and its label marks are on the line');
  ok(await pageB.waitForSelector('.an-sum', { timeout: 10000 }).then(() => true, () => false), 'window B loads it too');
  ok(await pageB.isVisible('[data-varrow]') && /d6/.test(await pageB.textContent('.ml-var')) && (await pageB.evaluate(() => +document.querySelector('.ml-m.from')?.dataset.ply)) === 3,
    'window B keeps its place and its variation');
  await pageB.close();

  const g = await call('GET', 'api/games/' + GAME);
  const an = g.analysis;
  ok(!!an && an.plies.length === 15 && an.preset === 'quick', 'the server has the analysis (quick, 15 plies)');
  const labels = an.plies.map((p) => p.label);
  const slips = labels.map((l, i) => (SLIPS.includes(l) ? i + 1 : 0)).filter(Boolean);
  console.log('     labels: ' + labels.join(' ') + ' · slips at ' + slips.join(', '));
  ok(slips.includes(10), '5… Qg5 (the queen thrown away) is a slip: ' + labels[9]);

  // ── the labels: every move's mark in the list, the badge on the current move ──
  const marks = await page.$$eval('.an-moves .ml-m', (bs) => bs.map((b) => b.querySelector('.lab-mark')?.getAttribute('aria-label') || ''));
  ok(marks.length === 15 && marks.every((m, i) => m === WORD[labels[i]]), 'the move list: each move\'s label mark (' + marks.join(',') + ')');
  await page.keyboard.press('End');
  await page.waitForFunction((w) => document.querySelector('.an-board .b-badge .lab-mark')?.getAttribute('aria-label') === w, WORD[labels[14]]);
  ok(await page.getAttribute('.an-board .b-badge .lab-mark', 'aria-label') === WORD[labels[14]] && await page.getAttribute('.an-board .b-badge', 'data-sq') === g.plies[14].uci.slice(2, 4),
    'the board\'s badge: the last move\'s label on its square');
  ok(await page.evaluate(() => [...document.querySelectorAll('.lab-mark')].every((m) => !m.closest('svg'))), 'every mark is the shared dot (no shapes)');

  // ── the summary per side ──
  const sum = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.an-sum tbody tr')];
    return rows.map((r) => ({ cls: r.className, head: (r.querySelector('th > span:last-child') || r.querySelector('th')).textContent.trim(), cells: [...r.querySelectorAll('td')].map((c) => c.textContent.trim()) }));
  });
  const fmt1 = (v) => (v == null ? '–' : v.toFixed(1));
  const acc = sum.find((r) => r.cls === 'an-sum-acc');
  ok(acc && acc.cells[0] === fmt1(an.accuracy.white) && acc.cells[1] === fmt1(an.accuracy.black), `accuracy per side: ${acc?.cells.join(' / ')}`);
  const perf = sum.find((r) => r.cls === 'an-sum-perf');
  const perfText = (v) => (v == null ? '–' : '≈' + v);
  ok(perf && perf.cells[0] === perfText(an.perf.white) && perf.cells[1] === perfText(an.perf.black), `≈ perf as an estimate: ${perf?.cells.join(' / ')}`);
  const phases = sum.filter((r) => r.cls === 'an-sum-ph').map((r) => r.head.toLowerCase());
  const wantPhases = ['opening', 'middlegame', 'endgame'].filter((ph) => an.phaseAccuracy.white[ph] != null || an.phaseAccuracy.black[ph] != null);
  ok(phases.join() === wantPhases.join(), 'phase accuracy rows: ' + phases.join(', '));
  const labRows = sum.filter((r) => r.cls === 'an-sum-lab');
  const wantLab = Object.keys(WORD).filter((id) => an.counts.white[id] || an.counts.black[id]);
  ok(labRows.length === wantLab.length && labRows.every((r) => {
    const id = Object.keys(WORD).find((k) => WORD[k] === r.head);
    return id && +r.cells[0] === an.counts.white[id] && +r.cells[1] === an.counts.black[id];
  }), 'label counts per side: ' + labRows.map((r) => `${r.head} ${r.cells.join('/')}`).join(', '));
  ok(/Stockfish.*Quick/.test(await page.textContent('.an-r-by')), 'who and how deep: ' + (await page.textContent('.an-r-by')));
  // a count jumps to that side's next move with the label
  const blk = await page.$('.an-cnt[data-lab="' + labels[9] + '"][data-side="b"]');
  await page.keyboard.press('Home');
  await page.waitForFunction(() => +(document.querySelector('.movelist .ml-m.cur')?.dataset.ply || 0) === 0);
  await still(page);
  if (blk) await blk.click();
  await until(async () => { const c = await cur(); return c && labels[c - 1] === labels[9] && c % 2 === 0; });
  ok(labels[(await cur()) - 1] === labels[9] && (await cur()) % 2 === 0, `a count goes to that side's next ${labels[9]} (ply ${await cur()})`);

  // ── the graph: drawn, the time band, the cursor, hover previews and lets go, a click jumps ──
  ok(!!(await page.$('.an-graph .eg:not(.eg-empty):not(.eg-notime)')), 'the eval graph is drawn, with the move times');
  await page.keyboard.press('Home');
  await page.waitForFunction(() => +(document.querySelector('.movelist .ml-m.cur')?.dataset.ply || 0) === 0);
  await still(page);
  const startPlace = await placement();
  const chart = await page.$eval('.eg-chart', (c) => { const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await page.evaluate(() => document.querySelector('.an-graph').scrollIntoView({ block: 'center', behavior: 'instant' }));
  const chart2 = await page.$eval('.eg-chart', (c) => { const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const hx = chart2.x + chart2.w * 0.62, hy = chart2.y + chart2.h * 0.3;
  await page.mouse.move(hx, hy); await frames(page);
  await page.mouse.move(hx + 1, hy);
  await page.waitForSelector('.eg-card.on .eg-c-head b');
  const head = await page.evaluate(() => document.querySelector('.eg-card.on .eg-c-head b')?.textContent || '');
  const hm = /^(\d+)(\.|…) (\S+)$/.exec(head);
  const hk = hm ? (+hm[1] - 1) * 2 + (hm[2] === '.' ? 1 : 2) : 0;
  ok(hk > 0 && g.plies[hk - 1].san === hm[3], `hovering the graph shows a move's card: ${head}`);
  ok(/Took \d/.test(await page.textContent('.eg-card.on').catch(() => '')), 'the card has the move\'s time (from the clocks): ' + (await page.textContent('.eg-card.on').catch(() => '')).replace(/\s+/g, ' ').slice(0, 90));
  const peeked = await settled();
  ok(peeked === fenAt(g, hk).split(' ')[0] && (await cur()) === 0, 'hovering previews that position on the board; the cursor stays');
  await shot('analysis-hover');
  await page.mouse.move(5, 300);
  await until(async () => (await placement()) === startPlace);
  ok(await settled() === startPlace, 'leaving the graph puts the cursor\'s position back');
  await page.mouse.click(hx + 1, hy);
  await until(async () => (await cur()) === hk);
  ok((await cur()) === hk, `a click on the graph jumps there (ply ${await cur()})`);
  await page.mouse.move(5, 300); await frames(page);
  const curX = () => page.evaluate(() => { const l = document.querySelector('.eg-top .eg-cur'); return l && getComputedStyle(l).display !== 'none' ? l.getBoundingClientRect().left : null; });
  const x0 = await curX();
  await page.keyboard.press('ArrowRight');
  await until(async () => { const x = await curX(); return x != null && x > x0; });
  const x1 = await curX();
  ok(x0 != null && x1 != null && x1 > x0, `the graph's cursor follows the view (${x0 && x0.toFixed(0)} → ${x1 && x1.toFixed(0)})`);

  // v: Win % ↔ Eval, remembered
  const axis = () => page.textContent('.eg-dd .dd-v');
  ok(/Win/.test(await axis()), 'the axis starts on Win %');
  await page.keyboard.press('v');
  await page.waitForFunction(() => /Eval/.test(document.querySelector('.eg-dd .dd-v')?.textContent || ''));
  ok(/Eval/.test(await axis()) && (await page.evaluate(() => localStorage.getItem('ericscastle.analyse.axis'))) === 'eval', 'v: Eval, remembered');
  await page.reload(); await page.waitForSelector('.an-sum');
  ok(/Eval/.test(await axis()), 'after a reload: still Eval');
  await page.keyboard.press('v');
  await page.waitForFunction(() => /Win/.test(document.querySelector('.eg-dd .dd-v')?.textContent || ''));
  ok(/Win/.test(await axis()), 'v again: Win %');

  // ── n / p: every slip in order, and "no more" at both ends ──
  await page.keyboard.press('Home');
  await page.waitForFunction(() => +(document.querySelector('.movelist .ml-m.cur')?.dataset.ply || 0) === 0);
  const seen = [];
  for (let i = 0; i < slips.length; i++) { await page.keyboard.press('n'); await until(async () => (await cur()) === slips[i]); seen.push(await cur()); }
  ok(seen.join() === slips.join(), 'n visits every slip in order: ' + seen.join(', '));
  await page.keyboard.press('n');
  await page.waitForFunction(() => /No more slips/.test(document.querySelector('.toast.on')?.textContent || ''));
  ok(/No more slips/.test(await toastText()) && (await cur()) === slips.at(-1), 'n at the last: "No more slips after this move."');
  for (let i = slips.length - 2; i >= 0; i--) { await page.keyboard.press('p'); await until(async () => (await cur()) === slips[i]); }
  ok((await cur()) === slips[0], 'p goes back to the first');
  await page.keyboard.press('p');
  await page.waitForFunction(() => /No slips before/.test(document.querySelector('.toast.on')?.textContent || ''));
  ok(/No slips before/.test(await toastText()), 'p at the first: "No slips before this move."');

  // ── the better move on a slip: the arrow, the sentence, the line ──
  const k = 10, sp = an.plies[k - 1];
  await page.keyboard.press('Home');
  for (let i = 0; i < k; i++) await page.keyboard.press('ArrowRight');
  await page.waitForSelector('.b-arrows .ar-wave', { state: 'attached' });
  await still(page);
  ok(!(await page.$('[data-slip], .an-slip')), 'on 5… Qg5: no box under the move list (it made the page jump between moves)');
  ok(!!(await page.$('.ml-m.cur .lab-mark')), 'the label is on the move itself');
  const ar = await arrows();
  const want = `c-${COLOUR[sp.label]}`;
  ok(ar.some((c) => c.includes(want) && c.includes('ar-wave')), `the better move as a wavy arrow in the label's colour (${want}): ${ar.join(' | ')}`);
  ok(!ar.some((c) => c.includes('c-green')), 'no engine arrows (the engine is off)');
  const before = fenAt(g, k - 1);
  await page.keyboard.press('h');
  await until(async () => (await placement()) === (await after(before, sp.best.uci.slice(0, 1))).split(' ')[0] && await page.isVisible('[data-pvrow]'));
  ok(await settled() === await after(before, sp.best.uci.slice(0, 1)) && await page.isVisible('[data-pvrow]') && /better line/.test(await page.textContent('[data-pvrow]')),
    'h previews the better line, from the position before the slip');
  ok((await arrows()).length === 0, 'no arrows during the preview');
  if (sp.best.uci[1]) {
    await page.keyboard.press('ArrowRight');
    await until(async () => (await placement()) === (await after(before, sp.best.uci.slice(0, 2))).split(' ')[0]);
    ok(await settled() === await after(before, sp.best.uci.slice(0, 2)), '→ walks the line on');
    await page.keyboard.press('ArrowLeft');
    await until(async () => (await placement()) === (await after(before, sp.best.uci.slice(0, 1))).split(' ')[0]);
    ok(await settled() === await after(before, sp.best.uci.slice(0, 1)), '← walks the line back');
  }
  await page.keyboard.press('Escape');
  await until(async () => (await placement()) === g.plies[k - 1].fen.split(' ')[0] && await page.isHidden('[data-pvrow]'));
  ok(await settled() === g.plies[k - 1].fen.split(' ')[0] && await page.isHidden('[data-pvrow]'), 'Esc: back to the game');
  await page.keyboard.press('h');
  await until(async () => (await placement()) === (await after(before, sp.best.uci.slice(0, 1))).split(' ')[0]);
  ok(await settled() === await after(before, sp.best.uci.slice(0, 1)), 'h previews the better move');
  await shot('analysis-best-preview');
  // a move made from the preview explores from before the slip
  const reply = sp.best.uci[1];
  if (reply) {
    await click(reply.slice(0, 2)); await click(reply.slice(2, 4));
    await page.waitForFunction((s) => (document.querySelector('.ml-var')?.textContent || '').includes(s), sp.best.san[1]);
    const v = (await page.textContent('.ml-var').catch(() => '')).replace(/\s+/g, ' ');
    ok(v.includes(sp.best.san[0]) && v.includes(sp.best.san[1]) && (await page.evaluate(() => +document.querySelector('.ml-m.from')?.dataset.ply)) === k - 1,
      `a move from the preview: a variation from before the slip (${v.trim()})`);
    ok(!(await arrows()).some((c) => c.includes(want)), 'in the variation: no better move');
    await page.keyboard.press('Backspace'); await frames(page);
  }
  await page.keyboard.press('Home');
  for (let i = 0; i < k; i++) await page.keyboard.press('ArrowRight');
  await page.waitForSelector('.b-arrows .ar-wave', { state: 'attached' });
  await still(page);
  await shot('analysis-light');
  // the section: one, across the page under the board and the side; its head (the heading, the depth, the button) over
  // the graph, the summary, then the export; nothing else is called Eval graph any more
  const place = await page.evaluate(() => {
    const r = (q) => document.querySelector(q).getBoundingClientRect();
    const sec = r('.an-review'), head = r('.an-r-head'), dep = r('.an-depth'), go = r('.an-r-go'), g = r('.an-graph'), sum = r('.an-sums'), out = r('.an-r-foot'), c = r('.an-ctl'), side = r('.an-side'), info = r('.an-info');
    const heads = [...document.querySelectorAll('.an-h')].map((h) => h.textContent.trim());
    return { under: sec.top >= Math.max(c.bottom, side.bottom) - 1, wide: sec.width > side.width && Math.abs(sec.width - info.width) < 2,
      head: Math.abs(dep.top - go.top) < 8 && go.left > dep.right && dep.bottom <= g.top, inside: [g, sum, out].every((x) => x.top >= sec.top && x.bottom <= sec.bottom + 1),
      order: head.bottom <= g.top && g.bottom <= sum.top && sum.bottom <= out.top && sec.bottom < info.top,
      one: document.querySelectorAll('.an-review').length === 1 && !!document.querySelector('.an-review [data-r-go] [data-go="analyse"]'), heads };
  });
  ok(place.under && place.wide && place.head && place.inside && place.order && place.one, `one Game analysis section under the board: its head (depth, then the button) over the graph, the summary and the export (${JSON.stringify(place)})`);
  ok(['Moves', 'Game analysis', 'Game information'].every((h) => place.heads.includes(h)) && !place.heads.includes('Eval graph'), `every section has its heading, the graph none of its own: ${place.heads.join(' · ')}`);
  const out = await page.$$eval('.an-r-foot .an-out .bk', (bs) => bs.map((b) => b.dataset.go));
  ok(out.join() === 'download,copy,explore', 'the export and Explore together: ' + out.join(', '));
  // the engine on: its green arrows join the better move's
  await page.keyboard.press('e');
  await page.waitForFunction(() => document.querySelectorAll('.b-arrows .ar.c-green:not(.ar-out)').length > 0, null, { timeout: 15000 }).catch(() => {});
  const both = await arrows();
  ok(both.some((c) => c.includes('c-green')) && both.some((c) => c.includes(want)), 'with the engine on: its green arrows and the better move\'s');
  await page.keyboard.press('x');
  await until(async () => (await arrows()).some((c) => c.includes(want)));
  ok((await arrows()).some((c) => c.includes(want)), 'x leaves the better move\'s arrow (it hides only yours)');
  await page.keyboard.press('x');
  await page.keyboard.press('e');
  await page.waitForFunction(() => !document.querySelector('.b-arrows .ar.c-green:not(.ar-out)'));

  // ── export: d downloads, c copies ──
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.keyboard.press('d')]);
  const pgn = fs.readFileSync(await dl.path(), 'utf8');
  ok(dl.suggestedFilename() === GAME + '.pgn' && /\[Annotator "Eric's Castle, Stockfish/.test(pgn) && /\[%eval /.test(pgn), `d downloads ${dl.suggestedFilename()}: annotated`);
  await page.keyboard.press('c');
  await page.waitForFunction(() => /copied/.test(document.querySelector('.toast.on')?.textContent || ''));
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  ok(/copied/.test(await toastText()) && clip === pgn, 'c copies the same annotated PGN, and says so');
  ok(/· D$/.test(await page.getAttribute('[data-go="download"]', 'data-tip')) && /· C$/.test(await page.getAttribute('[data-go="copy"]', 'data-tip')), 'the export\'s tooltips name d and c');

  // ── the depth: the analysisPreset setting itself, shown beside the button ──
  const preset = async () => (await call('GET', 'api/settings')).analysisPreset;
  ok(/· Q$/.test(await page.getAttribute('.an-dep[data-preset="deep"]', 'data-tip')) && (await page.textContent('.an-dep[data-preset="deep"]')) === 'Extensive',
    'the depths are Quick, Standard and Extensive, their tooltips naming q');
  await page.click('.an-dep[data-preset="standard"]');
  await page.waitForFunction(() => document.querySelector('.an-depth [aria-checked="true"]')?.textContent === 'Standard');
  await until(async () => (await preset()) === 'standard');
  ok(await depthOn() === 'Standard' && await preset() === 'standard', 'a click on Standard: shown at once and saved as the setting');
  ok(/Analyse again/.test(await page.textContent('[data-r-go]')) && !(await page.$('[data-again]')), 'analysed: [ Analyse again ] at the depth beside it, no ⌄ menu');
  await page.keyboard.press('Home');
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  await frames(page);

  // ── leaving Analyse and coming back: the same game at the same move; Settings shows the depth ──
  await page.goto(BASE + '#/settings');
  await page.waitForSelector('#set-depth');
  ok(/Standard/.test(await page.textContent('#set-depth')), 'Settings shows the depth chosen in Analyse (Standard)');
  await page.goto(BASE + '#/analyse');
  await page.waitForSelector('.an-sum');
  await page.waitForFunction(() => +(document.querySelector('.movelist .ml-m.cur')?.dataset.ply || 0) === 6);
  ok(await page.evaluate(() => location.hash) === '#/analyse/' + GAME && (await cur()) === 6, `#/analyse comes back to the game at its move, and names it in the address (${await page.evaluate(() => location.hash)}, ply ${await cur()})`);
  ok(await depthOn() === 'Standard', 'and the depth is still Standard');
  await page.keyboard.press('q');
  await page.waitForFunction(() => document.querySelector('.an-depth [aria-checked="true"]')?.textContent === 'Extensive');
  await until(async () => (await preset()) === 'deep');
  ok(await depthOn() === 'Extensive' && await preset() === 'deep' && /Analysis depth: Extensive/.test(await toastText()), 'q: Extensive (saved as deep), and says so');
  await page.keyboard.press('q');
  await page.waitForFunction(() => document.querySelector('.an-depth [aria-checked="true"]')?.textContent === 'Quick');
  await until(async () => (await preset()) === 'quick');
  ok(await depthOn() === 'Quick' && await preset() === 'quick', 'q again: round to Quick');
  // a variation is kept too (4. d3 instead of 4. Bxf7+), and a reload comes back to it
  await click('d2'); await click('d3');
  await page.waitForSelector('[data-varrow]', { state: 'visible' });
  await page.goto(BASE + '#/library');
  await page.waitForSelector('.lib-table, .lib-empty, .empty-big');
  await page.goto(BASE + '#/analyse');
  await page.waitForSelector('.an-sum');
  const varNow = async () => ({ on: await page.isVisible('[data-varrow]'), text: (await page.textContent('.ml-var').catch(() => '')).replace(/\s+/g, ' ').trim(), from: await page.evaluate(() => +document.querySelector('.ml-m.from')?.dataset.ply) });
  await until(async () => { const x = await varNow(); return x.on && /d3/.test(x.text); });
  let v = await varNow();
  ok(v.on && /d3/.test(v.text) && v.from === 6 && await settled() === await after(fenAt(g, 6), ['d2d3']), `back from the library: the variation explored, its move on the board (${v.text})`);
  await page.reload();
  await page.waitForSelector('.an-sum');
  await until(async () => { const x = await varNow(); return x.on && /d3/.test(x.text); });
  v = await varNow();
  ok(v.on && /d3/.test(v.text) && v.from === 6, 'a reload comes back to it too');
  // the library opening a game opens it afresh
  await page.goto(BASE + '#/library');
  await page.waitForSelector('.lib-table, .lib-empty, .empty-big');
  await page.goto(BASE + '#/analyse/' + GAME);
  await page.waitForSelector('.an-sum');
  await page.waitForFunction(() => +(document.querySelector('.movelist .ml-m.cur')?.dataset.ply || 0) === 0);
  await page.waitForSelector('[data-varrow]', { state: 'hidden' });
  ok((await cur()) === 0 && await page.isHidden('[data-varrow]'), 'the game\'s own address from elsewhere opens it at the start, as before');

  // ── Explore other games from this position: the Explorer's address (what it does there is the Explorer's suite's) ──
  const spyGo = (p = page) => p.evaluate(async () => {
    const { app } = await import('/static/state.js');
    window.__went = [];
    if (!app.go.spied) { const real = app.go; app.go = (...a) => (a[0] === 'explorer' ? window.__went.push(a) : real(...a)); app.go.spied = true; }
  });
  const went = (p = page) => p.evaluate(() => window.__went.slice());
  await spyGo();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => +(document.querySelector('.movelist .ml-m.cur')?.dataset.ply || 0) === 4);
  await page.keyboard.press('w');
  await until(async () => (await went()).length === 1);
  let w = await went();
  ok(w.length === 1 && w[0].slice(0, 3).join() === 'explorer,position,-' && w[0][3] === fenAt(g, 4), `w: app.go("explorer", "position", "-", the position after 4 plies) for an imported game (${JSON.stringify(w[0])})`);
  await click('d2'); await click('d3');  // 3. d3 instead of 3. Bc4: a variation
  await page.waitForSelector('[data-varrow]', { state: 'visible' });
  await page.click('.an-review [data-go="explore"]');
  await until(async () => (await went()).length === 2);
  w = await went();
  ok(w.length === 2 && w[1][3].split(' ')[0] === await after(fenAt(g, 4), ['d2d3']) && w[1][3].split(' ')[1] === 'b', 'the button, in a variation: the variation\'s position');
  // a game synced from Lichess (its source, here put in the game's answer) goes to Lichess's games
  await page.route('**/api/games/' + SHORT, async (route) => {
    const res = await route.fetch(), j = await res.json();
    j.row = { ...j.row, source: 'lichess' };
    await route.fulfill({ response: res, json: j });
  });
  await page.goto(BASE + '#/analyse/' + SHORT);
  await page.waitForSelector('.an-review [data-go="explore"]');
  await spyGo();
  await page.keyboard.press('w');
  await until(async () => (await went()).length === 1);
  w = await went();
  ok(w[0]?.[2] === 'lichess' && w[0][3] === START_FEN, 'a Lichess game: the site is lichess');
  await page.unroute('**/api/games/' + SHORT);

  // ── New analysis: the free board at the start, nothing kept; its moves and variation kept in their turn ──
  ok(/· Z$/.test(await page.getAttribute('.an-side .an-new-row .an-new.do', 'data-tip')), '[ New analysis ]: an outlined button above Moves, its tooltip naming z');
  ok(await page.evaluate(() => { const b = document.querySelector('.an-new').getBoundingClientRect(), h = document.querySelector('.an-h-moves').getBoundingClientRect(); return b.bottom <= h.top + 1 && Math.abs(b.right - h.right) < 2; }), '[ New analysis ]: top right, above the Moves heading');
  ok(await page.evaluate(() => !document.getElementById('top-mid').children.length), 'the top bar\'s middle stays empty');
  await page.click('.an-new');
  await page.waitForSelector('.an-side .an-info [data-go="explore"]');
  ok(await page.evaluate(() => location.hash) === '#/analyse' && (await page.$$('.an-moves .ml-m')).length === 0 && !(await page.$('.an-review')) && await settled() === START_FEN.split(' ')[0],
    'New analysis: #/analyse, the free board at the start, no game analysis');
  await page.goBack();
  await page.waitForSelector('.an-review');
  ok(await page.evaluate(() => location.hash) === '#/analyse/' + SHORT, 'Back: the game left');
  await page.keyboard.press('z');  // (Forward would be #/analyse: the game shown last, as the tab is)
  await page.waitForSelector('.an-side .an-info [data-go="explore"]');
  await click('e2'); await click('e4'); await click('e7'); await click('e5'); await click('g1'); await click('f3');
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => +(document.querySelector('.movelist .ml-m.cur')?.dataset.ply || 0) === 1);
  await click('c7'); await click('c5');
  await page.waitForSelector('[data-varrow]', { state: 'visible' });
  await spyGo();
  await page.keyboard.press('w');
  await until(async () => (await went()).length === 1);
  w = await went();
  ok(w[0]?.[2] === '-' && w[0][3].split(' ')[0] === await after(START_FEN, ['e2e4', 'c7c5']), 'the free board: Explore from its position, site "-"');
  await page.goto(BASE + '#/play');
  await page.waitForSelector('.board');
  await page.goto(BASE + '#/analyse');
  await page.waitForSelector('.an-side .an-info');
  await page.waitForSelector('.an-moves .ml-m');
  const freeNow = () => page.evaluate(() => ({ main: [...document.querySelectorAll('.an-moves .ml-m')].map((m) => m.textContent.trim()).join(' '), v: document.querySelector('.ml-var')?.textContent.replace(/\s+/g, ' ').trim(), hash: location.hash }));
  let f = await freeNow();
  ok(f.main.split(/\s+/).join(' ') === 'e4 e5 Nf3', `back from Play: the free board's moves (${f.main}) and its variation (${f.v})`);
  ok(/c5/.test(f.v || '') && f.hash === '#/analyse' && await settled() === await after(START_FEN, ['e2e4', 'c7c5']), 'the variation\'s move on the board, the address #/analyse');
  await page.keyboard.press('z');
  await page.waitForFunction(() => !document.querySelector('.an-moves .ml-m'));
  await until(async () => (await placement()) === START_FEN.split(' ')[0]);
  f = await freeNow();
  ok(!f.main && !f.v && await settled() === START_FEN.split(' ')[0], 'z: a new analysis, nothing kept');
  // a game kept, then deleted elsewhere: #/analyse is the free board, not a message
  const GONE = 'li-abcdEFGH';
  await page.goto(BASE + '#/analyse/' + GONE);
  await page.waitForSelector('.an-review');
  await page.goto(BASE + '#/library');
  await page.waitForSelector('.lib-table, .lib-empty, .empty-big');
  await call('DELETE', 'api/games/' + GONE);
  expect404 = true;
  await page.goto(BASE + '#/analyse');
  await page.waitForSelector('.an-side .an-info [data-go="explore"]');
  ok(await page.evaluate(() => location.hash) === '#/analyse' && !(await page.$('.empty-big')), 'a kept game deleted meanwhile: the free board');
  expect404 = false;

  // back to the analysed game, on the slip, for the keys and the screenshots
  await page.goto(BASE + '#/analyse/' + GAME);
  await page.waitForSelector('.an-sum');
  for (let i = 0; i < k; i++) await page.keyboard.press('ArrowRight');
  await page.waitForSelector('.b-arrows .ar-wave', { state: 'attached' });
  await still(page);

  // ── the keys in ? ──
  await page.keyboard.press('?');
  await page.waitForSelector('dialog[open].keys');
  const keys = await page.textContent('dialog[open].keys');
  for (const words of ['Analyse the game', 'The analysis depth', 'New analysis', 'Explore other games', 'Next slip', 'Previous slip', 'Win % or Eval', 'Download the annotated PGN', 'Copy the annotated PGN', 'better line', 'board editor']) ok(keys.includes(words), `? lists: ${words}`);
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });

  // ── screenshots: the section alone (light, dark, 900, 390), the page dark, 900, 390 ──
  const secShot = (name) => page.locator('.an-review').screenshot({ path: OUT + name + '.png' });
  await secShot('analysis-section-light');
  await page.emulateMedia({ colorScheme: 'dark' }); await still(page);
  await secShot('analysis-section-dark');
  await shot('analysis-dark');
  await shot('analysis-dark-full', page, true);
  await page.setViewportSize({ width: 900, height: 900 }); await frames(page);
  await shot('analysis-900-dark', page, true);
  await secShot('analysis-section-900-dark');
  ok(await page.evaluate(() => { const y = (s) => document.querySelector(s).getBoundingClientRect().top; return y('.an-ctl') < y('.an-moves') && y('.an-moves') < y('.an-review') && y('.an-review') < y('.an-graph') && y('.an-graph') < y('.an-sums'); }), '900 px: the board, the moves, then Game analysis: its head, the graph, the summary');
  await page.emulateMedia({ colorScheme: 'light' }); await still(page);
  await secShot('analysis-section-900-light');
  await page.setViewportSize({ width: 390, height: 844 }); await frames(page);
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390), '390 px: no sideways scroll');
  const order = await page.evaluate(() => {
    const r = (s) => document.querySelector(s).getBoundingClientRect(), y = (s) => r(s).top;
    return y('.an-board') < y('.an-ctl') && y('.an-ctl') < y('.an-moves') && y('.an-moves') < y('.an-review') && y('.an-review') < y('.an-graph') && y('.an-graph') < y('.an-sums') && y('.an-sums') < y('.an-info')
      && Math.abs(r('.an-depth').top - r('.an-r-go').top) < 8 && r('.an-r-go').right <= r('.an-review').right + 1;
  });
  ok(order, '390 px: the board, the moves, Game analysis (the depth and the button on one row), the game information');
  await secShot('analysis-section-390-light');
  await shot('analysis-390-light', page, true);
  await page.emulateMedia({ colorScheme: 'dark' }); await still(page);
  await secShot('analysis-section-390-dark');
  await shot('analysis-390-dark', page, true);
  await page.emulateMedia({ colorScheme: 'light' }); await still(page);
  await page.setViewportSize({ width: 1360, height: 860 }); await frames(page);

  // ── Stop: a game queued and running at the depth shown (Standard), stopped from the view ──
  await page.goto(BASE + '#/analyse/' + CANCEL);
  await page.waitForSelector('.an-review .do[data-go="analyse"]');
  await page.click('.an-dep[data-preset="standard"]');
  await page.waitForFunction(() => document.querySelector('.an-depth [aria-checked="true"]')?.textContent === 'Standard');
  const [asked] = await Promise.all([page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/games/' + CANCEL + '/analyse')), page.click('.an-review .do[data-go="analyse"]')]);
  ok(asked.postDataJSON()?.preset === 'standard', 'Analyse game asks at the depth shown: ' + asked.postData());
  await page.waitForSelector('[data-go="stop"]', { timeout: 10000 });
  ok(/· A$/.test(await page.getAttribute('[data-r-go] [data-go="stop"]', 'data-tip')) && !(await page.$('[data-r-go] [data-go="analyse"]')), 'meanwhile the head\'s button is [ Stop ] (a)');
  await page.waitForFunction(() => /· Standard/.test(document.querySelector('[data-prog-t]')?.textContent || ''), null, { timeout: 15000 }).catch(() => {});
  ok(/· Standard/.test(await page.textContent('[data-prog-t]').catch(() => '')), 'its progress says Standard: ' + (await page.textContent('[data-prog-t]').catch(() => '')));
  await page.click('[data-go="stop"]');
  await page.waitForSelector('.an-review .do[data-go="analyse"]', { timeout: 10000 }).catch(() => {});
  const q = await until(async () => { const x = await call('GET', 'api/analysis/queue'); return !x.running && !x.queued.length ? x : null; });
  ok(/Analysis stopped/.test(await toastText()) && q && !(await page.$('.an-prog')), '[ Stop ]: nothing runs, "Analysis stopped.", [ Analyse game ] again');
  ok(!(await call('GET', 'api/games/' + CANCEL)).analysis, 'and nothing was saved');
  await page.click('.an-dep[data-preset="quick"]');
  await until(async () => (await preset()) === 'quick');
  ok(await preset() === 'quick', 'back to Quick');

  // ── Analyse now: a game waiting behind another shows it; pressing it starts this one and puts the other back ──
  // GAME runs (Extensive, so it takes a while) and CANCEL waits behind it (queued in bulk, as Analyse all selected does)
  await call('POST', 'api/games/' + GAME + '/analyse', { preset: 'deep' });
  await until(async () => (await call('GET', 'api/analysis/queue')).running?.id === GAME);
  await call('POST', 'api/analyse-all', { ids: [CANCEL], preset: 'quick' });
  await page.goto(BASE + '#/analyse/' + CANCEL);
  await page.waitForSelector('[data-r-go] [data-go="now"]', { timeout: 10000 });
  ok(/Waiting for 1 other game/.test(await page.textContent('.an-prog')) && !(await page.$('[data-r-go] [data-go="analyse"]')), 'a game waiting behind another: "Waiting for 1 other game", no Analyse game button');
  const nowTip = await page.getAttribute('[data-r-go] [data-go="now"]', 'data-tip');
  ok(/^Analyse this game now: the game being analysed goes back to the queue, next in line, and starts over later$/.test(nowTip) && /^Analyse now$/.test((await page.textContent('[data-r-go] [data-go="now"]')).trim()), '[ Analyse now ] beside [ Stop ], its tip says what happens to the other game: ' + nowTip);
  ok(await page.getAttribute('[data-r-go] [data-go="now"]', 'class') === 'do go' && !!(await page.$('[data-r-go] [data-go="stop"]')), '[ Analyse now ] is a green action; [ Stop ] stays');
  await shot('analysis-now');
  await page.click('.an-dep[data-preset="deep"]');
  await page.waitForFunction(() => document.querySelector('.an-depth [aria-checked="true"]')?.textContent === 'Extensive');
  const [nowAsked] = await Promise.all([page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/games/' + CANCEL + '/analyse')), page.click('[data-r-go] [data-go="now"]')]);
  ok(nowAsked.postDataJSON()?.preset === 'deep', 'Analyse now asks at the depth shown: ' + nowAsked.postData());
  const swapped = await until(async () => { const x = await call('GET', 'api/analysis/queue'); return x.running?.id === CANCEL && x.queued[0] === GAME ? x : null; }, 15000);
  ok(!!swapped && swapped.left === 2, 'the queue: CANCEL runs now, GAME is back right behind it: ' + JSON.stringify(swapped));
  await page.waitForFunction(() => /Extensive/.test(document.querySelector('[data-prog-t]')?.textContent || '') && !document.querySelector('[data-go="now"]'), null, { timeout: 15000 }).catch(() => {});
  ok(!(await page.$('[data-go="now"]')) && /half-moves|of \d+/.test(await page.textContent('[data-prog-t]').catch(() => '')), 'its page shows it running; [ Analyse now ] is gone: ' + (await page.textContent('[data-prog-t]').catch(() => '')));
  // the game put back waits (not stopped): its page says so and has [ Analyse now ] too
  await page.goto(BASE + '#/analyse/' + GAME);
  await page.waitForSelector('[data-r-go] [data-go="now"]', { timeout: 10000 });
  ok(/Waiting for 1 other game/.test(await page.textContent('.an-prog')), 'the game that was put back: "Waiting for 1 other game"');
  await call('DELETE', 'api/analysis/queue');
  await until(async () => { const x = await call('GET', 'api/analysis/queue'); return !x.running && !x.queued.length; });
  await page.waitForSelector('.an-review .do[data-go="analyse"]', { timeout: 10000 });
  ok(!!(await call('GET', 'api/games/' + GAME)).analysis && !(await call('GET', 'api/games/' + CANCEL)).analysis, 'and nothing was saved over (GAME keeps its analysis, CANCEL has none)');
  await page.goto(BASE + '#/analyse/' + CANCEL);
  await page.waitForSelector('.an-review .do[data-go="analyse"]');
  await page.click('.an-dep[data-preset="quick"]');
  await until(async () => (await preset()) === 'quick');

  // ── the engine missing: a → 409 → the install dialog; the engine back → asked again by itself ──
  await page.goto(BASE + '#/analyse/' + SHORT);
  await page.waitForSelector('.an-review .do[data-go="analyse"]');
  await call('DELETE', 'api/engine/custom');
  await frames(page);
  expect409 = true;
  await page.keyboard.press('a');
  const dlg = await page.waitForSelector('dialog[open] .eng-dlg', { timeout: 8000 }).then(() => true, () => false);
  ok(dlg, 'a without an engine: the install dialog');
  await shot('analysis-missing');
  await call('POST', 'api/engine/custom', { path: STOCKFISH });
  ok(await page.waitForSelector('dialog[open]', { state: 'detached', timeout: 8000 }).then(() => true, () => false), 'the engine back: the dialog closes');
  ok(await page.waitForSelector('.an-sum', { timeout: 60000 }).then(() => true, () => false), 'and the game is analysed (asked again once)');
  expect409 = false;

  // ── stale: the game's moves edited by hand ──
  const info = await call('GET', 'api/info');
  const file = path.join(info.data, 'games', SHORT + '.pgn');
  const pliesBefore = (await call('GET', 'api/games/' + SHORT)).plies.length;
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('O-O 1/2-1/2', 'd5 1/2-1/2'));
  await until(async () => (await call('GET', 'api/games/' + SHORT)).plies.length !== pliesBefore, 10000);  // the library's watcher
  await page.reload();
  await page.waitForSelector('.an-review .do[data-go="analyse"]');
  ok(/out of date/.test(await page.textContent('.an-review')) && /Analyse again/.test(await page.textContent('.an-review .do')), 'stale: "out of date", [ Analyse again ]');
  ok(!!(await page.$('.an-graph .eg-empty')) && !(await page.$('.an-sum')), 'stale: no graph, no summary');
  await page.keyboard.press('n');
  await page.waitForFunction(() => /out of date/.test(document.querySelector('.toast.on')?.textContent || ''));
  ok(/out of date/.test(await toastText()), 'n on a stale game says why');
  await shot('analysis-stale');

  // ── motion off: nothing animates on the analysed game ──
  await call('PATCH', 'api/settings', { motion: 'off' });
  await page.goto(BASE + '#/analyse/' + GAME);
  await page.waitForSelector('.an-sum');
  await page.reload();
  await page.waitForSelector('.an-sum');
  await frames(page);
  const anims = [];
  for (const kk of ['n', 'n', 'p']) {
    const at0 = await cur();
    await page.keyboard.press(kk);
    await until(async () => (await cur()) !== at0);
    await frames(page);
    anims.push(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length));
  }
  ok(anims.every((n) => n === 0), 'motion off: no running animations (' + anims.join(',') + ')');
  await call('PATCH', 'api/settings', { motion: 'expressive' });

  ok(errors.length === 0, 'no console errors or failed requests' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
