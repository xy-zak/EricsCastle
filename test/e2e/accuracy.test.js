// Library analysis browser test (M4): the Accuracy column, the Analysed and Label filters with their facets, the
// accuracy sort, Analyse all selected and the queue's line (live from the socket), Cancel, the install dialog on a 409, the
// accuracy chart's absence (Progress has it now), the Settings' Analysis section, the keys list, and console errors.
//
// It needs a real engine: run.js gives its server the dev Stockfish (1 thread, 32 MB), and the suite does the same
// itself when run directly (node accuracy.test.js <baseURL>). Most games get their analysis written straight into the
// data folder (the watcher picks it up), so only the Analyse-all checks wait for the engine, on the quick preset.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { ok, done, wait, frames, still, until, launch, watch, request, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const OUT = __dirname + '/shots/';
const STOCKFISH = process.env.ERICSCASTLE_STOCKFISH || path.join(os.homedir(), '.cache/ericscastle-dev/stockfish/stockfish-linux-arm64-universal');
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const api = (route, opt) => request(BASE, route, opt);

// a 20-ply Italian, the same in every game (dates and names make the ids differ)
const MOVES = '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6 6. O-O O-O 7. Re1 a6 8. a4 Ba7 9. h3 h6 10. Nbd2 Re8';
const pgn = (white, black, date, result = '1/2-1/2') =>
  `[Event "Test"]\n[Site "?"]\n[Date "${date}"]\n[White "${white}"]\n[Black "${black}"]\n[Result "${result}"]\n\n${MOVES} ${result}\n`;

// the seeded games: Zak's, one a month, alternating colours, with each side's numbers
const SEED = [
  { white: 'Zak', black: 'Anna', date: '2026.01.05', result: '1-0', acc: [71.2, 64.0], perf: [1650, 1400], ph: [80, 70, null], wc: { mistake: 2, blunder: 1 }, bc: { blunder: 2 } },
  { white: 'Ben', black: 'Zak', date: '2026.02.07', result: '1-0', acc: [88.0, 62.5], perf: [2000, 1350], ph: [75, 55, 50], wc: { great: 1 }, bc: { mistake: 1, inaccuracy: 3 } },
  { white: 'Zak', black: 'Cara', date: '2026.03.03', result: '1/2-1/2', acc: [79.9, 80.1], perf: [1820, 1830], ph: [90, 74, null], wc: { inaccuracy: 2 }, bc: { inaccuracy: 1 } },
  { white: 'Dev', black: 'Zak', date: '2026.04.11', result: '0-1', acc: [58.0, 84.3], perf: [1200, 1900], ph: [92, 81, 79], wc: { blunder: 3 }, bc: { brilliant: 1 } },
  { white: 'Zak', black: 'Eve', date: '2026.05.20', result: '1-0', acc: [90.5, 70.0], perf: [2150, 1550], ph: [95, 88, null], wc: { great: 2 }, bc: { mistake: 2 } },
  { white: 'Fay', black: 'Zak', date: '2026.06.14', result: '1/2-1/2', acc: [85.0, 86.6], perf: [1950, 1990], ph: [93, 84, 80], wc: {}, bc: { miss: 1 } },
  { white: 'Zak', black: 'Gus', date: '2026.07.02', result: '0-1', acc: [66.6, 91.0], perf: [1500, 2200], ph: [70, 60, 66], wc: { blunder: 1, miss: 1 }, bc: {} },
  { white: 'Hal', black: 'Zak', date: '2026.08.09', result: '0-1', acc: [61.0, 93.7], perf: [1300, 2300], ph: [98, 92, 90], wc: { mistake: 1 }, bc: { great: 1 } },
];
// someone else's game, analysed
const OTHER = { white: 'Alice', black: 'Bob', date: '2026.03.15', result: '1-0', acc: [77.0, 55.0], perf: [1700, 1100], ph: [80, 70, null], wc: {}, bc: { blunder: 1 } };
const ZERO = { brilliant: 0, great: 0, best: 0, excellent: 0, good: 0, book: 0, inaccuracy: 0, mistake: 0, miss: 0, blunder: 0 };

