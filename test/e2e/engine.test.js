// The live engine in Analyse, against a real Stockfish. Run by run.js (which gives the server the dev Stockfish as
// its engine, 1 thread, 32 MB); or: node engine.test.js <baseURL> (the suite does the same setup itself first, from
// ERICSCASTLE_STOCKFISH or the dev path). Covers: off the first time (no live.start), the toggle remembered, lines + eval
// bar + arrows that follow the cursor (debounced), move numbers for either side, a mate in one (M1) and a mate on the
// board, scores from White's view with Black to move, the free board, a variation, x keeping the engine's arrows,
// previewing a line (click, ← →, Esc, the current move, a move made from it), New analysis (z) to the free board's
// start, turning it off (live.stop, no more
// live.info), leaving the view, a second window taking the engine ("replaced") and taking it back, a missing engine
// (the install offer, no download), motion off, and screenshots in light, dark and at 390 px.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ok, done, wait, frames: paint, still, until, launch, watch, request, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const OUT = __dirname + '/shots/';  // gitignored
const STOCKFISH = process.env.ERICSCASTLE_STOCKFISH || path.join(os.homedir(), '.cache/ericscastle-dev/stockfish/stockfish-linux-arm64-universal');

async function call(method, route, body) {
  const res = await request(BASE, route, { method, body });
  if (res.status >= 400) throw new Error(`${method} ${route}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

const MATE_IN_1 = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';        // Ra8#
const WHITE_UP_BLACK_TO_MOVE = '4k3/8/8/8/8/8/8/Q3K3 b - - 0 1'; // White a queen up, Black to move: + from White's view
const BLACK_UP_BLACK_TO_MOVE = 'q3k3/8/8/8/8/8/8/4K3 b - - 0 1'; // Black a queen up: −

(async () => {
  // ── setup: the engine (idempotent), and a game to look at ──
  // auto-analyse off: a game analysed in the background would add its labels and the better move's arrow mid-suite
  await call('PATCH', 'api/settings', { engineThreads: 1, engineHash: 32, motion: 'expressive', theme: 'system', autoAnalyse: false });
  await call('POST', 'api/engine/custom', { path: STOCKFISH });
  // Lichess's own analysis (the "Inaccuracy. Na5 was best." comments and ?! marks) would make Analyse show the game as a tree
  // (analysetree suite); this suite is about the move list, so it takes the game without them
  const plain = fs.readFileSync(__dirname + '/fixtures/lichess-one.pgn', 'utf8').replace(/\{ \([^}]*\}\s*/g, '').replace(/(\w)(\?\?|\?!)/g, '$1');
  const imp = await call('POST', 'api/games/import', { pgn: plain });
  const GAME = [...imp.added, ...imp.duplicates].find((id) => id === 'li-abcdEFGH');
  ok(!!GAME, 'the fixture game is in the library');
  const plies = (await call('GET', 'api/games/' + GAME)).plies;

  const { browser, ctx, page } = await launch({ viewport: { width: 1360, height: 860 } });
  const errors = [];
  const sockets = [];  // every WebSocket any page opened
  const frames = [];   // { page, dir: "sent" | "got", msg }
  const watchPage = (page, name) => watch(page, {
    errors, name,
    ignoreFailed: (url) => /\/ws$/.test(url),
    websocket: (ws) => {
      sockets.push({ page: name, url: ws.url() });
      const add = (dir) => (f) => { try { frames.push({ page: name, dir, msg: JSON.parse(f.payload), at: Date.now() }); } catch { /* not JSON */ } };
      ws.on('framesent', add('sent'));
      ws.on('framereceived', add('got'));
    },
  });
  watchPage(page, 'A');

  const shot = (name, p = page) => snap(p, OUT + name + '.png');
  const sent = (t, name = 'A') => frames.filter((f) => f.page === name && f.dir === 'sent' && f.msg.t === t);
  const got = (t, name = 'A') => frames.filter((f) => f.page === name && f.dir === 'got' && f.msg.t === t);
  // the live.info count once no new line has arrived for a moment: an in-flight engine result can still land just
  // after live.stop, and the negative checks below need a quiet baseline (they then check nothing NEW arrives)
  const infoSettled = async () => {
    let n = got('live.info').length, at = Date.now();
    while (Date.now() - at < 400) {
      await wait(50);
      if (got('live.info').length !== n) { n = got('live.info').length; at = Date.now(); }
    }
    return n;
  };
  const lines = (p = page) => p.$$eval('.ep-line:not(.ep-none)', (ls) => ls.map((l) => ({
    ev: l.querySelector('.ep-ev').textContent,
    moves: [...l.querySelectorAll('.ep-mv')].map((b) => b.textContent),
    sans: [...l.querySelectorAll('.ep-mv')].map((b) => b.lastChild.textContent),
  })));
  const waitLines = (p = page, n = 2, timeout = 15000) => p.waitForFunction((n) => document.querySelectorAll('.ep-line:not(.ep-none) .ep-mv').length > 0 &&
    document.querySelectorAll('.ep-line:not(.ep-none)').length >= n, n, { timeout }).then(() => true, () => false);
  const state = (p = page) => p.textContent('.ep-state');
  // wait until the status shows at least depth d (the first snapshots have short lines)
  const waitDepth = (d, p = page) => p.waitForFunction((d) => +((/depth (\d+)/.exec(document.querySelector('.ep-state').textContent) || [])[1] || 0) >= d, d, { timeout: 15000 }).then(() => true, () => false);
  const bar = (p = page) => p.evaluate(() => {
    const e = document.querySelector('.evalbar');
    return { off: e.classList.contains('eb-off'), flip: e.classList.contains('eb-flip'), blackAhead: e.classList.contains('eb-black-ahead'),
      p: +getComputedStyle(e).getPropertyValue('--p'), text: e.querySelector('.eb-n')?.textContent || '' };
  });
  // the arrows on the board, without any shrinking away
  const arrows = (p = page) => p.evaluate(() => [...document.querySelectorAll('.b-arrows .ar:not(.ar-preview):not(.ar-out)')]
    .map((a) => a.getAttribute('class').match(/c-(\w+)/)[1]));
  // the board's placement as drawn (pieces by where they are on screen), and the cursor's FEN from the panel's lines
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
  // the placement after playing sans from fen (chess.js in the page)
  const after = (fen, sans, p = page) => p.evaluate(async ([fen, sans]) => {
    const { Chess } = await import('/static/vendor/chess.js');
    const c = new Chess(fen);
    for (const s of sans) c.move(s);
    return c.fen();
  }, [fen, sans]);
  const center = (sq, p = page) => p.evaluate((sq) => {
    const b = document.querySelector('.board'), r = b.getBoundingClientRect(), black = b.dataset.orientation === 'black';
    const f = sq.charCodeAt(0) - 97, rk = +sq[1] - 1, x = black ? 7 - f : f, y = black ? rk : 7 - rk;
    return { x: r.left + (x + 0.5) * r.width / 8, y: r.top + (y + 0.5) * r.height / 8 };
  }, sq);
  const click = async (sq, p = page) => { await p.evaluate(() => scrollTo(0, 0)); const c = await center(sq, p); await p.mouse.click(c.x, c.y); await paint(p); };
  const lastInfo = (name = 'A') => got('live.info', name).at(-1)?.msg;
  // the newest live.start's FEN, and wait for an info about it
  const infoFor = (fen, name = 'A', timeout = 15000) => new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      const f = got('live.info', name).find((x) => x.msg.fen === fen && x.msg.lines?.length);
      if (f) return resolve(f.msg);
      if (Date.now() - t0 > timeout) return resolve(null);
      setTimeout(tick, 50);
    };
    tick();
  });
  const openFen = async (fen, p = page) => {
    await p.goto(BASE + '#/analyse/fen/' + encodeURIComponent(fen));
    await p.waitForSelector('.board .pc');
  };

  // ── off the very first time: no socket, an empty dashed slot for the bar ──
  await page.goto(BASE + '#/analyse/' + GAME);
  await page.waitForSelector('.movelist .ml-m');
  await page.waitForFunction(() => /Off/.test(document.querySelector('.ep-state')?.textContent || '') && document.querySelector('.evalbar')?.classList.contains('eb-off'));
  ok(!(await page.isChecked('[data-eng-toggle]')), 'the engine is off the first time');
  ok((await bar()).off, 'off: the eval bar is an empty slot');
  ok(/Off/.test(await state()), 'off: the panel says so');
  // a game's view listens on the socket for its game analysis (M4), but asks the live engine nothing while it's off
  ok(sockets.length <= 1 && sent('live.start').length === 0, 'off: no live.start (at most the one socket, for game analysis)');
  ok((await page.getAttribute('[data-tab="engine"]', 'aria-selected')) === 'true' && !(await page.isVisible('[data-book]')), 'the Engine tab is on show');
  await shot('engine-off');

  // ── on: lines, the bar, arrows ──
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');  // after 3… Nf6: White to move, move 4
  await page.click('.an-eng-on');
  ok(await page.isChecked('[data-eng-toggle]'), 'the engine\'s box turns it on (ticked)');
  ok(await waitLines(), 'lines appear');
  ok(await waitDepth(8), 'the engine reaches depth 8');
  let ls = await lines();
  ok(ls.length === 3, 'three lines (' + ls.length + ')');
  ok(ls.every((l) => /^([+−]\d+\.\d\d|0\.00|[+−]M\d+)$/.test(l.ev)), 'each line has a score: ' + ls.map((l) => l.ev).join(' '));
  ok(/^4\./.test(ls[0].moves[0]) && !/^\d/.test(ls[0].moves[1]) && /^5\./.test(ls[0].moves[2]), 'move numbers from White\'s move 4: ' + ls[0].moves.slice(0, 3).join(' '));
  ok(/depth \d+/.test(await state()), 'the status shows the depth: ' + (await state()).trim());
  let b = await bar();
  ok(!b.off && b.text !== '' && b.p > 0 && b.p < 1, `the eval bar shows a number (${b.text}, ${b.p})`);
  let ar;
  // the engine's arrows: one per line, all green and wavy; the best opaque, the others more transparent
  const engArrows = () => page.evaluate(() => [...document.querySelectorAll('.b-arrows .ar.c-green:not(.ar-out)')]
    .map((g) => ({ wave: g.classList.contains('ar-wave'), o: +g.style.opacity })));
  const graded = (ea) => ea.length >= 1 && ea.length <= 3 && ea.every((a) => a.wave);
  // the lines change as it deepens: wait until no arrow is on its way in or out
  const ea = (await until(async () => { const a = await engArrows(); return graded(a) ? a : null; }, 3000)) || [];
  ok(graded(ea), 'a wavy green arrow for each line: ' + ea.map((a) => (a.wave ? '~' : '|')).join(''));
  ok(ea.every((a, i) => a.o > 0 && a.o <= 1 && (i === 0 || a.o >= ea[i - 1].o)) && ea[ea.length - 1].o === 1,
    'each engine arrow is graded by opacity, the best opaque (weakest first): ' + ea.map((a) => a.o).join(' / '));
  ok(await page.evaluate(() => localStorage.getItem('ericscastle.analyse.engine')) === 'on', 'the engine on is remembered');
  ok(sockets.length === 1 && sent('live.start').length >= 1, 'on: one socket, live.start sent');
  const start0 = sent('live.start').at(-1).msg;
  ok(start0.multipv === 3, 'live.start asks for 3 lines');

  // stepping: Black to move now, numbers "4…"; the lines follow the cursor. The panel keeps its height while the
  // lines go and come back (sampled every frame through the step)
  const panelH = () => page.evaluate(() => document.querySelector('.an-engine').getBoundingClientRect().height);
  const h0 = await panelH();
  await page.evaluate(() => { window.__eh = new Set(); const f = () => { window.__eh.add(Math.round(document.querySelector('.an-engine').getBoundingClientRect().height)); window.__ehRaf = requestAnimationFrame(f); }; f(); });
  await page.keyboard.press('ArrowRight');  // 4. Ng5
  const fenNg5 = plies[6].fen;
  ok(!!(await infoFor(fenNg5)), 'stepping: a live.start and lines for the new position');
  await page.waitForFunction(() => {
    const ms = [...(document.querySelector('.ep-line:not(.ep-none)')?.querySelectorAll('.ep-mv') || [])];
    return ms.length >= 2 && ms[0].textContent.startsWith('4…');
  }, null, { timeout: 8000 }).catch(() => {});
  ls = await lines();
  ok(/^4…/.test(ls[0]?.moves[0] || '') && /^5\./.test(ls[0]?.moves[1] || ''), 'Black to move: "4… d5 5. exd5": ' + (ls[0]?.moves.slice(0, 2).join(' ') || '-'));
  const hs = await page.evaluate(() => { cancelAnimationFrame(window.__ehRaf); return [...window.__eh]; });
  ok(hs.length === 1 && hs[0] === Math.round(h0), `the engine panel keeps its height through a step (${hs.join(', ')} px)`);
  ok(sent('live.start').at(-1).msg.fen === fenNg5, 'the newest live.start is the cursor\'s position');
  // debounce: five quick steps ask once (or twice) for the position stopped on
  const before = sent('live.start').length;
  for (let i = 0; i < 5; i++) { await page.keyboard.press('ArrowRight'); await wait(30); }  // rapid presses: the debounce is what's tested
  const fen5 = plies[11].fen;
  const burst = (await until(() => {
    const b = sent('live.start').slice(before);
    return b.length && b.at(-1).msg.fen === fen5 ? b : null;
  }, 5000)) || sent('live.start').slice(before);
  ok(burst.length >= 1 && burst.length <= 2 && burst.at(-1).msg.fen === fen5, `stepping fast asks for the last position only (${burst.length} live.start)`);
  ok(await waitLines(), 'lines after the fast steps');
  // the lines' first moves are legal in the cursor's position, the green arrow is the best move
  ls = await lines();
  const legal = await page.evaluate(async ([fen, san]) => { const { Chess } = await import('/static/vendor/chess.js'); try { new Chess(fen).move(san); return true; } catch { return false; } }, [fen5, ls[0].sans[0]]);
  ok(legal, 'the best line starts with a legal move: ' + ls[0].sans[0]);
  await shot('engine-light');

  // remembered across a reload
  await page.reload();
  await page.waitForSelector('.movelist .ml-m');
  ok(await page.isChecked('[data-eng-toggle]'), 'after a reload the engine is still on');
  ok(await waitLines(), 'and analyses again');
  const curPly = await page.evaluate(() => +(document.querySelector('.movelist .ml-m.cur')?.dataset.ply || 0));
  ok(curPly === 12, `a reload keeps the game at its move (ply ${curPly})`);
  await page.keyboard.press('Home');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');  // after 2… Nc6
  ok(!!(await infoFor(plies[3].fen)), 'lines for 2… Nc6');
  await waitLines();

  // ── x hides your arrows, not the engine's ──
  await page.waitForFunction(() => document.querySelectorAll('.b-arrows .ar.c-green').length === 1, null, { timeout: 8000 }).catch(() => {});
  const a1 = await center('a2'), a2 = await center('a4');
  await page.mouse.move(a1.x, a1.y); await page.mouse.down({ button: 'right' }); await page.mouse.move(a2.x, a2.y, { steps: 4 }); await page.mouse.up({ button: 'right' });
  const inks = (has) => page.waitForFunction((has) => [...document.querySelectorAll('.b-arrows .ar:not(.ar-preview):not(.ar-out)')].map((a) => a.getAttribute('class')).some((c) => c.includes('c-ink')) === has, has);
  await inks(true);
  ar = await arrows();
  ok(ar.includes('ink') && ar.includes('green'), 'your arrow and the engine\'s together: ' + ar.join(','));
  await page.click('[data-go="arrows"]');
  await page.evaluate(() => scrollTo(0, 0));
  await inks(false);
  ar = await arrows();
  ok(!ar.includes('ink') && ar.includes('green'), 'Arrows hides yours, the engine\'s stay: ' + ar.join(','));
  await page.click('[data-go="arrows"]');
  await page.evaluate(() => scrollTo(0, 0));
  await inks(true);

  // ── preview a line: click its third move, walk it, come back ──
  const cursorFen = plies[3].fen;
  await page.waitForFunction(() => document.querySelector('.ep-line:not(.ep-none) .ep-mv')?.textContent.startsWith('3.'), null, { timeout: 8000 }).catch(() => {});
  const pvOn = () => page.waitForSelector('[data-pvrow]', { state: 'visible' });
  const pvOff = () => page.waitForSelector('[data-pvrow]', { state: 'hidden' });
  const at = (fen) => until(async () => (await placement()) === fen.split(' ')[0]);
  await page.click('.ep-line:first-child .ep-mv[data-p="3"]');
  await pvOn();
  await page.waitForFunction(() => document.querySelector('.ep-line:first-child .ep-mv[data-p="3"]')?.classList.contains('cur'));
  ls = await lines();  // read after the click: the preview freezes the lines, which may have changed just before
  const want3 = await after(cursorFen, ls[0].sans.slice(0, 3));
  await at(want3);
  ok((await placement()) === want3.split(' ')[0], 'clicking a line\'s third move shows that position');
  ok(await page.isVisible('[data-pvrow]') && /Previewing line 1/.test(await page.textContent('[data-pvrow]')), 'a row says it\'s a preview: ' + (await page.textContent('[data-pvtext]')));
  ok(await page.$('.ep-line:first-child .ep-mv[data-p="3"].cur') !== null, 'the previewed move is inked');
  ok((await arrows()).length === 0, 'no engine arrows on a preview');
  // the line as the preview froze it (it may have changed after ls was read, past the clicked move)
  const frozen = (await lines())[0], held = frozen.moves.join(' ');
  await wait(1200);  // a negative check: the lines must hold still while previewing
  ok((await lines())[0].moves.join(' ') === held, 'the lines hold still while previewing');
  await page.keyboard.press('ArrowLeft');
  await at(await after(cursorFen, frozen.sans.slice(0, 2)));
  ok((await placement()) === (await after(cursorFen, frozen.sans.slice(0, 2))).split(' ')[0] && await page.$('.ep-mv[data-p="2"].cur') !== null, '← steps back along the line');
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  await at(await after(cursorFen, frozen.sans.slice(0, 4)));
  ok((await placement()) === (await after(cursorFen, frozen.sans.slice(0, 4))).split(' ')[0], '→ walks on along the line');
  await page.keyboard.press('Escape');
  await pvOff();
  await at(cursorFen);
  ok((await placement()) === cursorFen.split(' ')[0] && !(await page.isVisible('[data-pvrow]')), 'Esc comes back to the position');
  ok((await arrows()).includes('green'), 'the engine\'s arrows are back');
  // the current move in the move list comes back too
  await page.click('.ep-line:nth-child(2) .ep-mv[data-p="1"]');
  await pvOn();
  ok(await page.isVisible('[data-pvrow]'), 'clicking line 2\'s first move previews it');
  await page.click('.movelist .ml-m.cur');
  await pvOff();
  await at(cursorFen);
  ok((await placement()) === cursorFen.split(' ')[0] && !(await page.isVisible('[data-pvrow]')), 'clicking the current move comes back');
  // the best line's first move previews it; ← from its first move comes back
  await page.click('.ep-line:first-child .ep-mv[data-p="1"]');
  await page.waitForFunction(() => document.querySelector('.ep-line:first-child .ep-mv[data-p="1"]')?.classList.contains('cur'));
  ok(await page.$('.ep-line:first-child .ep-mv[data-p="1"].cur') !== null, 'the best line\'s first move previews it');
  await page.keyboard.press('ArrowLeft');
  await pvOff();
  await at(cursorFen);
  ok(!(await page.isVisible('[data-pvrow]')) && (await placement()) === cursorFen.split(' ')[0], '← from the first move comes back');
  await shot('engine-light-lines');
  // a move made on a preview explores from there: the line's moves, then yours, as a variation
  await page.click('.ep-line:first-child .ep-mv[data-p="2"]');
  await pvOn();
  ls = await lines();  // as frozen by the preview
  const pvFen = await after(cursorFen, ls[0].sans.slice(0, 2));
  const mv = await page.evaluate(async (fen) => { const { Chess } = await import('/static/vendor/chess.js'); const m = new Chess(fen).moves({ verbose: true }).find((m) => !m.promotion); return { from: m.from, to: m.to, san: m.san }; }, pvFen);
  await click(mv.from); await click(mv.to);
  await pvOff();
  const varFen = await after(pvFen, [mv.san]);
  await at(varFen);
  const varText = await page.textContent('.ml-var').catch(() => '');
  ok(!(await page.isVisible('[data-pvrow]')) && varText.includes(mv.san) && (await placement()) === varFen.split(' ')[0],
    `a move on a preview explores from there: the line's moves, then yours (${varText.replace(/\s+/g, ' ').trim()})`);

  // ── a variation is analysed too ──
  ok(!!(await infoFor(varFen)), 'the variation\'s position is analysed');
  await page.click('[data-go="back"]');
  await paint(page);

  // ── mate in one: +M1 and M1 on the bar; then the mate on the board ──
  await openFen(MATE_IN_1);
  ok(!!(await infoFor(MATE_IN_1)), 'mate in one: analysed');
  await page.waitForFunction(() => document.querySelector('.ep-line .ep-ev')?.textContent === '+M1', null, { timeout: 10000 }).catch(() => {});
  ls = await lines();
  ok(ls[0]?.ev === '+M1' && ls[0]?.sans[0] === 'Ra8#', 'the best line is +M1, Ra8#: ' + (ls[0] ? ls[0].ev + ' ' + ls[0].sans[0] : '-'));
  b = await bar();
  ok(b.text === 'M1' && b.p === 1, `the bar is full for White with M1 (${b.text}, ${b.p})`);
  await shot('engine-mate-in-1');
  const startsBefore = sent('live.start').length;
  await click('a1'); await click('a8');
  await page.waitForFunction(() => /Checkmate\. White wins\./.test(document.querySelector('.ep-state').textContent));
  ok(/Checkmate\. White wins\./.test(await state()), 'a mate on the board: "Checkmate. White wins."');
  b = await bar();
  ok(b.p === 1 && b.text === '#', `the bar is White's (${b.text}, ${b.p})`);
  ok(sent('live.start').length === startsBefore, 'a finished position isn\'t sent to the engine');

  // ── Black to move: scores from White's point of view ──
  await openFen(WHITE_UP_BLACK_TO_MOVE);
  ok(!!(await infoFor(WHITE_UP_BLACK_TO_MOVE)), 'White a queen up, Black to move: analysed');
  await waitLines(page, 1);
  ls = await lines();
  b = await bar();
  ok(/^\+/.test(ls[0]?.ev || '') && !b.blackAhead && b.p > 0.6, `it's + for White (${ls[0]?.ev}, bar ${b.p.toFixed(2)})`);
  ok(/^1…/.test(ls[0]?.moves[0] || ''), 'Black\'s first move is numbered "1…": ' + ls[0]?.moves[0]);
  ok(b.flip, 'a free board from a Black-to-move FEN is seen from Black\'s side, and so is the bar');
  await openFen(BLACK_UP_BLACK_TO_MOVE);
  ok(!!(await infoFor(BLACK_UP_BLACK_TO_MOVE)), 'Black a queen up, Black to move: analysed');
  await waitLines(page, 1);
  ls = await lines();
  b = await bar();
  ok(/^−/.test(ls[0]?.ev || '') && b.blackAhead && b.p < 0.4, `it's − for White (${ls[0]?.ev}, bar ${b.p.toFixed(2)})`);
  // flipping turns the bar with the board
  await page.keyboard.press('f');
  await page.waitForFunction(() => !document.querySelector('.evalbar').classList.contains('eb-flip'));
  ok(!(await bar()).flip, 'f flips the bar with the board');

  // ── the free board: a move made is analysed ──
  // (#/analyse alone is the position shown last; New analysis is the free board at the start)
  await page.goto(BASE + '#/analyse');
  await page.waitForSelector('.board .pc');
  await page.click('.an-new');
  await page.waitForFunction(() => location.hash === '#/analyse' && !document.querySelector('.an-moves .ml-m'));
  await page.waitForSelector('.board .pc');
  ok(await waitLines(), 'the free board is analysed from the start');
  const e4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  await click('e2'); await click('e4');
  await at(e4);
  const i4 = await infoFor(e4);
  ok(!!i4, 'after 1. e4 on the free board the new position is analysed');
  await page.waitForFunction(() => document.querySelector('.ep-line:not(.ep-none) .ep-mv')?.textContent.startsWith('1…'), null, { timeout: 8000 }).catch(() => {});
  ok(/^1…/.test((await lines())[0]?.moves[0] || ''), 'its lines start "1…"');

  // ── another window takes the engine: "replaced", and taking it back ──
  await page.goto(BASE + '#/analyse/' + GAME);
  await page.waitForSelector('.movelist .ml-m');
  ok(await waitLines(), 'window A analyses');
  const pageB = await ctx.newPage();
  watchPage(pageB, 'B');
  await pageB.goto(BASE + '#/analyse');
  await pageB.waitForSelector('.board .pc');
  ok(await waitLines(pageB), 'window B (engine on, remembered) analyses');
  const visA = await page.evaluate(() => document.visibilityState);
  await page.waitForFunction(() => /Another window is using the engine\./.test(document.querySelector('.ep-state').textContent), null, { timeout: 8000 }).catch(() => {});
  ok(/Another window is using the engine\./.test(await state()), `window A says "Another window is using the engine." (A is ${visA})`);
  ok(await page.isVisible('.ep-act') && /Use it here/.test(await page.textContent('.ep-act')), 'with [ Use it here ]');
  ok(got('live.stopped').some((f) => f.msg.reason === 'replaced'), 'A got live.stopped replaced');
  await shot('engine-replaced');
  const nA = got('live.info').length;
  await wait(800);  // a negative check: A may get no more lines while replaced
  ok(got('live.info').length === nA, 'A gets no more lines while replaced');
  await page.click('.ep-act');
  await page.waitForFunction(() => /depth/.test(document.querySelector('.ep-state').textContent), null, { timeout: 8000 }).catch(() => {});
  ok(/depth/.test(await state()), 'Use it here takes it back: A thinks again');
  await pageB.waitForFunction(() => /Another window/.test(document.querySelector('.ep-state').textContent), null, { timeout: 8000 }).catch(() => {});
  ok(/Another window is using the engine\./.test(await state(pageB)), 'and B is replaced');
  await pageB.click('.ep-act');
  await page.waitForFunction(() => /Another window/.test(document.querySelector('.ep-state').textContent), null, { timeout: 8000 }).catch(() => {});
  ok(/Another window/.test(await state()), 'B\'s [ Use it here ] takes it back again');
  await pageB.close();
  await page.click('.ep-act');
  await page.waitForFunction(() => /depth/.test(document.querySelector('.ep-state').textContent), null, { timeout: 8000 }).catch(() => {});
  ok(/depth/.test(await state()), 'A takes it back once more');

  // ── a window out of sight stops its analysis, and starts it again when it's back ──
  const setVis = (v) => page.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); }, v);
  const hidAt = Date.now();
  await setVis('hidden');
  await until(() => sent('live.stop').some((f) => f.at >= hidAt - 50), 5000);
  ok(sent('live.stop').some((f) => f.at >= hidAt - 50), 'hidden: live.stop');
  const nHid = await infoSettled();
  await wait(1000);  // a negative check: no live.info while hidden
  ok(got('live.info').length === nHid, 'hidden: no live.info');
  const backAt = Date.now();
  await setVis('visible');
  await until(() => sent('live.start').some((f) => f.at >= backAt - 50) && got('live.info').length > nHid, 8000);
  ok(sent('live.start').some((f) => f.at >= backAt - 50) && got('live.info').length > nHid, 'visible again: live.start, and lines again');
  await page.evaluate(() => delete document.visibilityState);

  // ── off: live.stop, no more live.info; leaving the view stops it too ──
  const offAt = Date.now();  // before the click: the stop can go out while press() is still returning
  await page.click('.an-eng-on');
  await until(() => sent('live.stop').some((f) => f.at >= offAt - 50), 5000);
  ok(sent('live.stop').some((f) => f.at >= offAt - 50), 'turning off sends live.stop');
  const nOff = await infoSettled();
  await wait(1500);  // a negative check: no live.info may follow the stop
  ok(got('live.info').length === nOff, 'no more live.info after turning off');
  ok((await bar()).off && (await arrows()).length === 0 && (await lines()).length === 0, 'off: no bar, no arrows, no lines');
  ok(await page.evaluate(() => localStorage.getItem('ericscastle.analyse.engine')) === 'off', 'off is remembered');
  await page.click('.an-eng-on');  // the box turns it on again
  ok(await waitLines(), 'ticking the box turns it on again');
  await page.goto(BASE + '#/library');
  await page.waitForSelector('.lib-table, .lib-empty, .empty-big');
  const leftAt = Date.now();
  await until(() => sent('live.stop').some((f) => f.at >= leftAt - 400), 5000);
  ok(sent('live.stop').some((f) => f.at >= leftAt - 400), 'leaving Analyse sends live.stop');
  const nLeft = await infoSettled();
  await wait(1200);  // a negative check: no live.info after leaving
  ok(got('live.info').length === nLeft, 'no live.info after leaving');

  // ── missing: the panel offers the install; turning it on opens the dialog (nothing is downloaded here) ──
  await page.goto(BASE + '#/analyse/' + GAME);
  await page.waitForSelector('.movelist .ml-m');
  ok(await waitLines(), 'analysing before the engine goes');
  await call('DELETE', 'api/engine/custom');
  await page.waitForFunction(() => /isn't installed/.test(document.querySelector('.ep-state').textContent), null, { timeout: 8000 }).catch(() => {});
  ok(/Stockfish isn't installed yet/.test(await state()), 'the engine gone: "Stockfish isn\'t installed yet…"');
  ok(/Install Stockfish/.test(await page.textContent('.ep-act')), 'with [ Install Stockfish ]');
  ok(!(await page.$('dialog[open]')), 'no dialog opens by itself while it was already on');
  await page.waitForFunction(() => !document.querySelector('.b-arrows .ar:not(.ar-preview):not(.ar-out)') && document.querySelector('.evalbar .eb-n')?.textContent === '');
  ok((await arrows()).length === 0 && (await bar()).text === '', 'no arrows, no number: ' + (await arrows()).join(',') + ' / ' + (await bar()).text);
  await shot('engine-missing');
  await page.click('.ep-act');
  await page.waitForSelector('dialog[open] .eng-dlg', { timeout: 5000 }).catch(() => {});
  ok(!!(await page.$('dialog[open] .eng-dlg')), '[ Install Stockfish ] opens the install dialog');
  await shot('engine-install-dialog');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  ok(!(await page.$('dialog[open]')), 'Esc closes it (nothing downloaded)');
  await page.click('.an-eng-on');  // off (it was on)
  await page.waitForSelector('dialog[open] .eng-dlg', { timeout: 5000 }).catch(() => {});
  await page.click('.an-eng-on');  // on again: missing, so the dialog
  await paint(page);
  ok(!!(await page.$('dialog[open] .eng-dlg')), 'turning it on while missing opens the dialog once');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  await call('POST', 'api/engine/custom', { path: STOCKFISH });
  ok(await waitLines(), 'the engine back: lines again, by themselves');

  // ── motion off: no animations at all ──
  await call('PATCH', 'api/settings', { motion: 'off' });
  await page.reload();
  await page.waitForSelector('.movelist .ml-m');
  ok(await waitLines(), 'motion off: lines');
  const anims = [];
  for (let i = 0; i < 3; i++) {
    const ply = await page.evaluate(() => +(document.querySelector('.movelist .ml-m.cur')?.dataset.ply || 0));
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction((ply) => +(document.querySelector('.movelist .ml-m.cur')?.dataset.ply || 0) !== ply, ply);
    await paint(page);
    anims.push(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length));
  }
  await page.click('.ep-line:first-child .ep-mv[data-p="2"]').catch(() => {});
  await paint(page);
  anims.push(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length));
  await page.keyboard.press('Escape');
  ok(anims.every((n) => n === 0), 'motion off: no running animations (' + anims.join(',') + ')');
  ok(await page.evaluate(() => getComputedStyle(document.querySelector('.eb-w')).transitionDuration) === '0s', 'motion off: the bar doesn\'t transition');
  await call('PATCH', 'api/settings', { motion: 'expressive' });

  // ── screenshots: dark, and 390 px in both ──
  await page.reload();
  await page.waitForSelector('.movelist .ml-m');
  for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowRight');
  await waitLines(); await waitDepth(10);
  await still(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await still(page);
  await shot('engine-dark');
  await page.setViewportSize({ width: 390, height: 844 });
  await paint(page);
  await shot('engine-390-dark');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390), '390 px: no sideways scroll');
  const geo = await page.evaluate(() => {
    const e = document.querySelector('.evalbar').getBoundingClientRect(), b = document.querySelector('.board').getBoundingClientRect();
    return { ew: e.width, eh: e.height, bh: b.height, gap: b.left - e.right, left: e.left };
  });
  ok(geo.ew >= 12 && Math.abs(geo.eh - geo.bh) < 2 && geo.gap >= 0 && geo.left >= 0, `390 px: the bar sits beside the board, as tall (${JSON.stringify(geo)})`);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => document.querySelector('.an-tools').scrollIntoView());
  await paint(page);
  await shot('engine-390-light');
  await page.click('.ep-line:first-child .ep-mv[data-p="3"]');
  await page.waitForSelector('[data-pvrow]', { state: 'visible' });
  await page.evaluate(() => scrollTo(0, 0));
  await paint(page);
  await shot('engine-390-preview');
  ok(await page.isVisible('[data-pvrow]'), '390 px: a preview works');
  await page.keyboard.press('Escape');
  // the Book tab, and back to the Engine tab
  await page.click('[data-tab="book"]');
  await page.waitForSelector('[data-book]', { state: 'visible' });
  ok(await page.isVisible('[data-book]') && !(await page.isVisible('[data-engine]')), 'the Book tab shows');
  await page.click('[data-tab="engine"]');
  await page.waitForSelector('[data-engine]', { state: 'visible' });
  ok(await page.isVisible('[data-engine]'), 'the Engine tab again');
  await page.click('.an-eng-on');  // leave it off for whoever comes next
  await page.waitForFunction(() => !document.querySelector('[data-eng-toggle]')?.checked);

  ok(errors.length === 0, 'no console errors or failed requests' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
