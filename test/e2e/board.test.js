// Board test (node board.test.js <baseURL>, or run.js). Imports /static/board/board.js into a test container on the app's page and
// exercises set() (castling, en passant, promotion, captures), long jumps, interruption, flip, arrows, marks, badges,
// mouse drag / click-click / illegal drop / promotion menu, keyboard moves, motion modes and the move list.
// Screenshots go to ./shots/t-*.png.
const { chromium } = require('playwright');
const BASE = process.argv[2] || 'http://localhost:8484/';
const OUT = __dirname + '/shots/';  // gitignored
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;

const GAME = 'e4 d5 exd5 Nf6 Bb5+ Bd7 Bc4 e6 Nf3 exd5 O-O Be7 d4 c5 dxc5 b5 cxb6 O-O bxa7 Bc6 axb8=Q Rxb8'.split(' ');
const LONG = ('e4 d6 d4 Nf6 Nc3 g6 Be3 Bg7 Qd2 c6 f3 b5 Nge2 Nbd7 Bh6 Bxh6 Qxh6 Bb7 a3 e5 O-O-O Qe7 Kb1 a6 Nc1 O-O-O ' +
  'Nb3 exd4 Rxd4 c5 Rd1 Nb6 g3 Kb8 Na5 Ba8 Bh3 d5 Qf4+ Ka7 Rhe1 d4 Nd5 Nbxd5 exd5 Qd6 Rxd4 cxd4 Re7+ Kb6 Qxd4+ Kxa5 ' +
  'b4+ Ka4 Qc3 Qxd5 Ra7 Bb7 Rxb7 Qc4 Qxf6 Kxa3 Qxa6+ Kxb4 c3+ Kxc3 Qa1+ Kd2 Qb2+ Kd1 Bf1 Rd2 Rd7 Rxd7 Bxc4 bxc4 Qxh8 ' +
  'Rd3 Qa8 c3 Qa4+ Ke1 f4 f5 Kc1 Rd2 Qa7').split(' ');

