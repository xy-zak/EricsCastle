// Analyse's move panel for a game with its own variations and comments (docs/STUDY.md, step 11b): the game's tree drawn with
// MoveTree in place of the MoveList. Run by run.js on a server with an EMPTY data folder (no fake sites, no engine); or:
// node analysetree.test.js <baseURL>.
//
// fixtures/analysetree.pgn: an annotated game (an opening comment, a NAG and a !? glyph, comments, two top-level
// variations, one with a variation inside it) and a plain one. Checks: the payload has the tree for the first and none for
// the second; the tree shown with the opening comment, its comments and glyphs, the variations as blocks and in
// parentheses, the book marks after the mainline moves, the MoveList hidden and the comment box under it empty; picking a
// mainline move, a saved variation's move and a move inside the variation's variation puts the board at that position
// (its FEN) and inks that move, and ← → step through the line and out of it, ⇤ ⇥ too; a move made on the board that no
// variation has: nothing inked in the tree, the line under it as one row with Save, Save makes it a top-level variation that is
// in the tree (and the row goes); Remove on a block (asking first) takes that variation out of the file and the tree, the
// cursor back at the game when it was inside it and where it was when not; the reload shows what is saved. A plain game still
// shows the MoveList with its saved variations (two that begin alike), Save and Remove as before. Console errors.
// Screenshots go to ./shots/.
const fs = require('fs');
const { ok, done, until, still, launch, watch, request, api, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const OUT = __dirname + '/shots/';  // gitignored
const PGN = fs.readFileSync(__dirname + '/fixtures/analysetree.pgn', 'utf8');

(async () => {
  const { browser, page } = await launch({ viewport: { width: 1280, height: 900 } });
  const errors = watch(page, { ignoreFailed: (url, text) => /\/ws$/.test(url) || text === 'net::ERR_ABORTED' });
  const shot = (name, opts = {}) => snap(page, OUT + name + '.png', opts);
  const flat = async (sel) => ((await page.textContent(sel).catch(() => '')) || '').replace(/\s+/g, ' ').trim();
  const count = (sel) => page.locator(sel).count();
  const cur = () => page.evaluate(() => document.querySelector('.an-moves .mt-m.cur')?.dataset.path ?? null);
  const curSan = () => page.evaluate(() => document.querySelector('.an-moves .mt-m.cur')?.firstChild?.textContent ?? null);
  const paths = () => page.evaluate(() => [...document.querySelectorAll('.an-moves .mt-m')].map((b) => b.dataset.path));
  const settle = () => page.evaluate(() => window.T.settled());
  const board = (fen) => page.evaluate((fen) => window.T.matches(fen), fen);
  const click = async (sq) => { const p = await page.evaluate((s) => window.T.center(s), sq); await page.mouse.click(p.x, p.y); await settle(); };
  const key = async (k) => { await page.keyboard.press(k); await settle(); };
  const toastText = () => page.locator('.toast').last().textContent();

  const installT = () => page.evaluate(() => {
    // what the board shows (square → piece), against a FEN; the stepping checks use it
    window.T = {
      board: () => document.querySelector('.an-board .board'),
      shown() {
        const b = this.board(), black = b.dataset.orientation === 'black', out = {};
        for (const el of b.querySelectorAll('.b-pieces .pc:not(.out)')) {
          const m = /translate\(([-\d.]+)%, ([-\d.]+)%\)/.exec(el.style.transform);
          const x = Math.round(+m[1] / 100), y = Math.round(+m[2] / 100);
          const sq = black ? 'hgfedcba'[x] + (y + 1) : 'abcdefgh'[x] + (8 - y);
          out[sq] = (out[sq] ? out[sq] + '+' : '') + el.querySelector('use').getAttribute('href').split('#')[1];
        }
        return out;
      },
      want(fen) {
        const out = {};
        fen.split(' ')[0].split('/').forEach((row, r) => {
          let f = 0;
          for (const ch of row) {
            if (/\d/.test(ch)) { f += +ch; continue; }
            out['abcdefgh'[f] + (8 - r)] = (ch === ch.toUpperCase() ? 'w' : 'b') + ch.toUpperCase();
            f++;
          }
        });
        return out;
      },
      matches(fen) {
        const a = this.want(fen), b = this.shown();
        const bad = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);
        return bad.length ? 'mismatch ' + bad.map((k) => `${k}:${a[k]}/${b[k]}`).join(' ') : 'same';
      },
      settled() {
        return new Promise((r) => {
          const t0 = performance.now();
          const tick = () => (this.board().getAnimations({ subtree: true }).length && performance.now() - t0 < 4000 ? requestAnimationFrame(tick) : r());
          tick();
        });
      },
      center(sq) {
        const b = this.board(), r = b.getBoundingClientRect(), s = r.width / 8, black = b.dataset.orientation === 'black';
        const f = sq.charCodeAt(0) - 97, rk = +sq[1] - 1;
        const x = black ? 7 - f : f, y = black ? rk : 7 - rk;
        return { x: r.left + (x + 0.5) * s, y: r.top + (y + 0.5) * s };
      },
    };
  });

  // ── the games ──
  const imp = await request(BASE, 'api/games/import', { method: 'POST', body: { pgn: PGN } });
  ok(imp.status === 200 && imp.body.added.length === 2 && imp.body.errors.length === 0, 'the fixture imports as two games: ' + JSON.stringify(imp.body));
  await page.goto(BASE);
  await page.waitForSelector('.tabs .tab');
  const idOf = async (q) => (await api(page, '/api/library?q=' + q)).body.rows[0].id;
  const A = await idOf('Arbor'), P = await idOf('Pat');
  const GA = (await api(page, '/api/games/' + A)).body, GP = (await api(page, '/api/games/' + P)).body;
  ok(GA.tree && GA.tree.comment === 'An annotated game for the tree.' && GA.tree.moves.length === 1, 'the annotated game\'s payload has its tree, with the opening comment');
  ok(!('tree' in GP) && GP.plies.length === 14, 'the plain game\'s has none');
  ok(GA.variations.length === 2 && GA.variations[0].at === 2 && GA.variations[1].at === 5 && GA.variations.map((v) => v.n).join() === '1,2', 'the two top-level variations are the saved ones (n 1 and 2): ' + JSON.stringify(GA.variations.map((v) => [v.at, v.n])));
  // a position of the tree by the SANs along it (each the child with that move)
  const fenOf = (...sans) => {
    let kids = GA.tree.moves, n = null;
    for (const s of sans) {
      n = kids.find((k) => k.san === s);
      if (!n) throw new Error('no ' + s + ' in ' + sans.join(' '));
      kids = n.children || [];
    }
    return n.fen;
  };

  // ── the tree ──
  await page.goto(BASE + '#/analyse/' + A);
  await page.waitForSelector('.an-moves.an-treeon .movetree .mt-m');
  await installT();
  await settle();
  await page.evaluate(() => document.activeElement?.blur());
  ok(!(await page.$('.an-moves .mt-intro')) && /An annotated game for the tree\./.test(await page.textContent('.an-info')), 'the opening comment is in "About this game", not again at the top of the tree');
  const comments = await page.$$eval('.an-moves .mt-c, .an-moves .mt-ic', (e) => e.map((x) => x.textContent.trim()));
  ok(['Develops with tempo.', 'Symmetrical.', 'A quiet line.', 'The Berlin.', 'Both sides are happy.'].every((c) => comments.includes(c)), 'every comment is in it: ' + comments.join(' | '));
  const glyphs = await page.$$eval('.an-moves .mt-g', (e) => e.map((x) => x.closest('.mt-m').firstChild.textContent + x.textContent));
  ok(glyphs.join() === 'e5!,a6!?', 'the glyphs after their moves: ' + glyphs);
  ok((await count('.an-moves .mt-var')) === 2, 'the two top-level variations are blocks');
  ok((await flat('.an-moves .mt-var')).includes('Bc4') && /\(.*Bc5.*c3.*\)/.test(await flat('.an-moves .mt-var')), 'a variation\'s own variation is in parentheses inside its block: ' + await flat('.an-moves .mt-var'));
  ok(await page.locator('.an-moves .movelist').isHidden() && (await count('.an-moves .ml-grid')) === 0, 'the move list is hidden, and holds no mainline');
  ok((await count('.an-moves .mt-vbtn')) === 2 && (await flat('.an-moves .mt-vbtn')) === 'Remove', 'each block ends with Remove');
  ok((await count('.an-moves [data-path="1"] .lab-mark')) === 1 && (await count('.an-moves [data-path="2.v1"] .lab-mark')) === 0, 'the book mark follows a mainline move (the analysis\'s labels), none a variation\'s');
  ok(await page.isHidden('[data-note]'), 'the comment box under the move list is empty');
  ok((await cur()) === null, 'nothing is inked at the start');
  await shot('analysetree-start');

  // ── picking and stepping: the mainline ──
  await key('ArrowRight');
  await key('ArrowRight');
  await key('ArrowRight');
  ok((await cur()) === '3' && (await curSan()) === 'Nf3' && (await board(fenOf('e4', 'e5', 'Nf3'))) === 'same', '→ three times: Nf3 inked, the board there');
  ok(await page.isHidden('[data-note]'), 'its comment is in the tree: none under the move list');
  await page.click('.an-moves [data-path="4"]');
  await settle();
  ok((await cur()) === '4' && (await board(fenOf('e4', 'e5', 'Nf3', 'Nc6'))) === 'same', 'a click on Nc6: inked, the board there');
  await key('ArrowRight');
  ok((await cur()) === '5', '→ goes on along the mainline');
  await key('ArrowLeft');
  await key('ArrowLeft');
  ok((await cur()) === '3', '← goes back');
  await key('End');
  ok((await cur()) === '10' && (await board(fenOf('e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7'))) === 'same', 'End: the last move');
  await key('Home');
  ok((await cur()) === null && (await board(GA.start)) === 'same', 'Home: the start, nothing inked');

  // ── a top-level variation's move ──
  await page.click('.an-moves .mt-var [data-path="2.v1"]');
  await settle();
  ok((await cur()) === '2.v1' && (await curSan()) === 'Bc4' && (await board(fenOf('e4', 'e5', 'Bc4'))) === 'same', 'a click on Bc4 in the first variation: inked, the board there');
  ok(await page.isVisible('[data-varrow]') && (await count('.an-moves .ml-var')) === 0, 'Analyse says it is in a variation, and the tree has it: no row of its own');
  await key('ArrowRight');
  ok((await curSan()) === 'Nf6' && (await board(fenOf('e4', 'e5', 'Bc4', 'Nf6'))) === 'same', '→ plays on along the variation (Nf6)');
  await key('ArrowRight');
  ok((await curSan()) === 'd3' && (await board(fenOf('e4', 'e5', 'Bc4', 'Nf6', 'd3'))) === 'same', '→ again (d3)');
  await key('ArrowRight');
  ok((await curSan()) === 'd3', '→ at the variation\'s end stays');
  await key('ArrowLeft');
  await key('ArrowLeft');
  await key('ArrowLeft');
  ok((await cur()) === '2' && !(await page.isVisible('[data-varrow]')) && (await board(fenOf('e4', 'e5'))) === 'same', '← three times leaves it to the mainline move it replaces (e5)');
  await page.click('.an-moves [data-path="5.v1"]');
  await settle();
  ok((await curSan()) === 'Nf6' && (await board(fenOf('e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'Nf6'))) === 'same', 'the second variation (3... Nf6): its move, the board there');

  // ── a move inside the variation's variation ──
  await page.click('.an-moves [data-path="2.v1.v1"]');
  await settle();
  ok((await curSan()) === 'Bc5' && (await board(fenOf('e4', 'e5', 'Bc4', 'Bc5'))) === 'same', 'a click on Bc5, inside the variation: inked, the board there');
  ok((await count('.an-moves .ml-var')) === 0 && await page.isVisible('[data-varrow]'), 'it is in the tree: no row under it');
  await key('ArrowRight');
  ok((await curSan()) === 'c3' && (await board(fenOf('e4', 'e5', 'Bc4', 'Bc5', 'c3'))) === 'same', '→ plays its own line (c3)');
  await key('ArrowLeft');
  await key('ArrowLeft');
  ok((await curSan()) === 'Bc4' && (await board(fenOf('e4', 'e5', 'Bc4'))) === 'same', '← ← walks out of it onto the move it leaves from (Bc4, the variation it is inside)');
  await key('ArrowLeft');
  ok((await cur()) === '2', '← once more: the game');
  await shot('analysetree-nested');

  // ── a move made on the board that no variation has ──
  const D4 = 'rnbqkbnr/pppp1ppp/8/4p3/3PP3/8/PPP2PPP/RNBQKBNR b KQkq - 0 2';  // after 1. e4 e5 2. d4
  await click('d2');
  await click('d4');
  ok((await board(D4)) === 'same', 'the board shows 1. e4 e5 2. d4');
  ok((await cur()) === null, 'a move off the tree: nothing is inked in it');
  const rowText = () => page.evaluate(() => [...document.querySelectorAll('.an-moves .ml-var > :not(.ml-vact)')].map((e) => e.textContent).join(''));
  ok((await count('.an-moves .ml-var')) === 1 && (await rowText()) === '2.d4' && (await flat('.an-moves .ml-vact')) === 'Save variation', 'the line is one row under the tree, "2.d4", with Save variation: ' + await rowText());
  ok(await page.locator('.an-moves .movelist').isVisible() && (await count('.an-moves .ml-vm.cur')) === 1, 'its move is the inked one');
  await shot('analysetree-explore');
  // stepping back into the tree and out again
  await key('ArrowLeft');
  ok((await cur()) === '2' && (await count('.an-moves .ml-var')) === 1, '← to e5: inked in the tree, the row stays');
  await page.click('.an-moves .ml-vm');
  await settle();
  ok((await cur()) === null && (await count('.an-moves .ml-vm.cur')) === 1, 'a click on the row\'s move: it is inked, the tree\'s ink is gone');
  // Save
  const saved = page.waitForResponse((r) => r.request().method() === 'POST' && /\/variations$/.test(r.url()));
  await page.click('.an-moves .ml-vact');
  ok((await saved).status() === 200, 'Save variation posts it');
  await page.waitForFunction(() => document.querySelectorAll('.an-moves .mt-var').length === 3);
  ok((await count('.an-moves .ml-var')) === 0 && await page.locator('.an-moves .movelist').isHidden(), 'saved: the row is gone');
  ok((await toastText()) === 'Variation saved', 'and a toast says so');
  const blocks = await page.$$eval('.an-moves .mt-var', (b) => b.map((x) => x.querySelector('.mt-m')?.dataset.path + ':' + x.querySelector('.mt-m').firstChild.textContent));
  ok(blocks.length === 3 && blocks.includes('2.v1:Bc4') && blocks.some((b) => /:d4$/.test(b)), 'the new variation is a block in the tree: ' + blocks);
  ok((await curSan()) === 'd4' && (await board(D4)) === 'same', 'and its move is inked');
  const GB = (await api(page, '/api/games/' + A)).body;
  ok(GB.variations.length === 3 && GB.tree.moves[0].children[0].children.length === 3, 'the file has three top-level variations (and e5 three alternatives to Nf3 in the tree)');
  const dRav = GB.tree.moves[0].children[0].children.find((n) => n.san === 'd4').rav;
  await shot('analysetree-saved');

  // ── Remove: the variation the cursor is in ──
  await page.click(`.an-moves .mt-vbtn[data-rav="${dRav}"]`);
  await page.waitForSelector('dialog[open] .ask-row .do.stop');
  await page.click('dialog[open] .ask-row .bk');  // Cancel
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  ok((await count('.an-moves .mt-var')) === 3, 'Remove asks first: Cancel leaves it');
  await page.click(`.an-moves .mt-vbtn[data-rav="${dRav}"]`);
  await page.waitForSelector('dialog[open] .ask-row .do.stop');
  await page.click('dialog[open] .ask-row .do.stop');
  await page.waitForFunction(() => document.querySelectorAll('.an-moves .mt-var').length === 2);
  ok((await cur()) === '2' && (await board(fenOf('e4', 'e5'))) === 'same' && !(await page.isVisible('[data-varrow]')), 'removed: the cursor, which was in it, is back at the game (e5)');
  ok((await api(page, '/api/games/' + A)).body.variations.length === 2, 'the file has two again');
  ok((await toastText()) === 'Variation removed', 'and a toast says so');

  // ── Remove: another variation, the cursor stays ──
  await page.click('.an-moves [data-path="2.v1"]');
  await settle();
  await key('ArrowRight');
  const before = await curSan();
  await page.click('.an-moves .mt-vbtn[data-rav="2"]');
  await page.waitForSelector('dialog[open] .ask-row .do.stop');
  await page.click('dialog[open] .ask-row .do.stop');
  await page.waitForFunction(() => document.querySelectorAll('.an-moves .mt-var').length === 1);
  ok((await curSan()) === before && before === 'Nf6' && (await cur()) === '2.v1.1' && (await board(fenOf('e4', 'e5', 'Bc4', 'Nf6'))) === 'same', 'removing the other variation leaves the cursor where it was (Bc4 line, Nf6)');
  const left = (await api(page, '/api/games/' + A)).body;
  ok(left.variations.length === 1 && left.variations[0].n === 1 && left.tree, 'one variation left, the game is annotated still');
  await page.reload();
  await page.waitForSelector('.an-moves.an-treeon .movetree .mt-m');
  await installT();
  await settle();
  ok((await count('.an-moves .mt-var')) === 1 && (await curSan()) === 'Nf6' && (await cur()) === '2.v1.1', 'a reload shows what is saved, and the place kept');
  await page.click('.an-moves .mt-vbtn[data-rav="1"]');
  await page.waitForSelector('dialog[open] .ask-row .do.stop');
  await page.click('dialog[open] .ask-row .do.stop');
  await page.waitForFunction(() => document.querySelectorAll('.an-moves .mt-var').length === 0);
  ok((await cur()) === '2' && (await count('.an-moves .mt-vbtn')) === 0, 'the last one removed: back at the game, no blocks left; the game stays annotated (its comments)');
  ok((await count('.an-moves .movetree')) === 1, 'the tree is still shown');

  // ── two saved variations that begin alike: one block in the tree (the first's rav on it), the second found inside it ──
  for (const moves of [['f1c4', 'g8f6'], ['f1c4', 'f8c5', 'c2c3']]) {
    ok((await api(page, `/api/games/${A}/variations`, { method: 'POST', body: { at: 2, moves } })).status === 200, 'saved 2.' + moves.join(' '));
  }
  await page.reload();
  await page.waitForSelector('.an-moves.an-treeon .movetree .mt-m');
  await installT();
  await settle();
  ok((await count('.an-moves .mt-var')) === 1, 'they are one block in the tree');
  await page.locator('.an-moves .mt-var .mt-m', { hasText: /^c3/ }).first().click();
  await settle();
  ok((await curSan()) === 'c3' && (await board(fenOf('e4', 'e5', 'Bc4', 'Bc5', 'c3'))) === 'same', 'the second one\'s last move, picked in the block: inked, the board there');
  ok((await count('.an-moves .ml-var')) === 0 || await page.locator('.an-moves .movelist').isHidden(), 'and it is not shown again as a row under the tree (it is in the game)');
  await key('ArrowLeft');
  ok((await curSan()) === 'Bc5', '← steps back inside the block');

  // ── a plain game: the MoveList, as before ──
  await page.goto(BASE + '#/analyse/' + P);
  await page.waitForSelector('.an-moves .ml-grid');
  await installT();
  ok((await count('.an-moves .movetree')) === 0 && (await count('.an-moves.an-treeon')) === 0 && await page.locator('.an-moves .movelist').isVisible(), 'a game with no annotations: the move list, no tree');
  for (const moves of [['g8f6', 'c2c4'], ['g8f6', 'g1f3']]) {  // saved variations that begin alike
    ok((await api(page, `/api/games/${P}/variations`, { method: 'POST', body: { at: 1, moves } })).status === 200, 'saved ' + moves);
  }
  await page.reload();
  await page.waitForSelector('.an-moves .ml-grid');
  await installT();
  ok((await count('.an-moves .movetree')) === 0 && (await count('.an-moves .ml-var')) === 2, 'two saved variations that begin alike: still the move list, two rows (no tree)');
  await page.click('.an-moves .ml-var:first-of-type .ml-vm');
  await settle();
  ok((await flat('.an-moves .ml-var[data-cur] .ml-vact')) === 'Remove', 'a saved variation picked: Remove in its row');
  await page.click('.an-moves .ml-var[data-cur] .ml-vact');
  await page.waitForSelector('dialog[open] .ask-row .do.stop');
  await page.click('dialog[open] .ask-row .do.stop');
  await page.waitForFunction(() => document.querySelectorAll('.an-moves .ml-var').length === 1);
  ok((await api(page, '/api/games/' + P)).body.variations.length === 1, 'Remove from the move list takes it out of the file');
  await key('Home');
  await click('e2');
  await click('e4');
  ok((await flat('.an-moves .ml-var[data-cur] .ml-vact')) === 'Save variation', 'a new move: its row offers Save variation');
  await page.click('.an-moves .ml-var[data-cur] .ml-vact');
  await page.waitForFunction(() => document.querySelectorAll('.an-moves .ml-var').length === 2);
  ok((await api(page, '/api/games/' + P)).body.variations.length === 2 && (await count('.an-moves .movetree')) === 0, 'Save from the move list saves it, and the game still has no tree');
  await shot('analysetree-plain');

  // ── phone width, dark ──
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(BASE + '#/analyse/' + A);
  await page.waitForSelector('.an-moves.an-treeon .movetree .mt-m');
  await still(page);
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'at 390 px nothing overflows sideways');
  await shot('analysetree-phone');

  ok(errors.length === 0, 'no console errors: ' + errors.join(' | '));
  await browser.close();
  done();
})().catch((e) => { console.error(e); process.exit(1); });
