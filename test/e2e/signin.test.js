// The Lichess sign-in in Settings, against the fake Lichess (fakesites.js): Run by run.js on a server with an EMPTY
// data folder that asks the fake; or: node signin.test.js <baseURL> <fakeSitesURL> (the app started with
// ERICSCASTLE_LICHESS_URL=<fakeSitesURL>lichess).
// The signed-out row; Sign in → the fake's consent → back on Settings' Lichess section signed in (the toast, the
// address reset to #/settings/lichess, the account in Live sync and in Your names); Sign out (asks first); a denied
// consent; an old #/explorer/signin/… address forwarded here. Screenshots go to ./shots/.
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
  const note = () => page.textContent('[data-signin-note]');
  const shot = (name) => snap(page, OUT + name + '.png', { fullPage: true });

  // #/settings/lichess: the Lichess section, scrolled to
  await page.goto(BASE + '#/settings/lichess');
  await page.waitForSelector('[data-signin] .do');
  await until(async () => {
    const at = await page.evaluate(() => Math.round(document.getElementById('set-lichess').getBoundingClientRect().top - document.getElementById('top').offsetHeight));
    return at >= -2 && at < 160;
  }, 5000);
  ok(/Signing in to Lichess brings/.test(await note()) && await page.isVisible('[data-signin-go]') &&
    !(await page.getAttribute('[data-signin-go]', 'aria-disabled')), 'signed out: the row says what signing in brings, with a ready Sign in button');
  await still(page);
  await shot('signin-out');

  // ── Sign in: the fake approves at once and sends the browser back with a code ──
  await page.click('[data-signin-go]');
  await until(async () => /Signed in to Lichess as Z_sl\./.test(await toast()), 15000);
  ok(/Signed in to Lichess as Z_sl\./.test(await toast()), 'signed in: the toast says who');
  await until(async () => page.url().endsWith('#/settings/lichess'), 5000);
  ok(page.url().endsWith('#/settings/lichess'), 'the address is #/settings/lichess again, so a reload says nothing: ' + page.url());
  await page.waitForSelector('[data-signin-out]');
  const text = (await card()) + ' ' + (await note());
  ok(/Signed in as/.test(text) && /Z_sl/.test(text) && /Valid until/.test(text), 'the row: signed in as Z_sl, valid until a date: ' + text.replace(/\s+/g, ' ').trim());
  ok(await page.getAttribute('[data-signin] a', 'href') === 'https://lichess.org/@/Z_sl', 'the name links to the Lichess profile');
  ok(await page.getAttribute('[data-signin] a', 'rel') === 'noopener noreferrer' && await page.getAttribute('[data-signin] a', 'target') === '_blank', 'it opens in a new tab, without the opener');
  await page.goto(BASE + '#/explorer');
  await page.waitForSelector('li[data-key="lichess/z_sl"]');
  ok(!!(await page.$('li[data-key="lichess/z_sl"]')), 'the account joined Live sync');
  const rowNote = await page.textContent('li[data-key="lichess/z_sl"] .plr-li-note').catch(() => '');
  ok(/Signed in to Lichess with this account/.test(rowNote) && await page.getAttribute('li[data-key="lichess/z_sl"] .plr-li-note a', 'href') === '#/settings/lichess',
    'its row says which account is signed in, with a link to Settings: ' + rowNote.trim());
  ok(((await api('/api/settings')).body.names || []).includes('Z_sl'), 'and its name joined Your names');
  const acct = (await api('/api/lichess/account')).body;
  ok(acct.signedIn && acct.username === 'Z_sl' && acct.invalid !== true && !JSON.stringify(acct).includes('lip_fake_token'), 'the account route: signed in, and never the token');
  await page.goto(BASE + '#/settings/lichess');
  await page.waitForSelector('[data-signin-out]');
  await still(page);
  await shot('signin-in');

  // ── Sign out: it asks first ──
  await page.click('[data-signin-out]');
  await page.waitForSelector('dialog[open]');
  ok(/Sign out of Lichess\?/.test(await page.textContent('dialog[open]')), 'Sign out asks first: ' + (await page.textContent('dialog[open] h2')));
  await page.click('dialog[open] .ask-row .do.stop');
  await page.waitForSelector('[data-signin-go]');
  ok(/Signing in to Lichess brings/.test(await note()), 'signed out: the row is back');
  ok(!(await api('/api/lichess/account')).body.signedIn, 'the account route says signed out');
  await page.goto(BASE + '#/explorer');
  await page.waitForSelector('li[data-key="lichess/z_sl"]');
  ok(!!(await page.$('li[data-key="lichess/z_sl"]')), 'the account stays in Live sync (only the sign-in goes)');
  await page.goto(BASE + '#/settings/lichess');
  await page.waitForSelector('[data-signin-go]');
  await still(page);
  await shot('signin-out-again');

  // ── a denied consent ──
  await fetch(FAKE + '_fake/oauth-deny');
  await page.click('[data-signin-go]');
  await until(async () => /Sign-in cancelled on Lichess\./.test(await toast()), 15000);
  ok(/Sign-in cancelled on Lichess\./.test(await toast()), 'denied: the toast says so');
  await until(async () => page.url().endsWith('#/settings/lichess'), 5000);
  ok(page.url().endsWith('#/settings/lichess') && /Signing in to Lichess brings/.test(await note()), 'denied: back on Settings, signed out');

  // ── an old #/explorer/signin/… address: forwarded to Settings ──
  await page.goto(BASE + '#/explorer/signin/denied');
  await page.waitForSelector('.view-settings [data-signin]');
  await until(async () => page.url().endsWith('#/settings/lichess'), 5000);
  ok(page.url().endsWith('#/settings/lichess'), 'an old Explorer sign-in address lands on Settings: ' + page.url());

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
