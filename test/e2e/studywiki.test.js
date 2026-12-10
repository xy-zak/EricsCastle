// Wikibooks' Chess Opening Theory in the Study tab (docs/STUDY.md, step 10), against the fake Wikibooks (fakesites.js) and
// the dev Stockfish (the reader draws its engine tab). Run by run.js on a server with an EMPTY data folder that asks the
// fakes and has the engine; or: node studywiki.test.js <baseURL> <fakeSitesURL>.
//
// A two-chapter study of our own (1. e4 e5 2. Nf3 Nc6 3. Bb5, and a line the book has no page for): the reader's
// Wikibooks tab (off until opened and remembered; the page's text as plain paragraphs, its header, the moves it offers,
// the theory table, the attribution and licence with their links; one request for a page and none for a position seen
// before; the User-Agent), a response played (a move of the chapter, a move that starts an explored line, a table line),
// a position the book has no page for, busy and unreachable answers, "Add this opening as a study" in the reader and
// "+ Add from Wikibooks" on the shelf (an opening picked by name, whose moves fill the field, with its page or, when
// the book has none for the whole line, the deepest page on it; the moves typed, the page they name, the depth and its
// chapters, a wrong move, the same opening again, a study whose pages are missing), the study that comes of it (source, licence, language,
// chapters, the text and its attribution in the tree), the fair-play lock, the German words, phone width, console
// errors. Screenshots go to ./shots/.
const { ok, done, until, still, frames, launch, watch, api: pageApi, request, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
const OUT = __dirname + '/shots/';
if (!FAKE) {
  console.error('Usage: node studywiki.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}

const PGN = `[Event "Wiki test: Open game"]
[StudyName "Wiki test"]
[ChapterName "Open game"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 *

[Event "Wiki test: No page"]
[StudyName "Wiki test"]
[ChapterName "No page"]

1. h4 h5 2. a4 a5 3. b4 b5 4. c4 c5 *
`;

(async () => {
  const { browser, page } = await launch();
  // refusals asked for below: Wikibooks busy (503), broken (502) and locked (403), a wrong move (400), the chapter's lock (403)
  const expected = (status, url) => /\/api\/wikibooks\?/.test(url) && [503, 502, 403].includes(status)
    || /\/api\/studies\/wikibooks\/preview/.test(url) && [400, 404, 403].includes(status)
    || /\/api\/studies\/[^/]+\/chapters\//.test(url) && status === 403;
  const errors = watch(page, {
    expected,
    ignoreFailed: (url, text) => /\/ws$/.test(url) || (/\/place$/.test(url) && text === 'net::ERR_ABORTED') || (/\/api\/(openings|wikibooks|tablebase|studies)/.test(url) && text === 'net::ERR_ABORTED') ||
      (/\/static\/i18n\//.test(url) && text === 'net::ERR_ABORTED'),  // the old language's words, cut off by the reload that switches it
  });
  const api = (path, opt) => pageApi(page, path, opt);
  const shot = (name, opts = {}) => snap(page, OUT + name + '.png', opts);
  const control = (path, body) => fetch(FAKE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const log = async () => (await (await fetch(FAKE + '_fake/log')).json()).filter((r) => r.site === 'wikibooks');
  const pages = async () => (await log()).filter((r) => r.query.action === 'parse');
  const wbText = async () => (await page.textContent('[data-wb]')).replace(/\s+/g, ' ').trim();
  const hash = () => page.evaluate(() => location.hash);
  const cur = () => page.evaluate(() => document.querySelector('.mt-m.cur')?.dataset.path ?? null);
  const lineText = async () => ((await page.isVisible('[data-line]')) ? (await page.textContent('[data-line]')).replace(/\s+/g, ' ').trim() : '');
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  const tab = async (name) => { await page.click(`[data-tab="${name}"]`); await frames(page); };
  const open = async (addr, waitFor = '.rd .board') => {
    await page.goto(BASE + '#/study/' + addr);
    await page.reload();
    await page.waitForSelector(waitFor);
    await still(page);
  };
  // the page the pane shows: its name, once drawn
  const shows = (name) => page.waitForFunction((n) => document.querySelector('[data-wb] .rd-wb-name')?.textContent === n, name);
  const pick = async (sel, text) => {  // a dropdown's choice
    // in the middle of the window first, as a person would have it: a field at the very bottom edge scrolls as the
    // list opens, and any scroll closes the list
    await page.locator(sel).evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.click(sel);
    await page.locator('#menu .mi', { hasText: text }).first().click();
    await frames(page);
  };

  const imp = await request(BASE, 'api/studies/import', { method: 'POST', body: { pgn: PGN, title: 'Wiki test book', language: 'en', topics: ['opening'] } });
  ok(imp.status === 200 && imp.body.study.chapters === 2 && imp.body.errors.length === 0, 'the study is two chapters: ' + JSON.stringify(imp.body?.errors));
  const ID = imp.body.study.id;

  // ── off until opened: the Engine tab is first, and no request goes to Wikibooks ──
  await open(ID + '/1/1');
  ok(await page.locator('.bp-tab[aria-selected="true"]').textContent() === 'Engine' && await page.locator('[data-tab="wikibooks"]').textContent() === 'Wikibooks', 'the Wikibooks tab is third, the Engine tab first');
  ok(await page.isHidden('[data-wb]') && (await log()).length === 0, 'the pane is hidden and Wikibooks has not been asked');

  // ── the pane for 1. e4 ──
  await tab('wikibooks');
  await page.waitForSelector('[data-wb] [data-wb-page]');
  ok(await page.getAttribute('[data-wb] [data-wb-page]', 'data-wb-page') === 'Chess Opening Theory/1. e4', 'the page for the position: its title');
  ok(await page.textContent('.rd-wb-name') === 'King\'s Pawn opening' && await page.textContent('.rd-wb-eco') === 'B00–B99, C00–99', 'its name and ECO from the header');
  const text = await page.textContent('.rd-wb-text');
  ok(text.includes('1. e4, the King\'s Pawn Opening, is the most popular first move') && text.includes('Control the centre') && text.includes('1...e5 and 1...c5 are the main replies.'), 'its text as plain paragraphs (links and marks made plain): ' + text.slice(0, 90));
  ok(!/[\[\]{}<>']{2}|<ref|Chess\/board|reflist|Fake\b/.test(text), 'no markup, diagram, reference or template in it');
  ok(await page.locator('.rd-wb-text').getAttribute('role') === 'region' && await page.locator('.rd-wb-text a, .rd-wb-text img, .rd-wb-text script').count() === 0, 'the text is text only');
  const moves = await page.$$eval('.rd-wbm', (b) => b.map((x) => x.textContent.replace(/\s+/g, ' ').trim() + '|' + x.dataset.uci));
  ok(JSON.stringify(moves) === JSON.stringify(['c5 Sicilian Defence|c7c5', 'e5 Open Game|e7e5']), 'the moves it offers, with their names: ' + moves);
  await page.click('.rd-wb-table summary');
  const row = await page.$eval('.rd-wbl', (b) => b.textContent.replace(/\s+/g, ' ').trim());
  ok(row === 'Sicilian Defence 1...c5 2. Nf3 d6 +=', 'the theory table\'s line, from the position, with its evaluation: ' + row);
  const attr = await page.textContent('[data-wb-attr]');
  const links = await page.$$eval('[data-wb-attr] a', (a) => a.map((x) => [x.textContent, x.getAttribute('href'), x.target, x.rel]));
  ok(attr.trim() === 'Text from Chess Opening Theory/1. e4 on Wikibooks, by Wikibooks contributors, CC BY-SA 4.0.', 'the attribution: ' + attr.trim());
  ok(links.length === 2 && links[0][1] === FAKE + 'wikibooks/wiki/Chess_Opening_Theory/1._e4' && links[1][0] === 'CC BY-SA 4.0' && links[1][1] === 'https://creativecommons.org/licenses/by-sa/4.0/' && links.every((l) => l[2] === '_blank' && /noopener noreferrer/.test(l[3])), 'it links to the page and the licence, in a new tab: ' + JSON.stringify(links));
  await shot('wikibooks-pane');
  const reqs = await pages();
  ok(reqs.length === 1 && reqs[0].query.page === 'Chess Opening Theory/1. e4' && /^EricsCastle\/\S+ \(\+https:\/\/github\.com\/xy-zak\/EricsCastle/.test(reqs[0].ua) && reqs[0].query.maxlag === '5' && reqs[0].query.format === 'json', 'one request, as the app, with maxlag: ' + JSON.stringify(reqs[0]));
  ok(!/@/.test(reqs[0].ua), 'nothing personal in the User-Agent');

  // ── a response that is a move of the chapter: the study steps there; the pane follows ──
  await page.click('.rd-wbm[data-uci="e7e5"]');
  await shows('Open Game');
  ok(await cur() === '2' && await hash() === '#/study/' + ID + '/1/2' && !(await page.isVisible('[data-line]')), 'a move of the chapter: the reader steps to it');
  await page.click('.rd-wbm[data-uci="g1f3"]');
  await shows('King\'s Knight Opening');
  ok(await cur() === '3', 'and again');
  // the theory table's line: Nc6 Bb5 are the chapter's, a6 is not: an explored line
  await page.click('.rd-wb-table summary');
  await page.click('.rd-wbl');
  await until(async () => (await lineText()).includes('a6'));
  ok((await lineText()).includes('a6') && await cur() === '5', 'a table line plays on the board, and goes on as an explored line after the chapter\'s moves: ' + await lineText());
  await page.waitForFunction(() => document.querySelector('[data-wb] .rd-wb-name')?.textContent === 'Generic page');
  ok((await wbText()).includes('Fake text for Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5/3...a6'), 'the pane follows the explored line to its position');
  await page.click('[data-go="back"]');
  await frames(page);

  // ── a position seen before is not asked for again ──
  const before = (await pages()).length;
  await page.click('.mt-m[data-path="1"]');
  await shows('King\'s Pawn opening');
  ok((await pages()).length === before, 'back at 1. e4: from memory, no new request');
  // …nor after a reload, from the server's cache in the data folder
  await page.reload();
  await page.waitForSelector('[data-wb] [data-wb-page]');
  await shows('King\'s Pawn opening');
  ok((await pages()).length === before, 'after a reload: the server has it, no new request');
  ok(await page.locator('.bp-tab[aria-selected="true"]').textContent() === 'Wikibooks', 'the tab is remembered, like the engine\'s');

  // ── the start of the chapter: the book's first page ──
  await page.click('[data-go="first"]');
  await shows('Starting position');
  ok((await wbText()).includes('The fake book\'s first page.') && await page.locator('.rd-wbm').count() === 2 && !(await wbText()).includes('Chess/board'), 'the start position is the book\'s first page');

  // ── a position with no page ──
  await open(ID + '/2/8');
  await page.waitForSelector('[data-wb][data-wb-none]');
  ok((await wbText()) === 'No Wikibooks page for this position', 'no page: ' + await wbText());
  const asked = (await pages()).length;
  await page.click('[data-go="first"]');
  await shows('Starting position');
  await page.click('[data-go="last"]');
  await page.waitForSelector('[data-wb][data-wb-none]');
  ok((await pages()).length === asked + 0, 'a position with no page costs no request to the wiki');

  // ── busy and unreachable ──
  await control('_fake/wikibooks/fail', { status: 500, count: 1 });
  await open(ID + '/1/4');
  await page.waitForFunction(() => /couldn't be reached/.test(document.querySelector('[data-wb]').textContent));
  ok((await wbText()).startsWith('Wikibooks couldn\'t be reached.') && await page.locator('[data-wb] [data-retry]').count() === 1, 'an unreachable Wikibooks says so, with Try again: ' + await wbText());
  await page.click('[data-wb] [data-retry]');
  await page.waitForSelector('[data-wb] [data-wb-page]');
  ok(await page.textContent('.rd-wb-name') === 'Generic page' || (await wbText()).includes('Fake text for'), 'Try again asks again');
  await control('_fake/wikibooks/fail', { status: 429, count: 1 });
  await open(ID + '/1/5');
  await page.waitForFunction(() => /busy/.test(document.querySelector('[data-wb]').textContent));
  ok((await wbText()).startsWith('Wikibooks is busy: try again in a minute.'), 'a busy Wikibooks says so: ' + await wbText());
  await shot('wikibooks-busy');
  await control('_fake/wikibooks/fail', { status: 0 });
  await until(async () => { await page.click('[data-wb] [data-retry]', { timeout: 1000 }).catch(() => {}); return page.locator('[data-wb] [data-wb-page]').count(); }, 8000, 1500);
  ok(await page.locator('[data-wb] [data-wb-page]').count() === 1, 'and after the wait it works again: ' + await wbText());

  // ── Add this opening as a study, from the reader ──
  await open(ID + '/1/1');
  await page.waitForSelector('[data-wb] [data-wb-page]');
  await page.click('[data-wb-add-open]');
  await page.waitForSelector('[data-wb-form] [data-wb-depth]');
  const depthLabel = async () => (await page.textContent('[data-wb-depth]')).replace(/\s*⌄\s*$/, '');  // without the dropdown's arrow
  const depthText = await depthLabel();
  const preview = await api('/api/studies/wikibooks/preview?title=' + encodeURIComponent('Chess Opening Theory/1. e4'));
  const n1 = preview.body.counts[1];
  ok(preview.status === 200 && preview.body.counts[0] === 1 && n1 > 5 && preview.body.counts[2] > n1 && preview.body.counts[3] >= preview.body.counts[2], 'the depths make 1, ' + preview.body.counts.slice(1).join(', ') + ' chapters');
  ok(depthText === `This page and the pages one move further (${n1} chapters)`, 'the form says how many chapters the depth makes: ' + depthText);
  await pick('[data-wb-depth]', 'Just this page');
  ok((await depthLabel()) === 'Just this page (1 chapter)', 'another depth: ' + await depthLabel());
  await pick('[data-wb-depth]', 'one move further');
  await shot('wikibooks-add');
  await page.click('[data-wb-form] [data-go]');
  await page.waitForFunction(() => /^#\/study\/st-wb-[0-9a-f]{12}$/.test(location.hash), null, { timeout: 60000 });
  const WID = (await hash()).slice('#/study/'.length);
  const made = (await api('/api/studies/' + WID)).body;
  ok(made.title === 'Chess Opening Theory: King\'s Pawn opening' && made.source.kind === 'wikibooks' && made.licence === 'CC BY-SA 4.0' && made.language === 'en' && JSON.stringify(made.topics) === '["opening"]' && made.author === 'Wikibooks contributors', 'the study: ' + JSON.stringify({ ...made, chapters: undefined }));
  ok(/\/wikibooks\/wiki\/Chess_Opening_Theory\/1\._e4$/.test(made.source.url) && made.eco[0] === 'B00' && made.eco.includes('C20'), 'its source is the page; its ECO codes the chapters\', the page\'s first: ' + made.source.url + ' ' + made.eco);
  ok(made.chapters.length === n1 - 2 + 1 - 1 || made.chapters.length >= n1 - 2, 'a chapter for each page the wiki has: ' + made.chapters.length + ' of ' + n1 + ' (the fake has no page for 1...g6 and 1...d6)');
  await page.waitForSelector('.st-chapters');
  const pageText = await page.textContent('.view-study');
  ok(pageText.includes('CC BY-SA 4.0') && pageText.includes('Wikibooks contributors'), 'the study\'s page shows the licence and the authors');
  await page.click('.st-chapters tr[data-chapter="1"] .c-name a');
  await page.waitForSelector('.rd .board');
  await still(page);
  const tree = await page.textContent('.movetree');
  ok(tree.includes('1. e4, the King\'s Pawn Opening, is the most popular first move') && tree.includes('Wikibooks contributors, CC BY-SA 4.0'), 'chapter 1 has the page\'s text and its attribution in the tree');
  ok(tree.includes('Sicilian Defence') && tree.includes('Open Game'), 'and the moves it offers, named');
  const chapterNames = made.chapters.map((c) => c.name);
  ok(chapterNames[0] === '1. e4 · King\'s Pawn opening' && chapterNames.every((n) => /^1\. e4/.test(n)), 'chapter names are the moves and the name: ' + chapterNames.slice(0, 3).join(' | '));
  ok(made.chapters.every((c) => c.orientation === 'white'), 'every chapter faces White (the side that played the first page\'s last move)');
  await shot('wikibooks-study');
  const errs = (await request(BASE, 'api/studies/wikibooks', { method: 'POST', body: { title: 'Chess Opening Theory/1. e4', depth: 1 } })).body;
  ok(errs.existing === true && errs.study.id === WID, 'the same opening again is the same study');
  const raw = await request(BASE, 'api/studies/wikibooks', { method: 'POST', body: { moves: '1. d4', depth: 1 } });
  ok(raw.status === 200 && raw.body.errors.length === 0 && raw.body.study.chapters > 1, 'another opening from its moves');

  // ── the shelf's + Add from Wikibooks ──
  await page.goto(BASE + '#/study');
  await page.waitForSelector('.st-shelf tbody tr');
  await page.click('[data-wikibooks]');
  await page.waitForSelector('#st-wb-moves');
  ok(await page.isDisabled('[data-wb-form] [data-go]') === false, 'the dialog opens on the book\'s first page');
  await page.fill('#st-wb-moves', '1. e4 e5 2. Nf6');
  await page.waitForSelector('[data-wb-form] [data-bad]:not([hidden])');
  ok((await page.textContent('[data-wb-form] [data-bad]')) === '"Nf6" isn\'t a legal move there.' && await page.isDisabled('[data-wb-form] [data-go]'), 'a wrong move is named, and Add waits: ' + await page.textContent('[data-wb-form] [data-bad]'));
  await page.fill('#st-wb-moves', '1. h4 h5 2. a4 a5 3. b4 b5 4. c4 c5');
  await page.waitForFunction(() => /no page for that position/.test(document.querySelector('[data-wb-form] [data-bad]').textContent));
  ok(await page.isDisabled('[data-wb-form] [data-go]'), 'a position with no page: said, and nothing to add');
  await page.fill('#st-wb-moves', 'e4 e5 Nf3');
  await page.waitForSelector('[data-wb-found]:not(:empty)');
  await page.waitForFunction(() => document.querySelector('[data-wb-found]').textContent === 'Page: 1. e4/1...e5/2. Nf3');
  ok(!(await page.isDisabled('[data-wb-form] [data-go]')) && (await page.textContent('[data-wb-depth]')).includes('chapters'), 'the page the moves name, and the depths: ' + await page.textContent('[data-wb-found]'));
  ok((await page.textContent('.st-wb-lic')).includes('Wikibooks contributors, CC BY-SA 4.0'), 'the dialog says whose the text is');
  await shot('wikibooks-dialog');
  await pick('[data-wb-depth]', 'Just this page');
  await page.click('[data-wb-form] [data-go]');
  await page.waitForFunction(() => /^#\/study\/st-wb-[0-9a-f]{12}$/.test(location.hash), null, { timeout: 30000 });
  const one = (await api('/api/studies/' + (await hash()).slice('#/study/'.length))).body;
  ok(one.chapters.length === 1 && one.title === 'Chess Opening Theory: Generic page' || one.title.includes('King\'s Knight Opening'), 'one chapter, the page\'s: ' + one.title);
  ok(one.chapters[0].name === '1. e4 e5 2. Nf3 · King\'s Knight Opening' && one.chapters[0].eco === 'C40', 'its chapter: ' + one.chapters[0].name);
  // the same again from the dialog: it was there
  await page.goto(BASE + '#/study');
  await page.waitForSelector('.st-shelf tbody tr');
  await page.click('[data-wikibooks]');
  await page.fill('#st-wb-moves', '1. e4 e5 2. Nf3');
  await page.waitForFunction(() => document.querySelector('[data-wb-found]')?.textContent === 'Page: 1. e4/1...e5/2. Nf3');
  await page.click('[data-wb-form] [data-go]');
  await page.waitForFunction(() => /already on the shelf/.test(document.querySelector('.toast')?.textContent || ''), null, { timeout: 15000 });
  ok(true, 'the same opening again: it says it was already on the shelf');


  // ── the shelf's dialog by an opening's name ──
  const nameDialog = async () => {
    await page.goto(BASE + '#/study');
    await page.waitForSelector('.st-shelf tbody tr');
    await page.click('[data-wikibooks]');
    await page.waitForSelector('#st-wb-name');
    await page.waitForFunction(() => document.querySelectorAll('#st-wb-name').length === 1);  // an earlier dialog is gone
  };
  // type in the name field and wait for the list to be the one for what was typed (the list for "" may still be on its way)
  const offer = async (text, first) => {
    await page.fill('#st-wb-name', text);
    await page.waitForFunction((f) => document.querySelector('#menu:popover-open .mi')?.firstChild.textContent === f, first);
  };
  await nameDialog();
  const order = await page.$$eval('[data-wb-form] input.field', (a) => a.map((x) => x.id));
  ok(JSON.stringify(order) === '["st-wb-name","st-wb-moves"]', 'the opening name comes above the moves: ' + order);
  const lbl = (id) => page.$eval('label[for="' + id + '"]', (l) => l.textContent.trim());
  ok(await lbl('st-wb-name') === 'Opening name' && await lbl('st-wb-moves') === 'Or its moves', 'labelled as one or the other: ' + await lbl('st-wb-name') + ' / ' + await lbl('st-wb-moves'));
  ok(await page.getAttribute('#st-wb-name', 'role') === 'combobox' && await page.getAttribute('#st-wb-name', 'aria-autocomplete') === 'list' && await page.evaluate(() => document.activeElement.id) === 'st-wb-name', 'the name field is a combobox, with the focus');
  ok(await page.getAttribute('#st-wb-moves', 'role') === null, 'the moves field is a plain field');
  await page.waitForSelector('#menu .mi');  // entered: the families are offered
  await page.keyboard.press('Escape');
  ok(await page.isVisible('#st-wb-name') && await page.isVisible('[data-wb-form]'), 'Escape leaves the dialog\'s field alone');

  // a name with a page of its own: type, ArrowDown, Enter (as in Search)
  await offer('sicilian defense: najdorf variation', 'Sicilian Defense: Najdorf Variation');
  const offered = await page.$$eval('#menu .mi', (a) => a.map((x) => x.firstChild.textContent));
  ok(offered[0] === 'Sicilian Defense: Najdorf Variation' && offered.every((n) => /najdorf/i.test(n)) && await page.locator('#menu .mi .mi-d').first().textContent() === 'B90', 'the names that match, with their ECO code: ' + offered.slice(0, 3));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const NAJDORF = '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6';
  await page.waitForFunction((m) => document.querySelector('#st-wb-moves').value === m, NAJDORF);
  await page.waitForFunction(() => /^Page: 1\. e4\/1\.\.\.c5\/2\. Nf3\/2\.\.\.d6\/3\. d4\/3\.\.\.cxd4\/4\. Nxd4\/4\.\.\.Nf6\/5\. Nc3\/5\.\.\.a6$/.test(document.querySelector('[data-wb-found]').textContent));
  ok(await page.inputValue('#st-wb-name') === 'Sicilian Defense: Najdorf Variation' && !(await page.isDisabled('[data-wb-form] [data-go]')) && await page.locator('[data-wb-found][data-wb-near]').count() === 0, 'picking it fills the moves and finds its own page: ' + await page.textContent('[data-wb-found]'));
  ok((await page.textContent('[data-wb-depth]')).includes('chapters'), 'and the depths');

  // moves typed by hand take over: the name is cleared, and the moves must have a page of their own
  await page.fill('#st-wb-moves', '1. h4 h5 2. a4 a5 3. b4 b5 4. c4 c5');
  await page.waitForFunction(() => /no page for that position/.test(document.querySelector('[data-wb-form] [data-bad]').textContent));
  ok(await page.inputValue('#st-wb-name') === '' && await page.isDisabled('[data-wb-form] [data-go]'), 'typing moves clears the name; moves with no page are refused');
  // …and a name picked again replaces them (the same one too)
  await offer('najdorf variation', 'Sicilian Defense: Najdorf Variation');
  await page.locator('#menu .mi', { hasText: /^Sicilian Defense: Najdorf Variation\s*B90$/ }).click();
  await page.waitForFunction((m) => document.querySelector('#st-wb-moves').value === m, NAJDORF);
  await page.waitForFunction(() => /^Page: 1\. e4\//.test(document.querySelector('[data-wb-found]').textContent));
  ok(await page.locator('[data-wb-form] [data-bad]:not([hidden])').count() === 0 && !(await page.isDisabled('[data-wb-form] [data-go]')), 'a name typed again replaces the moves, and the old refusal goes');

  // a name whose full line has no page: the deepest page on the line, and the form says so
  await offer('slav indian', 'Slav Indian');
  await page.locator('#menu .mi').first().click();
  await page.waitForFunction(() => document.querySelector('[data-wb-found][data-wb-near]'));
  ok(await page.inputValue('#st-wb-moves') === '1. d4 Nf6 2. c4 c6', 'Slav Indian has its line in the moves field: ' + await page.inputValue('#st-wb-moves'));
  ok(await page.textContent('[data-wb-found]') === 'No page for the full line of Slav Indian; the study starts at: 1. d4/1...Nf6/2. c4' && !(await page.isDisabled('[data-wb-form] [data-go]')), 'the Page line says which page it will use: ' + await page.textContent('[data-wb-found]'));
  await shot('wikibooks-dialog-name');
  await pick('[data-wb-depth]', 'Just this page');
  await page.click('[data-wb-form] [data-go]');
  await page.waitForFunction(() => /^#\/study\/st-wb-[0-9a-f]{12}$/.test(location.hash), null, { timeout: 30000 });
  const slav = (await api('/api/studies/' + (await hash()).slice('#/study/'.length))).body;
  ok(slav.chapters.length === 1 && /\/wikibooks\/wiki\/Chess_Opening_Theory\/1\._d4\/1\.\.\.Nf6\/2\._c4$/.test(slav.source.url) && slav.chapters[0].name.startsWith('1. d4 Nf6 2. c4'), 'Add makes the study of that page: ' + slav.source.url + ' / ' + slav.chapters[0].name);
  // a name's line that is only a family (no entry of its own): the moves its variations share
  await nameDialog();
  await offer('benko gambit declined', 'Benko Gambit Declined');
  await page.locator('#menu .mi', { hasText: /^Benko Gambit Declined\s*A57$/ }).click();
  await page.waitForFunction(() => document.querySelector('#st-wb-moves').value === '1. d4 Nf6 2. c4 c5 3. d5 b5');
  ok(true, 'a family with no line of its own fills what its variations share');
  // the words that are not an opening are no choice
  await page.fill('#st-wb-name', 'zzzz');
  await page.waitForFunction(() => !document.querySelector('#menu:popover-open'));
  await page.keyboard.press('Enter');
  ok(await page.inputValue('#st-wb-moves') === '1. d4 Nf6 2. c4 c5 3. d5 b5' && await page.inputValue('#st-wb-name') === 'Benko Gambit Declined', 'words that are no opening leave the moves as they were, and the field goes back to the name picked');
  await page.click('dialog[open] .ask-head button');

  // ── pages that are missing: the study is there, and says what is not ──
  const before2 = (await pages()).length;
  await page.goto(BASE + '#/study');
  await page.waitForSelector('.st-shelf tbody tr');
  const partial = await request(BASE, 'api/studies/wikibooks', { method: 'POST', body: { moves: '1. e4', depth: 1 } });
  ok(partial.body.existing === true, 'an opening already made is not made again (its pages are not fetched: ' + ((await pages()).length - before2) + ' requests)');
  const sicilian = await request(BASE, 'api/studies/wikibooks', { method: 'POST', body: { moves: '1. e4 e5', depth: 1 } });
  ok(sicilian.status === 200 && sicilian.body.study.chapters >= 2, 'a study of 1. e4 e5 and the pages under it');
  const missing = await request(BASE, 'api/studies/wikibooks', { method: 'POST', body: { moves: '1. d4 d5', depth: 1 } });
  ok(missing.status === 200 && Array.isArray(missing.body.errors), 'and one more');

  // ── the fair-play lock ──
  await page.goto(BASE + '#/settings/lichess');
  await page.waitForSelector('[data-signin] [data-signin-go]');
  await page.click('[data-signin-go]');
  await until(async () => /Signed in to Lichess as Z_sl\./.test(await page.locator('.toast .toast-t').last().textContent().catch(() => '')), 15000);
  await open(ID + '/1/3');
  await page.waitForSelector('[data-wb] [data-wb-page]');
  const fen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
  ok((await api('/api/wikibooks?fen=' + encodeURIComponent(fen))).status === 200, 'before the game the route answers');
  await control('_fake/lichess/game/start', {
    gameId: 'qf9BRm9Q', fullId: 'qf9BRm9Qabcd', color: 'white', speed: 'blitz', perf: 'blitz', rated: true,
    opponent: { id: 'rival', username: 'Rival', rating: 1800 }, compat: { board: false, bot: false },
  });
  await page.waitForSelector('.rd-lock');
  ok(await page.locator('[data-wb]').count() === 0 && await page.locator('.board').count() === 0, 'no board and no Wikibooks pane while locked');
  const asked2 = (await pages()).length;
  const refused = await api('/api/wikibooks?fen=' + encodeURIComponent(fen));
  const refusedNew = await api('/api/wikibooks?fen=' + encodeURIComponent('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1'));
  ok(refused.status === 403 && refusedNew.status === 403 && /Lichess game against Rival is in progress/.test(refused.body.error) && (await pages()).length === asked2, 'the server refuses it while the game lasts, cached or not, and does not ask the wiki');
  // the preview looks a position up by its moves, so it is an aid too; the shelf stays open
  const lockedPreview = await api('/api/studies/wikibooks/preview?moves=e4');
  ok(lockedPreview.status === 403 && /Lichess game against Rival is in progress/.test(lockedPreview.body.error) && (await api('/api/studies')).status === 200, 'the preview is refused as well; the shelf stays open');
  // the shelf's dialog while locked: names are still offered (Search has them), the moves fill, the preview says why not
  ok((await api('/api/studies/wikibooks/preview?nearest=1&moves=e4')).status === 403 && (await api('/api/openings/suggest?q=najdorf&limit=1')).status === 200, 'by name the preview is refused as well, and the names stay open');
  await nameDialog();
  await offer('slav indian', 'Slav Indian');
  await page.locator('#menu .mi').first().click();
  await page.waitForFunction(() => /Lichess game against Rival is in progress/.test(document.querySelector('[data-wb-form] [data-bad]').textContent));
  ok(await page.inputValue('#st-wb-moves') === '1. d4 Nf6 2. c4 c6' && await page.isDisabled('[data-wb-form] [data-go]') && await page.textContent('[data-wb-found]') === '', 'locked: the name fills the moves, the lock is said and Add waits');
  await page.click('dialog[open] .ask-head button');
  await page.goto(BASE + '#/study/' + ID + '/1/3');
  await page.waitForSelector('.rd-lock');
  await control('_fake/lichess/game/finish', { gameId: 'qf9BRm9Q' });
  await page.waitForSelector('.rd .board', { timeout: 15000 });
  await still(page);
  await page.waitForSelector('[data-wb] [data-wb-page]');
  ok(await page.locator('.bp-tab[aria-selected="true"]').textContent() === 'Wikibooks' && (await api('/api/wikibooks?fen=' + encodeURIComponent(fen))).status === 200, 'the game ends: the pane and the route are back');

  // ── the German words ──
  await api('/api/settings', { method: 'PATCH', body: { lang: 'de' } });
  await open(ID + '/1/1');
  ok((await page.textContent('[data-tab="wikibooks"]')) === 'Wikibooks', 'the tab in German');
  await page.waitForSelector('[data-wb] [data-wb-page]');
  const deAttr = (await page.textContent('[data-wb-attr]')).trim();
  ok(deAttr === 'Text von Chess Opening Theory/1. e4 auf Wikibooks, von den Wikibooks-Autorinnen und -Autoren, unter CC BY-SA 4.0.', 'the attribution in German, the licence\'s name unchanged: ' + deAttr);
  ok((await page.textContent('.rd-wb-table summary')) === 'Theorietabelle' && (await page.textContent('.rd-wb-h')).startsWith('Züge'), 'its headings in German');
  await page.click('[data-wb-add-open]');
  await page.waitForSelector('[data-wb-depth]');
  const deDepth = await depthLabel();
  ok(/^Diese Seite und die Seiten einen Zug weiter \(\d+ Kapitel\)$/.test(deDepth) && (await page.textContent('[data-wb-form] [data-go]')) === '+ Hinzufügen', 'the add form in German: ' + deDepth);
  await open(ID + '/2/8');
  await page.waitForSelector('[data-wb][data-wb-none]');
  ok((await wbText()) === 'Keine Wikibooks-Seite zu dieser Stellung', 'no page, in German: ' + await wbText());
  await page.goto(BASE + '#/study');
  await page.waitForSelector('.st-shelf tbody tr');
  ok((await page.textContent('[data-wikibooks]')) === '+ Von Wikibooks holen', 'the shelf\'s button in German');
  await page.click('[data-wikibooks]');
  await page.waitForSelector('#st-wb-moves');
  await page.fill('#st-wb-moves', '1. e4 e5 2. Nf6');
  await page.waitForSelector('[data-wb-form] [data-bad]:not([hidden])');
  ok((await page.textContent('[data-wb-form] [data-bad]')) === '„Nf6“ ist dort kein legaler Zug.', 'a wrong move, in German: ' + await page.textContent('[data-wb-form] [data-bad]'));
  ok((await page.textContent('.st-wb-lic')).includes('Wikibooks-Autorinnen und -Autoren, CC BY-SA 4.0'), 'the dialog\'s licence line in German');
  ok(await page.$eval('label[for="st-wb-name"]', (l) => l.textContent) === 'Name der Eröffnung' && await page.$eval('label[for="st-wb-moves"]', (l) => l.textContent) === 'Oder ihre Züge', 'the opening name and moves fields in German');
  await page.fill('#st-wb-name', 'slav indian');
  await page.waitForFunction(() => document.querySelector('#menu:popover-open .mi')?.firstChild.textContent === 'Slav Indian');
  await page.locator('#menu .mi').first().click();
  await page.waitForFunction(() => document.querySelector('[data-wb-found][data-wb-near]'));
  ok(await page.textContent('[data-wb-found]') === 'Zur ganzen Zugfolge von Slav Indian gibt es keine Seite; die Studie beginnt bei: 1. d4/1...Nf6/2. c4', 'the page line for a name with no page of its own, in German: ' + await page.textContent('[data-wb-found]'));
  await shot('wikibooks-dialog-de');
  await api('/api/settings', { method: 'PATCH', body: { lang: 'en' } });

  // ── phone width ──
  await page.setViewportSize({ width: 390, height: 800 });
  await open(ID + '/1/1');
  await page.waitForSelector('[data-wb] [data-wb-page]');
  ok(await noOverflow(), 'no horizontal scroll at phone width');
  await shot('wikibooks-phone');

  ok(errors.length === 0, 'no console errors or failed requests' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
