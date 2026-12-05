// The Explorer's Lichess sign-in, against the fake Lichess (fakesites.js): Run by run.js on a server with an EMPTY
// data folder that asks the fake; or: node signin.test.js <baseURL> <fakeSitesURL> (the app started with
// ERICSCASTLE_LICHESS_URL=<fakeSitesURL>lichess).
// The signed-out card; Sign in → the fake's consent → back on the Explorer signed in (the toast, the address reset,
// the account in Live sync and in Your names); Sign out; a denied consent. Screenshots go to ./shots/.
const { ok, done, until, still, launch, watch, api: pageApi, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
const OUT = __dirname + '/shots/'; // gitignored
if (!FAKE) {
  console.error('Usage: node signin.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}

(async () => {
  const { browser, page } = await launch();
  const errors = watch(page);
  const api = (path, opt) => pageApi(page, path, opt);
  const toast = () => page.locator('.toast .toast-t').textContent().catch(() => '');
  const card = () => page.textContent('[data-signin]');
  const shot = (name) => snap(page, OUT + name + '.png', { fullPage: true });

  await page.goto(BASE + '#/explorer');
  await page.waitForSelector('[data-signin] .sy-card');
  ok(/Signing in to Lichess brings/.test(await card()) && await page.isVisible('[data-signin-go]') &&
    !(await page.getAttribute('[data-signin-go]', 'aria-disabled')), 'signed out: the card and a ready Sign in button');
  await still(page);
  await shot('signin-out');

  // ── Sign in: the fake approves at once and sends the browser back with a code ──
  await page.click('[data-signin-go]');
  await until(async () => /Signed in to Lichess as Z_sl\./.test(await toast()), 15000);
  ok(/Signed in to Lichess as Z_sl\./.test(await toast()), 'signed in: the toast says who');
  await until(async () => page.url().endsWith('#/explorer'), 5000);
  ok(page.url().endsWith('#/explorer'), 'the address is #/explorer again, so a reload says nothing: ' + page.url());
  await page.waitForSelector('[data-signin-out]');
  const text = await card();
  ok(/Signed in as/.test(text) && /Z_sl/.test(text) && /Valid until/.test(text), 'the card: signed in as Z_sl, valid until a date');
  ok(await page.getAttribute('[data-signin] a', 'href') === 'https://lichess.org/@/Z_sl', 'the name links to the Lichess profile');
  ok(await page.getAttribute('[data-signin] a', 'rel') === 'noopener noreferrer' && await page.getAttribute('[data-signin] a', 'target') === '_blank', 'it opens in a new tab, without the opener');
  await page.waitForSelector('li[data-key="lichess/z_sl"]');
  ok(!!(await page.$('li[data-key="lichess/z_sl"]')), 'the account joined Live sync');
  ok(((await api('/api/settings')).body.names || []).includes('Z_sl'), 'and its name joined Your names');
  const acct = (await api('/api/lichess/account')).body;
  ok(acct.signedIn && acct.username === 'Z_sl' && acct.invalid !== true && !JSON.stringify(acct).includes('lip_fake_token'), 'the account route: signed in, and never the token');
  await still(page);
  await shot('signin-in');

  // ── Sign out ──
  await page.click('[data-signin-out]');
  await page.waitForSelector('[data-signin-go]');
  ok(/Signing in to Lichess brings/.test(await card()), 'signed out: the card is back');
  ok(!(await api('/api/lichess/account')).body.signedIn, 'the account route says signed out');
  ok(!!(await page.$('li[data-key="lichess/z_sl"]')), 'the account stays in Live sync (only the sign-in goes)');
  await still(page);
  await shot('signin-out-again');

  // ── a denied consent ──
  await fetch(FAKE + '_fake/oauth-deny');
  await page.click('[data-signin-go]');
  await until(async () => /Sign-in cancelled on Lichess\./.test(await toast()), 15000);
  ok(/Sign-in cancelled on Lichess\./.test(await toast()), 'denied: the toast says so');
  await until(async () => page.url().endsWith('#/explorer'), 5000);
  ok(page.url().endsWith('#/explorer') && /Signing in to Lichess brings/.test(await card()), 'denied: back on the Explorer, signed out');
  await still(page);
  await shot('signin-denied');

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