function analysisFor(game, s) {
  const ucis = game.plies.map((p) => p.uci);
  const hash = crypto.createHash('sha256').update((game.start || START) + '\n' + ucis.join(' ')).digest('hex');
  const [wo, wm, we] = s.ph, bo = wo - 5, bm = wm - 5, be = we == null ? null : we - 5;
  return {
    version: 1, engine: 'Stockfish 19', preset: 'quick', nodes: 250000, created: '2026-12-03T10:00:00Z', moves: hash,
    accuracy: { white: s.acc[0], black: s.acc[1] },
    phases: { middlegame: 8, endgame: s.ph[2] == null ? null : 16 },
    phaseAccuracy: { white: { opening: wo, middlegame: wm, endgame: we }, black: { opening: bo, middlegame: bm, endgame: be } },
    perf: { white: s.perf[0], black: s.perf[1] },
    counts: { white: { ...ZERO, ...s.wc }, black: { ...ZERO, ...s.bc } },
    start: { eval: { cp: 20 }, win: 51.8 },
    plies: game.plies.map((p, i) => ({ ply: i + 1, eval: { cp: 20 }, win: 51.8, label: 'best', loss: 0, acc: 100, depth: 12,
      best: { uci: [p.uci], san: [p.san], eval: { cp: 20 } }, second: null })),
  };
}

