// Library + Analyse browser test. Run by run.js on a server with an EMPTY data folder; or: node library.test.js <baseURL>
// Imports by paste, file input and drop; checks duplicates, the error list, every filter and sort, paging, the row
// cursor, filters in the address across reload and back, the Player and Opening suggestions, your games and the
// others', engines as one player with their strength as the rating, the top bar's search, the game viewer (keys, fast stepping against the FEN, flip,
// opening names, book marks, clocks), exploring a variation, Paste FEN → free board, delete, and console errors.
// Screenshots go to ./shots/.
const fs = require('fs');
const { ok, done, wait, until, launch, watch, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const DIR = __dirname + '/fixtures/';
const OUT = __dirname + '/shots/';  // gitignored
const read = (f) => fs.readFileSync(DIR + f, 'utf8');

(async () => {
  const { browser, ctx, page } = await launch();
  // the one expected failed request: opening a game that isn't there (404, checked below)
  const expected404 = /\/api\/games\/no-such-game/;
  const errors = watch(page, {
    expected: (status, url) => status === 404 && expected404.test(url),
    ignoreConsole: (text, url) => /status of 404/.test(text) && expected404.test(url),
  });
  const shot = (name, opts = {}) => snap(page, OUT + name + '.png', opts);
  const libTotalNow = () => page.evaluate(async () => (await (await fetch('/api/library?limit=1')).json()).total);
  const toast = () => page.locator('.toast').textContent();
  const total = () => page.evaluate(() => document.querySelectorAll('.lib-table tbody tr').length);
  const col = (i) => page.evaluate((i) => [...document.querySelectorAll('.lib-table tbody tr')].map((tr) => tr.children[i].textContent.trim()), i);
  const count = () => page.locator('[data-count]').textContent();
  // two frames: the app has drawn what an answer asked for
  const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  // libChange(act, match): do act, then wait for the library page it asks for and the redraw
  const libChange = async (act, match = '') => {
    const answered = page.waitForResponse((r) => /\/api\/library\?.*offset=/.test(r.url()) && r.url().includes(match));
    await act();
    await answered;
    await frames();
  };
  const pick = async (filter, text) => {
    await page.click(`[data-filter="${filter}"]`);
    await libChange(() => page.locator('#menu .mi', { hasText: text }).first().click(), `${filter}=`);
  };
  // the Player and Opening fields: type, then take a suggestion (or Enter, for the text as typed)
  const typeIn = async (filter, text, choice) => {
    await page.click(`#lib-${filter}`);
    await page.fill(`#lib-${filter}`, text);
    // the suggestions for what was typed (the menu redraws them)
    await page.waitForFunction(([text]) => [...document.querySelectorAll('#menu .mi')].some((m) => m.textContent.toLowerCase().includes(text.toLowerCase())), [text]);
    if (choice) await libChange(() => page.locator('#menu .mi', { hasText: choice }).first().click(), `${filter}=`);
    else await libChange(() => page.press(`#lib-${filter}`, 'Enter'), `${filter}=`);
  };
  const menuItems = () => page.evaluate(() => [...document.querySelectorAll('#menu .mi')].map((m) => m.textContent));
  // the columns: the tick (and star), date, White (name and rating), the result, Black (name and rating), opening,
  // speed, moves, accuracy
  const C = { date: 1, white: 2, res: 3, black: 4, open: 5, speed: 6, moves: 7 };
  // a player cell's rating (or an engine's level) as it shows in brackets: "z_sl (1606)", and the name alone
  const eloOf = (cell) => /\(([^)]*)\)\s*$/.exec(cell || '')?.[1] || '';
  const bare = (cell) => (cell || '').replace(/\s*\([^)]*\)\s*$/, '');
  // the games in view at once (a filter's menu needs room under it)
  const toGames = () => page.evaluate(() => document.getElementById('games')?.scrollIntoView({ behavior: 'instant' }));
  const inGames = () => page.waitForFunction(() => { const r = document.getElementById('games')?.getBoundingClientRect(); return r && r.top < innerHeight && r.bottom > 0; });
  // the library's first draw on this address (its empty state or the table)
  const drawn = () => page.waitForFunction(() => {
    const e = document.querySelector('[data-empty]'), l = document.querySelector('[data-lib]');
    return (e && !e.hidden) || (l && !l.hidden);
  });
  const lib = async (hash = '#/library') => { await page.goto(BASE + hash); await drawn(); await frames(); await toGames(); await inGames(); };
  // the score between the players: the cell says the result in words (its boxes are 1, 0, ½)
  const results = () => page.evaluate(() => [...document.querySelectorAll('.lib-table tbody td.c-score')].map((td) => td.getAttribute('aria-label')));
  // the Games bar into view at once: Playwright's own scroll follows the page's smooth scrolling, which would still be
  // moving, and closing the menu, as it opens
  const openImport = async () => { await toGames(); await inGames(); await page.click('[data-import]'); await page.waitForSelector('#menu .mi'); };
  const toastIs = (t) => page.waitForFunction((t) => document.querySelector('.toast')?.textContent.trim() === t, t);
  const countIs = (n) => page.waitForFunction((n) => document.querySelector('[data-count]')?.textContent.trim() === n, n);
  const anSettled = () => page.waitForFunction(() => !document.querySelector('.bp-board .board')?.getAnimations({ subtree: true }).length);

  // ── empty library ──
  await lib();
  ok(await page.isVisible('[data-empty]'), 'empty library: the empty state shows');
  ok(!(await page.isVisible('[data-lib]')), 'empty library: no table or filters');
  await shot('lib-empty');

  // ── paste PGN (two Lichess games with clocks and evals) ──
  await openImport();
  ok(await page.isVisible('#menu .mi >> text=Paste PGN'), 'import menu: Paste PGN, Paste FEN, Choose files');
  await page.locator('#menu .mi', { hasText: 'Paste PGN' }).click();
  await page.waitForSelector('dialog .imp-ta');
  ok(await page.evaluate(() => document.activeElement.classList.contains('imp-ta')), 'paste dialog: the text area has focus');
  await page.fill('dialog .imp-ta', read('lichess.pgn'));
  await shot('paste-dialog');
  await page.keyboard.press('Control+Enter');
  await toastIs('2 added');
  ok((await toast()) === '2 added', 'paste: toast "2 added" (got "' + (await toast()) + '")');
  ok(await total() === 2, 'paste: the table has 2 games');
  ok((await libTotalNow()) === 2, 'the library has the 2 games');
  await page.goto(BASE + '#/home');
  await page.waitForFunction(() => /games/.test(document.querySelector('[data-summary]')?.textContent || ''));
  ok((await page.textContent('[data-summary]')).startsWith('2 games · newest from 28 Nov 2026'), 'Home\'s summary from real numbers: ' + await page.textContent('[data-summary]'));
  await lib();

  // the same again: duplicates
  await page.click('[data-import]');
  await page.keyboard.press('Enter');  // the menu opens on Paste PGN
  await page.waitForSelector('dialog .imp-ta');
  await page.fill('dialog .imp-ta', read('lichess.pgn'));
  await page.click('dialog .ask-row .do');
  await toastIs('2 duplicates');
  ok((await toast()) === '2 duplicates', 'paste again: toast "2 duplicates" (got "' + (await toast()) + '")');

  // ── choose files (three files, six games, one of them black-first from a FEN) ──
  await page.setInputFiles('[data-files]', ['annotated.pgn', 'fen-black.pgn', 'lichess-one.pgn'].map((f) => DIR + f));
  await toastIs('6 added');
  await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 8);
  ok((await toast()) === '6 added', 'file input: toast "6 added" (got "' + (await toast()) + '")');
  ok(await total() === 8, 'file input: the table has 8 games');

  // ── drop a file anywhere: the outline shows while dragging; a malformed game opens the error list ──
  const dt = await page.evaluateHandle((text) => {
    const d = new DataTransfer();
    d.items.add(new File([text], 'malformed.pgn', { type: 'application/x-chess-pgn' }));
    return d;
  }, read('malformed.pgn'));
  await page.dispatchEvent('main', 'dragenter', { dataTransfer: dt });
  await page.waitForFunction(() => document.querySelector('.drop-veil').classList.contains('on'));
  ok(await page.evaluate(() => document.querySelector('.drop-veil').classList.contains('on')), 'drag over: the dashed teal outline shows');
  await shot('drop-outline');
  await page.dispatchEvent('main', 'drop', { dataTransfer: dt });
  await page.waitForFunction(() => !document.querySelector('.drop-veil').classList.contains('on'));
  await toastIs("1 added · 1 couldn't be read");
  ok(!(await page.evaluate(() => document.querySelector('.drop-veil').classList.contains('on'))), 'drop: the outline goes');
  ok((await toast()) === "1 added · 1 couldn't be read", 'drop: toast "1 added · 1 couldn\'t be read" (got "' + (await toast()) + '")');
  // the dialog opens with the toast; wait for its message (an earlier import dialog may still be closing)
  await page.waitForFunction(() => /Qxh7/.test(document.querySelector('dialog.imp-dlg[open]')?.innerText || ''), null, { timeout: 5000 }).catch(() => {});
  const errText = await page.innerText('dialog.imp-dlg[open]');  // a closed one lingers 300 ms before it is removed
  ok(/malformed\.pgn/.test(errText) && /\b2\b/.test(errText) && /\b16\b/.test(errText) && /Qxh7 isn't a legal move/.test(errText), 'error dialog: file, game 2, line 16 and the message (got ' + JSON.stringify(errText.slice(0, 160)) + ')');
  await shot('import-errors');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog.imp-dlg', { state: 'hidden' });
  ok(await total() === 9, 'drop: the table has 9 games');

  // ── more than 100 games: paging ──
  await page.setInputFiles('[data-files]', [DIR + 'many.pgn']);
  await toastIs('130 added');
  await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 100);
  ok((await toast()) === '130 added', 'big file: "130 added" (got "' + (await toast()) + '")');
  ok(await total() === 100, 'paging: the first 100 rows');
  ok((await page.textContent('[data-pager]')).includes('1–100 of 139'), 'paging: "1–100 of 139"');
  await page.click('[data-page="2"]');
  await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 39);
  ok(await total() === 39, 'paging: page 2 has the rest (39)');
  ok((await page.textContent('[data-pager]')).includes('101–139 of 139') && page.url().includes('page=2'), 'paging: "101–139 of 139", page=2 in the address');
  await libChange(() => page.goBack());
  await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 100);
  ok(!page.url().includes('page='), 'back: page 1 again, page= gone from the address');
  await libChange(() => page.goForward());
  await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 39);
  ok(page.url().includes('page=2'), 'forward: page 2 again');
  await libChange(() => page.click('[data-sort="date"]'), 'sort=date');
  await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 100);
  ok(!page.url().includes('page='), 'a sort change goes back to page 1');
  await libChange(() => page.click('[data-sort="date"]'));
  await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 100);
  // the pager's parts, the keys, and the cursor stepping over a page's edge
  {
    const rowsIs = (n) => page.waitForFunction((n) => document.querySelectorAll('.lib-table tbody tr').length === n, n);
    const pg = await page.evaluate(() => ({
      tags: [...document.querySelectorAll('[data-pager] button')].map((b) => b.tagName + (b.getAttribute('aria-label') ? '' : '!')).join(''),
      cur: document.querySelector('[data-pager] [aria-current="page"]')?.textContent,
      prevOff: document.querySelector('[data-page-prev]').disabled, nextOff: document.querySelector('[data-page-next]').disabled,
      tip: document.querySelector('[data-page-next]').dataset.tip,
    }));
    ok(/^(BUTTON)+$/.test(pg.tags) && pg.cur === '1' && pg.prevOff && !pg.nextOff, 'the pager: real buttons with labels, page 1 current, Prev off ' + JSON.stringify(pg));
    ok(pg.tip === 'Next page', 'Next page\'s tooltip is its name (' + pg.tip + ')');
    await libChange(() => page.click('[data-page-next]'), 'offset=100');
    await rowsIs(39);
    ok(page.url().includes('page=2') && await page.getAttribute('[data-pager] [aria-current="page"]', 'aria-label') === 'Page 2', 'Next: the next page (page=2)');
    await libChange(() => page.click('[data-page-prev]'), 'offset=0');
    await rowsIs(100);
    ok(!page.url().includes('page='), 'Previous: the previous page');
    const top = await page.evaluate(() => Math.round(document.querySelector('.lib-scroll').getBoundingClientRect().top));
    ok(top >= 0 && top < 200, 'a page change brings the table\'s top into view (' + top + ')');
    // a filter change goes back to page 1 (and ticks stay across pages: by id)
    await libChange(() => page.click('[data-page-next]'), 'offset=100');
    await rowsIs(39);
    await page.click('.lib-table tbody tr:first-child [data-tick]');
    await libChange(() => page.click('[data-page-prev]'), 'offset=0');
    await rowsIs(100);
    ok((await page.textContent('[data-sel]')).includes('1 selected'), 'a tick stays across a page change');
    await page.click('[data-sel-clear]');
    await libChange(() => page.click('[data-page="2"]'), 'offset=100');
    await rowsIs(39);
    await libChange(() => page.click('[data-owner="mine"]'), 'owner=mine');
    ok(!page.url().includes('page='), 'a filter change goes back to page 1');
    await libChange(() => page.click('[data-owner=""]'));
    await rowsIs(100);
    // an address past the last page shows the last one
    await page.goto(BASE + '#/library/page=999');
    await rowsIs(39);
    ok(page.url().includes('page=2'), 'page=999 in the address: the last page, the address corrected');
    await libChange(() => page.click('[data-page="1"]'), 'offset=0');
    await rowsIs(100);
  }
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForFunction(() => scrollY === 0);
  await shot('lib-light');
  await toGames(); await inGames();

  // ── XSS: names with markup show as text ──
  await page.fill('[data-q]', 'Mallory');
  await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 1);
  ok(await total() === 1 && (await col(C.white))[0].startsWith('<img'), 'markup in a name shows as text');
  ok(await page.evaluate(() => !document.querySelector('.lib-table img')), 'no element made from a name');
  await page.fill('[data-q]', '');
  await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 100);

  // ── filters, each checked against the rows ──
  await typeIn('player', 'ericth', 'ericthered');
  ok(await page.inputValue('#lib-player') === 'ericthered', 'player: the suggestion picked fills the field');
  let whites = await col(C.white), blacks = await col(C.black);
  ok(whites.length > 0 && whites.every((w, i) => w.startsWith('ericthered') || blacks[i].startsWith('ericthered')), `player: every row has ericthered (${whites.length})`);
  ok(page.url().includes('player=ericthered'), 'player: the address has player=ericthered');
  ok((await page.locator('[data-filter="colour"]').count()) === 0, 'no colour filter');
  ok((await page.locator('.lib-frow').count()) === 2, 'the filters in two rows');
  const withPlayer = whites.length;
  await pick('result', 'Won');
  const res = await results();
  whites = await col(C.white);
  ok(res.length > 0 && res.length <= withPlayer && res.every((r, i) => r === (whites[i].startsWith('ericthered') ? '1–0' : '0–1')), `result Won: ericthered won every row (${res.length})`);
  const chips = await page.evaluate(() => [...document.querySelectorAll('.lib-table tbody tr')].map((tr) => [...tr.querySelectorAll('.c-score .sc')].map((p) => p.className + ':' + p.textContent).join('|')));
  ok(chips.length > 0 && chips.every((c, i) => c === (whites[i].startsWith('ericthered') ? 'sc sc-win:1|sc sc-loss:0' : 'sc sc-loss:0|sc sc-win:1')), "won: the winner's 1 in a green box, the loser's 0 in a red one");
  ok(await page.evaluate(() => [...document.querySelectorAll('.lib-table .pn')].every((p) => getComputedStyle(p).borderTopStyle === 'none' || getComputedStyle(p).borderTopColor === 'rgba(0, 0, 0, 0)')), 'the names have no boxes');
  const filteredUrl = page.url();
  await shot('lib-filtered');
  // reload keeps them
  await page.reload();
  await page.waitForSelector('.lib-table tbody tr'); await frames();
  ok(page.url() === filteredUrl, 'reload: same address');
  ok((await results()).length === res.length && (await page.textContent('[data-filter="result"]')).includes('Won') && await page.inputValue('#lib-player') === 'ericthered', 'reload: the filters and rows come back');
  // back goes to the filter before
  await libChange(() => page.goBack(), 'player=ericthered');
  ok(!page.url().includes('result=') && page.url().includes('player=ericthered'), 'back: the result filter is gone, the player stays');
  ok((await col(C.white)).length === withPlayer, 'back: the rows match the earlier filters');
  await libChange(() => page.goForward(), 'result=win');
  ok(page.url().includes('result=win'), 'forward: the result filter is back');
  await libChange(() => page.click('button.inl[data-clear]'));
  await countIs('139');
  ok((await count()).trim() === '139' && !page.url().includes('player='), 'Clear filters clears them');

  // the library drawn again (leave and come back twice): only the library on screen answers a change
  await page.goto(BASE + '#/guide'); await page.waitForSelector('.view-guide');
  await libChange(() => page.goBack());
  await page.goto(BASE + '#/guide'); await page.waitForSelector('.view-guide');
  await libChange(() => page.goBack());
  const reqs = [];
  const onReq = (r) => { if (r.url().includes('speed=')) reqs.push(r.url()); };
  page.on('request', onReq);
  await pick('speed', 'Blitz');
  page.off('request', onReq);
  ok(reqs.length === 1, `one request per change after the library was drawn again (${reqs.length})`);
  const speeds = await col(C.speed);
  ok(speeds.length > 0 && speeds.every((s) => s.startsWith('Blitz')), `speed Blitz: every row blitz (${speeds.length})`);
  await libChange(() => page.click('button.inl[data-clear]'));
  await countIs('139');
  await typeIn('opening', 'B');
  const ecos = await col(C.open);
  ok(ecos.length > 0 && ecos.every((o) => / B\d\d$/.test(o)), `opening "B" (an ECO code): every ECO starts with B (${ecos.length})`);
  ok(page.url().includes('opening=B'), 'opening: in the address');
  await page.evaluate(() => document.activeElement.blur());
  await libChange(() => page.click('button.inl[data-clear]'));
  await page.waitForFunction(() => document.querySelector('#lib-opening')?.value === '');
  ok(await page.inputValue('#lib-opening') === '', 'clearing empties the opening field');
  // nothing typed: the main families; typing: families first, then their variations
  await page.click('#lib-opening');
  await page.waitForFunction(() => { const m = [...document.querySelectorAll('#menu .mi')]; return m.length > 3 && m.every((x) => !x.textContent.includes(':')); });
  let items = await menuItems();
  ok(items.length > 3 && items.every((m) => !m.includes(':')), `opening, nothing typed: the families (${items.length}): ${items.slice(0, 3).join(' | ')}`);
  await shot('lib-opening-families');
  await page.keyboard.type('sicil');
  await page.waitForFunction(() => (document.querySelector('#menu .mi')?.textContent || '').startsWith('Sicilian Defense'));
  items = await menuItems();
  ok(items[0].startsWith('Sicilian Defense') && !items[0].includes(':') && items.slice(1).some((m) => m.startsWith('Sicilian Defense:')), 'opening "sicil": the family, then its variations');
  await libChange(() => page.locator('#menu .mi', { hasText: 'Sicilian Defense' }).first().click(), 'opening=');
  const sic = await col(C.open);
  ok(sic.length > 0 && sic.every((o) => o.startsWith('Sicilian Defense')), `opening Sicilian Defense: every row a Sicilian (${sic.length})`);
  await page.evaluate(() => document.activeElement.blur());
  await libChange(() => page.click('button.inl[data-clear]'));
  await countIs('139');
  await pick('source', 'Imported');
  ok((await count()).trim() === '139 of 139', 'source Imported: all 139 (every game here was imported)');
  await libChange(() => page.click('button.inl[data-clear]'));
  await countIs('139');
  // the date range: a slider with typed ends (2025 / 2025-03 / 2025-03-14); From fills in the start, To the end
  const dateFrom = page.locator('.lib-f-date .rng-typed input').nth(0);
  const dateTo = page.locator('.lib-f-date .rng-typed input').nth(1);
  await libChange(async () => { await dateFrom.fill('2026-11'); await dateFrom.press('Enter'); }, 'from=2026-11-01');
  await libChange(async () => { await dateTo.fill('2026-11-30'); await dateTo.press('Enter'); }, 'to=2026-11-30');
  const dates = await col(C.date);
  ok(await dateFrom.inputValue() === '2026-11-01', 'from: "2026-11" becomes 2026-11-01');
  ok(dates.length > 0 && dates.every((d) => d >= '2026-11-01' && d <= '2026-11-30'), `dates: every row in November 2026 (${dates.length})`);
  await page.evaluate(() => document.activeElement?.blur());
  await libChange(() => page.click('button.inl[data-clear]'));
  await page.waitForFunction(() => [...document.querySelectorAll('.lib-f-date .rng-typed input')].every((i) => i.value === ''));
  ok(await dateFrom.inputValue() === '', 'clear empties the date range');
  ok(!(await page.getAttribute('.lib-f-date .rng', 'class')).includes('narrow'), 'the date range is a slider at this width, not its typed fields alone');
  // the slider spans the library's months (the oldest game's to now); from and to in the address come up in it
  await page.goto(BASE + '#/library/from=2026-11-01&to=2026-11-30');
  await page.waitForFunction(() => document.querySelectorAll('.lib-f-date .rng-typed input')[1]?.value === '2026-11-30');
  ok(await dateFrom.inputValue() === '2026-11-01', 'from= and to= in the address: the range shows them');
  const span = () => page.evaluate(() => { const i = document.querySelector('.lib-f-date input[type=range]'); return Number(i.max) - Number(i.min); });
  ok(await until(async () => (await span()) > 12, 5000), 'the range spans the library\'s months (' + (await span()) + ')');
  // its first and last month are said from the start (the typed fields' placeholders, and under the track where a limit is set),
  // and setting a limit doesn't move them
  const rngEnds = () => page.evaluate(() => [...document.querySelectorAll('.lib-f-date .rng-typed input')].map((i) => i.placeholder).concat([...document.querySelectorAll('.lib-f-date .rng-end')].map((e) => e.textContent)));
  const ends0 = await rngEnds();
  ok(ends0.length === 4 && ends0.every((e) => /^\S+ \d{4}$/.test(e)) && ends0[0] === ends0[2] && ends0[1] === ends0[3], 'the date range says its first and last month before it is touched (' + ends0.slice(0, 2).join(' … ') + ')');
  const scaleOf = (sel) => page.evaluate((s) => { const r = document.querySelector(s), L = [...r.querySelectorAll('.rng-scale > span:not([hidden])')].filter((e) => getComputedStyle(e).visibility !== 'hidden' && e.textContent).map((e) => e.getBoundingClientRect()); return { kind: r.dataset.scale, ticks: r.querySelectorAll('.rng-marks i').length, labels: r.querySelectorAll('.rng-lab:not([hidden])').length, clash: L.some((a, i) => L.some((b, j) => j > i && a.left < b.right && b.left < a.right)) }; }, sel);
  const sc0 = await scaleOf('.lib-f-date .rng');
  ok((sc0.kind === 'month' || sc0.kind === 'year') && sc0.ticks > 0 && sc0.labels > 0 && !sc0.clash, `the date range draws its scale (${sc0.kind}: ${sc0.ticks} ticks, ${sc0.labels} labels, none over another)`);
  await libChange(async () => { await dateFrom.fill('2026-05'); await dateFrom.press('Enter'); }, 'from=2026-05-01');
  ok(JSON.stringify(await rngEnds()) === JSON.stringify(ends0), 'and a limit set in it leaves its ends where they were');
  await page.goto(BASE + '#/library/from=2026-11-01&to=2026-11-30');
  await page.waitForFunction(() => document.querySelectorAll('.lib-f-date .rng-typed input')[1]?.value === '2026-11-30');
  await page.evaluate(() => document.activeElement?.blur());
  await libChange(() => page.click('button.inl[data-clear]'));
  await page.keyboard.press('/');
  ok(await page.evaluate(() => document.activeElement.matches('[data-q]') && !!document.activeElement.closest('.lib-bar')), '/ focuses the search at the head of the games');
  const najdorf = page.waitForResponse((r) => /\/api\/library\?.*offset=/.test(r.url()) && r.url().includes('q=najdorf'));
  await page.keyboard.type('najdorf');
  await page.waitForFunction(() => location.hash.includes('q=najdorf'));
  await najdorf; await frames();
  const opens = await col(C.open);
  if (!opens.length) console.log('     najdorf debug:', page.url(), await count(), await page.inputValue('[data-q]'));
  ok(opens.length > 0 && opens.every((o) => /najdorf/i.test(o)), `filter "najdorf": every row a Najdorf (${opens.length})`);
  ok(page.url().includes('q=najdorf'), 'filter field: in the address');
  await page.fill('[data-q]', 'zzqqxx nothing');
  await page.waitForSelector('.lib-none');
  ok(await page.isVisible('.lib-none'), 'no match: "No games match" shows');
  await page.evaluate(() => document.activeElement.blur());
  await shot('lib-nomatch');
  await libChange(() => page.click('[data-clear]'));
  await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 100);
  ok(await total() === 100 && await page.inputValue('[data-q]') === '', '[ Clear filters ] brings every game back');

  // ── sorting ──
  const sorted = (a, dir) => a.every((x, i) => !i || (dir > 0 ? a[i - 1].localeCompare(x, undefined, { sensitivity: 'base' }) <= 0 : a[i - 1].localeCompare(x, undefined, { sensitivity: 'base' }) >= 0));
  const dateCol = await col(C.date);
  ok(sorted(dateCol, -1), 'default: newest first');
  await libChange(() => page.click('[data-sort="white"]'), 'sort=white');
  ok(sorted((await col(C.white)).map(bare), 1) && page.url().includes('sort=white'), 'sort White: A to Z');
  await libChange(() => page.click('[data-sort="white"]'), 'sort=-white');
  ok(sorted((await col(C.white)).map(bare), -1) && page.url().includes('sort=-white'), 'sort White again: Z to A');
  await libChange(() => page.click('[data-sort="whiteElo"]'), 'sort=-whiteElo');
  const elos = (await col(C.white)).map((x) => { const n = Number(eloOf(x)); return isFinite(n) ? n : 0; });
  const known = elos.filter(Boolean);
  const firstUnknown = elos.indexOf(0);
  ok(page.url().includes('sort=-whiteElo') && known.every((x, i) => !i || known[i - 1] >= x) && (firstUnknown < 0 || elos.slice(firstUnknown).every((x) => !x)), 'White\'s rating column (highest first, unknown last)');
  await libChange(() => page.click('[data-sort="result"]'), 'sort=result');
  ok(page.url().includes('sort=result'), 'the result column (between the players)');
  await libChange(() => page.click('[data-sort="black"]'), 'sort=black');
  ok(sorted((await col(C.black)).map(bare), 1), 'Black, A to Z');
  await libChange(() => page.click('[data-sort="plies"]'), 'sort=');
  const mv = (await col(C.moves)).map(Number);
  ok(mv.every((x, i) => !i || mv[i - 1] >= x), 'sort Moves: most first');
  await libChange(() => page.click('[data-sort="plies"]'), 'sort=plies');
  const mv2 = (await col(C.moves)).map(Number);
  ok(mv2.every((x, i) => !i || mv2[i - 1] <= x), 'the same column again: reversed (fewest first)');
  await libChange(() => page.click('[data-sort="date"]'));

  // ── a row opens its game ──
  await page.evaluate(() => document.activeElement.blur());
  const curHref = await page.getAttribute('.lib-table tbody tr:nth-child(2) a', 'href');
  await page.click('.lib-table tbody tr:nth-child(2) td:nth-child(4)');
  await page.waitForSelector('.bp-board .board');
  ok(page.url().endsWith(curHref), 'a click on a row opens its game');
  await page.goBack();
  await page.waitForSelector('.view-library .lib-table tbody tr');
  await page.click('.lib-table tbody tr:nth-child(3) td:nth-child(4)');
  await page.waitForSelector('.bp-board .board');
  ok(page.url().includes('#/analyse/'), 'a click on a row opens its game');
  ok(await page.evaluate(() => !document.querySelector('.lib-q')), 'the search is the library\'s alone');

  // ── the library keeps its place: left for another view and come back to (the tab), the same filters,
  //    page, rows and scroll; a reload starts from the address (the page too) ──
  {
    await lib('#/library/sort=white');
    await page.click('[data-page="2"]');
    await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 39);
    await page.evaluate(() => document.activeElement.blur());
    await page.evaluate(() => document.querySelector('.lib-table tbody tr[data-i="20"]').scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.waitForFunction(() => { const r = document.querySelector('.lib-table tbody tr[data-i="20"]')?.getBoundingClientRect(); return r && r.top >= 0 && r.bottom <= innerHeight; });
    const where = () => page.evaluate(() => ({ y: Math.round(scrollY), rows: document.querySelectorAll('.lib-table tbody tr').length, cur: document.querySelector('.lib-table tbody tr.cur')?.dataset.id || '', hash: location.hash, page: document.querySelector('[data-pager] [aria-current="page"]')?.textContent || '', mid: document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('tr')?.dataset.i }));
    const left = await where();
    ok(left.rows === 39 && left.page === '2' && left.y > 200, `the place: ${JSON.stringify(left)}`);
    await page.evaluate(() => { location.hash = '#/play'; });  // not a click on the tab: Playwright's click scrolls the page first (the bar is sticky)
    await page.waitForSelector('.view-play');
    await frames();
    await page.click('.tab[data-view="library"]');
    await page.waitForSelector('.view-library .lib-table tbody tr');
    await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 39);
    let back = await where();
    ok(back.hash === '#/library/sort=white&page=2' && back.page === '2' && back.rows === 39 && back.mid === left.mid && Math.abs(back.y - left.y) < 2, `Play, then the Library tab: the same filters, page, rows and place at once: ${JSON.stringify(back)}`);
    await page.waitForLoadState('networkidle');  // then fetched fresh, the place kept
    back = await where();
    ok(back.rows === 39 && Math.abs(back.y - left.y) < 2, `and still, once fetched fresh: ${JSON.stringify(back)}`);
    await page.evaluate(() => { location.hash = '#/settings'; });
    await page.waitForSelector('.view-settings');
    await page.evaluate(() => { location.hash = '#/library'; });
    await page.waitForSelector('.view-library .lib-table tbody tr');
    await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 39);
    back = await where();
    ok(back.hash === '#/library/sort=white&page=2' && back.page === '2' && back.rows === 39 && Math.abs(back.y - left.y) < 2, `Settings then the Library: the same: ${JSON.stringify(back)}`);
    await page.reload();
    await page.waitForSelector('.view-library .lib-table tbody tr');
    await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 39);
    back = await where();
    ok(back.hash === '#/library/sort=white&page=2' && back.page === '2' && back.rows === 39, `a reload: the filters and page (the address's), its rows: ${JSON.stringify(back)}`);
  }

  // ── your games and the others', engines as one player, ratings ──
  const call = (method, route, body) => page.evaluate(([m, r, b]) => fetch(r, { method: m, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then((x) => x.json().catch(() => null)), [method, route, body]);
  const BOTS = [
    '[Event "Casual"]\n[Date "2026.10.01"]\n[White "ericthered"]\n[Black "Stockfish 16 (2100)"]\n[Result "1-0"]\n\n1. e4 e5 1-0',
    '[Event "Casual"]\n[Date "2026.10.02"]\n[White "Stockfish (1800)"]\n[Black "ericthered"]\n[Result "0-1"]\n\n1. d4 d5 0-1',
    '[Event "Casual"]\n[Date "2026.10.03"]\n[White "knightowl"]\n[Black "lichess AI level 6"]\n[Result "0-1"]\n\n1. c4 e5 0-1',
  ].join('\n\n');
  const botIds = (await call('POST', '/api/games/import', { pgn: BOTS })).added;
  ok(botIds.length === 3, 'three games with engines imported');
  await lib();
  await page.reload();
  await page.waitForFunction(() => /Which imported games are yours/.test(document.querySelector('[data-names]')?.textContent || ''));
  ok((await page.textContent('[data-owner="mine"]')).includes('0') && /Which imported games are yours/.test(await page.textContent('[data-names]')), 'no names yet: none of yours, and the library asks');
  await call('PATCH', '/api/settings', { names: ['EricTheRed'] });
  await page.reload();  // the page reads the settings as it starts
  await page.waitForFunction(() => /Your games\s*\d+/.test(document.querySelector('[data-owners]')?.textContent || ''));
  const tabs = await page.textContent('[data-owners]');
  const mineN = Number(/Your games\s*(\d+)/.exec(tabs)?.[1]), othersN = Number(/Other games\s*(\d+)/.exec(tabs)?.[1]);
  ok(mineN > 0 && mineN + othersN === 142, `the tabs: ${mineN} yours + ${othersN} others = 142`);
  ok((await page.textContent('[data-names]')).includes('EricTheRed'), 'beside the tabs: who you play as');
  await libChange(() => page.click('[data-owner="mine"]'), 'owner=mine');
  const mineRows = await page.evaluate(() => [...document.querySelectorAll('.lib-table tbody tr')].map((tr) => ({
    mine: tr.classList.contains('r-mine'), bot: tr.classList.contains('r-bot'), you: tr.querySelector('.you')?.textContent,
    plain: getComputedStyle(tr).backgroundColor === getComputedStyle(document.body).backgroundColor || getComputedStyle(tr).backgroundColor === 'rgba(0, 0, 0, 0)',
    bold: [tr.cells[0], ...tr.querySelectorAll('.pn')].some((e) => +getComputedStyle(e).fontWeight >= 600),
  })));
  ok(page.url().includes('owner=mine') && mineRows.length === mineN && mineRows.every((r) => r.mine && r.you === 'ericthered' && r.plain), `Your games: every row plain, ericthered marked as your side (${mineRows.length})`);
  ok(mineRows.filter((r) => r.bot).length === 2 && mineRows.every((r) => !r.bold), 'Your games: the two against Stockfish plain too; no date or name is bold');
  await shot('lib-mine');
  await libChange(() => page.click('[data-owner="others"]'), 'owner=others');
  ok(page.url().includes('owner=others') && await page.evaluate(() => [...document.querySelectorAll('.lib-table tbody tr:not(.cur)')].every((tr) => !tr.classList.contains('r-mine') && !/^rgba\(0, 0, 0, 0\)$/.test(getComputedStyle(tr).backgroundColor) && getComputedStyle(tr).backgroundColor !== getComputedStyle(document.body).backgroundColor)), 'Other games: every row grey');
  await libChange(() => page.click('[data-owner=""]'));
  ok(!page.url().includes('owner='), 'All games');
  // Stockfish is one player, whatever its strength
  await page.click('#lib-player');
  await page.keyboard.type('stock');
  await page.waitForFunction(() => /^Stockfish/.test(document.querySelector('#menu .mi')?.textContent || ''));
  items = await menuItems();
  ok(items.length === 1 && /^Stockfish/.test(items[0]) && /bot/i.test(items[0]), `player "stock": one Stockfish, marked bot (${items.join(' | ')})`);
  await libChange(() => page.locator('#menu .mi', { hasText: 'Stockfish' }).first().click(), 'player=');
  const sf = await page.evaluate(() => [...document.querySelectorAll('.lib-table tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.trim())));
  ok(sf.length === 2 && sf.every((r) => r.some((x) => x.includes('Stockfish') && x.includes('Bot'))), 'Stockfish: both games, the name alone, marked Bot');
  ok(sf.map((r) => eloOf(r[C.white]) || eloOf(r[C.black])).sort().join() === '1800,2100', 'Stockfish: its strength in the rating column (1800, 2100)');
  await page.evaluate(() => document.activeElement.blur());
  await libChange(() => page.click('button.inl[data-clear]'));
  await countIs('142');
  await libChange(() => page.fill('[data-q]', 'lichess ai'), 'q=lichess');
  const ai = await page.evaluate(() => { const tr = document.querySelector('.lib-table tbody tr'); return { cells: [...tr.children].map((td) => td.textContent.trim()), cls: tr.className }; });
  ok(ai.cells[C.black].startsWith('Lichess AI') && /Bot/.test(ai.cells[C.black]) && eloOf(ai.cells[C.black]) === 'Level 6' && ai.cls.includes('r-bot') && !ai.cls.includes('r-mine'), 'Lichess AI: one player, its level as the rating, the grey (others\' bot) row');
  await page.fill('[data-q]', '');
  await countIs('142');
  for (const id of botIds) await call('DELETE', '/api/games/' + id);
  await call('PATCH', '/api/settings', { names: [] });

  // ── the game viewer ──
  const G = await page.evaluate(() => fetch('/api/games/li-Qw3rTy12').then((r) => r.json()));
  await page.goto(BASE + '#/analyse/li-Qw3rTy12');
  await page.waitForSelector('.bp-board .board .b-pieces .pc');
  await page.evaluate(() => {
    // what the board shows (once still): square → piece, from each piece's transform, for either orientation
    window.T = {
      board: () => document.querySelector('.bp-board .board'),
      shown() {
        const b = this.board(), black = b.dataset.orientation === 'black', out = {};
        for (const el of b.querySelectorAll('.b-pieces .pc:not(.out)')) {
          const m = /translate\(([-\d.]+)%, ([-\d.]+)%\)/.exec(el.style.transform);
          const x = Math.round(+m[1] / 100), y = Math.round(+m[2] / 100);
          const sq = black ? 'hgfedcba'[x] + (y + 1) : 'abcdefgh'[x] + (8 - y);
          const code = el.querySelector('use').getAttribute('href').split('#')[1];
          out[sq] = (out[sq] ? out[sq] + '+' : '') + code;
        }
        return out;
      },
      want(fen) {
        const out = {};
        fen.split(' ')[0].split('/').forEach((row, r) => {
          let f = 0;
          for (const ch of row) {
            if (/\d/.test(ch)) { f += +ch; continue; }
            out['abcdefgh'[f] + (8 - r)] = (ch === ch.toUpperCase() ? 'w' : 'b') + ch.toUpperCase();
            f++;
          }
        });
        return out;
      },
      matches(fen) {
        const a = this.want(fen), b = this.shown();
        const bad = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);
        return bad.length ? 'mismatch ' + bad.map((k) => `${k}:${a[k]}/${b[k]}`).join(' ') : 'same';
      },
      settled() {
        return new Promise((r) => {
          const t0 = performance.now();
          const tick = () => (this.board().getAnimations({ subtree: true }).length && performance.now() - t0 < 4000 ? requestAnimationFrame(tick) : r());
          tick();
        });
      },
      center(sq) {
        const b = this.board(), r = b.getBoundingClientRect(), s = r.width / 8, black = b.dataset.orientation === 'black';
        const f = sq.charCodeAt(0) - 97, rk = +sq[1] - 1;
        const x = black ? 7 - f : f, y = black ? rk : 7 - rk;
        return { x: r.left + (x + 0.5) * s, y: r.top + (y + 0.5) * s };
      },
    };
  });
  const matches = (fen) => page.evaluate((fen) => T.matches(fen), fen);
  const settle = () => page.evaluate(() => T.settled());
  const fenAt = (n) => (n ? G.plies[n - 1].fen : G.start);
  const strip = (w) => page.textContent(`[data-strip="${w}"]`);
  ok(await matches(G.start) === 'same', 'game: the start position');
  ok((await strip('top')).includes('ericthered') && (await strip('bottom')).includes('knightowl'), 'strips: Black above, White below');
  ok((await strip('bottom')).includes('5:00') && (await strip('bottom')).includes('1695'), 'strips: name, Elo and the starting clock');
  ok(await page.evaluate(() => document.querySelectorAll('.an-moves .lab-mark').length) > 0, 'move list: Book marks after the book moves');
  const open0 = await page.textContent('[data-open]');
  // one step: the book badge on the destination square
  await page.keyboard.press('ArrowRight');
  await settle();
  await page.waitForSelector('.bp-board .b-badge .lab-mark');
  ok(await page.evaluate(() => !!document.querySelector('.bp-board .b-badge .lab-mark')), 'step 1: a book badge on e4');
  ok(await page.getAttribute('.bp-board .b-badge', 'data-sq') === 'e4', 'the badge sits on the destination square');
  // fast: → held down
  for (let i = 0; i < 18; i++) { await page.keyboard.press('ArrowRight'); await wait(35); }  // the step rate under test (→ held down)
  await settle();
  ok(await matches(fenAt(19)) === 'same', 'fast → ×18: the board matches ply 19 (' + await matches(fenAt(19)) + ')');
  const open19 = await page.textContent('[data-open]');
  ok(open0 !== open19 && /Najdorf/.test(open19), `opening name changes with the ply: "${open0}" → "${open19}"`);
  for (let i = 0; i < 9; i++) { await page.keyboard.press('ArrowLeft'); await wait(20); }  // the step rate under test (← held down)
  await settle();
  ok(await matches(fenAt(10)) === 'same', 'fast ← ×9: ply 10');
  const open4 = await (async () => { for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft'); await settle(); return page.textContent('[data-open]'); })();
  ok(open4 !== open19, `opening name at ply 4: "${open4}"`);
  await page.keyboard.press('End');
  await settle();
  ok(await matches(fenAt(G.plies.length)) === 'same', 'End: the last position');
  ok((await strip('bottom')).includes('0:02.1') && (await strip('top')).includes('2:20'), 'clocks at the last ply: 0:02.1 (tenths) and 2:20');
  await page.keyboard.press('Home');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowUp');
  await settle();
  ok(await matches(G.start) === 'same', 'Home, End, ↑ quickly: the start, no stray pieces');
  ok(await page.evaluate(() => T.board().querySelectorAll('.b-pieces .pc:not(.out)').length) === 32, '32 piece elements, no strays');
  await page.keyboard.press('ArrowDown');
  await settle();
  ok(await matches(fenAt(G.plies.length)) === 'same', '↓: the end');
  // flip
  await page.keyboard.press('f');
  await settle();
  ok(await page.evaluate(() => T.board().dataset.orientation) === 'black', 'f: flipped');
  ok((await strip('bottom')).includes('ericthered'), 'flip: the strips swap with the board');
  ok(await matches(fenAt(G.plies.length)) === 'same', 'flip: pieces where they belong');
  await page.keyboard.press('ArrowLeft');
  await settle();
  ok(await page.evaluate(() => T.board().dataset.orientation) === 'black', 'stepping keeps the orientation');
  await page.keyboard.press('f');
  await settle();
  await page.click('[data-go="arrows"]');
  await page.evaluate(() => scrollTo(0, 0));
  ok(await page.evaluate(() => document.querySelector('[data-go="arrows"]').getAttribute('aria-pressed')) === 'false', 'the Arrows button: your arrows off');
  await page.click('[data-go="arrows"]');
  await page.evaluate(() => scrollTo(0, 0));
  // a comment under the move list (5... Nxd5?! has none here; the annotated game does: checked below)
  // explore: from ply 4 play c2-c3 on the board
  await page.keyboard.press('Home');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await settle();
  const click = async (sq) => { const p = await page.evaluate((s) => T.center(s), sq); await page.mouse.click(p.x, p.y); await settle(); };
  await click('c2');
  await click('c3');
  await settle();
  ok(await page.evaluate(() => [...document.querySelectorAll('.ml-var > :not(.ml-vact)')].map((e) => e.textContent).join('')) === '3.c3', 'explore: a variation "3. c3" under the move it replaces');
  ok(await page.evaluate(() => document.querySelector('.ml-var .ml-vact')?.textContent.trim()) === 'Save variation', 'explore: the variation offers Save variation');
  ok(await page.isVisible('[data-varrow]'), 'explore: "Back to game" shows');
  ok(await matches('rnbqkbnr/pp2pppp/3p4/2p5/4P3/2P2N2/PP1P1PPP/RNBQKB1R b KQkq - 0 3') === 'same', 'explore: the board shows the variation');
  await click('g8');
  await click('f6');
  await settle();
  ok(await page.evaluate(() => document.querySelectorAll('.ml-var .ml-vm').length) === 2, 'explore: the variation grows (3. c3 Nf6)');
  await shot('an-variation');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await settle();
  ok(await matches(fenAt(4)) === 'same' && !(await page.isVisible('[data-varrow]')), '← ← walks back into the mainline (ply 4)');
  await page.keyboard.press('ArrowRight');
  await settle();
  ok(await matches(fenAt(5)) === 'same', '→ then follows the game (3. d4)');
  await page.click('.ml-vm[data-vi="2"]');
  await settle();
  ok(await page.isVisible('[data-varrow]'), 'a click on a variation move goes back into it');
  await page.click('[data-go="back"]');
  await settle();
  ok(await matches(fenAt(4)) === 'same', '[ Back to game ]: the position it left from');
  // headers
  const info = await page.textContent('.an-info');
  ok(/Rated Blitz game/.test(info) && /28 Nov 2026/.test(info) && /time forfeit/.test(info) && /5\+3/.test(info), 'headers: event, date, result + termination, time control');
  ok(await page.getAttribute('.an-info a.an-link', 'href') === 'https://lichess.org/Qw3rTy12', 'headers: an http(s) site is a link');
  await page.keyboard.press('End');
  await settle();
  await page.evaluate(() => scrollTo(0, 0));
  await shot('an-light');

  // the annotated game: a pre-game comment, ply comments, and a site that isn't a link
  const ids = await page.evaluate(() => fetch('/api/library?q=Silver').then((r) => r.json()).then((j) => j.rows.map((r) => r.id)));
  await page.goto(BASE + '#/analyse/' + ids[0]);
  await page.waitForFunction(() => /Annotated by hand/.test(document.querySelector('.an-info')?.textContent || ''));
  ok(/Annotated by hand/.test(await page.textContent('.an-info')), 'annotated: the pre-game comment');
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight');
  // this game has comments, glyphs and a variation inside a variation, so Analyse shows its tree (the analysetree suite
  // checks that); the comment is in the tree and the box under the move list stays empty
  await page.waitForSelector('.an-moves .movetree .mt-m.cur');
  ok(await page.evaluate(() => document.querySelector('.an-moves .mt-m.cur')?.firstChild?.textContent) === 'a6' && (await page.textContent('.an-moves')).includes('The Najdorf.'), 'annotated: the comment of the current ply is in the tree, at its move');
  ok(!(await page.isVisible('[data-note]')), 'annotated: the box under the move list is empty (the tree prints the comments)');
  await page.keyboard.press('ArrowRight');
  await anSettled();
  ok(await page.evaluate(() => document.querySelector('.an-moves .mt-m.cur')?.firstChild?.textContent) === 'Be3', 'annotated: → goes on in the tree');
  const xss = await page.evaluate(() => fetch('/api/library?q=Mallory').then((r) => r.json()).then((j) => j.rows[0].id));
  await page.goto(BASE + '#/analyse/' + xss);
  await page.waitForFunction(() => /javascript:alert/.test(document.querySelector('.an-info')?.textContent || ''));
  ok(!(await page.$('.an-info a.an-link')) && /javascript:alert/.test(await page.textContent('.an-info')), 'a javascript: site is shown as text, not a link');
  ok(await page.evaluate(() => !document.querySelector('.an-strip img')) && (await strip('bottom')).includes('<img'), 'markup in a player name shows as text');

  // the black-first game from a FEN
  const fenGame = await page.evaluate(() => fetch('/api/library?q=Student').then((r) => r.json()).then((j) => j.rows[0].id));
  const FG = await page.evaluate((id) => fetch('/api/games/' + id).then((r) => r.json()), fenGame);
  await page.goto(BASE + '#/analyse/' + fenGame);
  await page.waitForSelector('.an-moves');
  ok(await matches(FG.start) === 'same', 'black-first FEN game: its start position');
  ok(/^40\.?…e1=Q/.test((await page.textContent('.an-moves')).replace(/\s+/g, '')), 'black-first: "40. … e1=Q" in the move list');
  await page.keyboard.press('End');
  await settle();
  ok(await matches(FG.plies[FG.plies.length - 1].fen) === 'same', 'black-first: End matches the last position');
  ok((await page.textContent('[data-open]')).trim() === '' && (await strip('top')).includes('Teacher'), 'black-first: no opening name; players shown');

  // ── Paste FEN → the free board ──
  await lib();
  const FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
  await openImport();
  await page.locator('#menu .mi', { hasText: 'Paste FEN' }).dispatchEvent('click');  // a scroll while Playwright aims closes the menu (fails the same on the commit before)
  await page.fill('dialog.imp-dlg input', 'not a fen');
  await page.keyboard.press('Enter');
  await page.waitForSelector('dialog .imp-bad');
  ok(await page.isVisible('dialog .imp-bad'), 'Paste FEN: a bad FEN asks again, saying why');
  await page.fill('dialog.imp-dlg input', FEN.split(' ').slice(0, 4).join(' '));  // without the counters
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => location.hash.startsWith('#/analyse/fen/'));
  await page.waitForSelector('.bp-board .board');
  const FEN0 = FEN.replace(/ 2 3$/, ' 0 1');  // the counters it was missing are filled in
  ok(decodeURIComponent(page.url()).includes('#/analyse/fen/' + FEN0), 'Paste FEN: #/analyse/fen/<FEN> (' + decodeURIComponent(page.url()) + ')');
  await page.evaluate(() => { window.T.board = () => document.querySelector('.bp-board .board'); });
  ok(await matches(FEN) === 'same', 'free board: the pasted position');
  ok(await page.isVisible('[data-go="play"]'), 'free board: [ Play from here ]');
  await click('f1');
  await click('b5');
  await settle();
  ok((await page.textContent('.an-moves')).includes('Bb5') && !(await page.isVisible('[data-varrow]')), 'free board: a move extends its line');
  await page.waitForFunction(() => /Ruy Lopez/.test(document.querySelector('[data-open]')?.textContent || ''));
  ok(/Ruy Lopez/.test(await page.textContent('[data-open]')), 'free board: the opening is named by position (Ruy Lopez)');
  await page.click('[data-go="play"]');
  await page.waitForFunction(() => location.hash.startsWith('#/play/fen/'));
  ok(decodeURIComponent(page.url()).includes('#/play/fen/r1bqkbnr/pppp1ppp/2n5/1B2p3'), '[ Play from here ] → #/play/fen/<FEN>');
  await page.goto(BASE + '#/analyse');
  await page.waitForSelector('.bp-board .board');
  // Analyse keeps the board it was left with (the analysis suite checks that); New analysis starts afresh
  await page.evaluate(() => document.activeElement?.blur());
  await page.click('.an-new');
  await page.waitForSelector('.an-hint');
  await page.waitForFunction(() => /starting position/.test(document.querySelector('[data-open]')?.textContent || ''));
  ok(await page.isVisible('.an-hint') && (await page.textContent('[data-open]')).includes('starting position'), 'New analysis: the free board at the start, with a pointer to the library');
  await page.goto(BASE + '#/analyse/no-such-game');
  await page.waitForFunction(() => /no-such-game/.test(document.querySelector('.bp-wait')?.textContent || ''));
  ok(/no-such-game/.test(await page.textContent('.bp-wait')), 'a missing game says so: ' + (await page.textContent('.bp-wait')).trim().split('\n')[0]);

  // ── a single pasted game opens directly ──
  await lib();
  await openImport();
  await page.locator('#menu .mi', { hasText: 'Paste PGN' }).dispatchEvent('click');
  await page.fill('dialog .imp-ta', '[White "Solo"]\n[Black "Opener"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0\n');
  await page.click('dialog .ask-row .do');
  await page.waitForFunction(() => location.hash.includes('#/analyse/im-'));
  await page.waitForFunction(() => /Solo/.test(document.querySelector('[data-strip="bottom"]')?.textContent || ''));
  ok(page.url().includes('#/analyse/im-') && (await strip('bottom')).includes('Solo'), 'one game pasted: it opens');

  // ── delete with confirm ──
  await page.click('[data-go="delete"]');
  await page.waitForSelector('dialog.ask');
  await shot('an-delete');
  await page.click('dialog.ask .do.stop');
  await page.waitForFunction(() => /#\/library(\/|$)/.test(location.hash) && /deleted/.test(document.querySelector('.toast')?.textContent || ''));
  ok(/#\/library(\/|$)/.test(page.url()) && /deleted/.test(await toast()), 'delete: back to the library with a toast');
  ok((await libTotalNow()) === 139, 'delete: the game is gone (139 again)');

  // ── ticking games: a click, a shift-click's range, the header's box, Select all matching ──
  await lib();
  const ticked = () => page.$$eval('.lib-table tbody tr [data-tick]', (bs) => bs.filter((b) => b.checked).length);
  const selText = () => page.textContent('[data-sel]');
  const libTotal = async (q = '') => (await page.evaluate(async (q) => (await (await fetch('/api/library?limit=1' + q)).json()).total, q));
  const all = await libTotal();
  ok(await page.isHidden('[data-sel]'), 'nothing ticked: no selection bar');
  await page.click('.lib-table tbody tr:nth-child(1) [data-tick]');
  ok(await page.isVisible('[data-sel]') && /^1 selected/.test(await selText()) && !page.url().includes('#/analyse/'), 'a tick: "1 selected", the game not opened');
  await page.click('.lib-table tbody tr:nth-child(5) [data-tick]', { modifiers: ['Shift'] });
  ok(await ticked() === 5 && /^5 selected/.test(await selText()), 'shift-click: the range, 5 ticked');
  ok((await page.$$('.lib-table tbody tr.sel')).length === 5, 'the ticked rows are marked');
  // Analyse all selected (and a with games ticked): the ticked games' ids, with the filters and the sort, to the analyse route
  {
    const sent = [];
    await page.route('**/api/analyse-all', (r) => { sent.push(r.request().postDataJSON()); r.fulfill({ status: 200, contentType: 'application/json', body: '{"queued":3}' }); });
    const five = await page.$$eval('.lib-table tbody tr.sel', (trs) => trs.map((tr) => tr.dataset.id));
    ok(/Analyse all selected/.test(await selText()) && !/Analyse selected/.test(await selText()) && /Analyse the ticked games/.test(await page.getAttribute('[data-sel-analyse]', 'data-tip')), 'the bar: Analyse all selected, with its tip');
    ok(!(await page.getAttribute('[data-sel-analyse]', 'aria-disabled')) && !(await page.locator('[data-sel-analyse]').evaluate((b) => b.classList.contains('off'))), 'the bar: Analyse all selected is available with 5 ticked');
    ok(await page.locator('[data-analyse-all]').count() === 0 && !/Analyse all\b(?! selected)/.test(await page.textContent('.lib-act')), 'the big Analyse all button is gone: the queue\'s line stands alone');
    await page.click('[data-sel-analyse]');
    await until(() => sent.length === 1);
    ok(sent.length === 1 && [...sent[0].ids].sort().join() === [...five].sort().join() && sent[0].sort, 'Analyse all selected: the 5 ticked games\' ids and the sort: ' + JSON.stringify(sent[0]));
    await page.waitForFunction(() => document.querySelector('.toast')?.textContent.trim() === '3 games queued for analysis.');
    ok((await toast()) === '3 games queued for analysis.', 'its toast: ' + await toast());
    await page.unroute('**/api/analyse-all');
  }
  await page.evaluate(() => document.activeElement.blur());
  await page.click('.lib-table tbody tr:nth-child(7) [data-tick]');
  ok(await ticked() === 6 && await page.isChecked('.lib-table tbody tr:nth-child(7) [data-tick]'), 'a seventh row ticked: 6 ticked');
  await page.click('[data-sel-clear]');
  ok(await ticked() === 0 && await page.isHidden('[data-sel]'), 'Untick: none ticked, the bar goes');
  await page.click('[data-tick-page]');
  ok(await ticked() === 100 && /^100 selected/.test(await selText()), 'the header\'s box: every row on screen (100)');
  ok(!(await page.getAttribute('[data-sel-analyse]', 'aria-disabled')), 'exactly 100 ticked: Analyse all selected is still available');
  ok(new RegExp(`Select all ${all} matching`).test(await selText()), `the bar offers "Select all ${all} matching"`);
  await page.locator('[data-sel]').scrollIntoViewIfNeeded();
  await frames();
  await snap(page, OUT + 'lib-selection.png');
  await page.click('[data-sel-all]');
  await page.waitForFunction((n) => new RegExp('^' + n.toLocaleString('en') + ' selected').test(document.querySelector('[data-sel]')?.textContent || ''), all);
  ok(new RegExp(`^${all.toLocaleString('en')} selected`).test(await selText()) && !(await page.$('[data-sel-all]')), `Select all matching: ${all} selected`);
  // over 100 ticked, Analyse all selected is unavailable: aria-disabled (not disabled, so the tip shows), dimmed, the
  // tip says why, and a click only says so
  {
    let posted = 0;
    await page.route('**/api/analyse-all', (r) => { posted++; r.fulfill({ status: 200, contentType: 'application/json', body: '{"queued":0}' }); });
    const btn = page.locator('[data-sel-analyse]');
    ok(all > 100 && (await btn.getAttribute('aria-disabled')) === 'true' && !(await btn.evaluate((b) => b.disabled)) && await btn.evaluate((b) => b.classList.contains('off')), `over 100 ticked (${all}): Analyse all selected is aria-disabled and dimmed, not disabled`);
    ok((await btn.getAttribute('data-tip')) === 'Analyse at most 100 games at a time: untick some', 'its tip says why: ' + await btn.getAttribute('data-tip'));
    await btn.click({ force: true });  // (Playwright waits for a button that isn't aria-disabled: this one stays clickable on purpose)
    await page.waitForFunction(() => /^Analyse at most 100 games at a time: untick some/.test(document.querySelector('.toast')?.textContent || ''));
    ok(posted === 0 && /^Analyse at most 100 games at a time: untick some\.?$/.test((await toast()).trim()), 'a click only toasts the sentence, no request: ' + await toast());
    await page.unroute('**/api/analyse-all');
  }
  await page.click('[data-sel-clear]');
  ok(await page.isHidden('[data-sel]'), 'Clear: none');
  // a filter clears the ticks
  await page.click('.lib-table tbody tr:nth-child(2) [data-tick]');
  await toGames(); await inGames();
  await pick('result', 'Drawn');
  ok(await page.isHidden('[data-sel]'), 'a filter changed: the ticks go');
  await libChange(() => page.click('button.inl[data-clear]'));
  await countIs('139');

  // ── favourites: the bar's ★ Favourite, the Favourites filter with its count, a row's star ──
  const firstIds = await page.$$eval('.lib-table tbody tr', (trs) => trs.slice(0, 3).map((tr) => tr.dataset.id));
  await page.click('.lib-table tbody tr:nth-child(1) [data-tick]');
  await page.click('.lib-table tbody tr:nth-child(3) [data-tick]', { modifiers: ['Shift'] });
  await page.click('[data-sel-fav]');
  await page.waitForFunction(() => /3 games are favourites/.test(document.querySelector('.toast')?.textContent || ''));
  ok(/3 games are favourites/.test(await toast()), '★ Favourite: ' + await toast());
  ok((await page.$$eval('.lib-table tbody tr', (trs) => trs.slice(0, 3).every((tr) => tr.querySelector('.lib-star.on')?.textContent === '★'))), 'their stars are filled');
  ok(await libTotal('&favourite=yes') === 3, 'the server has them: favourite=yes finds 3');
  await page.click('[data-sel-clear]');
  await libChange(() => page.click('[data-fav-filter]'), 'favourite=yes');
  await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 3);
  ok(page.url().includes('favourite=yes') && await total() === 3, 'the Favourites filter: in the address, 3 rows');
  ok((await page.textContent('[data-fav-n]')).trim() === '3', 'the filter says how many: 3');
  await page.click('.lib-table tbody tr:nth-child(1) [data-star]');
  await page.waitForFunction(() => /No longer a favourite/.test(document.querySelector('.toast')?.textContent || ''));
  await page.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 2);
  ok(/No longer a favourite/.test(await toast()) && await total() === 2, 'a row\'s star: no longer a favourite, 2 rows');
  ok(!page.url().includes('#/analyse/'), 'the star doesn\'t open the game');
  await libChange(() => page.click('[data-fav-filter]'));
  await countIs('139');
  await page.click('.lib-table tbody tr:nth-child(1) [data-star]');
  await page.waitForFunction(() => /A favourite now/.test(document.querySelector('.toast')?.textContent || ''));
  ok(await libTotal('&favourite=yes') === 3 && /A favourite now/.test(await toast()), 'a row\'s star: a favourite now');

  // ── deleting ticked games: asks first; Cancel keeps them ──
  const before = await libTotal();
  await page.click('.lib-table tbody tr:nth-child(4) [data-tick]');
  await page.click('.lib-table tbody tr:nth-child(5) [data-tick]');
  const gone = await page.$$eval('.lib-table tbody tr.sel', (trs) => trs.map((tr) => tr.dataset.id));
  ok((await page.getAttribute('[data-sel-del]', 'data-tip')).includes('Live sync'), 'Delete\'s tip says synced games stay');
  await page.click('[data-sel-del]');
  await page.waitForSelector('dialog.ask');
  const ask = await page.textContent('dialog.ask');
  ok(/Delete 2 games\?/.test(ask) && !/synced games will stay/.test(ask), 'Delete asks first: ' + ask.replace(/\s+/g, ' ').slice(0, 60));
  await page.click('dialog.ask .ask-row .bk');
  await page.waitForSelector('dialog.ask', { state: 'hidden' });
  ok(await libTotal() === before && await ticked() === 2, 'Cancel: nothing deleted, still ticked');
  await page.click('[data-sel-del]');
  await page.waitForSelector('dialog.ask');
  await page.click('dialog.ask .do.stop');
  await page.waitForFunction(() => /2 games deleted/.test(document.querySelector('.toast')?.textContent || ''));
  ok(/2 games deleted/.test(await toast()) && await libTotal() === before - 2, '− Delete: "2 games deleted.", 2 fewer');
  ok(!(await page.$(`.lib-table tbody tr[data-id="${gone[0]}"]`)) && await page.isHidden('[data-sel]'), 'they leave the table, the ticks go');

  // ── the star in Analyse ──
  await page.goto(BASE + '#/analyse/' + encodeURIComponent(firstIds[1]));
  await page.waitForSelector('[data-go="star"]');
  ok((await page.textContent('[data-go="star"]')) === '★' && await page.getAttribute('[data-go="star"]', 'aria-pressed') === 'true', 'Analyse: a favourite\'s star is filled');
  await page.click('[data-go="star"]');
  await page.waitForFunction(() => document.querySelector('[data-go="star"]')?.textContent === '☆');
  ok((await page.textContent('[data-go="star"]')) === '☆' && /No longer a favourite/.test(await toast()), 'Analyse: the star unfavourites it');
  await page.click('[data-go="star"]');
  await page.waitForFunction(() => document.querySelector('[data-go="star"]')?.textContent === '★');
  ok((await page.textContent('[data-go="star"]')) === '★' && (await page.evaluate(async (id) => (await (await fetch('/api/games/' + encodeURIComponent(id))).json()).row.favourite, firstIds[1])), 'the star: a favourite again');
  await snap(page, OUT + 'an-star.png');

  // ── Home, the title page (a wide window): its own view, the one the app opens on. It rests as the title and its text;
  //    a click on the page, or on the name in the top bar from any view, plays the board: drawn, filled, and the
  //    opening of a famous game, from one side, its pieces hopping into place; then an info button with the opening
  //    and the game. Arriving any other way shows the resting page ──
  {
    const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const p = await c.newPage();
    watch(p, { errors });
    const st = () => p.evaluate(() => { const s = document.querySelector('.hm'); return s && { state: s.dataset.state, game: s.dataset.game, side: s.dataset.side, fen: s.dataset.fen }; });
    const state = async () => (await st())?.state;
    const playing = (s) => ['drawing', 'filling', 'hopping'].includes(s);
    const reachDone = (ms = 15000) => until(async () => (await state()) === 'done', ms, 80);
    // the pieces standing on the board (fully shown), as code@square read from where they are on screen, and the
    // pieces the position (data-fen) has on the four ranks shown
    const placed = (q = p) => q.evaluate(() => {
      const s = document.querySelector('.hm'), r = s.getBoundingClientRect(), cell = r.width / 8, side = s.dataset.side;
      const got = [], want = [];
      for (const e of document.querySelectorAll('.hm-p')) {
        if (+getComputedStyle(e).opacity < 0.99) continue;
        const b = e.getBoundingClientRect(), i = Math.floor((b.left + b.width / 2 - r.left) / cell), row = Math.floor((b.top + b.height / 2 - r.top) / cell);
        const f = side === 'w' ? i : 7 - i, rank = side === 'w' ? 4 - row : 5 + row;
        got.push(e.dataset.code + '@' + ('abcdefgh'[f] || '?') + rank);
      }
      s.dataset.fen.split(' ')[0].split('/').forEach((row, ri) => {
        let f = 0;
        for (const ch of row) {
          if (/\d/.test(ch)) { f += +ch; continue; }
          const rank = 8 - ri;
          if (side === 'w' ? rank <= 4 : rank >= 5) want.push((ch === ch.toUpperCase() ? 'w' : 'b') + ch.toUpperCase() + '@' + 'abcdefgh'[f] + rank);
          f++;
        }
      });
      return { got: got.sort().join(' '), want: want.sort().join(' ') };
    });
    const infoShown = (q = p) => q.evaluate(() => { const b = document.querySelector('.hm-i'); return !!b && !b.hidden && b.getBoundingClientRect().width > 0; });
    await p.goto(BASE);
    await p.waitForSelector('.view-home .hm', { state: 'attached' });
    await wait(600);
    ok((await state()) === 'idle' && !(await p.$('.hm-p')) && !(await infoShown()), 'the app opens on Home: it rests as just the title and its text, no board drawn (data-state idle), no info button');
    ok((await p.title()) === 'Eric\'s Castle' && !(await p.$('.tab[aria-current="page"]')) && !(await p.$('.view-home .lib-table, .view-home [data-lib]')), 'Home: the name alone in the window\'s title, no tab current, none of the Library on it');
    ok(await p.evaluate(() => { const h = document.querySelector('.hero'); return Math.abs(h.offsetHeight - (innerHeight - document.getElementById('top').offsetHeight)) < 2; }), 'the title page fills the window');
    ok(/^\d+ games · newest from /.test(await p.textContent('[data-summary]')) && await p.getAttribute('[data-summary] a', 'href') === '#/explorer', 'the library in a line under the title: ' + await p.textContent('[data-summary]'));
    ok(await p.evaluate(() => getComputedStyle(document.querySelector('.view-home')).cursor === 'pointer' && getComputedStyle(document.querySelector('.hm')).pointerEvents === 'none' && document.querySelector('.hm').getAttribute('aria-hidden') === 'true' && !document.querySelector('.hm [tabindex], .hm a, .hm button')), 'the page is a pointer, the board layer is aria-hidden, takes no clicks and nothing in it takes focus');

    // a link is a link: a click on it doesn't start the board
    await p.evaluate(() => document.querySelector('.home-sync').addEventListener('click', (e) => e.preventDefault(), { once: true }));
    await p.click('.home-sync');
    await wait(400);
    ok((await state()) === 'idle', 'a click on the library line (a link) does not play the board');

    // a click on empty paper plays it: drawing, filling, hopping, done
    await p.evaluate(() => { window.__seq = []; new MutationObserver(() => window.__seq.push(document.querySelector('.hm').dataset.state)).observe(document.querySelector('.hm'), { attributes: true, attributeFilter: ['data-state'] }); });
    await p.mouse.click(300, 250);
    await until(async () => playing(await state()), 2000, 30);
    const first = await st();
    ok(['w', 'b'].includes(first.side) && first.game && / [wb] /.test(first.fen), `a click plays an opening from one side (${first.game}, ${first.side})`);
    await until(async () => (await state()) === 'hopping', 6000, 40);
    ok(!(await infoShown()), 'no info button while the pieces move');
    ok(await reachDone(), 'the board plays through to done');
    const seq = (await p.evaluate(() => window.__seq)).filter((v, i, a) => v !== a[i - 1]).join(' ');
    ok(seq === 'drawing filling hopping done', 'the phases in order: ' + seq);
    const at = await placed();
    ok(at.got === at.want && at.got.length > 0 && (await p.evaluate(() => scrollY)) === 0, `at done every piece stands where the opening put it: ${at.got} (the position: ${at.want})`);
    // the title's letters rippled and came back; the finished board stays
    await until(async () => (await p.evaluate(() => [...document.querySelectorAll('.title .ch')].every((e) => /"wght" (89\d|900)/.test(e.style.fontVariationSettings)))), 5000);
    ok(await p.evaluate(() => [...document.querySelectorAll('.title .ch')].every((e) => /"wght" (89\d|900)/.test(e.style.fontVariationSettings))), 'the title is heavy again once the ripple has passed');
    ok(await p.evaluate(() => { const r = document.querySelector('.hm').getBoundingClientRect(), t = document.querySelector('.title').getBoundingClientRect(); return r.width <= t.width + 4 && Math.abs(r.left + r.right - innerWidth) < 3 && Math.abs(t.left + t.right - innerWidth) < 3 && r.bottom <= t.top + 1 && document.documentElement.scrollWidth <= innerWidth; }), 'the board and the title are centred, the board no wider than the title and resting on it, no sideways scroll');

    // the info button: beside the board, its card names the opening and the game, and links to Analyse
    await until(() => infoShown(), 2000, 40);
    ok(await p.evaluate(() => {
      const b = document.querySelector('.hm-i').getBoundingClientRect(), r = document.querySelector('.hm').getBoundingClientRect(), cell = r.width / 8;
      return b.left >= r.right && b.right <= r.right + cell && b.bottom <= r.top + 4 * cell && b.top >= r.top + 3 * cell;
    }), 'once done, the info button sits beside the board\'s bottom rank, at its right');
    await p.click('.hm-i');
    await until(() => p.evaluate(() => document.getElementById('hm-card')?.matches(':popover-open')), 2000, 30);
    const card = await p.evaluate(() => { const c = document.getElementById('hm-card'); return { text: c.innerText, href: c.querySelector('.hm-card-go')?.getAttribute('href'), squares: c.querySelectorAll('.hm-mini i').length, expanded: document.querySelector('.hm-i').getAttribute('aria-expanded'), inside: (() => { const r = c.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })() }; });
    ok(/^[A-E]\d\d · (white|black)'s side/im.test(card.text) && card.squares === 64 && /^1\.\S+/m.test(card.text) && / – /.test(card.text) && card.href?.startsWith('#/analyse/fen/') && decodeURIComponent(card.href.slice(14)) === (await st()).fen && card.expanded === 'true' && card.inside,
      `the card: ECO and side, the name, the whole position, the moves, the players, a link to analyse it (${JSON.stringify(card).slice(0, 300)})`);
    await snap(p, OUT + 'home-card.png');
    // a click on the page with the card open just closes it: the board stays
    await p.mouse.click(700, 860);
    await until(() => p.evaluate(() => !document.getElementById('hm-card').matches(':popover-open')), 1500, 30);
    await wait(300);
    ok((await state()) === 'done' && (await st()).game === first.game, 'a click elsewhere closes the card and does not replay the board');
    await p.click('.hm-i');
    await until(() => p.evaluate(() => document.getElementById('hm-card').matches(':popover-open')), 1500, 30);
    await p.keyboard.press('Escape');
    ok(await until(() => p.evaluate(() => !document.getElementById('hm-card').matches(':popover-open') && document.activeElement === document.querySelector('.hm-i')), 1500, 30), 'Escape closes the card, the focus back on the button');

    // hovering a square of the board inverts it for a moment (the canvas pixel), then it fades back
    const px = async (col, row) => p.evaluate(([col, row]) => {
      const r = document.querySelector('.hm').getBoundingClientRect(), cv = document.querySelector('.hm-c'), cell = cv.width / 8, gh = -parseFloat(cv.style.marginTop || 0) * cv.width / r.width;  // gh: the fade over the board
      const t = document.createElement('canvas'); t.width = cv.width; t.height = cv.height;  // a copy: reading the live canvas back warns
      const c2 = t.getContext('2d', { willReadFrequently: true }); c2.drawImage(cv, 0, 0);
      const d = c2.getImageData(Math.round(col * cell + 8), Math.round(gh + row * cell + 8), 1, 1).data;
      return d[0] + d[1] + d[2];
    }, [col, row]);
    const sq = await p.evaluate(() => { const r = document.querySelector('.hm').getBoundingClientRect(), cell = r.width / 8; return { x: r.left + cell * 1.5, y: r.top + cell * 1.5 }; });
    await p.mouse.move(sq.x + 600, 60); await wait(100);
    const base = await px(1, 1);
    await p.mouse.move(sq.x, sq.y, { steps: 4 });
    await wait(120);
    const hot = await px(1, 1);
    await p.mouse.move(sq.x, 60, { steps: 4 });
    await until(async () => Math.abs((await px(1, 1)) - base) < 6, 2000, 60);
    ok(Math.abs(hot - base) > 150 && Math.abs((await px(1, 1)) - base) < 6, `pointing at a square inverts it and it fades back (${base} → ${hot} → ${await px(1, 1)})`);

    // the name in the top bar, on Home: plays it again, another game
    await p.click('.brand');
    ok(await until(async () => (await state()) === 'idle' || playing(await state()), 1500, 30) && !(await infoShown()), 'the name, on Home: the board clears to play again, the info button gone');
    ok((await p.evaluate(() => location.hash)) !== '#/library', 'and stays on Home');
    ok(await until(async () => (await state()) === 'drawing', 2500, 30), 'and draws');
    const mid = await st();
    ok(mid.game !== first.game, `another game (${first.game} → ${mid.game})`);
    ok(await reachDone(), 'and plays through');

    // a second click mid-way restarts, with another game
    await p.mouse.click(1250, 250);
    await until(async () => (await state()) === 'hopping', 8000, 40);
    const before = await st();
    await p.mouse.click(250, 250);
    ok(await until(async () => (await state()) === 'idle', 800, 20) && await until(async () => (await state()) === 'drawing', 1500, 30), 'a click while it plays: it clears quickly and starts over');
    const after = await st();
    ok(after.game !== before.game, `…with another game (${before.game}, then ${after.game})`);
    ok(await reachDone() && (await placed()).got === (await placed()).want, 'and the restart plays through, every piece in place');

    // the Library tab: the games at the top, no title page above them
    await p.click('.tab[data-view="library"]');
    await p.waitForSelector('.lib-table tbody tr');
    await p.waitForFunction(() => scrollY === 0);
    ok((await p.evaluate(() => scrollY)) === 0 && !(await p.$('.view-library .hero, .view-library .hm')) && !(await p.$('#hm-card')) && (await p.title()) === 'Library · Eric\'s Castle', 'the Library tab: the games at the top, no title page (and no card left behind)');
    // typing in the search keeps the page where it is, however few games match
    await p.click('.lib-q input');
    await p.keyboard.type('zzzzzz', { delay: 60 });
    await p.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length === 0);
    ok((await p.evaluate(() => scrollY)) === 0 && (await p.evaluate(() => document.querySelectorAll('.lib-table tbody tr').length)) === 0, 'typing in the search: no games match and the page stays put');
    await p.fill('.lib-q input', ''); await p.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr').length > 0);
    // the name from another view (here the Library): Home, and the board plays on its own once Home has rendered
    await p.evaluate(() => { window.__seq = []; window.__mo = new MutationObserver(() => window.__seq.push(document.querySelector('.hm')?.dataset.state)); });
    await p.click('.brand');
    await p.waitForSelector('.view-home .hm', { state: 'attached' });
    await p.evaluate(() => window.__mo.observe(document.querySelector('.hm'), { attributes: true, attributeFilter: ['data-state'] }));
    ok(p.url().endsWith('#/home') && !(await p.$('.view-library')), 'the name from the Library: Home');
    ok(await until(async () => (await state()) === 'drawing', 2500, 30), 'and the board draws by itself, once Home has swapped in');
    ok(await reachDone(), 'and plays through');
    ok((await p.evaluate(() => window.__seq)).filter((v, i, a) => v !== a[i - 1]).join(' ').endsWith('drawing filling hopping done'), 'the phases in order: drawing, filling, hopping, done');
    ok(await p.evaluate(() => getComputedStyle(document.querySelector('.hm-c')).maskImage === 'none' && getComputedStyle(document.querySelector('.hm-c')).webkitMaskImage === 'none'), 'the board is a whole, crisp half-board: no fade on its top row (mask-image none)');
    // the page's own background still plays it from the click, and a plain arrival at Home does not play
    await p.mouse.click(700, 250);
    ok(await reachDone(), 'and a click on the page plays it again');
    await p.goto(BASE + '#/library');
    await p.waitForSelector('.lib-table tbody tr');
    await p.goto(BASE + '#/home');
    await p.waitForSelector('.view-home .hm', { state: 'attached' });
    await wait(1500);
    ok((await state()) === 'idle', 'arriving at Home by the address (not the name): the resting page, nothing plays');
    await p.click('.tab[data-view="library"]');
    await p.waitForSelector('.lib-table tbody tr');
    await p.evaluate(() => { location.hash = '#/home'; });
    await p.waitForSelector('.view-home .hm', { state: 'attached' });
    await wait(1500);
    ok((await state()) === 'idle', 'arriving by a link (a hash change): the resting page too');
    await p.reload();
    await p.waitForSelector('.view-home .hm', { state: 'attached' });
    await wait(1500);
    ok((await state()) === 'idle', 'and a reload on Home: at rest');
    await c.close();

    // motion off (the OS's reduced-motion setting): a click shows the finished board at once, the title unchanged
    const off = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce' });
    const q = await off.newPage();
    watch(q, { errors });
    await q.goto(BASE);
    await q.waitForSelector('.view-home .hm', { state: 'attached' });
    await wait(300);
    await q.mouse.click(300, 250);
    await until(async () => (await q.evaluate(() => document.querySelector('.hm').dataset.state)) === 'done', 400, 30);
    const fo = await q.evaluate(() => ({ state: document.querySelector('.hm').dataset.state, heavy: [...document.querySelectorAll('.title .ch')].every((e) => /"wght" (89\d|900)/.test(e.style.fontVariationSettings)) }));
    const fp = await placed(q);
    ok(fo.state === 'done' && fp.got === fp.want && fo.heavy && await infoShown(q), `motion off: a click shows the finished board at once, every piece in place, the info button there, the title heavy (${fp.got})`);
    await off.close();
  }

  // ── looks: dark, 390 px ──
  await ctx.close();
  for (const [scheme, width] of [['dark', 1280], ['light', 390], ['dark', 390]]) {
    const c = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 820 }, colorScheme: scheme });
    const p = await c.newPage();
    p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.type() + ': ' + m.text()); });
    p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    const tag = scheme + '-' + width;
    await p.goto(BASE + '#/library/player=ericthered');
    await p.waitForSelector('.lib-table tbody tr');
    await p.evaluate(() => document.getElementById('games').scrollIntoView());
    await p.waitForFunction(() => { const r = document.getElementById('games')?.getBoundingClientRect(); return r && r.top < innerHeight && r.bottom > 0; });
    await snap(p, OUT + 'lib-' + tag + '.png');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tag}: library has no sideways scroll`);
    await p.goto(BASE + '#/analyse/li-Qw3rTy12');
    await p.waitForSelector('.bp-board .board');
    for (let i = 0; i < 22; i++) await p.keyboard.press('ArrowRight');
    await p.waitForFunction(() => !document.querySelector('.bp-board .board')?.getAnimations({ subtree: true }).length);
    await snap(p, OUT + 'an-' + tag + '.png', { fullPage: width < 600 });
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tag}: analyse has no sideways scroll`);
    await c.close();
  }

  // the game open in Analyse is outlined in the table, with its tag; each row's box and star line up
  {
    const c = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const p = await c.newPage();
    await p.goto(BASE + '#/library');
    await p.waitForSelector('.lib-table tbody tr');
    const id = await p.getAttribute('.lib-table tbody tr:nth-child(2)', 'data-id');
    await p.goto(BASE + '#/analyse/' + encodeURIComponent(id));
    await p.waitForSelector('.bp-board .board');
    await p.click('.tab[data-view="library"]');
    await p.waitForSelector('.lib-table tbody tr');
    await p.waitForFunction(() => document.querySelectorAll('.lib-table tbody tr.r-here').length === 1);
    const here = await p.$$eval('.lib-table tbody tr.r-here', (rs) => rs.map((r) => r.dataset.id));
    ok(here.length === 1 && here[0] === id && /In Analyse/i.test(await p.textContent('.lib-table tr.r-here .lib-here')), `the game open in Analyse is outlined, with its tag (${here})`);
    const off = await p.$$eval('.lib-table tbody tr', (rs) => rs.slice(0, 10).map((r) => {
      const b = r.querySelector('[data-tick]').getBoundingClientRect(), s = r.querySelector('.lib-star').getBoundingClientRect();
      return Math.abs((b.top + b.bottom) / 2 - (s.top + s.bottom) / 2);
    }));
    ok(off.every((d) => d < 1.5), `each row's box and star are centred on each other (${off.map((d) => d.toFixed(1)).join(' ')})`);
    await c.close();
  }

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  done();
})();
