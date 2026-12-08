// The live games (M6 Step 4): the HTTP API and the live board in Play, against the fake Lichess (fakesites.js).
// Run by run.js on a server with an EMPTY data folder that asks the fake; or: node livegame.test.js <baseURL> <fakeSitesURL>.
//
// Sign in through the fake; the API section starts a game, moves, offers a draw and resigns (the finished game is
// saved). The UI section starts another: the toast and the top bar, #/play opening it, names and clocks, our move and
// the reply, the clocks ticking, a refused move, a premove, the opponent's draw and takeback offers, our own offer,
// opponentGone and Claim victory, a phone screenshot, then resign and Analyse.
const { ok, done, until, launch, watch, api: pageApi, request, wait, shot: snap, still } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
const OUT = __dirname + '/shots/';
if (!FAKE) {
  console.error('Usage: node livegame.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}

const API_GAME = 'live0001';
const UI_GAME = 'live0002';
const PGN = `[Event "Live game"]
[Site "https://lichess.org/${API_GAME}"]
[White "Z_sl"]
[Black "Rival"]
[Result "0-1"]

1. e4 e5 2. Nf3 Nc6 0-1
`;

(async () => {
  const { browser, page } = await launch();
  const expected = (status, url) => (status === 400 || status === 409) && /\/api\/lichess\/games\//.test(url);
  const errors = watch(page, { expected });
  const control = (path, body) => request(FAKE, path, { method: 'POST', body });
  const text = (sel) => page.locator(sel).first().innerText();
  const plies = () => page.locator('.movelist [data-ply]').count();
  const pliesAre = (n, ms = 15000) => until(async () => (await plies()) === n, ms);
  const clock = (pos) => text(`.pl-strip[data-pos="${pos}"] .pl-clock`);
  const toastText = () => page.locator('.toast .toast-t').last().textContent().catch(() => '');
  const log = async () => (await request(FAKE, '_fake/log')).body || [];
  const view = async (id) => ((await pageApi(page, '/api/lichess/games')).body?.games || []).find((g) => g.id === id);
  const shows = async (what, cond, ms = 20000) => {
    const got = await until(async () => { const g = await view(API_GAME); return !!(g && cond(g)); }, ms);
    if (!got) console.log('     last view: ' + JSON.stringify(await view(API_GAME)));
    ok(got, what);
  };

  // ── sign in through the fake, from the API ──
  await page.goto(BASE);
  const login = await pageApi(page, '/api/lichess/login', { method: 'POST', body: {} });
  ok(login.status === 200 && !!login.body?.url, 'the sign-in starts');
  await page.goto(login.body.url);
  await until(async () => (await pageApi(page, '/api/lichess/account')).body?.signedIn, 15000);
  ok((await pageApi(page, '/api/lichess/account')).body?.username === 'Z_sl', 'signed in to Lichess as Z_sl through the fake');

  // ── the API: a board game, a move and its reply, a draw offer, a bad move, a resignation, the save ──
  await control('_fake/lichess/game/start', {
    gameId: API_GAME, color: 'white', speed: 'rapid', perf: 'rapid', rated: false,
    clock: { initial: 300000, increment: 0 },
    opponent: { id: 'rival', username: 'Rival', rating: 1800 },
    compat: { board: true, bot: false }, replies: ['e7e5', 'b8c6'], pgn: PGN,
  });
  await shows('the game', (g) => g.stream === 'connected');
  const g0 = await view(API_GAME);
  ok(g0.color === 'white' && g0.white?.name === 'Z_sl' && g0.black?.name === 'Rival', 'the view has the game and its players');
  const mv = await pageApi(page, `/api/lichess/games/${API_GAME}/move`, { method: 'POST', body: { uci: 'e2e4' } });
  ok(mv.status === 204, 'a move is accepted (204)');
  await shows('the game', (g) => g.moves.includes('e7e5'));
  await pageApi(page, `/api/lichess/games/${API_GAME}/draw`, { method: 'POST', body: { accept: true } });
  await shows('the game', (g) => g.drawOffer === 'white');
  await control('_fake/lichess/game/state', { gameId: API_GAME, wdraw: false, bdraw: true });
  await shows('the game', (g) => g.drawOffer === 'black');
  const no = await pageApi(page, `/api/lichess/games/${API_GAME}/draw`, { method: 'POST', body: { accept: false } });
  ok(no.status === 204, 'declining a draw is accepted');
  const bad = await pageApi(page, `/api/lichess/games/${API_GAME}/move`, { method: 'POST', body: { uci: 'e2e9' } });
  ok(bad.status === 400, 'a bad move is a 400');
  const rs = await pageApi(page, `/api/lichess/games/${API_GAME}/resign`, { method: 'POST' });
  ok(rs.status === 204, 'resigning is accepted');
  await shows('the game', (g) => g.status === 'resign' && g.saved === 'li-' + API_GAME, 30000);
  const saved = await pageApi(page, '/api/games/li-' + API_GAME);
  ok(saved.status === 200 && saved.body?.id === 'li-' + API_GAME, 'GET /api/games/li-<id> has the saved game');
  await until(async () => ((await pageApi(page, '/api/fairplay')).body?.games || []).length === 0, 15000);

  // ── the UI: a second game, started while another view is on show ──
  const sqXY = (sq) => page.evaluate((sq) => {
    const b = document.querySelector('.pl-board .board'), r = b.getBoundingClientRect();
    const black = /black at the bottom/.test(b.getAttribute('aria-label'));
    const f = sq.charCodeAt(0) - 97, rk = +sq[1] - 1;
    const x = black ? 7 - f : f, y = black ? rk : 7 - rk;
    return [r.left + (x + 0.5) * r.width / 8, r.top + (y + 0.5) * r.height / 8];
  }, sq);
  const clickSq = async (from, to) => {
    const [x0, y0] = await sqXY(from), [x1, y1] = await sqXY(to);
    await page.mouse.click(x0, y0);
    await page.waitForFunction(() => !!document.querySelector('.pl-board .board .hl-sel, .pl-board .board .hl-dot, .pl-board .board .hl-cap'));
    await page.mouse.click(x1, y1);
  };
  // drag a piece (a click on a square of our own would pick that piece instead)
  const dragSq = async (from, to) => {
    const [x0, y0] = await sqXY(from), [x1, y1] = await sqXY(to);
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8);
    await page.mouse.up();
  };

  await wait(2200);  // past the 2 s after a socket connection, when a new game is news
  await control('_fake/lichess/game/start', {
    gameId: UI_GAME, color: 'white', speed: 'rapid', perf: 'rapid', rated: false,
    clock: { initial: 300000, increment: 0 }, replyDelay: 1200,
    opponent: { id: 'rival', username: 'Rival', rating: 1800 },
    compat: { board: true, bot: false }, replies: ['e7e5', 'b8c6', 'g8f6'],
  });
  ok(await until(async () => /Lichess game against Rival started/.test(await toastText()), 15000), 'a new game toasts');
  ok(await page.locator('.toast .toast-a').count() === 1, 'the toast has an action');
  ok(/Play it here/.test(await page.locator('.toast .toast-a').textContent()), 'the action is "Play it here"');
  ok(/Play it here/.test(await page.locator('.top-fair-card').innerText()), 'the top-bar card has "Play it here"');

  // #/play opens the game (no arguments), replacing the address
  await page.goto(BASE + '#/play');
  await page.locator('.pl-game').waitFor();
  ok(page.url().endsWith('#/play/lichess/' + UI_GAME), '#/play opens the live game: ' + page.url());
  ok(/white at the bottom/.test(await page.locator('.pl-board .board').getAttribute('aria-label')), 'our colour is at the bottom');
  ok(/FM Z_sl 1900/.test(await text('.pl-strip[data-pos="bottom"] .pl-name')), 'our strip: title, name and rating');
  ok(/Rival 1800/.test(await text('.pl-strip[data-pos="top"] .pl-name')), "the opponent's strip: name and rating");
  ok((await clock('bottom')) === '5:00' && (await clock('top')) === '5:00', 'both clocks show 5:00');
  ok(/Play it here/.test(await page.locator('.top-fair-card').innerText()), 'the top-bar card still has "Play it here"');

  // ── the first move's countdown (Lichess's expiration: 30 s each in a rapid game): White's wait, then Black's ──
  const fm = (pos) => page.locator(`.pl-strip[data-pos="${pos}"].fm .pl-fm:not([hidden]) .pl-fm-n`);
  const secs = async (pos) => { const m = /^(\d+) s$/.exec(await fm(pos).first().innerText().catch(() => '')); return m ? +m[1] : -1; };
  ok(await until(async () => (await secs('bottom')) > 0, 5000), 'a countdown shows in our strip before the first move');
  const s0 = await secs('bottom');
  ok(s0 >= 20 && s0 <= 30, `it counts from the rapid time for a first move, 30 s (${s0} s)`);
  ok(await page.locator('.pl-strip[data-pos="top"].fm').count() === 0 && await fm('top').count() === 0, "the opponent's strip has none yet");
  ok(/^You have \d+ s to make your first move$/.test(await text('.pl-fm-line')), 'the line says so: ' + (await text('.pl-fm-line')));
  ok(/You have \d+ seconds? to make your first move/.test(await text('.pl-fm-say')), 'and a screen reader is told once: ' + (await text('.pl-fm-say')));
  ok((await page.locator('.pl-fm-line').getAttribute('role')) === 'timer' && (await page.locator('.pl-fm-line').getAttribute('aria-live')) === 'off', 'the ticking line is a timer, not a live region');
  const said = await text('.pl-fm-say');
  await wait(2100);
  const s1 = await secs('bottom');
  ok(s1 < s0 && s0 - s1 <= 4, `it counts down (${s0} s → ${s1} s)`);
  ok((await text('.pl-fm-say')) === said, 'the screen-reader line stays as it was');
  ok((await page.locator('.pl-strip[data-pos="bottom"]').evaluate((e) => getComputedStyle(e).getPropertyValue('--fm'))).trim() !== '', "the strip's bar has its length");
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth) && await page.locator('.pl-fm-line').evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight), 'the line fits in the window');
  const chipBorder = () => page.locator('.pl-strip[data-pos="bottom"] .pl-fm').evaluate((e) => getComputedStyle(e).borderTopColor);
  const calm = await chipBorder();
  const noToasts = await page.addStyleTag({ content: '.toast, .toasts { visibility: hidden !important; }' });  // they'd cover the strip in the shots
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await still(page);
    await snap(page, OUT + `livegame-firstmove-${scheme}.png`);
  }
  // the last 10 s: red, with the chip and the bar; and when the time is out, Lichess's abort is announced
  await control('_fake/lichess/game/state', { gameId: UI_GAME, idleMs: 22000 });
  ok(await until(async () => /^You have [5-8] s to make/.test(await text('.pl-fm-line')), 4000), 'at 22 s idle, about 8 s are left: ' + (await text('.pl-fm-line')));
  ok(await page.locator('.pl-strip[data-pos="bottom"].fm-low').count() === 1 && await page.locator('.pl-fm-line.fm-low').count() === 1, 'the last 10 s are marked');
  ok((await chipBorder()) !== calm, `the chip changes colour (${calm} → ${await chipBorder()})`);
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await still(page);
    await snap(page, OUT + `livegame-firstmove-low-${scheme}.png`);
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await control('_fake/lichess/game/state', { gameId: UI_GAME, idleMs: 40000 });
  ok(await until(async () => (await text('.pl-fm-line')) === 'Lichess will abort the game', 4000), 'out of time: Lichess will abort the game');
  ok(/Lichess will abort the game/.test(await text('.pl-fm-say')), 'and it is announced once');
  ok((await secs('bottom')) === 0, 'the chip says 0 s');
  await control('_fake/lichess/game/state', { gameId: UI_GAME, idleMs: 0 });
  ok(await until(async () => (await secs('bottom')) >= 28, 4000), 'a fresh state with less idle time brings the time back');
  await noToasts.evaluate((e) => e.remove());
  await page.setViewportSize({ width: 390, height: 844 });
  await still(page);
  ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, '390 px with the countdown: no horizontal scroll');
  ok(await page.locator('.pl-strip[data-pos="bottom"] .pl-fm').evaluate((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }), 'the chip fits on the phone');
  await snap(page, OUT + 'livegame-firstmove-390.png');
  await page.setViewportSize({ width: 1280, height: 820 });
  await still(page);

  // ── our move shows at once; the reply arrives on the board and in the move list ──
  await clickSq('e2', 'e4');
  ok(await pliesAre(1, 1500), 'our move shows at once');
  ok(await until(async () => (await secs('top')) > 0 && await page.locator('.pl-strip[data-pos="bottom"].fm').count() === 0, 1000),
    'the countdown moves to the opponent: Black has a first move to make');
  ok(/^Rival has \d+ s to make their first move$/.test(await text('.pl-fm-line')), 'the line names them: ' + (await text('.pl-fm-line')));
  ok((await secs('top')) >= 26, `Black's wait starts afresh (${await secs('top')} s)`);
  ok(await pliesAre(2), "the fake's reply arrives in the move list");
  ok(await until(async () => await page.locator('.pl-strip.fm').count() === 0 && await page.locator('.pl-fm-line:not([hidden])').count() === 0, 3000),
    'both have moved: the countdown is gone');
  ok(/e4/.test(await text('.movelist')) && /e5/.test(await text('.movelist')), 'both moves are in the list');

  // ── the clocks: after two plies our clock runs ──
  const c1 = await clock('bottom');
  await wait(1600);
  const c2 = await clock('bottom');
  ok(c1 !== c2, `our clock counts down (${c1} → ${c2})`);
  ok(await page.locator('.pl-strip[data-pos="bottom"].ticking').count() === 1, 'and is marked as running');

  // ── a refused move goes back, with a toast ──
  await control('_fake/lichess/game/state', { gameId: UI_GAME, refuseNext: true });
  await clickSq('g1', 'f3');
  ok(await until(async () => /Lichess refused/.test(await toastText()), 8000), 'a refused move toasts: ' + (await toastText()));
  ok(await pliesAre(2), 'the refused move is taken back');

  // ── a premove during the opponent's turn is played when the reply comes ──
  await control('_fake/lichess/game/state', { gameId: UI_GAME, replyDelay: 2000 });
  await clickSq('d2', 'd4');
  ok(await pliesAre(3), 'our second move shows');
  await clickSq('g1', 'f3');
  ok(await page.locator('.pl-board .board .hl-pre').count() === 2, 'the premove is highlighted');
  ok(await pliesAre(5), 'the premove is played after the reply');
  ok(await page.locator('.pl-board .board .hl-pre').count() === 0, 'the highlight is gone');

  // ── the opponent's draw offer: Accept and Decline; Decline is sent; our own offer shows ──
  await control('_fake/lichess/game/state', { gameId: UI_GAME, bdraw: true });
  ok(await until(async () => /offers a draw/.test(await text('.pl-status')), 8000), 'the opponent offers a draw');
  ok(await page.locator('[data-act="draw-accept"]').count() === 1 && await page.locator('[data-act="draw-decline"]').count() === 1, 'Accept and Decline show');
  await page.locator('[data-act="draw-decline"]').click();
  ok(await until(async () => (await log()).some((r) => /\/draw\/no$/.test(r.path)), 8000), 'Decline sends draw no');
  await page.locator('[data-act="draw"]').click();
  ok(await until(async () => /Draw offered/.test(await text('.pl-status')), 8000), 'our draw offer shows');
  await control('_fake/lichess/game/state', { gameId: UI_GAME, wdraw: false });
  await until(async () => !/Draw offered/.test(await text('.pl-status')), 8000);

  // ── the opponent's takeback offer, accepted, takes the moves back ──
  await control('_fake/lichess/game/state', { gameId: UI_GAME, btakeback: true });
  ok(await until(async () => /take back/.test(await text('.pl-status')), 8000), 'the opponent asks for a takeback');
  await page.locator('[data-act="takeback-accept"]').click();
  ok(await pliesAre(3), 'accepting takes the last two plies back');

  // ── opponentGone with no seconds left: Claim victory ──
  await control('_fake/lichess/game/state', { gameId: UI_GAME, type: 'opponentGone', gone: true, claimWinInSeconds: 0 });
  ok(await until(async () => /left the game/.test(await text('.pl-status')), 8000), 'the status says the opponent left');
  ok(await page.locator('[data-act="claim-victory"]:not([hidden])').count() === 1, 'Claim victory shows');
  await control('_fake/lichess/game/state', { gameId: UI_GAME, type: 'opponentGone', gone: false });
  await until(async () => await page.locator('[data-act="claim-victory"]:not([hidden])').count() === 0, 8000);

  // ── a phone screenshot of the live game ──
  await page.setViewportSize({ width: 390, height: 844 });
  await wait(400);
  ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, '390 px: no horizontal scroll');
  await snap(page, OUT + 'livegame-390.png');
  await page.setViewportSize({ width: 1280, height: 820 });

  // ── resign: it asks first; the result card says we lost, Saving… becomes Analyse, which opens the game ──
  await page.locator('[data-act="resign"]').click();
  await page.waitForSelector('dialog[open]');
  ok(/Resign/.test(await page.locator('dialog[open] h2').textContent()), 'Resign asks first');
  await page.locator('dialog[open] .ask-row button.do').click();
  await page.locator('.pl-result:not([hidden])').waitFor({ timeout: 10000 });
  ok(/You lost/.test(await page.locator('.pl-result').textContent()), 'the result card says we lost');
  await page.locator('.pl-result [data-act="analyse"]').waitFor({ timeout: 30000 });
  ok(/Analyse/.test(await page.locator('.pl-result').textContent()), 'Saving… becomes Analyse');
  await page.locator('.pl-result [data-act="analyse"]').click();
  await page.waitForFunction((id) => location.hash === '#/analyse/' + id, 'li-' + UI_GAME);
  ok(page.url().endsWith('#/analyse/li-' + UI_GAME), 'Analyse opens #/analyse/li-<id>');

  // ── premoves ignore checks, pins and own pieces until the turn comes (Lichess's rule) ──
  // black to move and in check from our queen on h5; our knight on d2 pinned to our king by the bishop on b4
  const PIN_GAME = 'live0003';
  await control('_fake/lichess/game/start', {
    gameId: PIN_GAME, color: 'white', speed: 'rapid', perf: 'rapid', rated: false, fen: '4k3/8/8/7Q/1b6/8/3N4/4K3 b - - 0 1',
    clock: { initial: 600000, increment: 0 }, opponent: { id: 'rival', username: 'Rival', rating: 1800 },
  });
  await page.evaluate((id) => { location.hash = '#/play/lichess/' + id; }, PIN_GAME);
  await page.waitForFunction(() => document.querySelectorAll('.pl-board .board .pc').length === 5);
  const movesOf = async () => (((await pageApi(page, '/api/lichess/games')).body?.games || []).find((g) => g.id === PIN_GAME)?.moves || '');
  const pres = () => page.locator('.pl-board .board .hl-pre').count();
  await clickSq('h5', 'h1');
  ok(await pres() === 2, 'a premove while the opponent is in check');
  await control('_fake/lichess/game/state', { gameId: PIN_GAME, opponentMove: 'e8d8' });
  ok(await until(async () => (await movesOf()) === 'e8d8 h5h1', 10000), 'it is played after the reply: ' + (await movesOf()));
  await clickSq('d2', 'f3');
  ok(await pres() === 2, 'a premove of a pinned piece');
  await control('_fake/lichess/game/state', { gameId: PIN_GAME, opponentMove: 'b4c5' });
  ok(await until(async () => (await movesOf()) === 'e8d8 h5h1 b4c5 d2f3', 10000), 'the pin gone, it is played: ' + (await movesOf()));
  await dragSq('h1', 'f3');
  ok(await pres() === 2, 'a premove onto a square of our own (the opponent might take there)');
  await control('_fake/lichess/game/state', { gameId: PIN_GAME, opponentMove: 'c5d6' });
  await until(async () => (await movesOf()).endsWith('c5d6'), 10000);
  await wait(600);
  ok((await movesOf()) === 'e8d8 h5h1 b4c5 d2f3 c5d6' && await pres() === 0, 'still not legal after the reply: dropped quietly');

  // ── captured pieces on the strips follow the stream: our capture, theirs (arriving from Lichess), a takeback, looking back ──
  const CAP_GAME = 'live0004';
  await control('_fake/lichess/game/start', {
    gameId: CAP_GAME, color: 'white', speed: 'rapid', perf: 'rapid', rated: false,
    clock: { initial: 600000, increment: 0 }, opponent: { id: 'rival', username: 'Rival', rating: 1800 },
  });
  await page.evaluate((id) => { location.hash = '#/play/lichess/' + id; }, CAP_GAME);
  await page.waitForFunction(() => document.querySelectorAll('.pl-board .board .pc').length === 32);
  const caps = (pos) => page.evaluate((pos) => {
    const c = document.querySelector(`.pl-strip[data-pos="${pos}"] .pl-caps`);
    return { shown: !c.hidden, n: c.querySelectorAll('.pc-svg').length, lead: c.querySelector('.pl-lead')?.textContent || '', label: c.getAttribute('aria-label') || '' };
  }, pos);
  const capsAre = (pos, n, lead, ms = 10000) => until(async () => { const c = await caps(pos); return c.n === n && c.lead === lead; }, ms);
  ok(!(await caps('bottom')).shown && !(await caps('top')).shown, 'a new game: no captures on either strip');
  await clickSq('e2', 'e4');
  await control('_fake/lichess/game/state', { gameId: CAP_GAME, opponentMove: 'd7d5' });
  ok(await pliesAre(2), 'e4 d5');
  await clickSq('e4', 'd5');
  ok(await capsAre('bottom', 1, '+1', 3000), 'our capture shows at once on our strip (bottom) with +1: ' + JSON.stringify(await caps('bottom')));
  ok(!(await caps('top')).shown, "and not on the opponent's");
  await control('_fake/lichess/game/state', { gameId: CAP_GAME, opponentMove: 'd8d5' });
  ok(await capsAre('top', 1, ''), "the opponent's capture arrives from the stream on their strip (top): " + JSON.stringify(await caps('top')));
  ok((await caps('bottom')).lead === '' && (await caps('top')).lead === '', 'a pawn each: no +n');
  await clickSq('b1', 'c3');
  await control('_fake/lichess/game/state', { gameId: CAP_GAME, opponentMove: 'd5g2' });
  ok(await capsAre('top', 2, '+1'), 'a second capture from the stream: 2 pawns, +1: ' + JSON.stringify(await caps('top')));
  ok((await caps('top')).label === 'Captured: 2 pawns · +1', 'in words: ' + (await caps('top')).label);
  // our moves were made with the mouse, which focuses the board; it gives ← → back to the game's own keys
  await page.keyboard.press('ArrowLeft');
  ok(await page.waitForFunction(() => /Looking back/i.test(document.querySelector('.pl-status')?.textContent || ''), null, { timeout: 5000 }).then(() => true, () => false), 'after a move with the mouse, ← steps back in a live game');
  await page.keyboard.press('ArrowRight');
  ok(await page.waitForFunction(() => !/Looking back/i.test(document.querySelector('.pl-status')?.textContent || ''), null, { timeout: 5000 }).then(() => true, () => false), 'and → forward to the live position');
  await page.locator('.movelist [data-ply="3"]').click();
  ok(await capsAre('bottom', 1, '+1', 3000) && !(await caps('top')).shown, 'looking back at ply 3: the state then');
  await page.keyboard.press('End');
  ok(await capsAre('top', 2, '+1', 3000), 'End: the live state');
  await page.keyboard.press('f');
  await page.waitForFunction(() => document.querySelector('.pl-strip[data-pos="top"]').dataset.c === 'w');
  ok(await capsAre('top', 1, '', 3000) && await capsAre('bottom', 2, '+1', 3000), 'flipped: the captures stay with their players');
  await page.keyboard.press('f');
  await control('_fake/lichess/game/state', { gameId: CAP_GAME, moves: ['e2e4', 'd7d5', 'e4d5'] });
  ok(await capsAre('top', 0, '') && await capsAre('bottom', 1, '+1'), 'a takeback from the stream: the later captures are gone: ' + JSON.stringify(await caps('top')));
  await page.setViewportSize({ width: 390, height: 844 });
  await wait(300);
  const h1 = await page.evaluate(() => document.querySelector('.pl-strip[data-pos="top"]').getBoundingClientRect().height);
  await control('_fake/lichess/game/state', { gameId: CAP_GAME, opponentMove: 'd8d5' });
  await capsAre('top', 1, '');
  ok(Math.abs(h1 - await page.evaluate(() => document.querySelector('.pl-strip[data-pos="top"]').getBoundingClientRect().height)) < 0.5, "390 px: the strip's height doesn't jump when a capture lands");
  ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, '390 px: no horizontal scroll with captures');
  await page.setViewportSize({ width: 1280, height: 820 });

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
