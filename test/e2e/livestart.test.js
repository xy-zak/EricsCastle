// Starting Lichess games from Play (M6 Step 5): the setup sheet's Lichess opponent and its routes (a seek, a
// challenge, an open challenge's link, the AI), the waiting lines, the incoming challenge cards, and a rematch.
// Run by run.js on a server with an EMPTY data folder that asks the fake; or:
// node livestart.test.js <baseURL> <fakeSitesURL>.
const fs = require('fs');
const path = require('path');
const { ok, done, until, launch, watch, api: pageApi, request, wait, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
const OUT = __dirname + '/shots/';
if (!FAKE) {
  console.error('Usage: node livestart.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}

(async () => {
  const { browser, page } = await launch();
  const errors = watch(page);
  const control = (path, body) => request(FAKE, path, { method: 'POST', body });
  const log = async () => (await request(FAKE, '_fake/log')).body || [];
  const pending = async () => (await request(FAKE, '_fake/lichess/pending')).body || {};
  const games = async () => ((await pageApi(page, '/api/lichess/games')).body?.games || []);
  // pending.in / out: challenge views, or bare ids, depending on how much the fake keeps
  const list = (v) => (Array.isArray(v) ? v : v ? [v] : []).map((c) => (typeof c === 'string' ? { id: c } : c));
  const outs = async () => list((await pending()).out);
  const toastText = () => page.locator('.toast .toast-t').last().textContent().catch(() => '');
  const text = (sel) => page.locator(sel).first().innerText();

  // a dropdown (the app's shared menu) and the choice in it
  const pick = async (dd, label) => {
    await page.locator(dd).click();
    await page.locator('#menu .mi', { hasText: label }).first().click();
  };
  const openSetup = async () => {
    await page.goto(BASE + '#/play');
    await page.locator('.pl-form').waitFor({ timeout: 15000 });
  };
  const chooseLichess = async () => {
    if (!/Lichess/.test(await page.locator('#pl-opp').innerText())) await pick('#pl-opp', 'Lichess');
    await page.locator('#pl-li-route').waitFor();
  };
  const finish = async (id) => {
    await control('_fake/lichess/game/finish', { gameId: id });
    await page.locator('.pl-result:not([hidden])').waitFor({ timeout: 20000 });
  };

  // ── sign in through the fake ──
  await page.goto(BASE);
  // the setup sheet's speed bands and the library's vocabulary against Go's (testdata/contract/speeds.json)
  const SPEEDS = JSON.parse(fs.readFileSync(path.join(__dirname, '../../testdata/contract/speeds.json'), 'utf8'));
  const speedBad = await page.evaluate(async (fx) => {
    const { speedOf } = await import('/static/lichessrules.js');
    const { SPEEDS } = await import('/static/words.js');
    const bad = [];
    if (SPEEDS.join(',') !== fx.library.join(',')) bad.push(`words SPEEDS = ${SPEEDS.join(',')}, want ${fx.library.join(',')}`);
    for (const c of fx.cases) {
      const got = speedOf(c.base, c.inc);
      if (got !== c.speed) bad.push(`speedOf(${c.base}, ${c.inc}) = ${got}, want ${c.speed}`);
    }
    return bad;
  }, SPEEDS);
  ok(!speedBad.length, 'the setup agrees with Go\'s speed bands' + (speedBad.length ? ': ' + speedBad.join('; ') : ''));
  const login = await pageApi(page, '/api/lichess/login', { method: 'POST', body: {} });
  ok(login.status === 200 && !!login.body?.url, 'the sign-in starts');
  await page.goto(login.body.url);
  await until(async () => (await pageApi(page, '/api/lichess/account')).body?.signedIn, 15000);
  ok((await pageApi(page, '/api/lichess/account')).body?.username === 'Z_sl', 'signed in through the fake');

  // ── the setup sheet: Lichess, its rows, the times played on lichess.org (blitz in the lobby, bullet), a phone screenshot ──
  await openSetup();
  await chooseLichess();
  ok(await page.locator('#pl-li-route').isVisible(), 'the Lichess rows show');
  ok(!(await page.locator('#pl-l-time').isVisible()), 'the friend/bot time row is gone');
  ok(!(await page.locator('#pl-l-start').isVisible()), 'the start position row is gone');
  await pick('#pl-li-route', 'Seek a game');
  await pick('#pl-li-time', '10+5');

  await page.locator('#pl-li-time').click();
  const blitz = page.locator('#menu .mi', { hasText: '5+3' }).first();
  ok(await blitz.getAttribute('aria-disabled') !== 'true' && /lichess\.org/.test(await blitz.innerText()), 'a blitz time in the lobby is a choice, noted as on lichess.org: ' + (await blitz.innerText()).replace(/\n/g, ' '));
  ok(/lobby.*blitz/.test((await blitz.getAttribute('data-tip')) || ''), 'with why as its tip: ' + (await blitz.getAttribute('data-tip')));
  const bullet = page.locator('#menu .mi', { hasText: '1+0' }).first();
  ok(/bullet/.test((await bullet.getAttribute('data-tip')) || ''), 'bullet\'s tip says why too: ' + (await bullet.getAttribute('data-tip')));
  await blitz.hover();
  ok(await until(async () => /lobby/.test((await page.locator('.tip.on').textContent().catch(() => '')) || ''), 3000), 'the tip shows over the menu');
  await snap(page, OUT + 'livestart-web-tip.png');
  await page.keyboard.press('Escape');
  await pick('#pl-li-time', '5+3');
  const web = page.locator('[data-li-web]');
  ok(await web.isVisible() && (await web.getAttribute('href')) === 'https://lichess.org/#hook', 'a blitz seek turns Start into the lobby on lichess.org');
  ok(/lobby/.test(await page.locator('#pl-li-what').innerText()), 'and the line under the time says why');
  await pick('#pl-li-time', '1+0');
  ok(await web.isVisible(), 'bullet turns Start into a lichess.org link');
  ok((await web.getAttribute('href')) === 'https://lichess.org/#hook', 'the seek link: ' + (await web.getAttribute('href')));
  await pick('#pl-li-route', 'Challenge a player');
  await pick('#pl-li-time', '5+3');
  ok(!(await web.isVisible()) && await page.locator('[data-li-start]').isVisible(), 'a challenge plays blitz here');
  await pick('#pl-li-route', 'Seek a game');
  await pick('#pl-li-time', '10+5');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await wait(400);
  ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, '390 px: no horizontal scroll');
  await snap(page, OUT + 'livestart-390.png');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1280, height: 820 });

  // ── a seek: the waiting line counts, Cancel removes it, then a fake accept opens the game ──
  await page.locator('#pl-li-rated').check();
  await page.locator('[data-li-start]').click();
  ok(await until(async () => /Seeking/.test(await text('.pl-li-wait')), 10000), 'the seek waits: ' + (await text('.pl-li-wait')));
  ok(await until(async () => !!(await pending()).seek, 10000), 'the fake has the seek');
  const t1 = await text('.pl-li-wait');
  await wait(2200);
  ok(t1 !== (await text('.pl-li-wait')), 'the waiting line counts up');
  await page.locator('.pl-li-wait button', { hasText: 'Cancel' }).click();
  ok(await until(async () => !(await pending()).seek, 10000), 'Cancel removes the seek');

  await page.locator('[data-li-start]').click();
  await until(async () => !!(await pending()).seek, 10000);
  await control('_fake/lichess/seek/accept', { gameId: 'seek0001', color: 'white' });
  await page.waitForFunction(() => location.hash === '#/play/lichess/seek0001', null, { timeout: 20000 });
  ok(true, 'an accepted seek opens its game');
  ok(await page.locator('.pl-game').count() === 1, 'on the live board');
  await finish('seek0001');

  // ── a challenge: the waiting line, a decline with its reason, then an accept that opens the game ──
  await openSetup();
  await chooseLichess();
  await pick('#pl-li-route', 'Challenge a player');
  await page.locator('#pl-li-name').fill('Rival');
  await pick('#pl-li-time', '5+3');
  await page.locator('[data-li-start]').click();
  const ch = await until(async () => (await outs())[0], 10000);
  ok(!!ch, 'the challenge is sent');
  ok(await until(async () => /Rival/.test(await text('.pl-li-wait')), 10000), 'the waiting line names the opponent');
  await control('_fake/lichess/challenge/answer', { id: ch.id, answer: 'decline', reason: 'later' });
  ok(await until(async () => /declined/.test(await text('.pl-li-wait')) && /later/.test(await text('.pl-li-wait')), 10000), 'the decline and its reason show: ' + (await text('.pl-li-wait')));

  await page.locator('[data-li-start]').click();
  const ch2 = await until(async () => (await outs()).find((c) => c.id !== ch.id), 10000);
  await control('_fake/lichess/challenge/answer', { id: ch2.id, answer: 'accept' });
  await page.waitForFunction((id) => location.hash === '#/play/lichess/' + id, ch2.id, { timeout: 20000 });
  ok(true, 'an accepted challenge opens its game');
  await finish(ch2.id);

  // ── the AI: the game opens at once, and what the app sent to Lichess ──
  await openSetup();
  await chooseLichess();
  await pick('#pl-li-route', 'Lichess AI');
  await pick('#pl-li-level', '3');
  await pick('#pl-li-time', '10+0');
  await page.locator('[data-li-start]').click();
  // a new game's board: not the challenge's just finished, whose address may still be showing
  await page.waitForFunction((old) => /^#\/play\/lichess\//.test(location.hash) && location.hash !== '#/play/lichess/' + old, ch2.id, { timeout: 20000 });
  const aiId = page.url().split('#/play/lichess/')[1];
  const aiLog = (await log()).filter((r) => /\/api\/challenge\/ai$/.test(r.path)).pop();
  ok(aiLog && String(aiLog.form?.level) === '3', 'the AI level is sent: ' + JSON.stringify(aiLog?.form));
  ok(aiLog && String(aiLog.form?.['clock.limit']) === '600', '10+0 is sent as 600 s');
  const aiGame = (await games()).find((g) => g.id === aiId);
  await finish(aiId);

  // ── a rematch on the result card: the same AI, the other colour ──
  await page.locator('.pl-result [data-act="rematch"]').click();
  const next = await until(async () => (await games()).find((g) => g.id !== aiId && (g.status === 'started' || g.status === 'created')), 20000);
  ok(!!next, 'the rematch starts a new AI game');
  ok(next && next.color !== aiGame.color, `with the other colour (${aiGame.color} → ${next?.color})`);
  if (next) await finish(next.id);

  // ── incoming challenges: the card, Decline, bullet's lichess.org link, Accept ──
  await openSetup();
  await control('_fake/lichess/challenge/incoming', { id: 'in0001', from: { name: 'Rival', rating: 1820 }, limit: 300, increment: 3, rated: false, color: 'white' });
  const card = page.locator('.ch-card', { hasText: 'Rival' }).first();
  await card.waitFor({ timeout: 10000 });
  ok(/1820/.test(await card.innerText()), 'the card names the challenger and their rating');
  ok(/10\+0|5\+0|5\+3|10\+5/.test(await card.innerText()) || /rapid|blitz/i.test(await card.innerText()), 'and the time control: ' + (await card.innerText()).replace(/\n/g, ' · '));
  await card.locator('[data-act="decline"]').click();
  ok(await until(async () => (await log()).some((r) => /\/decline$/.test(r.path)), 10000), 'Decline is sent to Lichess');

  await control('_fake/lichess/challenge/incoming', { id: 'in0002', from: { name: 'Tactician', rating: 1900 }, limit: 60, increment: 0 });
  const bulletCard = page.locator('.ch-card', { hasText: 'Tactician' }).first();
  await bulletCard.waitFor({ timeout: 10000 });
  const webAccept = bulletCard.locator('a', { hasText: 'Accept on lichess.org' });
  ok(await webAccept.count() === 1, 'a bullet challenge offers lichess.org instead');
  ok(/lichess\.org/.test((await webAccept.getAttribute('href')) || ''), 'with its link');
  await bulletCard.locator('[data-act="decline"]').click();

  // a variant (which Lichess calls board-compatible) is for lichess.org too, and Decline says "not this variant"
  await control('_fake/lichess/challenge/incoming', { id: 'in0960', from: { name: 'Fischer', rating: 2000 }, variant: 'chess960', limit: 600, increment: 0 });
  const variantCard = page.locator('.ch-card', { hasText: 'Fischer' }).first();
  await variantCard.waitFor({ timeout: 10000 });
  ok(/Chess960/.test(await variantCard.innerText()), 'a variant challenge names its variant: ' + (await variantCard.innerText()).replace(/\n/g, ' · '));
  ok(await variantCard.locator('[data-act="accept"]').count() === 0 && await variantCard.locator('a', { hasText: 'Accept on lichess.org' }).count() === 1, 'and offers lichess.org, not Accept');
  await variantCard.locator('[data-act="decline"]').click();
  ok(await until(async () => (await log()).some((r) => r.path === '/api/challenge/in0960/decline' && r.form?.reason === 'variant'), 10000), 'declined as "I don\'t play this variant"');

  await control('_fake/lichess/challenge/incoming', { id: 'in0003', from: { name: 'DrNykterstein', rating: 3200 }, limit: 600, increment: 5 });
  const inCard = page.locator('.ch-card', { hasText: 'DrNykterstein' }).first();
  await inCard.waitFor({ timeout: 10000 });
  await inCard.locator('[data-act="accept"]').click();
  await page.waitForFunction(() => location.hash === '#/play/lichess/in0003', null, { timeout: 20000 });
  ok(true, 'accepting an incoming challenge opens its game');
  await finish('in0003');

  // ── an open challenge: the link, the friend joining, and Cancel ──
  await openSetup();
  await chooseLichess();
  await pick('#pl-li-route', 'Open challenge');
  await pick('#pl-li-time', '5+3');
  await pick('#pl-li-colour', 'White');
  await page.locator('[data-li-start]').click();
  ok(await until(async () => /Open challenge/.test(await text('.pl-li-wait')), 10000), 'the open challenge waits');
  const link = await text('.pl-li-link');
  ok(link.endsWith('?color=black'), 'the link is for the friend, as Black: ' + link);
  const openLog = (await log()).filter((r) => /\/api\/challenge\/open$/.test(r.path)).pop();
  ok(openLog && String(openLog.form?.['clock.limit']) === '300', 'the open challenge is sent as 5+3: ' + JSON.stringify(openLog?.form));
  ok((await log()).some((r) => /\/api\/challenge\/[^/]+\/accept$/.test(r.path) && r.query?.color === 'white'), 'and the account takes the White seat');
  const openCh = await until(async () => (await outs()).find((c) => c.open), 10000);
  await control('_fake/lichess/challenge/answer', { id: openCh.id, answer: 'accept' });
  await page.waitForFunction((id) => location.hash === '#/play/lichess/' + id, openCh.id, { timeout: 20000 });
  ok(true, 'the friend joining opens the game');
  await finish(openCh.id);

  await openSetup();
  await chooseLichess();
  await pick('#pl-li-route', 'Open challenge');
  await page.locator('[data-li-start]').click();
  await until(async () => (await outs()).some((c) => c.open), 10000);
  await page.locator('.pl-li-wait button', { hasText: 'Cancel' }).first().click();
  ok(await until(async () => !(await outs()).some((c) => c.open), 10000), 'Cancel removes the open challenge');

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
