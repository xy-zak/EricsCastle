// Eric's notes in the Study reader (#/study/<id>/<chapter>[/<path>]; study step 6). Run by run.js on a server with an
// EMPTY data folder; or: node studynotes.test.js <baseURL> <fakeSitesURL>.
//
// Imports fixtures/studynotes.pgn (three chapters: one with a transposition, a bare position, a short one): the note
// box (Add a note, then a text area), writing a note and seeing it marked as his in the tree, kept across a reload and
// in the export (/pgn), the same note at both nodes of a transposition, an inline note inside a nested variation,
// editing and clearing, moving away while typing (it is saved first), a note on the start with the chapter's opening
// comment and one on a chapter with no moves, the reader's keys staying out of the text area, the box hidden in an
// explored line, a failed save saying so, a failed save after moving on (a toast, kept, sent again later; a refusal
// puts the tree back), light and dark, the German words, phone width, console errors.
// Screenshots go to ./shots/.
const fs = require('fs');
const { ok, done, until, still, frames, launch, watch, api: pageApi, request, wait, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const OUT = __dirname + '/shots/';
const PGN = fs.readFileSync(__dirname + '/fixtures/studynotes.pgn', 'utf8');

(async () => {
  const { browser, page } = await launch();
  // the failed save below is asked for: the server is made to refuse it
  const expected = (status, url) => /\/api\/studies\/[^/]+\/notes$/.test(url) && (status === 400 || status === 500);
  const errors = watch(page, {
    expected,
    ignoreFailed: (url, text) => /\/ws$/.test(url) || (/\/(place|notes)$/.test(url) && text === 'net::ERR_ABORTED') || (/\/api\/(openings|tablebase|studies)/.test(url) && text === 'net::ERR_ABORTED'),
  });
  const api = (path, opt) => pageApi(page, path, opt);
  const shot = (name, opts = {}) => snap(page, OUT + name + '.png', opts);

  const center = (sq) => page.evaluate((sq) => {
    const b = document.querySelector('.board'), r = b.getBoundingClientRect(), black = b.dataset.orientation === 'black';
    const f = sq.charCodeAt(0) - 97, rk = +sq[1] - 1, x = black ? 7 - f : f, y = black ? rk : 7 - rk;
    return { x: r.left + (x + 0.5) * r.width / 8, y: r.top + (y + 0.5) * r.height / 8 };
  }, sq);
  const click = async (sq) => { await page.evaluate(() => scrollTo(0, 0)); const c = await center(sq); await page.mouse.click(c.x, c.y); await frames(page); };
  const move = async (from, to) => { await click(from); await click(to); };
  const orientation = () => page.getAttribute('.board', 'data-orientation');
  const hash = () => page.evaluate(() => location.hash);
  const cur = () => page.evaluate(() => document.querySelector('.mt-m.cur')?.dataset.path ?? null);
  const open = async (addr) => {
    await page.goto(BASE + '#/study/' + addr);
    await page.reload();
    await page.waitForSelector('.rd .board');
    await still(page);
  };
  const goPath = async (path) => { await page.click(`.mt-m[data-path="${path}"]`); await frames(page); };
  // the note box
  const boxVisible = () => page.isVisible('[data-notebox]');
  const area = () => page.locator('[data-note-text]');
  const areaText = async () => ((await area().count()) ? area().inputValue() : null);
  const boxTitle = async () => ((await page.locator('.rd-note-l').count()) ? (await page.textContent('.rd-note-l')).trim() : null);
  const state = async () => ((await page.locator('[data-note-state]').count()) ? (await page.textContent('[data-note-state]')).trim() : null);
  const saved = () => until(async () => (await state()) === 'Saved', 8000);
  // the notes in the tree: "<path>: <text>" for every note shown, in order
  // the raw words of the notes a selector finds: a block's paragraphs one by one (textContent has no space between
  // blocks), an inline note's text
  const grab = (sel) => page.$$eval(sel, (els) => els.map((e) => ({ note: e.dataset.note, block: e.matches('.mt-note'), kids: [...e.children].map((c) => c.textContent.trim()), text: e.textContent.replace(/\s+/g, ' ').trim() })));
  const words = (x) => (x.block ? x.kids.join(' ') : x.text);
  const shown = async () => (await grab('.movetree [data-note]')).map((x) => x.note + ': ' + words(x));
  const chapterNotes = async (id, n) => (await api(`/api/studies/${id}/chapters/${n}`)).body.notes;
  const pgnText = async (id) => (await fetch(BASE + `api/studies/${id}/pgn`)).text();
  const count = (text, part) => text.split(part).length - 1;

  // ── the study ──
  const imp = await request(BASE, 'api/studies/import', { method: 'POST', body: { pgn: PGN, title: 'Notes test book', language: 'en' } });
  ok(imp.status === 200 && imp.body.study.chapters === 3 && imp.body.errors.length === 0, 'the fixture is a study of three chapters: ' + JSON.stringify(imp.body?.errors));
  const ID = imp.body.study.id;
  await page.goto(BASE + '#/study');
  const stored = await pgnText(ID);

  // ── no note yet: the tree has none, the box is a button ──
  await open(ID + '/1');
  ok(await page.locator('.movetree .mt-note, .movetree .mt-in').count() === 0, 'no note is shown in the tree');
  ok(await boxVisible() && await page.locator('[data-note-add]').count() === 1 && (await page.textContent('[data-note-add]')) === 'Add a note' && await area().count() === 0, 'the box offers Add a note, with no text area');
  ok(await boxTitle() === null, 'the box has no heading until it is opened');

  // ── a note on 3. Bb5 (the mainline's): the text area, typing, the keys stay out ──
  await goPath('5');
  ok(await cur() === '5' && await page.locator('[data-note-add]').count() === 1, 'at 3. Bb5 the box is a button too');
  await page.click('[data-note-add]');
  await frames(page);
  ok(await area().count() === 1 && await page.evaluate(() => document.activeElement?.matches('[data-note-text]')), 'Add a note opens a text area and focuses it');
  ok(await boxTitle() === 'Your note on 3. Bb5', 'headed by the move: ' + await boxTitle());
  await page.keyboard.type('Pins the knight, f');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('End');
  await page.keyboard.type(' f e5 End');
  await frames(page);
  ok(await areaText() === 'Pins the knight, f f e5 End', 'what is typed stays in the text area: ' + await areaText());
  ok(await cur() === '5' && await orientation() === 'white' && await hash() === '#/study/' + ID + '/1/5', 'the reader\'s keys (← → Home End f) did nothing while typing: path ' + await cur() + ', ' + await orientation());
  // fix the text to what the rest of the suite expects
  await area().fill('Pins the knight.');
  ok(await state() === '', 'nothing is said while typing');
  ok(await saved(), 'after a pause it says Saved');
  let notes = await chapterNotes(ID, 1);
  ok(notes.length === 1 && notes[0].uci === 'f1b5' && notes[0].text === 'Pins the knight.' && /^r1bqkbnr\/pppp1ppp\/2n5\/4p3\/4P3\/5N2\/PPPP1PPP\/RNBQKB1R w KQkq -$/.test(notes[0].key), 'the server has it, by the position and the move: ' + JSON.stringify(notes));

  // ── marked as his in the tree: at 3. Bb5 and at the side line's, where the same move is played from the same position ──
  let tree = await shown();
  ok(tree.length === 2 && tree.includes('5: Your note Pins the knight.') && tree.includes('v1.4: Your note Pins the knight.'), 'the note shows at both nodes of the transposition: ' + JSON.stringify(tree));
  ok((await page.textContent('.mt-note[data-note="5"] .mt-nl')) === 'Your note', 'it is labelled Your note');
  // set apart from the study's own comment: after it, in a block with a left border and a tint
  const style = await page.$eval('.mt-note[data-note="5"]', (e) => { const c = getComputedStyle(e); return { bw: c.borderLeftWidth, bg: c.backgroundColor, prev: e.previousElementSibling?.textContent.trim() }; });
  ok(style.bw === '3px' && style.bg !== 'rgba(0, 0, 0, 0)' && style.prev === 'The Ruy Lopez.', 'a block of its own after the study\'s comment ("The Ruy Lopez."): ' + JSON.stringify(style));
  ok(await cur() === '5' && (await page.textContent('.mt-m.cur')) === 'Bb5', 'the cursor stays on the move');
  await shot('notes-written');
  // the other node of the transposition: the same note, in the same box
  await goPath('v1.4');
  ok(await areaText() === 'Pins the knight.' && await boxTitle() === 'Your note on 3. Bb5', 'at the side line\'s 3. Bb5 the box holds the same note');

  // ── kept across a reload, and in the export ──
  await open(ID + '/1/5');
  ok(await areaText() === 'Pins the knight.' && await cur() === '5', 'after a reload the note is in the box, open');
  tree = await shown();
  ok(tree.length === 2, 'and in the tree: ' + JSON.stringify(tree));
  let pgn = await pgnText(ID);
  ok(count(pgn, '{ Pins the knight. }') === 2 && pgn !== stored && pgn.includes('The Ruy Lopez.') && pgn.includes('[ChapterName "Short"]'), 'the export has the note after both Bb5 moves, and the rest: ' + count(pgn, 'Pins the knight.'));
  const parsed = await api('/api/studies/' + ID);
  ok(parsed.body.chapters.length === 3, 'the study still has its three chapters');

  // ── edited ──
  await area().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Threatens Bxc6.');
  ok(await saved(), 'an edit is saved too');
  ok((await chapterNotes(ID, 1))[0].text === 'Pins the knight. Threatens Bxc6.', 'the server has the edit');
  ok((await shown()).every((x) => x.endsWith('Pins the knight. Threatens Bxc6.')), 'the tree shows the edit at both nodes: ' + JSON.stringify(await shown()));

  // ── cleared: the note is gone everywhere ──
  await area().click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  ok(await saved(), 'clearing is saved');
  ok((await chapterNotes(ID, 1)).length === 0 && (await shown()).length === 0 && await area().count() === 1, 'no note on the server or in the tree; the text area stays while he is on the node');
  ok(await pgnText(ID) === stored, 'with no notes the export is the file as stored');
  await goPath('3');
  await goPath('5');
  ok(await area().count() === 0 && await page.locator('[data-note-add]').count() === 1, 'back at the node, it has no note: Add a note again');

  // ── moving away while typing: it is saved first, never lost ──
  await page.click('[data-note-add]');
  await page.keyboard.type('Quick note');
  await page.click('.mt-m[data-path="3"]');  // at once: before the pause that saves
  await frames(page);
  ok(await until(async () => (await chapterNotes(ID, 1)).length === 1 && (await chapterNotes(ID, 1))[0].text === 'Quick note', 6000), 'moving to another node saved what was typed');
  ok(await page.locator('[data-note-add]').count() === 1 && await area().count() === 0, 'the other node has its own, empty box');
  ok((await shown()).length === 2, 'and the tree shows the note');
  // moving with the keys does the same (the focus is out of the text area)
  await goPath('5');
  await area().click();
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await page.locator('.rd-ctl [data-go="prev"]').click();
  ok(await until(async () => (await chapterNotes(ID, 1))[0]?.text === 'Quick note!', 6000), 'a button does it too');
  await goPath('5');
  ok(await areaText() === 'Quick note!', 'coming back, the note is there');
  await area().fill('');
  await goPath('3');
  ok(await until(async () => (await chapterNotes(ID, 1)).length === 0, 6000), 'cleared and moved away: removed');

  // ── a note inside a nested variation stays inline; the start's note follows the chapter's own comment ──
  await goPath('v1.3.v1');
  await page.click('[data-note-add]');
  await page.keyboard.type('The Italian instead');
  ok(await saved(), 'a note in a variation of a variation');
  const inline = await page.$eval('.mt-in[data-note="v1.3.v1"]', (e) => ({ text: e.textContent.replace(/\s+/g, ' ').trim(), inParens: !!e.closest('.mt-v') }));
  ok(inline.text === 'Your note: The Italian instead' && inline.inParens, 'inside parentheses it stays inline with its label: ' + JSON.stringify(inline));
  await area().fill('');
  ok(await saved(), 'removed again');
  await page.click('[data-go="first"]');
  await frames(page);
  ok(await boxTitle() === null && await page.locator('[data-note-add]').count() === 1, 'at the start the box is a button');
  await page.click('[data-note-add]');
  ok(await boxTitle() === 'Your note on the starting position', 'headed for the start: ' + await boxTitle());
  await page.keyboard.type('About this chapter.\n\nTwo paragraphs.');
  ok(await saved(), 'a note on the start is saved');
  notes = await chapterNotes(ID, 1);
  ok(notes.length === 1 && notes[0].uci === '' && notes[0].text === 'About this chapter.\n\nTwo paragraphs.', 'with no move: ' + JSON.stringify(notes));
  const [intro] = await grab('.movetree .mt-intro + .mt-note');
  ok(intro && intro.note === '' && intro.kids.length === 3 && words(intro) === 'Your note About this chapter. Two paragraphs.', 'it comes after the chapter\'s opening comment: ' + JSON.stringify(intro));
  pgn = await pgnText(ID);
  ok(pgn.includes("{ The chapter's own opening words. }") && pgn.includes('{ About this chapter.\n\nTwo paragraphs. }') && pgn.indexOf('About this chapter.') < pgn.indexOf('1. e4'), 'the export puts it before the first move');
  await shot('notes-start');

  // ── light and dark ──
  const light = await page.$eval('.mt-note', (e) => ({ bg: getComputedStyle(e).backgroundColor, border: getComputedStyle(e).borderLeftColor }));
  await page.emulateMedia({ colorScheme: 'dark' });
  await frames(page);
  const dark = await page.$eval('.mt-note', (e) => ({ bg: getComputedStyle(e).backgroundColor, border: getComputedStyle(e).borderLeftColor }));
  ok(light.bg !== dark.bg && light.border !== dark.border && dark.border !== 'rgba(0, 0, 0, 0)', 'the note is tinted and bordered in both themes: ' + JSON.stringify({ light, dark }));
  await shot('notes-dark');
  await page.emulateMedia({ colorScheme: 'light' });

  // ── not in an explored line ──
  await page.keyboard.press('Escape');  // out of the text area
  await move('a2', 'a3');
  ok(await page.isVisible('[data-line]') && !(await boxVisible()), 'in a line he explored (not in the chapter) the note box is hidden');
  await page.keyboard.press('Escape');
  await frames(page);
  ok(!(await page.isVisible('[data-line]')) && await boxVisible() && await areaText() === 'About this chapter.\n\nTwo paragraphs.', 'Esc leaves the line: the box is back with the start\'s note');
  await area().fill('');
  ok(await saved(), 'cleared');

  // ── a chapter with no moves: the note is shown with its comment ──
  await open(ID + '/2');
  ok(await page.locator('.rd-bare').count() === 1 && await boxVisible() && await page.locator('[data-note-add]').count() === 1, 'the bare position has the box too');
  await page.click('[data-note-add]');
  await page.keyboard.type('Cut the king off first.');
  ok(await saved(), 'saved');
  ok((await grab('.rd-bare .mt-note')).map(words)[0] === 'Your note Cut the king off first.', 'shown under its comment: ' + (await page.textContent('.rd-bare')).replace(/\s+/g, ' '));
  await open(ID + '/2');
  ok(await areaText() === 'Cut the king off first.' && await page.locator('.rd-bare .mt-note').count() === 1, 'and after a reload');

  // ── another chapter has none of these; a refresh from Lichess leaves the side file be ──
  await open(ID + '/3');
  ok(await page.locator('.movetree .mt-note').count() === 0 && await page.locator('[data-note-add]').count() === 1, 'chapter 3 has no notes');
  ok((await chapterNotes(ID, 1)).length === 0 && (await chapterNotes(ID, 2)).length === 1, 'the notes are by chapter');

  // ── a save that fails says so ──
  await page.route('**/api/studies/*/notes', (route) => route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'That note is too much.' }) }));
  await goPath('3');
  await page.click('[data-note-add]');
  await page.keyboard.type('Will not save');
  await until(async () => /couldn't be saved/.test((await state()) || ''), 6000);
  ok((await state()) === 'Your note couldn\'t be saved: That note is too much.' && await page.getAttribute('[data-note-state]', 'role') === 'alert', 'the failure is said: ' + await state());
  await page.unroute('**/api/studies/*/notes');
  await page.keyboard.type('!');
  ok(await saved(), 'the next key sends it again');
  ok((await chapterNotes(ID, 3))[0]?.text === 'Will not save!', 'and it arrived');
  await area().fill('');
  ok(await saved(), 'cleared');

  // ── a save that fails after the reader moved on is not lost ──
  const toastText = () => page.evaluate(() => document.querySelector('.toast.on')?.textContent || '');
  const noteIn = async (n, text) => (await chapterNotes(ID, n)).find((x) => x.text === text);
  await open(ID + '/1/5');
  await page.route('**/api/studies/*/notes', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The server is busy.' }) }));
  await page.click('[data-note-add]');
  await page.keyboard.type('Kept for later');
  await page.keyboard.press('Escape');  // out of the text area, so → is the reader's
  await page.keyboard.press('ArrowRight');  // moving on sends the note first: it fails with its box gone
  await frames(page);
  ok(await cur() === '6', 'the reader moved on to ' + await cur());
  await until(async () => /couldn't be saved/.test(await toastText()), 6000);
  ok(await toastText() === 'Your note on 3. Bb5 couldn\'t be saved: The server is busy. It is kept and sent again.', 'a toast says so, with the server\'s sentence: ' + await toastText());
  ok((await grab('.movetree .mt-note[data-note="5"]')).map(words)[0] === 'Your note Kept for later', 'the tree still shows the note, which is still going to be saved');
  ok(!(await noteIn(1, 'Kept for later')), 'the server hasn\'t got it');
  // the server answers again: the note is sent again by itself, and the toast says it is saved
  await page.unroute('**/api/studies/*/notes');
  await until(async () => !!(await noteIn(1, 'Kept for later')), 20000);
  ok(!!(await noteIn(1, 'Kept for later')), 'later it was sent again and saved');
  await until(async () => /is saved now/.test(await toastText()), 6000);
  ok(await toastText() === 'Your note on 3. Bb5 is saved now.', 'and the toast says so: ' + await toastText());
  await open(ID + '/1/5');
  ok(await areaText() === 'Kept for later', 'a reload shows the note');
  // a refusal (a 400) can't be cured by trying again: said, and the tree goes back to what the server has
  await page.route('**/api/studies/*/notes', (route) => route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'That note is too much.' }) }));
  await area().fill('Refused text');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowRight');
  await frames(page);
  await until(async () => /couldn't be saved/.test(await toastText()), 6000);
  ok(await toastText() === 'Your note on 3. Bb5 couldn\'t be saved: That note is too much.', 'a refusal is said, with no promise to send it again: ' + await toastText());
  ok((await grab('.movetree .mt-note[data-note="5"]')).map(words)[0] === 'Your note Kept for later', 'the tree shows what the server has again');
  await page.unroute('**/api/studies/*/notes');
  await goPath('5');
  await area().fill('');
  ok(await saved(), 'cleared');
  ok(!(await noteIn(1, 'Kept for later')) && !(await noteIn(1, 'Refused text')), 'the server has neither');

  // ── the German words ──
  await api('/api/settings', { method: 'PATCH', body: { lang: 'de' } });
  await open(ID + '/1/5');
  ok((await page.textContent('[data-note-add]')) === 'Notiz hinzufügen', 'Add a note in German: ' + await page.textContent('[data-note-add]'));
  await page.click('[data-note-add]');
  ok(await boxTitle() === 'Deine Notiz zu 3. Bb5' && await page.getAttribute('[data-note-text]', 'placeholder') === 'Schreib auf, was du dir zu dieser Stellung merken willst …', 'the heading and the placeholder: ' + await boxTitle());
  await page.keyboard.type('Fesselt den Springer.');
  ok(await until(async () => (await state()) === 'Gespeichert', 8000), 'Gespeichert');
  ok((await page.textContent('.mt-note[data-note="5"] .mt-nl')) === 'Deine Notiz', 'the tree\'s label in German');
  await area().fill('');
  ok(await until(async () => (await state()) === 'Gespeichert', 8000), 'cleared');
  await api('/api/settings', { method: 'PATCH', body: { lang: 'en' } });

  // ── phone width ──
  await page.setViewportSize({ width: 390, height: 800 });
  await open(ID + '/1/5');
  await page.click('[data-note-add]');
  await page.keyboard.type('On a phone.');
  ok(await saved(), 'saved on a phone');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no sideways scroll');
  const box = await page.$eval('[data-note-text]', (e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, w: innerWidth }; });
  ok(box.left >= 0 && box.right <= box.w, 'the text area fits the screen: ' + JSON.stringify(box));
  await shot('notes-phone');
  await area().fill('');
  await saved();
  await wait(100);

  ok(errors.length === 0, 'no console errors or failed requests' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
