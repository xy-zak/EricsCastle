// The Study tab (shelf and a study's page), against the fake Lichess (fakesites.js). Run by run.js on a server with an
// EMPTY data folder that asks the fakes; or: node study.test.js <baseURL> <fakeSitesURL>.
// The tab between Analyse and Play; the empty shelf; Import (a file with a game that can't be read: the report says so
// and the study is there; the same file again: already on the shelf; a file dropped on the shelf; pasted text); Add from
// Lichess (the fake study by link; a bad link and an unknown id said in the dialog); the study's page (details,
// chapters, Edit's language and topics, Download); search and the language, topic and source filters, kept in the
// address across reload; delete and Undo (from the shelf and from the page); the German UI; phone width; console
// errors. Screenshots go to ./shots/.
const { ok, done, until, still, frames, launch, watch, api: pageApi, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const FAKE = process.argv[3];
const OUT = __dirname + '/shots/';  // gitignored
const BOOK = __dirname + '/fixtures/study-book.pgn';
if (!FAKE) {
  console.error('Usage: node study.test.js <baseURL> <fakeSitesURL> (run.js starts both)');
  process.exit(2);
}
const LI = 'https://lichess.org/study/FkStudy1';

(async () => {
  const { browser, page } = await launch();
  // the refusals asked for below (a bad link 400, an unknown study 404, a study that isn't there 404): the browser logs each
  const errors = watch(page, {
    expected: (status, url) => /\/api\/studies\/(lichess|st-li-NoSuchSt)/.test(url) && (status === 400 || status === 404),
    ignoreConsole: (text, url) => /Failed to load resource/.test(text) && /\/api\/studies\/(lichess|st-li-NoSuchSt)/.test(url),
  });
  const shot = (name, opts = {}) => snap(page, OUT + name + '.png', opts);
  const api = (path, opt) => pageApi(page, path, opt);
  const rows = () => page.evaluate(() => [...document.querySelectorAll('.st-shelf tbody tr')].map((tr) => tr.querySelector('.st-title').textContent));
  const rowCount = () => page.locator('.st-shelf tbody tr').count();
  const count = () => page.locator('[data-count]').textContent();
  const hash = () => page.evaluate(() => location.hash);
  const toastText = () => page.locator('.toast .toast-t').textContent();
  const tabs = () => page.evaluate(() => [...document.querySelectorAll('.tabs .tab')].map((t) => t.textContent.trim()).join(' '));
  const lang = () => page.evaluate(() => document.documentElement.lang);
  // the shelf, drawn from its address: waits for the table (or the empty state)
  const shelf = async (qs = '') => {
    await page.goto(BASE + '#/study' + (qs ? '/' + qs : ''));
    await page.reload();
    await page.waitForSelector('.view-study .st-shelf [data-count]:not(:empty), .view-study .st-empty');
    await still(page);
  };
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  // a dropdown filter: open it and pick a choice by its words; the redraw has the table's answer
  const pick = async (sel, text) => {
    await page.click(sel);
    await page.locator('#menu .mi', { hasText: new RegExp('^' + text + '$') }).first().click();
    await frames(page);
  };

  // ── the tab, between Analyse and Play; the empty shelf ──
  await page.goto(BASE + '#/study');
  await page.waitForSelector('.view-study');
  await still(page);
  ok(await tabs() === 'Explorer Library Analyse Study Play Progress Guide Settings', 'the tabs: Study between Analyse and Play (' + await tabs() + ')');
  ok(await page.getAttribute('.tab[data-view="study"]', 'href') === '#/study' && await page.getAttribute('.tab[aria-current="page"]', 'data-view') === 'study', 'the Study tab is the current one at #/study');
  ok((await page.title()) === 'Study · Eric\'s Castle', 'the window title: ' + await page.title());
  ok(await page.getAttribute('.tab[data-view="study"]', 'data-tip') === 'Study', 'the tab\'s tooltip is its name');
  await page.waitForSelector('.st-empty');
  ok((await page.textContent('h1')) === 'Studies', 'the page\'s title');
  ok((await page.textContent('.st-empty')).includes('Your shelf is empty') && (await page.textContent('.st-empty')).includes('Lichess study'), 'the empty state says how to add the first study');
  ok(await page.locator('.st-empty button').count() === 0, 'the empty state has no buttons of its own: the header\'s are on show');
  ok(await page.locator('[data-controls]').isVisible() && await page.locator('[data-catalogue]').isVisible(), 'the search and filters are there while the shelf is empty, for the catalogue below it');
  ok(await page.locator('[data-import]').isVisible() && await page.locator('[data-lichess]').isVisible(), 'Import and Add from Lichess in the head');
  ok(await noOverflow(), 'no sideways scroll');
  await shot('study-empty');

  // ── Import: the fixture has a game that can't be read ──
  await page.click('[data-import]');
  await page.waitForSelector('dialog[open] .st-form');
  ok(await page.locator('dialog[open] #st-imp-title').isVisible(), 'the title field is there for one study');
  await page.setInputFiles('dialog[open] input[type=file]', BOOK);
  await page.waitForSelector('dialog[open] .st-file');
  ok((await page.textContent('dialog[open] .st-files')).includes('study-book.pgn'), 'the chosen file is listed');
  await shot('study-import');
  await page.click('dialog[open] [data-go]');
  await page.waitForSelector('dialog[open] .st-report');
  const rep1 = await page.textContent('dialog[open] .st-report');
  ok(/^1 study added/.test(rep1), 'the report: 1 study added (' + rep1.slice(0, 40) + ')');
  ok(await page.locator('dialog[open] .st-errs li').count() === 1 && /Game 2, line \d+/.test(await page.textContent('dialog[open] .st-errs li')), 'one game left out, with its game and line: ' + await page.textContent('dialog[open] .st-errs li'));
  ok(await page.locator('dialog[open] .st-open a').count() === 1, 'a single study added offers to open it');
  await shot('study-import-report');
  await page.click('dialog[open] .st-report .ask-row .do');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  await page.waitForSelector('.st-shelf tbody tr');
  ok(await rowCount() === 1 && (await rows())[0] === 'Pawn structures in the Sicilian', 'the study is on the shelf, titled from its first game: ' + (await rows())[0]);
  ok((await page.textContent('.st-shelf tbody tr .c-ch')).trim() === '1' && (await count()).trim() === '1 study', 'with its one chapter; the count says 1 study');
  ok(await page.locator('[data-controls]').isVisible(), 'the search and filters appear with the first study');
  const imported = (await api('/api/studies')).body.studies.filter((s) => s.local)[0];
  ok(imported.source.kind === 'import' && imported.chapters === 1, 'its source is an import');
  const importedHref = await page.getAttribute('.st-shelf tbody tr .st-title', 'href');
  ok(importedHref === '#/study/' + imported.id, 'the title links to its page');

  // the same file again: already on the shelf
  await page.click('[data-import]');
  await page.waitForSelector('dialog[open] .st-form');
  await page.setInputFiles('dialog[open] input[type=file]', BOOK);
  await page.click('dialog[open] [data-go]');
  await page.waitForSelector('dialog[open] .st-report');
  const rep2 = await page.textContent('dialog[open] .st-report');
  ok(/^1 study was already on the shelf/.test(rep2) && !/added/.test(rep2.split('\n')[0]), 'again: already on the shelf (' + rep2.slice(0, 50) + ')');
  ok(await page.locator('dialog[open] .st-had a').count() === 1 && (await page.getAttribute('dialog[open] .st-had a', 'href')) === '#/study/' + imported.id, 'with a link to it');
  ok(await page.locator('dialog[open] .st-errs li').count() === 1, 'and its unreadable game is reported again');
  // a file dropped on the shelf opens the dialog with it, even in the moment the last one is closing (before its close
  // event has run: the drop once joined that dialog and was lost); pasted text is a study with a title of its own
  await page.evaluate(() => {
    document.querySelector('dialog[open] .st-report .ask-row .do').click();
    const dt = new DataTransfer();
    dt.items.add(new File(['[Event "Dropped"]\n\n1. e4 e5 *\n'], 'dropped.pgn', { type: 'application/x-chess-pgn' }));
    for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForSelector('dialog[open] .st-file', { timeout: 10000 }).catch(async (e) => {
    console.log('drop diagnostics:', JSON.stringify(await page.evaluate(() => ({ dialogs: [...document.querySelectorAll('dialog')].map((d) => d.open + ':' + d.className), veil: document.querySelector('.drop-veil')?.className, toast: document.querySelector('.toast')?.textContent, hash: location.hash }))));
    throw e;
  });
  ok((await page.textContent('dialog[open] .st-files')).includes('dropped.pgn'), 'a dropped file is in the Import dialog');
  ok(await page.locator('dialog[open]').count() === 1 && await rowCount() === 1, 'one dialog open, the one closing gone; still one study on the shelf');
  await page.fill('dialog[open] #st-imp-title', 'Dropped and named');
  await page.fill('dialog[open] #st-imp-author', 'Eric');
  await page.click('dialog[open] [data-go]');
  await page.waitForSelector('dialog[open] .st-report');
  await page.click('dialog[open] .st-report .ask-row .do');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  await page.waitForFunction(() => document.querySelectorAll('.st-shelf tbody tr').length === 2);
  ok((await rows()).includes('Dropped and named'), 'the title given is the study\'s title');
  const dropped = (await api('/api/studies')).body.studies.find((s) => s.title === 'Dropped and named');
  ok(dropped.author === 'Eric' && dropped.source.kind === 'import', 'and its author');
  await page.click('[data-import]');
  await page.waitForSelector('dialog[open] .st-form');
  await page.fill('dialog[open] .st-ta', '1. d4 d5 *\n');  // no tags at all: no title, no chapter name
  await page.click('dialog[open] [data-go]');
  await page.waitForSelector('dialog[open] .st-report');
  ok(/^1 study added/.test(await page.textContent('dialog[open] .st-report')), 'pasted text becomes a study');
  await page.click('dialog[open] .st-open a');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  await page.waitForSelector('.st-chapters');
  ok((await page.textContent('.st-chapters tbody tr .c-name')) === 'Chapter 1', 'a chapter with no name is "Chapter 1": its page is open now');
  await shelf();
  await page.waitForFunction(() => document.querySelectorAll('.st-shelf tbody tr').length === 3);
  // Import with nothing chosen says so in the dialog
  await page.click('[data-import]');
  await page.waitForSelector('dialog[open] .st-form');
  await page.click('dialog[open] [data-go]');
  ok((await page.textContent('dialog[open] [data-bad]')).includes('Choose a file or paste some PGN first'), 'an import with nothing chosen says so in place');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  // those two were only for the drop and the paste: they go (the API, no Undo)
  for (const s of (await api('/api/studies')).body.studies.filter((x) => x.local)) if (s.id !== imported.id) await api('/api/studies/' + s.id, { method: 'DELETE' });

  // ── Add from Lichess: a bad link and an unknown study are said in the dialog; the fake study opens its page ──
  await shelf();
  await page.click('[data-lichess]');
  await page.waitForSelector('dialog[open] #st-li-url');
  ok((await page.textContent('dialog[open] .st-li')).includes('public studies work'), 'the dialog says public studies work for anyone');
  await page.click('dialog[open] .do.go');
  ok((await page.textContent('dialog[open] [data-bad]')).includes('Paste the study'), 'an empty link: said in place');
  await page.fill('dialog[open] #st-li-url', 'https://example.com/study/FkStudy1');
  await page.click('dialog[open] .do.go');
  await page.waitForFunction(() => /isn.t a link to a Lichess study/.test(document.querySelector('dialog[open] [data-bad]')?.textContent || ''));
  ok(await page.locator('dialog[open]').count() === 1 && await page.locator('dialog[open] #st-li-url').isEnabled(), 'a bad link: the sentence in the dialog, which stays open and can be tried again');
  ok(await page.locator('.toast.on').count() === 0, 'and not as a toast');
  await page.fill('dialog[open] #st-li-url', 'https://lichess.org/study/NoSuchSt');
  await page.click('dialog[open] .do.go');
  await page.waitForFunction(() => /no such study/.test(document.querySelector('dialog[open] [data-bad]')?.textContent || ''));
  ok(true, 'an unknown study: ' + await page.textContent('dialog[open] [data-bad]'));
  await shot('study-lichess-error');
  await page.fill('dialog[open] #st-li-url', LI);
  await page.click('dialog[open] .do.go');
  await page.waitForFunction(() => location.hash === '#/study/st-li-FkStudy1');
  await page.waitForSelector('.view-study .st-chapters');
  ok((await page.textContent('[data-title]')) === 'Fake Study', 'the Lichess study opens on its page: ' + await page.textContent('[data-title]'));
  ok((await toastText()).includes('Fake Study') && (await toastText()).includes('added'), 'a toast says it was added: ' + await toastText());
  const chapters = await page.evaluate(() => [...document.querySelectorAll('.st-chapters tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.trim())));
  ok(chapters.length === 3, 'three chapters');
  ok(chapters[0][1] === 'Opening ideas' && chapters[0][2] === 'White' && chapters[0][3] === 'From the start' && chapters[0][4] === '5' && chapters[0][5] === 'C60 · Ruy Lopez', 'chapter 1: name, side, start, 5 moves, opening: ' + chapters[0].join(' | '));
  ok(chapters[1][2] === 'Black' && chapters[1][5].startsWith('D30'), 'chapter 2 is seen from Black\'s side: ' + chapters[1].join(' | '));
  ok(chapters[2][1] === 'Pawn ending' && chapters[2][3] === 'White to play' && chapters[2][5] === '—', 'chapter 3 starts from a position ("White to play") and has no opening: ' + chapters[2].join(' | '));
  const about = await page.textContent('[data-about]');
  ok(about.includes('Lichess') && about.includes('lichess.org/study/FkStudy1') && about.includes('Fetched'), 'the details: source, the link, when it was fetched');
  ok(await page.getAttribute('.st-about a.st-ext', 'href') === LI && await page.getAttribute('.st-about a.st-ext', 'target') === '_blank' && (await page.getAttribute('.st-about a.st-ext', 'rel')).includes('noopener'), 'the Lichess link opens in a new tab, with noopener');
  ok((await page.getAttribute('[data-download]', 'href')) === '/api/studies/st-li-FkStudy1/pgn', 'Download PGN');
  ok(await page.locator('[data-back]').isVisible() && await page.getAttribute('[data-back]', 'href') === '#/study', 'Back to the shelf');
  ok(await noOverflow(), 'no sideways scroll on the study\'s page');
  await still(page);
  await shot('study-page');
  const pgnRes = await api('/api/studies/st-li-FkStudy1/pgn');
  ok(pgnRes.status === 200, 'the PGN downloads');

  // ── the notes kept from chapters a fetch again removed (the study's `orphans: [{text}]`, DELETE …/orphans → 204). The
  // fake Lichess can't drop a chapter, so the browser half is checked against the server's own answer with the field the Go
  // side gives it added, and a DELETE answered here; the real field is checked below, once the server sends it ──
  ok(await page.locator('[data-orphans]').isHidden(), 'a study with no orphaned notes shows no such section');
  let orphans = [{ text: 'Lost note one' }, { text: 'Second <b>lost</b>\nnote' }], removed = 0;
  await page.route('**/api/studies/st-li-FkStudy1', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch(), body = await res.json();
    if (orphans.length) body.orphans = orphans;
    await route.fulfill({ response: res, json: body });
  });
  await page.route('**/api/studies/st-li-FkStudy1/orphans', (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    removed++;
    orphans = [];
    return route.fulfill({ status: 204 });
  });
  await page.reload();
  await page.waitForSelector('[data-orphans] .st-orph li');
  ok((await page.textContent('[data-orphans] h2')) === 'Notes from chapters no longer in this study', 'the orphaned notes have a section of their own: ' + await page.textContent('[data-orphans] h2'));
  const lost = await page.locator('[data-orphans] .st-orph li').allTextContents();
  ok(lost.length === 2 && lost[0] === 'Lost note one' && lost[1] === 'Second <b>lost</b>\nnote' && await page.locator('[data-orphans] b').count() === 0, 'their words, as plain text: ' + JSON.stringify(lost));
  await shot('study-orphans', { fullPage: true });
  await page.click('[data-orphans-remove]');
  await page.waitForSelector('dialog[open] .ask-row .do.stop');
  await page.click('dialog[open] .ask-row .bk');  // Cancel
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  ok(removed === 0 && await page.locator('[data-orphans] .st-orph li').count() === 2, 'Cancel removes nothing');
  await page.click('[data-orphans-remove]');
  await page.waitForSelector('dialog[open] .ask-row .do.stop');
  await page.click('dialog[open] .ask-row .do.stop');
  await page.waitForFunction(() => document.querySelector('[data-orphans]').hidden);
  ok(removed === 1 && (await toastText()) === 'The notes were removed.', 'asked first, then DELETE and the section goes: ' + await toastText());
  await page.reload();
  await page.waitForSelector('.st-chapters');
  ok(await page.locator('[data-orphans]').isHidden(), 'and after a reload it stays gone');
  await page.unroute('**/api/studies/st-li-FkStudy1');
  await page.unroute('**/api/studies/st-li-FkStudy1/orphans');
  const real = (await api('/api/studies/st-li-FkStudy1')).body;
  if (!('orphans' in real)) console.log('note: the server omits `orphans` for a study with none (as the contract says); nothing real to check against until a fake chapter can be dropped');
  else ok(Array.isArray(real.orphans) && real.orphans.length === 0, 'the server\'s `orphans` for a study with none is empty');

  // the same link again is the same study
  await shelf();
  await page.click('[data-lichess]');
  await page.fill('dialog[open] #st-li-url', LI);
  await page.click('dialog[open] .do.go');
  await page.waitForFunction(() => location.hash === '#/study/st-li-FkStudy1');
  ok((await toastText()).includes('already on the shelf'), 'the same link again: already on the shelf');
  await page.waitForSelector('.st-chapters');

  // a study that isn't there
  await page.goto(BASE + '#/study/st-li-NoSuchSt');
  await page.waitForSelector('.view-study [data-back]');
  ok((await page.textContent('.view-study h1')).includes('isn\'t on the shelf'), 'a study that isn\'t there says so, with a way back');

  // ── Edit: language and topics, saved by PATCH ──
  await page.goto(BASE + '#/study/' + imported.id);
  await page.waitForSelector('.st-chapters');
  await page.click('[data-edit]');
  await page.waitForSelector('.st-edit');
  await page.fill('#st-edit-title', 'Sicilian pawn structures');
  await page.click('.st-edit .st-dd');
  await page.locator('#menu .mi', { hasText: /^German$/ }).click();
  await page.locator('.st-edit .check', { hasText: 'Opening' }).locator('input').check();
  await page.click('.st-edit [type=submit]');
  await page.waitForSelector('.st-edit', { state: 'detached' });
  ok((await page.textContent('[data-title]')) === 'Sicilian pawn structures' && (await page.textContent('[data-about]')).includes('German') && (await page.textContent('[data-about]')).includes('Opening'), 'Edit saved the title, language and topics on the page');
  const patched = (await api('/api/studies/' + imported.id)).body;
  ok(patched.language === 'de' && patched.title === 'Sicilian pawn structures' && patched.topics.join() === 'opening', 'and on the server');
  // another language, by its code: a bad one is said in place
  await page.click('[data-edit]');
  await page.click('.st-edit .st-dd');
  await page.locator('#menu .mi', { hasText: /^Other…$/ }).click();
  await page.fill('.st-edit .st-code', 'x');
  await page.click('.st-edit [type=submit]');
  ok(await page.locator('.st-edit .st-bad:not([hidden])').count() === 1, 'a language code that isn\'t one is said in place');
  await page.fill('.st-edit .st-code', 'fr');
  await page.click('.st-edit [type=submit]');
  await page.waitForSelector('.st-edit', { state: 'detached' });
  ok((await page.textContent('[data-about]')).includes('French'), 'a code Other… takes: French');
  await page.click('[data-edit]');
  await page.click('.st-edit .st-dd');
  await page.locator('#menu .mi', { hasText: /^German$/ }).click();
  await page.click('.st-edit .bk');  // Cancel
  ok(await page.locator('.st-edit').count() === 0 && (await page.textContent('[data-about]')).includes('French'), 'Cancel leaves it as it was');
  await page.click('[data-edit]');
  await page.click('.st-edit .st-dd');
  await page.locator('#menu .mi', { hasText: /^German$/ }).click();
  await page.click('.st-edit [type=submit]');
  await page.waitForSelector('.st-edit', { state: 'detached' });
  await api('/api/studies/st-li-FkStudy1', { method: 'PATCH', body: { language: 'en', topics: ['games', 'tactics'] } });

  // ── the shelf: search, filters, and the address across reload ──
  await shelf();
  ok(await rowCount() === 2 && (await count()).trim() === '2 studies', 'two studies: ' + (await rows()).join(' · '));
  ok((await page.textContent('.st-shelf tbody tr:first-child')).length > 0 && (await rows()).join('|') === 'Fake Study|Sicilian pawn structures', 'sorted by title');
  const lichessRow = await page.locator('.st-shelf tbody tr[data-id="st-li-FkStudy1"]');
  ok(await lichessRow.locator('.c-src a').getAttribute('href') === LI && await lichessRow.locator('.c-src a').getAttribute('target') === '_blank' && (await lichessRow.locator('.c-src a').getAttribute('rel')).includes('noopener'), 'a Lichess study\'s source links to lichess.org in a new tab');
  ok((await lichessRow.locator('.c-topics').textContent()).trim() === 'Tactics, Games' || (await lichessRow.locator('.c-topics').textContent()).trim() === 'Games, Tactics', 'topics in words: ' + await lichessRow.locator('.c-topics').textContent());
  ok((await lichessRow.locator('.c-lang').textContent()).trim() === 'English' && (await lichessRow.locator('.c-added').textContent()).trim().length > 4, 'language and date: ' + await lichessRow.locator('.c-lang').textContent() + ' · ' + await lichessRow.locator('.c-added').textContent());
  ok((await page.textContent('.st-shelf tbody tr[data-id="' + imported.id + '"] .c-src')).trim() === 'Imported', 'an import\'s source says Imported');
  await page.fill('[data-q]', 'sicil');
  await page.waitForFunction(() => document.querySelectorAll('.st-shelf tbody tr').length === 1);
  ok((await rows()).join() === 'Sicilian pawn structures' && (await hash()) === '#/study/q=sicil', 'search "sicil": one study, in the address: ' + await hash());
  await shelf('q=sicil');
  ok(await page.inputValue('[data-q]') === 'sicil' && await rowCount() === 1, 'after reload the search is kept');
  await page.fill('[data-q]', 'zzz');
  await page.waitForSelector('.st-none');
  ok((await page.textContent('.st-none')).includes('No study matches'), 'a search with no answer says so');
  await page.click('.st-none .bk');
  await page.waitForFunction(() => document.querySelectorAll('.st-shelf tbody tr').length === 2);
  ok((await hash()) === '#/study' && await page.inputValue('[data-q]') === '', 'Clear the filters: back to the bare address and both studies');
  // language: the choices are the languages on the shelf (and Not set when there are studies without one)
  await page.click('[data-filter="language"]');
  const langs = await page.$$eval('#menu .mi', (m) => m.map((x) => x.textContent.trim()));
  await page.keyboard.press('Escape');
  ok(langs.join() === 'All,English,German', 'the language filter offers All and each language on the shelf by name (German since the edit above): ' + langs.join());
  await pick('[data-filter="language"]', 'German');
  ok((await rows()).join() === 'Sicilian pawn structures' && (await hash()) === '#/study/language=de', 'language German: one study, in the address: ' + await hash());
  await shelf('language=de');
  ok(await rowCount() === 1 && (await page.textContent('[data-filter="language"]')).includes('German') && await page.locator('[data-filter="language"].on').count() === 1, 'after reload the language filter is kept and marked');
  await page.click('.st-controls [data-clear]');
  await page.waitForFunction(() => document.querySelectorAll('.st-shelf tbody tr').length === 2);
  // topic and source
  await pick('[data-filter="topic"]', 'Tactics');
  ok((await rows()).join() === 'Fake Study' && (await hash()) === '#/study/topic=tactics', 'topic Tactics: ' + await hash());
  await shelf('topic=opening');
  ok((await rows()).join() === 'Sicilian pawn structures', 'a topic from the address, after reload: Opening');
  await pick('[data-filter="topic"]', 'All');
  await pick('[data-filter="source"]', 'Lichess');
  ok((await rows()).join() === 'Fake Study' && (await hash()) === '#/study/source=lichess', 'source Lichess: ' + await hash());
  await pick('[data-filter="source"]', 'Imported');
  ok((await rows()).join() === 'Sicilian pawn structures', 'source Imported');
  await page.fill('[data-q]', 'fake');
  await page.waitForSelector('.st-none');
  ok((await count()).includes('0 of 2 studies') && (await hash()).includes('q=fake') && (await hash()).includes('source=import'), 'filters combine, and the count says how many of all: ' + await count() + ' ' + await hash());
  await page.goBack();
  await page.waitForSelector('.st-shelf [data-count]');
  await page.click('[data-clear]');
  await page.waitForFunction(() => document.querySelectorAll('.st-shelf tbody tr').length === 2);
  // a language filter on studies with none: Not set
  await api('/api/studies/' + imported.id, { method: 'PATCH', body: { language: '' } });
  await shelf();
  await page.click('[data-filter="language"]');
  const langs2 = await page.$$eval('#menu .mi', (m) => m.map((x) => x.textContent.trim()));
  await page.keyboard.press('Escape');
  ok(langs2.join() === 'All,English,German,Not set', 'Not set is offered when a study has no language (German: the catalogue has some): ' + langs2.join());
  await pick('[data-filter="language"]', 'Not set');
  ok((await rows()).join() === 'Sicilian pawn structures' && (await hash()) === '#/study/language=none', 'Not set filters the unknown ones');
  await page.click('[data-clear]');
  await page.waitForFunction(() => document.querySelectorAll('.st-shelf tbody tr').length === 2);
  await api('/api/studies/' + imported.id, { method: 'PATCH', body: { language: 'de' } });

  // ── delete, with Undo: from the shelf and from the page ──
  await shelf();
  await page.locator('.st-shelf tbody tr[data-id="' + imported.id + '"] .st-del').click();
  await page.waitForSelector('dialog[open] .ask-row .do.stop');
  ok((await page.textContent('dialog[open]')).includes('Delete “Sicilian pawn structures”?'), 'delete asks first, naming the study');
  await page.click('dialog[open] .ask-row .do.stop');
  await page.waitForFunction(() => document.querySelectorAll('.st-shelf tbody tr').length === 1);
  ok((await toastText()).includes('deleted') && await page.locator('.toast .toast-a').isVisible(), 'the row goes, with a toast offering Undo: ' + await toastText());
  await page.click('.toast .toast-a');
  await page.waitForFunction(() => document.querySelectorAll('.st-shelf tbody tr').length === 2);
  ok((await rows()).join('|') === 'Fake Study|Sicilian pawn structures' && (await api('/api/studies/' + imported.id)).status === 200, 'Undo brings it back, on the shelf and on the server: ' + (await rows()).join('|') + ' ' + (await api('/api/studies/' + imported.id)).status);
  // Cancel in the confirmation deletes nothing
  await page.locator('.st-shelf tbody tr[data-id="' + imported.id + '"] .st-del').click();
  await page.waitForSelector('dialog[open] .ask-row');
  await page.click('dialog[open] .ask-row .bk');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  ok(await rowCount() === 2, 'Cancel deletes nothing');
  // from the study's page: back to the shelf, Undo there
  await page.goto(BASE + '#/study/st-li-FkStudy1');
  await page.waitForSelector('.st-chapters');
  await page.click('[data-delete]');
  await page.waitForSelector('dialog[open] .ask-row .do.stop');
  await page.click('dialog[open] .ask-row .do.stop');
  await page.waitForFunction(() => location.hash === '#/study');
  await page.waitForFunction(() => document.querySelectorAll('.st-shelf tbody tr').length === 1);
  await page.click('.toast .toast-a');
  await page.waitForFunction(() => document.querySelectorAll('.st-shelf tbody tr').length === 2);
  ok(true, 'deleting from a study\'s page goes back to the shelf, and Undo brings the study back there');
  await still(page);
  await shot('study-shelf');
  await shot('study-shelf-wide', { fullPage: true });

  // ── phone width: no sideways scroll on the shelf, the page and the dialogs ──
  await page.setViewportSize({ width: 390, height: 844 });
  await shelf();
  ok(await noOverflow(), 'phone width: the shelf has no sideways scroll');
  await still(page);
  await shot('study-shelf-390', { fullPage: true });
  await page.click('[data-import]');
  await page.waitForSelector('dialog[open] .st-form');
  ok(await noOverflow() && await page.evaluate(() => { const d = document.querySelector('dialog[open]').getBoundingClientRect(); return d.left >= 0 && d.right <= innerWidth; }), 'phone width: the Import dialog fits');
  await shot('study-import-390');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  await page.goto(BASE + '#/study/st-li-FkStudy1');
  await page.waitForSelector('.st-chapters');
  await still(page);
  ok(await noOverflow(), 'phone width: a study\'s page has no sideways scroll');
  await shot('study-page-390', { fullPage: true });
  await page.setViewportSize({ width: 1280, height: 820 });

  // ── German, picked in Settings as the lang suite does ──
  await page.goto(BASE + '#/settings');
  await page.waitForSelector('#set-lang');
  const reloaded = page.waitForEvent('load');
  await page.click('#set-lang');
  await page.locator('#menu .mi', { hasText: 'Deutsch' }).click();
  await reloaded;
  await page.waitForSelector('#set-lang');
  ok(await lang() === 'de', 'German picked');
  ok(await tabs() === 'Explorer Bibliothek Analyse Studien Spielen Fortschritt Anleitung Einstellungen', 'the tabs in German: ' + await tabs());
  await page.goto(BASE + '#/study');
  await page.waitForSelector('.view-study .st-shelf tbody tr');
  await still(page);
  ok((await page.title()) === 'Studien · Eric\'s Castle' && (await page.textContent('h1')) === 'Studien', 'the shelf in German: title and window title');
  ok((await page.textContent('[data-import]')) === '+ Importieren' && (await page.textContent('[data-lichess]')) === '+ Von Lichess holen', 'its two actions in German');
  const headers = await page.$$eval('.st-shelf thead th', (h) => h.map((x) => x.textContent.trim()).filter(Boolean).slice(0, 7));
  ok(headers.join() === 'Titel,Autor,Sprache,Themen,Kapitel,Quelle,Hinzugefügt', 'the columns in German: ' + headers.join());
  ok((await page.textContent('.st-shelf tbody tr[data-id="st-li-FkStudy1"] .c-lang')).trim() === 'Englisch' && (await page.textContent('.st-shelf tbody tr[data-id="st-li-FkStudy1"] .c-topics')).includes('Taktik'), 'a language and the topics in German');
  ok((await count()).trim() === '2 Studien', 'the count in German: ' + await count());
  await page.click('[data-filter="language"]');
  const de = await page.$$eval('#menu .mi', (m) => m.map((x) => x.textContent.trim()));
  await page.keyboard.press('Escape');
  ok(de.join() === 'Alle,Deutsch,Englisch', 'the language filter in German: ' + de.join());
  await page.click('[data-import]');
  await page.waitForSelector('dialog[open] .st-form');
  ok((await page.textContent('dialog[open]')).includes('Studien importieren') && (await page.textContent('dialog[open] [data-go]')) === '+ Importieren', 'the Import dialog in German');
  await shot('study-import-de');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  await page.goto(BASE + '#/study/st-li-FkStudy1');
  await page.waitForSelector('.st-chapters');
  const deChapters = await page.$$eval('.st-chapters tbody tr', (r) => r.map((tr) => tr.children[1].textContent.trim() + '|' + tr.children[3].textContent.trim()));
  ok(deChapters[2] === 'Pawn ending|Weiß am Zug' && deChapters[0].endsWith('|Aus der Grundstellung'), 'a study\'s page in German: ' + deChapters.join(' · '));
  ok((await page.textContent('[data-back]')) === 'Zurück zum Regal' && (await page.textContent('[data-edit]')) === 'Bearbeiten', 'its actions in German');
  await shot('study-page-de');
  await page.goto(BASE + '#/guide');
  await page.waitForSelector('.guide-tiles');
  ok((await page.textContent('.guide-tile[href="#/study"]')).includes('Studien über Lichess-Links'), 'the Guide\'s tile in German');
  // back to English
  await page.goto(BASE + '#/settings');
  await page.waitForSelector('#set-lang');
  const back = page.waitForEvent('load');
  await page.click('#set-lang');
  await page.locator('#menu .mi', { hasText: 'English' }).click();
  await back;
  await page.waitForSelector('.view-settings');
  ok(await lang() === 'en', 'back in English');
  await page.goto(BASE + '#/guide');
  await page.waitForSelector('.guide-tiles');
  ok((await page.textContent('.guide-tile[href="#/study"]')).includes('Add studies from Lichess links'), 'the Guide has a Study tile with its points');
  ok((await page.locator('.guide-step').count()) === 5 && (await page.locator('.guide-step a[href="#/study"]').count()) === 1, 'and a step under Start here that leads to the Study tab');

  ok(errors.length === 0, 'no console errors or failed requests' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
