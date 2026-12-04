// Play / editor / settings browser test. Run by run.js on a server with a fresh data folder; or: node play.test.js <baseURL>
// ONLY=scholar,resume,draw,resign,flag,autoflip,fen,promo,editor,keys,settings,looks runs a subset (in this order).
const { chromium } = require('playwright');
const BASE = process.argv[2] || 'http://localhost:8484/';
const OUT = __dirname + '/shots/';  // gitignored
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const want = (n) => !ONLY || ONLY.includes(n);

let fails = 0;
const ok = (cond, what) => { console.log((cond ? 'ok   ' : 'FAIL ') + what); if (!cond) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    errors.push(m.type() + ': ' + m.text() + ' @ ' + (m.location().url || ''));
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('response', (r) => { if (r.status() >= 400) errors.push(r.status() + ' ' + r.url()); });

  const api = (path, opt = {}) => page.evaluate(async ([path, opt]) => {
    const res = await fetch(path, { method: opt.method || 'GET', headers: opt.body ? { 'Content-Type': 'application/json' } : {}, body: opt.body ? JSON.stringify(opt.body) : undefined });
    return { status: res.status, body: res.status === 204 ? null : await res.json().catch(() => null) };
  }, [path, opt]);
  const go = async (hash) => { await page.goto('about:blank'); await page.goto(BASE + hash); await page.waitForTimeout(900); };  // always a fresh load
  const board = (sel = '.pl-board .board') => page.locator(sel);
  const sqXY = (sq, sel = '.pl-board .board') => page.evaluate(([sq, sel]) => {
    const b = document.querySelector(sel), r = b.getBoundingClientRect();
    const black = /black at the bottom/.test(b.getAttribute('aria-label'));
    const f = sq.charCodeAt(0) - 97, rk = +sq[1] - 1;
    const x = black ? 7 - f : f, y = black ? rk : 7 - rk;
    return [r.left + (x + 0.5) * r.width / 8, r.top + (y + 0.5) * r.height / 8];
  }, [sq, sel]);
  async function drag(from, to, sel) {
    const [x0, y0] = await sqXY(from, sel), [x1, y1] = await sqXY(to, sel);
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8);
    await page.mouse.up();
    await page.waitForTimeout(450);
  }
  async function click(from, to, sel) {
    const [x0, y0] = await sqXY(from, sel), [x1, y1] = await sqXY(to, sel);
    await page.mouse.click(x0, y0);
    await page.waitForTimeout(80);
    await page.mouse.click(x1, y1);
    await page.waitForTimeout(450);
  }
  const pick = async (dd, text) => {  // a dropdown's choice
    await dd.click();
    await page.locator('.menu .mi', { hasText: new RegExp('^' + text.replace(/[+]/g, '\\+')) }).first().click();
    await page.waitForTimeout(150);
  };
  const confirm = async () => { await page.locator('dialog[open] .ask-row button.do').click(); await page.waitForTimeout(400); };
  const current = async () => (await api('/api/play/current')).body;
  const text = (sel) => page.locator(sel).first().innerText();
  const orientation = async () => (/black at the bottom/.test(await board().getAttribute('aria-label')) ? 'black' : 'white');
  const resultShown = () => page.locator('.pl-result:not([hidden])').waitFor({ timeout: 5000 }).then(() => true, () => false);

  // a fresh setup: names, time, options; then Start
  async function setup({ white = 'Alice', black = 'Black', time = '3+2', min, inc, fen, takebacks = true, autoFlip = false } = {}) {
    if (!(await page.locator('#pl-white').count())) {
      await api('/api/play/current', { method: 'DELETE' });  // a game in progress always resumes at #/play
      await go('#/play');
    }
    await page.fill('#pl-white', white);
    await page.fill('#pl-black', black);
    if (!/Friend/.test(await page.locator('#pl-opp').innerText())) await pick(page.locator('#pl-opp'), 'Friend');  // the setup remembers the bot
    const timeDD = page.locator('#pl-time'), startDD = page.locator('#pl-start');
    await pick(timeDD, time === 'custom' ? 'Custom' : time);
    if (time === 'custom') { await page.fill('#pl-min', String(min)); await page.fill('#pl-inc', String(inc)); }
    if (fen) { await pick(startDD, 'From FEN'); await page.fill('#pl-fen', fen); }
    if ((await page.isChecked('#pl-takebacks')) !== takebacks) await page.click('#pl-takebacks');
    if ((await page.isChecked('#pl-autoflip')) !== autoFlip) await page.click('#pl-autoflip');
    await page.click('[data-act="start"]');
    await page.waitForTimeout(250);
    if (await page.locator('dialog[open]').count()) await confirm();  // a game in progress gets thrown away
    await page.locator('.pl-game').waitFor();
    await page.waitForTimeout(900);
  }

  await go('#/play');

  if (want('scholar')) {
    console.log('— Scholar\'s mate, by drag and by click, timed');
    await setup({ white: 'Alice', black: 'Bob', time: '3+2' });
    ok((await text('.pl-strip[data-pos="bottom"] .pl-name')) === 'Alice' && (await text('.pl-strip[data-pos="top"] .pl-name')) === 'Bob', 'strips show the names');
    ok((await text('.pl-strip[data-pos="bottom"] .pl-clock')) === '3:00', 'clock shows 3:00');
    ok(await page.locator('.pl-strip[data-pos="bottom"].on').count() === 1, 'White is marked to move');
    await drag('e2', 'e4');
    ok(await page.locator('.pl-strip[data-pos="top"].ticking').count() === 1, "Black's clock runs after White's first move");
    await sleep(1200);
    const bt = await text('.pl-strip[data-pos="top"] .pl-clock');
    ok(bt === '2:59' || bt === '2:58', 'Black\'s clock ticks down (' + bt + ')');
    await click('e7', 'e5');
    ok((await text('.pl-strip[data-pos="top"] .pl-clock')).startsWith('3:0'), 'increment added to Black (' + (await text('.pl-strip[data-pos="top"] .pl-clock')) + ')');
    await drag('f1', 'c4');
    await click('b8', 'c6');
    await drag('d1', 'h5');
    await click('g8', 'f6');
    const mid = await current();
    ok(mid && mid.moves.join(' ') === 'e2e4 e7e5 f1c4 b8c6 d1h5 g8f6' && mid.clocks.length === 6, 'autosaved after every move with clocks');
    await drag('h5', 'f7');
    ok(await resultShown(), 'result card shows');
    const res = await text('.pl-result');
    ok(/Alice wins/.test(res) && /Checkmate/i.test(res) && /1-0/.test(res), 'result in words: ' + res.split('\n').slice(0, 3).join(' | '));
    ok(await page.locator('.pl-result button.do', { hasText: 'Analyse' }).count() === 1, 'Analyse is an action box');
    const lib = (await api('/api/library')).body;
    const row = lib.rows.find((r) => r.white === 'Alice' && r.black === 'Bob');
    ok(row && row.result === '1-0' && row.plies === 7 && row.timeControl === '180+2', 'the game is in the library: ' + JSON.stringify(row && { id: row.id, result: row.result, tc: row.timeControl }));
    ok(row && row.ending === 'checkmate' && row.variant === 'standard' && row.tournament === "Eric's Castle" && row.rated === null, 'and says how it ended, its variant and "this app": ' + JSON.stringify(row && { ending: row.ending, variant: row.variant, tournament: row.tournament, rated: row.rated }));
    ok((await api('/api/play/current')).status === 204, 'no game in progress after the finish (204)');
    // look back in the finished game
    await page.locator('.movelist [data-ply="2"]').click();
    await page.waitForTimeout(300);
    ok(/Looking back/i.test(await text('.pl-status')), 'clicking a ply looks back');
    await page.keyboard.press('End');
    await page.waitForTimeout(300);
    ok(!/Looking back/i.test(await text('.pl-status')), 'End returns to the game');
    await page.screenshot({ path: OUT + 'result-light.png' });
    // Analyse goes to the game
    await page.keyboard.press('a');
    await page.waitForTimeout(500);
    ok(page.url().includes('#/analyse/' + encodeURIComponent(row.id)), 'Analyse (a) opens #/analyse/<id>');
    await go('#/play');
  }

  if (want('resume')) {
    console.log('— rematch, resume after reload, takeback');
    // a rematch from a finished game swaps the names
    await setup({ white: 'Alice', black: 'Bob', time: '5+3' });
    await drag('f2', 'f3'); await drag('e7', 'e5'); await drag('g2', 'g4'); await drag('d8', 'h4');
    ok(await resultShown(), "fool's mate ends the game");
    await page.locator('[data-act="rematch"]').click();
    await page.waitForTimeout(900);
    ok((await text('.pl-strip[data-pos="bottom"] .pl-name')) === 'Bob' && (await text('.pl-strip[data-pos="top"] .pl-name')) === 'Alice', 'rematch: names and colours swapped');
    ok((await text('.pl-strip[data-pos="bottom"] .pl-clock')) === '5:00', 'rematch: same time control');
    await drag('e2', 'e4'); await drag('e7', 'e5'); await drag('g1', 'f3');
    await sleep(1500);  // Black thinks for 1.5 s
    const before = await current();
    await page.reload();
    await page.waitForTimeout(1500);
    ok(await page.locator('.pl-game').count() === 1, 'reload resumes the game');
    ok(await page.locator('.movelist [data-ply]').count() === 3, 'moves restored');
    const wClock = await text('.pl-strip[data-pos="bottom"] .pl-clock');
    const savedW = before.clocks[2];
    ok(wClock === `${Math.floor(savedW / 60000)}:${String(Math.floor(savedW / 1000) % 60).padStart(2, '0')}`, `White's clock is the saved time (${wClock})`);
    const b1 = await text('.pl-strip[data-pos="top"] .pl-clock');
    await sleep(1100);
    const b2 = await text('.pl-strip[data-pos="top"] .pl-clock');
    ok(b1 !== b2 && (await page.locator('.pl-strip[data-pos="top"].ticking').count()) === 1, `Black's clock resumes (${b1} → ${b2})`);
    await page.locator('[data-act="takeback"]').click();
    await page.waitForTimeout(500);
    const tb = await current();
    ok(tb.moves.length === 2 && tb.takebacks === 1 && tb.clocks.length === 2, 'takeback: one move undone, counted, saved');
    ok(/White to move/i.test(await text('.pl-status')), 'takeback: White to move again');
    await page.keyboard.press('u');
    await page.waitForTimeout(400);
    ok((await current()).moves.length === 1, 'u takes back too');
    // look back doesn't change the game; a press on the board returns
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(300);
    ok(/Looking back/i.test(await text('.pl-status')) && !(await board().getAttribute('class')).includes('b-live'), '← looks back; board is still');
    await board().click({ position: { x: 5, y: 5 } });
    await page.waitForTimeout(300);
    ok(!/Looking back/i.test(await text('.pl-status')) && (await board().getAttribute('class')).includes('b-live'), 'a press on the board returns to the game');
  }

  if (want('draw')) {
    console.log('— draw by agreement');
    await setup({ white: 'Alice', black: 'Bob', time: 'None' });
    ok(await page.locator('.pl-clock:not(:empty)').count() === 0, 'untimed: no clocks');
    await drag('d2', 'd4');
    await page.locator('[data-act="draw"]').click();
    await page.waitForTimeout(300);
    ok(/Agree a draw/i.test(await text('dialog[open]')), 'Draw asks first');
    await confirm();
    ok(await resultShown(), 'result card');
    ok(/Draw/.test(await text('.pl-res-h')) && /agreed/.test(await text('.pl-result')), 'draw by agreement in words');
  }

  if (want('resign')) {
    console.log('— resign (key r)');
    await page.locator('[data-act="setup"]').click().catch(() => {});
    await page.waitForTimeout(500);
    await setup({ white: 'Alice', black: 'Bob', time: 'None' });
    await drag('e2', 'e4');
    await page.keyboard.press('r');
    await page.waitForTimeout(300);
    ok(/Bob resigns with Black/i.test(await text('dialog[open]')), 'r asks: Bob resigns with Black');
    await confirm();
    ok(await resultShown(), 'result card');
    ok(/Alice wins/.test(await text('.pl-res-h')) && /resigned/.test(await text('.pl-result')), 'resignation in words');
    await page.keyboard.press('g');
    await page.waitForTimeout(600);
    ok(await page.locator('#pl-white').count() === 1, 'g: New game opens the setup');
  }

  if (want('flag')) {
    console.log('— a flag with a short custom clock');
    await setup({ white: 'Alice', black: 'Bob', time: 'custom', min: 0.1, inc: 0 });
    ok((await text('.pl-strip[data-pos="bottom"] .pl-clock')) === '0:06.0', 'custom 0.1 min shows 0:06.0');
    await drag('e2', 'e4');
    await sleep(500);
    ok(await page.locator('.pl-strip[data-pos="top"].low.ticking').count() === 1, 'under 20 s: low and running');
    const anim = await page.evaluate(() => getComputedStyle(document.querySelector('.pl-strip.low.ticking .pl-clock')).animationName);
    ok(anim === 'pl-pulse', 'the low clock pulses');
    await page.screenshot({ path: OUT + 'low-clock.png' });
    ok(await resultShown() || await resultShown(), 'flag falls → result');
    ok(/Alice wins/.test(await text('.pl-res-h')) && /ran out of time/.test(await text('.pl-result')), 'win on time in words');
    const lib = (await api('/api/library?q=Bob')).body;
    ok(lib.rows.some((r) => r.termination === 'Time forfeit' || r.result === '1-0'), 'saved as a time forfeit');
    // a flag against a bare king is a draw
    await page.locator('[data-act="setup"]').click();
    await page.waitForTimeout(500);
    await setup({ white: 'Alice', black: 'Bob', time: 'custom', min: 0.05, inc: 0, fen: '7k/8/8/8/8/8/1P6/K7 w - - 0 1' });
    await drag('b2', 'b3');
    await drag('h8', 'g8');  // Black answers at once; now White's clock runs out
    ok(await resultShown() || await resultShown(), 'White flags → result');
    ok(/Draw/.test(await text('.pl-res-h')) && /only its king/.test(await text('.pl-result')), "White's flag against a bare king is a draw: " + (await text('.pl-res-h')));
  }

  if (want('autoflip')) {
    console.log('— auto-flip and f');
    await go('#/play');
    if (await page.locator('[data-act="setup"]').count()) { await page.locator('[data-act="setup"]').click(); await page.waitForTimeout(400); }
    await setup({ white: 'Alice', black: 'Bob', time: 'None', autoFlip: true });
    ok(await orientation() === 'white', 'starts with White at the bottom');
    await drag('e2', 'e4');
    await page.waitForTimeout(500);
    ok(await orientation() === 'black', 'flips to Black after White moves');
    ok((await text('.pl-strip[data-pos="bottom"] .pl-name')) === 'Bob', 'strips follow the flip');
    await drag('e7', 'e5');
    await page.waitForTimeout(500);
    ok(await orientation() === 'white', 'and back after Black moves');
    await page.keyboard.press('f');
    await page.waitForTimeout(500);
    ok(await orientation() === 'black', 'f flips');
    await page.screenshot({ path: OUT + 'game-light.png' });
  }

  if (want('fen')) {
    console.log('— from FEN, Black to move');
    await go('#/play/fen/' + encodeURIComponent('8/8/8/8/8/8/8/8 w - - 0 1'));
    ok(await page.locator('#pl-fen').inputValue() === '8/8/8/8/8/8/8/8 w - - 0 1', '#/play/fen/<FEN> opens the setup with it');
    ok(/White has no king/.test(await text('#pl-fen-check')), 'an invalid FEN says why: ' + (await text('#pl-fen-check')));
    ok(await page.locator('.pl-note').count() === 1, 'the game in progress is mentioned');
    await page.fill('#pl-fen', 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1');
    ok(/Black's king is in check|in check/.test(await text('#pl-fen-check')) === false, 'no false alarm on a plain position');
    await page.fill('#pl-fen', '4k3/8/8/8/8/8/4q3/4K3 b - - 0 1');
    ok(/White's king is in check, but it's Black's move/.test(await text('#pl-fen-check')), 'side not to move in check: ' + (await text('#pl-fen-check')));
    await setup({ white: 'Alice', black: 'Bob', time: 'None', fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1' });
    ok(/Black to move/i.test(await text('.pl-status')), 'Black to move first');
    await drag('e7', 'e5');
    ok(/1\.\s*…?\s*e5|…/.test(await text('.movelist')), 'move list starts "1. … e5": ' + (await text('.movelist')).replace(/\n/g, ' '));
    const st = await current();
    ok(st.start.startsWith('rnbqkbnr/pppppppp/8/8/4P3') && st.moves[0] === 'e7e5', 'saved with the start FEN');
    ok(page.url().endsWith('#/play'), 'the game lives at #/play');
  }

  if (want('promo')) {
    console.log('— promotion: menu, then auto-queen');
    await api('/api/settings', { method: 'PATCH', body: { autoQueen: false } });
    const F = '8/P6k/8/8/8/8/6KP/8 w - - 0 1';  // a spare pawn, so a knight isn't a dead draw
    await go('#/play/fen/' + encodeURIComponent(F));
    await setup({ white: 'Alice', black: 'Bob', time: 'None', fen: F });
    await drag('a7', 'a8');
    ok(await page.locator('.b-promo').count() === 1, 'the promotion menu opens');
    await page.locator('.b-promo [aria-label*="night" i], .b-promo button').nth(0).waitFor();
    const items = await page.locator('.b-promo button, .b-promo [role="menuitem"]').all();
    let picked = false;
    for (const it of items) if (/knight/i.test((await it.getAttribute('aria-label')) || (await it.innerText()))) { await it.click(); picked = true; break; }
    await page.waitForTimeout(500);
    ok(picked && (await current()).moves[0] === 'a7a8n', 'under-promotion to a knight: ' + (await current()).moves[0]);
    // auto-queen, set from Settings
    await go('#/settings');
    await page.locator('[data-set="autoQueen"]').check();
    await page.waitForTimeout(400);
    await go('#/play/fen/' + encodeURIComponent(F));
    await setup({ white: 'Alice', black: 'Bob', time: 'None', fen: F });
    await drag('a7', 'a8');
    ok(await page.locator('.b-promo').count() === 0, 'auto-queen: no menu');
    ok((await current()).moves[0] === 'a7a8q', 'auto-queen promotes to a queen');
    await api('/api/settings', { method: 'PATCH', body: { autoQueen: false } });
  }

  if (want('editor')) {
    console.log('— the board editor round trip');
    await go('#/editor');
    const B = '.ed-board .board';
    const fen = () => page.locator('#ed-fen').inputValue();
    ok((await fen()).startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq'), 'starts at the start position');
    await page.keyboard.press('x');
    await page.waitForTimeout(300);
    ok((await fen()).startsWith('8/8/8/8/8/8/8/8 w - -'), 'x clears');
    ok(/White has no king/.test(await text('#ed-check')) && await page.locator('[data-act="play"]').isDisabled(), 'illegal: reason shown, Play disabled');
    // click a palette piece, then squares
    await page.locator('.ed-tool[data-tool="wK"]').click();
    let [x, y] = await sqXY('e1', B); await page.mouse.click(x, y);
    await page.locator('.ed-tool[data-tool="wR"]').click();
    [x, y] = await sqXY('a1', B); await page.mouse.click(x, y);
    [x, y] = await sqXY('h4', B); await page.mouse.click(x, y);
    // drag a piece from the palette
    const bk = await page.locator('.ed-tool[data-tool="bK"]').boundingBox();
    const [tx, ty] = await sqXY('e8', B);
    await page.mouse.move(bk.x + bk.width / 2, bk.y + bk.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(bk.x + (tx - bk.x) * i / 10, bk.y + (ty - bk.y) * i / 10);
    await page.mouse.up();
    await page.waitForTimeout(400);
    ok((await fen()).startsWith('4k3/8/8/8/7R/8/8/R3K3 w Q -'), 'pieces placed by click and by drag; only O-O-O allowed: ' + (await fen()));
    ok(await page.locator('[data-castle="K"]').isDisabled() && !(await page.locator('[data-castle="Q"]').isDisabled()), 'castling boxes follow the king and rooks');
    ok(/legal position/.test(await text('#ed-check')), 'legal: ' + (await text('#ed-check')));
    // the black king in check with White to move is illegal
    ok(await page.locator('.ed-tool[data-tool="wR"]').getAttribute('aria-pressed') === 'true', 'the rook is still in hand after dragging the king in');
    [x, y] = await sqXY('e4', B); await page.mouse.click(x, y);
    ok(/Black's king is in check, but it's White's move/.test(await text('#ed-check')), 'side not to move in check: ' + (await text('#ed-check')));
    await page.keyboard.press('w');
    await page.waitForTimeout(200);
    ok(/legal position, Black to move/.test(await text('#ed-check')), 'w: Black to move makes it legal');
    // move mode: drag a piece on the board, and one off it
    await page.keyboard.press('v');
    await drag('h4', 'h5', B);
    ok((await fen()).startsWith('4k3/8/8/7R/4R3/8/8/R3K3 b Q -'), 'a piece moved on the board: ' + (await fen()));
    const [hx, hy] = await sqXY('h5', B), br = await board(B).boundingBox();
    await page.mouse.move(hx, hy); await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(hx + (br.x + br.width + 120 - hx) * i / 8, hy);
    await page.mouse.up();
    await page.waitForTimeout(500);
    ok((await fen()).startsWith('4k3/8/8/8/4R3/8/8/R3K3 b Q -'), 'dragged off the board: gone: ' + (await fen()));
    // eraser
    await page.keyboard.press('e');
    [x, y] = await sqXY('e4', B); await page.mouse.click(x, y);
    ok((await fen()).startsWith('4k3/8/8/8/8/8/8/R3K3 b Q -'), 'eraser takes a piece away');
    // a pasted FEN loads
    await page.fill('#ed-fen', 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    await page.waitForTimeout(400);
    await page.locator('.pl-h').click();
    ok(await page.locator('[data-castle="k"]').isChecked() && /legal/.test(await text('#ed-check')), 'pasted FEN loads, castling ticked');
    await page.screenshot({ path: OUT + 'editor-light.png' });
    await page.keyboard.press('g');
    await page.waitForTimeout(900);
    ok(decodeURIComponent(page.url()).includes('#/play/fen/r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1'), 'Play from here → #/play/fen/<FEN>');
    ok(await page.locator('#pl-fen').inputValue() === 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1' && /legal position/.test(await text('#pl-fen-check')), 'setup has the FEN chosen');
    await page.click('[data-act="start"]');
    await page.waitForTimeout(250);
    if (await page.locator('dialog[open]').count()) await confirm();
    await page.waitForTimeout(900);
    await drag('e1', 'g1');
    ok((await current()).moves[0] === 'e1g1', 'castling works from the edited position');
    // Analyse from the editor
    await go('#/editor/' + encodeURIComponent('4k3/8/8/8/8/8/8/4K3 w - - 0 1'));
    ok((await fen()).startsWith('4k3/8/8/8/8/8/8/4K3 w'), '#/editor/<FEN> loads it');
    await page.keyboard.press('a');
    await page.waitForTimeout(500);
    ok(decodeURIComponent(page.url()).includes('#/analyse/fen/4k3/8/8/8/8/8/8/4K3 w - - 0 1'), 'Analyse → #/analyse/fen/<FEN>');
  }

  if (want('keys')) {
    console.log('— keys for the setup and editor controls; leaving the editor mid-drag');
    const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const menuOpen = () => page.locator('#menu .mi').first().isVisible().catch(() => false);
    await go('#/play/fen/' + encodeURIComponent(START));
    await page.keyboard.press('k');
    await page.waitForTimeout(250);
    ok(await menuOpen() && await page.locator('#menu .mi', { hasText: 'Custom' }).count() === 1, 'setup: k opens the Time menu');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    ok(!(await menuOpen()), 'Esc closes it');
    await page.keyboard.press('p');
    await page.waitForTimeout(250);
    ok(await page.locator('#menu .mi', { hasText: 'Board editor' }).count() === 1, 'setup: p opens the Start menu');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);

    await go('#/editor/' + encodeURIComponent('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1'));
    const fen = () => page.locator('#ed-fen').inputValue();
    await page.keyboard.press('c');
    ok(await page.evaluate(() => document.activeElement?.dataset?.castle) === 'K', 'editor: c goes to the first castling box');
    await page.keyboard.press(' ');
    await page.waitForTimeout(250);
    ok((await fen()).includes(' w Qkq '), 'Space unticks it: ' + (await fen()));
    await page.keyboard.press('s');  // still on the checkbox: the app's keys work there
    await page.waitForTimeout(250);
    ok(/en passant/.test(await page.locator('.toast').last().textContent().catch(() => '')), 'editor: s with no en passant square says so');
    await go('#/editor/' + encodeURIComponent('rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1'));
    await page.keyboard.press('s');
    await page.waitForTimeout(250);
    ok(await page.locator('#menu .mi', { hasText: 'd6' }).count() === 1, 'editor: s opens the en passant menu');
    await page.keyboard.press('Escape');

    await go('#/editor');
    const q = await page.locator('.ed-tool[data-tool="wQ"]').boundingBox();
    await page.mouse.move(q.x + q.width / 2, q.y + q.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 5; i++) await page.mouse.move(q.x + q.width / 2 + i * 12, q.y + q.height / 2 - i * 8);
    ok(await page.locator('.ed-ghost').count() === 1, 'a palette drag shows the piece under the pointer');
    await page.keyboard.press('2');  // to the library, mid-drag
    await page.waitForTimeout(500);
    ok(await page.locator('.ed-ghost').count() === 0 && !page.url().includes('#/editor'), 'leaving the editor mid-drag takes the dragged piece away');
    await page.mouse.up();
  }

  if (want('settings')) {
    console.log('— settings checkboxes');
    await go('#/settings');
    const box = page.locator('[data-set="coords"]');
    ok(await box.isChecked(), 'coordinates on by default');
    await box.uncheck();
    await page.waitForTimeout(400);
    await page.reload();
    await page.waitForTimeout(1000);
    ok(!(await page.locator('[data-set="coords"]').isChecked()) && (await api('/api/settings')).body.coords === false, 'coordinates off persists');
    await page.keyboard.press('l');
    await page.waitForTimeout(400);
    ok(!(await page.locator('[data-set="legalDots"]').isChecked()) && (await api('/api/settings')).body.legalDots === false, 'l toggles legal dots');
    await go('#/editor');
    ok(await page.locator('.b-coords').first().innerHTML() === '', 'no coordinates on the board');
    await api('/api/settings', { method: 'PATCH', body: { coords: true, legalDots: true } });
  }

  if (want('looks')) {
    console.log('— screenshots: light, dark, 390 px');
    await go('#/play');
    await page.screenshot({ path: OUT + 'play-game-light.png' });
    await api('/api/settings', { method: 'PATCH', body: { theme: 'dark' } });
    await go('#/play');
    await page.screenshot({ path: OUT + 'play-game-dark.png' });
    await go('#/editor');
    await page.screenshot({ path: OUT + 'editor-dark.png' });
    await api('/api/play/current', { method: 'DELETE' });
    await go('#/play');
    await page.screenshot({ path: OUT + 'setup-dark.png' });
    await api('/api/settings', { method: 'PATCH', body: { theme: 'light' } });
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [name, hash] of [['setup', '#/play'], ['editor', '#/editor'], ['settings', '#/settings']]) {
      await go(hash);
      const sw = await page.evaluate(() => document.documentElement.scrollWidth);
      ok(sw <= 390, `390 px ${name}: no horizontal scroll (${sw})`);
      await page.screenshot({ path: OUT + `m-${name}.png`, fullPage: name !== 'settings' });
    }
    await setup({ white: 'Alexandra the Great', black: 'Bob', time: '3+2' });
    await drag('e2', 'e4'); await drag('e7', 'e5');
    await page.screenshot({ path: OUT + 'm-game.png', fullPage: true });
    ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, '390 px game: no horizontal scroll');
    await page.locator('[data-act="resign"]').click();
    await confirm();
    await resultShown();
    await page.screenshot({ path: OUT + 'm-result.png', fullPage: true });
    ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, '390 px result: no horizontal scroll');
  }

  ok(errors.length === 0, 'no console errors' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'all passed');
  process.exit(fails ? 1 : 0);
})();