(async () => {
  // the engine and the settings this suite starts from: no auto-analyse (the queue is ours), you are Zak, quick
  await api('/api/settings', { method: 'PATCH', body: { engineThreads: 1, engineHash: 32, autoAnalyse: false, names: ['Zak'], analysisPreset: 'quick' } });
  const eng = (await api('/api/engine')).body;
  if (!(eng.state === 'ready' && eng.path === STOCKFISH)) await api('/api/engine/custom', { method: 'POST', body: { path: STOCKFISH } });
  const info = (await api('/api/info')).body;

  // the games: the seeded ones, someone else's, two to analyse for real (Quick1) and three to cancel (Slow1)
  const all = [...SEED, OTHER].map((g) => pgn(g.white, g.black, g.date, g.result));
  all.push(pgn('Zak', 'Quick1', '2026.09.01'), pgn('Quick1', 'Zak', '2026.09.02'));
  all.push(pgn('Zak', 'Slow1', '2026.10.01'), pgn('Slow1', 'Zak', '2026.10.02'), pgn('Zak', 'Slow1', '2026.10.03'));
  const imp = (await api('/api/games/import', { method: 'POST', body: { pgn: all.join('\n') } })).body;
  ok(imp.added.length === 14, 'setup: 14 games imported (got ' + imp.added.length + ')');
  const rows = (await api('/api/library?limit=1000')).body.rows;
  const idOf = (white, black, date) => rows.find((r) => r.white === white && r.black === black && r.date === date)?.id;
  fs.mkdirSync(path.join(info.data, 'analysis'), { recursive: true });
  for (const s of [...SEED, OTHER]) {
    const id = idOf(s.white, s.black, s.date);
    s.id = id;
    const game = (await api('/api/games/' + id)).body;
    fs.writeFileSync(path.join(info.data, 'analysis', id + '.json'), JSON.stringify(analysisFor(game, s)));
  }
  // the watcher finds them within 2 s
  let analysed = 0;
  await until(async () => (analysed = (await api('/api/library?analysed=yes&limit=1')).body.total) >= 9, 12000);
  ok(analysed === 9, 'setup: the seeded analyses are read (9 analysed; got ' + analysed + ')');

  const { browser, page } = await launch({ viewport: { width: 1280, height: 860 } });
  const errors = watch(page, {
    expected: (status, url) => status === 409 && /\/api\/analyse-all$/.test(url),
    ignoreConsole: (text) => /status of 409/.test(text),
  });
  const shot = (name, opts = {}) => snap(page, OUT + name + '.png', opts);
  const toast = () => page.locator('.toast').textContent();
  // the games in view at once (a filter's menu needs room under it)
  const lib = async (hash = '#/library') => {
    await page.goto(BASE + hash); await page.waitForSelector('.lib-table tbody tr'); await still(page);
    await page.evaluate(() => document.getElementById('games').scrollIntoView({ behavior: 'instant' })); await frames(page);
  };
  const cell = (id) => page.locator(`.lib-table tbody tr[data-id="${id}"] .c-acc`);
  const pick = async (filter, text) => {
    await page.click(`[data-filter="${filter}"]`);
    const loaded = page.waitForResponse((r) => r.url().includes('/api/library') && r.request().method() === 'GET').catch(() => {});
    await page.locator('#menu .mi', { hasText: text }).first().click();
    await loaded;
    await still(page);
  };
  const menuItems = () => page.evaluate(() => [...document.querySelectorAll('#menu .mi')].map((m) => m.textContent));

  // ── the Accuracy column ──
  await lib();
  const s0 = SEED[0], c0 = cell(s0.id);
  ok((await c0.locator('.acc-n').textContent()).replace(/\s/g, '') === '71·64', 'column: both accuracies, White first (71 · 64)');
  ok((await c0.locator('.acc-n .you').textContent()) === '71', 'column: your side (White) bold');
  ok(await c0.locator('.acc-mk .lab-mark').count() === 2, 'column: your side\'s notable labels as marks (mistake, blunder)');
  ok(await c0.locator('.acc-mk', { hasText: '2' }).count() === 1, 'column: a count after a label you have twice');
  ok(await c0.locator('.acc-mk .lab-mark[aria-label="Blunder"]').count() === 1, 'column: each mark names its label');
  const dot = await c0.locator('.lab-box').first().evaluate((e) => getComputedStyle(e).scale);
  ok(dot !== '1' && dot !== 'none', 'column: the marks rest as dots (scale ' + dot + ')');
  await page.hover(`.lib-table tbody tr[data-id="${s0.id}"] .c-open`);
  await until(async () => await c0.locator('.lab-box').first().evaluate((e) => getComputedStyle(e).scale) === '1');
  ok(await c0.locator('.lab-box').first().evaluate((e) => getComputedStyle(e).scale) === '1', 'column: hovering the row opens them into their glyphs');
  const tip = await c0.locator('.acc').getAttribute('data-tip');
  ok(/White 71\.2, Black 64\.0/.test(tip) && /≈1650 and ≈1400/.test(tip) && /White: Mistake 2, Blunder 1\./.test(tip) && /Black: Blunder 2\./.test(tip),
    'column: the tooltip has both accuracies, each ≈ performance and each side\'s labels: ' + tip);
  const otherCell = cell(OTHER.id);
  ok(await otherCell.locator('.you').count() === 0 && await otherCell.locator('.acc-mk').count() === 1, 'column: someone else\'s game: nothing bold, both sides\' marks');
  const quickId = idOf('Zak', 'Quick1', '2026.09.01');
  ok((await cell(quickId).textContent()).trim() === '—', 'column: an unanalysed game is a quiet dash');
  ok(/12 of 14 games here analysed|9 of 14 games here analysed/.test(await page.textContent('[data-queue]')), 'queue line, idle: how many here are analysed: ' + await page.textContent('[data-queue]'));
  await shot('acc-column');

  // ── the filters: Analysed and Label, with facet counts, in the address, cleared by Clear filters ──
  await page.click('[data-filter="analysed"]');
  const an = await menuItems();
  ok(an.some((x) => /^Analysed9$/.test(x)) && an.some((x) => /^Not analysed5$/.test(x)), 'Analysed: yes and no with their counts: ' + an.join(' | '));
  await page.keyboard.press('Escape');
  await pick('analysed', 'Not analysed');
  ok(page.url().includes('analysed=no') && await page.locator('.lib-table tbody tr').count() === 5, 'Analysed: Not analysed → the 5 without, in the address');
  ok((await page.locator('[data-filter="analysed"]').getAttribute('class')).includes('on'), 'Analysed: in use, it is bold');
  // the facet ignores its own filter, so with the filter set the counts come from the table
  ok(/0 of 5 games here analysed/.test(await page.textContent('[data-queue]')), 'Analysed: Not analysed → the line counts the 5: ' + await page.textContent('[data-queue]'));
  await pick('analysed', /^Analysed/);
  ok(page.url().includes('analysed=yes') && /9 of 9 games here analysed/.test(await page.textContent('[data-queue]')), 'Analysed: Analysed → 9 of 9: ' + await page.textContent('[data-queue]'));
  await pick('analysed', 'Any');
  // Label: on your side in your games, on either side in the others'
  const yourBlunders = SEED.filter((s) => (s.white === 'Zak' ? s.wc : s.bc).blunder).length + (OTHER.bc.blunder || OTHER.wc.blunder ? 1 : 0);
  await page.click('[data-filter="label"]');
  const lab = await menuItems();
  ok(lab.length === 7 && lab.some((x) => x === 'Blunder' + yourBlunders), 'Label: the six labels with counts (Blunder ' + yourBlunders + '): ' + lab.join(' | '));
  ok(await page.locator('#menu .mi.mi-lab-blunder').count() === 1, 'Label: each choice has its label\'s dot');
  await page.keyboard.press('Escape');
  await pick('label', 'Blunder');
  ok(page.url().includes('label=blunder') && await page.locator('.lib-table tbody tr').count() === yourBlunders, 'Label: Blunder → ' + yourBlunders + ' games, in the address');
  await page.reload();
  await page.waitForSelector('.lib-table tbody tr');
  await until(async () => await page.locator('.lib-table tbody tr').count() === yourBlunders);
  ok(await page.locator('.lib-table tbody tr').count() === yourBlunders && (await page.locator('[data-filter="label"]').textContent()).includes('Blunder'), 'Label: kept across a reload');
  await shot('acc-filtered');
  await page.keyboard.press('c');
  await until(async () => !page.url().includes('label=') && await page.locator('.lib-table tbody tr').count() === 14);
  ok(!page.url().includes('label=') && await page.locator('.lib-table tbody tr').count() === 14, 'Clear filters: the Label filter goes too');

  // ── the accuracy sort, from the column's header: your side's accuracy, unanalysed games last ──
  const sortBy = async (attr) => {
    const loaded = page.waitForResponse((r) => r.url().includes('/api/library') && r.request().method() === 'GET').catch(() => {});
    await page.click(`[data-sort="${attr}"]`);
    await loaded;
    await still(page);
  };
  await sortBy('accuracy');
  ok(page.url().includes('sort=-accuracy'), 'sort: the Accuracy header sorts, best first');
  const yourAcc = await page.evaluate(() => [...document.querySelectorAll('.lib-table tbody tr')].map((tr) => {
    const you = tr.querySelector('.acc-n .you'), n = tr.querySelector('.acc-n');
    return you ? +you.textContent : n ? null : -1;
  }));
  const known = yourAcc.filter((x) => x > 0), firstNone = yourAcc.indexOf(-1);
  ok(known.every((x, i) => !i || known[i - 1] >= x) && yourAcc.slice(firstNone).every((x) => x === -1), 'sort: by your side\'s accuracy, unanalysed last: ' + yourAcc.join(','));
  await sortBy('accuracy');
  const asc = await page.evaluate(() => [...document.querySelectorAll('.lib-table tbody tr')].map((tr) => !!tr.querySelector('.acc-n')));
  ok(page.url().includes('sort=accuracy') && (asc.indexOf(false) < 0 || asc.slice(asc.indexOf(false)).every((x) => !x)), 'sort: the other way, unanalysed still last');
  await sortBy('date');

  // ── no chart: your accuracy over time is the Progress tab's ──
  await page.click('[data-owner="mine"]');
  await page.waitForSelector('.lib-table tbody tr');
  await still(page);
  ok((await page.locator('[data-chart], .ac-chart').count()) === 0, 'no accuracy chart on the Your games tab (Progress has it)');

  // ── Analyse all selected: the ticked games; the queue's line live; the rows fill in ──
  // the games in view ticked (the header's box), unless they are still ticked from before
  const tickAll = async () => { if (await page.isHidden('[data-sel]')) await page.click('[data-tick-page]'); await page.waitForSelector('[data-sel]:not([hidden])'); };
  await page.goto(BASE + '#/library/player=Quick1');
  await page.waitForSelector('.lib-table tbody tr');
  ok(await page.locator('[data-analyse-all]').count() === 0, 'no Analyse all button: the line has the queue alone');
  await tickAll();
  ok(/Analyse all selected/.test(await page.textContent('[data-sel]')) && /^Analyse the ticked games.* · A$/.test(await page.getAttribute('[data-sel-analyse]', 'data-tip')), 'the selection bar: Analyse all selected, its tip and key');
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('a');
  await until(async () => (await toast()) === '2 games queued for analysis.');
  ok((await toast()) === '2 games queued for analysis.', 'Analyse all selected (a): "2 games queued for analysis." (got "' + await toast() + '")');
  let sawRun = false, sawCell = false, line = '';
  await until(async () => {
    line = await page.textContent('[data-queue]');
    if (/Analysing .+ – .+/.test(line) && /of 20 half-moves/.test(line)) sawRun = true;
    if (await page.locator('.acc-run .acc-bar').count()) sawCell = true;
    return sawRun && sawCell;
  }, 30000);
  ok(sawRun, 'queue line: "Analysing White – Black", n of 20 half-moves');
  // the second game waits: "1 more queued" and, once the engine has timed a search, the time left
  let eta = '';
  await until(async () => /left/.test(eta = await page.textContent('[data-queue]')) || !/more queued/.test(eta), 60000);
  ok(/1 more queued.*(under a minute|about \d+ min|about \d+ h( \d+ min)?) left/.test(eta), 'queue line: "1 more queued" and the time left: ' + eta);
  ok(sawCell, 'column: the running game shows its bar');
  await page.evaluate(() => document.querySelector('.lib-act').scrollIntoView({ block: 'center', behavior: 'instant' }));
  await shot('acc-running');
  let analysedRows = 0;
  await until(async () => (analysedRows = await page.locator('.lib-table tbody tr .acc-n').count()) >= 2, 120000);
  ok(analysedRows === 2, 'Analyse all: both games get their accuracy in the table (live, no reload)');
  await until(async () => /2 of 2 games here analysed/.test(await page.textContent('[data-queue]')));
  ok(/2 of 2 games here analysed/.test(await page.textContent('[data-queue]')), 'queue line: back to quiet when done: ' + await page.textContent('[data-queue]'));
  await tickAll();
  await page.click('[data-sel-analyse]');
  await until(async () => /^Nothing to analyse: every ticked game/.test(await toast()));
  ok(/^Nothing to analyse: every ticked game/.test(await toast()), 'Analyse all selected with nothing left: says so');

  // ── Cancel: three games queued, the first running, x cancels them all ──
  await page.goto(BASE + '#/library/player=Slow1');
  await page.waitForSelector('.lib-table tbody tr');
  await still(page);
  await tickAll();
  await page.click('[data-sel-analyse]');
  let running = false;
  await until(async () => (running = /Analysing/.test(await page.textContent('[data-queue]'))), 15000);
  const queuedLine = await page.textContent('[data-queue]');
  ok(running && /2 more queued/.test(queuedLine), 'queue line: the running game and "2 more queued": ' + queuedLine);
  ok(await page.locator('.acc-q').count() >= 1, 'column: queued games say so');
  ok((await page.getAttribute('[data-cancel-queue]', 'data-tip')).endsWith('· Q'), 'Cancel: its tooltip names its key');
  await page.keyboard.press('q');
  await until(async () => (await toast()) === 'Analysis cancelled.');
  ok((await toast()) === 'Analysis cancelled.', 'Cancel (q): "Analysis cancelled."');
  const q = (await api('/api/analysis/queue')).body;
  ok(!q.running && !q.queued.length, 'Cancel: the queue is empty');
  await until(async () => /games here analysed/.test(await page.textContent('[data-queue]')) && await page.locator('.acc-q, .acc-run').count() === 0);
  ok(/games here analysed/.test(await page.textContent('[data-queue]')) && await page.locator('.acc-q, .acc-run').count() === 0, 'Cancel: the line and the rows go quiet');

  // ── no engine: Analyse all selected opens the install dialog (409 → ensureEngine) ──
  await api('/api/engine/custom', { method: 'DELETE' });
  await tickAll();
  await page.click('[data-sel-analyse]');
  await page.waitForSelector('dialog.eng-ask', { timeout: 5000 }).catch(() => {});
  ok(await page.isVisible('dialog.eng-ask'), 'no engine: Analyse all selected opens the install dialog');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  await api('/api/engine/custom', { method: 'POST', body: { path: STOCKFISH } });

  // ── the keys list ──
  await page.keyboard.press('?');
  await page.waitForSelector('dialog.keys');
  const keys = await page.textContent('dialog.keys');
  ok(/Analyse all the ticked games that aren't analysed yet/.test(keys) && /Stop analysing/.test(keys) && !/phase lines/.test(keys), 'keys list: Analyse all selected (A), Cancel (X), and no phase lines (the chart is gone)');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });

  // ── Settings: Analysis ──
  await page.goto(BASE + '#/settings');
  await page.waitForSelector('[data-set="autoAnalyse"]');
  ok(!(await page.isChecked('[data-set="autoAnalyse"]')), 'Settings: Auto-analyse shows the setting (off)');
  ok(/analysed in the background/.test(await page.textContent('.set-row:has([data-set="autoAnalyse"])')), 'Settings: a line says what auto-analyse does');
  ok((await page.textContent('#set-depth')).includes('Quick'), 'Settings: the depth shows the setting (Quick)');
  await page.evaluate(() => document.querySelector('#set-depth').scrollIntoView({ block: 'center', behavior: 'instant' }));
  await still(page);  // the view's fade-in, and no scroll left to close the menu
  await page.click('#set-depth');
  const depths = await menuItems();
  ok(depths.length === 3 && /^Quick/.test(depths[0]) && /^Standard/.test(depths[1]) && /^Extensive/.test(depths[2]), 'Settings: Quick, Standard, Extensive: ' + depths.join(' | '));
  await page.locator('#menu .mi', { hasText: 'Extensive' }).click();
  await until(async () => (await api('/api/settings')).body.analysisPreset === 'deep');
  await still(page);
  ok((await api('/api/settings')).body.analysisPreset === 'deep', 'Settings: Extensive is saved (deep)');
  await page.keyboard.press('p');
  await page.waitForSelector('#menu .mi', { state: 'visible' });
  await still(page);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await until(async () => (await api('/api/settings')).body.analysisPreset === 'standard');
  ok((await api('/api/settings')).body.analysisPreset === 'standard', 'Settings: p opens the depth, the arrows pick Standard');
  await page.waitForSelector('#menu .mi', { state: 'hidden' }).catch(() => {});
  await still(page);
  await page.keyboard.press('a');
  await until(async () => (await api('/api/settings')).body.autoAnalyse === true && await page.isChecked('[data-set="autoAnalyse"]'));
  ok((await api('/api/settings')).body.autoAnalyse === true && await page.isChecked('[data-set="autoAnalyse"]'), 'Settings: a turns auto-analyse on');
  await page.click('[data-set="autoAnalyse"]');
  await until(async () => (await api('/api/settings')).body.autoAnalyse === false && !(await page.isChecked('[data-set="autoAnalyse"]')));
  ok((await api('/api/settings')).body.autoAnalyse === false, 'Settings: the box turns it off again');
  await api('/api/analysis/queue', { method: 'DELETE' });
  await shot('acc-settings');

  // ── again(): an analysis finishing fetches the rows shown again; with fake socket messages (routeWebSocket) and
  // slowed, reordered or padded library answers ──
  {
    const c = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const p = await c.newPage();
    p.on('pageerror', (e) => errors.push('pageerror (again): ' + e.message));
    let ws = null;
    await p.routeWebSocket(/\/ws$/, (route) => { route.connectToServer(); ws = route; });
    const done = () => ws.send(JSON.stringify({ t: 'analysis', id: 'none', state: 'done', ply: 20, plies: 20, preset: 'quick' }));
    const rowsNow = () => p.locator('.lib-table tbody tr').count();
    // 1. during the first load (slowed): the load isn't dropped, so no empty state and the rows are there
    const isSummary = (u) => u.pathname === '/api/library' && u.searchParams.get('limit') === '1' && !u.searchParams.has('offset');
    await p.route(isSummary, async (r) => { await new Promise((res) => setTimeout(res, 1500)); await r.continue().catch(() => {}); });
    await p.goto(BASE + '#/library');
    await until(() => ws, 5000);
    await frames(p);
    done();
    await until(async () => await rowsNow() === 14 && await p.isVisible('[data-lib]'), 10000);
    ok(await rowsNow() === 14 && !(await p.isVisible('[data-empty]')) && (await p.isVisible('[data-lib]')),
      'again(): an analysis done during the first load doesn\'t drop it (14 rows, the table, no empty state)');
    await p.unroute(isSummary);
    // 2. the rows come back in another order: the cursor stays on its game
    for (const k of ['j', 'j', 'j']) await p.keyboard.press(k);
    await p.waitForSelector('.lib-table tbody tr.cur');
    const curId = await p.getAttribute('.lib-table tbody tr.cur', 'data-id');
    const isFirst = (u) => u.pathname === '/api/library' && u.searchParams.get('offset') === '0';
    await p.route(isFirst, async (r) => { const res = await r.fetch(); const j = await res.json(); j.rows.reverse(); await r.fulfill({ response: res, json: j }); });
    const refetched = p.waitForResponse(isFirst).catch(() => {});
    done();
    await refetched;
    await still(p);
    ok(curId && await p.getAttribute('.lib-table tbody tr.cur', 'data-id') === curId && await p.getAttribute('.lib-table tbody tr.cur', 'data-i') !== '2',
      'again(): the cursor stays on its game when the rows move');
    await p.unroute(isFirst);
    // 3. again() asks only for the page shown: 100 rows at the page's offset (page 2: offset 100)
    const real = (await api('/api/library?limit=100')).body.rows;
    const asked = [];
    const isPage = (u) => u.pathname === '/api/library' && u.searchParams.has('offset');
    await p.route(isPage, async (r) => {
      const u = new URL(r.request().url()), off = +u.searchParams.get('offset'), lim = +u.searchParams.get('limit');
      asked.push(off + '+' + lim);
      const res = await r.fetch(), j = await res.json(), n = Math.max(0, Math.min(lim, 1100 - off));
      j.total = 1100;
      j.rows = Array.from({ length: n }, (_, i) => ({ ...real[(off + i) % real.length], id: 'pad-' + (off + i) }));
      await r.fulfill({ response: res, json: j });
    });
    await p.reload();
    await p.waitForSelector('.lib-table tbody tr');
    await p.click('[data-page="2"]');
    await until(async () => await rowsNow() === 100 && (await p.textContent('[data-pager]')).includes('101–200 of 1,100'), 10000);
    asked.length = 0;
    done();
    await until(() => asked.includes('100+100'), 15000);
    ok(await rowsNow() === 100 && asked.length > 0 && asked.every((x) => x === '100+100'),
      'again(): the page shown is fetched again, only it (100+100) (asked ' + asked.join(' ') + ')');
    await p.unroute(isPage);
    await c.close();
  }

  // ── screenshots: both themes, 1280, 900 and 390 px ──
  for (const [width, scheme] of [[1280, 'dark'], [900, 'light'], [900, 'dark'], [390, 'light'], [390, 'dark']]) {
    const c = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 860 }, colorScheme: scheme, hasTouch: width < 600 });
    const p = await c.newPage();
    p.on('pageerror', (e) => errors.push(`pageerror (${width} ${scheme}): ` + e.message));
    await p.goto(BASE + '#/library/owner=mine');
    await p.waitForSelector('.lib-table tbody tr');
    await still(p);
    const tag = `${width}-${scheme}`;
    await p.evaluate(() => document.querySelector('.lib-table').scrollIntoView());
    await frames(p);
    await p.screenshot({ path: OUT + 'acc-rows-' + tag + '.png' });
    await p.goto(BASE + '#/settings');
    await p.waitForSelector('#set-depth');
    await p.evaluate(() => document.querySelector('#set-depth').scrollIntoView({ block: 'center' }));
    await frames(p);
    await p.screenshot({ path: OUT + 'acc-settings-' + tag + '.png' });
    await c.close();
  }

  ok(errors.length === 0, 'no console errors' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
