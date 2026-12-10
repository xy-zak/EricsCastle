// Finding studies (step 9) against the fake Lichess (fakesites.js): the catalogue below the shelf (rows with their level,
// "not downloaded yet" and a Get button; the filters; the box that hides it; getting one makes it a local study), a
// study's source on its page (fetched, changed on Lichess, Fetch again keeping what was edited), a Lichess player's
// studies in Add from Lichess (the list, + Add, a name nobody has), "Your studies" once signed in (private ones too),
// the sentence for a sign-in without study:read, and the German words. Run by run.js on a server with an EMPTY data
// folder that asks the fakes; or: node studyfind.test.js <baseURL> <fakeSitesURL>. Screenshots go to ./shots/.
const { ok, done, until, still, frames, launch, watch, api: pageApi, request, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
const OUT = __dirname + '/shots/';  // gitignored
if (!FAKE) {
  console.error('Usage: node studyfind.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}

(async () => {
  const { browser, page } = await launch();
  // refusals asked for below: a name Lichess has no player of (404), fetching an imported study again (400)
  const refusalAsked = (url) => /\/api\/studies\/lichess\/by\/Nobodyhere|\/api\/studies\/st-im-[0-9a-f]+\/refresh/.test(url);
  const errors = watch(page, {
    expected: (status, url) => (status === 404 || status === 400) && refusalAsked(url),
    ignoreConsole: (text, url) => /Failed to load resource/.test(text) && refusalAsked(url),
  });
  const shot = (name, opts = {}) => snap(page, OUT + name + '.png', opts);
  const api = (path, opt) => pageApi(page, path, opt);
  const fake = (path, body) => request(FAKE, path, { method: 'POST', body: body || {} });
  const log = async () => (await request(FAKE, '_fake/log')).body || [];
  const catRows = () => page.locator('[data-catalogue] tbody tr').count();
  const localRows = () => page.locator('.st-shelf tbody tr').count();
  const toastText = () => page.locator('.toast .toast-t').textContent();
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  const shelf = async (qs = '') => {
    await page.goto(BASE + '#/study' + (qs ? '/' + qs : ''));
    await page.reload();
    await page.waitForSelector('.view-study .st-shelf [data-count]:not(:empty), .view-study .st-empty');
    await still(page);
  };
  const pick = async (sel, text) => {
    await page.click(sel);
    await page.locator('#menu .mi', { hasText: new RegExp('^' + text + '$') }).first().click();
    await frames(page);
  };
  const row = (id) => page.locator(`[data-catalogue] tbody tr[data-entry="${id}"]`);

  // ── the catalogue, on an empty shelf ──
  await shelf();
  const all = (await api('/api/studies')).body.studies;
  const entries = all.filter((s) => !s.local);
  ok(all.length === entries.length && entries.length >= 20 && entries.length <= 50, `the list holds the catalogue's ${entries.length} entries, none local`);
  ok(entries.every((e) => e.catalogue && e.source.kind === 'catalogue' && e.source.study && e.level && e.id === 'st-li-' + e.source.study && e.chapters === 0), 'each with its slug, level, Lichess id and the id it will have');
  ok(await page.locator('[data-catalogue]').isVisible() && await page.textContent('[data-catalogue] h2') === 'Catalogue', 'the catalogue section is below the empty shelf');
  ok(await catRows() === entries.length && await localRows() === 0, 'a row for each entry, and none in the shelf\'s own table');
  const count = (await page.textContent('[data-cat-count]')).trim();
  ok(count === `${entries.length} studies not fetched yet`, 'the catalogue says how many are not fetched yet: ' + count);
  const pin = row('practice-the-pin');
  ok((await pin.textContent()).includes('Lichess Practice: The Pin') && (await pin.textContent()).includes('not downloaded yet'), 'a row says it is not downloaded yet');
  ok((await pin.locator('.c-level').textContent()).trim() === 'Beginner' && (await pin.locator('.c-author').textContent()).trim() === 'arex' && (await pin.locator('.c-topics').textContent()).trim() === 'Tactics', 'with its level, author and topic');
  ok(await pin.locator('[data-get]').isEnabled() && (await pin.locator('[data-get]').textContent()) === '+ Get', 'and one button to get it');
  ok(await pin.locator('.st-cat-open').getAttribute('href') === 'https://lichess.org/study/9ogFv8Ac' && await pin.locator('.st-cat-open').getAttribute('target') === '_blank', 'a link to the study on lichess.org');
  ok(await noOverflow(), 'no sideways scroll');
  await shot('study-catalogue', { fullPage: true });

  // ── the filters reach it; a box hides it ──
  const german = entries.filter((e) => e.language === 'de').length;
  ok(german >= 3, `${german} German entries`);
  await pick('[data-filter="language"]', 'German');
  ok(await catRows() === german && (await page.textContent('[data-cat-count]')).includes(`${german} of ${entries.length}`), 'the language filter narrows it: ' + await page.textContent('[data-cat-count]'));
  await page.click('[data-clear]');
  await page.fill('[data-q]', 'opposition');
  await until(async () => await catRows() >= 1 && await catRows() < entries.length);
  ok((await page.locator('[data-catalogue] tbody tr .st-title-txt').allTextContents()).some((x) => /Opposition/.test(x)), 'the search finds titles and descriptions in it');
  await page.click('[data-clear]');
  await pick('[data-filter="source"]', 'Catalogue');
  ok(await catRows() === entries.length && await page.evaluate(() => location.hash) === '#/study/source=catalogue', 'source Catalogue: the entries alone (address ' + await page.evaluate(() => location.hash) + ')');
  await page.click('[data-clear]');
  await page.click('[data-cat-toggle]');
  ok(await page.locator('[data-catalogue]').isHidden(), 'the box hides the catalogue');
  await shelf();
  ok(await page.locator('[data-catalogue]').isHidden() && !(await page.isChecked('[data-cat-toggle]')), 'and it stays hidden after a reload');
  await page.click('[data-cat-toggle]');
  ok(await page.locator('[data-catalogue]').isVisible() && await catRows() === entries.length, 'shown again');

  // ── getting one: the row becomes the local study ──
  await row('practice-the-pin').locator('[data-get]').click();
  await page.waitForSelector('.st-shelf tbody tr[data-id="st-li-9ogFv8Ac"]');
  ok(await localRows() === 1 && await catRows() === entries.length - 1 && await row('practice-the-pin').count() === 0, 'it is a study on the shelf now, and gone from the catalogue');
  ok((await toastText()).includes('Lichess Practice: The Pin') && (await toastText()).includes('added'), 'a toast says so: ' + await toastText());
  const got = (await api('/api/studies/st-li-9ogFv8Ac')).body;
  ok(got.source.kind === 'catalogue' && got.source.catalogue === 'practice-the-pin' && got.source.study === '9ogFv8Ac' && got.source.fetched && got.source.modified, 'its source: catalogue, the slug, the Lichess id, fetched, modified');
  ok(got.title === 'Lichess Practice: The Pin' && got.author === 'arex' && got.language === 'en' && got.topics.join() === 'tactics' && got.chapters.length === 2, 'its metadata is the entry\'s: ' + JSON.stringify([got.title, got.author, got.language, got.topics]));
  ok((await page.textContent('.st-shelf tbody tr[data-id="st-li-9ogFv8Ac"] .c-src')).trim() === 'Catalogue', 'the source column says Catalogue');
  ok(await page.getAttribute('.st-shelf tbody tr[data-id="st-li-9ogFv8Ac"] .c-src a', 'href') === 'https://lichess.org/study/9ogFv8Ac', 'and links to the study');
  const asked = (await log()).filter((r) => r.path === '/api/study/9ogFv8Ac.pgn');
  ok(asked.length === 1 && asked[0].method === 'GET' && !asked[0].auth, 'Lichess was asked once, without a token (signed out)');
  ok(!asked[0].ua.includes('Z_sl') && /EricsCastle/.test(asked[0].ua), 'with the app\'s own User-Agent: ' + asked[0].ua);

  // ── a study's page: fetched, changed on Lichess, Fetch again ──
  await api('/api/studies/st-li-9ogFv8Ac', { method: 'PATCH', body: { title: 'My pin notes', language: 'de', topics: ['tactics', 'endgame'] } });
  await api('/api/studies/st-li-9ogFv8Ac/place', { method: 'PUT', body: { chapter: 2, path: '' } });
  await page.goto(BASE + '#/study/st-li-9ogFv8Ac');
  await page.waitForSelector('.st-chapters');
  await page.waitForSelector('[data-src] .st-src-n:not(:empty)');
  const meta = await page.textContent('[data-about]');
  ok(/Fetched/.test(meta) && /Catalogue/.test(meta), 'the page says when it was fetched and that it is from the catalogue');
  ok((await page.textContent('[data-src] .st-src-n')).includes('Nothing has changed on Lichess'), 'unchanged: ' + await page.textContent('[data-src] .st-src-n'));
  ok(await page.locator('[data-src] [data-changed]').count() === 0 && await page.locator('[data-refresh]').isEnabled(), 'no changed note, and Fetch again is there');
  const head = (await log()).filter((r) => r.method === 'HEAD' && r.path === '/api/study/9ogFv8Ac.pgn');
  ok(head.length >= 1, 'the check was a HEAD to Lichess');
  await fake('_fake/lichess/study', { id: '9ogFv8Ac' });  // it changes on Lichess: a new Last-Modified and a third chapter
  await page.reload();
  await page.waitForSelector('[data-src] [data-changed]');
  ok((await page.textContent('[data-src] [data-changed]')).includes('has changed on Lichess since you fetched it'), 'changed: ' + await page.textContent('[data-src] [data-changed]'));
  await shot('study-changed', { fullPage: true });
  await page.click('[data-refresh]');
  await page.waitForFunction(() => document.querySelectorAll('.st-chapters tbody tr').length === 3);
  ok((await toastText()).includes('fetched again') && (await toastText()).includes('changed'), 'Fetch again: ' + await toastText());
  await page.waitForSelector('[data-src] .st-src-n:not(:empty)');
  ok(await page.locator('[data-src] [data-changed]').count() === 0 && (await page.textContent('[data-src] .st-src-n')).includes('Nothing has changed'), 'the note is back to unchanged');
  const after = (await api('/api/studies/st-li-9ogFv8Ac')).body;
  ok(after.title === 'My pin notes' && after.language === 'de' && after.topics.join() === 'tactics,endgame' && after.chapters.length === 3 && after.place?.chapter === 2, 'what he edited stays (title, language, topics, place); the chapters are new: ' + JSON.stringify([after.title, after.language, after.chapters.length, after.place?.chapter]));
  ok((await page.textContent('h1')) === 'My pin notes', 'the page shows his title');
  await page.click('[data-refresh]');
  await until(async () => /nothing had changed/.test(await toastText().catch(() => '')));
  ok(true, 'Fetch again with nothing new says so: ' + await toastText());
  // a study from a file has none of this
  await api('/api/studies/import', { method: 'POST', body: { pgn: '[Event "Own"]\n\n1. e4 e5 *\n', name: 'own.pgn' } });
  const own = (await api('/api/studies')).body.studies.find((s) => s.title === 'Own');
  await page.goto(BASE + '#/study/' + own.id);
  await page.waitForSelector('.st-chapters');
  ok(await page.locator('[data-src]').count() === 0, 'an imported study has no source box');
  ok((await api('/api/studies/' + own.id + '/refresh', { method: 'POST' })).status === 400, 'and refusing to be fetched again is a 400');
  await api('/api/studies/' + own.id, { method: 'DELETE' });

  // ── Add from Lichess: a player's studies ──
  await shelf();
  await page.click('[data-lichess]');
  await page.waitForSelector('dialog[open] #st-by-name');
  ok(await page.locator('dialog[open] [data-your]').count() === 0 && await page.locator('dialog[open] [data-signin-again]').count() === 0, 'signed out: no "Your studies", and no word about signing in');
  await page.fill('dialog[open] #st-by-name', 'Tactician');
  await page.keyboard.press('Enter');
  await page.waitForSelector('dialog[open] .st-by-i');
  const names = await page.locator('dialog[open] .st-by-i .st-by-n').allTextContents();
  ok(names.join('|') === 'Fake Study|Tactics by Tactician', 'the player\'s studies are listed: ' + names.join('|'));
  ok((await page.textContent('dialog[open] .st-by-i')).includes('Opening') && /2026/.test(await page.textContent('dialog[open] .st-by-i')), 'each with its date and topics');
  await shot('study-by-player');
  await page.locator('dialog[open] .st-by-i[data-study="FkTact02"] .st-by-add').click();
  await page.waitForSelector('dialog[open] .st-by-i[data-study="FkTact02"][data-local]');
  ok((await page.textContent('dialog[open] .st-by-i[data-study="FkTact02"] .st-by-a')).includes('On your shelf'), 'an added study says it is on the shelf');
  ok(await localRows() === 2, 'the shelf behind the dialog has it');
  const added = (await api('/api/studies/st-li-FkTact02')).body;
  ok(added.source.kind === 'lichess' && added.source.study === 'FkTact02', 'added as a Lichess study (by its id), not a catalogue one');
  await page.fill('dialog[open] #st-by-name', 'Tactician');
  await page.keyboard.press('Enter');
  await page.waitForSelector('dialog[open] .st-by-i[data-local]');
  ok(await page.locator('dialog[open] .st-by-i[data-local]').count() === 1 && await page.locator('dialog[open] .st-by-i .st-by-add').count() === 1, 'listed again: the one on the shelf says so, the other can still be added');
  await page.fill('dialog[open] #st-by-name', 'Nobodyhere');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /no player called Nobodyhere/.test(document.querySelector('dialog[open] .st-by [role=alert]')?.textContent || ''));
  ok(true, 'a name nobody has: ' + await page.textContent('dialog[open] .st-by [role=alert]'));
  await page.fill('dialog[open] #st-by-name', 'Z_sl');
  await page.keyboard.press('Enter');
  await page.waitForSelector('dialog[open] .st-by-i');
  ok((await page.locator('dialog[open] .st-by-i .st-by-n').allTextContents()).join('|') === 'My own opening notes', 'signed out only the public studies are listed (the private one is Lichess\'s to hide)');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });

  // ── a sign-in made before study:read: one sentence, with the way to sign in again ──
  await page.goto(BASE + '#/settings/lichess');
  await page.waitForSelector('[data-signin-go]');
  await page.click('[data-signin-go]');
  await until(async () => /Signed in to Lichess as Z_sl/.test(await toastText().catch(() => '')), 15000);
  ok((await api('/api/lichess/account')).body.scopes.includes('study:read'), 'the sign-in asks for study:read: the account has it');
  await shelf();
  await page.route('**/api/lichess/account', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, scopes: (body.scopes || []).filter((s) => s !== 'study:read') } });
  });
  await page.click('[data-lichess]');
  await page.waitForSelector('dialog[open] [data-signin-again]');
  const again = await page.textContent('dialog[open] [data-signin-again]');
  ok(/Sign in with Lichess again to let Eric's Castle read your private studies/.test(again), 'the sentence: ' + again.trim());
  ok(await page.getAttribute('dialog[open] [data-signin-again] a', 'href') === '#/settings/lichess' && await page.locator('dialog[open] [data-your-go]').count() === 0, 'with a link to the sign-in in Settings, and no list');
  await shot('study-sign-in-again');
  await page.click('dialog[open] [data-signin-again] a');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  await page.waitForSelector('[data-signin-out]');
  ok(page.url().endsWith('#/settings/lichess'), 'the link goes to where he signs in');
  await page.unroute('**/api/lichess/account');

  // ── Your studies: the signed-in account's, the private ones too ──
  await shelf();
  await page.click('[data-lichess]');
  await page.waitForSelector('dialog[open] [data-your-go]');
  ok((await page.textContent('dialog[open] [data-your]')).includes('Z_sl') && await page.locator('dialog[open] [data-signin-again]').count() === 0, 'signed in with study:read: Your studies, no sentence');
  await page.click('dialog[open] [data-your-go]');
  await page.waitForSelector('dialog[open] [data-your] .st-by-i');
  const mine = await page.locator('dialog[open] [data-your] .st-by-i .st-by-n').allTextContents();
  ok(mine.join('|') === 'My own opening notes|My private repertoire', 'the list has the private study too: ' + mine.join('|'));
  await page.locator('dialog[open] [data-your] .st-by-i[data-study="FkPriv01"] .st-by-add').click();
  await page.waitForSelector('dialog[open] [data-your] .st-by-i[data-study="FkPriv01"][data-local]');
  const priv = (await api('/api/studies/st-li-FkPriv01')).body;
  ok(priv.title === 'Generic FkPriv01' && priv.source.kind === 'lichess', 'a private study can be added: the token went with the request');
  const reqs = await log();
  const tokenSent = (p) => reqs.filter((r) => r.path === p).map((r) => r.auth);
  ok(tokenSent('/api/study/by/Z_sl').includes(true) && tokenSent('/api/study/FkPriv01.pgn').join() === 'true', 'the fake saw the token on the list and on the private study');
  ok(tokenSent('/api/study/by/Tactician').includes(false) && tokenSent('/api/study/9ogFv8Ac.pgn').every((a) => a === false), 'and none before the sign-in');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  await api('/api/studies/st-li-FkPriv01', { method: 'DELETE' });

  // ── phone width ──
  await page.setViewportSize({ width: 390, height: 800 });
  await shelf();
  await page.waitForSelector('[data-catalogue] tbody tr');
  ok(await noOverflow(), 'phone width: no sideways scroll with the catalogue');
  const card = await page.evaluate(() => { const tr = document.querySelector('[data-catalogue] tbody tr'); const r = tr.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && getComputedStyle(tr).display === 'grid'; });
  ok(card, 'a catalogue entry is a small card');
  await shot('study-catalogue-390');
  await page.click('[data-lichess]');
  await page.waitForSelector('dialog[open] #st-by-name');
  ok(await noOverflow() && await page.evaluate(() => { const d = document.querySelector('dialog[open]').getBoundingClientRect(); return d.left >= 0 && d.right <= innerWidth; }), 'phone width: the Add from Lichess dialog fits');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  await page.setViewportSize({ width: 1280, height: 820 });

  // ── German ──
  await page.goto(BASE + '#/settings');
  await page.waitForSelector('#set-lang');
  const reloaded = page.waitForEvent('load');
  await page.click('#set-lang');
  await page.locator('#menu .mi', { hasText: 'Deutsch' }).click();
  await reloaded;
  await page.waitForSelector('#set-lang');
  await shelf();
  ok(await page.textContent('[data-catalogue] h2') === 'Katalog', 'the catalogue in German: ' + await page.textContent('[data-catalogue] h2'));
  ok(/Studien noch nicht geholt/.test(await page.textContent('[data-cat-count]')), 'its count: ' + await page.textContent('[data-cat-count]'));
  const anRow = await page.locator('[data-catalogue] tbody tr').first();
  ok((await anRow.textContent()).includes('noch nicht heruntergeladen') && (await anRow.locator('[data-get]').textContent()) === '+ Holen', 'a row in German: ' + (await anRow.locator('.c-level').textContent()));
  const cols = await page.$$eval('[data-catalogue] thead th:not(.c-act)', (h) => h.map((x) => x.textContent.trim()).filter(Boolean));
  ok(cols.join() === 'Titel,Autor,Sprache,Themen,Stufe', 'the columns in German: ' + cols.join());
  await page.goto(BASE + '#/study/st-li-9ogFv8Ac');
  await page.waitForSelector('[data-src] .st-src-n:not(:empty)');
  ok((await page.textContent('[data-src] .st-src-n')).includes('Auf Lichess hat sich nichts geändert') && (await page.textContent('[data-refresh]')) === 'Noch einmal holen', 'the source box in German: ' + await page.textContent('[data-src]'));
  await page.goto(BASE + '#/study');
  await page.waitForSelector('[data-lichess]');
  await page.click('[data-lichess]');
  await page.waitForSelector('dialog[open] #st-by-name');
  ok((await page.textContent('dialog[open] [data-by] h3')) === 'Studien eines Lichess-Spielers' && (await page.textContent('dialog[open] [data-your] h3')) === 'Deine Studien', 'the dialog\'s sections in German');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  await page.goto(BASE + '#/settings');
  await page.waitForSelector('#set-lang');
  const back = page.waitForEvent('load');
  await page.click('#set-lang');
  await page.locator('#menu .mi', { hasText: 'English' }).click();
  await back;
  await page.waitForSelector('#set-lang');

  ok(errors.length === 0, 'no console errors or failed requests' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
