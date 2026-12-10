// The tour: screenshots of the main views in light and dark, and checks of fixes made in review. Run by run.js on the
// server the library suite just filled (it opens li-abcdEFGH); or: node tour.test.js <baseURL>
const { ok, done, until, launch, watch, api: pageApi } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const OUT = __dirname + '/shots/';  // gitignored

(async () => {
  const { browser, page } = await launch({ viewport: { width: 1360, height: 860 } });
  const errors = watch(page, { dialog: false });
  const api = (path, opt) => pageApi(page, path, opt);
  const center = (sq) => page.evaluate((sq) => {
    const b = document.querySelector('.board'), r = b.getBoundingClientRect(), black = b.dataset.orientation === 'black';
    const f = sq.charCodeAt(0) - 97, rk = +sq[1] - 1, x = black ? 7 - f : f, y = black ? rk : 7 - rk;
    return { x: r.left + (x + 0.5) * r.width / 8, y: r.top + (y + 0.5) * r.height / 8 };
  }, sq);
  const click = async (sq, opt) => { const p = await center(sq); await page.mouse.click(p.x, p.y, opt); await settled(); };
  // the board still once its move animations are over (after two frames, so a new one has started)
  const settled = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const tick = () => (document.querySelector('.board')?.getAnimations({ subtree: true }).length ? requestAnimationFrame(tick) : r());
    tick();
  }))));
  const pieceAt = (sq) => page.evaluate((sq) => {
    const b = document.querySelector('.board'), r = b.getBoundingClientRect(), black = b.dataset.orientation === 'black';
    const f = sq.charCodeAt(0) - 97, rk = +sq[1] - 1, x = black ? 7 - f : f, y = black ? rk : 7 - rk;
    for (const p of b.querySelectorAll('.pc:not(.out)')) {
      const pr = p.getBoundingClientRect();
      if (Math.abs(pr.left - (r.left + x * r.width / 8)) < 3 && Math.abs(pr.top - (r.top + y * r.height / 8)) < 3) return p.querySelector('use').getAttribute('href').split('#')[1];
    }
    return null;
  }, sq);

  await page.goto(BASE + '#/library');
  await page.waitForSelector('.lib-table');
  ok((await api('/api/play/current')).status === 204, 'no game in progress: 204');

  // ── motion off: a click-click capture (used to throw in the board) ──
  await api('/api/settings', { method: 'PATCH', body: { motion: 'off' } });
  await page.goto(BASE + '#/analyse/fen/' + encodeURIComponent('rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2'));
  await page.reload();
  await page.waitForSelector('.board .pc');
  await click('e4'); await click('d5');
  await page.waitForFunction(() => /exd5/.test(document.querySelector('.movelist')?.textContent || ''));
  ok(await pieceAt('d5') === 'wP' && await pieceAt('e4') === null, 'motion off: click-click capture exd5 is played');
  ok(/exd5/.test(await page.textContent('.movelist')), 'motion off: the capture is in the move list');
  await api('/api/settings', { method: 'PATCH', body: { motion: 'expressive' } });

  // ── Analyse: a Lichess game with clocks, a variation, the user's arrows ──
  await page.goto(BASE + '#/analyse/li-abcdEFGH');
  await page.reload();
  await page.waitForSelector('.movelist .ml-m');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await settled();
  // right-drag an arrow, then the Arrows button hides only the user's arrows
  const a = await center('g1'), b2 = await center('f3');
  await page.mouse.move(a.x, a.y); await page.mouse.down({ button: 'right' }); await page.mouse.move(b2.x, b2.y, { steps: 4 }); await page.mouse.up({ button: 'right' });
  const arrows = () => page.evaluate(() => document.querySelectorAll('.b-arrows .ar:not(.ar-preview):not(.ar-out)').length);
  await page.waitForFunction(() => document.querySelectorAll('.b-arrows .ar:not(.ar-preview):not(.ar-out)').length === 1);
  ok(await arrows() === 1, 'right-drag draws a user arrow');
  await page.click('[data-go="arrows"]');
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForFunction(() => document.querySelectorAll('.b-arrows .ar:not(.ar-preview):not(.ar-out)').length === 0 && document.querySelector('[data-go="arrows"]')?.getAttribute('aria-pressed') === 'false');
  ok(await arrows() === 0 && await page.getAttribute('[data-go="arrows"]', 'aria-pressed') === 'false', 'the Arrows button hides the user arrows (aria-pressed false)');
  await page.click('[data-go="arrows"]');
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForFunction(() => document.querySelectorAll('.b-arrows .ar:not(.ar-preview):not(.ar-out)').length === 1);
  ok(await arrows() === 1, 'pressed again it shows them');
  // a variation from ply 4: play a different move for White
  const fenNow = await page.evaluate(() => document.querySelector('.board .pc') && 1);
  const g = (await api('/api/games/li-abcdEFGH')).body;
  const next = g.plies[4].uci;
  const { Chess } = await page.evaluate(() => ({}));
  // pick any legal white move that isn't the game's: try a few
  let played = false;
  for (const [f, t] of [['b1', 'c3'], ['g1', 'f3'], ['a2', 'a3'], ['h2', 'h3']]) {
    if (f + t === next.slice(0, 4)) continue;
    if (!(await pieceAt(f))) continue;
    await click(f); await click(t);
    await until(async () => !!(await page.$('.ml-var')), 4000);
    if (await page.$('.ml-var')) { played = true; break; }
  }
  ok(played, 'a move off the game shows a variation row');
  ok(await page.$('.ml-vm.cur') && await page.$('.ml-m.from'), 'the variation move is inked and the mainline move framed');
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => !document.querySelector('.ml-vm.cur') && !document.querySelector('.ml-m.from') && !!document.querySelector('.ml-m.cur'));
  ok(!(await page.$('.ml-vm.cur')) && !(await page.$('.ml-m.from')) && await page.$('.ml-m.cur'), '← walks back into the mainline');
  await page.click('.ml-vm[data-vi="1"]');
  await page.waitForFunction(() => !!document.querySelector('.ml-vm.cur'));
  ok(await page.$('.ml-vm.cur'), 'a click on the variation move re-enters it');

  const shoot = async (name, ready = '.board', home = false) => {
    for (const theme of ['light', 'dark']) {
      await api('/api/settings', { method: 'PATCH', body: { theme } });
      await page.reload();
      await page.waitForSelector(ready, home ? { state: 'attached' } : {});
      await page.waitForLoadState('networkidle');
      if (home) {  // Home rests as the title alone: click the page, shoot the pieces mid-castling, then the finished board
        await page.mouse.click(420, 260);
        await until(async () => (await page.getAttribute('.hm', 'data-state')) === 'castling' && (await page.getAttribute('.hm', 'data-rook')) !== '', 8000, 40);
        await page.waitForTimeout(900);
        await page.screenshot({ path: OUT + name + '-hop-' + theme + '.png' });
        await until(async () => (await page.getAttribute('.hm', 'data-state')) === 'done', 12000, 80);
        await page.waitForTimeout(800);
      }
      else await settled();
      await page.screenshot({ path: OUT + name + '-' + theme + '.png' });
    }
  };
  // Analyse (variation is lost on reload: show the game at a ply)
  await page.goto(BASE + '#/analyse/li-abcdEFGH');
  await shoot('analyse', '.an-board .board');
  // put the analyse view mid-game with a variation for the dark shot again (no reload)
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  await settled();
  await click('b1'); await click('c3');
  await until(async () => !!(await page.$('.ml-var')), 4000);
  await page.screenshot({ path: OUT + 'analyse-variation-dark.png' });

  await page.goto(BASE + '#/home');
  await shoot('home', '.view-home .hm', true);  // clicked: the pieces on the move, then the finished board
  await page.goto(BASE + '#/library');
  await shoot('library', '.lib-table');
  await page.evaluate(() => document.getElementById('games').scrollIntoView({ behavior: 'instant' }));
  await page.waitForFunction(() => { const r = document.getElementById('games')?.getBoundingClientRect(); return r && r.top < innerHeight && r.bottom > 0; });
  await page.screenshot({ path: OUT + 'library-table-dark.png' });

  // Play mid-game: a timed game, a few moves in
  const put = await api('/api/play/current', { method: 'PUT', body: { white: 'Eric', black: 'Zak', opponent: 'friend', start: '', timeControl: { base: 300000, inc: 3000 }, options: { takebacks: true, autoFlip: false }, moves: ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'a7a6'], clocks: [300000, 299000, 296000, 290000, 288000, 281000, 284000, 270000, 280000, 262000], takebacks: 0, started: '' } });
  ok(put.status === 200, 'a game in progress saved');
  await page.goto(BASE + '#/play');
  await shoot('play', '.board');
  await page.goto(BASE + '#/editor/' + encodeURIComponent('r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4'));
  await shoot('editor', '.board');
  await page.goto(BASE + '#/settings');
  await shoot('settings', '.view-settings');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(BASE + '#/analyse/li-abcdEFGH');
  await page.waitForSelector('.an-board .board');
  await settled();
  await page.screenshot({ path: OUT + 'analyse-390-dark.png', fullPage: true });
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '390 px: no sideways scroll on Analyse');
  await page.goto(BASE + '#/play');
  await page.waitForSelector('.board');
  await settled();
  await page.screenshot({ path: OUT + 'play-390-dark.png', fullPage: true });
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '390 px: no sideways scroll on Play');
  await api('/api/play/current', { method: 'DELETE' });
  await api('/api/settings', { method: 'PATCH', body: { theme: 'system' } });

  ok(errors.length === 0, 'no console errors or failed requests' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  done();
})();
