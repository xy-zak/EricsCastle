// Lichess and Chess.com sync, against the fake sites (fakesites.js). Run by run.js on a server with an EMPTY data
// folder that asks the fakes; or: node sync.test.js <baseURL> <fakeSitesURL> (the app started with
// ERICSCASTLE_LICHESS_URL=<fakeSitesURL>lichess ERICSCASTLE_CHESSCOM_URL=<fakeSitesURL>chesscom/pub).
// Adds a Lichess player (the site's spelling, It's me, the first sync, the games in the table as Lichess's), an
// unknown name (the sentence in the form), the same name again, Sync again (nothing new, from the cursor on), a
// Chess.com player, a site asking us to slow down (the countdown, then Stop), the contact email in Settings (refused
// when it isn't one, then sent in the User-Agent), removing a player (asks first; the games stay), Sync all, and
// console errors. Screenshots go to ./shots/.
const { chromium } = require('playwright');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
const OUT = __dirname + '/shots/';  // gitignored
if (!FAKE) {
  console.error('Usage: node sync.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}

let fails = 0;
const ok = (cond, what) => { console.log((cond ? 'ok   ' : 'FAIL ') + what); if (!cond) fails++; };
const SITE = { lichess: 'Lichess', chesscom: 'Chess.com' };
const ENDED = ['done', 'error', 'cancelled'];
// the User-Agent every request carries: the app, its version and its address; a contact only once one is set
const UA = /^EricsCastle\/\S+ \(\+https:\/\/github\.com\/xy-zak\/EricsCastle\)$/;
const UA_CONTACT = /^EricsCastle\/\S+ \(\+https:\/\/github\.com\/xy-zak\/EricsCastle; contact: eric@example\.com\)$/;
// DrNykterstein's newest game on the fake Lichess (fakesites.js: the test data's, plus two hours)
const NEWEST = 1795636441790 + 2 * 3600e3;

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: 'light' });
  const page = await ctx.newPage();
  const errors = [];
  // the refusals asked for below (an unknown name 404, the same name again 409, a bad email 400): the browser logs each
  const expected = (url) => /\/api\/players$/.test(url) || /\/api\/settings$/.test(url);
  page.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    if (/Failed to load resource/.test(m.text()) && expected(m.location().url || '')) return;
    errors.push(m.type() + ': ' + m.text());
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('response', (r) => { if (r.status() >= 400 && !(expected(r.url()) && r.request().method() !== 'GET')) errors.push(r.status() + ' ' + r.url()); });
  page.on('dialog', (d) => { errors.push('browser dialog: ' + d.message()); d.dismiss(); });
  const shot = (name, opts = {}) => page.screenshot({ path: OUT + name + '.png', ...opts });
  const wait = (ms) => page.waitForTimeout(ms);
  const api = (path, opt = {}) => page.evaluate(async ([path, opt]) => {
    const res = await fetch(path, { method: opt.method || 'GET', headers: opt.body ? { 'Content-Type': 'application/json' } : {}, body: opt.body ? JSON.stringify(opt.body) : undefined });
    return { status: res.status, body: res.status === 204 ? null : await res.json().catch(() => null) };
  }, [path, opt]);
  const fakeLog = async () => (await fetch(FAKE + '_fake/log')).json();
  const toast = () => page.locator('.toast').textContent();
  const players = async () => (await api('/api/players')).body?.players || [];
  const player = async (site, name) => (await players()).find((p) => p.site === site && p.name.toLowerCase() === name.toLowerCase());
  const row = (site, name) => `li[data-key="${site}/${name.toLowerCase()}"]`;
  const total = async (q) => (await api('/api/library?limit=1' + (q ? '&' + q : ''))).body.total;
  // until(fn): polls fn until it's truthy (or the time is up); its last answer
  const until = async (fn, ms = 20000) => {
    const end = Date.now() + ms;
    let v;
    while (!(v = await fn()) && Date.now() < end) await wait(200);
    return v;
  };
  // a player's sync has ended (done, error or cancelled): its state
  const ended = async (site, name, ms) => (await until(async () => {
    const p = await player(site, name);
    return p?.sync && ENDED.includes(p.sync.state) ? p.sync : null;
  }, ms)) || {};
  // a new sync of a player (one that started after prev, a state's started) has ended: its state
  const startedOf = async (site, name) => (await player(site, name))?.sync?.started || '';
  const endedNew = async (site, name, prev, ms) => (await until(async () => {
    const p = await player(site, name);
    return p?.sync && p.sync.started !== prev && ENDED.includes(p.sync.state) ? p.sync : null;
  }, ms)) || {};
  const top = () => page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  const toGames = () => page.evaluate(() => document.getElementById('games')?.scrollIntoView({ behavior: 'instant' }));
  // + Player: the form, the site, the name, It's me, Add
  const add = async (site, name, me) => {
    await top();
    if (await page.isVisible('[data-plr-add]')) await page.click('[data-plr-add]');
    await page.waitForSelector('.plr-form:not([hidden])');
    await page.click('.plr-site-dd');
    await page.locator('#menu .mi', { hasText: SITE[site] }).first().click();
    await page.fill('.plr-form input[name=name]', name);
    const box = page.locator('.plr-form input[name=me]');
    if ((await box.isChecked()) !== me) await box.click();
    await page.click('.plr-form button[type=submit]');
  };
  const sayText = () => page.evaluate(() => { const p = document.querySelector('[data-plr-say]'); return p && !p.hidden ? p.textContent : ''; });

  // ── an empty library: no players yet, + Player ready ──
  await page.goto(BASE + '#/library');
  await page.waitForSelector('[data-plr-add]');
  await wait(600);
  ok((await page.textContent('aside.players')).includes('None yet'), 'no players: the aside says none yet');
  ok(!(await page.isVisible('[data-plr-all]')), 'no players: no Sync all');
  ok(await page.getAttribute('[data-plr-add]', 'aria-disabled') === null, '+ Player is enabled');

  // ── a Lichess player, typed in lower case: the site's spelling, its first sync, its games ──
  await add('lichess', 'drnykterstein', true);
  await page.waitForSelector(row('lichess', 'DrNykterstein'), { timeout: 10000 });
  ok(await page.isHidden('.plr-form'), 'added: the form closes');
  const nameText = (await page.textContent(`${row('lichess', 'DrNykterstein')} .plr-name`)).trim();
  ok(nameText === 'GMDrNykterstein', 'the row shows the title and the site\'s spelling: ' + nameText);
  ok(await page.getAttribute(`${row('lichess', 'DrNykterstein')} .plr-name`, 'href') === 'https://lichess.org/@/DrNykterstein', 'the name links to the player on Lichess');
  ok(await page.isVisible(`[data-plr-site="lichess"] ${row('lichess', 'DrNykterstein')}`), 'in the Lichess column');
  let st = await ended('lichess', 'DrNykterstein');
  ok(st.state === 'done' && st.added === 3, `the first sync: done, 3 added (${st.state}, ${st.added})`);
  await until(async () => (await page.$$('.lib-table tbody tr')).length === 3);
  ok((await page.$$('.lib-table tbody tr[data-id^="li-"]')).length === 3, 'the 3 games show in the table, without a reload');
  ok(await total('source=lichess') === 3, 'the games are Lichess\'s (source lichess)');
  const rates = await page.textContent(`${row('lichess', 'DrNykterstein')} .plr-rates`);
  ok(/Bullet\s*3254/.test(rates) && /Blitz\s*3195/.test(rates) && !/Rapid/.test(rates), 'the ratings with games: bullet and blitz, ' + rates.trim());
  await until(async () => /3 games · synced just now/.test(await page.textContent(`${row('lichess', 'DrNykterstein')} .plr-when`)));
  ok(/3 games · synced just now/.test(await page.textContent(`${row('lichess', 'DrNykterstein')} .plr-when`)), 'the row: 3 games · synced just now');
  ok(/^3 games · newest from .+ · 1 player · last sync just now$/.test(await page.textContent('[data-summary]')), 'the summary: ' + await page.textContent('[data-summary]'));
  ok(((await api('/api/settings')).body.names || []).includes('DrNykterstein'), 'It\'s me: the name joined Your names');
  // the source filter offers Lichess, with its count
  await toGames();
  await wait(200);
  await page.click('[data-filter="source"]');
  ok((await page.locator('#menu .mi', { hasText: 'Lichess' }).textContent()).includes('3'), 'the Source filter: Lichess, 3');
  await page.keyboard.press('Escape');
  let log = await fakeLog();
  const games1 = log.filter((r) => r.site === 'lichess' && /^\/api\/games\/user\/drnykterstein$/i.test(r.path));
  ok(games1.length === 1 && (!games1[0].query.since || games1[0].query.since === '0'), 'the first sync asks for every game (no since)');
  ok(log.length > 0 && log.every((r) => UA.test(r.ua)), 'every request names the app, its version and its address, and nothing else: ' + (log[0] || {}).ua);

  // ── an unknown name: the server's sentence in the form ──
  await add('lichess', 'nobody_here', false);
  await until(async () => /nobody_here/.test(await sayText()));
  const said = await sayText();
  ok(/nobody_here/.test(said) && /Lichess/.test(said) && await page.isVisible('.plr-say.plr-bad'), 'an unknown name: the sentence under the form: ' + said);
  ok(!(await player('lichess', 'nobody_here')), 'and no player added');
  await page.locator('aside.players').screenshot({ path: OUT + 'sync-unknown.png' });
  // the same player again (in another case): refused too
  await page.fill('.plr-form input[name=name]', 'DRNYKTERSTEIN');
  await page.press('.plr-form input[name=name]', 'Enter');
  await until(async () => /\S/.test(await sayText()) && !/nobody_here|Asking/.test(await sayText()));
  ok(await page.isVisible('.plr-say.plr-bad') && (await players()).length === 1, 'the same player again: refused in the form: ' + await sayText());
  await page.press('.plr-form input[name=name]', 'Escape');
  ok(await page.isHidden('.plr-form') && await page.isVisible('[data-plr-add]'), 'Esc closes the form');

  // ── Sync again: nothing new, asked from after the newest game ──
  await top();
  let prev = await startedOf('lichess', 'DrNykterstein');
  await page.click(`${row('lichess', 'DrNykterstein')} [data-plr-sync]`);
  st = await endedNew('lichess', 'DrNykterstein', prev);
  await until(async () => /nothing new/.test(await toast()), 5000);
  ok((await toast()) === 'DrNykterstein: nothing new.', 'Sync again: "DrNykterstein: nothing new." (' + await toast() + ')');
  ok(st.state === 'done' && !st.added, 'Sync again: done, nothing added');
  ok(await total() === 3 && (await page.$$('.lib-table tbody tr')).length === 3, 'still 3 games');
  log = await fakeLog();
  const games2 = log.filter((r) => r.site === 'lichess' && /^\/api\/games\/user\/drnykterstein$/i.test(r.path));
  ok(games2.length === 2 && games2[1].query.since === String(NEWEST + 1), `Sync again asks from the newest game on (since=${games2[1]?.query.since})`);

  // ── a Chess.com player, not me ──
  await add('chesscom', 'erik', false);
  await page.waitForSelector(row('chesscom', 'erik'), { timeout: 10000 });
  ok(await page.isVisible(`[data-plr-site="chesscom"] ${row('chesscom', 'erik')}`), 'Chess.com: erik in the Chess.com column');
  st = await ended('chesscom', 'erik');
  ok(st.state === 'done' && st.added === 3, `Chess.com: the sync done, 3 added (${st.state}, ${st.added}${st.error ? ', ' + st.error : ''})`);
  ok(await total('source=chesscom') === 3, 'Chess.com: its 3 games are in the library as Chess.com\'s');
  await until(async () => (await page.$$('.lib-table tbody tr')).length === 6);
  ok((await page.$$('.lib-table tbody tr[data-id^="cc-"]')).length === 3, 'Chess.com: the games show in the table');
  const ccRates = await page.textContent(`${row('chesscom', 'erik')} .plr-rates`);
  ok(/Rapid\s*1875/.test(ccRates) && /Daily\s*1502/.test(ccRates), 'Chess.com: its ratings, rapid and daily: ' + ccRates.trim());
  ok(!((await api('/api/settings')).body.names || []).includes('erik'), 'It\'s me unticked: erik isn\'t one of your names');
  ok(/2 players/.test(await page.textContent('[data-summary]')), 'the summary: 2 players');

  // ── a site asks us to slow down (429): the countdown, then Stop ──
  await add('lichess', 'slowpoke', false);
  await page.waitForSelector(row('lichess', 'SlowPoke'), { timeout: 10000 });
  const slow = `${row('lichess', 'SlowPoke')} .plr-prog-t`;
  const waiting = await until(async () => {
    const tx = await page.$(slow) && await page.textContent(slow);
    return /Lichess asked us to slow down: going on in 0:[0-5]\d|1:00/.test(tx || '') ? tx : '';
  }, 15000);
  ok(!!waiting, 'a 429: "Lichess asked us to slow down: going on in …": ' + waiting);
  await wait(1200);
  const later = await page.textContent(slow).catch(() => '');
  ok(later !== waiting, 'the countdown goes down: ' + later);
  await page.locator('aside.players').screenshot({ path: OUT + 'sync-waiting.png' });
  await page.click(`${row('lichess', 'SlowPoke')} [data-plr-stop]`);
  st = await ended('lichess', 'SlowPoke', 10000);
  ok(st.state === 'cancelled', 'Stop: the sync is cancelled (' + st.state + ')');
  await until(async () => !(await page.$(`${row('lichess', 'SlowPoke')} .plr-prog`)));
  ok(!(await page.$(`${row('lichess', 'SlowPoke')} .plr-prog`)) && await page.isVisible(`${row('lichess', 'SlowPoke')} [data-plr-sync]`), 'Stop: the line goes, [ Sync ] is back');
  ok((await fakeLog()).some((r) => r.status === 429), 'the fake answered 429');

  // ── Settings: the contact email, refused when it isn't one, saved when it is ──
  await page.goto(BASE + '#/settings');
  await page.waitForSelector('#set-contact');
  ok(((await page.textContent('#view')) || '').includes('Lichess and Chess.com'), 'Settings: the Lichess and Chess.com section');
  ok(/Nothing else about you is sent/.test(await page.textContent('#view')), 'Settings: what is sent, explained');
  await page.fill('#set-contact', 'not an email');
  await page.press('#set-contact', 'Enter');
  await until(() => page.isVisible('#set-contact-bad'));
  ok(await page.isVisible('#set-contact-bad') && (await page.textContent('#set-contact-bad')).length > 5, 'a bad email: refused, said under the field: ' + await page.textContent('#set-contact-bad'));
  ok(!(await api('/api/settings')).body.contact, 'a bad email: not saved');
  ok(await page.inputValue('#set-contact') === 'not an email', 'a bad email: what was typed stays, to fix');
  await page.fill('#set-contact', 'eric@example.com');
  await page.press('#set-contact', 'Enter');
  await until(async () => (await api('/api/settings')).body.contact === 'eric@example.com');
  ok((await api('/api/settings')).body.contact === 'eric@example.com', 'a good email: saved');
  ok(await page.isHidden('#set-contact-bad'), 'a good email: the refusal goes');
  ok((await toast()) === 'Contact email saved.', 'a good email: "Contact email saved."');
  await page.reload();
  await page.waitForSelector('#set-contact');
  ok(await page.inputValue('#set-contact') === 'eric@example.com', 'the email is there after a reload');
  await page.locator('#set-contact').scrollIntoViewIfNeeded();
  await shot('sync-settings');

  // ── the contact goes with the next sync's requests ──
  await page.goto(BASE + '#/library');
  await page.waitForSelector(row('chesscom', 'erik'));
  const before = (await fakeLog()).length;
  await top();
  prev = await startedOf('chesscom', 'erik');
  await page.click(`${row('chesscom', 'erik')} [data-plr-sync]`);
  st = await endedNew('chesscom', 'erik', prev);
  ok(st.state === 'done', 'Chess.com again: done (' + st.state + ')');
  const after = (await fakeLog()).slice(before);
  ok(after.length > 0 && after.every((r) => UA_CONTACT.test(r.ua)), 'with a contact email, every request carries it: ' + (after[0] || {}).ua);
  ok(await total() === 6, 'Chess.com again: nothing new (6 games)');

  // ── remove: asks first; Cancel keeps the player; Remove keeps the games ──
  await top();
  await page.click(`${row('lichess', 'DrNykterstein')} [data-plr-rm]`);
  await page.waitForSelector('dialog[open]');
  const q = await page.textContent('dialog[open]');
  ok(q.includes('Remove DrNykterstein?') && q.includes('Their games stay in the library.'), 'remove asks first: ' + q.replace(/\s+/g, ' ').trim());
  await page.click('dialog[open] .ask-row .bk');
  await wait(400);
  ok(await page.isVisible(row('lichess', 'DrNykterstein')) && !!(await player('lichess', 'DrNykterstein')), 'Cancel: the player stays');
  await page.click(`${row('lichess', 'DrNykterstein')} [data-plr-rm]`);
  await page.waitForSelector('dialog[open]');
  await page.click('dialog[open] .ask-row .do.del');
  await until(async () => !(await page.$(row('lichess', 'DrNykterstein'))));
  ok(!(await page.$(row('lichess', 'DrNykterstein'))) && !(await player('lichess', 'DrNykterstein')), 'Remove: the player is gone');
  ok(await total('source=lichess') === 3 && await total() === 6, 'Remove: their games stay (3 Lichess, 6 in all)');

  // ── Sync all: everyone in turn ──
  const asked = (await fakeLog()).length;
  const prevs = new Map((await players()).map((p) => [p.site + '/' + p.name, p.sync?.started || '']));
  await page.click('[data-plr-all]');
  await until(async () => (await players()).every((p) => p.sync && p.sync.started !== prevs.get(p.site + '/' + p.name) && ENDED.includes(p.sync.state)), 20000);
  const all = await players();
  ok(all.length === 2 && all.every((p) => p.sync?.state === 'done'), 'Sync all: both players synced: ' + all.map((p) => `${p.name} ${p.sync?.state}`).join(', '));
  const since = (await fakeLog()).slice(asked);
  ok(since.some((r) => r.site === 'lichess') && since.some((r) => r.site === 'chesscom'), 'Sync all: asked both sites');
  ok(/2 players · last sync just now$/.test(await page.textContent('[data-summary]')), 'the summary: ' + await page.textContent('[data-summary]'));
  await top();
  await wait(300);
  await shot('sync-library');
  await page.locator('aside.players').screenshot({ path: OUT + 'sync-aside.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await wait(400);
  await page.locator('aside.players').scrollIntoViewIfNeeded();
  await shot('sync-aside-390');

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