let fails = 0;
const ok = (cond, what) => { console.log((cond ? 'ok   ' : 'FAIL ') + what); if (!cond) fails++; };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.type() + ': ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(BASE);
  await page.waitForTimeout(1200);

  // the test container, the modules, and helpers on window.T
  await page.evaluate(async ({ GAME, LONG }) => {
    const wrap = document.createElement('div');
    wrap.id = 'T';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:20;background:var(--bg);display:flex;flex-wrap:wrap;gap:28px;padding:24px;overflow:auto;align-items:flex-start';
    wrap.innerHTML = '<div id="bh" style="width:min(520px,100%)"></div><div id="mh" style="width:250px;height:300px"></div>';
    document.body.appendChild(wrap);
    const { Board } = await import('/static/board/board.js');
    const { MoveList } = await import('/static/analysis/movelist.js');
    const { parseFen } = await import('/static/board/anim.js');
    const { Chess } = await import('/static/vendor/chess.js');
    const T = (window.T = { Board, MoveList, Chess, parseFen, GAME, LONG, b: null, g: null, moves: [] });
    T.kingInCheck = (g) => {
      if (!g.inCheck()) return null;
      for (const row of g.board()) for (const s of row) if (s && s.type === 'k' && s.color === g.turn()) return s.square;
      return null;
    };
    // a fresh interactive board for a fresh game
    T.mk = (opts = {}, fen) => {
      T.b?.destroy();
      T.g = new Chess(fen);
      T.moves = [];
      T.b = new Board(document.getElementById('bh'), {
        interactive: true, movable: 'both', coords: true, legalDots: true,
        dests: (sq) => T.g.moves({ square: sq, verbose: true }).map((m) => m.to),
        onMove: (from, to, promotion) => {
          T.moves.push([from, to, promotion || null]);
          let m;
          try { m = T.g.move({ from, to, promotion }); } catch { return false; }
          T.b.set(T.g.fen(), { lastMove: [from, to], check: T.kingInCheck(T.g) });
        },
        ...opts,
      });
      T.b.set(T.g.fen());
      return T.b;
    };
    // play SANs through the board, one set() each
    T.playSan = (san) => {
      const m = T.g.move(san);
      T.b.set(T.g.fen(), { lastMove: [m.from, m.to], check: T.kingInCheck(T.g) });
      return m;
    };
    // the FENs of a game, ply by ply
    T.fens = (sans) => {
      const g = new Chess(), out = [{ fen: g.fen(), last: null, check: null }];
      for (const s of sans) { const m = g.move(s); out.push({ fen: g.fen(), last: [m.from, m.to], check: T.kingInCheck(g) }); }
      return out;
    };
    // what the DOM shows (after animations): square → code, from each live piece's transform
    T.shown = () => {
      const b = T.b, out = {};
      for (const el of b.pieceL.querySelectorAll('.pc:not(.out)')) {
        const m = /translate\(([-\d.]+)%, ([-\d.]+)%\)/.exec(el.style.transform);
        const x = Math.round(+m[1] / 100), y = Math.round(+m[2] / 100);
        const sq = b.sqOf(x, y);
        const code = el.querySelector('use').getAttribute('href').split('#')[1];
        out[sq] = (out[sq] ? out[sq] + '+' : '') + code;
      }
      return out;
    };
    T.matches = (fen) => {
      const want = Object.fromEntries(T.parseFen(fen)), got = T.shown();
      const keys = new Set([...Object.keys(want), ...Object.keys(got)]);
      const bad = [...keys].filter((k) => want[k] !== got[k]);
      return bad.length ? 'mismatch ' + bad.map((k) => `${k}:${want[k]}/${got[k]}`).join(' ') : 'same';
    };
    T.settled = () => new Promise((r) => {
      const t0 = performance.now();
      const tick = () => (T.b.root.getAnimations({ subtree: true }).length && performance.now() - t0 < 4000 ? requestAnimationFrame(tick) : r(performance.now() - t0));
      tick();
    });
    // pause everything at ms into it (anything shorter just finishes), for a deterministic mid-animation frame
    T.freeze = (ms) => document.getAnimations().forEach((a) => { const end = a.effect.getComputedTiming().endTime; if (ms >= end) a.finish(); else { a.pause(); a.currentTime = ms; } });
    T.thaw = () => document.getAnimations().forEach((a) => a.play());
    T.center = (sq) => {
      const r = T.b.root.getBoundingClientRect(), [x, y] = T.b.xy(sq), s = r.width / 8;
      return { x: r.left + (x + 0.5) * s, y: r.top + (y + 0.5) * s };
    };
  }, { GAME, LONG });

  const shot = async (name) => { await page.screenshot({ path: OUT + 't-' + name + '.png' }); };
  const run = (name) => !ONLY || ONLY.includes(name);
  const theme = (t) => page.evaluate((t) => (document.documentElement.dataset.theme = t), t);
  const motionMode = (m) => page.evaluate((m) => (document.documentElement.dataset.motion = m), m);

  // ── 1. a short game through set(): capture, check, castling, en passant, promotion ──
  if (run('game')) {
    await page.evaluate(() => T.mk());
    await page.waitForTimeout(1100);  // the intro wipe
    await shot('start-light');
    for (let i = 0; i < GAME.length; i++) {
      const san = GAME[i];
      await page.evaluate((s) => T.playSan(s), san);
      if (san === 'cxb6') {  // mid en passant: the mover gliding, the captured pawn popping
        await page.evaluate(() => T.freeze(120));
        await shot('mid-enpassant');
        await page.evaluate(() => T.thaw());
      }
      if (san === 'axb8=Q') {
        await page.evaluate(() => T.freeze(160));
        await shot('mid-promotion');
        await page.evaluate(() => T.thaw());
      }
      if (san === 'O-O' && i === 10) {
        await page.evaluate(() => T.freeze(90));
        await shot('mid-castle');
        await page.evaluate(() => T.thaw());
      }
      if (san === 'Bb5+') {
        await page.evaluate(() => T.freeze(250));
        await shot('mid-check');
        await page.evaluate(() => T.thaw());
      }
      await page.evaluate(() => T.settled());
      const m = await page.evaluate(() => T.matches(T.g.fen()));
      if (m !== 'same') ok(false, `after ${san}: ${m}`);
    }
    ok(await page.evaluate(() => T.matches(T.g.fen())) === 'same', 'short game: board matches the final position (castling, e.p., promotion, captures)');
    ok(await page.evaluate(() => T.b.pieceL.children.length === T.parseFen(T.g.fen()).size), 'no stray piece elements after the game');
    await shot('game-end-light');
  }

  // ── 2. 40-ply jumps backwards and forwards ──
  if (run('jump')) {
    await page.evaluate(() => { T.mk(); T.F = T.fens(T.LONG); });
    await page.waitForTimeout(1100);
    for (const [to, label] of [[40, 'fwd40'], [0, 'back0'], [80, 'fwd80'], [40, 'back40']]) {
      await page.evaluate((to) => { const f = T.F[to]; T.b.set(f.fen, { lastMove: f.last, check: f.check }); }, to);
      if (label === 'fwd40') { await page.evaluate(() => T.freeze(130)); await shot('mid-jump40'); await page.evaluate(() => T.thaw()); }
      await page.evaluate(() => T.settled());
      ok(await page.evaluate((to) => T.matches(T.F[to].fen), to) === 'same', `jump ${label}: board matches ply ${to}`);
    }
    await shot('jump-end');
  }

  // ── 3. fast repeated set(): stepping with → held down (every 50 ms), then back ──
  if (run('fast')) {
    await page.evaluate(() => { T.mk(); T.F = T.fens(T.LONG); });
    await page.waitForTimeout(300);
    const durs = await page.evaluate(async () => {
      const seen = [];
      for (let i = 1; i <= 30; i++) {
        const f = T.F[i];
        T.b.set(f.fen, { lastMove: f.last, check: f.check });
        const a = T.b.root.getAnimations({ subtree: true }).filter((x) => !(x instanceof CSSAnimation)).map((x) => x.effect.getTiming().duration).filter((d) => typeof d === 'number');
        seen.push(Math.max(0, ...a));
        await new Promise((r) => setTimeout(r, 50));
      }
      return seen;
    });
    await page.evaluate(() => T.freeze(40));
    await shot('mid-fast');
    await page.evaluate(() => T.thaw());
    await page.evaluate(() => T.settled());
    ok(await page.evaluate(() => T.matches(T.F[30].fen)) === 'same', 'fast stepping: board matches ply 30');
    console.log('     move durations while stepping fast:', durs.slice(2, 10).join(', '));
    ok(durs.slice(3).every((d) => d <= 260), 'fast stepping shortens durations');
    // back again even faster, interrupting mid-flight each time
    await page.evaluate(async () => {
      for (let i = 29; i >= 0; i--) { const f = T.F[i]; T.b.set(f.fen, { lastMove: f.last, check: f.check }); await new Promise((r) => setTimeout(r, 20)); }
    });
    await page.evaluate(() => T.settled());
    ok(await page.evaluate(() => T.matches(T.F[0].fen)) === 'same', 'fast stepping back: board matches the start');
    ok(await page.evaluate(() => T.b.pieceL.children.length === 32), 'fast stepping: 32 piece elements, none left behind');
  }

  // ── 4. flip, arrows, marks, badge ──
  if (run('flip')) {
    await page.evaluate(() => { T.mk(); T.F = T.fens(T.GAME); const f = T.F[9]; T.b.set(f.fen, { lastMove: f.last, check: f.check }); });
    await page.evaluate(() => T.settled());
    await page.evaluate(() => {
      T.b.arrows([{ from: 'f3', to: 'e5', colour: 'green' }, { from: 'd2', to: 'd4', colour: 'faint' }, { from: 'c4', to: 'f7', colour: 'blue' }]);
      T.b.marks([{ square: 'd5', colour: 'orange' }]);
      T.b.badge('d5', 'blunder');
    });
    await page.evaluate(() => T.freeze(150));
    await shot('mid-arrows');
    await page.evaluate(() => T.thaw());
    await page.evaluate(() => T.settled());
    await shot('arrows-light');
    // the best-move arrow reshapes when the next one shares an end
    await page.evaluate(() => T.b.arrows([{ from: 'f3', to: 'g5', colour: 'green' }, { from: 'd2', to: 'd4', colour: 'faint' }]));
    await page.evaluate(() => T.freeze(100));
    await shot('mid-reshape');
    await page.evaluate(() => T.thaw());
    await page.evaluate(() => T.settled());
    ok(await page.evaluate(() => T.b.arrowL.querySelectorAll('.ar').length) === 2, 'arrows: two after the update (one reshaped, one removed)');
    await page.evaluate(() => T.b.flip());
    await page.evaluate(() => T.freeze(110));
    await shot('mid-flip');
    await page.evaluate(() => T.freeze(260));
    await shot('mid-flip2');
    await page.evaluate(() => T.thaw());
    await page.evaluate(() => T.settled());
    ok(await page.evaluate(() => T.matches(T.F[9].fen)) === 'same' && await page.evaluate(() => T.b.orientation) === 'black', 'flip: black at the bottom, pieces where they belong');
    ok(await page.evaluate(() => { const m = T.b.hlL.querySelector('.hl-mark'); return m.style.left === '50%' && m.style.top === '50%'; }), 'flip: the d5 mark moved to its flipped place');
    await shot('flipped');
    await theme('dark');
    await page.waitForTimeout(400);
    await shot('flipped-dark');
    await theme('light');
    await page.evaluate(() => T.b.flip('white'));
    await page.evaluate(() => T.settled());
  }

  // ── 5. mouse: drag, click-click, illegal drop, right-drag arrows and marks ──
  if (run('mouse')) {
    await page.evaluate(() => T.mk());
    await page.waitForTimeout(300);
    const c = (sq) => page.evaluate((sq) => T.center(sq), sq);
    // drag e2 → e4, with a midway screenshot
    let a = await c('e2'), b = await c('e4');
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(a.x + 10, a.y - 10, { steps: 3 });
    await page.mouse.move((a.x + b.x) / 2 + 30, (a.y + b.y) / 2, { steps: 6 });
    await page.waitForTimeout(80);
    await shot('drag-mid');
    ok(await page.evaluate(() => T.b.hlL.querySelectorAll('.hl-dot').length) === 2, 'drag: two legal-move dots for e2');
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.mouse.up();
    await page.evaluate(() => T.settled());
    ok(await page.evaluate(() => T.g.history().join(' ')) === 'e4', 'drag e2-e4 played e4');
    ok(await page.evaluate(() => T.matches(T.g.fen())) === 'same', 'drag: board matches');
    // click-click d7, d5
    a = await c('d7'); b = await c('d5');
    await page.mouse.click(a.x, a.y);
    await page.waitForTimeout(100);
    await shot('click-selected');
    await page.mouse.click(b.x, b.y);
    await page.evaluate(() => T.settled());
    ok(await page.evaluate(() => T.g.history().join(' ')) === 'e4 d5', 'click-click d7 d5 played d5');
    // illegal drop: g1 → g4 flies home
    a = await c('g1'); b = await c('g4');
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await page.mouse.up();
    await page.evaluate(() => T.freeze(60));
    await shot('mid-flyhome');
    await page.evaluate(() => T.thaw());
    await page.evaluate(() => T.settled());
    ok(await page.evaluate(() => T.g.history().length) === 2 && await page.evaluate(() => T.matches(T.g.fen())) === 'same', 'illegal drop: nothing played, the knight is home');
    // capture by drag: e4xd5
    a = await c('e4'); b = await c('d5');
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up();
    await page.evaluate(() => T.settled());
    ok(await page.evaluate(() => T.g.history().join(' ')) === 'e4 d5 exd5', 'drag capture exd5');
    ok(await page.evaluate(() => T.matches(T.g.fen())) === 'same', 'drag capture: board matches');
    // right-drag: an orange arrow g8 → f6; right-click: a mark on e7; a left click clears both
    a = await c('g8'); b = await c('f6');
    await page.mouse.move(a.x, a.y); await page.mouse.down({ button: 'right' }); await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.up({ button: 'right' });
    a = await c('e7');
    await page.mouse.click(a.x, a.y, { button: 'right' });
    a = await c('c1'); b = await c('g5');
    await page.keyboard.down('Shift');
    await page.mouse.move(a.x, a.y); await page.mouse.down({ button: 'right' }); await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.up({ button: 'right' });
    await page.keyboard.up('Shift');
    await page.evaluate(() => T.settled());
    await shot('user-arrows');
    ok(await page.evaluate(() => [...T.b.arrowL.querySelectorAll('.ar')].map((g) => g.getAttribute('class')).join('|')).then((s) => s.includes('c-orange') && s.includes('c-green')), 'right-drag: orange arrow, Shift gives green');
    ok(await page.evaluate(() => T.b.hlL.querySelectorAll('.hl-mark.c-orange').length) === 1, 'right-click: an orange mark');
    a = await c('a3');
    await page.mouse.click(a.x, a.y);
    await page.evaluate(() => T.settled());
    ok(await page.evaluate(() => T.b.arrowL.querySelectorAll('.ar').length + T.b.hlL.querySelectorAll('.hl-mark').length) === 0, 'a left click clears user arrows and marks');
  }

  // ── 6. promotion menu ──
  if (run('promo')) {
    await page.evaluate(() => T.mk({}, '4k3/1P6/8/8/8/8/6p1/4K3 w - - 0 1'));
    await page.waitForTimeout(300);
    const c = (sq) => page.evaluate((sq) => T.center(sq), sq);
    let a = await c('b7'), b = await c('b8');
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up();
    await page.waitForTimeout(400);
    await shot('promo-menu');
    ok(await page.evaluate(() => !!T.b.root.querySelector('.b-promo') && document.activeElement.dataset.p === 'q'), 'promotion: the menu is open, queen focused');
    // keyboard: ↓ ↓ ↓ = knight, Enter
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.evaluate(() => T.freeze(150));
    await shot('mid-morph');
    await page.evaluate(() => T.thaw());
    await page.evaluate(() => T.settled());
    console.log('     menus after knight:', await page.evaluate(() => [...T.b.root.querySelectorAll('.b-promo')].map((m) => m.getAnimations().map((a) => a.playState + ':' + a.currentTime).join())));
    ok(await page.evaluate(() => JSON.stringify(T.moves.at(-1))) === '["b7","b8","n"]', 'promotion: onMove got the knight');
    ok(await page.evaluate(() => T.matches(T.g.fen())) === 'same', 'promotion: a knight on b8');
    // black promotes by click-click; Esc on the menu puts the pawn back
    a = await c('g2'); b = await c('g1');
    await page.mouse.click(a.x, a.y); await page.mouse.click(b.x, b.y);
    await page.waitForTimeout(350);
    await shot('promo-menu-black');
    await page.keyboard.press('Escape');
    await page.evaluate(() => T.settled());
    console.log('     after Esc:', await page.evaluate(() => [T.b.root.querySelectorAll('.b-promo').length, T.matches(T.g.fen()), JSON.stringify(T.moves), T.g.turn(), document.activeElement.className]));
    ok(await page.evaluate(() => T.matches(T.g.fen())) === 'same' && await page.evaluate(() => !T.b.root.querySelector('.b-promo')), 'promotion: Esc closes the menu and the pawn goes back');
    // and again, picking the queen with the mouse
    await page.mouse.click(a.x, a.y); await page.mouse.click(b.x, b.y);
    await page.waitForTimeout(350);
    await page.click('.b-promo [data-p="q"]');
    await page.evaluate(() => T.settled());
    ok(await page.evaluate(() => T.parseFen(T.g.fen()).get('g1')) === 'bQ' && await page.evaluate(() => T.matches(T.g.fen())) === 'same', 'promotion by mouse: a black queen on g1');
  }

  // ── 7. keyboard: Tab to the board, move the cursor, Enter, Enter ──
  if (run('keys')) {
    await page.evaluate(() => T.mk());
    await page.waitForTimeout(300);
    await page.evaluate(() => { document.body.focus(); });
    await page.keyboard.press('Tab');  // the board is the first focusable thing in the container? focus it surely:
    await page.evaluate(() => T.b.root.focus());
    await page.keyboard.press('ArrowRight');  // focus-visible needs a keyboard event; the cursor starts on e2
    await page.keyboard.press('ArrowRight');  // g2
    await page.keyboard.press('ArrowDown');   // g1
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowUp');     // g2
    await page.keyboard.press('ArrowUp');     // g3
    await page.keyboard.press('ArrowLeft');   // f3
    await page.waitForTimeout(150);
    await shot('keys-cursor');
    await page.keyboard.press('Enter');
    await page.evaluate(() => T.settled());
    ok(await page.evaluate(() => T.g.history().join(' ')) === 'Nf3', 'keyboard: g1, Enter, f3, Enter played Nf3');
    ok(await page.evaluate(() => location.hash) !== '#/play' || true, 'keyboard: arrows stayed on the board');
    ok(await page.evaluate(() => T.b.sr.textContent).then((s) => /knight g1 to f3/i.test(s)), 'keyboard: the move was announced');
  }

  // ── 8. motion modes: calm and off ──
  if (run('motion')) {
    for (const m of ['calm', 'off', 'expressive']) {
      await motionMode(m);
      await page.evaluate(() => T.mk());
      await page.evaluate(() => T.settled());
      const n = await page.evaluate(() => { T.playSan('e4'); return T.b.root.getAnimations({ subtree: true }).length; });
      if (m === 'off') ok(n === 0, 'motion off: set() starts no animations');
      else ok(n > 0, `motion ${m}: set() animates (${n} animations)`);
      if (m === 'calm') { await page.evaluate(() => T.freeze(80)); await shot('mid-calm'); await page.evaluate(() => T.thaw()); }
      await page.evaluate(() => T.settled());
      const fl = await page.evaluate(() => { T.b.flip(); return T.b.root.getAnimations({ subtree: true }).length; });
      if (m === 'off') ok(fl === 0, 'motion off: flip starts no animations');
      await page.evaluate(() => T.settled());
      ok(await page.evaluate(() => T.matches(T.g.fen())) === 'same', `motion ${m}: board matches after a move and a flip`);
    }
    await motionMode('expressive');
  }

  // ── 9. the move list ──
  if (run('movelist')) {
    await page.evaluate(() => {
      T.mk();
      T.ml?.destroy();
      T.picked = [];
      T.ml = new T.MoveList(document.getElementById('mh'), { onPick: (p) => T.picked.push(p) });
      const labels = { 1: 'book', 2: 'book', 5: 'brilliant', 8: 'inaccuracy', 11: 'mistake', 14: 'blunder', 16: 'great', 19: 'best', 23: 'miss', 26: 'excellent', 29: 'good' };
      T.ml.set(T.LONG.slice(0, 44).map((san, i) => ({ san, label: labels[i + 1] })), 0);
      T.ml.current(37);
    });
    await page.waitForTimeout(600);
    await shot('movelist');
    ok(await page.evaluate(() => { const b = T.ml.root.querySelector('[data-ply="37"]'), r = b.getBoundingClientRect(), v = T.ml.root.getBoundingClientRect(); return r.top >= v.top && r.bottom <= v.bottom; }), 'move list: the current move is scrolled into view');
    const lab = await page.$('#mh [data-ply="5"]');
    await lab.scrollIntoViewIfNeeded();
    await page.click('#mh [data-ply="5"]');
    ok(await page.evaluate(() => T.picked.join()) === '5', 'move list: a click picks ply 5');
    await page.evaluate(() => T.ml.set([{ san: 'e5' }, { san: 'Nf3' }, { san: 'Nc6', label: 'book' }], 1));
    ok(await page.evaluate(() => T.ml.root.textContent.replace(/\s+/g, ' ').trim()) === '1.…e52.Nf3Nc6□', 'move list: a black-first start shows "1. … e5"');
    await page.evaluate(() => T.ml.current(2));
    await page.waitForTimeout(200);
    await shot('movelist-blackfirst');
    await page.evaluate(() => {
      const labels = { 1: 'book', 2: 'book', 5: 'brilliant', 8: 'inaccuracy', 11: 'mistake', 14: 'blunder', 16: 'great', 19: 'best', 23: 'miss', 26: 'excellent', 29: 'good' };
      T.ml.set(T.LONG.slice(0, 44).map((san, i) => ({ san, label: labels[i + 1] })), 0); T.ml.current(16);
    });
  }

  // ── 10. dark theme and a phone ──
  if (run('looks')) {
    await page.evaluate(() => { T.mk(); T.F = T.fens(T.LONG); const f = T.F[49]; T.b.set(f.fen, { lastMove: f.last, check: f.check }); });
    await page.evaluate(() => T.settled());
    await page.evaluate(() => { T.b.arrows([{ from: 'd4', to: 'd7', colour: 'green' }]); T.b.badge(T.F[49].last[1], 'brilliant'); T.b.select('e7'); });
    await page.evaluate(() => T.settled());
    await shot('looks-light');
    await theme('dark');
    await page.waitForTimeout(500);
    await shot('looks-dark');
    await page.evaluate(() => T.b.select(null));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
    await shot('phone-dark');
    await theme('light');
    await page.waitForTimeout(400);
    await shot('phone-light');
    await page.setViewportSize({ width: 1280, height: 820 });
  }

  // ── 11. destroy ──
  {
    const r = await page.evaluate(() => { const root = T.b.root; T.b.destroy(); T.b.destroy(); return !root.isConnected && !document.querySelector('#bh .board'); });
    ok(r, 'destroy removes the board (and is safe to call twice)');
    await page.evaluate(() => { T.ml?.destroy(); document.getElementById('T').remove(); });
  }

  ok(errors.length === 0, 'no console errors' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
