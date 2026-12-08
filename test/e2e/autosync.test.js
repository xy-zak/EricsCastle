// Auto-sync, against the fake sites (fakesites.js). Run by run.js on a server with an EMPTY data folder that asks the
// fakes and polls every second (ERICSCASTLE_AUTOSYNC_EVERY=1s; the other groups' servers poll hourly, so nothing
// else sees a poll); or: node autosync.test.js <baseURL> <fakeSitesURL> (the app started with the fakes' addresses
// and ERICSCASTLE_AUTOSYNC_EVERY=1s).
// A Lichess account's box says Auto-sync (the add form follows its site picker; a Chess.com account keeps "Sync when
// the app starts"); the server checks Lichess every tick and Chess.com never; those checks are quiet (no "nothing
// new" toast, no progress line or Stop on the row) and the row says "synced just now"; a game played meanwhile is
// added with the usual toast and reaches the library; Auto off stops the checks, on starts them again; no console
// errors.
const { ok, done, until, wait, launch, watch, api: pageApi } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
if (!FAKE) {
  console.error('Usage: node autosync.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}
const ENDED = ['done', 'error', 'cancelled'];

(async () => {
  const { browser, page } = await launch();
  const errors = watch(page);
  const api = (path, opt) => pageApi(page, path, opt);
  const fakeLog = async () => (await fetch(FAKE + '_fake/log')).json();
  const asks = async (site, re) => (await fakeLog()).filter((r) => r.site === site && re.test(r.path));
  const li = () => asks('lichess', /^\/api\/games\/user\/z_sl$/i);
  const players = async () => (await api('/api/players')).body?.players || [];
  const player = async (site, name) => (await players()).find((p) => p.site === site && p.name.toLowerCase() === name.toLowerCase());
  const row = (site, name) => `li[data-key="${site}/${name.toLowerCase()}"]`;
  const label = (sel) => page.evaluate((q) => document.querySelector(q)?.textContent.trim(), sel);

  // two accounts, added by the API (auto on, as the form's default is): their first syncs are asked for, so loud
  await page.goto(BASE);
  await page.waitForSelector('.view-home');
  for (const [site, name] of [['lichess', 'Z_sl'], ['chesscom', 'erik']]) {
    const res = await api('/api/players', { method: 'POST', body: { site, name } });
    ok(res.status === 201 && res.body.auto === true, `${name} added, auto on (${res.status})`);
  }
  for (const [site, name, n] of [['lichess', 'Z_sl', 3], ['chesscom', 'erik', 3]]) {
    const p = await until(async () => { const x = await player(site, name); return x?.sync && ENDED.includes(x.sync.state) ? x : null; }, 15000);
    ok(p?.sync.state === 'done' && p.sync.added === n && !p.sync.auto, `${name}: the first sync done, ${n} added, not marked auto (${p?.sync.state}, ${p?.sync.added}, ${p?.sync.auto})`);
  }

  // the Explorer, once they've synced
  await page.goto(BASE + '#/explorer');
  await page.waitForSelector(`${row('lichess', 'Z_sl')} .plr-auto-row`);
  ok(await label(`${row('lichess', 'Z_sl')} .plr-auto-row`) === 'Auto-sync', 'a Lichess row says Auto-sync');
  ok(/every minute/.test(await page.getAttribute(`${row('lichess', 'Z_sl')} .plr-auto-row`, 'data-tip')), 'its tip says Lichess is checked every minute');
  ok(await label(`${row('chesscom', 'erik')} .plr-auto-row`) === 'Sync when the app starts', 'a Chess.com row says Sync when the app starts');
  await page.click('[data-plr-add]');
  await page.waitForSelector('.plr-form:not([hidden])');
  const lichessChoice = await label('.plr-form .plr-auto');
  await page.click('.plr-site-dd');
  await page.locator('#menu .mi', { hasText: 'Chess.com' }).first().click();
  const chesscomChoice = await label('.plr-form .plr-auto');
  await page.click('.plr-site-dd');
  await page.locator('#menu .mi', { hasText: 'Lichess' }).first().click();
  ok(lichessChoice === 'Auto-sync' && chesscomChoice === 'Sync when the app starts' && await label('.plr-form .plr-auto') === 'Auto-sync',
    `the add form's box follows its site: ${lichessChoice} / ${chesscomChoice} / ${await label('.plr-form .plr-auto')}`);
  await page.click('[data-plr-cancel]');

  // watch the page for the polls: every toast said, and whether a progress line or a Stop ever shows on the row
  await page.evaluate((sel) => {
    window.__seen = { toasts: [], loud: 0 };
    const look = () => {
      const t = document.querySelector('.toast .toast-t')?.textContent.trim();
      if (t && !window.__seen.toasts.includes(t)) window.__seen.toasts.push(t);
      const r = document.querySelector(sel);
      if (r && (r.querySelector('.plr-prog') || r.querySelector('[data-plr-stop]'))) window.__seen.loud++;
    };
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
  }, row('lichess', 'Z_sl'));

  // some ticks: each asks Lichess from the newest game on, Chess.com is never asked again, nothing is said
  const before = (await li()).length, ccBefore = (await asks('chesscom', /./)).length;
  await wait(4500);
  const polls = (await li()).slice(before);
  ok(polls.length >= 3, `the server checked Lichess every tick (${polls.length} asks in 4.5 s)`);
  ok(polls.every((r) => r.query.since && +r.query.since > 1e12), 'each from the newest game on (since=' + polls.map((r) => r.query.since).join(',') + ')');
  ok((await asks('chesscom', /./)).length === ccBefore, 'Chess.com was not asked again');
  const seen = await page.evaluate(() => window.__seen);
  ok(!seen.toasts.some((x) => /nothing new/.test(x)) && seen.toasts.length === 0, 'no toast from the polls: ' + JSON.stringify(seen.toasts));
  ok(seen.loud === 0, 'no progress line or Stop on the row during the polls (' + seen.loud + ')');
  const when = await label(`${row('lichess', 'Z_sl')} .plr-when`);
  ok(/synced (just now|1 min ago)/.test(when), 'the row says when it last synced: ' + when);
  const p0 = await player('lichess', 'Z_sl');
  ok(p0.sync?.auto === true && p0.sync.state === 'done' && p0.sync.added === 0, 'the newest sync is the poll\'s: auto, done, nothing new');

  // a game played meanwhile: the next tick adds it, with the usual toast, and it is in the library
  const total = async () => (await api('/api/library?limit=1&source=lichess')).body.total;
  ok(await total() === 3, 'the library has Z_sl\'s 3 games');
  await fetch(FAKE + '_fake/lichess/user/game', { method: 'POST', body: JSON.stringify({ name: 'Z_sl' }) });
  const got = await until(async () => (await page.evaluate(() => window.__seen.toasts)).find((x) => /Z_sl: 1 new game/.test(x)), 6000);
  ok(!!got, 'a poll that finds a game says so: ' + got);
  ok(await total() === 4 && (await player('lichess', 'Z_sl')).games === 4, 'the game is in the library and counted');
  ok(await page.isVisible(`${row('lichess', 'Z_sl')} [data-plr-sync]`), 'the row shows Sync again, not Stop');

  // Auto off: no more asks; on again: they come back
  await page.click(`${row('lichess', 'Z_sl')} [data-plr-auto]`);
  await until(async () => (await player('lichess', 'Z_sl')).auto === false, 5000);
  ok(/Z_sl syncs only when you ask/.test(await page.evaluate(() => window.__seen.toasts.at(-1))), 'Auto off: the toast says so');
  await wait(1500); // (a poll under way ends)
  const off = (await li()).length;
  await wait(3000);
  ok((await li()).length === off, 'Auto off: no more asks (' + off + ')');
  await page.click(`${row('lichess', 'Z_sl')} [data-plr-auto]`);
  const onToast = await until(async () => (await page.evaluate(() => window.__seen.toasts)).find((x) => /Z_sl syncs when the app starts and every minute after/.test(x)), 5000);
  ok(!!onToast, 'Auto on: the toast says when it syncs: ' + onToast);
  const resumed = await until(async () => (await li()).length > off, 5000);
  ok(!!resumed, 'Auto on: the checks start again at the next tick');

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
