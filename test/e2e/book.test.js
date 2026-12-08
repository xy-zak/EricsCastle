// The Book tab's Lichess explorer (M6 Step 2a), against the fake explorer and fake Lichess (fakesites.js). Run by
// run.js on a server with an EMPTY data folder that asks the fakes; or: node book.test.js <baseURL> <fakeSitesURL>
// (the app started with ERICSCASTLE_LICHESS_URL=<fakeSitesURL>lichess and
// ERICSCASTLE_EXPLORER_URL=<fakeSitesURL>explorer).
// The masters table at the start position; a move's row plays it and the table follows; a hovered row draws an
// arrow; Lichess signed out asks for a sign-in; signing in through the fake brings its statistics; the database
// choice is remembered through a reload. Screenshots go to ./shots/ (light and dark, desktop and 390 px).
const { ok, done, still, until, launch, watch, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
const OUT = __dirname + '/shots/'; // gitignored
if (!FAKE) {
  console.error('Usage: node book.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}

(async () => {
  const { browser, page } = await launch({ viewport: { width: 1280, height: 860 } });
  const errors = watch(page, {
    ignoreFailed: (url, text) => /\/ws$/.test(url) || (url.includes('/api/openings?') && text === 'net::ERR_ABORTED'),
  });
  const shot = (name) => snap(page, OUT + name + '.png', { fullPage: true });
  const text = (sel) => page.textContent(sel).catch(() => '');
  const total = () => text('.an-bk-total .an-bk-gn');
  const asked = [];  // every explorer request's rating bands
  page.on('request', (rq) => { if (rq.url().includes('/api/explorer?')) asked.push(new URL(rq.url()).searchParams.get('ratings')); });
  const arrows = () => page.evaluate(() => document.querySelectorAll('.b-arrows .ar:not(.ar-out)').length);

  // ── the free board, then Book: the masters table at the start position ──
  await page.goto(BASE + '#/analyse');
  await page.waitForSelector('[data-tab="book"]');
  await page.click('[data-tab="book"]');
  await page.waitForSelector('.an-bk-row[data-uci="e2e4"]');
  await until(async () => /starting position/i.test(await text('[data-book-open]')), 3000);
  ok(/The starting position/.test(await text('[data-book-open]')), 'the opening block is the start position');
  ok(await page.getAttribute('[data-db="masters"]', 'aria-pressed') === 'true', 'Masters is the database by default');
  ok((await total()).replace(/\s+/g, ' ').trim() === '1,850', 'the masters table: the start position\'s total, 1,850 games: ' + (await total()).trim());
  ok(/Top games/.test(await text('.an-book')) && !/Recent games/.test(await text('.an-book')), 'masters: top games, no recent games');
  ok(!!(await page.$('.an-bk-bar .an-bk-w')) && !!(await page.$('.an-bk-bar .an-bk-b')), 'the bar has its White and Black parts');
  await still(page);
  await shot('book-masters-light');

  // ── clicking e4 plays it, and the table is the new position's ──
  await page.click('.an-bk-row[data-uci="e2e4"]');
  await page.waitForSelector('.an-bk-row[data-uci="e7e5"]');
  ok((await text('.an-moves [data-ply="1"]')).trim() === 'e4', 'the row played e4 in the move list');
  ok((await total()).replace(/\s+/g, ' ').trim() === '1,460', 'the table followed: 1,460 games after 1.e4: ' + (await total()).trim());
  await until(async () => /King's Pawn/.test(await text('[data-book-open]')), 3000);
  ok(/King's Pawn/.test(await text('[data-book-open]')), 'the opening block followed too');

  // ── hovering a row draws its move as an arrow; leaving puts the cursor's arrows back ──
  await page.hover('.an-bk-row[data-uci="c7c5"]');
  await until(async () => (await arrows()) > 0, 3000);
  ok((await arrows()) > 0, 'hovering a row draws an arrow');
  await page.mouse.move(5, 5);
  await until(async () => (await arrows()) === 0, 3000);
  ok((await arrows()) === 0, 'leaving the row takes it back');

  // ── Lichess, signed out: the quiet line and the sign-in link ──
  await page.click('[data-db="lichess"]');
  await page.waitForSelector('.an-bk-signin');
  ok(/Sign in to Lichess/.test(await text('.an-bk-signin')) && !!(await page.$('.an-bk-signin a[href="#/settings/lichess"]')),
    'Lichess signed out: the sign-in line and its link');
  ok(!!(await page.$('[data-speed][aria-pressed="true"]')) && !!(await page.$('.an-bk-range .rng')), 'its filters are there: speed chips, some on, and the rating bands as a slider');
  await still(page);
  await shot('book-signed-out');

  // ── sign in through the fake (as signin.test.js does), then back to Analyse ──
  await page.click('.an-bk-signin a[href="#/settings/lichess"]');
  await page.waitForSelector('[data-signin-go]');
  await page.click('[data-signin-go]');
  await until(async () => /Signed in to Lichess as Z_sl\./.test(await text('.toast .toast-t')), 15000);
  ok(/Signed in to Lichess as Z_sl\./.test(await text('.toast .toast-t')), 'signed in through the fake');
  await until(async () => page.url().endsWith('#/settings/lichess'), 5000);
  await page.goto(BASE + '#/analyse');
  await page.waitForSelector('.an-bk-row[data-uci="e7e5"]');
  ok(await page.getAttribute('[data-db="lichess"]', 'aria-pressed') === 'true', 'the Lichess choice is still on');
  ok(/Recent games/.test(await text('.an-book')), 'signed in: Lichess\'s table, with recent games');
  ok(!!(await page.$('.an-book a[href^="#/explorer/top/lichess/"]')), 'a Lichess game opens in Other games');
  ok((await total()).replace(/\s+/g, ' ').trim() === '4,380', 'Lichess\'s own numbers (3× masters): ' + (await total()).trim());
  await still(page);
  await shot('book-lichess-light');

  // ── the rating bands: a slider over Lichess's bands, asking once per pick, not per step of a drag ──
  const rng = await page.evaluate(() => {
    const r = document.querySelector('.an-bk-range .rng'), tr = r.querySelector('.rng-track').getBoundingClientRect(), rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    return { narrow: r.classList.contains('narrow'), track: tr.width / rem, read: r.querySelector('.rng-read').textContent, chips: document.querySelectorAll('[data-rating]').length, ply: location.hash };
  });
  ok(!rng.narrow && rng.track >= 10 && rng.chips === 0, `the rating bands are a real slider at 1280 px, not chips (${rng.track.toFixed(1)}rem of track)`);
  ok(rng.read === '1600 – 2500+', `its default: 1600 to 2500+ (${rng.read})`);
  const before = asked.length;
  await page.focus('.an-bk-range .rng-lo');
  await page.keyboard.press('ArrowRight');
  await until(async () => asked.length > before, 3000);
  ok(asked[asked.length - 1] === '1800,2000,2200,2500' && (await page.evaluate(() => localStorage.getItem('ericscastle.analyse.book.ratings'))) === '1800,2000,2200,2500',
    `a step of the lower thumb asks for 1800 up (${asked[asked.length - 1]}) and is remembered`);
  ok(await page.evaluate(() => location.hash) === rng.ply && (await page.evaluate(() => document.querySelector('.an-bk-range .rng-read').textContent)) === '1800 – 2500+', 'the arrow moved the slider, not the game');
  await page.focus('.an-bk-range .rng-lo');
  await page.keyboard.press('ArrowLeft');
  await until(async () => (await page.evaluate(() => localStorage.getItem('ericscastle.analyse.book.ratings'))) === '1600,1800,2000,2200,2500', 3000);
  ok((await page.evaluate(() => document.querySelector('.an-bk-range .rng-read').textContent)) === '1600 – 2500+', 'and back: 1600 up (the answer for it is kept, so nothing is asked again)');

  // ── dark, and 390 px wide ──
  await page.emulateMedia({ colorScheme: 'dark' });
  await still(page);
  await shot('book-lichess-dark');
  await page.setViewportSize({ width: 390, height: 844 });
  await still(page);
  await shot('book-lichess-390');
  await page.emulateMedia({ colorScheme: 'light' });
  await still(page);
  await shot('book-lichess-390-light');
  await page.setViewportSize({ width: 1280, height: 860 });

  // ── the remembered database survives a reload ──
  await page.reload();
  await page.waitForSelector('[data-db="lichess"]');
  ok(await page.getAttribute('[data-db="lichess"]', 'aria-pressed') === 'true', 'after a reload: still Lichess');
  await page.waitForSelector('.an-bk-row[data-uci="e7e5"]');
  ok(true, 'and its table is back (from the cache)');
  // a remembered list with a hole in it reads as the span from its lowest to its highest band
  await page.evaluate(() => localStorage.setItem('ericscastle.analyse.book.ratings', '1000,1800,2500'));
  await page.reload();
  await page.waitForSelector('.an-bk-range .rng');
  const span = await page.evaluate(() => document.querySelector('.an-bk-range .rng-read').textContent);
  ok(span === '1000 – 2500+', `a stored 1000, 1800, 2500 loads as the span 1000 to 2500+ (${span})`);
  await page.waitForSelector('.an-bk-row[data-uci="e7e5"]');
  ok(asked[asked.length - 1] === '1000,1200,1400,1600,1800,2000,2200,2500', `and the explorer is asked for the whole span (${asked[asked.length - 1]})`);

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
