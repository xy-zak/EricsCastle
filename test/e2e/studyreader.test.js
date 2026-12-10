// The Study reader (#/study/<id>/<chapter>[/<path>]), against the fake Lichess and tablebase (fakesites.js) and the dev
// Stockfish. Run by run.js on a server with an EMPTY data folder that asks the fakes and has the engine; or:
// node studyreader.test.js <baseURL> <fakeSitesURL>.
//
// Imports fixtures/studyreader.pgn (seven chapters written for the tests): opening a chapter from the study's page and
// from the address; the board, its orientation and Flip; the tree, clicks and the keys (← →, Home, End, f); shapes
// drawn at the nodes that have them; the address and the place kept across a reload, Continue reading on the study's
// page and Last read on the shelf; the chapter picker and Previous / Next; a board move into a side line and off the
// study (the explored line, its strip, Back to the study and Esc); the Tablebase tab (the result in words, the moves,
// clicking one, a request only for a position that stood still, 7 pieces and castling, the draw, the cursed win, the
// stalemate, unreachable and busy); the Engine tab turning on; Analyse this position; the fair-play lock and its lifting;
// the German words; a chapter with no moves, one out of range, a path that isn't there, a study deleted meanwhile; phone
// width; console errors. Screenshots go to ./shots/.
const fs = require('fs');
const { ok, done, until, still, frames, launch, watch, api: pageApi, request, wait, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
const OUT = __dirname + '/shots/';
const PGN = fs.readFileSync(__dirname + '/fixtures/studyreader.pgn', 'utf8');
if (!FAKE) {
  console.error('Usage: node studyreader.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}

(async () => {
  const { browser, page } = await launch();
  // refusals asked for below: the tablebase's busy (503), broken (502) and locked (403) answers, a chapter that isn't
  // there (404) and one refused by the lock (403)
  const expected = (status, url) => /\/api\/tablebase\?/.test(url) && [503, 502, 403].includes(status)
    || /\/api\/studies\/[^/]+\/chapters\//.test(url) && [403, 404].includes(status)
    || /\/api\/studies\/[^/]+$/.test(url) && status === 404;
  const errors = watch(page, {
    expected,
    // the socket ends on purpose when the page does; the place's keep-alive request may be cut by a reload
    ignoreFailed: (url, text) => /\/ws$/.test(url) || (/\/place$/.test(url) && text === 'net::ERR_ABORTED') || (/\/api\/(openings|tablebase|studies)/.test(url) && text === 'net::ERR_ABORTED'),
  });
  const api = (path, opt) => pageApi(page, path, opt);
  const shot = (name, opts = {}) => snap(page, OUT + name + '.png', opts);
  const control = (path, body) => fetch(FAKE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const tbRequests = async () => (await (await fetch(FAKE + '_fake/log')).json()).filter((r) => r.site === 'tablebase').length;

  // the board's placement as drawn (pieces by where they are on screen)
  const placement = () => page.evaluate(() => {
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
  const settled = async () => { await still(page); await frames(page); return placement(); };
  const center = (sq) => page.evaluate((sq) => {
    const b = document.querySelector('.board'), r = b.getBoundingClientRect(), black = b.dataset.orientation === 'black';
    const f = sq.charCodeAt(0) - 97, rk = +sq[1] - 1, x = black ? 7 - f : f, y = black ? rk : 7 - rk;
    return { x: r.left + (x + 0.5) * r.width / 8, y: r.top + (y + 0.5) * r.height / 8 };
  }, sq);
  const click = async (sq) => { await page.evaluate(() => scrollTo(0, 0)); const c = await center(sq); await page.mouse.click(c.x, c.y); await frames(page); };
  const move = async (from, to) => { await click(from); await click(to); };
  const orientation = () => page.getAttribute('.board', 'data-orientation');
  const hash = () => page.evaluate(() => location.hash);
  const cur = () => page.evaluate(() => document.querySelector('.mt-m.cur')?.dataset.path ?? null);
  const arrows = () => page.evaluate(() => [...document.querySelectorAll('.b-arrows .ar:not(.ar-preview):not(.ar-out)')].map((a) => a.getAttribute('class').match(/c-\w+/)?.[0]).sort());
  const marks = () => page.evaluate(() => [...document.querySelectorAll('.hl-mark:not(.hl-arm)')].map((m) => m.dataset.sq + ':' + m.className.match(/c-\w+/)[0]).sort());
  const lastMove = () => page.evaluate(() => [...document.querySelectorAll('.hl-last')].map((m) => m.dataset.sq).sort().join());
  const lineText = async () => ((await page.isVisible('[data-line]')) ? (await page.textContent('[data-line]')).replace(/\s+/g, ' ').trim() : '');
  const tbText = async () => (await page.textContent('[data-tb]')).replace(/\s+/g, ' ').trim();
  const key = async (k, n = 1) => { for (let i = 0; i < n; i++) await page.keyboard.press(k); await frames(page); };
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  const placeOf = async (id) => (await api('/api/studies/' + id)).body;
  // the reader for an address, from a fresh load: waits for the board (or what is shown instead)
  const open = async (addr, waitFor = '.rd .board') => {
    await page.goto(BASE + '#/study/' + addr);
    await page.reload();
    await page.waitForSelector(waitFor);
    await still(page);
  };
  const tab = async (name) => { await page.click(`[data-tab="${name}"]`); await frames(page); };

  // ── the study: seven chapters ──
  const imp = await request(BASE, 'api/studies/import', { method: 'POST', body: { pgn: PGN, title: 'Reader test book', language: 'en', topics: ['endgame'] } });
  ok(imp.status === 200 && imp.body.study.chapters === 7 && imp.body.errors.length === 0, 'the fixture is a study of seven chapters: ' + JSON.stringify(imp.body?.errors));
  const ID = imp.body.study.id;

  // the shelf says "—" for Last read before anything is read
  await page.goto(BASE + '#/study');
  await page.waitForSelector('.view-study .st-shelf tbody tr');
  const head = await page.$$eval('.st-shelf thead th', (h) => h.map((x) => x.textContent.trim()).filter(Boolean));
  ok(head[7] === 'Last read', 'the shelf has a Last read column after Added: ' + head.join());
  ok((await page.textContent('.st-shelf tbody tr .c-read')).trim() === '—', 'Last read is a dash before the study is read');

  // ── from the study's page: Start reading, the chapters as links ──
  await page.goto(BASE + '#/study/' + ID);
  await page.waitForSelector('.st-chapters');
  const start = page.locator('[data-read]');
  ok(await start.getAttribute('data-read') === 'start' && (await start.textContent()) === 'Start reading' && await start.getAttribute('href') === '#/study/' + ID + '/1', 'the page offers Start reading, chapter 1');
  ok(await page.locator('.st-chapters .c-name a').count() === 7 && await page.getAttribute('.st-chapters tr[data-chapter="3"] .c-name a', 'href') === '#/study/' + ID + '/3', 'each chapter name is a link to the reader');
  ok(await page.locator('.st-read').count() === 0, 'no chapter is marked read');
  await page.click('.st-chapters tr[data-chapter="1"] .c-name a');
  await page.waitForSelector('.rd .board');
  await still(page);
  ok(await hash() === '#/study/' + ID + '/1', 'a chapter\'s link opens the reader: ' + await hash());
  ok(await page.locator('.view-study .rd').count() === 1, 'the reader is in the Study view');
  ok((await page.title()) === 'The Italian · Reader test book · Eric\'s Castle', 'the window title names the chapter and the study: ' + await page.title());

  // ── the page: header, board, tree ──
  ok((await page.textContent('[data-title]')) === 'The Italian', 'the chapter\'s name is the heading');
  ok((await page.textContent('[data-back]')).includes('Reader test book') && await page.getAttribute('[data-back]', 'href') === '#/study/' + ID, 'a link back to the study, with its title');
  ok((await page.textContent('[data-of]')) === 'Chapter 1 of 7', 'Chapter 1 of 7');
  ok(await page.isDisabled('[data-go="prevch"]') && !(await page.isDisabled('[data-go="nextch"]')), 'Previous is off at the first chapter, Next is on');
  ok(await page.locator('.rd-pick').count() === 1, 'a chapter picker');
  ok(await settled() === 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR' && await orientation() === 'white', 'the board shows the start, from White\'s side');
  ok((await page.textContent('.movetree')).includes('A note before the first move'), 'the chapter\'s note is the first thing in the tree');
  ok(await page.locator('.mt-m').count() === 9 && await cur() === null, 'the tree has all nine moves (a side line\'s two among them) and none is current at the start');
  ok(!(await page.isVisible('[data-evalbar]')) && !(await page.isChecked('[data-eng-toggle]')), 'the engine is off the first time: no eval bar');
  ok(await page.locator('.bp-tab[aria-selected="true"]').textContent() === 'Engine', 'the Engine tab is first');

  // ── shapes at the start: two squares and two arrows, in the board's colours ──
  ok(JSON.stringify(await marks()) === JSON.stringify(['d5:c-del', 'e4:c-green']), 'the chapter\'s squares: green e4, red d5: ' + await marks());
  ok(JSON.stringify(await arrows()) === JSON.stringify(['c-green', 'c-yellow']), 'the chapter\'s arrows: green and yellow: ' + await arrows());
  await shot('reader-start');

  // ── clicking moves, the keys ──
  await page.click('.mt-m[data-path="1"]');
  await frames(page);
  ok(await hash() === '#/study/' + ID + '/1/1' && await cur() === '1', 'a click goes to the move and the address follows: ' + await hash());
  ok(await settled() === 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR' && await lastMove() === 'e2,e4', 'the board shows 1.e4 with its move marked');
  ok(JSON.stringify(await arrows()) === JSON.stringify(['c-green']) && (await marks()).length === 0, 'the node\'s own shapes replace the start\'s: one green arrow');
  await key('ArrowRight');
  ok(await cur() === '2' && await hash() === '#/study/' + ID + '/1/2', '→ goes on: 1...e5');
  await key('ArrowLeft');
  ok(await cur() === '1', '← goes back');
  await key('ArrowRight', 2);
  ok(await cur() === '3' && JSON.stringify(await marks()) === JSON.stringify(['f3:c-yellow']) && JSON.stringify(await arrows()) === JSON.stringify(['c-blue']), '2.Nf3 has a yellow square and a blue arrow: ' + await marks() + ' ' + await arrows());
  await key('End');
  ok(await cur() === '7' && await settled() === 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/2P2N2/PP1P1PPP/RNBQK2R', 'End goes to the end of the line: 4.c3');
  ok(await page.isDisabled('[data-go="next"]') && await page.isDisabled('[data-go="last"]'), 'the end: → and ⇥ are off');
  await key('Home');
  ok(await cur() === null && await hash() === '#/study/' + ID + '/1' && await settled() === 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR', 'Home goes to the start, and the address drops the path');
  await key('f');
  ok(await orientation() === 'black', 'f flips the board');
  await page.click('[data-go="flip"]');
  await frames(page);
  ok(await orientation() === 'white', 'the Flip button flips it back');
  // a side line: its own moves, → inside it, ← back out to where it left
  await page.click('.mt-m[data-path="3.v1"]');
  await frames(page);
  ok(await settled() === 'rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R', 'a side line\'s move is on the board (2...Nf6)');
  await key('ArrowRight');
  ok(await cur() === '3.v1.1' && await hash() === '#/study/' + ID + '/1/3.v1.1', '→ inside a side line stays in it (3.Nxe5)');
  await key('End', 1);
  ok(await cur() === '3.v1.1', 'End inside a side line is its end');
  await key('ArrowLeft', 2);
  ok(await cur() === '3', '← out of a side line goes back to the move it left');

  // ── a board move: into a side line, then off the study (the explored line) ──
  await move('g8', 'f6');
  ok(await cur() === '3.v1' && !(await page.isVisible('[data-line]')) && await hash() === '#/study/' + ID + '/1/3.v1', 'a move that is a side line\'s goes there, with no explored line');
  await key('ArrowLeft');
  await move('b8', 'c6');
  ok(await cur() === '4' && !(await page.isVisible('[data-line]')), 'the main line\'s move goes there');
  await key('ArrowLeft');
  ok(await cur() === '3', 'back at 2.Nf3');
  await move('a7', 'a6');
  ok(await page.isVisible('[data-line]') && (await lineText()).startsWith('Your line:') && (await lineText()).includes('2… a6'), 'a move off the study starts an explored line: ' + await lineText());
  ok(await cur() === '3' && await hash() === '#/study/' + ID + '/1/3', 'the tree and the address stay at the node it left');
  ok(await settled() === 'rnbqkbnr/1ppp1ppp/p7/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R', 'the board shows the explored move');
  await move('f1', 'b5');
  ok((await lineText()).includes('2… a6 3. Bb5'), 'another move extends it: ' + await lineText());
  await shot('reader-explored');
  await key('ArrowLeft');
  ok(await settled() === 'rnbqkbnr/1ppp1ppp/p7/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R' && await page.isVisible('[data-line]'), '← steps back within the line');
  await key('ArrowLeft');
  ok(await settled() === 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R' && await page.isVisible('[data-line]'), '← again: the node\'s own position, the line still there');
  await key('End');
  ok((await page.textContent('[data-line] .rd-lm.cur')) === 'Bb5', 'End goes to the end of the explored line');
  await key('Home');
  ok(await page.locator('[data-line] .rd-lm.cur').count() === 0, 'Home goes to its start');
  await key('Escape');
  ok(!(await page.isVisible('[data-line]')) && await cur() === '3' && await settled() === 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R', 'Esc is Back to the study: the node it left from');
  await move('a7', 'a6');
  await page.click('[data-go="back"]');
  await frames(page);
  ok(!(await page.isVisible('[data-line]')) && await cur() === '3', 'the Back to the study button does the same');
  await move('a7', 'a6');
  await move('f1', 'b5');
  await page.click('[data-line] .rd-lm');
  await frames(page);
  ok((await page.textContent('[data-line] .rd-lm.cur')) === 'a6', 'a click on a move of the line goes there');
  await move('d2', 'd4');
  ok((await lineText()).includes('2… a6 3. d4') && !(await lineText()).includes('Bb5'), 'a new move from there replaces what followed: ' + await lineText());
  await key('Escape');

  // ── the place: kept after a stop, and a reload comes back to the move ──
  await page.click('.mt-m[data-path="5"]');
  await frames(page);
  ok(await hash() === '#/study/' + ID + '/1/5', 'at 3.Bc4: ' + await hash());
  await page.reload();
  await page.waitForSelector('.rd .board');
  await still(page);
  ok(await cur() === '5' && await hash() === '#/study/' + ID + '/1/5' && await settled() === 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R', 'a reload comes back to the same move');
  const kept = await until(async () => (await placeOf(ID)).place?.path === '5', 8000);
  ok(kept, 'the place was saved: ' + JSON.stringify((await placeOf(ID)).place));
  const st = await placeOf(ID);
  ok(st.place.chapter === 1 && /^\d{4}-/.test(st.place.at) && st.read === 1 && JSON.stringify(st.readChapters) === '[1]', 'chapter 1 and the time are kept, one chapter read');

  // ── off the tab and back: the Study tab opens where it was left ──
  await page.click('.tab[data-view="library"]');
  await page.waitForSelector('.view-library');
  await page.click('.tab[data-view="study"]');
  await page.waitForSelector('.rd .board');
  await still(page);
  ok(await hash() === '#/study/' + ID + '/1/5' && await cur() === '5' && await settled() === 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R', 'back on the Study tab, the reader is at the same move: ' + await hash());
  await page.click('.mt-m[data-path="3"]');
  await frames(page);
  await page.click('.tab[data-view="explorer"]');
  await page.waitForSelector('.view-explorer');
  await page.click('.tab[data-view="study"]');
  await page.waitForSelector('.rd .board');
  await still(page);
  ok(await hash() === '#/study/' + ID + '/1/3' && await cur() === '3', 'and at the move it was left at after another one: ' + await hash());
  await page.click('.mt-m[data-path="5"]');  // back to 3.Bc4, the place the rest of the suite expects
  ok(await until(async () => (await placeOf(ID)).place?.path === '5', 8000), 'the place is 3.Bc4 again');
  await page.goBack();  // the history still walks: back is the Explorer, as it was
  await page.waitForSelector('.view-explorer');
  ok((await hash()).startsWith('#/explorer'), 'back goes to the view before: ' + await hash());
  await page.goForward();
  await page.waitForSelector('.rd .board');
  ok(await hash() === '#/study/' + ID + '/1/5', 'and forward to the reader again');
  await page.click('.tab[data-view="study"]');  // the tab from inside the tab: the shelf
  await page.waitForSelector('.st-shelf');
  ok(await hash() === '#/study', 'the Study tab from inside the tab is the shelf: ' + await hash());
  await page.click('.tab[data-view="library"]');
  await page.waitForSelector('.view-library');
  await page.click('.tab[data-view="study"]');
  await page.waitForSelector('.st-shelf');
  ok(await hash() === '#/study', 'left on the shelf, the tab comes back to the shelf');

  // a bad path: back to the start of the chapter
  await open(ID + '/1/99.99');
  ok(await cur() === null && await hash() === '#/study/' + ID + '/1', 'a path that isn\'t in the chapter is the start: ' + await hash());

  // ── chapters: the picker, Next and Previous ──
  await page.click('[data-go="nextch"]');
  await page.waitForFunction(() => document.querySelector('[data-title]')?.textContent.startsWith('Queen'));
  await still(page);
  ok(await hash() === '#/study/' + ID + '/2' && (await page.textContent('[data-of]')) === 'Chapter 2 of 7', 'Next goes to chapter 2');
  ok(await orientation() === 'black' && await settled() === 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR', 'chapter 2 is seen from Black\'s side');
  ok(!(await page.isDisabled('[data-go="prevch"]')), 'Previous is on');
  await page.click('[data-go="prevch"]');
  await page.waitForFunction(() => document.querySelector('[data-title]')?.textContent === 'The Italian');
  ok(await hash() === '#/study/' + ID + '/1', 'Previous goes back to chapter 1');
  await page.click('.rd-pick');
  const picks = await page.$$eval('#menu .mi', (m) => m.map((x) => x.textContent.trim()));
  ok(picks.length === 7 && picks[0] === '1. The Italian' && picks[2] === '3. Queen ending', 'the picker lists the chapters: ' + picks.join(' | '));
  await page.locator('#menu .mi', { hasText: '3. Queen ending' }).click();
  await page.waitForFunction(() => document.querySelector('[data-title]')?.textContent === 'Queen ending');
  await still(page);
  ok(await hash() === '#/study/' + ID + '/3' && await settled() === '8/8/8/4k3/8/8/2Q5/4K3', 'the picker opens chapter 3, a set-up position');
  ok(await orientation() === 'white', 'from White\'s side');

  // ── back on the study's page: Continue reading, the tick, and the shelf's Last read ──
  await page.goto(BASE + '#/study/' + ID);
  await page.waitForSelector('.st-chapters');
  ok(await page.locator('[data-read]').getAttribute('data-read') === 'continue' && (await page.textContent('[data-read]')) === 'Continue reading' && await page.getAttribute('[data-read]', 'href') === '#/study/' + ID + '/1/5', 'the page says Continue reading, at the saved move');
  ok(await page.locator('.st-chapters tr.read .st-read').count() === 1 && await page.locator('.st-chapters tr[data-chapter="1"].read').count() === 1, 'chapter 1 has the quiet tick');
  await shot('reader-study-page');
  await page.click('[data-read]');
  await page.waitForSelector('.rd .board');
  await still(page);
  ok(await hash() === '#/study/' + ID + '/1/5' && await cur() === '5', 'Continue reading opens the reader at the saved move');
  await page.goto(BASE + '#/study');
  await page.waitForSelector('.st-shelf tbody tr');
  ok(/\d{4}/.test(await page.textContent('.st-shelf tbody tr .c-read')), 'the shelf\'s Last read has a date now: ' + await page.textContent('.st-shelf tbody tr .c-read'));

  // ── the Tablebase tab: chapter 3 (KQ against K) ──
  await open(ID + '/3');
  const before = await tbRequests();
  await tab('tablebase');
  await page.waitForSelector('[data-tb] .rd-tb-head');
  ok((await tbText()).startsWith('White to move: Win DTZ 13 DTM 23'), 'the result in words, with the distances: ' + await tbText());
  const rows = await page.$$eval('.rd-tbm', (r) => r.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
  ok(rows.join('|') === 'Qc6 Win DTZ 12 DTM 22|Qb3 Win DTZ 14 DTM 24|Qe4+ Draw DTZ 0', 'the moves, best first, for the mover (the server turned the signs round): ' + rows.join('|'));
  ok(await tbRequests() === before + 1, 'one request for the position');
  await shot('reader-tablebase');
  await page.click('.rd-tbm[data-uci="c2b3"]');
  await frames(page);
  ok(await page.isVisible('[data-line]') && (await lineText()).includes('Qb3') && await settled() === '8/8/8/4k3/8/1Q6/8/4K3', 'a tablebase move that isn\'t in the tree is an explored line');
  await page.waitForFunction(() => /Black to move/.test(document.querySelector('[data-tb]').textContent));
  ok((await tbText()).startsWith('Black to move: Unknown'), 'the pane follows the explored line\'s position: ' + await tbText());
  await key('Escape');
  await page.waitForFunction(() => /White to move: Win/.test(document.querySelector('[data-tb]').textContent));
  await page.click('.rd-tbm[data-uci="c2c6"]');
  await frames(page);
  ok(!(await page.isVisible('[data-line]')) && await cur() === '1', 'a tablebase move that is in the tree goes there');
  await page.waitForFunction(() => /Black to move: Loss/.test(document.querySelector('[data-tb]').textContent));
  const rows2 = await page.$$eval('.rd-tbm', (r) => r.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
  ok(rows2.join('|') === 'Kf5 Loss DTZ 11 DTM 21|Kd4 Loss DTZ 11 DTM 21', 'after 1.Qc6 Black is lost, and every move says so: ' + rows2.join('|'));
  // stepping fast asks only for the position stopped on: three steps, one request
  const n0 = await tbRequests();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  ok(await cur() === '4', 'three quick steps to 2...Kf6');
  await page.waitForFunction(() => /White to move: Unknown/.test(document.querySelector('[data-tb]').textContent));
  await wait(500);
  ok(await tbRequests() === n0 + 1, 'stepping fast asks about the last position only (' + (await tbRequests() - n0) + ' request)');
  // the engine tab isn't shown: nothing is asked for a position while its tab is hidden
  await tab('engine');
  const n1 = await tbRequests();
  await key('ArrowLeft');
  await wait(600);
  ok(await tbRequests() === n1, 'nothing is asked while the Tablebase tab is hidden');
  await tab('tablebase');
  await wait(600);
  ok(await tbRequests() === n1 + 1, 'showing the tab asks about the position on the board');
  // the same position again is kept in memory: no request
  await key('ArrowRight');
  await key('ArrowLeft');
  await wait(600);
  ok(await tbRequests() === n1 + 1, 'a position seen before is not asked again');

  // other chapters: a draw, a cursed win, a stalemate (a bare position), too many pieces, castling
  await open(ID + '/5');
  await page.waitForFunction(() => /White to move: Draw/.test(document.querySelector('[data-tb]').textContent));
  const draws = await page.$$eval('.rd-tbm', (r) => r.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
  ok(draws.length === 4 && draws.every((x) => /Draw DTZ 0$/.test(x)) && !/DTM/.test(draws.join()), 'two knights: a draw, four drawing moves (DTZ 0, no mate distance): ' + draws.join('|'));
  ok((await tbText()).includes('White to move: Draw DTZ 0'), 'a draw has DTZ 0: ' + await tbText());
  await open(ID + '/6');
  await page.waitForFunction(() => /Cursed win/.test(document.querySelector('[data-tb]').textContent));
  ok((await tbText()).includes('White to move: Cursed win') && (await tbText()).includes('the 50-move rule makes it a draw'), 'the 50-move rule: a cursed win with a tip: ' + await tbText());
  ok((await page.$$eval('.rd-tbm', (r) => r.map((x) => x.textContent))).some((x) => /Qc6\s*Cursed win/.test(x)), 'its moves are the mover\'s cursed wins');
  await open(ID + '/4');
  await page.waitForFunction(() => /Stalemate/.test(document.querySelector('[data-tb]').textContent));
  ok((await tbText()) === 'Stalemate: a draw', 'a stalemate says so, with no moves: ' + await tbText());
  ok((await page.textContent('.rd-bare')).includes('Black to move has no move') && (await page.textContent('.rd-nomoves')) === 'No moves in this chapter', 'a chapter with no moves: its note and "No moves in this chapter"');
  ok(await settled() === '7k/5Q2/8/8/8/8/8/K7' && await orientation() === 'black', 'the bare position is on the board, seen from Black');
  ok(await page.locator('.mt-m').count() === 0 && await page.isDisabled('[data-go="next"]') && await page.isDisabled('[data-go="prev"]'), 'no moves to step through');
  const nBare = await tbRequests();
  await open(ID + '/1');
  ok((await tbText()) === 'More than 7 pieces' && await tbRequests() === nBare, 'more than 7 pieces: said, and nothing asked');
  await open(ID + '/7');
  ok((await tbText()) === 'Castling is still possible' && await tbRequests() === nBare, 'castling rights: said, and nothing asked');

  // the tablebase's failures: unreachable, then busy (it is not asked again for a minute after that)
  // (chapter 5's second and first positions: never asked before, so neither the browser nor the server has them)
  await control('_fake/tablebase/fail', { status: 500, count: 1 });
  await open(ID + '/5/2');
  await page.waitForSelector('[data-retry]');
  ok((await tbText()).startsWith('The tablebase couldn\'t be reached.'), 'a broken tablebase: "couldn\'t be reached" and Try again: ' + await tbText());
  await page.click('[data-retry]');
  await page.waitForFunction(() => /White to move: Unknown/.test(document.querySelector('[data-tb]').textContent));
  ok(!(await page.isVisible('[data-retry]')), 'Try again asks again, and the answer replaces the message');
  await control('_fake/tablebase/fail', { status: 429, count: 5 });
  await key('ArrowLeft');
  await page.waitForSelector('[data-retry]');
  ok((await tbText()).startsWith('The tablebase is busy'), 'a busy tablebase says so: ' + await tbText());
  await page.click('[data-retry]');
  await page.waitForSelector('[data-retry]');
  ok((await tbText()).startsWith('The tablebase is busy') && await page.locator('[data-retry]').count() === 1, 'and Try again offers itself again');
  await shot('reader-tablebase-busy');
  await control('_fake/tablebase/fail', { status: 0 });

  // ── the Engine tab: off the first time, on when asked, with its own memory ──
  await open(ID + '/1/3');
  await tab('engine');
  ok(!(await page.isChecked('[data-eng-toggle]')) && /off/i.test(await page.textContent('[data-ep]')), 'the engine is off: its panel says so');
  await page.check('[data-eng-toggle]');
  await page.waitForSelector('.bp-eval:not([hidden])');
  ok(await page.isVisible('.bp-eval'), 'switched on: the eval bar is there');
  await page.waitForFunction(() => document.querySelectorAll('.ep-line:not(.ep-none) .ep-mv').length > 0, null, { timeout: 30000 });
  ok(await page.locator('.ep-line:not(.ep-none)').count() >= 1, 'the engine shows lines for the position');
  await page.waitForFunction(() => document.querySelectorAll('.b-arrows .ar.c-green').length > 0, null, { timeout: 15000 }).catch(() => {});
  ok(await page.evaluate(() => localStorage.getItem('ericscastle.study.engine')) === 'on' && await page.evaluate(() => localStorage.getItem('ericscastle.analyse.engine')) === null, 'on is remembered under the Study\'s own key, not Analyse\'s');
  await shot('reader-engine');
  // a line's moves that are the study's own (here its Petroff side line, 2...Nf6 3.Nxe5) are steps in the study; the fifth
  // move of any line is past what the chapter has
  await page.waitForSelector('.ep-line:not(.ep-none) .ep-mv[data-p="5"]', { timeout: 30000 });
  await page.click('.ep-line:not(.ep-none) .ep-mv[data-p="5"]');
  await frames(page);
  ok(await page.isVisible('[data-line]') && (await lineText()).includes('Your line:'), 'a move of an engine line is an explored line: ' + await lineText());
  await key('Escape');
  await page.reload();
  await page.waitForSelector('.rd .board');
  ok(await page.isChecked('[data-eng-toggle]') && await page.isVisible('.bp-eval'), 'a reload keeps it on');
  await page.uncheck('[data-eng-toggle]');
  await frames(page);
  ok(!(await page.isVisible('.bp-eval')) && await page.evaluate(() => localStorage.getItem('ericscastle.study.engine')) === 'off', 'switched off: no eval bar');

  // ── Analyse this position ──
  await open(ID + '/1/3');
  await page.click('[data-go="analyse"]');
  await page.waitForSelector('.view-analyse .bp-board');
  await still(page);
  const h = decodeURIComponent(await hash());
  ok(h === '#/analyse/fen/rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2', 'Analyse opens at the position\'s FEN: ' + h);
  await key('f');  // (a board that starts from Black's side only says so once flipped)
  const shownAt = await settled();
  ok(shownAt === 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R', 'and shows it: ' + shownAt);
  await page.goBack();
  await page.waitForSelector('.rd .board');
  ok(await hash() === '#/study/' + ID + '/1/3', 'Back returns to the reader\'s move');
  await still(page);

  // ── the keys are the reader's only: the Guide lists them ──
  await page.goto(BASE + '#/guide');
  await page.waitForSelector('.guide-keys');
  const cols = await page.$$eval('.guide-keycols > div', (d) => d.map((x) => x.querySelector('h3').textContent));
  ok(cols.includes('Study'), 'the Guide\'s keys have a Study column: ' + cols.join());
  const studyKeys = await page.$$eval('.guide-keycols > div', (d) => (d.find((x) => x.querySelector('h3').textContent === 'Study') || document.body).textContent.replace(/\s+/g, ' '));
  ok(/Home/.test(studyKeys) && /Esc/.test(studyKeys) && /Leave your own line/.test(studyKeys), 'with ← →, Home End, F and Esc: ' + studyKeys);
  // on the shelf the reader's keys do nothing, and Home still scrolls (the tab from the Guide is the reader where it
  // was left; the tab again is the shelf)
  await page.click('.tab[data-view="study"]');
  await page.waitForSelector('.rd .board');
  await page.click('.tab[data-view="study"]');
  await page.waitForSelector('.st-shelf tbody tr');
  const prevented = await page.evaluate(() => { const e = new KeyboardEvent('keydown', { key: 'Home', cancelable: true, bubbles: true }); document.body.dispatchEvent(e); return e.defaultPrevented; });
  ok(!prevented, 'the reader\'s keys leave the shelf alone (Home is not taken)');

  // ── edge cases: a chapter out of range ──
  await open(ID + '/9', '.rd-msg');
  ok((await page.textContent('.rd-msg')).includes('This study has no chapter 9.') && await page.getAttribute('.rd-msg a[data-back]', 'href') === '#/study/' + ID, 'a chapter out of range: its sentence and a link to the study');
  await open('st-im-000000000000/1', '.rd-msg');
  ok((await page.textContent('.rd-msg')).includes('isn\'t on the shelf') && await page.getAttribute('.rd-msg a[data-back]', 'href') === '#/study', 'a study that isn\'t there: its sentence and a link to the shelf');

  // ── the German words ──
  await api('/api/settings', { method: 'PATCH', body: { lang: 'de' } });
  await open(ID + '/3');
  ok((await page.textContent('[data-of]')) === 'Kapitel 3 von 7' && (await page.textContent('[data-go="analyse"]')) === 'Diese Stellung analysieren' && (await page.textContent('[data-go="flip"]')) === 'Drehen', 'the reader in German: ' + await page.textContent('[data-of]'));
  ok((await page.textContent('[data-back]')).includes('Reader test book') && (await page.textContent('[data-tab="tablebase"]')) === 'Endspieltabelle', 'its tabs in German');
  await tab('tablebase');
  await page.waitForFunction(() => /am Zug/.test(document.querySelector('[data-tb]').textContent));
  ok((await tbText()).startsWith('Weiß am Zug: Gewinn DTZ 13'), 'the tablebase in German: ' + await tbText());
  await open(ID + '/1');
  ok((await tbText()) === 'Mehr als 7 Steine', 'more than 7 pieces, in German');
  await tab('engine');
  await move('a2', 'a3');
  await move('a7', 'a6');
  ok((await lineText()).startsWith('Deine Zugfolge:') && (await page.textContent('[data-go="back"]')) === 'Zurück zur Studie', 'the explored line in German: ' + await lineText());
  await page.goto(BASE + '#/study/' + ID);
  await page.waitForSelector('.st-chapters');
  ok((await page.textContent('[data-read]')) === 'Weiterlesen', 'Continue reading in German');
  await page.goto(BASE + '#/study');
  await page.waitForSelector('.st-shelf tbody tr');
  const deHead = await page.$$eval('.st-shelf thead th', (x) => x.map((y) => y.textContent.trim()).filter(Boolean));
  ok(deHead[7] === 'Zuletzt gelesen', 'Last read in German: ' + deHead.join());
  await api('/api/settings', { method: 'PATCH', body: { lang: 'en' } });

  // ── phone width ──
  await page.setViewportSize({ width: 390, height: 820 });
  await open(ID + '/3');
  await tab('tablebase');
  await page.waitForSelector('[data-tb] .rd-tb-head');
  ok(await noOverflow(), 'no sideways scroll at 390 px');
  const lay = await page.evaluate(() => {
    const r = (s) => document.querySelector(s).getBoundingClientRect();
    return { board: r('.bp-board'), tree: r('.rd-tree'), tools: r('.rd-tools'), vw: innerWidth };
  });
  ok(lay.board.bottom <= lay.tree.top + 1 && lay.tree.bottom <= lay.tools.top + 1, 'the board is above the tree, the tree above the tools');
  ok(lay.board.left >= 0 && lay.board.right <= lay.vw && lay.tree.right <= lay.vw, 'board and tree fit the width');
  await shot('reader-390', { fullPage: true });
  await open(ID + '/1/3');
  await tab('engine');
  ok(await noOverflow(), 'no sideways scroll with the Engine tab either');
  await page.goto(BASE + '#/study/' + ID);
  await page.waitForSelector('.st-chapters');
  ok(await noOverflow(), 'nor on the study\'s page');
  await page.setViewportSize({ width: 1280, height: 820 });

  // ── dark and light ──
  await open(ID + '/1/3');
  await page.emulateMedia({ colorScheme: 'dark' });
  await still(page);
  await shot('reader-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await still(page);

  // ── the fair-play lock ──
  await page.goto(BASE + '#/settings/lichess');
  await page.waitForSelector('[data-signin] [data-signin-go]');
  await page.click('[data-signin-go]');
  await until(async () => /Signed in to Lichess as Z_sl\./.test(await page.locator('.toast .toast-t').last().textContent().catch(() => '')), 15000);
  await open(ID + '/1/3');
  ok(await cur() === '3', 'the reader is at 2.Nf3 before the game starts');
  await tab('tablebase');
  await page.evaluate(() => { window.__same = 1; });
  await control('_fake/lichess/game/start', {
    gameId: 'qf9BRm9Q', fullId: 'qf9BRm9Qabcd', color: 'white', speed: 'blitz', perf: 'blitz', rated: true,
    opponent: { id: 'rival', username: 'Rival', rating: 1800 }, compat: { board: false, bot: false },
  });
  await page.waitForSelector('.rd-lock');
  const sentence = 'Your Lichess game against Rival is in progress: the engine, hints, the explorer and the book are off until it ends.';
  ok((await page.textContent('.rd-lock')).includes(sentence), 'the lock\'s sentence replaces the chapter, with no reload');
  ok(await page.locator('.board').count() === 0 && await page.locator('.rd-tree').count() === 0 && await page.locator('[data-tb]').count() === 0 && await page.locator('[data-engine]').count() === 0, 'no board, tree, engine or tablebase while locked');
  ok(await page.locator('.rd-lock a[data-game]').count() === 1 && /lichess\.org/.test(await page.getAttribute('.rd-lock a[data-game]', 'href')) && await page.getAttribute('.rd-lock a[data-back]', 'href') === '#/study/' + ID, 'a link to the game, and one back to the study');
  const refused = await api('/api/studies/' + ID + '/chapters/1');
  const refusedTb = await api('/api/tablebase?fen=' + encodeURIComponent('8/8/8/4k3/8/8/2Q5/4K3 w - - 0 1'));
  ok(refused.status === 403 && refusedTb.status === 403, 'the server refuses the chapter and the tablebase while it lasts');
  await shot('reader-locked');
  // the study's page: Download PGN says the lock's sentence instead of saving the server's refusal as a file
  await open(ID, '[data-download]');
  let downloaded = false;
  page.once('download', () => { downloaded = true; });
  await page.click('[data-download]');
  await until(async () => (await page.locator('.toast .toast-t').last().textContent().catch(() => '')).includes(sentence), 5000);
  ok(!downloaded && (await page.locator('.toast .toast-t').last().textContent()).includes(sentence), 'Download PGN during the game: the lock\'s sentence, no file');
  // a reload during the game: the lock again
  await open(ID + '/1/3', '.rd-lock');
  await page.waitForSelector('.rd-lock');
  ok((await page.textContent('.rd-lock')).includes(sentence), 'opened during the game: the same sentence');
  await page.evaluate(() => { window.__same = 1; });
  await control('_fake/lichess/game/finish', { gameId: 'qf9BRm9Q' });
  await page.waitForSelector('.rd .board', { timeout: 15000 });
  await still(page);
  ok(await page.evaluate(() => window.__same === 1), 'the game ends: the chapter comes back with no reload');
  ok(await cur() === '3' && await hash() === '#/study/' + ID + '/1/3' && await settled() === 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R', 'where it was: 2.Nf3');

  // ── a study deleted while the reader is open ──
  await api('/api/studies/' + ID, { method: 'DELETE', body: {} });
  await open(ID + '/1', '.rd-msg');
  ok((await page.textContent('.rd-msg')).includes('isn\'t on the shelf any more'), 'a deleted study: its sentence');

  ok(errors.length === 0, 'no console errors or failed requests' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
