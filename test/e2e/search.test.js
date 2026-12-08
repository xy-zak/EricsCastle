// The Explorer's Other games: the search of any player's games, against the fake sites (fakesites.js: Tactician's 36
// made-up Lichess games, SlowStream's slow stream, erik on Chess.com). Run by run.js on a server with an EMPTY data
// folder that asks the fakes; or: node search.test.js <baseURL> <fakeSitesURL>.
// A plain search (newest first, the progress line, every game found); each filter (speeds, rated, opponent: asked
// of Lichess; the opening, both rating ranges, the dates and a position by either move order: the games that match,
// counted from the fake's own games); the position board (moves played by clicking, its opening's name, Take back,
// Clear, a pasted FEN, a bad one); a username missing and a player who doesn't exist; ticking games and adding them
// (the toast's Open library, "In library" rows that can't be ticked, the games in the library); Select all and None;
// the preview (← →, the move list, Add this game); the form kept across a reload, the results from the server; Stop;
// a sync of the site paused by a search and going on after it; a Chess.com search; keys; the Explorer's position
// address (Analyse's Explore other games: no account on the site, then yours, searched at once); and console errors.
// Screenshots go to ./shots/.
const { ok, done, wait, until, still, frames, launch, watch, api: pageApi, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
const OUT = __dirname + '/shots/';  // gitignored
if (!FAKE) {
  console.error('Usage: node search.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}

const FINAL = ['done', 'error', 'cancelled'];

(async () => {
  // Tactician's games as the fake Lichess has them, to count what each filter should find
  const raw = await (await fetch(FAKE + 'lichess/api/games/user/tactician')).text();
  const GAMES = raw.trim().split('\n').map((l) => JSON.parse(l));
  const me = (g) => (g.players.white.user.name === 'Tactician' ? 'white' : 'black');
  const them = (g) => (me(g) === 'white' ? 'black' : 'white');
  const count = (fn) => GAMES.filter(fn).length;
  ok(GAMES.length === 36, 'the fake Lichess has Tactician\'s 36 games');

  const { browser, page } = await launch({ viewport: { width: 1360, height: 900 } });
  const errors = watch(page, {});
  const shot = (name, opts = {}) => snap(page, OUT + name + '.png', opts);
  const api = (path, opt) => pageApi(page, path, opt);
  const fakeLog = async () => (await fetch(FAKE + '_fake/log')).json();
  const lastGamesAsk = async (user) => (await fakeLog()).filter((r) => r.site === 'lichess' && r.path.toLowerCase() === '/api/games/user/' + user).pop();
  const toast = () => page.locator('.toast .toast-t').textContent();
  const total = async (q) => (await api('/api/library?limit=1' + (q ? '&' + q : ''))).body.total;
  const state = async () => (await api('/api/search?offset=0')).body?.search;
  const rows = () => page.$$eval('[data-srows] tr', (trs) => trs.length);
  const progress = () => page.textContent('[data-sprog]');

  // the form, every field set (anything not given: empty, no chips, either rated)
  const F = '[data-sform] ';
  const tab = async (name) => {
    if ((await page.getAttribute(`[data-tab-btn="${name}"]`, 'aria-selected')) !== 'true') await page.click(`[data-tab-btn="${name}"]`);
  };
  const src = async (name) => {
    if ((await page.getAttribute(`[data-src="${name}"]`, 'aria-pressed')) !== 'true') await page.click(`[data-src="${name}"]`);
  };
  const goBtn = () => page.locator('[data-panel-position]:not([hidden]) [data-sgo-pos], [data-panel-name]:not([hidden]) [data-sgo]').first();
  const saySel = () => page.locator('[data-ssay]:visible, [data-ssay-pos]:visible').first();
  // a range slider's typed fields: "from" then "to" ('' is no limit)
  async function setRange(host, lo, hi) {
    const fields = page.locator(`${host} .rng-typed input`);
    await fields.nth(0).fill(lo == null ? '' : String(lo));
    await fields.nth(0).dispatchEvent('change');
    await fields.nth(1).fill(hi == null ? '' : String(hi));
    await fields.nth(1).dispatchEvent('change');
  }
  const pickSite = async (labelSel, site) => {
    const want = site === 'lichess' ? 'Lichess' : 'Chess.com';
    if ((await page.textContent(`[aria-labelledby="${labelSel}"] .dd-v`)).trim() === want) return;
    await page.evaluate((s) => document.querySelector(`[aria-labelledby="${s}"]`).scrollIntoView({ block: 'center', behavior: 'instant' }), labelSel);
    await page.click(`[aria-labelledby="${labelSel}"]`);
    await page.locator('#menu .mi', { hasText: want }).first().click();
  };
  async function setForm(p) {
    const pos = !!p.pos;
    await tab(pos ? 'position' : 'name');
    const site = p.site || 'lichess';
    if (pos) {
      await src('player');
      await pickSite('sy-l-psite', site);
      await page.fill(F + 'input[name=puser]', p.user || '');
      await setRange('[data-panel-position] [data-range="posDate"]', p.from, p.to);
      const speeds = p.speeds || [];
      for (const s of await page.$$eval('[data-speed-pos]', (cs) => cs.map((c) => c.dataset.speedPos))) {
        const chip = page.locator(`[data-speed-pos="${s}"]`);
        if (((await chip.getAttribute('aria-pressed')) === 'true') !== speeds.includes(s)) await chip.click();
      }
      return;
    }
    await pickSite('sy-l-site', site);
    for (const [n, v] of [['user', p.user], ['opponent', p.opponent]]) {
      await page.fill(F + `input[name=${n}]`, v == null ? '' : String(v));
      await page.dispatchEvent(F + `input[name=${n}]`, 'change');
    }
    await setRange('[data-panel-name] [data-range="nameDate"]', p.from, p.to);
    await setRange('[data-panel-name] [data-range="nameRating"]', p.rating?.[0], p.rating?.[1]);
    await setRange('[data-panel-name] [data-range="nameOppRating"]', p.opp?.[0], p.opp?.[1]);
    await page.fill(F + 'input[name=opening]', p.opening || '');
    await page.press(F + 'input[name=opening]', 'Enter');
    const speeds = p.speeds || [];
    for (const s of await page.$$eval('[data-speed]', (cs) => cs.map((c) => c.dataset.speed))) {
      const chip = page.locator(`[data-speed="${s}"]`);
      if (((await chip.getAttribute('aria-pressed')) === 'true') !== speeds.includes(s)) await chip.click();
    }
    const rated = { '': 'Rated or casual', rated: 'Rated only', casual: 'Casual only' }[p.rated || ''];
    if ((await page.textContent('[aria-labelledby="sy-l-rated"] .dd-v')).trim() !== rated) {
      await page.evaluate(() => document.querySelector('[aria-labelledby="sy-l-rated"]').scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.click('[aria-labelledby="sy-l-rated"]');
      await page.locator('#menu .mi', { hasText: rated }).first().click();
    }
  }
  // Search, then wait for the search to end and its rows to be in; the rows' count
  async function search(p) {
    if (p) await setForm(p);
    const before = (await state())?.id || 0;
    await goBtn().click();
    const st = await until(async () => { const s = await state(); return s && s.id > before && FINAL.includes(s.state) ? s : null; }, 30000);
    await until(async () => (await rows()) === (st?.matched || 0), 5000);
    await frames(page);
    return { st: st || {}, n: await rows() };
  }

  await page.goto(BASE + '#/explorer');
  await page.waitForSelector('[data-sform]');
  ok(await page.isVisible('[data-tab-btn="name"]') && await page.getAttribute('[data-tab-btn="name"]', 'aria-selected') === 'true', 'the form: Search by name first');
  ok(await page.isHidden('[data-posboard] .board'), 'the name tab has no board');
  ok(/about 20 games a second/.test(await page.textContent('[data-slow]')), 'the note on Lichess\'s speed');
  ok((await page.$$eval('[data-speed]', (cs) => cs.map((c) => c.textContent).join(' '))) === 'Ultrabullet Bullet Blitz Rapid Classical Correspondence', 'Lichess\'s speeds as chips');
  await page.click('[data-tab-btn="position"]');
  await page.waitForSelector('[data-posboard] .board');
  ok(await page.isVisible('[data-posboard] .board') && (await page.textContent('[data-posname]')) === 'Any position', 'the position tab, with its board: any position');
  await page.click('[data-tab-btn="name"]');

  // ── a username missing: said in place, nothing asked ──
  await setForm({});
  await goBtn().click();
  await page.waitForSelector('[data-ssay]', { state: 'visible' });
  ok(await page.isVisible('[data-ssay]') && /username first/.test(await page.textContent('[data-ssay]')) && !(await state()), 'no username: "Type the player\'s username first.", no search');
  // a rating range the wrong way round (the slider keeps lo ≤ hi, so the typed fields meet in the middle)
  await setForm({ user: 'tactician', rating: [2000, 1000] });
  const rangeText = await page.locator('[data-panel-name] [data-range="nameRating"] .rng-read').textContent();
  const [rLo, rHi] = rangeText.split('–').map((x) => +x.trim());
  ok(rLo <= rHi && !(await state()), 'a range set the wrong way round: the slider keeps its order: ' + rangeText);

  // ── a plain search: newest first, every game ──
  let r = await search({ user: 'tactician' });
  ok(r.st.state === 'done' && r.n === 36 && r.st.matched === 36, `every game found: ${r.n} rows, ${r.st.state}`);
  ok((await lastGamesAsk('tactician'))?.query.sort === 'dateDesc', 'asked newest first (sort=dateDesc)');
  const dates = await page.$$eval('[data-srows] .c-date', (tds) => tds.map((td) => td.textContent));
  ok(dates[0] === '2025-12-08' && dates.every((d, i) => !i || d <= dates[i - 1]), 'the rows newest first: ' + dates.slice(0, 3).join(', '));
  ok(/^36 games found · 36 looked at$/.test((await progress()).trim()), 'the line: ' + (await progress()).trim());
  ok(await page.isVisible('[data-sres]') && /0 ticked/.test(await page.textContent('[data-sbar]')) && await page.isDisabled('[data-sadd]'), 'the bar: 0 ticked, + Add disabled');
  await shot('search-results', { fullPage: true });

  // ── the filters Lichess applies: speeds, rated, the opponent ──
  r = await search({ user: 'tactician', speeds: ['blitz', 'rapid'] });
  let want = count((g) => ['blitz', 'rapid'].includes(g.perf));
  ok(r.n === want && (await lastGamesAsk('tactician')).query.perfType?.split(',').sort().join() === 'blitz,rapid', `speeds blitz and rapid: ${r.n} of ${want}, perfType=${(await lastGamesAsk('tactician')).query.perfType}`);
  ok((await page.$$eval('[data-srows] .c-speed', (tds) => tds.every((td) => /^(Blitz|Rapid)/.test(td.textContent)))), 'every row Blitz or Rapid');
  r = await search({ user: 'tactician', rated: 'casual' });
  want = count((g) => !g.rated);
  ok(r.n === want && (await lastGamesAsk('tactician')).query.rated === 'false', `casual only: ${r.n} of ${want} (rated=false)`);
  r = await search({ user: 'tactician', opponent: 'bobby' });
  want = count((g) => g.players[them(g)].user.name === 'Bobby');
  ok(r.n === want && (await lastGamesAsk('tactician')).query.vs?.toLowerCase() === 'bobby', `against Bobby: ${r.n} of ${want} (vs=${(await lastGamesAsk('tactician')).query.vs})`);
  // the dates: Lichess's since / until
  r = await search({ user: 'tactician', from: '2025-01', to: '2025-06' });
  want = count((g) => g.createdAt >= Date.UTC(2025, 0, 1) && g.createdAt < Date.UTC(2025, 6, 1));
  const q = (await lastGamesAsk('tactician')).query;
  ok(r.n === want && +q.since === Date.UTC(2025, 0, 1), `played 2025-01 to 2025-06: ${r.n} of ${want} (since ${q.since}, until ${q.until})`);
  const dateFields = page.locator('[data-panel-name] [data-range="nameDate"] .rng-typed input');
  const scaleOf = (sel) => page.evaluate((s) => { const r = document.querySelector(s), L = [...r.querySelectorAll('.rng-scale > span:not([hidden])')].filter((e) => getComputedStyle(e).visibility !== 'hidden' && e.textContent).map((e) => e.getBoundingClientRect()); return { kind: r.dataset.scale, ticks: r.querySelectorAll('.rng-marks i').length, labels: r.querySelectorAll('.rng-lab:not([hidden])').length, clash: L.some((a, i) => L.some((b, j) => j > i && a.left < b.right && b.left < a.right)) }; }, sel);
  const sc0 = await scaleOf('[data-panel-name] [data-range="nameDate"] .rng');
  ok(sc0.kind === 'year' && sc0.ticks >= 15 && sc0.labels > 0 && !sc0.clash, `Other games' dates are a years' scale since Lichess opened (${sc0.kind}: ${sc0.ticks} ticks, ${sc0.labels} labels)`);
  ok(await dateFields.nth(0).getAttribute('placeholder') === 'Jun 2010' && /^\S+ \d{4}$/.test(await dateFields.nth(1).getAttribute('placeholder')), 'the range says its first month (Lichess opened in Jun 2010) and its last, whatever the dates set: ' + await dateFields.nth(0).getAttribute('placeholder') + ' … ' + await dateFields.nth(1).getAttribute('placeholder'));
  ok(await page.evaluate(() => { const r = document.querySelector('[data-panel-name] [data-range="nameDate"] .rng'); return r.getBoundingClientRect().width >= r.closest('.sy-form').getBoundingClientRect().width - 2; }), 'and it takes the form\'s whole width');
  ok(await dateFields.nth(0).inputValue() === '2025-01-01' && await dateFields.nth(1).inputValue() === '2025-06-30', 'the dates written out: ' + await dateFields.nth(0).inputValue() + ' to ' + await dateFields.nth(1).inputValue());

  // ── the filters the app applies: ratings, the opening ──
  r = await search({ user: 'tactician', rating: [1900, ''] });
  want = count((g) => g.players[me(g)].rating >= 1900);
  ok(r.n === want, `their rating from 1900: ${r.n} of ${want}`);
  r = await search({ user: 'tactician', opp: [1600, 1800] });
  want = count((g) => g.players[them(g)].rating >= 1600 && g.players[them(g)].rating <= 1800);
  ok(r.n === want, `the opponent's rating 1600–1800: ${r.n} of ${want}`);
  // the opening's suggestions come from the whole table
  await page.fill(F + 'input[name=opening]', 'caro kann adv');
  await until(async () => /Caro-Kann/.test((await page.textContent('#menu').catch(() => '')) || ''), 5000);
  ok(/Caro-Kann/.test(await page.textContent('#menu')), 'the opening field suggests from the whole table: ' + (await page.textContent('#menu .mi')).trim());
  await page.press(F + 'input[name=opening]', 'Escape');
  r = await search({ user: 'tactician', opening: 'Caro-Kann' });
  want = count((g) => g.moves.startsWith('e4 c6'));
  ok(r.n === want && (await page.$$eval('[data-srows] .c-open', (tds) => tds.every((td) => /Caro-Kann/.test(td.textContent)))), `the opening Caro-Kann: ${r.n} of ${want}`);

  // ── the position: moves played on the board (by clicking), its name, Take back, Clear, a FEN ──
  await setForm({ pos: true, user: 'tactician' });
  const sq = async (s) => {
    const b = await page.locator('[data-posboard] .board').boundingBox(), w = b.width / 8;
    return { x: b.x + (s.charCodeAt(0) - 97 + 0.5) * w, y: b.y + (8 - +s[1] + 0.5) * w };
  };
  // a move by two clicks (the piece, then its square); once more if the board didn't take it (it may still be
  // drawing itself in)
  const play = async (from, to) => {
    for (let tries = 0; tries < 3; tries++) {
      const before = await page.inputValue(F + 'input[name=fen]');
      const a = await sq(from); await page.mouse.click(a.x, a.y);
      const picked = await page.waitForSelector('[data-posboard] .hl-sel', { timeout: 1000 }).then(() => true).catch(() => false);
      if (!picked) continue;
      const b = await sq(to); await page.mouse.click(b.x, b.y);
      const moved = await page.waitForFunction((before) => document.querySelector('[data-sform] input[name=fen]').value !== before, before, { timeout: 1500 }).then(() => true).catch(() => false);
      if (moved) return;
    }
  };
  for (const [a, b] of [['e2', 'e4'], ['c7', 'c5'], ['g1', 'f3'], ['d7', 'd6'], ['d2', 'd4'], ['c5', 'd4'], ['f3', 'd4'], ['g8', 'f6'], ['b1', 'c3'], ['a7', 'a6']]) await play(a, b);
  await until(async () => /Najdorf/.test(await page.textContent('[data-posname]')), 5000);
  ok(/B90 .*Sicilian.*Najdorf/.test(await page.textContent('[data-posname]')), 'ten moves clicked on the board: ' + await page.textContent('[data-posname]'));
  const najdorf = await page.inputValue(F + 'input[name=fen]');
  ok(/^rnbqkb1r\/1p2pppp\/p2p1n2\/8\/3NP3\/2N5\/PPP2PPP\/R1BQKB1R w KQkq - \d+ 6$/.test(najdorf), 'the FEN field shows the position: ' + najdorf);
  await page.click('[data-posback]');
  await page.waitForFunction(() => /pp2pppp/.test(document.querySelector('[data-sform] input[name=fen]')?.value || ''));
  ok(!/ a6 |1p2pppp/.test(await page.inputValue(F + 'input[name=fen]')) && /pp2pppp/.test(await page.inputValue(F + 'input[name=fen]')), 'Take back: the last move goes');
  await page.click('[data-posclear]');
  await page.waitForFunction(() => document.querySelector('[data-posclear]')?.disabled === true && document.querySelector('[data-posname]')?.textContent === 'Any position');
  ok((await page.textContent('[data-posname]')) === 'Any position' && await page.inputValue(F + 'input[name=fen]') === '', 'Clear: any position');
  await page.fill(F + 'input[name=fen]', 'not a position');
  await page.press(F + 'input[name=fen]', 'Enter');
  await page.waitForSelector('[data-posbad]:not([hidden])');
  ok(await page.isVisible('[data-posbad]'), 'a bad FEN: said under it: ' + await page.textContent('[data-posbad]'));
  await page.fill(F + 'input[name=fen]', najdorf);
  await page.press(F + 'input[name=fen]', 'Enter');
  await until(async () => /Najdorf/.test(await page.textContent('[data-posname]')), 5000);
  ok(await page.isHidden('[data-posbad]') && /Najdorf/.test(await page.textContent('[data-posname]')), 'a pasted FEN: the board shows it, and its name');
  await shot('search-position');
  r = await search();
  want = count((g) => g.moves.endsWith('Nc3 a6'));
  ok(r.n === want && want === 12, `the Najdorf position, by either move order: ${r.n} of ${want} (${JSON.stringify(r.st.params)} scanned ${r.st.scanned})`);
  await page.click('[data-posclear]');

  // ── a player who doesn't exist ──
  r = await search({ user: 'nobody_here' });
  ok(r.st.state === 'error' && /nobody_here/.test(await progress()), 'an unknown player: the sentence: ' + (await progress()).trim());

  // ── tick, add: the toast, In library rows ──
  r = await search({ user: 'tactician', speeds: ['classical'] });
  want = count((g) => g.perf === 'classical');
  ok(r.n === want && want >= 4, `classical: ${r.n} games`);
  await page.click('[data-srows] tr:nth-child(1) [data-stick]');
  await page.click('[data-srows] tr:nth-child(2) [data-stick]');
  ok(/2 ticked/.test(await page.textContent('[data-sbar]')) && (await page.textContent('[data-sadd]')).trim() === '+ Add 2 games to the library', 'two ticked: "+ Add 2 games to the library"');
  const ids2 = await page.$$eval('[data-srows] tr', (trs) => trs.slice(0, 2).map((tr) => tr.dataset.id));
  await page.click('[data-sadd]');
  await until(async () => /added/.test(await toast()), 5000);
  ok((await toast()) === '2 games added' && /Open library/.test(await page.textContent('.toast .toast-a')), 'Add: "2 games added", with Open library');
  ok(await total() === 2 && (await api('/api/games/' + encodeURIComponent(ids2[0]))).status === 200, 'the 2 games are in the library');
  ok((await page.$$('[data-srows] tr.r-in')).length === 2 && !(await page.$('[data-srows] tr.r-in [data-stick]')) && /In library/.test(await page.textContent('[data-srows] tr:nth-child(1)')), 'their rows say In library, with no box');
  // Select all: the rest; None
  await page.click('[data-sall]');
  ok(new RegExp(`${want - 2} ticked`).test(await page.textContent('[data-sbar]')), `Select all: the ${want - 2} not in the library`);
  await page.click('[data-snone]');
  ok(/0 ticked/.test(await page.textContent('[data-sbar]')), 'None: none ticked');
  // a search again: the added games come back as In library
  r = await search();
  ok((await page.$$('[data-srows] tr.r-in')).length === 2, 'searched again: the 2 are In library');

  // ── the preview: the board, its step buttons, the moves, Add this game ──
  await page.click('[data-srows] tr:nth-child(3) td.c-open');
  await page.waitForSelector('[data-spre] [data-pre-board] .board');
  await page.waitForSelector('[data-spre] .ml-m.cur');
  ok(await page.isVisible('[data-spre]') && /Tactician/.test(await page.textContent('[data-spre] .sy-pre-who')), 'a row clicked: its preview, the players and result');
  const curText = () => page.evaluate(() => document.querySelector('[data-spre] .ml-m.cur')?.textContent || '');
  const last = await curText();
  await page.click('[data-pre-step="-1"]');
  await page.waitForFunction((last) => document.querySelector('[data-spre] .ml-m.cur')?.textContent !== last, last);
  const back = await curText();
  ok(last && back && back !== last, `the back button steps back a move (${last} → ${back})`);
  await page.click('[data-pre-step="1"]');
  await page.waitForFunction((last) => document.querySelector('[data-spre] .ml-m.cur')?.textContent === last, last);
  ok((await curText()) === last, 'forward again');
  await page.click('[data-spre] .ml-m >> nth=0');
  await page.waitForFunction(() => document.querySelector('[data-spre] .ml-m.cur')?.textContent === document.querySelector('[data-spre] .ml-m')?.textContent);
  ok((await curText()) === (await page.textContent('[data-spre] .ml-m >> nth=0')), 'a move clicked in the list: there');
  await shot('search-preview');
  const preId = await page.getAttribute('[data-srows] tr.cur', 'data-id');
  await page.click('[data-pre-add]');
  await until(async () => /1 game added/.test(await toast()), 5000);
  ok(/In the library/.test(await page.textContent('[data-spre]')) && (await api('/api/games/' + encodeURIComponent(preId))).status === 200, '+ Add this game: added, the preview says so');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => { const e = document.querySelector('[data-spre]'); return !e || e.hidden || !e.offsetParent; });
  ok(await page.isHidden('[data-spre]'), 'Esc closes the preview');

  // ── the form kept per browser; the results from the server ──
  await page.reload();
  await page.waitForSelector('[data-srows] tr');
  await page.waitForFunction(() => document.querySelector('[data-sform] input[name=user]')?.value === 'tactician' && document.querySelector('[data-speed="classical"]')?.getAttribute('aria-pressed') === 'true');
  ok(await page.inputValue(F + 'input[name=user]') === 'tactician' && (await page.getAttribute('[data-speed="classical"]', 'aria-pressed')) === 'true', 'after a reload: the form as it was');
  ok((await rows()) === want && (await page.$$('[data-srows] tr.r-in')).length === 3, 'and the results, from the server (3 In library now)');

  // ── Open library from the toast: the games are there ──
  await page.click('[data-srows] tr:not(.r-in) [data-stick]');
  await page.click('[data-sadd]');
  await until(async () => /added/.test(await toast()), 5000);
  await page.click('.toast .toast-a');
  await page.waitForSelector('.view-library .lib-table tbody tr');
  ok((await page.$$('.lib-table tbody tr')).length === 4, 'Open library: the 4 added games in the table');

  // ── a sync of the site, paused by a search and going on after it; Stop ──
  await page.goto(BASE + '#/explorer');
  await page.waitForSelector('[data-plr-first]:not([hidden])');
  await page.fill('[data-plr-first] input[name=lichess]', 'SlowStream');
  await page.press('[data-plr-first] input[name=lichess]', 'Enter');
  const slowRow = 'li[data-key="lichess/slowstream"]';
  await page.waitForSelector(slowRow, { timeout: 10000 });
  const player = async () => ((await api('/api/players')).body.players || []).find((p) => p.name === 'SlowStream');
  await until(async () => ((await player())?.sync?.added || 0) >= 3, 15000);
  ok((await player())?.sync?.state === 'running', 'SlowStream\'s sync is running');
  await setForm({ user: 'slowstream' });
  await page.click('[data-sgo]');
  const paused = await until(async () => /Paused for a search/.test(await page.textContent(slowRow)), 10000);
  ok(!!paused, 'the sync of the site: "Paused for a search" on its row');
  ok((await player())?.sync?.paused === true && (await player()).sync.state === 'queued', 'paused: queued at the front, paused');
  await until(async () => /Paused the sync of SlowStream/.test(await progress()), 5000);
  ok(/Paused the sync of SlowStream/.test(await progress()), 'the search\'s line names it: ' + (await progress()).trim());
  await until(async () => (await rows()) >= 2, 10000);
  await shot('search-running', { fullPage: true });
  await page.click('[data-sstop]');
  const stopped = await until(async () => { const s = await state(); return s?.state === 'cancelled' ? s : null; }, 10000);
  ok(!!stopped && /Stopped/.test(await progress()), 'Stop: the search stops: ' + (await progress()).trim());
  ok((await rows()) >= 2 && (await rows()) === stopped.matched, `what it found stays (${await rows()})`);
  const resumed = await until(async () => { const s = (await player())?.sync; return s && !s.paused && ['running', 'done'].includes(s.state) ? s : null; }, 10000);
  ok(!!resumed, 'the sync goes on after the search: ' + resumed?.state);
  ok(!(await page.isVisible(`${slowRow} .plr-paused`)), 'its row no longer says paused');
  await page.click(`${slowRow} [data-plr-stop]`).catch(() => {});
  await until(async () => FINAL.includes((await player())?.sync?.state), 15000);
  await until(async () => !(await page.$(`${slowRow} .plr-prog`)), 5000);
  await frames(page);

  // ── a Chess.com search: its speeds, the months ──
  await setForm({ site: 'chesscom', user: 'erik' });
  ok((await page.$$eval('[data-speed]', (cs) => cs.map((c) => c.textContent).join(' '))) === 'Bullet Blitz Rapid Daily' && /month/.test(await page.textContent('[data-slow]')), 'Chess.com: its speeds (Daily), its note');
  r = await search();
  ok(r.st.state === 'done' && r.n === 3, `Chess.com: erik's 3 games (${r.st.state}, ${r.n})`);
  ok(/3 games found/.test(await progress()), 'Chess.com: ' + (await progress()).trim());

  // ── keys; dark, phone ──
  await page.locator('h1').click();
  await page.keyboard.press('/');
  ok(await page.evaluate(() => document.activeElement?.name) === 'user', '/: the search\'s username');
  await page.keyboard.press('Escape');
  await setForm({ user: 'tactician', speeds: ['blitz'] });
  await search();
  await page.click('[data-srows] tr:nth-child(2) td.c-open');
  await page.waitForSelector('[data-spre] [data-pre-board] .board');
  await api('/api/settings', { method: 'PATCH', body: { theme: 'dark' } });
  await page.reload();
  await page.waitForSelector('[data-srows] tr');
  await page.click('[data-srows] tr:nth-child(2) td.c-open');
  await page.waitForSelector('[data-spre] [data-pre-board] .board');
  await still(page);
  await shot('search-dark', { fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth + 1);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  ok(wide <= 0, `390 px: nothing wider than the window (${wide} px over)`);
  await shot('search-390-dark', { fullPage: true });
  await api('/api/settings', { method: 'PATCH', body: { theme: 'light' } });
  await page.reload();
  await page.waitForSelector('[data-srows] tr');
  await still(page);
  await shot('search-390', { fullPage: true });
  await api('/api/settings', { method: 'PATCH', body: { theme: 'system' } });
  await page.setViewportSize({ width: 1360, height: 900 });

  // ── #/explorer/position/<site>/<FEN> (Analyse's Explore other games): Other games from that position at once ──
  // no account on the site (SlowStream, from above, is on Lichess): every other filter cleared, the username field
  // focused with a word on whose games, nothing started; the address #/explorer. The FEN with its own slashes.
  await setForm({ user: 'tactician', speeds: ['blitz'], opponent: 'someone', rating: [1500, 2500] });
  await page.reload();
  await page.waitForSelector('[data-sform]');
  const was = (await state())?.id;
  await page.evaluate((fen) => { location.hash = '#/explorer/position/chesscom/' + fen.replace(/ /g, '%20'); }, najdorf);
  await until(async () => /Najdorf/.test(await page.textContent('[data-posname]')), 5000);
  await until(async () => page.isVisible('[data-ssay-pos]'), 5000);
  ok(page.url().endsWith('#/explorer'), 'the address: #/explorer (a reload doesn\'t come back to it)');
  ok((await page.textContent('[aria-labelledby="sy-l-psite"] .dd-v')).trim() === 'Chess.com' && /B90 .*Najdorf/.test(await page.textContent('[data-posname]')) && await page.inputValue(F + 'input[name=fen]') === najdorf,
    'the position on the site given: Chess.com, the Najdorf (' + await page.inputValue(F + 'input[name=fen]') + ')');
  ok(await page.inputValue(F + 'input[name=opponent]') === '' && !(await page.$('[data-speed][aria-pressed="true"]')) && !(await page.$('[data-speed-pos][aria-pressed="true"]')) && (await page.textContent('[aria-labelledby="sy-l-rated"] .dd-v')).trim() === 'Rated or casual' && (await page.locator('[data-panel-name] [data-range="nameRating"] .rng-read').textContent()).startsWith('400'),
    'every other filter cleared');
  ok(await page.evaluate(() => document.activeElement?.name) === 'puser' && await page.inputValue(F + 'input[name=puser]') === '' && /^Whose games\? Type a Chess\.com username, then Search\.$/.test(await page.textContent('[data-ssay-pos]')) && !(await page.$('[data-ssay-pos].plr-bad')),
    'no account there: the username field empty and focused, a plain word on whose games: ' + await page.textContent('[data-ssay-pos]'));
  await wait(500);  // a negative check: nothing may happen in this time
  ok((await state())?.id === was, 'and nothing started');
  await shot('explorer-position-ask');

  // an account on the site: the one with one of your names (Tactician, though SlowStream came first; for this, only
  // Tactician is yours); "-" (the game's site not known): the first account's site; the FEN as app.go writes it (its
  // slashes encoded). The search starts at once, Other games scrolled to.
  ok((await api('/api/players', { method: 'POST', body: { site: 'lichess', name: 'Tactician', auto: false } })).status === 201, 'Tactician in Live sync, after SlowStream');
  const names = (await api('/api/settings')).body.names || [];
  await api('/api/settings', { method: 'PATCH', body: { names: ['Tactician'] } });
  // its first sync ended first: its line above Other games changes height while it runs, which would move the heading
  await until(async () => ['done', 'error', 'cancelled'].includes((await api('/api/players')).body.players.find((p) => p.name === 'Tactician')?.sync?.state), 30000);
  await page.goto(BASE + '#/library');
  await page.reload();  // the settings, as the page has them
  await page.waitForSelector('.view-library');
  await page.evaluate((fen) => { location.hash = '#/explorer/position/-/' + encodeURIComponent(fen); }, najdorf);
  const found = await until(async () => { const s = await state(); return s && s.id > (was || 0) && FINAL.includes(s.state) ? s : null; }, 30000);
  await until(async () => (await rows()) === (found?.matched || 0), 5000);
  ok(found?.params?.site === 'lichess' && found.params.user === 'Tactician' && found.params.fen === najdorf, `"-": searched at once, on Lichess (the first account's), for Tactician (yours): ${JSON.stringify(found?.params)}`);
  ok(!found.params.speeds?.length && !found.params.opponent && !found.params.opening && !found.params.from && !found.params.rated && !found.params.rating?.min && !found.params.oppRating?.max, 'only the position: no other filter');
  ok(found.state === 'done' && (await rows()) === 12, `the Najdorf's 12 games found: ${await rows()}`);
  ok(page.url().endsWith('#/explorer') && await page.inputValue(F + 'input[name=user]') === 'Tactician', 'the address: #/explorer; the form says Tactician');
  const head = await page.evaluate(() => ({ y: Math.round(scrollY), at: Math.round(document.getElementById('sy-find-h').getBoundingClientRect().top - document.getElementById('top').offsetHeight) }));
  ok(head.y > 300 && head.at >= -2 && head.at < 120, `Other games scrolled to, its heading at the top (as far as the page goes): ${JSON.stringify(head)}`);
  await shot('explorer-position');
  await page.reload();
  await page.waitForSelector('[data-srows] tr');
  await wait(800);  // a negative check: no new search may start in this time
  ok((await state()).id === found.id, 'a reload: the results, no new search');
  await api('/api/settings', { method: 'PATCH', body: { names } });

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
