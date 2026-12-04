// The Sync tab's Live sync, against the fake sites (fakesites.js). Run by run.js on a server with an EMPTY data
// folder that asks the fakes; or: node sync.test.js <baseURL> <fakeSitesURL> (the app started with
// ERICSCASTLE_LICHESS_URL=<fakeSitesURL>lichess ERICSCASTLE_CHESSCOM_URL=<fakeSitesURL>chesscom/pub).
// The tab (key 4) and the Lichess sign-in card; your Lichess username in the first-run fields (the site's spelling,
// yours, synced when the app starts, the games in the library and its summary); + Account with an unknown name (the
// sentence in the form), the same name again, Esc; Sync again (nothing new, from the cursor on); a Chess.com
// account (It's me ticked by default, as you have none there), "Sync when the app starts" unticked on its row
// (PATCH); a site asking us to slow down (the countdown, then Stop); the contact email (moved here from Settings:
// refused when it isn't one, then sent in the User-Agent); Sync all; a synced game can't be deleted (the toast, the
// game stays) until its account leaves Live sync; removing an account (asks first; the games stay); the keys; and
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
  // (and the deleted game asked for, below: 404)
  const expected = (url) => /\/api\/players$/.test(url) || /\/api\/settings$/.test(url) || /\/api\/games\/cc-/.test(url);
  page.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    if (/Failed to load resource/.test(m.text()) && expected(m.location().url || '')) return;
    errors.push(m.type() + ': ' + m.text());
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('response', (r) => { if (r.status() >= 400 && !(expected(r.url()) && (r.request().method() !== 'GET' || /\/api\/games\//.test(r.url())))) errors.push(r.status() + ' ' + r.url()); });
  page.on('dialog', (d) => { errors.push('browser dialog: ' + d.message()); d.dismiss(); });
  const shot = (name, opts = {}) => page.screenshot({ path: OUT + name + '.png', ...opts });
  const wait = (ms) => page.waitForTimeout(ms);
  const api = (path, opt = {}) => page.evaluate(async ([path, opt]) => {
    const res = await fetch(path, { method: opt.method || 'GET', headers: opt.body ? { 'Content-Type': 'application/json' } : {}, body: opt.body ? JSON.stringify(opt.body) : undefined });
    return { status: res.status, body: res.status === 204 ? null : await res.json().catch(() => null) };
  }, [path, opt]);
  const fakeLog = async () => (await fetch(FAKE + '_fake/log')).json();
  const toast = () => page.locator('.toast .toast-t').textContent();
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
  // an account's sync has ended (done, error or cancelled): its state
  const ended = async (site, name, ms) => (await until(async () => {
    const p = await player(site, name);
    return p?.sync && ENDED.includes(p.sync.state) ? p.sync : null;
  }, ms)) || {};
  // a new sync of an account (one that started after prev, a state's started) has ended: its state
  const startedOf = async (site, name) => (await player(site, name))?.sync?.started || '';
  const endedNew = async (site, name, prev, ms) => (await until(async () => {
    const p = await player(site, name);
    return p?.sync && p.sync.started !== prev && ENDED.includes(p.sync.state) ? p.sync : null;
  }, ms)) || {};
  const toSync = async () => {
    if (!(await page.$('.view-sync'))) await page.goto(BASE + '#/sync');
    await page.waitForSelector('.view-sync [data-players]');
  };
  // + Account: the form, the site, the name, It's me, auto, Add
  const add = async (site, name, { me, auto = true } = {}) => {
    await toSync();
    if (await page.isVisible('[data-plr-add]')) await page.click('[data-plr-add]');
    await page.waitForSelector('.plr-form:not([hidden])');
    await page.click('.plr-site-dd');
    await page.locator('#menu .mi', { hasText: SITE[site] }).first().click();
    await page.fill('.plr-form input[name=name]', name);
    for (const [n, want] of [['me', me], ['auto', auto]]) {
      if (want == null) continue;
      const box = page.locator(`.plr-form input[name=${n}]`);
      if ((await box.isChecked()) !== want) await box.click();
    }
    await page.click('.plr-form button[type=submit]');
  };
  const sayText = () => page.evaluate(() => { const p = document.querySelector('[data-plr-say]'); return p && !p.hidden ? p.textContent : ''; });

  // ── the tab: key 4, between Analyse and Guide; the sign-in card; no accounts yet: your usernames' fields ──
  await page.goto(BASE + '#/library');
  await page.waitForSelector('.view-library');
  await wait(500);
  ok((await page.evaluate(() => [...document.querySelectorAll('.tabs .tab')].map((t) => t.textContent.trim()).join(' '))) === 'Library Play Analyse Sync Guide Settings', 'the tabs: Library Play Analyse Sync Guide Settings');
  ok(!(await page.$('aside.players')), 'the Library has no Players aside any more');
  ok(/sync from Lichess or Chess\.com/.test(await page.textContent('[data-summary]')), 'the summary, with no accounts: ' + await page.textContent('[data-summary]'));
  await page.keyboard.press('4');
  await page.waitForSelector('.view-sync [data-players]');
  ok(page.url().endsWith('#/sync') && (await page.title()) === 'Sync · Eric\'s Castle', '4: the Sync tab');
  await wait(600);
  ok(/Signing in to Lichess will bring/i.test(await page.textContent('.sy-card')) && await page.getAttribute('.sy-card .bk', 'aria-disabled') === 'true', 'the sign-in card: what it will bring, its button not built yet');
  ok(await page.isVisible('[data-plr-first] input[name=lichess]') && await page.isVisible('[data-plr-first] input[name=chesscom]'), 'no accounts: your Lichess and Chess.com usernames\' fields');
  await shot('sync-tab-empty', { fullPage: true });

  // ── your Lichess username, typed in lower case: the site's spelling, yours, synced when the app starts ──
  await page.fill('[data-plr-first] input[name=lichess]', 'drnykterstein');
  await page.press('[data-plr-first] input[name=lichess]', 'Enter');
  await page.waitForSelector(row('lichess', 'DrNykterstein'), { timeout: 10000 });
  ok(await page.isHidden('[data-plr-first]'), 'added: the first-run fields go, the list is there');
  const nameText = (await page.textContent(`${row('lichess', 'DrNykterstein')} .plr-name`)).trim();
  ok(nameText === 'GMDrNykterstein', 'the row shows the title and the site\'s spelling: ' + nameText);
  ok(await page.getAttribute(`${row('lichess', 'DrNykterstein')} .plr-name`, 'href') === 'https://lichess.org/@/DrNykterstein', 'the name links to the player on Lichess');
  ok(await page.isVisible(`[data-plr-site="lichess"] ${row('lichess', 'DrNykterstein')}`), 'in the Lichess column');
  ok(await page.isChecked(`${row('lichess', 'DrNykterstein')} [data-plr-auto]`) && (await player('lichess', 'DrNykterstein')).auto === true, 'yours: synced when the app starts (auto)');
  let st = await ended('lichess', 'DrNykterstein');
  ok(st.state === 'done' && st.added === 3, `the first sync: done, 3 added (${st.state}, ${st.added})`);
  ok(await total('source=lichess') === 3, 'the games are in the library, as Lichess\'s');
  await until(async () => /3 games · synced just now/.test(await page.textContent(`${row('lichess', 'DrNykterstein')} .plr-when`)));
  ok(/3 games · synced just now/.test(await page.textContent(`${row('lichess', 'DrNykterstein')} .plr-when`)), 'the row: 3 games · synced just now');
  const rates = await page.textContent(`${row('lichess', 'DrNykterstein')} .plr-rates`);
  ok(/Bullet\s*3254/.test(rates) && /Blitz\s*3195/.test(rates) && !/Rapid/.test(rates), 'the ratings with games: bullet and blitz, ' + rates.trim());
  ok(((await api('/api/settings')).body.names || []).includes('DrNykterstein'), 'yours: the name joined Your names');
  let log = await fakeLog();
  const games1 = log.filter((r) => r.site === 'lichess' && /^\/api\/games\/user\/drnykterstein$/i.test(r.path));
  ok(games1.length === 1 && (!games1[0].query.since || games1[0].query.since === '0'), 'the first sync asks for every game (no since)');
  ok(log.length > 0 && log.every((r) => UA.test(r.ua)), 'every request names the app, its version and its address, and nothing else: ' + (log[0] || {}).ua);
  // the library: the games, and the summary's link to the Sync tab
  await page.goto(BASE + '#/library');
  await page.waitForSelector('.lib-table tbody tr');
  await until(async () => /1 account · last sync just now/.test(await page.textContent('[data-summary]')));
  ok(/^3 games · newest from .+ · 1 account · last sync just now$/.test(await page.textContent('[data-summary]')), 'the library\'s summary: ' + await page.textContent('[data-summary]'));
  ok(await page.getAttribute('[data-summary] a', 'href') === '#/sync', 'the accounts\' part links to the Sync tab');
  ok((await page.$$('.lib-table tbody tr[data-id^="li-"]')).length === 3, 'the 3 games in the table');
  await page.click('[data-summary] a');
  await page.waitForSelector('.view-sync [data-players]');
  ok(page.url().endsWith('#/sync'), 'the link opens the Sync tab');

  // ── + Account: an unknown name (the server's sentence in the form), the same one again, Esc ──
  await add('lichess', 'nobody_here', { me: false });
  await until(async () => /nobody_here/.test(await sayText()));
  const said = await sayText();
  ok(/nobody_here/.test(said) && /Lichess/.test(said) && await page.isVisible('.plr-say.plr-bad'), 'an unknown name: the sentence under the form: ' + said);
  ok(!(await player('lichess', 'nobody_here')), 'and no account added');
  await page.locator('.view-sync [data-players]').screenshot({ path: OUT + 'sync-unknown.png' });
  await page.fill('.plr-form input[name=name]', 'DRNYKTERSTEIN');
  await page.press('.plr-form input[name=name]', 'Enter');
  await until(async () => /\S/.test(await sayText()) && !/nobody_here|Asking/.test(await sayText()));
  ok(await page.isVisible('.plr-say.plr-bad') && (await players()).length === 1, 'the same account again: refused in the form: ' + await sayText());
  await page.press('.plr-form input[name=name]', 'Escape');
  ok(await page.isHidden('.plr-form') && await page.isVisible('[data-plr-add]'), 'Esc closes the form');
  // It's me: ticked only when you have no account on that site yet (you have one on Lichess)
  await page.click('[data-plr-add]');
  await page.waitForSelector('.plr-form:not([hidden])');
  ok(!(await page.isChecked('.plr-form input[name=me]')) && await page.isChecked('.plr-form input[name=auto]'), 'on Lichess, where you have an account: It\'s me unticked, Sync when the app starts ticked');
  await page.click('.plr-site-dd');
  await page.locator('#menu .mi', { hasText: 'Chess.com' }).first().click();
  ok(await page.isChecked('.plr-form input[name=me]'), 'on Chess.com, where you have none: It\'s me ticked');
  await page.press('.plr-form input[name=name]', 'Escape');

  // ── Sync again: nothing new, asked from after the newest game ──
  let prev = await startedOf('lichess', 'DrNykterstein');
  await page.click(`${row('lichess', 'DrNykterstein')} [data-plr-sync]`);
  st = await endedNew('lichess', 'DrNykterstein', prev);
  await until(async () => /nothing new/.test(await toast()), 5000);
  ok((await toast()) === 'DrNykterstein: nothing new.', 'Sync again: "DrNykterstein: nothing new." (' + await toast() + ')');
  ok(st.state === 'done' && !st.added && await total() === 3, 'Sync again: done, nothing added, still 3 games');
  log = await fakeLog();
  const games2 = log.filter((r) => r.site === 'lichess' && /^\/api\/games\/user\/drnykterstein$/i.test(r.path));
  ok(games2.length === 2 && games2[1].query.since === String(NEWEST + 1), `Sync again asks from the newest game on (since=${games2[1]?.query.since})`);

  // ── a Chess.com account, not mine; then "Sync when the app starts" unticked on its row ──
  await add('chesscom', 'erik', { me: false });
  await page.waitForSelector(row('chesscom', 'erik'), { timeout: 10000 });
  ok(await page.isVisible(`[data-plr-site="chesscom"] ${row('chesscom', 'erik')}`), 'Chess.com: erik in the Chess.com column');
  st = await ended('chesscom', 'erik');
  ok(st.state === 'done' && st.added === 3, `Chess.com: the sync done, 3 added (${st.state}, ${st.added}${st.error ? ', ' + st.error : ''})`);
  ok(await total('source=chesscom') === 3, 'Chess.com: its 3 games are in the library as Chess.com\'s');
  const ccRates = await page.textContent(`${row('chesscom', 'erik')} .plr-rates`);
  ok(/Rapid\s*1875/.test(ccRates) && /Daily\s*1502/.test(ccRates), 'Chess.com: its ratings, rapid and daily: ' + ccRates.trim());
  ok(!((await api('/api/settings')).body.names || []).includes('erik'), 'It\'s me unticked: erik isn\'t one of your names');
  ok((await player('chesscom', 'erik')).auto === true && await page.isChecked(`${row('chesscom', 'erik')} [data-plr-auto]`), 'erik: synced when the app starts, as the form said');
  await page.click(`${row('chesscom', 'erik')} [data-plr-auto]`);
  await until(async () => (await player('chesscom', 'erik')).auto === false, 5000);
  ok((await player('chesscom', 'erik')).auto === false && !(await page.isChecked(`${row('chesscom', 'erik')} [data-plr-auto]`)), 'unticked on the row: auto off (PATCH)');
  ok(/erik syncs only when you ask/.test(await toast()), 'and a toast says so: ' + await toast());

  // ── a site asks us to slow down (429): the countdown, then Stop ──
  await add('lichess', 'slowpoke', { me: false });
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
  await page.locator('.view-sync [data-players]').screenshot({ path: OUT + 'sync-waiting.png' });
  await page.click(`${row('lichess', 'SlowPoke')} [data-plr-stop]`);
  st = await ended('lichess', 'SlowPoke', 10000);
  ok(st.state === 'cancelled', 'Stop: the sync is cancelled (' + st.state + ')');
  await until(async () => !(await page.$(`${row('lichess', 'SlowPoke')} .plr-prog`)));
  ok(!(await page.$(`${row('lichess', 'SlowPoke')} .plr-prog`)) && await page.isVisible(`${row('lichess', 'SlowPoke')} [data-plr-sync]`), 'Stop: the line goes, [ Sync ] is back');
  ok((await fakeLog()).some((r) => r.status === 429), 'the fake answered 429');

  // ── the contact email, on the Sync tab now: refused when it isn't one, saved when it is ──
  ok(/Nothing else about you is sent/.test(await page.textContent('.sy-contact')), 'the contact email under the accounts, what is sent explained');
  await page.keyboard.press('e');
  ok(await page.evaluate(() => document.activeElement?.id) === 'sy-contact', 'e: the contact email\'s field');
  await page.fill('#sy-contact', 'not an email');
  await page.press('#sy-contact', 'Enter');
  await until(() => page.isVisible('#sy-contact-bad'));
  ok(await page.isVisible('#sy-contact-bad') && (await page.textContent('#sy-contact-bad')).length > 5, 'a bad email: refused, said under the field: ' + await page.textContent('#sy-contact-bad'));
  ok(!(await api('/api/settings')).body.contact && await page.inputValue('#sy-contact') === 'not an email', 'a bad email: not saved, what was typed stays');
  await page.fill('#sy-contact', 'eric@example.com');
  await page.press('#sy-contact', 'Enter');
  await until(async () => (await api('/api/settings')).body.contact === 'eric@example.com');
  ok((await api('/api/settings')).body.contact === 'eric@example.com' && await page.isHidden('#sy-contact-bad'), 'a good email: saved, the refusal goes');
  ok((await toast()) === 'Contact email saved.', 'a good email: "Contact email saved."');
  await page.reload();
  await page.waitForSelector('#sy-contact');
  ok(await page.inputValue('#sy-contact') === 'eric@example.com', 'the email is there after a reload');
  // Settings: only a pointer now
  await page.goto(BASE + '#/settings');
  await page.waitForSelector('.view-settings');
  ok(!(await page.$('#set-contact')) && await page.getAttribute('.view-settings a[href="#/sync"]', 'href') === '#/sync', 'Settings: no contact field, a pointer to the Sync tab');

  // ── the contact goes with the next sync's requests ──
  await page.goto(BASE + '#/sync');
  await page.waitForSelector(row('chesscom', 'erik'));
  const before = (await fakeLog()).length;
  prev = await startedOf('chesscom', 'erik');
  await page.click(`${row('chesscom', 'erik')} [data-plr-sync]`);
  st = await endedNew('chesscom', 'erik', prev);
  ok(st.state === 'done', 'Chess.com again: done (' + st.state + ')');
  const after = (await fakeLog()).slice(before);
  ok(after.length > 0 && after.every((r) => UA_CONTACT.test(r.ua)), 'with a contact email, every request carries it: ' + (after[0] || {}).ua);
  ok(await total() === 6, 'Chess.com again: nothing new (6 games)');

  // ── Sync all (u): everyone in turn (each asked of its site again; the states' times are to the second) ──
  const asked = (await fakeLog()).length;
  const askedOf = async () => {
    const since = (await fakeLog()).slice(asked).map((r) => r.path.toLowerCase());
    return ['/api/games/user/drnykterstein', '/api/games/user/slowpoke', '/player/erik/games/'].filter((x) => since.some((p) => p.includes(x)));
  };
  await page.locator('h1').click();
  await page.keyboard.press('u');
  await until(async () => (await askedOf()).length === 3 && (await players()).every((p) => p.sync && ENDED.includes(p.sync.state)), 60000);
  const all = await players();
  ok((await askedOf()).length === 3 && all.length === 3 && all.every((p) => p.sync?.state === 'done'), 'u, Sync all: every account synced again: ' + all.map((p) => `${p.name} ${p.sync?.state}`).join(', ') + ' · asked ' + (await askedOf()).join(' '));
  await wait(400);
  await shot('sync-tab', { fullPage: true });

  // ── a synced game can't be deleted while its account is in Live sync ──
  await page.goto(BASE + '#/library/source=chesscom');
  await page.waitForSelector('.lib-table tbody tr[data-id^="cc-"]');
  await page.evaluate(() => document.getElementById('games')?.scrollIntoView({ behavior: 'instant' }));
  await wait(300);
  const ccId = await page.getAttribute('.lib-table tbody tr:first-child', 'data-id');
  ok((await api('/api/library?source=chesscom&limit=5')).body.rows.every((r) => r.synced), 'erik\'s games are synced (protected)');
  await page.click('.lib-table tbody tr:first-child [data-tick]');
  await page.waitForSelector('[data-sel]:not([hidden])');
  await page.click('[data-sel-del]');
  await until(async () => /Synced games can't be deleted/.test(await toast()), 5000);
  ok(!(await page.$('dialog[open]')), 'every ticked game synced: no question');
  ok(/^Synced games can't be deleted\. Remove erik from Live sync on the Sync tab first: their games stay, and can then be deleted\.$/.test(await toast()), 'the toast says why, and whose: ' + await toast());
  ok(await page.isVisible('.toast .toast-a') && /Open Sync/.test(await page.textContent('.toast .toast-a')), 'with Open Sync');
  ok((await api('/api/games/' + encodeURIComponent(ccId))).status === 200 && await total('source=chesscom') === 3, 'the game stays');
  await page.screenshot({ path: OUT + 'sync-protected.png' });
  await page.click('.toast .toast-a');
  await page.waitForSelector('.view-sync [data-players]');
  ok(page.url().endsWith('#/sync'), 'Open Sync: the Sync tab');

  // ── remove: asks first; Cancel keeps the account; Remove keeps the games, and lifts the protection ──
  await page.waitForSelector(row('chesscom', 'erik'));
  await page.click(`${row('chesscom', 'erik')} [data-plr-rm]`);
  await page.waitForSelector('dialog[open]');
  const q = await page.textContent('dialog[open]');
  ok(q.includes('Remove erik?') && q.includes('Their games stay in the library.'), 'remove asks first: ' + q.replace(/\s+/g, ' ').trim());
  await page.click('dialog[open] .ask-row .bk');
  await wait(400);
  ok(await page.isVisible(row('chesscom', 'erik')) && !!(await player('chesscom', 'erik')), 'Cancel: the account stays');
  await page.click(`${row('chesscom', 'erik')} [data-plr-rm]`);
  await page.waitForSelector('dialog[open]');
  await page.click('dialog[open] .ask-row .do.del');
  await until(async () => !(await page.$(row('chesscom', 'erik'))));
  ok(!(await page.$(row('chesscom', 'erik'))) && !(await player('chesscom', 'erik')), 'Remove: the account is gone');
  ok(await total('source=chesscom') === 3 && await total() === 6, 'Remove: its games stay (3 Chess.com, 6 in all)');
  // now the game can go: Delete asks, and deletes
  await page.goto(BASE + '#/library/source=chesscom');
  await page.waitForSelector(`.lib-table tbody tr[data-id="${ccId}"]`);
  await page.evaluate(() => document.getElementById('games')?.scrollIntoView({ behavior: 'instant' }));
  await page.click(`.lib-table tbody tr[data-id="${ccId}"] [data-tick]`);
  await page.click('[data-sel-del]');
  await page.waitForSelector('dialog[open]');
  ok(/Delete 1 game\?/.test(await page.textContent('dialog[open]')), 'unsynced: Delete asks first: ' + (await page.textContent('dialog[open] h2')));
  await page.click('dialog[open] .ask-row .do.del');
  await until(async () => (await total('source=chesscom')) === 2, 5000);
  ok((await api('/api/games/' + encodeURIComponent(ccId))).status === 404 && await total('source=chesscom') === 2, 'the game is deleted once its account has left Live sync');
  ok(/1 game deleted/.test(await toast()), 'the toast: ' + await toast());

  // ── the keys: + opens the form; dark and narrow screenshots ──
  await page.goto(BASE + '#/sync');
  await page.waitForSelector(row('lichess', 'DrNykterstein'));
  await page.keyboard.press('+');
  await page.waitForSelector('.plr-form:not([hidden])');
  ok(await page.evaluate(() => document.activeElement?.name) === 'name', '+: the form, its name field focused');
  await page.keyboard.press('Escape');
  await page.keyboard.press('?');
  await page.waitForSelector('dialog.keys');
  const keys = await page.textContent('dialog.keys');
  ok(/Add a Lichess or Chess\.com account/.test(keys) && /Sync every account/.test(keys) && /Your contact email/.test(keys), 'the keys list has the Sync tab\'s keys');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog.keys', { state: 'detached' });
  await page.goto(BASE + '#/library');
  await page.waitForSelector('.view-library');
  await page.keyboard.press('?');
  await page.waitForSelector('dialog.keys');
  ok(!/Sync every account|Add a Lichess or Chess\.com/.test(await page.textContent('dialog.keys')), 'the Library\'s keys: no + or U any more');
  await page.keyboard.press('Escape');
  await api('/api/settings', { method: 'PATCH', body: { theme: 'dark' } });
  await page.goto(BASE + '#/sync');
  await page.reload();
  await page.waitForSelector(row('lichess', 'DrNykterstein'));
  await wait(500);
  await shot('sync-tab-dark', { fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await wait(400);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  ok(wide <= 0, `390 px: nothing wider than the window (${wide} px over)`);
  await shot('sync-tab-390-dark', { fullPage: true });
  await api('/api/settings', { method: 'PATCH', body: { theme: 'light' } });
  await page.reload();
  await page.waitForSelector(row('lichess', 'DrNykterstein'));
  await wait(500);
  await shot('sync-tab-390', { fullPage: true });
  await api('/api/settings', { method: 'PATCH', body: { theme: 'system' } });

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
