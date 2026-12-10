// The fair-play lock (M6 Step 3), against the fake Lichess (fakesites.js) and the dev Stockfish: Run by run.js on a
// server with an EMPTY data folder that asks the fake; or: node fairplay.test.js <baseURL> <fakeSitesURL>.
//
// Sign in through the fake, keep a bot game going, then start a Lichess game on the fake's event stream: the top bar
// says so in two windows, Analyse's engine and book say why, the book labels go, the explorer is refused, Play's hint is
// disabled and the bot waits. Finishing the game brings everything back, and the bot moves. Screenshots go to
// ./shots/.
const { ok, done, until, still, launch, watch, api: pageApi, request, shot: snap, wait } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
const OUT = __dirname + '/shots/';
if (!FAKE) {
  console.error('Usage: node fairplay.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const START_ARGS = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR%20w%20KQkq%20-%200%201';
const BOOK_GAME = `[Event "Test"]
[Site "Test"]
[Date "2026.12.05"]
[White "Eric"]
[Black "Zak"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 *
`;

(async () => {
  const { browser, ctx, page } = await launch();
  const expected = (status, url) => status === 403 && /\/(api\/explorer|api\/play\/bot-move|api\/play\/hint)/.test(url);
  const errors = watch(page, { expected });
  const toast = (p = page) => p.locator('.toast .toast-t').last().textContent().catch(() => '');
  const fair = async (p = page, ms = 15000) => { await until(async () => p.isVisible('.top-fair').catch(() => false), ms); return p.isVisible('.top-fair').catch(() => false); };
  const shot = (p, name) => snap(p, OUT + name + '.png');
  const control = (path, body) => fetch(FAKE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // ── sign in through the fake ──
  await page.goto(BASE + '#/settings/lichess');
  await page.waitForSelector('[data-signin] [data-signin-go]');
  await page.click('[data-signin-go]');
  await until(async () => /Signed in to Lichess as Z_sl\./.test(await toast()), 15000);
  ok(/Signed in to Lichess as Z_sl\./.test(await toast()), 'signed in to Lichess through the fake');

  // ── a bot game in progress, saved before the Lichess game starts: it is the bot's turn ──
  const botGame = {
    white: 'You', black: 'Stockfish (1800)', opponent: 'bot', bot: { elo: 1800, side: 'black' },
    start: '', timeControl: null, options: { takebacks: true, autoFlip: false, hints: true },
    moves: ['e2e4'], clocks: [], takebacks: 0, hints: 0, started: new Date().toISOString(),
  };
  const saved = await request(BASE, 'api/play/current', { method: 'PUT', body: botGame });
  ok(saved.status === 200, 'a bot game is saved, the bot to move');

  // ── a Lichess game starts (on the fake's event stream) ──
  await control('_fake/lichess/game/start', {
    gameId: 'qf9BRm9Q', fullId: 'qf9BRm9Qabcd', color: 'white', speed: 'blitz', perf: 'blitz', rated: true,
    opponent: { id: 'rival', username: 'Rival', rating: 1800 }, compat: { board: false, bot: false },
  });
  ok(await fair(page), 'the top bar shows the Lichess game');

  // a second window: it gets the state on connecting
  const pageB = await ctx.newPage();
  watch(pageB, { expected, errors });
  await pageB.goto(BASE);
  await pageB.waitForSelector('.top-fair');
  ok(await pageB.isVisible('.top-fair'), 'a second window shows it too, without a reload');
  const topText = await page.textContent('.top-fair');
  ok(/Playing on lichess\.org/.test(topText) && /Rival/.test(topText), 'the indicator says where the Lichess game is played');

  // ── screenshots: desktop light and dark, 390 px, then back ──
  await still(page);
  await shot(page, 'fairplay-top-light-1280');
  await page.emulateMedia({ colorScheme: 'dark' });
  await still(page);
  await shot(page, 'fairplay-top-dark-1280');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 390, height: 820 });
  await still(page);
  await shot(page, 'fairplay-top-390');
  ok(await page.evaluate(() => document.querySelector('.top-fair').getBoundingClientRect().right <= innerWidth), 'at 390 px the indicator fits the width');
  await page.setViewportSize({ width: 1280, height: 820 });

  // ── Analyse: the engine and the book say why, the book labels are hidden, the explorer is refused ──
  const imported = await request(BASE, 'api/games/import', { method: 'POST', body: { pgn: BOOK_GAME } });
  const id = imported.body?.added?.[0];
  ok(!!id, 'a game with book moves is imported');
  await pageB.goto(BASE + '#/analyse/' + id);
  await pageB.waitForSelector('.bp-board');
  const sentence = 'Your Lichess game against Rival is in progress: the engine, hints, the explorer and the book are off until it ends.';
  await until(async () => (await pageB.textContent('[data-ep]').catch(() => '')).includes(sentence), 10000);
  ok((await pageB.textContent('[data-ep]')).includes(sentence), 'the Engine tab says why');
  ok(await pageB.isDisabled('[data-eng-toggle]'), 'the engine toggle is disabled');
  await pageB.click('[data-tab="book"]');
  await until(async () => (await pageB.textContent('[data-book]').catch(() => '')).includes(sentence), 10000);
  ok((await pageB.textContent('[data-book]')).includes(sentence), 'the Book tab says why');
  const labels = await pageB.$$eval('[data-moves] .lab-mark', (els) => els.length);
  ok(labels === 0, 'the move list has no Book labels while locked');
  const ex = await pageApi(pageB, '/api/explorer?db=masters&fen=' + encodeURIComponent(START));
  ok(ex.status === 403 && /Lichess game/.test(ex.body?.error || ''), 'the explorer is refused by the server (403)');
  await still(pageB);
  await shot(pageB, 'fairplay-analyse-locked');

  // ── Play: the hint is disabled with the reason, and the bot can't be chosen in the setup ──
  await page.goto(BASE + '#/play');
  await page.waitForSelector('.pl-game');
  ok(await page.isDisabled('[data-act="hint"]'), 'the hint is disabled');
  ok((await page.getAttribute('[data-act="hint"]', 'data-tip')) === sentence, 'the hint says why');
  await until(async () => (await page.textContent('.pl-status').catch(() => '')).includes('waiting for your Lichess game'), 10000);
  ok((await page.textContent('.pl-status')).includes('waiting for your Lichess game'), 'the bot says it waits');
  const plies = await page.$$eval('.pl-moves .ml-m', (els) => els.length);
  await wait(1200);
  ok((await page.$$eval('.pl-moves .ml-m', (els) => els.length)) === plies, 'the bot makes no move while locked');

  const pageC = await ctx.newPage();
  watch(pageC, { expected, errors });
  await pageC.goto(BASE + '#/play/fen/' + START_ARGS);
  await pageC.waitForSelector('#pl-opp');
  ok(/Lichess game/.test(await pageC.getAttribute('#pl-opp', 'data-tip')), 'the setup says why the bot is off');
  await pageC.click('#pl-opp');
  await pageC.locator('.menu:visible .mi', { hasText: 'Bot' }).first().click();
  await until(async () => /Lichess game/.test(await toast(pageC)), 5000);
  ok(/Lichess game/.test(await toast(pageC)), 'choosing the bot is refused, with the reason');
  ok((await pageC.textContent('#pl-opp .dd-v')) === 'Friend', 'the opponent stays a friend');
  await pageC.close();

  // ── the game ends: everything comes back, and the bot goes on ──
  await control('_fake/lichess/game/finish', { gameId: 'qf9BRm9Q' });
  await until(async () => !(await page.isVisible('.top-fair').catch(() => false)), 10000);
  ok(!(await page.isVisible('.top-fair')), 'the top bar indicator goes');
  ok(!(await pageB.isVisible('.top-fair')), 'in the other window too');
  await until(async () => (await pageB.$$eval('[data-moves] .lab-mark', (els) => els.length)) > 0, 10000);
  ok((await pageB.$$eval('[data-moves] .lab-mark', (els) => els.length)) > 0, 'the Book labels come back');
  await until(async () => (await pageB.textContent('[data-book]').catch(() => '')).includes('Masters'), 10000);
  ok((await pageB.textContent('[data-book]')).includes('Masters'), 'the Book tab comes back');
  const ex2 = await pageApi(pageB, '/api/explorer?db=masters&fen=' + encodeURIComponent(START));
  ok(ex2.status === 200, 'the explorer answers again');
  await until(async () => (await page.$$eval('.pl-moves .ml-m', (els) => els.length)) >= 2, 15000);
  ok((await page.$$eval('.pl-moves .ml-m', (els) => els.length)) >= 2, 'the waiting bot plays its move');

  // ── the engine restarts after a game only if it was on: turn it on, lock again, unlock ──
  await pageB.click('[data-tab="engine"]');
  await pageB.check('[data-eng-toggle]');
  await until(async () => /depth/.test(await pageB.textContent('[data-ep]').catch(() => '')), 15000);
  ok(/depth/.test(await pageB.textContent('[data-ep]')), 'the live engine runs');
  await control('_fake/lichess/game/start', { gameId: 'abcDEF12', fullId: 'abcDEF12wxyz', speed: 'rapid', opponent: { id: 'x', username: 'Xaver', rating: 2000 } });
  await until(async () => (await pageB.textContent('[data-ep]').catch(() => '')).includes('Xaver'), 10000);
  ok(await pageB.isDisabled('[data-eng-toggle]'), 'the engine is off while the next game runs');
  await control('_fake/lichess/game/finish', { gameId: 'abcDEF12' });
  await until(async () => /depth/.test(await pageB.textContent('[data-ep]').catch(() => '')), 15000);
  ok(/depth/.test(await pageB.textContent('[data-ep]')), 'the engine comes back after the game, without a reload');

  // ── a website bullet game: the quiet line, its clock, then its save toast ──
  const pageD = await ctx.newPage();
  watch(pageD, { expected, errors });
  await pageD.goto(BASE + '#/play/fen/' + START_ARGS);
  await pageD.waitForSelector('.pl-form');  // drawn, so its socket is open
  await control('_fake/lichess/game/start', {
    gameId: 'webBul01', compat: { board: false, bot: false }, speed: 'bullet',
    clock: { initial: 60000, increment: 0 }, opponent: { id: 'rival', username: 'Rival', rating: 1800 },
  });
  await pageD.waitForSelector('#pl-opp');
  // the clock is fetched after the game is known, so it may come a moment after the line
  await until(async () => /1\+0 vs Rival/.test(await pageD.textContent('.top-fair-a').catch(() => '')), 15000);
  ok(/Playing on lichess\.org · 1\+0 vs Rival/.test(await pageD.textContent('.top-fair-a')), 'the top bar says where the website game is played, with its clock');
  await until(async () => !(await pageD.isHidden('#pl-fair').catch(() => true)), 10000);
  ok(/Playing on lichess\.org · .+ vs Rival · Open on lichess\.org/.test(await pageD.textContent('#pl-fair')), 'Play\'s setup shows the quiet line');
  ok(/^https:\/\/lichess\.org\/webBul01/.test(await pageD.getAttribute('#pl-fair a', 'href') || ''), 'the line links to the game on lichess.org');
  const exWeb = await pageApi(pageD, '/api/explorer?db=masters&fen=' + encodeURIComponent(START));
  ok(exWeb.status === 403 && /Lichess game/.test(exWeb.body?.error || ''), 'the explorer is refused while the website game runs');
  // the website line at 390 px, dark
  await pageD.emulateMedia({ colorScheme: 'dark' });
  await pageD.setViewportSize({ width: 390, height: 820 });
  await still(pageD);
  await shot(pageD, 'fairplay-web-390-dark');
  ok(await pageD.evaluate(() => document.querySelector('.top-fair').getBoundingClientRect().right <= innerWidth), 'at 390 px the website line fits the width');
  await pageD.setViewportSize({ width: 1280, height: 820 });
  await pageD.emulateMedia({ colorScheme: 'light' });

  // finishing it saves it: a toast with Open to its analysis
  await control('_fake/lichess/game/finish', { gameId: 'webBul01', status: 'resign', winner: 'white' });
  // asked from node, not the page: each try before the game is saved is a 404, which the page's watcher would count
  const inLibrary = await until(async () => (await request(BASE, 'api/games/li-webBul01')).status === 200, 20000);
  ok(inLibrary, 'the finished website game is in the library');
  await until(async () => /saved/.test(await toast(pageD)), 20000);
  const savedToast = await toast(pageD);
  ok(/Game against Rival saved/.test(savedToast), 'the finished website game is toasted as saved: ' + savedToast);
  await pageD.click('.toast .toast-a');
  await until(async () => /#\/analyse\/li-webBul01/.test(await pageD.evaluate(() => location.hash)), 5000);
  ok(/#\/analyse\/li-webBul01/.test(await pageD.evaluate(() => location.hash)), 'Open goes to its analysis');

  // ── the handoff: Play on lichess.org, then "I'm not playing" ──
  // the popup must not reach the real site: lichess.org answers an empty page in this context
  await ctx.route('https://lichess.org/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>lichess</title>' }));
  await pageD.goto(BASE + '#/play/fen/' + START_ARGS);
  await pageD.waitForSelector('#pl-opp');
  await pageD.click('#pl-opp');
  await pageD.locator('.menu:visible .mi', { hasText: 'Lichess' }).first().click();
  await pageD.waitForSelector('#pl-li-time');
  await pageD.click('#pl-li-time');
  await pageD.locator('.menu:visible .mi', { hasText: '1+0' }).first().click();
  await until(async () => pageD.isVisible('[data-li-web]').catch(() => false), 10000);
  const [popup] = await Promise.all([ctx.waitForEvent('page'), pageD.click('[data-li-web]')]);
  await popup.close();
  await until(async () => /Playing on lichess\.org…/.test(await pageD.textContent('.top-fair-a').catch(() => '')), 10000);
  ok(/Playing on lichess\.org…/.test(await pageD.textContent('.top-fair-a')), 'the top bar says the handoff is on');
  const exHandoff = await pageApi(pageD, '/api/explorer?db=masters&fen=' + encodeURIComponent(START));
  ok(exHandoff.status === 403, 'the explorer is refused while the handoff holds the lock');
  await pageD.click('.top-fair-a');
  await pageD.click('[data-fair="stop"]');
  await until(async () => !(await pageD.isVisible('.top-fair').catch(() => false)), 10000);
  ok(!(await pageD.isVisible('.top-fair')), 'I\'m not playing ends the handoff');
  const exAfter = await pageApi(pageD, '/api/explorer?db=masters&fen=' + encodeURIComponent(START));
  ok(exAfter.status === 200, 'the explorer answers again');

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
