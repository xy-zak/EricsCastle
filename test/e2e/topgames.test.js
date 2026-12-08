// The explorer's top games as Other games' second kind of search (M6 Step 2b), against the fake explorer and fake
// Lichess (fakesites.js). Run by run.js on a server with an EMPTY data folder that asks the fakes; or:
// node topgames.test.js <baseURL> <fakeSitesURL> (the app started with ERICSCASTLE_LICHESS_URL=<fakeSitesURL>lichess
// and ERICSCASTLE_EXPLORER_URL=<fakeSitesURL>explorer).
// A Book tab top game opens Other games in top mode, previewed; + Add this game puts it in the library; a masters
// search from the form after 1.e4; Lichess signed out (the sign-in line, Search off), then signed in (Top and Recent
// labels, the slow hint gone); and a reload of a #/explorer/top/… address doesn't search again. Screenshots go to
// ./shots/ (light and dark, desktop and 390 px).
const { ok, done, still, until, frames, launch, watch, api: pageApi, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
const OUT = __dirname + '/shots/';  // gitignored
if (!FAKE) {
  console.error('Usage: node topgames.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}

const E4_FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const FINAL = ['done', 'error', 'cancelled'];

(async () => {
  const { browser, page } = await launch({ viewport: { width: 1280, height: 900 } });
  const errors = watch(page, {});
  const shot = (name, opts = {}) => snap(page, OUT + name + '.png', opts);
  const api = (path, opt) => pageApi(page, path, opt);
  const text = (sel) => page.textContent(sel).catch(() => '');
  const rows = () => page.$$eval('[data-srows] tr', (trs) => trs.length);
  const state = async () => (await api('/api/search?offset=0')).body?.search;
  const toast = () => page.locator('.toast .toast-t').textContent();
  // Search, then wait for the search to end and its rows to be in
  async function search() {
    const before = (await state())?.id || 0;
    await page.click('[data-sgo-pos]');
    const st = await until(async () => { const s = await state(); return s && s.id > before && FINAL.includes(s.state) ? s : null; }, 30000);
    await until(async () => (await rows()) === (st?.matched || 0), 5000);
    await frames(page);
    return st || {};
  }

  // ── the Book tab: a masters top game opens Other games, in top mode, previewed ──
  await page.goto(BASE + '#/analyse');
  await page.waitForSelector('[data-tab="book"]');
  await page.click('[data-tab="book"]');
  await page.waitForSelector('.an-bk-games a.an-bk-game');
  const bookHref = await page.getAttribute('.an-bk-games a.an-bk-game', 'href');
  ok(/^#\/explorer\/top\/masters\//.test(bookHref), 'a masters top game links to Other games: ' + bookHref);
  await page.click('.an-bk-games a.an-bk-game');
  await page.waitForSelector('[data-panel-position]:not([hidden])');
  ok(await page.getAttribute('[data-tab-btn="position"]', 'aria-selected') === 'true', 'Other games opened on the position tab');
  ok(await page.getAttribute('[data-src="masters"]', 'aria-pressed') === 'true', 'with the masters source');
  ok(page.url().endsWith('#/explorer'), 'the address is #/explorer at once: ' + page.url());
  await page.waitForSelector('[data-spre] [data-pre-body] .movelist');
  ok(/Carlsen/.test(await text('.sy-pre-who')), 'the game is previewed: ' + (await text('.sy-pre-who')).trim());
  ok(!!(await page.$('[data-srows] tr.cur')), 'its row is marked');

  // ── + Add this game puts it in the library ──
  const before = (await api('/api/library?limit=1')).body.total;
  await page.click('[data-pre-add]');
  await until(async () => /game added/.test(await toast()), 10000);
  ok((await api('/api/library?limit=1')).body.total === before + 1, 'the previewed game is in the library');
  await page.goto(BASE + '#/library');
  await page.waitForSelector('.lib-table tbody tr');
  ok(/Carlsen/.test(await text('.lib-table')), 'the Library shows it');

  // ── the form directly: masters, the position after 1.e4, with results ──
  await page.goto(BASE + '#/explorer');
  await page.waitForSelector('[data-sform]');
  await page.click('[data-tab-btn="position"]');
  await page.click('[data-src="masters"]');
  await page.fill('[data-sform] input[name=fen]', E4_FEN);
  await page.dispatchEvent('[data-sform] input[name=fen]', 'change');
  await until(async () => /King's Pawn/.test(await text('[data-posname]')), 5000);
  const st = await search();
  ok(st.matched > 0 && (await rows()) > 0, 'masters after 1.e4 found games: ' + st.matched);
  ok((await text('[data-srows]')).includes('Firouzja'), 'the explorer\'s game is in the table');

  // ── Lichess signed out: the sign-in line, Search off ──
  await page.click('[data-src="lichess"]');
  await until(async () => page.isVisible('[data-top-signin]'), 5000);
  ok(/Sign in to Lichess/.test(await text('[data-top-signin]')), 'Lichess signed out: the sign-in line');
  ok(await page.isDisabled('[data-sgo-pos]'), 'and Search is off');

  // ── sign in through the fake (in Settings), then back for Lichess top games: Top and Recent, and no slow hint ──
  await page.click('[data-top-signin] a[href="#/settings/lichess"]');
  await page.waitForSelector('[data-signin-go]');
  await page.click('[data-signin-go]');
  await until(async () => /Signed in to Lichess as Z_sl\./.test(await toast()), 15000);
  await until(async () => page.url().endsWith('#/settings/lichess'), 5000);
  await page.goto(BASE + '#/explorer');
  await page.waitForSelector('[data-sform]');
  await page.click('[data-tab-btn="position"]');
  await page.click('[data-src="lichess"]');
  await until(async () => page.isVisible('[data-top-signin]') === false, 5000);
  ok(await page.isDisabled('[data-sgo-pos]') === false, 'signed in: Search is on');
  ok(await page.isHidden('[data-slow-pos]'), 'the slow hint is gone when signed in');
  const li = await search();
  ok(li.matched > 0 && (await rows()) > 0, 'Lichess top games found: ' + li.matched);
  const lists = await page.$$eval('[data-srows] .sy-list', (els) => els.map((e) => e.textContent.trim()));
  ok(lists.includes('Top') && lists.includes('Recent'), 'the rows say Top and Recent: ' + lists.join(', '));
  await still(page);
  await shot('topgames-lichess-light');

  // dark, and 390 px wide
  await page.emulateMedia({ colorScheme: 'dark' });
  await still(page);
  await shot('topgames-lichess-dark');
  await page.setViewportSize({ width: 390, height: 844 });
  await still(page);
  await shot('topgames-lichess-390');
  await page.emulateMedia({ colorScheme: 'light' });
  await still(page);
  await shot('topgames-lichess-390-light');
  await page.setViewportSize({ width: 1280, height: 900 });

  // ── #/explorer/top/… searches once; a reload doesn't search again ──
  const posts = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/api/search')) posts.push(r.url()); });
  await page.goto(BASE + '#/explorer/top/masters/' + encodeURIComponent(E4_FEN) + '/Mn34Op56');
  await page.waitForSelector('[data-spre] [data-pre-body] .movelist');
  ok(/Firouzja/.test(await text('.sy-pre-who')), 'the ref game is previewed from the address');
  posts.length = 0;
  await page.reload();
  await page.waitForSelector('[data-sform]');
  await page.waitForTimeout(800);
  ok(posts.length === 0, 'a reload of the address searched again ' + posts.length + ' times, want none');

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
