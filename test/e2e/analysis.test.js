// Game analysis in Analyse (M4), against a real Stockfish at the quick preset. Run by run.js (which gives the server
// the dev Stockfish as its engine, 1 thread, 32 MB); or: node analysis.test.js <baseURL> (the suite does the same setup
// itself first, from ERICSCASTLE_STOCKFISH or the dev path). Covers: Analyse game (a) and its progress (the graph growing live), live in a
// second window too (whose place and variation survive the reload), the labels in the move list and the badge, the
// summary per side (accuracy, phases, ≈ perf, counts that jump), the eval graph (hover previews and lets go, a click
// jumps, the cursor follows, v and its memory), n / p and their ends, the better move on a slip (arrow in the label's
// colour, "Best was …", its line previewed by click and h, a move made from it), the export (d downloads, c copies),
// Analyse again ⌄, the keys in ? and the tooltips, Stop, the engine missing (409 → the install dialog → asked again),
// a stale analysis after a hand edit, motion off, and screenshots light, dark, 900 and 390 px. ONLY=… is not
// supported: the steps build on each other. Fails on any console error or unexpected failed request.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const BASE = process.argv[2] || 'http://localhost:8484/';
const OUT = __dirname + '/shots/';  // gitignored
const STOCKFISH = process.env.ERICSCASTLE_STOCKFISH || path.join(os.homedir(), '.cache/ericscastle-dev/stockfish/stockfish-linux-arm64-universal');

