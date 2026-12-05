// The live games' HTTP API (M6 Step 4a), against the fake Lichess (fakesites.js): the app's routes only, no UI.
// Run by run.js on a server with an EMPTY data folder that asks the fake; or: node livegame.test.js <baseURL> <fakeSitesURL>.
//
// Sign in through the fake, start a board game on the fake, play a move (the fake's opponent replies), offer and
// decline a draw, resign, and see the finished game saved.
const { ok, done, until, launch, watch, api: pageApi, request } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
if (!FAKE) {
  console.error('Usage: node livegame.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}

const GAME = 'live0001';
const PGN = `[Event "Live game"]
[Site "https://lichess.org/${GAME}"]
[White "Z_sl"]
[Black "Rival"]
[Result "0-1"]

1. e4 e5 2. Nf3 Nc6 0-1
`;

(async () => {
  const { browser, page } = await launch();
  const errors = watch(page, { expected: (status, url) => (status === 400 || status === 409) && /\/api\/lichess\/games\//.test(url) });
  const control = (path, body) => request(FAKE, path, { method: 'POST', body });
  const view = async () => ((await pageApi(page, '/api/lichess/games')).body?.games || []).find((g) => g.id === GAME);
  const shows = async (what, cond, ms = 20000) => {
    const got = await until(async () => { const g = await view(); return !!(g && cond(g)); }, ms);
    if (!got) console.log('     last view: ' + JSON.stringify(await view()));
    ok(got, what);
  };

  // ── sign in through the fake, from the API ──
  await page.goto(BASE);
  const login = await pageApi(page, '/api/lichess/login', { method: 'POST', body: {} });
  ok(login.status === 200 && !!login.body?.url, 'the sign-in starts');
  await page.goto(login.body.url);
  await until(async () => (await pageApi(page, '/api/lichess/account')).body?.signedIn, 15000);
  ok((await pageApi(page, '/api/lichess/account')).body?.username === 'Z_sl', 'signed in to Lichess as Z_sl through the fake');

  // ── a board game on the fake: rapid, we are White, the opponent replies to our moves ──
  await control('_fake/lichess/game/start', {
    gameId: GAME, color: 'white', speed: 'rapid', perf: 'rapid', rated: false,
    clock: { initial: 300000, increment: 0 },
    opponent: { id: 'rival', username: 'Rival', rating: 1800 },
    compat: { board: true, bot: false }, replies: ['e7e5', 'b8c6'], pgn: PGN,
  });
  await until(async () => !!(await view()), 20000);
  ok(!!(await view()), 'GET /api/lichess/games lists the game');
  const g0 = await view();
  ok(g0.color === 'white' && g0.speed === 'rapid' && g0.white?.name === 'Z_sl' && g0.black?.name === 'Rival', 'the view has the game and its players');
  ok(g0.stream === 'connected', 'its game stream is connected');

  // ── a move, and the fake's reply ──
  const mv = await pageApi(page, `/api/lichess/games/${GAME}/move`, { method: 'POST', body: { uci: 'e2e4' } });
  ok(mv.status === 204, 'a move is accepted (204)');
  await shows('the opponent replies', (g) => g.moves.includes('e7e5'));
  const mv2 = await pageApi(page, `/api/lichess/games/${GAME}/move`, { method: 'POST', body: { uci: 'g1f3' } });
  ok(mv2.status === 204, 'a second move is accepted');
  await shows('the second reply', (g) => g.moves.includes('b8c6'));

  // ── a draw offered, then declined ──
  await pageApi(page, `/api/lichess/games/${GAME}/draw`, { method: 'POST', body: { accept: true } });
  await shows('our draw offer', (g) => g.drawOffer === 'white');
  await control('_fake/lichess/game/state', { gameId: GAME, wdraw: false, bdraw: true });
  await shows('the opponent offers a draw', (g) => g.drawOffer === 'black');
  const no = await pageApi(page, `/api/lichess/games/${GAME}/draw`, { method: 'POST', body: { accept: false } });
  ok(no.status === 204, 'declining a draw is accepted');
  await shows('the offer declined', (g) => g.drawOffer === '');

  // ── a bad move: refused here ──
  const bad = await pageApi(page, `/api/lichess/games/${GAME}/move`, { method: 'POST', body: { uci: 'e2e9' } });
  ok(bad.status === 400, 'a bad move is a 400');

  // ── resign: the game ends and is saved
  const rs = await pageApi(page, `/api/lichess/games/${GAME}/resign`, { method: 'POST' });
  ok(rs.status === 204, 'resigning is accepted');
  await shows('the game over', (g) => g.status === 'resign' && g.winner === 'black');
  await shows('the game saved', (g) => g.saved === 'li-' + GAME, 30000);
  const saved = await pageApi(page, '/api/games/li-' + GAME);
  ok(saved.status === 200 && saved.body?.id === 'li-' + GAME, 'GET /api/games/li-<id> has the saved game');

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
