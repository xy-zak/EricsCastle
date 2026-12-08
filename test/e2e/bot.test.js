// Playing the bot, hints, and Settings' engine section. Run by run.js on a server whose engine is the dev Stockfish
// (1 thread, 32 MB); or: node bot.test.js <baseURL> (it sets that up itself, idempotently, from ERICSCASTLE_STOCKFISH).
// ONLY=setup,white,black,timed,errors,settings,missing,looks runs a subset (in this order).
const { ok, done, until, launch, watch, api: pageApi, wait } = require('./lib.js');
const os = require('os');
const path = require('path');
const BASE = process.argv[2] || 'http://localhost:8484/';
const OUT = __dirname + '/shots/';  // gitignored
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const want = (n) => !ONLY || ONLY.includes(n);
const STOCKFISH = process.env.ERICSCASTLE_STOCKFISH || path.join(os.homedir(), '.cache/ericscastle-dev/stockfish/stockfish-linux-arm64-universal');
const sleep = wait;

(async () => {
  const { browser, page } = await launch();
  let expected = [];  // [status, url part] answers a step expects (a 409 without an engine, a 400 for a bad path)
  const isExpected = (status, url) => expected.some(([s, u]) => s === status && url.includes(u));
  const errors = watch(page, {
    dialog: false,
    expected: (status, url) => isExpected(status, url),
    ignoreConsole: (text) => /Failed to load resource: the server responded with a status of \d+/.test(text) && expected.some(([s]) => text.includes(String(s))),
    // a takeback, a resignation, a reload or leaving aborts the bot's (or a hint's) request on purpose
    ignoreFailed: (url, text, method) => {
      if (/\/api\/play\/(bot-move|hint)$/.test(url) && /ABORTED|aborted/i.test(text)) return true;
      if (/\/ws$/.test(url)) return true;
      // leaving a page (go(), reload) aborts what it was still loading (a 204's fetch resolves before it has finished)
      if ((method === 'GET' || method === 'DELETE') && /ABORTED/.test(text)) return true;
      return false;
    },
  });

  const api = (path, opt) => pageApi(page, path, opt);
  const go = async (hash) => {  // always a fresh load, then the view is there
    const id = hash.replace(/^#\//, '').split(/[/?]/)[0] || 'home';
    await page.goto('about:blank');
    await page.goto(BASE + hash);
    await page.waitForFunction((id) => document.querySelector('main.view')?.classList.contains('view-' + id), id);
  };
  const board = (sel = '.pl-board .board') => page.locator(sel);
  const sqXY = (sq, sel = '.pl-board .board') => page.evaluate(([sq, sel]) => {
    const b = document.querySelector(sel), r = b.getBoundingClientRect();
    const black = /black at the bottom/.test(b.getAttribute('aria-label'));
    const f = sq.charCodeAt(0) - 97, rk = +sq[1] - 1;
    const x = black ? 7 - f : f, y = black ? rk : 7 - rk;
    return [r.left + (x + 0.5) * r.width / 8, r.top + (y + 0.5) * r.height / 8];
  }, [sq, sel]);
  const settled = () => page.waitForFunction(() => { const b = document.querySelector('.pl-board .board'); return !b || b.getAnimations({ subtree: true }).length === 0; });
  // drag a piece; returns the time the button came up
  async function drag(from, to, wait = true) {
    const [x0, y0] = await sqXY(from), [x1, y1] = await sqXY(to);
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8);
    await page.mouse.up();
    const t = Date.now();
    if (wait) await settled();
    return t;
  }
  const pick = async (dd, text) => {
    await dd.evaluate(async (e) => { e.scrollIntoView({ block: 'center', behavior: 'instant' }); await new Promise((r) => requestAnimationFrame(r)); });  // a scroll closes the menu
    await dd.click();
    await page.locator('#menu .mi', { hasText: new RegExp('^' + text.replace(/[+()]/g, '\\$&')) }).first().click();
    await page.locator('#menu .mi').first().waitFor({ state: 'hidden' }).catch(() => {});
  };
  const confirm = async () => {
    await page.locator('dialog[open] .ask-row button.do').click();
    await page.locator('dialog[open]').waitFor({ state: 'hidden' }).catch(() => {});
  };
  const current = async () => (await api('/api/play/current')).body;
  const text = (sel) => page.locator(sel).first().innerText();
  const orientation = async () => (/black at the bottom/.test(await board().getAttribute('aria-label')) ? 'black' : 'white');
  const resultShown = () => page.locator('.pl-result:not([hidden])').waitFor({ timeout: 8000 }).then(() => true, () => false);
  const toastText = () => page.locator('.toast').last().textContent().catch(() => '');
  // wait until the game in progress has n moves (the bot answered); returns the time it was seen, or 0
  async function movesReach(n, timeout = 20000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const st = await current();
      if (st && st.moves.length >= n) return Date.now();
      await sleep(60);
    }
    return 0;
  }
  // a legal move for the side to move in the game in progress (a knight or quiet move first)
  const legal = () => page.evaluate(async () => {
    const { Chess } = await import('/static/vendor/chess.js');
    const st = await (await fetch('/api/play/current')).json();
    const c = new Chess(st.start || undefined);
    for (const u of st.moves) c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    const ms = c.moves({ verbose: true }).filter((m) => !m.promotion && !m.san.includes('#'));
    const m = ms.find((x) => !x.captured && x.piece === 'n') || ms.find((x) => !x.captured) || ms[0];
    return m.from + m.to;
  });
  async function playLegal(wait = 450) {
    const u = await legal();
    return drag(u.slice(0, 2), u.slice(2, 4), wait);
  }
  // the engine: the dev Stockfish, 1 thread, 32 MB (what run.js does; repeated here so the suite runs on its own)
  async function useEngine() {
    await api('/api/settings', { method: 'PATCH', body: { engineThreads: 1, engineHash: 32 } });
    const st = (await api('/api/engine')).body;
    if (st.state === 'ready' && st.path === STOCKFISH) return st;
    return (await api('/api/engine/custom', { method: 'POST', body: { path: STOCKFISH } })).body;
  }
  // the setup sheet with nothing in progress
  async function freshSetup() {
    await api('/api/play/current', { method: 'DELETE' });
    await go('#/play');
    await page.locator('#pl-opp').waitFor();
  }
  // a bot game: Elo, your colour, time, options; then Start
  async function botGame({ elo = 1320, colour = 'White', time = 'None', hints = true, takebacks = true, you = 'Tester' } = {}) {
    await freshSetup();
    if (!/Bot/.test(await text('#pl-opp'))) await pick(page.locator('#pl-opp'), 'Bot');
    await page.locator('#pl-elo').fill(String(elo));
    await page.fill('#pl-you', you);
    await pick(page.locator('#pl-colour'), colour);
    await pick(page.locator('#pl-time'), time);
    if ((await page.isChecked('#pl-hints')) !== hints) await page.click('#pl-hints');
    if ((await page.isChecked('#pl-takebacks')) !== takebacks) await page.click('#pl-takebacks');
    await page.click('[data-act="start"]');
    await page.locator('.pl-game').waitFor();
    await settled();
  }
  // the library lists the bot as Stockfish, its strength in the rating: "Stockfish (1320)" is Stockfish at 1320
  const savedHeaders = async (white, black) => {
    const lib = (await api('/api/library?limit=1000')).body;
    const name = (n) => /^Stockfish \((\d+)\)$/.exec(n);
    const is = (r, side, want) => (name(want) ? r[side] === 'Stockfish' && r[side + 'Bot'] && r[side + 'Elo'] === Number(name(want)[1]) : r[side] === want);
    const row = lib.rows.find((r) => is(r, 'white', white) && is(r, 'black', black));
    if (!row) return null;
    return (await api('/api/games/' + encodeURIComponent(row.id))).body.headers;
  };

  await page.goto(BASE);
  const eng = await useEngine();
  ok(eng && eng.state === 'ready', 'the engine is ready: ' + (eng && eng.name));
  await page.evaluate(() => { try { localStorage.clear(); } catch {} });

  if (want('setup')) {
    console.log('— the setup sheet: Bot, the strength slider, its stops and keys, colour, options');
    await freshSetup();
    ok(/Friend/.test(await text('#pl-opp')), 'the opponent starts as Friend');
    ok(await page.locator('#pl-elo').isHidden() && await page.locator('#pl-white').isVisible() && await page.locator('#pl-autoflip').isVisible() && await page.locator('#pl-hints').isHidden(),
      'Friend: names and auto-flip; no strength or hints');
    await pick(page.locator('#pl-opp'), 'Bot');
    ok(await page.locator('dialog[open]').count() === 0, 'engine ready: choosing Bot asks nothing');
    ok(/Bot/.test(await text('#pl-opp')), 'the opponent is Bot');
    ok(await page.locator('#pl-elo').isVisible() && await page.locator('#pl-white').isHidden() && await page.locator('#pl-colour').isVisible() &&
      await page.locator('#pl-hints').isVisible() && await page.locator('#pl-autoflip').isHidden(), 'Bot: strength, colour, hints; no names or auto-flip');
    const elo = () => page.locator('#pl-elo').inputValue();
    const words = () => text('.pl-elo-w');
    ok(await elo() === '1800' && await words() === 'Strong club' && await text('#pl-elo-n') === '1800', 'default 1800, "Strong club"');
    ok(await page.locator('#pl-elo').getAttribute('min') === '1320' && await page.locator('#pl-elo').getAttribute('max') === '3190' && await page.locator('#pl-elo').getAttribute('step') === '10', 'range 1320–3190, step 10');
    ok(await page.locator('.pl-stop').allInnerTexts().then((t) => t.join('|')) === 'Club 1400|Strong club 1800|Expert 2100|Master 2400|Super-GM 2750|Max 3190', 'the six named stops');
    ok(await page.locator('.pl-stop.on').innerText() === 'Strong club 1800', 'the stop at the value is marked');
    await page.locator('#pl-elo').focus();
    ok(await page.evaluate(() => document.activeElement?.id) === 'pl-elo', 'the slider has the focus');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('#pl-elo')?.value === '1810');
    ok(await elo() === '1810' && await words() === 'between Strong club and Expert', '→ adds 10: ' + (await elo()) + ', ' + (await words()));
    ok(/1810/.test(await page.locator('#pl-elo').getAttribute('aria-valuetext')), 'aria-valuetext names the value');
    await page.keyboard.press('Home');
    await page.waitForFunction(() => document.querySelector('#pl-elo')?.value === '1320');
    ok(await elo() === '1320' && /below Club/.test(await words()), 'Home: 1320, below Club');
    await page.keyboard.press('End');
    await page.waitForFunction(() => document.querySelector('#pl-elo')?.value === '3190');
    ok(await elo() === '3190' && await words() === 'Max', 'End: 3190, Max');
    await page.locator('.pl-stop', { hasText: 'Master' }).click();
    ok(await elo() === '2400' && await words() === 'Master', 'clicking a stop sets it (Master)');
    // the dropdowns
    await page.locator('.pl-h').click();
    await page.locator('#pl-colour').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#menu .mi')].some((e) => e.offsetParent));
    ok(await page.locator('#menu .mi', { hasText: 'Random' }).count() === 1, 'the colour menu has White / Black / Random');
    await page.keyboard.press('Escape');
    await page.locator('#pl-opp').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#menu .mi')].some((e) => e.offsetParent));
    ok(await page.locator('#menu .mi', { hasText: 'Friend' }).count() === 1, 'the opponent menu');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => ![...document.querySelectorAll('#menu .mi')].some((e) => e.offsetParent));
    const hintsBefore = await page.isChecked('#pl-hints');
    await page.locator('#pl-hints').click();
    await page.waitForFunction((before) => document.querySelector('#pl-hints')?.checked !== before, hintsBefore);
    ok(await page.isChecked('#pl-hints') !== hintsBefore, 'the Hints box ticks or unticks');
    await page.locator('#pl-hints').click();
    await pick(page.locator('#pl-colour'), 'Black');
    ok(await orientation() === 'black', 'the preview turns to Black when you play Black');
    await settled();
    await page.screenshot({ path: OUT + 'bot-setup-light.png' });
    // remembered
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#pl-elo')?.value === '2400' && /Bot/.test(document.querySelector('#pl-opp')?.textContent || ''));
    ok(/Bot/.test(await text('#pl-opp')) && await elo() === '2400' && /Black/.test(await text('#pl-colour')), 'the choices are remembered after a reload');
  }

  if (want('white')) {
    console.log('— a game as White: the delay, your pieces only, hint, takebacks, resign, the saved PGN');
    await botGame({ elo: 1320, colour: 'White', time: 'None' });
    ok(await orientation() === 'white', 'board oriented to your side (White)');
    ok(await text('.pl-strip[data-pos="bottom"] .pl-name') === 'Tester' && await text('.pl-strip[data-pos="top"] .pl-name') === 'Stockfish (1320)', 'names: you and "Stockfish (1320)"');
    let st = await current();
    ok(st.opponent === 'bot' && st.bot.elo === 1320 && st.bot.side === 'black' && st.options.hints === true, 'saved as a bot game: ' + JSON.stringify(st.bot));
    const t0 = await drag('e2', 'e4', 0);
    await page.waitForFunction(() => /thinking/.test(document.querySelector('.pl-status')?.textContent || ''));
    ok(/thinking/.test(await text('.pl-status')), 'the bot is thinking');
    ok((await board().getAttribute('class')).includes('b-live'), "the board takes a premove while it's the bot's move");
    const t1 = await movesReach(2);
    ok(t1 && t1 - t0 >= 600, `the bot answered, no sooner than 600 ms (${t1 - t0} ms)`);
    await page.waitForFunction(() => document.querySelectorAll('.movelist [data-ply]').length === 2 && !/thinking/.test(document.querySelector('.pl-status')?.textContent || ''));
    ok(await page.locator('.movelist [data-ply]').count() === 2 && !/thinking/.test(await text('.pl-status')), 'its move is on the board and in the list');
    // only your pieces move
    st = await current();
    const black = st.moves[1].slice(2, 4);
    await drag(black, black[0] + (black[1] === '5' ? '4' : '3'));
    ok((await current()).moves.length === 2, "the bot's pieces can't be moved");
    // hint
    ok(!(await page.locator('[data-act="hint"]').isDisabled()), 'Hint is enabled on your move');
    await page.locator('[data-act="hint"]').click();
    await page.locator('.b-arrows .ar.c-blue').first().waitFor({ timeout: 10000 }).catch(() => {});
    ok(await page.locator('.b-arrows .ar.c-blue').count() === 1, 'Hint: a blue arrow');
    await until(async () => (await current()).hints === 1);
    ok((await current()).hints === 1 && /hint/i.test(await text('.pl-status')), 'the hint is counted and saved (hints 1), named in the status: ' + (await text('.pl-status')));
    ok(await page.locator('[data-act="hint"]').isDisabled(), 'one hint per position');
    await page.screenshot({ path: OUT + 'bot-hint-light.png' });
    await playLegal(0);
    await page.waitForFunction(() => document.querySelectorAll('.b-arrows .ar.c-blue:not(.ar-out)').length === 0);
    ok(await page.locator('.b-arrows .ar.c-blue:not(.ar-out)').count() === 0, 'the arrow goes with the next move');
    await movesReach(4);
    await page.waitForFunction(() => document.querySelectorAll('.movelist [data-ply]').length === 4);
    // takeback on your move: your move and the bot's reply
    await page.locator('[data-act="takeback"]').click();
    await until(async () => (await current()).moves.length === 2);
    st = await current();
    ok(st.moves.length === 2 && st.takebacks === 1 && /White to move/i.test(await text('.pl-status')), 'Takeback on your move: back two plies, one takeback (' + st.moves.length + ' moves, ' + st.takebacks + ')');
    ok(await page.locator('.b-arrows .ar.c-blue').count() === 0 && !(await page.locator('[data-act="hint"]').isDisabled()), "a takeback drops the old hint: no arrow, and Hint can be asked again");
    // takeback while it thinks: only your move, and its answer never comes
    await playLegal(0);
    await page.waitForFunction(() => /thinking/.test(document.querySelector('.pl-status')?.textContent || ''));
    await page.locator('[data-act="takeback"]').click();
    await until(async () => (await current()).takebacks === 2);
    st = await current();
    ok(st.moves.length === 2 && st.takebacks === 2, 'Takeback while it thinks: your move only, counted (' + st.moves.length + ' moves, ' + st.takebacks + ')');
    await page.waitForTimeout(2200);  // a negative check: the aborted answer must never land
    ok((await current()).moves.length === 2 && !/thinking/.test(await text('.pl-status')), 'the aborted answer never lands');
    // a premove while it thinks: highlighted, then played the moment its move comes
    await drag('g1', 'f3', 0);
    await page.waitForFunction(() => /thinking/.test(document.querySelector('.pl-status')?.textContent || ''));
    await drag('b1', 'c3', 0);
    ok(await page.locator('.pl-board .board .hl-pre').count() === 2 && (await current()).moves.length === 3, 'a premove while the bot thinks: highlighted, not played');
    await movesReach(5);
    st = await current();
    ok(st.moves.length >= 5 && st.moves[4] === 'b1c3', 'the premove is played after its move: ' + st.moves.join(' '));
    await page.waitForFunction(() => document.querySelectorAll('.pl-board .board .hl-pre').length === 0);
    ok(await page.locator('.pl-board .board .hl-pre').count() === 0, 'the highlight goes');
    // Esc takes a premove back
    await movesReach(6);
    await page.waitForFunction(() => document.querySelectorAll('.movelist [data-ply]').length === 6 && !/thinking/.test(document.querySelector('.pl-status')?.textContent || ''));
    await playLegal(0);
    await page.waitForFunction(() => /thinking/.test(document.querySelector('.pl-status')?.textContent || ''));
    const pre = await page.evaluate(async () => {
      const { Chess } = await import('/static/vendor/chess.js');
      const st = await (await fetch('/api/play/current')).json();
      const c = new Chess();
      for (const u of st.moves) c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
      const f = c.fen().split(' '); f[1] = 'w'; f[3] = '-';
      const m = new Chess(f.join(' ')).moves({ verbose: true }).find((x) => !x.captured);
      return m.from + m.to;
    });
    await drag(pre.slice(0, 2), pre.slice(2, 4), 0);
    ok(await page.locator('.pl-board .board .hl-pre').count() === 2, 'another premove is highlighted');
    await page.keyboard.press('Escape');
    ok(await page.locator('.pl-board .board .hl-pre').count() === 0, 'Esc takes it back');
    const n = (await current()).moves.length;
    await movesReach(n + 1);
    await page.waitForTimeout(400);
    ok((await current()).moves.length === n + 1, 'and nothing is played after its move');
    // a draw offer: the bot plays on
    await page.locator('[data-act="draw"]').click();
    await until(async () => /declines/.test(await toastText()));
    ok(/declines/.test(await toastText()) && await page.locator('dialog[open]').count() === 0, 'a draw offer is declined: ' + (await toastText()));
    // resign
    await page.locator('[data-act="resign"]').click();
    await page.waitForSelector('dialog[open]');
    ok(/Tester resigns with White/.test(await text('dialog[open]')), 'Resign asks: Tester resigns with White');
    await confirm();
    ok(await resultShown(), 'result card');
    ok(/Stockfish \(1320\) wins/.test(await text('.pl-res-h')), 'Stockfish (1320) wins');
    const h = await savedHeaders('Tester', 'Stockfish (1320)');
    ok(h && /^Stockfish.*Elo 1320$/.test(h.Bot || '') && h.BlackElo === '1320' && !h.WhiteElo && h.Hints === '1' && h.Takebacks === '2' && h.Result === '0-1',
      'saved PGN: ' + JSON.stringify(h && { Bot: h.Bot, WhiteElo: h.WhiteElo, BlackElo: h.BlackElo, Hints: h.Hints, Takebacks: h.Takebacks, Result: h.Result }));
  }

  if (want('black')) {
    console.log('— rematch swaps colour: as Black, the bot moves first; resume on its move after a reload');
    if (!(await page.locator('[data-act="rematch"]').count())) {
      await botGame({ elo: 1320, colour: 'White', time: 'None' });
      await page.locator('[data-act="resign"]').click(); await confirm(); await resultShown();
    }
    const t0 = Date.now();
    await page.locator('[data-act="rematch"]').click();
    await page.locator('.pl-game').waitFor();
    // the rematch is saved a moment after the board shows it: until then the server still has the finished game
    const st = await until(async () => {
      const s = await current();
      return s && s.bot && s.bot.side === 'white' ? s : null;
    }, 3000);
    ok(st && st.bot.side === 'white' && st.white === 'Stockfish (1320)' && st.black === 'Tester' && st.hints === 0, 'rematch: the same bot, now White; you Black');
    await page.waitForFunction(() => document.querySelector('.pl-board .board')?.getAttribute('aria-label')?.includes('black at the bottom'));
    ok(await orientation() === 'black' && await text('.pl-strip[data-pos="bottom"] .pl-name') === 'Tester', 'board oriented to Black');
    const t1 = await movesReach(1);
    ok(t1 && t1 - t0 >= 600, `the bot moves first (${t1 - t0} ms)`);
    await page.waitForFunction(() => document.querySelectorAll('.movelist [data-ply]').length === 1);
    await playLegal(0);
    await movesReach(2, 3000);
    await page.reload();  // on the bot's move: its request dies with the page
    await page.locator('.pl-game').waitFor();
    ok(await page.locator('.pl-game').count() === 1, 'reload resumes the game');
    ok(await movesReach(3) > 0, 'resumed on its move, the bot is asked again and answers');
    await page.waitForFunction(() => document.querySelectorAll('.movelist [data-ply]').length === 3);
    ok(await page.locator('.movelist [data-ply]').count() === 3, 'three moves in the list');
    await api('/api/play/current', { method: 'DELETE' });
  }

  if (want('timed')) {
    console.log("— a timed game: the bot's clock runs while it thinks");
    await botGame({ elo: 1500, colour: 'White', time: '3+2' });
    await drag('e2', 'e4', 0);  // the first move is free
    await movesReach(2);
    await page.waitForFunction(() => !/thinking/.test(document.querySelector('.pl-status')?.textContent || ''));
    await playLegal(0);
    await page.waitForSelector('.pl-strip[data-pos="top"].ticking');
    ok(await page.locator('.pl-strip[data-pos="top"].ticking').count() === 1, "the bot's clock runs while it thinks");
    const c1 = await text('.pl-strip[data-pos="top"] .pl-clock');
    await movesReach(4);
    const st = await current();
    // after its second move: 3:00 + 2 s − the time it used (at least the 600 ms wait)
    ok(st.clocks.length === 4 && st.clocks[3] <= 180000 + 2000 * 2 - 600 && st.clocks[3] > 150000, `its clock was charged: ${st.clocks.join(', ')} (it showed ${c1})`);
    await page.locator('[data-act="resign"]').click();
    await confirm();
    ok(await resultShown(), 'resigned');
  }

  if (want('errors')) {
    console.log('— no stuck game: the engine goes away mid-game, then comes back');
    await botGame({ elo: 1320, colour: 'White', time: 'None', hints: true });
    expected = [[409, '/api/play/bot-move']];
    await api('/api/engine/custom', { method: 'DELETE' });
    const gone = (await api('/api/engine')).body.state;
    if (gone !== 'ready') {
      await drag('e2', 'e4', 0);
      await page.locator('dialog.eng-ask[open]').waitFor({ timeout: 5000 }).catch(() => {});
      ok(await page.locator('dialog.eng-ask[open]').count() === 1, 'a 409 opens the install dialog');
      await page.locator('dialog[open] .ask-head button').click();
      await page.waitForFunction(() => /couldn't move/.test(document.querySelector('.pl-status')?.textContent || ''));
      ok(/couldn't move/.test(await text('.pl-status')) && await page.locator('.pl-status [data-act="bot"]').count() === 1, 'closed: the reason and [ Retry ]: ' + (await text('.pl-status')));
      await useEngine();
      await page.waitForFunction(async () => (await (await fetch('/api/engine')).json()).state === 'ready');
      await page.locator('.pl-status [data-act="bot"]').click();
      ok(await movesReach(2) > 0, 'Retry asks again and the bot answers');
    } else {
      console.log('     (skipped: the data folder has a downloaded engine)');
      await useEngine();
    }
    expected = [];
    await api('/api/play/current', { method: 'DELETE' });
  }

  if (want('settings')) {
    console.log("— Settings' engine section");
    await useEngine();
    await go('#/settings');
    ok(/Stockfish 19/.test(await text('.set-eng-state')) && (await text('.set-eng-state code')) === STOCKFISH, 'ready: name and path');
    ok(/Your own engine/.test(await text('.set-eng-note')) && await page.locator('[data-eng="reset"]').count() === 1, 'custom: said so, with Reset');
    ok(await text('#set-threads .dd-v') === '1' && await text('#set-hash .dd-v') === '32 MB', 'threads 1, hash 32 MB (as set)');
    await pick(page.locator('#set-threads'), '2');
    await until(async () => (await api('/api/settings')).body.engineThreads === 2);
    ok((await api('/api/settings')).body.engineThreads === 2 && (await api('/api/engine')).body.threads === 2, 'threads 2: saved and the engine told');
    await page.locator('.page-h').click();
    await page.evaluate(() => document.querySelector('#set-hash').scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.waitForTimeout(300);  // the view's fade-in, and no scroll left to close the menu
    await page.locator('#set-hash').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#menu .mi')].some((e) => /2048 MB/.test(e.textContent) && e.offsetParent));
    ok(await page.locator('#menu .mi', { hasText: '2048 MB' }).count() === 1, 'the hash menu (64 … 2048 MB)');
    await page.locator('#menu .mi', { hasText: '64 MB' }).click();
    await until(async () => (await api('/api/settings')).body.engineHash === 64);
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#set-threads .dd-v')?.textContent === '2');
    ok(await text('#set-threads .dd-v') === '2' && await text('#set-hash .dd-v') === '64 MB' && (await api('/api/settings')).body.engineHash === 64, 'threads and hash persist');
    await page.evaluate(() => document.querySelector('#set-threads').scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.waitForTimeout(300);  // the view's fade-in, and no scroll left to close the menu
    await page.locator('#set-threads').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#menu .mi')].some((e) => /Auto/.test(e.textContent) && e.offsetParent));
    ok(await page.locator('#menu .mi', { hasText: 'Auto' }).count() === 1 && await page.locator('#menu .mi').count() === 1 + (await api('/api/engine')).body.cores, 'the threads menu: Auto and 1 … cores');
    await page.keyboard.press('Escape');
    await api('/api/settings', { method: 'PATCH', body: { engineThreads: 1, engineHash: 32 } });
    // your own engine: a bad path says why
    expected = [[400, '/api/engine/custom']];
    await page.locator('#set-path').click();
    ok(await page.evaluate(() => document.activeElement?.id) === 'set-path', 'the path field');
    await page.fill('#set-path', '/nope/stockfish');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /There's no file at \/nope\/stockfish/.test(document.querySelector('#set-path-check')?.textContent || ''));
    ok(/There's no file at \/nope\/stockfish/.test(await text('#set-path-check')) && (await page.locator('#set-path-check').getAttribute('class')).includes('set-bad'), 'a missing file: ' + (await text('#set-path-check')));
    await page.fill('#set-path', 'stockfish');
    await page.locator('[data-eng="use"]').click();
    await page.waitForFunction(() => /full path/.test(document.querySelector('#set-path-check')?.textContent || ''));
    ok(/full path/.test(await text('#set-path-check')), 'a relative path: ' + (await text('#set-path-check')));
    expected = [];
    // Reset: back to the download (none here: missing)
    await page.locator('[data-eng="reset"]').click();
    await until(async () => (await api('/api/engine')).body.custom === false);
    const st = (await api('/api/engine')).body;
    ok(st.custom === false && await page.locator('[data-eng="reset"]').count() === 0, 'Reset: no longer custom, Reset gone (' + st.state + ')');
    if (st.state === 'missing') ok(/Not installed/.test(await text('.set-eng-state')) && await page.locator('[data-eng="install"]').count() === 1, 'missing: Not installed, with ↓ Download');
    await page.screenshot({ path: OUT + 'bot-settings-missing.png', fullPage: true });
    // and back to the dev Stockfish through the field
    await page.fill('#set-path', STOCKFISH);
    await page.locator('[data-eng="use"]').click();
    await until(async () => (await api('/api/engine')).body.state === 'ready');
    ok((await api('/api/engine')).body.state === 'ready' && /Stockfish 19/.test(await text('.set-eng-state')) && /Using Stockfish/.test(await toastText()), 'Use: ready again, live in the section');
    const links = await page.locator('.set-eng-links a').evaluateAll((as) => as.map((a) => a.textContent + ' ' + a.href));
    ok(links.length === 2 && /GPL-3 licence .*Copying\.txt/.test(links[0]) && /Source code .*Stockfish/.test(links[1]), 'licence and source links: ' + links.join(' | '));
    await page.screenshot({ path: OUT + 'bot-settings-light.png', fullPage: true });
  }

  if (want('missing')) {
    console.log('— without an engine: choosing Bot offers the install; closing it keeps Friend');
    await api('/api/engine/custom', { method: 'DELETE' });
    const st = (await api('/api/engine')).body;
    if (st.state !== 'ready') {
      await freshSetup();
      if (/Bot/.test(await text('#pl-opp'))) await pick(page.locator('#pl-opp'), 'Friend');
      await pick(page.locator('#pl-opp'), 'Bot');
      await page.locator('dialog.eng-ask[open]').waitFor({ timeout: 5000 }).catch(() => {});
      ok(await page.locator('dialog.eng-ask[open]').count() === 1 && /to play the bot/.test(await text('dialog[open]')), 'the install dialog opens, saying why');
      await page.screenshot({ path: OUT + 'bot-install-dialog.png' });
      await page.locator('dialog[open] .ask-head button').click();
      await page.waitForFunction(() => /Friend/.test(document.querySelector('#pl-opp')?.textContent || ''));
      ok(/Friend/.test(await text('#pl-opp')) && await page.locator('#pl-white').isVisible(), 'closed: still Friend');
    } else {
      console.log('     (skipped: the data folder has a downloaded engine)');
    }
    await useEngine();
  }

  if (want('looks')) {
    console.log('— screenshots: dark, 390 px');
    await api('/api/settings', { method: 'PATCH', body: { theme: 'dark' } });
    await freshSetup();
    if (!/Bot/.test(await text('#pl-opp'))) await pick(page.locator('#pl-opp'), 'Bot');
    await page.screenshot({ path: OUT + 'bot-setup-dark.png' });
    await go('#/settings');
    await page.locator('.set-eng').scrollIntoViewIfNeeded();
    await page.screenshot({ path: OUT + 'bot-settings-dark.png' });
    await api('/api/settings', { method: 'PATCH', body: { theme: 'light' } });
    await page.setViewportSize({ width: 390, height: 844 });
    await freshSetup();
    if (!/Bot/.test(await text('#pl-opp'))) await pick(page.locator('#pl-opp'), 'Bot');
    ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, '390 px setup: no horizontal scroll');
    await page.screenshot({ path: OUT + 'm-bot-setup.png', fullPage: true });
    await botGame({ elo: 1320, colour: 'White', time: '5+3', you: 'Alexandra the Great' });
    await drag('e2', 'e4', 0);
    await movesReach(2);
    await page.waitForFunction(() => document.querySelectorAll('.movelist [data-ply]').length === 2);
    await page.locator('[data-act="hint"]').click();
    await page.locator('.b-arrows .ar.c-blue').first().waitFor({ timeout: 10000 }).catch(() => {});
    await page.waitForFunction(() => !!document.querySelector('.b-arrows .ar.c-blue'));
    ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, '390 px game: no horizontal scroll');
    await page.screenshot({ path: OUT + 'm-bot-game.png', fullPage: true });
    await go('#/settings');
    ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, '390 px settings: no horizontal scroll');
    await page.locator('.set-eng').scrollIntoViewIfNeeded();
    await page.screenshot({ path: OUT + 'm-bot-settings.png' });
    await api('/api/play/current', { method: 'DELETE' });
  }

  ok(errors.length === 0, 'no console errors' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  done();
})();
