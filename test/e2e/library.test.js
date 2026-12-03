// Library + Analyse browser test. Run by run.js on a server with an EMPTY data folder; or: node library.test.js <baseURL>
// Imports by paste, file input and drop; checks duplicates, the error list, every filter and sort, paging, the row
// cursor, filters in the address across reload and back, the game viewer (keys, fast stepping against the FEN, flip,
// opening names, book marks, clocks), exploring a variation, Paste FEN → free board, delete, and console errors.
// Screenshots go to ./shots/.
const fs = require('fs');
const { chromium } = require('playwright');
const BASE = process.argv[2] || 'http://localhost:8484/';
const DIR = __dirname + '/fixtures/';
const OUT = __dirname + '/shots/';  // gitignored
const read = (f) => fs.readFileSync(DIR + f, 'utf8');

let fails = 0;
const ok = (cond, what) => { console.log((cond ? 'ok   ' : 'FAIL ') + what); if (!cond) fails++; };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  const errors = [];
  // the one expected failed request: opening a game that isn't there (404, checked below)
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !(/status of 404/.test(m.text()) && /no-such-game/.test(m.location().url || ''))) errors.push(m.type() + ': ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  const expected404 = /\/api\/games\/no-such-game/;
  page.on('response', (r) => { if (r.status() === 404 && !expected404.test(r.url())) errors.push('404: ' + r.url()); });
  page.on('dialog', (d) => { errors.push('browser dialog: ' + d.message()); d.dismiss(); });
  const shot = (name, opts = {}) => page.screenshot({ path: OUT + name + '.png', ...opts });
  const wait = (ms) => page.waitForTimeout(ms);
  const toast = () => page.locator('.toast').textContent();
  const total = () => page.evaluate(() => document.querySelectorAll('.lib-table tbody tr').length);
  const col = (i) => page.evaluate((i) => [...document.querySelectorAll('.lib-table tbody tr')].map((tr) => tr.children[i].textContent.trim()), i);
  const count = () => page.locator('[data-count]').textContent();
  const pick = async (filter, text) => {
    await page.click(`[data-filter="${filter}"]`);
    await page.locator('#menu .mi', { hasText: text }).first().click();
    await wait(400);
  };
  const lib = async (hash = '#/library') => { await page.goto(BASE + hash); await wait(900); };

  // ── empty library ──
  await lib();
  ok(await page.isVisible('[data-empty]'), 'empty library: the empty state shows');
  ok(!(await page.isVisible('[data-lib]')), 'empty library: no table or filters');
  await shot('lib-empty');

  // ── paste PGN (two Lichess games with clocks and evals) ──
  await page.click('[data-import]');
  ok(await page.isVisible('#menu .mi >> text=Paste PGN'), 'import menu: Paste PGN, Paste FEN, Choose files');
  await page.locator('#menu .mi', { hasText: 'Paste PGN' }).click();
  await page.waitForSelector('dialog .imp-ta');
  ok(await page.evaluate(() => document.activeElement.classList.contains('imp-ta')), 'paste dialog: the text area has focus');
  await page.fill('dialog .imp-ta', read('lichess.pgn'));
  await shot('paste-dialog');
  await page.keyboard.press('Control+Enter');
  await wait(900);
  ok((await toast()) === '2 added', 'paste: toast "2 added" (got "' + (await toast()) + '")');
  ok(await total() === 2, 'paste: the table has 2 games');
  ok((await page.textContent('[data-summary]')).startsWith('2 games · newest from 28 Nov 2026'), 'hero summary from real numbers: ' + await page.textContent('[data-summary]'));

  // the same again: duplicates
  await page.keyboard.press('i');
  await page.keyboard.press('Enter');  // the menu opens on Paste PGN
  await page.waitForSelector('dialog .imp-ta');
  await page.fill('dialog .imp-ta', read('lichess.pgn'));
  await page.click('dialog .ask-row .do');
  await wait(800);
  ok((await toast()) === '2 duplicates', 'paste again: toast "2 duplicates" (got "' + (await toast()) + '")');

  // ── choose files (three files, six games, one of them black-first from a FEN) ──
  await page.setInputFiles('[data-files]', ['annotated.pgn', 'fen-black.pgn', 'lichess-one.pgn'].map((f) => DIR + f));
  await wait(1200);
  ok((await toast()) === '6 added', 'file input: toast "6 added" (got "' + (await toast()) + '")');
  ok(await total() === 8, 'file input: the table has 8 games');

  // ── drop a file anywhere: the outline shows while dragging; a malformed game opens the error list ──
  const dt = await page.evaluateHandle((text) => {
    const d = new DataTransfer();
    d.items.add(new File([text], 'malformed.pgn', { type: 'application/x-chess-pgn' }));
    return d;
  }, read('malformed.pgn'));
  await page.dispatchEvent('main', 'dragenter', { dataTransfer: dt });
  await wait(300);
  ok(await page.evaluate(() => document.querySelector('.lib-drop').classList.contains('on')), 'drag over: the dashed teal outline shows');
  await shot('drop-outline');
  await page.dispatchEvent('main', 'drop', { dataTransfer: dt });
  await wait(1000);
  ok(!(await page.evaluate(() => document.querySelector('.lib-drop').classList.contains('on'))), 'drop: the outline goes');
  ok((await toast()) === "1 added · 1 couldn't be read", 'drop: toast "1 added · 1 couldn\'t be read" (got "' + (await toast()) + '")');
  const errText = await page.innerText('dialog.imp-dlg');
  ok(/malformed\.pgn/.test(errText) && /\b2\b/.test(errText) && /\b16\b/.test(errText) && /Qxh7 isn't a legal move/.test(errText), 'error dialog: file, game 2, line 16 and the message');
  await shot('import-errors');
  await page.keyboard.press('Escape');
  await wait(300);
  ok(await total() === 9, 'drop: the table has 9 games');

  // ── more than 100 games: paging ──
  await page.setInputFiles('[data-files]', [DIR + 'many.pgn']);
  await wait(2500);
  ok((await toast()) === '130 added', 'big file: "130 added" (got "' + (await toast()) + '")');
  ok(await total() === 100, 'paging: the first 100 rows');
  ok((await page.textContent('[data-more]')).includes('100 of 139'), 'paging: "100 of 139"');
  await page.click('[data-more-btn]');
  await wait(600);
  ok(await total() === 139, 'paging: [ More ] loads the rest (139)');
  ok((await page.textContent('[data-more]')).includes('All 139 games'), 'paging: "All 139 games"');
  await page.evaluate(() => scrollTo(0, 0));
  await wait(300);
  await shot('lib-light');

  // ── XSS: names with markup show as text ──
  await page.fill('[data-q]', 'Mallory');
  await wait(700);
  ok(await total() === 1 && (await col(1))[0].startsWith('<img'), 'markup in a name shows as text');
  ok(await page.evaluate(() => !document.querySelector('.lib-table img')), 'no element made from a name');
  await page.fill('[data-q]', '');
  await wait(700);

  // ── filters, each checked against the rows ──
  await pick('player', 'ericthered');
  let whites = await col(1), blacks = await col(2);
  ok(whites.length > 0 && whites.every((w, i) => w.startsWith('ericthered') || blacks[i].startsWith('ericthered')), `player: every row has ericthered (${whites.length})`);
  ok(page.url().includes('player=ericthered'), 'player: the address has player=ericthered');
  ok(!(await page.isDisabled('[data-filter="colour"]')), 'colour: enabled once a player is picked');
  await pick('colour', 'As White');
  whites = await col(1);
  ok(whites.every((w) => w.startsWith('ericthered')), `colour: ericthered is White in every row (${whites.length})`);
  const asWhite = whites.length;
  await pick('result', 'Won');
  const res = await col(3);
  ok(res.length > 0 && res.length <= asWhite && res.every((r) => r === '1–0'), `result Won as White: every row 1–0 (${res.length})`);
  const filteredUrl = page.url();
  await shot('lib-filtered');
  // reload keeps them
  await page.reload();
  await wait(1200);
  ok(page.url() === filteredUrl, 'reload: same address');
  ok((await col(3)).length === res.length && (await page.textContent('[data-filter="result"]')).includes('Won'), 'reload: the filters and rows come back');
  // back goes to the filter before
  await page.goBack();
  await wait(1000);
  ok(!page.url().includes('result=') && page.url().includes('colour=white'), 'back: the result filter is gone, colour stays');
  ok((await col(1)).length === asWhite, 'back: the rows match the earlier filters');
  await page.goForward();
  await wait(1000);
  ok(page.url().includes('result=win'), 'forward: the result filter is back');
  await page.keyboard.press('c');
  await wait(700);
  ok((await count()).trim() === '139' && !page.url().includes('player='), 'c clears the filters');

  // the library drawn again (leave and come back twice): only the library on screen answers a change
  await page.goto(BASE + '#/guide'); await wait(300); await page.goBack(); await wait(700);
  await page.goto(BASE + '#/guide'); await wait(300); await page.goBack(); await wait(700);
  const reqs = [];
  const onReq = (r) => { if (r.url().includes('speed=')) reqs.push(r.url()); };
  page.on('request', onReq);
  await pick('speed', 'Blitz');
  page.off('request', onReq);
  ok(reqs.length === 1, `one request per change after the library was drawn again (${reqs.length})`);
  const speeds = await col(5);
  ok(speeds.length > 0 && speeds.every((s) => s.startsWith('Blitz')), `speed Blitz: every row blitz (${speeds.length})`);
  await page.keyboard.press('c');
  await wait(600);
  await pick('eco', 'B · Semi-open games');
  const ecos = await col(4);
  ok(ecos.length > 0 && ecos.every((o) => / B\d\d$/.test(o)), `opening B: every ECO starts with B (${ecos.length})`);
  await page.keyboard.press('c');
  await wait(600);
  await pick('source', 'Imported');
  ok((await count()).trim() === '139 of 139', 'source Imported: all 139 (every game here was imported)');
  await page.keyboard.press('c');
  await wait(600);
  await page.fill('[data-date="from"]', '2026-11');
  await page.press('[data-date="from"]', 'Enter');
  await page.fill('[data-date="to"]', '2026-11-30');
  await page.press('[data-date="to"]', 'Enter');
  await wait(700);
  const dates = await col(0);
  ok(await page.inputValue('[data-date="from"]') === '2026-11-01', 'from: "2026-11" becomes 2026-11-01');
  ok(dates.length > 0 && dates.every((d) => d >= '2026-11-01' && d <= '2026-11-30'), `dates: every row in November 2026 (${dates.length})`);
  await page.keyboard.press('c');
  await wait(600);
  ok(await page.inputValue('[data-date="from"]') === '', 'clear empties the date fields');
  await page.keyboard.press('f');
  ok(await page.evaluate(() => document.activeElement.matches('[data-q]')), 'f focuses the filter field');
  await page.keyboard.type('najdorf');
  await page.waitForFunction(() => location.hash.includes('q=najdorf'));
  await wait(500);
  const opens = await col(4);
  if (!opens.length) console.log('     najdorf debug:', page.url(), await count(), await page.inputValue('[data-q]'), await page.inputValue('[data-date="from"]'), await page.inputValue('[data-date="to"]'));
  ok(opens.length > 0 && opens.every((o) => /najdorf/i.test(o)), `filter "najdorf": every row a Najdorf (${opens.length})`);
  ok(page.url().includes('q=najdorf'), 'filter field: in the address');
  await page.fill('[data-q]', 'zzqqxx nothing');
  await wait(700);
  ok(await page.isVisible('.lib-none'), 'no match: "No games match" shows');
  await page.evaluate(() => document.activeElement.blur());
  await shot('lib-nomatch');
  await page.click('[data-clear]');
  await wait(700);
  ok(await total() === 100 && await page.inputValue('[data-q]') === '', '[ Clear filters ] brings every game back');

  // ── sorting ──
  const sorted = (a, dir) => a.every((x, i) => !i || (dir > 0 ? a[i - 1].localeCompare(x, undefined, { sensitivity: 'base' }) <= 0 : a[i - 1].localeCompare(x, undefined, { sensitivity: 'base' }) >= 0));
  const dateCol = await col(0);
  ok(sorted(dateCol, -1), 'default: newest first');
  await page.click('[data-sort="white"]');
  await wait(600);
  ok(sorted((await col(1)).map((s) => s.replace(/ \d+$/, '')), 1) && page.url().includes('sort=white'), 'sort White: A to Z');
  await page.click('[data-sort="white"]');
  await wait(600);
  ok(sorted((await col(1)).map((s) => s.replace(/ \d+$/, '')), -1) && page.url().includes('sort=-white'), 'sort White again: Z to A');
  await page.keyboard.press('s');
  await wait(600);
  ok(sorted((await col(2)).map((s) => s.replace(/ \d+$/, '')), 1), 's: next column (Black, A to Z)');
  await page.click('[data-sort="plies"]');
  await wait(600);
  const mv = (await col(6)).map(Number);
  ok(mv.every((x, i) => !i || mv[i - 1] >= x), 'sort Moves: most first');
  await page.keyboard.press('r');
  await wait(600);
  const mv2 = (await col(6)).map(Number);
  ok(mv2.every((x, i) => !i || mv2[i - 1] <= x), 'r: reversed (fewest first)');
  await page.click('[data-sort="date"]');
  await wait(600);

  // ── the row cursor ──
  await page.evaluate(() => document.activeElement.blur());
  for (const k of ['j', 'j', 'j', 'k']) await page.keyboard.press(k);
  await wait(200);
  const curI = await page.evaluate(() => document.querySelector('.lib-table tbody tr.cur')?.dataset.i);
  ok(curI === '1', 'j j j k: the cursor is on the second row');
  const curHref = await page.getAttribute('.lib-table tbody tr.cur a', 'href');
  await page.keyboard.press('Enter');
  await wait(900);
  ok(page.url().endsWith(curHref), 'Enter opens the game under the cursor');
  await page.goBack();
  await wait(900);
  await page.click('.lib-table tbody tr:nth-child(3) td:nth-child(4)');
  await wait(800);
  ok(page.url().includes('#/analyse/'), 'a click on a row opens its game');

  // ── the game viewer ──
  const G = await page.evaluate(() => fetch('/api/games/li-Qw3rTy12').then((r) => r.json()));
  await page.goto(BASE + '#/analyse/li-Qw3rTy12');
  await wait(1400);
  await page.evaluate(() => {
    // what the board shows (once still): square → piece, from each piece's transform, for either orientation
    window.T = {
      board: () => document.querySelector('.an-board .board'),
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
  await wait(500);
  ok(await page.evaluate(() => !!document.querySelector('.an-board .b-badge .lab-mark')), 'step 1: a book badge on e4');
  ok(await page.getAttribute('.an-board .b-badge', 'data-sq') === 'e4', 'the badge sits on the destination square');
  // fast: → held down
  for (let i = 0; i < 18; i++) { await page.keyboard.press('ArrowRight'); await wait(35); }
  await settle();
  ok(await matches(fenAt(19)) === 'same', 'fast → ×18: the board matches ply 19 (' + await matches(fenAt(19)) + ')');
  const open19 = await page.textContent('[data-open]');
  ok(open0 !== open19 && /Najdorf/.test(open19), `opening name changes with the ply: "${open0}" → "${open19}"`);
  for (let i = 0; i < 9; i++) { await page.keyboard.press('ArrowLeft'); await wait(20); }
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
  await page.keyboard.press('x');
  ok(await page.evaluate(() => document.querySelector('[data-go="arrows"]').getAttribute('aria-pressed')) === 'false', 'x: your arrows off');
  await page.keyboard.press('x');
  // a comment under the move list (5... Nxd5?! has none here; the annotated game does: checked below)
  // explore: from ply 4 play c2-c3 on the board
  await page.keyboard.press('Home');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await settle();
  const click = async (sq) => { const p = await page.evaluate((s) => T.center(s), sq); await page.mouse.click(p.x, p.y); await wait(120); };
  await click('c2');
  await click('c3');
  await settle();
  ok(await page.evaluate(() => document.querySelector('.ml-var')?.textContent.trim()) === '3.c3', 'explore: a variation "3. c3" under the move it replaces');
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
  await page.click('.ml-vm[data-vi="1"]');
  await page.keyboard.press('Backspace');
  await settle();
  ok(await matches(fenAt(4)) === 'same', 'Backspace: back to the game too');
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
  await wait(1300);
  ok(/Annotated by hand/.test(await page.textContent('.an-info')), 'annotated: the pre-game comment');
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight');
  await wait(300);
  ok((await page.textContent('[data-note]')) === 'The Najdorf.' && await page.isVisible('[data-note]'), 'annotated: the comment of the current ply under the move list');
  await page.keyboard.press('ArrowRight');
  await wait(200);
  ok(!(await page.isVisible('[data-note]')), 'annotated: a ply without a comment shows none');
  const xss = await page.evaluate(() => fetch('/api/library?q=Mallory').then((r) => r.json()).then((j) => j.rows[0].id));
  await page.goto(BASE + '#/analyse/' + xss);
  await wait(1200);
  ok(!(await page.$('.an-info a.an-link')) && /javascript:alert/.test(await page.textContent('.an-info')), 'a javascript: site is shown as text, not a link');
  ok(await page.evaluate(() => !document.querySelector('.an-strip img')) && (await strip('bottom')).includes('<img'), 'markup in a player name shows as text');

  // the black-first game from a FEN
  const fenGame = await page.evaluate(() => fetch('/api/library?q=Student').then((r) => r.json()).then((j) => j.rows[0].id));
  const FG = await page.evaluate((id) => fetch('/api/games/' + id).then((r) => r.json()), fenGame);
  await page.goto(BASE + '#/analyse/' + fenGame);
  await wait(1300);
  ok(await matches(FG.start) === 'same', 'black-first FEN game: its start position');
  ok(/^40\.…e1=Q/.test((await page.textContent('.an-moves')).replace(/\s+/g, '')), 'black-first: "40. … e1=Q" in the move list');
  await page.keyboard.press('End');
  await settle();
  ok(await matches(FG.plies[FG.plies.length - 1].fen) === 'same', 'black-first: End matches the last position');
  ok((await page.textContent('[data-open]')).trim() === '' && (await strip('top')).includes('Teacher'), 'black-first: no opening name; players shown');

  // ── Paste FEN → the free board ──
  await lib();
  const FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
  await page.click('[data-import]');
  await page.locator('#menu .mi', { hasText: 'Paste FEN' }).click();
  await page.fill('dialog.imp-dlg input', 'not a fen');
  await page.keyboard.press('Enter');
  await wait(500);
  ok(await page.isVisible('dialog .imp-bad'), 'Paste FEN: a bad FEN asks again, saying why');
  await page.fill('dialog.imp-dlg input', FEN.split(' ').slice(0, 4).join(' '));  // without the counters
  await page.keyboard.press('Enter');
  await wait(1300);
  const FEN0 = FEN.replace(/ 2 3$/, ' 0 1');  // the counters it was missing are filled in
  ok(decodeURIComponent(page.url()).includes('#/analyse/fen/' + FEN0), 'Paste FEN: #/analyse/fen/<FEN> (' + decodeURIComponent(page.url()) + ')');
  await page.evaluate(() => { window.T.board = () => document.querySelector('.an-board .board'); });
  ok(await matches(FEN) === 'same', 'free board: the pasted position');
  ok(await page.isVisible('[data-go="play"]'), 'free board: [ Play from here ]');
  await click('f1');
  await click('b5');
  await settle();
  ok((await page.textContent('.an-moves')).includes('Bb5') && !(await page.isVisible('[data-varrow]')), 'free board: a move extends its line');
  await wait(400);
  ok(/Ruy Lopez/.test(await page.textContent('[data-open]')), 'free board: the opening is named by position (Ruy Lopez)');
  await page.click('[data-go="play"]');
  await wait(600);
  ok(decodeURIComponent(page.url()).includes('#/play/fen/r1bqkbnr/pppp1ppp/2n5/1B2p3'), '[ Play from here ] → #/play/fen/<FEN>');
  await page.goto(BASE + '#/analyse');
  await wait(1200);
  ok(await page.isVisible('.an-hint') && (await page.textContent('[data-open]')).includes('starting position'), '#/analyse: the free board at the start, with a pointer to the library');
  await page.goto(BASE + '#/analyse/no-such-game');
  await wait(900);
  ok(/no-such-game/.test(await page.textContent('.an-wait')), 'a missing game says so: ' + (await page.textContent('.an-wait')).trim().split('\n')[0]);

  // ── a single pasted game opens directly ──
  await lib();
  await page.click('[data-import]');
  await page.locator('#menu .mi', { hasText: 'Paste PGN' }).click();
  await page.fill('dialog .imp-ta', '[White "Solo"]\n[Black "Opener"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0\n');
  await page.click('dialog .ask-row .do');
  await wait(1200);
  ok(page.url().includes('#/analyse/im-') && (await strip('bottom')).includes('Solo'), 'one game pasted: it opens');

  // ── delete with confirm ──
  await page.click('[data-go="delete"]');
  await page.waitForSelector('dialog.ask');
  await shot('an-delete');
  await page.click('dialog.ask .do.del');
  await wait(1100);
  ok(page.url().endsWith('#/library') && /deleted/.test(await toast()), 'delete: back to the library with a toast');
  ok((await page.textContent('[data-summary]')).startsWith('139 games'), 'delete: the game is gone (139 again)');

  // ── looks: dark, 390 px ──
  await ctx.close();
  for (const [scheme, width] of [['dark', 1280], ['light', 390], ['dark', 390]]) {
    const c = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 820 }, colorScheme: scheme });
    const p = await c.newPage();
    p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.type() + ': ' + m.text()); });
    p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    const tag = scheme + '-' + width;
    await p.goto(BASE + '#/library/player=ericthered');
    await p.waitForTimeout(1200);
    await p.evaluate(() => document.getElementById('games').scrollIntoView());
    await p.waitForTimeout(600);
    await p.screenshot({ path: OUT + 'lib-' + tag + '.png' });
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tag}: library has no sideways scroll`);
    await p.goto(BASE + '#/analyse/li-Qw3rTy12');
    await p.waitForTimeout(1400);
    for (let i = 0; i < 22; i++) await p.keyboard.press('ArrowRight');
    await p.waitForTimeout(900);
    await p.screenshot({ path: OUT + 'an-' + tag + '.png', fullPage: width < 600 });
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tag}: analyse has no sideways scroll`);
    await c.close();
  }

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})();