let fails = 0;
const ok = (cond, what) => { console.log((cond ? 'ok   ' : 'FAIL ') + what); if (!cond) fails++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, route, body) {
  const res = await fetch(BASE + route, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${JSON.stringify(data)}`);
  return data;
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

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, colorScheme: 'light', permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true });
  const errors = [];
  let expect409 = false;
  const watch = (page, name) => {
    page.on('console', (m) => {
      if (m.type() !== 'error' && m.type() !== 'warning') return;
      if (expect409 && /status of 409/.test(m.text())) return;
      errors.push(`${name} ${m.type()}: ${m.text()}`);
    });
    page.on('pageerror', (e) => errors.push(`${name} pageerror: ${e.message}`));
    page.on('response', (r) => { if (r.status() >= 400 && !(expect409 && r.status() === 409)) errors.push(`${name} ${r.status()} ${r.url()}`); });
    page.on('requestfailed', (r) => { if (!/\/ws$/.test(r.url()) && !r.url().startsWith('blob:')) errors.push(`${name} failed request ${r.url()} ${r.failure()?.errorText}`); });
    page.on('dialog', (d) => { errors.push(`${name} browser dialog: ${d.message()}`); d.dismiss(); });
  };
  const page = await ctx.newPage();
  watch(page, 'A');
  const shot = (name, p = page, full = false) => p.screenshot({ path: OUT + name + '.png', fullPage: full });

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
  const settled = async (p = page) => { await wait(650); return placement(p); };
  const center = (sq, p = page) => p.evaluate((sq) => {
    const b = document.querySelector('.board'), r = b.getBoundingClientRect(), black = b.dataset.orientation === 'black';
    const f = sq.charCodeAt(0) - 97, rk = +sq[1] - 1, x = black ? 7 - f : f, y = black ? rk : 7 - rk;
    return { x: r.left + (x + 0.5) * r.width / 8, y: r.top + (y + 0.5) * r.height / 8 };
  }, sq);
  const click = async (sq, p = page) => { const c = await center(sq, p); await p.mouse.click(c.x, c.y); await wait(200); };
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
  ok(/Not analysed yet.*Quick depth/.test(await page.textContent('.an-review')), 'not analysed: says so, at the settings\' depth (Quick)');
  ok(/· A$/.test(await page.getAttribute('.an-review .do[data-go="analyse"]', 'data-tip')), '[ Analyse game ]\'s tooltip names a');
  ok(!!(await page.$('.an-graph .eg.eg-empty')), 'the eval graph: an empty slot under the board');
  ok(await page.isHidden('[data-slip]'), 'no better move without an analysis');
  await page.keyboard.press('n'); await wait(150);
  ok(/hasn't been analysed/.test(await toastText()), 'n before analysing: "This game hasn\'t been analysed yet."');

  // a second window on the same game, at ply 3 with a variation (3... d6)
  const pageB = await ctx.newPage();
  watch(pageB, 'B');
  await pageB.goto(BASE + '#/analyse/' + GAME);
  await pageB.waitForSelector('.an-review .do[data-go="analyse"]');
  for (let i = 0; i < 3; i++) await pageB.keyboard.press('ArrowRight');
  await wait(400);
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
  const done = await page.waitForSelector('.an-sum', { timeout: 120000 }).then(() => true, () => false);
  ok(done, 'the analysis finishes and the summary shows');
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
  await page.keyboard.press('End'); await wait(500);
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
  await page.keyboard.press('Home'); await wait(300);
  if (blk) await blk.click();
  await wait(300);
  ok(labels[(await cur()) - 1] === labels[9] && (await cur()) % 2 === 0, `a count goes to that side's next ${labels[9]} (ply ${await cur()})`);

  // ── the graph: drawn, the time band, the cursor, hover previews and lets go, a click jumps ──
  ok(!!(await page.$('.an-graph .eg:not(.eg-empty):not(.eg-notime)')), 'the eval graph is drawn, with the move times');
  await page.keyboard.press('Home'); await wait(500);
  const startPlace = await placement();
  const chart = await page.$eval('.eg-chart', (c) => { const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await page.evaluate(() => document.querySelector('.an-graph').scrollIntoView({ block: 'center', behavior: 'instant' }));
  const chart2 = await page.$eval('.eg-chart', (c) => { const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const hx = chart2.x + chart2.w * 0.62, hy = chart2.y + chart2.h * 0.3;
  await page.mouse.move(hx, hy); await wait(150);
  await page.mouse.move(hx + 1, hy); await wait(100);
  const head = await page.evaluate(() => document.querySelector('.eg-card.on .eg-c-head b')?.textContent || '');
  const hm = /^(\d+)(\.|…) (\S+)$/.exec(head);
  const hk = hm ? (+hm[1] - 1) * 2 + (hm[2] === '.' ? 1 : 2) : 0;
  ok(hk > 0 && g.plies[hk - 1].san === hm[3], `hovering the graph shows a move's card: ${head}`);
  ok(/Took \d/.test(await page.textContent('.eg-card.on').catch(() => '')), 'the card has the move\'s time (from the clocks): ' + (await page.textContent('.eg-card.on').catch(() => '')).replace(/\s+/g, ' ').slice(0, 90));
  const peeked = await settled();
  ok(peeked === fenAt(g, hk).split(' ')[0] && (await cur()) === 0, 'hovering previews that position on the board; the cursor stays');
  await shot('analysis-hover');
  await page.mouse.move(5, 300); await wait(100);
  ok(await settled() === startPlace, 'leaving the graph puts the cursor\'s position back');
  await page.mouse.click(hx + 1, hy); await wait(300);
  ok((await cur()) === hk, `a click on the graph jumps there (ply ${await cur()})`);
  await page.mouse.move(5, 300); await wait(200);
  const curX = () => page.evaluate(() => { const l = document.querySelector('.eg-top .eg-cur'); return l && getComputedStyle(l).display !== 'none' ? l.getBoundingClientRect().left : null; });
  const x0 = await curX();
  await page.keyboard.press('ArrowRight'); await wait(300);
  const x1 = await curX();
  ok(x0 != null && x1 != null && x1 > x0, `the graph's cursor follows the view (${x0 && x0.toFixed(0)} → ${x1 && x1.toFixed(0)})`);

  // v: Win % ↔ Eval, remembered
  const axis = () => page.textContent('.eg-dd .dd-v');
  ok(/Win/.test(await axis()), 'the axis starts on Win %');
  await page.keyboard.press('v'); await wait(700);
  ok(/Eval/.test(await axis()) && (await page.evaluate(() => localStorage.getItem('ericscastle.analyse.axis'))) === 'eval', 'v: Eval, remembered');
  await page.reload(); await page.waitForSelector('.an-sum');
  ok(/Eval/.test(await axis()), 'after a reload: still Eval');
  await page.keyboard.press('v'); await wait(700);
  ok(/Win/.test(await axis()), 'v again: Win %');

  // ── n / p: every slip in order, and "no more" at both ends ──
  await page.keyboard.press('Home'); await wait(200);
  const seen = [];
  for (let i = 0; i < slips.length; i++) { await page.keyboard.press('n'); await wait(150); seen.push(await cur()); }
  ok(seen.join() === slips.join(), 'n visits every slip in order: ' + seen.join(', '));
  await page.keyboard.press('n'); await wait(150);
  ok(/No more slips/.test(await toastText()) && (await cur()) === slips.at(-1), 'n at the last: "No more slips after this move."');
  for (let i = slips.length - 2; i >= 0; i--) { await page.keyboard.press('p'); await wait(150); }
  ok((await cur()) === slips[0], 'p goes back to the first');
  await page.keyboard.press('p'); await wait(150);
  ok(/No slips before/.test(await toastText()), 'p at the first: "No slips before this move."');

  // ── the better move on a slip: the arrow, the sentence, the line ──
  const k = 10, sp = an.plies[k - 1];
  await page.keyboard.press('Home');
  for (let i = 0; i < k; i++) await page.keyboard.press('ArrowRight');
  await wait(1200);
  ok(await page.isVisible('[data-slip]'), 'on 5… Qg5: the better move under the move list');
  const slipText = (await page.textContent('[data-slip]')).replace(/\s+/g, ' ');
  ok(slipText.includes(WORD[sp.label]) && slipText.includes(`Best was ${sp.best.san[0]} (`), 'the sentence: ' + slipText.slice(0, 80));
  const ar = await arrows();
  const want = `c-${COLOUR[sp.label]}`;
  ok(ar.some((c) => c.includes(want) && c.includes('ar-wave')), `the better move as a wavy arrow in the label's colour (${want}): ${ar.join(' | ')}`);
  ok(!ar.some((c) => c.includes('c-green')), 'no engine arrows (the engine is off)');
  const lineBtns = await page.$$('[data-slip] [data-bp]');
  ok(lineBtns.length === sp.best.san.length, `its line: ${lineBtns.length} moves`);
  const before = fenAt(g, k - 1);
  await page.click('[data-slip] [data-bp="2"]');
  ok(await settled() === await after(before, sp.best.uci.slice(0, 2)) && await page.isVisible('[data-pvrow]') && /better line/.test(await page.textContent('[data-pvrow]')),
    'a click on its second move previews it, from the position before the slip');
  ok((await arrows()).length === 0, 'no arrows during the preview');
  await page.keyboard.press('ArrowLeft');
  ok(await settled() === await after(before, sp.best.uci.slice(0, 1)), '← walks the line back');
  await page.keyboard.press('Escape');
  ok(await settled() === g.plies[k - 1].fen.split(' ')[0] && await page.isHidden('[data-pvrow]'), 'Esc: back to the game');
  await page.keyboard.press('h');
  ok(await settled() === await after(before, sp.best.uci.slice(0, 1)), 'h previews the better move');
  await shot('analysis-best-preview');
  // a move made from the preview explores from before the slip
  const reply = sp.best.uci[1];
  if (reply) {
    await click(reply.slice(0, 2)); await click(reply.slice(2, 4)); await wait(300);
    const v = (await page.textContent('.ml-var').catch(() => '')).replace(/\s+/g, ' ');
    ok(v.includes(sp.best.san[0]) && v.includes(sp.best.san[1]) && (await page.evaluate(() => +document.querySelector('.ml-m.from')?.dataset.ply)) === k - 1,
      `a move from the preview: a variation from before the slip (${v.trim()})`);
    ok(await page.isHidden('[data-slip]') && !(await arrows()).some((c) => c.includes(want)), 'in the variation: no better move');
    await page.keyboard.press('Backspace'); await wait(300);
  }
  await page.keyboard.press('Home');
  for (let i = 0; i < k; i++) await page.keyboard.press('ArrowRight');
  await wait(1200);
  await shot('analysis-light');
  const place = await page.evaluate(() => {
    const r = (q) => document.querySelector(q).getBoundingClientRect();
    const g = r('.an-graph'), c = r('.an-ctl'), side = r('.an-side'), bar = r('.an-eval'), rev = r('.an-review'), info = r('.an-info');
    const heads = [...document.querySelectorAll('.an-h')].map((h) => h.textContent.trim());
    return { under: g.top >= Math.max(c.bottom, side.bottom) - 1, left: Math.abs(g.left - bar.left) < 2, right: Math.abs(g.right - side.right) < 2,
      order: g.top < rev.top && rev.top < info.top, wide: Math.abs(rev.width - info.width) < 2 && rev.width > side.width, heads };
  });
  ok(place.under && place.left && place.right && place.order && place.wide, `the graph, Game analysis and Game information go across the page under the board and the side, in that order (${JSON.stringify(place)})`);
  ok(['Moves', 'Eval graph', 'Game analysis', 'Game information'].every((h) => place.heads.includes(h)), `every section has its heading: ${place.heads.join(' · ')}`);
  // the engine on: its green arrows join the better move's
  await page.keyboard.press('e');
  await page.waitForFunction(() => document.querySelectorAll('.b-arrows .ar.c-green:not(.ar-out)').length > 0, null, { timeout: 15000 }).catch(() => {});
  const both = await arrows();
  ok(both.some((c) => c.includes('c-green')) && both.some((c) => c.includes(want)), 'with the engine on: its green arrows and the better move\'s');
  await page.keyboard.press('x'); await wait(300);
  ok((await arrows()).some((c) => c.includes(want)), 'x leaves the better move\'s arrow (it hides only yours)');
  await page.keyboard.press('x');
  await page.keyboard.press('e'); await wait(300);

  // ── export: d downloads, c copies ──
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.keyboard.press('d')]);
  const pgn = fs.readFileSync(await dl.path(), 'utf8');
  ok(dl.suggestedFilename() === GAME + '.pgn' && /\[Annotator "Eric's Castle, Stockfish/.test(pgn) && /\[%eval /.test(pgn), `d downloads ${dl.suggestedFilename()}: annotated`);
  await page.keyboard.press('c'); await wait(600);
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  ok(/copied/.test(await toastText()) && clip === pgn, 'c copies the same annotated PGN, and says so');
  ok(/· D$/.test(await page.getAttribute('[data-go="download"]', 'data-tip')) && /· C$/.test(await page.getAttribute('[data-go="copy"]', 'data-tip')), 'the export\'s tooltips name d and c');

  // ── a when analysed: Analyse again ⌄ (the depths); the keys in ? ──
  await page.keyboard.press('a');
  await page.waitForSelector('#menu .mi', { timeout: 3000 }).catch(() => {});
  const opts = await page.$$eval('#menu .mi', (ms) => ms.map((m) => m.textContent));
  ok(opts.length === 3 && /Quick.*this analysis/.test(opts[0]) && /Deep/.test(opts[2]), 'a: Analyse again ⌄ offers the depths: ' + opts.join(' | '));
  await page.keyboard.press('Escape'); await wait(200);
  await page.keyboard.press('?');
  await page.waitForSelector('dialog[open].keys');
  const keys = await page.textContent('dialog[open].keys');
  for (const words of ['Analyse the game', 'Next slip', 'Previous slip', 'Win % or Eval', 'Download the annotated PGN', 'Copy the annotated PGN', 'better line', 'board editor']) ok(keys.includes(words), `? lists: ${words}`);
  await page.keyboard.press('Escape'); await wait(300);

  // ── screenshots: dark, 900, 390 ──
  await page.emulateMedia({ colorScheme: 'dark' }); await wait(400);
  await shot('analysis-dark');
  await shot('analysis-dark-full', page, true);
  await page.setViewportSize({ width: 900, height: 900 }); await wait(500);
  await shot('analysis-900-dark', page, true);
  ok(await page.evaluate(() => { const y = (s) => document.querySelector(s).getBoundingClientRect().top; return y('.an-ctl') < y('.an-moves') && y('.an-moves') < y('.an-graph') && y('.an-graph') < y('.an-review'); }), '900 px: the board, the moves, then the graph and the review');
  await page.setViewportSize({ width: 390, height: 844 }); await wait(500);
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390), '390 px: no sideways scroll');
  const order = await page.evaluate(() => {
    const y = (s) => document.querySelector(s).getBoundingClientRect().top;
    return y('.an-board') < y('.an-ctl') && y('.an-ctl') < y('.an-moves') && y('.an-moves') < y('.an-graph') && y('.an-graph') < y('.an-review') && y('.an-review') < y('.an-info');
  });
  ok(order, '390 px: the board, the moves, the graph, the review, the game information');
  await shot('analysis-390-dark', page, true);
  await page.emulateMedia({ colorScheme: 'light' }); await wait(300);
  await shot('analysis-390-light', page, true);
  await page.setViewportSize({ width: 1360, height: 860 }); await wait(300);

  // ── Stop: a game queued and running, stopped from the view ──
  await page.goto(BASE + '#/analyse/' + CANCEL);
  await page.waitForSelector('.an-review .do[data-go="analyse"]');
  await page.click('.an-review .do[data-go="analyse"]');
  await page.waitForSelector('[data-go="stop"]', { timeout: 10000 });
  await page.click('[data-go="stop"]');
  await page.waitForSelector('.an-review .do[data-go="analyse"]', { timeout: 10000 }).catch(() => {});
  await wait(500);
  const q = await call('GET', 'api/analysis/queue');
  ok(/Analysis stopped/.test(await toastText()) && !q.running && !q.queued.length && !(await page.$('.an-prog')), '[ Stop ]: nothing runs, "Analysis stopped.", [ Analyse game ] again');
  ok(!(await call('GET', 'api/games/' + CANCEL)).analysis, 'and nothing was saved');

  // ── the engine missing: a → 409 → the install dialog; the engine back → asked again by itself ──
  await page.goto(BASE + '#/analyse/' + SHORT);
  await page.waitForSelector('.an-review .do[data-go="analyse"]');
  await call('DELETE', 'api/engine/custom');
  await wait(500);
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
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('O-O 1/2-1/2', 'd5 1/2-1/2'));
  await wait(2600);  // the library's watcher
  await page.reload();
  await page.waitForSelector('.an-review .do[data-go="analyse"]');
  ok(/out of date/.test(await page.textContent('.an-review')) && /Analyse again/.test(await page.textContent('.an-review .do')), 'stale: "out of date", [ Analyse again ]');
  ok(!!(await page.$('.an-graph .eg-empty')) && !(await page.$('.an-sum')), 'stale: no graph, no summary');
  await page.keyboard.press('n'); await wait(150);
  ok(/out of date/.test(await toastText()), 'n on a stale game says why');
  await shot('analysis-stale');

  // ── motion off: nothing animates on the analysed game ──
  await call('PATCH', 'api/settings', { motion: 'off' });
  await page.goto(BASE + '#/analyse/' + GAME);
  await page.waitForSelector('.an-sum');
  await page.reload();
  await page.waitForSelector('.an-sum');
  await wait(300);
  const anims = [];
  for (const kk of ['n', 'n', 'p']) { await page.keyboard.press(kk); await wait(250); anims.push(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)); }
  ok(anims.every((n) => n === 0), 'motion off: no running animations (' + anims.join(',') + ')');
  await call('PATCH', 'api/settings', { motion: 'expressive' });

  ok(errors.length === 0, 'no console errors or failed requests' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall ok');
  process.exit(fails ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
