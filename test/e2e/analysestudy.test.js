// Analyse's Book tab and the Study tab (docs/STUDY.md, step 11a), against the fake Wikibooks and the fake Lichess
// (fakesites.js). Run by run.js on a server with an EMPTY data folder that asks the fakes; or:
// node analysestudy.test.js <baseURL> <fakeSitesURL>.
//
// A two-chapter study of our own (1. e4 e5 2. Nf3 Nc6 3. Bb5, and a wing line the book has no page for). The Book tab
// at a position they reach: the row "study — chapter", a link to the reader at exactly that place (the board and the
// path there); at one no study reaches: no studies heading; the Wikibooks page for the position (its name, its first
// paragraph as plain text, "Read on Wikibooks" in a new tab, the attribution and licence), "Read in Study" (a study
// of that page is made, the reader opens at the position; the second time, the study that is there); a position with
// no page: nothing; one request per position however often it is seen again; a failing Wikibooks: one faint line and
// the rest of the tab intact, asked again after a step away; eight chapters at a position: five, "+ 3 more"; the
// fair-play lock: nothing of it is asked; the German words; phone width; console errors. Screenshots go to ./shots/.
const { ok, done, until, still, frames, launch, watch, request, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
const OUT = __dirname + '/shots/';
if (!FAKE) {
  console.error('Usage: node analysestudy.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}

const PGN = `[Event "Book test: Open game"]
[StudyName "Book test"]
[ChapterName "Open game"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 *

[Event "Book test: Wing"]
[StudyName "Book test"]
[ChapterName "Wing"]

1. h4 h5 2. a4 a5 3. b4 b5 4. c4 c5 *
`;
const extra = (n) => `[Event "Extra ${n}"]\n[StudyName "Extra ${n}"]\n[ChapterName "Chapter ${n}"]\n\n1. e4 e5 *\n`;

const FEN = {
  start: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  e4: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
  e5: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
  ruy: 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3',
  d4: 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1',
  wing: 'rnbqkbnr/3pppp1/8/ppp4p/PPP4P/8/3PPPP1/RNBQKBNR w KQkq - 0 5',
  none: 'rnbqkbnr/3pppp1/8/ppp4p/PPPP3P/8/4PPP1/RNBQKBNR b KQkq - 0 5',
};

(async () => {
  const { browser, page } = await launch({ viewport: { width: 1280, height: 860 } });
  // asked for below: Wikibooks broken (502)
  const errors = watch(page, {
    expected: (status, url) => /\/api\/wikibooks\?/.test(url) && status === 502,
    ignoreFailed: (url, text) => /\/ws$/.test(url) || (/\/api\/(openings|wikibooks|studies|explorer)/.test(url) && text === 'net::ERR_ABORTED') ||
      (/\/static\/i18n\//.test(url) && text === 'net::ERR_ABORTED'),
  });
  const shot = (name, opts = {}) => snap(page, OUT + name + '.png', opts);
  const control = (path, body) => fetch(FAKE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const asked = { at: 0, wiki: 0, post: 0 };  // requests the page made, by kind
  page.on('request', (rq) => {
    const u = rq.url();
    if (u.includes('/api/studies/at?')) asked.at++;
    else if (u.includes('/api/wikibooks?')) asked.wiki++;
    else if (rq.method() === 'POST' && u.endsWith('/api/studies/wikibooks')) asked.post++;
  });
  const text = (sel) => page.textContent(sel).catch(() => '');
  const flat = async (sel) => ((await text(sel)) || '').replace(/\s+/g, ' ').trim();
  const hash = () => page.evaluate(() => location.hash);
  const cur = () => page.evaluate(() => document.querySelector('.mt-m.cur')?.dataset.path ?? null);
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  const rows = () => page.$$eval('.an-bks-a', (a) => a.map((x) => x.textContent.replace(/\s+/g, ' ').trim() + ' | ' + x.getAttribute('href')));
  // Analyse at a position, the Book tab on, and its first answer in
  const at = async (fen, waitFor = null) => {
    await page.goto(BASE + '#/analyse/fen/' + encodeURIComponent(fen));
    await page.reload();
    await page.waitForSelector('[data-tab="book"]');
    await page.click('[data-tab="book"]');
    await page.waitForSelector('[data-book-study]', { state: 'attached' });
    if (waitFor) await page.waitForSelector(waitFor);
    await still(page);
  };

  const imp = await request(BASE, 'api/studies/import', { method: 'POST', body: { pgn: PGN, title: 'Book test', language: 'en', topics: ['opening'] } });
  ok(imp.status === 200 && imp.body.study.chapters === 2 && imp.body.errors.length === 0, 'the study is two chapters: ' + JSON.stringify(imp.body?.errors));
  const ID = imp.body.study.id;

  // ── a position the first chapter reaches, and the book has a page for ──
  await at(FEN.ruy, '.an-bks-a');
  ok((await text('.an-bks .an-bk-h')) === 'Your studies', 'the heading "Your studies"');
  const r1 = await rows();
  ok(r1.length === 1 && r1[0] === `Book test — Open game | #/study/${ID}/1/5`, 'one row, "Book test — Open game", linking to the reader at chapter 1, path 5: ' + r1);
  await page.waitForSelector('.an-bkw [data-bk-wiki-attr]');
  ok((await flat('.an-bkw .an-bk-h')) === 'Wikibooks' && (await flat('.an-bkw-name')).startsWith('Ruy López'), 'the Wikibooks block: its name: ' + await flat('.an-bkw-name'));
  ok((await flat('.an-bkw-text')) === 'The Ruy López pins the knight that defends e5, a fake page with {braces} in it.', 'its first paragraph as plain text: ' + await flat('.an-bkw-text'));
  ok(await page.locator('.an-bkw-text a, .an-bkw-text b, .an-bkw-text img').count() === 0, 'the paragraph is text only');
  const att = await flat('[data-bk-wiki-attr]');
  const links = await page.$$eval('.an-bkw a', (a) => a.map((x) => [x.textContent, x.getAttribute('href'), x.target, x.rel]));
  ok(att === 'Text from Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5 on Wikibooks, by Wikibooks contributors, CC BY-SA 4.0.', 'the attribution and licence: ' + att);
  const pageURL = FAKE + 'wikibooks/wiki/Chess_Opening_Theory/1._e4/1...e5/2._Nf3/2...Nc6/3._Bb5';
  ok(links.length === 3 && links[0][0] === 'Read on Wikibooks' && links[0][1] === pageURL && links.every((l) => l[2] === '_blank' && /noopener noreferrer/.test(l[3])) && links[2][1] === 'https://creativecommons.org/licenses/by-sa/4.0/',
    '"Read on Wikibooks" and the attribution\'s links open in a new tab, noopener noreferrer: ' + JSON.stringify(links));
  ok(await page.locator('.an-bkw .an-bkw-go').textContent() === 'Read in Study', '"Read in Study" is there');
  // the order: the opening's name, then the studies, then the Wikibooks block, then the database buttons
  const order = await page.evaluate(() => ['[data-book-open]', '.an-bks', '.an-bkw', '.an-bk-dbs'].map((s) => document.querySelector(s).getBoundingClientRect().top));
  ok(order.every((y, i) => !i || y > order[i - 1]), 'placed after the opening name and before the database buttons: ' + order.map(Math.round));
  await shot('analysestudy-book');

  // ── the row's link opens the reader at exactly that place ──
  await page.click('.an-bks-a');
  await page.waitForSelector('.rd .board');
  await still(page);
  ok((await hash()) === `#/study/${ID}/1/5` && (await cur()) === '5', 'the link opens the reader at chapter 1, move 5 (Bb5): ' + await hash() + ' at ' + await cur());
  await page.goBack();
  await page.waitForSelector('[data-tab="book"]');

  // ── a position no study reaches (but the book has a page for): no studies at all, not even a heading ──
  await at(FEN.d4, '.an-bkw-name');
  ok(await page.locator('.an-bks-a').count() === 0 && await page.locator('.an-bks .an-bk-h').isVisible().catch(() => false) === false, '1. d4: no studies rows and no heading');
  ok((await flat('.an-bkw-name')).startsWith('Generic page') && await page.locator('.an-bkw-go').count() === 1, 'but the page is there');
  // the study's other chapter, with no page for its position: studies, and nothing of Wikibooks
  await at(FEN.wing, '.an-bks-a');
  ok((await rows())[0] === `Book test — Wing | #/study/${ID}/2/8`, 'the wing line: its chapter, path 8: ' + (await rows()));
  await page.waitForSelector('[data-bk-body]:not(.is-loading)');
  await until(async () => asked.wiki >= 3, 3000);
  ok(await page.locator('.an-bkw').isHidden() && await page.locator('.an-bks-fail').isHidden(), 'no Wikibooks page for it: no block, no complaint');
  // neither
  await at(FEN.none);
  await page.waitForSelector('[data-bk-body]:not(.is-loading)');
  await until(async () => asked.wiki >= 4, 3000);
  await frames(page);
  ok(await page.locator('.an-bk-study').isHidden() && await page.locator('.an-bks-a').count() === 0, 'neither: the box is not there at all');

  // ── "Read in Study": a study of the page is made and the reader opens at the position ──
  await at(FEN.ruy, '.an-bkw-go');
  const posts = asked.post;
  await page.click('.an-bkw-go');
  await page.waitForSelector('.rd .board', { timeout: 20000 });
  await still(page);
  const h1 = await hash();
  const m = /^#\/study\/(st-wb-[0-9a-f]+)\/1\/(\d+)$/.exec(h1);
  ok(!!m && asked.post === posts + 1 && (await cur()) === m[2] && m[2] === '5', 'a Wikibooks study was made (one POST) and the reader is at the position, move 5: ' + h1);
  const made = (await (await fetch(BASE + 'api/studies/' + m[1])).json());
  ok(made.source?.kind === 'wikibooks' && made.chapters?.length === 1, 'of the page alone: one chapter: ' + JSON.stringify(made.chapters));
  // back in Analyse the shelf has both studies; a second click opens the existing one, with no new study
  await page.goBack();
  await page.waitForSelector('[data-tab="book"]');
  await page.reload();
  await page.waitForSelector('[data-tab="book"]');
  await page.click('[data-tab="book"]');
  await page.waitForSelector('.an-bkw-go');
  await until(async () => (await rows()).length === 2, 5000);
  ok((await rows()).length === 2 && (await rows()).some((r) => r.includes('#/study/' + m[1] + '/1/5')), 'the new study is a row now: ' + await rows());
  const listed = (await (await fetch(BASE + 'api/studies')).json()).studies.length;
  const posts2 = asked.post;
  await page.click('.an-bkw-go');
  await page.waitForSelector('.rd .board');
  ok((await hash()) === h1 && asked.post === posts2 && (await (await fetch(BASE + 'api/studies')).json()).studies.length === listed, 'the second time opens the same study, and makes none: ' + await hash());
  await page.goBack();
  await page.waitForSelector('[data-tab="book"]');

  // ── a position seen again is not asked again: the start, 1. e4, then back and forth with the keys ──
  await at(FEN.start, '.an-bk-row[data-uci="e2e4"]');
  await page.waitForSelector('.an-bkw-go');
  await page.click('.an-bk-row[data-uci="e2e4"]');
  await page.waitForSelector('.an-bk-row[data-uci="e7e5"]');
  await until(async () => /King's Pawn/.test(await flat('.an-bkw-name')), 5000);
  const a0 = { ...asked };
  await page.keyboard.press('ArrowLeft');
  await page.waitForSelector('.an-bk-row[data-uci="e2e4"]');
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('.an-bk-row[data-uci="e7e5"]');
  await frames(page);
  await until(async () => /King's Pawn/.test(await flat('.an-bkw-name')), 5000);
  ok(asked.at === a0.at && asked.wiki === a0.wiki, 'stepping back and forth asked nothing again');

  // ── Wikibooks failing: one faint line, the table is there, and the position is asked again once it works ──
  await control('_fake/wikibooks/fail', { status: 500, count: 50 });
  await at(FEN.e5, '.an-bks-a');  // 1. e4 e5 itself: its page was not asked for yet
  await page.waitForSelector('.an-bks-fail:not([hidden])');
  ok((await flat('.an-bks-fail')) === 'Your studies and Wikibooks can\'t be reached right now.' && await page.locator('.an-bkw').isHidden(), 'one quiet line for the failure, and no block');
  ok(await page.locator('.an-bks-a').count() >= 1, 'the studies are still shown');
  await page.waitForSelector('.an-bk-row[data-uci="g1f3"]');
  ok(await page.locator('.an-bk-total').count() === 1, 'and the explorer\'s table is there as ever');
  await control('_fake/wikibooks/fail', { status: 0 });
  await page.click('.an-bk-row[data-uci="g1f3"]');  // a move away, then back to the position
  await page.waitForSelector('.an-moves [data-ply="1"]');
  await frames(page);
  await page.keyboard.press('ArrowLeft');
  await until(async () => (await flat('.an-bkw-name')).startsWith('Open Game'), 10000);
  ok((await flat('.an-bkw-name')).startsWith('Open Game') && await page.locator('.an-bks-fail').isHidden(), 'a step away and back asks again: the page is there and the line is gone');

  // ── eight chapters reach 1. e4 e5 (ours, the Wikibooks study, six more): five rows, "+ 3 more", the rest after a click ──
  for (let n = 1; n <= 6; n++) await request(BASE, 'api/studies/import', { method: 'POST', body: { pgn: extra(n), title: 'Extra ' + n, language: 'en' } });
  await at(FEN.e5, '.an-bks-more');
  ok((await rows()).length === 5 && (await flat('.an-bks-more')) === '+ 3 more', 'five rows and "+ 3 more" (of eight): ' + (await rows()).length + ' ' + await flat('.an-bks-more'));
  await page.click('.an-bks-more');
  await frames(page);
  ok((await rows()).length === 8 && await page.locator('.an-bks-more').count() === 0, 'the click shows the rest');
  ok(await page.evaluate(() => document.activeElement?.classList.contains('an-bks-a')), 'and focus is on the first new row');
  await shot('analysestudy-more');

  // ── phone width and the dark theme ──
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 390, height: 844 });
  await at(FEN.ruy, '.an-bkw-go');
  ok(await noOverflow(), 'at 390 px nothing overflows sideways');
  await shot('analysestudy-390-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1280, height: 860 });

  // ── the German words ──
  await request(BASE, 'api/settings', { method: 'PATCH', body: { lang: 'de' } });
  await at(FEN.ruy, '.an-bkw-go');
  ok((await text('.an-bks .an-bk-h')) === 'Deine Studien' && (await text('.an-bkw .an-bk-h')) === 'Wikibooks', 'the headings in German');
  ok((await text('.an-bkw-read')) === 'Auf Wikibooks lesen' && (await text('.an-bkw-go')) === 'In Studien lesen', 'its two actions in German');
  ok((await flat('[data-bk-wiki-attr]')) === 'Text von Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5 auf Wikibooks, von den Wikibooks-Autorinnen und -Autoren, unter CC BY-SA 4.0.', 'the attribution as the reader says it: ' + await flat('[data-bk-wiki-attr]'));
  await at(FEN.e5, '.an-bks-more');
  ok((await flat('.an-bks-more')) === '+ 3 weitere', 'the "+ n more" in German');
  await request(BASE, 'api/settings', { method: 'PATCH', body: { lang: 'en' } });

  // ── the fair-play lock: while a Lichess game is in progress, none of it is asked ──
  await page.goto(BASE + '#/settings/lichess');
  await page.waitForSelector('[data-signin] [data-signin-go]');
  await page.click('[data-signin-go]');
  await until(async () => /Signed in to Lichess as Z_sl\./.test(await page.locator('.toast .toast-t').last().textContent().catch(() => '')), 15000);
  await at(FEN.ruy, '.an-bks-a');
  await control('_fake/lichess/game/start', {
    gameId: 'qf9BRm9Q', fullId: 'qf9BRm9Qabcd', color: 'white', speed: 'blitz', perf: 'blitz', rated: true,
    opponent: { id: 'rival', username: 'Rival', rating: 1800 }, compat: { board: false, bot: false },
  });
  await until(async () => (await fetch(BASE + 'api/studies/at?fen=' + encodeURIComponent(FEN.ruy))).status === 403, 15000);  // the server knows of the game
  await page.goto(BASE + '#/analyse/fen/' + encodeURIComponent(FEN.d4));
  await page.reload();
  await page.waitForSelector('[data-tab="book"]');
  await page.click('[data-tab="book"]');
  await page.waitForSelector('.an-bk-say');
  const locked = { ...asked };
  await frames(page);
  ok(/Lichess game against Rival is in progress/.test(await text('[data-book]')) || /in progress/.test(await text('[data-book]')), 'the Book tab says the lock sentence: ' + await flat('[data-book]'));
  ok(await page.locator('.an-bks, .an-bkw, .an-bks-a').count() === 0, 'no studies and no Wikibooks block while it lasts');
  await page.keyboard.press('ArrowLeft');
  await frames(page);
  ok(asked.at === locked.at && asked.wiki === locked.wiki, 'and nothing was asked of /api/studies/at or /api/wikibooks since the page was drawn');
  const refused = await fetch(BASE + 'api/studies/at?fen=' + encodeURIComponent(FEN.ruy));
  ok(refused.status === 403, 'the server refuses too (403)');
  await control('_fake/lichess/game/finish', { gameId: 'qf9BRm9Q' });
  await page.waitForSelector('.an-bk-row, [data-bk-body]', { timeout: 15000 });
  await until(async () => (await page.locator('.an-bkw-name').count()) > 0, 15000);
  ok((await flat('.an-bkw-name')).length > 0, 'the game ends: the Wikibooks block is back');

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
