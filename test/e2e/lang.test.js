// Languages: English by default, German picked in Settings (the page reloads in it), every view in German with no
// word missing, the server's sentences and pages in German, dates in German, Settings back to English, and
// screenshots of every view in German (both themes, and 390 px). Or: node lang.test.js <baseURL>
const { chromium } = require('playwright');
const fs = require('fs');
const BASE = process.argv[2] || 'http://localhost:8484/';
const OUT = __dirname + '/shots/';  // gitignored
let fails = 0;
const ok = (c, what) => { console.log((c ? 'ok   ' : 'FAIL ') + what); if (!c) fails++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEWS = ['explorer', 'library', 'analyse', 'play', 'progress', 'guide', 'settings', 'editor'];

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 } });
  const page = await ctx.newPage();
  const errors = [];
  let expect404 = false;
  // the 400 and 404 asked for below are expected; the browser logs each one it gets
  page.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    const at = m.location().url || '';
    if (/Failed to load resource/.test(m.text()) && (at.endsWith('/api/settings') || at.endsWith('/nothing-here'))) return;
    errors.push(m.type() + ': ' + m.text() + ' @ ' + at);
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('response', (r) => { if (r.status() >= 400 && !(expect404 && r.status() === 404) && !r.url().includes('/api/settings')) errors.push(r.status() + ' ' + r.url()); });
  const api = (path, opt = {}) => page.evaluate(async ([path, opt]) => {
    const res = await fetch(path, { method: opt.method || 'GET', headers: opt.body ? { 'Content-Type': 'application/json' } : {}, body: opt.body ? JSON.stringify(opt.body) : undefined });
    return { status: res.status, body: res.status === 204 ? null : await res.json().catch(() => null) };
  }, [path, opt]);
  const lang = () => page.evaluate(() => document.documentElement.lang);
  // a game against a friend with White called you (You, Du): White resigns at once, and the sentences are about you
  const youResign = async (you, asked, head, why) => {
    const st = { white: you, black: 'Eric', opponent: 'friend', start: '', timeControl: null, options: { takebacks: true, autoFlip: false }, moves: [], clocks: [], takebacks: 0, started: '' };
    ok((await api('/api/play/current', { method: 'PUT', body: st })).status === 200, `a game with White called ${you}`);
    await page.goto(BASE + '#/play');
    await page.reload();
    await page.waitForSelector('.pl-game');
    await page.keyboard.press('r');
    await page.waitForSelector('dialog[open]');
    const q = await page.textContent('dialog[open]');
    ok(q.includes(asked), `resigning asks: ${asked}`);
    await page.click('dialog[open] .ask-row button:last-child');
    await page.waitForSelector('.pl-res-h');
    await wait(300);
    const h = await page.textContent('.pl-res-h'), w = await page.textContent('.pl-result');
    ok(h.includes(head) && w.includes(why), `the result: ${head} · ${why} (${h} · ${w.replace(/\s+/g, ' ').trim().slice(0, 80)})`);
  };
  const tabs = () => page.evaluate(() => [...document.querySelectorAll('.tabs .tab')].map((t) => t.textContent.trim()).join(' '));

  // ── English by default ──
  await page.goto(BASE + '#/library');
  await page.waitForSelector('.view-library');
  ok(await lang() === 'en', 'English by default: <html lang="en">');
  ok(await tabs() === 'Explorer Library Analyse Play Progress Guide Settings', 'the tabs in English');
  const info = (await api('/api/info')).body;
  ok(info.languages.map((l) => l.code + ':' + l.name).join(' ') === 'de:Deutsch en:English', 'the info lists Deutsch and English, each in its own name');
  await youResign('You', 'You resign with White, and Eric wins.', 'Eric wins', 'You resigned with White.');
  const pgn = fs.readFileSync(__dirname + '/fixtures/lichess-one.pgn', 'utf8');
  ok((await api('/api/games/import', { method: 'POST', body: { pgn } })).status === 200, 'a game imported for the library');

  // ── German, picked in Settings: the dropdown, and the page reloads ──
  await page.goto(BASE + '#/settings');
  await page.waitForSelector('#set-lang');
  ok((await page.textContent('#set-lang')).includes('English'), 'Settings: the language dropdown shows English');
  await page.keyboard.press('i');
  await page.waitForSelector('#menu .mi');
  const reloaded = page.waitForEvent('load');
  await page.locator('#menu .mi', { hasText: 'Deutsch' }).click();
  await reloaded;
  await page.waitForSelector('#set-lang');
  ok(await lang() === 'de', 'picking Deutsch reloads the page in German: <html lang="de">');
  ok(page.url().endsWith('#/settings'), 'and stays on Settings');
  ok(await tabs() === 'Explorer Bibliothek Analyse Spielen Fortschritt Anleitung Einstellungen', 'the tabs in German');
  ok((await page.textContent('h1')) === 'Einstellungen' && (await page.textContent('#set-lang')).includes('Deutsch'), 'Settings in German, the dropdown on Deutsch');
  ok((await page.title()) === 'Einstellungen · Eric\'s Castle', 'the window title in German');

  // ── every view in German, both themes; a missing word logs an error, which fails the suite ──
  for (const theme of ['light', 'dark']) {
    await api('/api/settings', { method: 'PATCH', body: { theme } });
    for (const v of VIEWS) {
      await page.goto(BASE + '#/' + v);
      await page.reload();
      await page.waitForSelector('.view-' + v);
      await wait(600);
      await page.screenshot({ path: `${OUT}lang-de-${v}-${theme}.png`, fullPage: true });
    }
  }
  await api('/api/settings', { method: 'PATCH', body: { theme: 'system' } });

  // the keys list
  await page.goto(BASE + '#/library');
  await page.reload();
  await page.waitForSelector('.view-library');
  await page.keyboard.press('?');
  await page.waitForSelector('dialog.keys');
  ok((await page.textContent('dialog.keys h2')) === 'Tasten' && (await page.textContent('dialog.keys')).includes('Überall'), 'the keys list in German');
  await page.screenshot({ path: `${OUT}lang-de-keys.png` });
  await page.keyboard.press('Escape');
  await wait(300);

  // a date in German, in Home's summary (drawn once the library has answered)
  await page.goto(BASE + '#/home');
  await page.waitForFunction(() => /Partie/.test(document.querySelector('[data-summary]')?.textContent || ''));
  const summary = await page.textContent('[data-summary]');
  ok(/^\d+ Partien? · neueste: \d{1,2}\. (Jan\.|Feb\.|März|Apr\.|Mai|Juni|Juli|Aug\.|Sept\.|Okt\.|Nov\.|Dez\.) \d{4}/.test(summary), 'the summary in German, with a German date: ' + summary);

  // ── you, in German ──
  await youResign('Du', 'Du gibst mit Weiß auf, und Eric gewinnt.', 'Eric gewinnt', 'Du hast mit Weiß aufgegeben.');

  // ── the server speaks German ──
  const bad = await api('/api/settings', { method: 'PATCH', body: { lang: 'xx' } });
  ok(bad.status === 400 && bad.body.error === 'Für die Sprache xx gibt es keine Wörter.', 'a server error in German: ' + bad.body?.error);
  expect404 = true;
  const res = await page.goto(BASE + 'nothing-here');
  ok(res.status() === 404 && await lang() === 'de', 'the 404 page is in German: <html lang="de">');
  await page.screenshot({ path: `${OUT}lang-de-404.png` });
  expect404 = false;

  // ── 390 px ──
  await page.setViewportSize({ width: 390, height: 844 });
  for (const v of VIEWS) {
    await page.goto(BASE + '#/' + v);
    await page.reload();
    await page.waitForSelector('.view-' + v);
    await wait(500);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(wide <= 0, `390 px, ${v}: nothing wider than the window (${wide} px over)`);
    await page.screenshot({ path: `${OUT}lang-de-${v}-390.png`, fullPage: true });
  }
  // the tabs scroll sideways at 390 px in German: the edge with more beyond it fades, the current tab is in view
  const tabState = () => page.evaluate(() => {
    const t = document.querySelector('.tabs'), r = t.getBoundingClientRect(), c = t.querySelector('[aria-current="page"]').getBoundingClientRect();
    return { start: t.classList.contains('more-start'), end: t.classList.contains('more-end'), shown: c.left >= r.left - 0.5 && c.right <= r.right + 0.5, mask: getComputedStyle(t).maskImage !== 'none', at: [t.scrollLeft, t.scrollWidth - t.clientWidth, c.left, c.right, r.left, r.right].map(Math.round).join(' ') };
  });
  await page.goto(BASE + '#/library');
  await wait(700);
  let ts = await tabState();
  ok(ts.end && !ts.start && ts.mask && ts.shown, 'Bibliothek: the current tab is in view, and the tabs fade at the end');
  await page.goto(BASE + '#/settings');
  await wait(700);
  ts = await tabState();
  ok(ts.start && !ts.end && ts.shown, 'Einstellungen: the tab row scrolled to it, fading at the start: ' + JSON.stringify(ts));
  await page.setViewportSize({ width: 1360, height: 860 });
  await wait(300);  // the resize reaches the tab row's fade on the next frame or so
  ts = await tabState();
  ok(!ts.start && !ts.end && !ts.mask, 'wide: no fade');

  // ── the library's search in the top bar, in German, and only in the library ──
  await page.goto(BASE + '#/library');
  await page.reload();
  await page.waitForSelector('.view-library');
  await wait(600);
  ok((await page.getAttribute('.lib-q input', 'placeholder').catch(() => '')) === 'Partien durchsuchen …', 'the games\' search in German');
  ok((await page.textContent('[data-owners]')).includes('Deine Partien'), 'the tabs in German: Deine Partien');
  await page.goto(BASE + '#/play');
  await wait(500);
  ok(await page.evaluate(() => !document.querySelector('.lib-q')), 'no search outside the library');

  // ── back to English from Settings ──
  await page.goto(BASE + '#/settings');
  await wait(600);
  const back = page.waitForEvent('load');
  await page.click('#set-lang');
  await page.locator('#menu .mi', { hasText: 'English' }).click();
  await back;
  await page.waitForSelector('.view-settings');
  ok(await lang() === 'en' && await tabs() === 'Explorer Library Analyse Play Progress Guide Settings', 'Settings switched back to English');
  ok((await api('/api/settings')).body.lang === 'en', 'and the setting is saved');

  ok(errors.length === 0, 'no console errors or failed requests' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  process.exit(fails ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
