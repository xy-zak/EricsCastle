// Progress browser test: seeds a player's synced games straight into the data folder (the watcher picks them up),
// then checks the tab: the career card against the API, the accounts' tabs (switching, the address, "these are X's
// games"), the filters and their keys, the rating chart's hover, the calendar (its days, hover card, years, measure),
// the sunburst (opening out a move and going back), the openings' table to the Library, the opponents' charts, the
// flow, the galleries opening Analyse at the move, the year in review, then and now, the empty state, the keys list,
// and console errors. The page's shape: four parts (h2) with sections (h3) and sub-sections (h4), the jump buttons
// that scroll to a part and leave the address alone, one chart a row at the page's width, and what was cut staying
// cut. Charts that need analysed games (accuracy with its tabs, the tilt sentence, the opening table's "all", the
// milestone of the strongest engine) are drawn by their modules from made-up numbers, as this suite has no engine; screenshots in both themes and at 390 px. No engine: the analysis comes as Lichess's evals.
const fs = require('fs');
const path = require('path');
const { ok, done, until, still, launch, watch, request, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const OUT = __dirname + '/shots/';

const api = (route, opt) => request(BASE, route, opt);

// the games: Zak's Lichess account, 40 blitz and rapid games over two years (a mate now and then, clocks, some with
// Lichess's evals), and a friend's account with a few
const SCHOLAR = ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#'];
const ITALIAN = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O', 'Nf6', 'd3', 'O-O', 'c3', 'd6'];
const SICILIAN = ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'a6'];
const pad = (n) => String(n).padStart(2, '0');
function pgn(g) {
  const tags = { Event: 'Rated game', Site: `https://lichess.org/${g.id.slice(3)}`, Date: g.date, White: g.white, Black: g.black, Result: g.result,
    UTCDate: g.date, UTCTime: g.time, WhiteElo: g.we, BlackElo: g.be, WhiteRatingDiff: g.wd, BlackRatingDiff: g.bd, Variant: 'Standard',
    TimeControl: g.tc, EricsCastleRated: 'true', EricsCastleEnding: g.ending, EricsCastleSource: g.account };
  let s = Object.entries(tags).map(([k, v]) => `[${k} "${v}"]`).join('\n') + '\n\n';
  let clock = +g.tc.split('+')[0];
  g.moves.forEach((m, i) => {
    if (i % 2 === 0) s += `${i / 2 + 1}. `;
    clock -= 2;
    const ev = g.evals && i < g.moves.length - 1 ? `[%eval ${(0.2 + (i % 3) / 10).toFixed(2)}] ` : '';
    s += `${m} { ${ev}[%clk 0:${pad(Math.floor(clock / 60))}:${pad(clock % 60)}] } `;
  });
  return s + g.result + '\n';
}
function seed() {
  const games = [];
  let rating = 1400;
  for (let i = 0; i < 40; i++) {
    const day = new Date(Date.UTC(2025, 0, 3) + i * 17 * 86400000);
    const date = `${day.getUTCFullYear()}.${pad(day.getUTCMonth() + 1)}.${pad(day.getUTCDate())}`;
    const white = i % 2 === 0, mate = i % 5 === 0, win = i % 3 !== 1, draw = !mate && i % 7 === 3;
    const moves = mate ? SCHOLAR : i % 2 ? SICILIAN : ITALIAN;
    // a mate is always the mover's win: White mates in the scholar's mate
    const result = mate ? '1-0' : draw ? '1/2-1/2' : (win === white ? '1-0' : '0-1');
    const zakWon = result === (white ? '1-0' : '0-1');
    const diff = result === '1/2-1/2' ? 0 : zakWon ? 9 : -7;
    const opp = ['Anna', 'Ben', 'Cara', 'Anna', 'Dev'][i % 5];
    const gap = [-150, -60, 0, 40, 120, 200][i % 6];  // the opponent's rating against Zak's
    games.push({
      id: `li-zk${String(i).padStart(6, '0')}`, date, time: `${pad(18 + (i % 4))}:${pad((i * 7) % 60)}:00`, tc: i % 4 === 3 ? '600+0' : '180+2',
      white: mate || white ? 'Zak' : opp, black: mate || white ? opp : 'Zak', result, ending: mate ? 'checkmate' : draw ? 'repetition' : 'resignation',
      we: mate || white ? rating : rating + gap, be: mate || white ? rating + gap : rating, wd: (mate || white) ? diff : -diff, bd: (mate || white) ? -diff : diff,
      account: 'lichess:zak', moves, evals: i % 3 === 0,
    });
    rating += diff;
  }
  for (let i = 0; i < 4; i++) {
    games.push({ id: `li-fr${String(i).padStart(6, '0')}`, date: `2026.0${i + 1}.10`, time: '10:00:00', tc: '180+2', white: 'Friend', black: 'Zak', result: '1-0',
      ending: 'resignation', we: 1500, be: 1500, wd: 5, bd: -5, account: 'lichess:friend', moves: ITALIAN });
  }
  return games;
}

(async () => {
  const info = (await api('/api/info')).body;
  const games = seed();
  fs.mkdirSync(path.join(info.data, 'games'), { recursive: true });
  for (const g of games) fs.writeFileSync(path.join(info.data, 'games', g.id + '.pgn'), pgn(g));
  await api('/api/settings', { method: 'PATCH', body: { names: ['Zak'], autoAnalyse: false } });
  // the watcher looks every 2 s
  await until(async () => ((await api('/api/stats/progress')).body?.games || 0) >= 40, 15000);
  const p = (await api('/api/stats/progress?tz=UTC')).body;
  ok(p.games === 44 && p.accounts.length === 3, `the API counts 44 of Zak's games, 3 choices (${p.games}, ${p.accounts.map((a) => a.key).join(' ')})`);
  ok(p.coverage.lichess >= 10 && p.flow.n === p.coverage.evals, `Lichess's evals give win % (${p.coverage.lichess})`);

  const { browser, page } = await launch({ viewport: { width: 1280, height: 900 } });
  const errors = watch(page, { response: false, dialog: false, levels: ['error'], ignoreFailed: () => false });
  const hash = () => page.evaluate(() => location.hash);
  const settle = async () => { await page.waitForFunction(() => !document.querySelector('.pg-busy')); await still(page); };

  await page.goto(BASE + '#/progress');
  await page.waitForSelector('.pg-career');
  await settle();
  // the career card
  ok((await page.textContent('.pg-games .pg-num')).trim() === '44', 'the career card has the games');

  // the page's shape: four parts, each an h2 with a line, the career card the first thing in the first part
  const partNames = await page.locator('.pg-body h2').allTextContents();
  ok(partNames.join('|') === 'Where you stand|When and whom you play|How you play|Looking back' && (await page.locator('.pg-part-line').count()) === 4, `four parts (${partNames.join(' | ')})`);
  ok(await page.evaluate(() => document.querySelector('.pg-part:first-child .pg-part-head + .pg-career-sec .pg-career') != null), 'the career card is in the first part, under its heading');
  // the outline: h2 parts, h3 sections, h4 sub-sections (h5 inside), no heading level skipped on the way down, and no h2 bar
  const outline = await page.evaluate(() => [...document.querySelectorAll('.pg-body h1, .pg-body h2, .pg-body h3, .pg-body h4, .pg-body h5')].map((h) => +h.tagName[1]));
  ok(outline.length > 20 && outline.every((l, i) => i === 0 ? l === 2 : l <= outline[i - 1] + 1) && (await page.locator('.pg-body h2.bar').count()) === 0 && (await page.locator('.pg-body h3.bar').count()) >= 8, `the headings nest (${outline.length} of them, no skipped level)`);
  ok(await page.evaluate(() => [...document.querySelectorAll('.pg-subh:not(.pg-subh-in)')].every((h) => h.tagName === 'H4') && [...document.querySelectorAll('.pg-subh-in')].every((h) => h.tagName === 'H5')), 'a sub-section is an h4 and the upsets\' two lists under one are h5');
  // what was cut stays cut
  ok(await page.evaluate(() => ['exits', 'endings', 'lengths', 'labels', 'tilt', 'bots', 'habits'].every((n) => !document.querySelector(`[data-panel="${n}"]`)) && !/tilt meter|Leaving the book|How games end|How long games last|The engines|The move you castle on/i.test(document.querySelector('.pg-body').textContent)), 'the tilt meter, leaving the book, how games end, how long they last, the labels, the castling move and the engines are gone');
  // the contents under the filters: each part with the sections it has, as real buttons; a click scrolls to the heading and
  // puts focus on it, and the address stays
  const toc = await page.evaluate(() => [...document.querySelectorAll('.pg-toc-part')].map((li) => [li.querySelector('.pg-toc-h').textContent.trim(), [...li.querySelectorAll('.pg-toc-list button')].map((b) => b.textContent.trim())]));
  ok(toc.length === 4 && /How you play/.test(toc[2][0]) && toc[2][1].join('|') === 'Openings|How games are decided|Accuracy and errors|The clock|Style' && toc[0][1].join() === 'Rating' && toc[3][1].join('|') === 'Highlights|Then and now' && (await page.getAttribute('nav.pg-jump', 'aria-label')) === 'Jump to', `the contents lists every part and its sections (${toc.map((x) => x[1].length).join('+')} sections)`);
  const before = await hash();
  const at = (sel) => page.evaluate((s) => ({ top: document.querySelector(s).getBoundingClientRect().top, focus: document.activeElement?.id }), sel);
  await page.locator('.pg-toc-h').nth(2).click();
  const t0 = Date.now();
  await page.waitForFunction(() => { const t = document.querySelector('#pg-part-how').getBoundingClientRect().top; return t > -4 && t < 120; });
  const took = Date.now() - t0;
  const jumped = await at('#pg-part-how');
  ok(took < 1200 && jumped.top > -4 && jumped.top < 120 && jumped.focus === 'pg-part-how-h' && (await hash()) === before, `a part's button scrolls to it quickly (${took} ms), focuses its heading and leaves the address (${Math.round(jumped.top)} px from the top, focus ${jumped.focus})`);
  await page.evaluate(() => scrollTo(0, 0));
  await page.locator('.pg-toc-list button', { hasText: 'The clock' }).click();
  await page.waitForFunction(() => { const t = document.querySelector('#pg-clock-h').getBoundingClientRect().top; return t > -4 && t < 120; });
  const sectioned = await at('#pg-clock-h');
  ok(sectioned.top > -4 && sectioned.top < 120 && sectioned.focus === 'pg-clock-h' && (await hash()) === before, `a section's button does the same (${Math.round(sectioned.top)} px, focus ${sectioned.focus})`);
  await page.evaluate(() => scrollTo(0, 0));
  await page.locator('.pg-toc-part').nth(3).locator('.pg-toc-list button').first().focus();
  await page.keyboard.press('Enter');
  ok(await page.evaluate(() => document.activeElement?.id === 'pg-highlights-h'), 'Enter on a contents button does the same');
  // the reader's wheel takes over a scroll in progress
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await page.locator('.pg-toc-list button', { hasText: 'Then and now' }).click();
  await page.mouse.wheel(0, -200);
  await page.waitForTimeout(500);
  ok(await page.evaluate(() => document.querySelector('#pg-cmp-h').getBoundingClientRect().top > 150 || scrollY < 200), 'a wheel stops the quick scroll where it is');
  await page.evaluate(() => scrollTo(0, 0));
  // one chart a row, at the page's width: each chart's drawing takes (nearly) all of its section's inner width, and is no taller than 400 px
  const wide = await page.evaluate(() => {
    const out = [];
    for (const [panel, sel] of [['rating', '.pg-rating'], ['calendar', '.pg-cal'], ['punch', '.pg-punch'], ['stream', '.pg-stream'], ['expect', '.pg-expect'], ['scatter', '.pg-canvas svg'], ['flow', '.pg-flow']]) {
      const svg = document.querySelector(`[data-panel="${panel}"] ${sel}`);
      if (!svg) { out.push([panel, 'missing']); continue; }
      const sec = svg.closest('.pg-sec'), cs = getComputedStyle(sec);
      const inner = sec.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const r = svg.getBoundingClientRect();
      out.push([panel, Math.round(r.width / inner * 100), Math.round(r.height)]);
    }
    return out;
  });
  ok(wide.every(([n, w, h]) => w !== 'missing' && w >= 94 && h <= 400), `each chart takes the page's width, none over 400 px tall (${wide.map((x) => x.join(' ')).join(', ')})`);
  // two charts never share a row: no section lays its panels side by side
  ok(await page.evaluate(() => [...document.querySelectorAll('.pg-sub-sec')].every((sub) => { const ps = [...sub.querySelectorAll('.pg-panel')].map((e) => e.getBoundingClientRect()); return ps.every((a, i) => ps.every((b, j) => i === j || a.bottom <= b.top + 1 || b.bottom <= a.top + 1 || a.height === 0 || b.height === 0)); })), 'no two panels of a sub-section sit side by side');
  // the date slider's domain is all the account's games (the first is on 3 Jan 2025), and setting the dates doesn't shrink it
  const rngEnds = () => page.evaluate(() => [...document.querySelectorAll('.pg-filters .rng-typed input')].map((i) => i.placeholder).join(' … '));
  const ends0 = await rngEnds();
  ok(/^Jan 2025 … \S+ \d{4}$/.test(ends0), `the date range says its first and last month before it is touched (${ends0})`);
  const scaleOf = (sel) => page.evaluate((s) => { const r = document.querySelector(s), L = [...r.querySelectorAll('.rng-scale > span:not([hidden])')].filter((e) => getComputedStyle(e).visibility !== 'hidden' && e.textContent).map((e) => e.getBoundingClientRect()); return { kind: r.dataset.scale, ticks: r.querySelectorAll('.rng-marks i').length, labels: r.querySelectorAll('.rng-lab:not([hidden])').length, clash: L.some((a, i) => L.some((b, j) => j > i && a.left < b.right && b.left < a.right)) }; }, sel);
  const sc0 = await scaleOf('.pg-filters .rng');
  ok(sc0.kind === 'month' && sc0.ticks > 20 && sc0.labels > 0 && !sc0.clash, `the date range draws a months' scale for its 2 years (${sc0.kind}: ${sc0.ticks} ticks, ${sc0.labels} labels)`);
  const lowFrom = page.locator('.pg-filters .rng-typed input').nth(0);
  const loaded = page.waitForResponse((r) => /\/api\/stats\/progress\?.*from=2025-09-01/.test(r.url()));
  await lowFrom.fill('2025-09');
  await lowFrom.press('Enter');
  await loaded;
  await settle();
  ok(await lowFrom.inputValue() === '2025-09-01' && await rngEnds() === ends0, `a From date doesn't move its ends (${await rngEnds()})`);
  const cleared = page.waitForResponse((r) => /\/api\/stats\/progress\?/.test(r.url()) && !r.url().includes('from='));
  await page.click('[data-clear]');
  await cleared;
  await settle();
  ok((await page.locator('.pg-results .pg-wdl i').count()) >= 2, 'the W/D/L bar');
  ok((await page.locator('.pg-rate').count()) === 2, 'a tile per rating (blitz, rapid)');
  // the coverage line only counts: how many are analysed, how many have Lichess's evals, and no button to analyse the rest
  ok(/\d+ of 44 games analysed/.test(await page.textContent('[data-cover]')) && /with Lichess's own evaluations/.test(await page.textContent('[data-cover]')) && !(await page.$('[data-cover] button, [data-rest]')), 'the coverage line counts the analysed games, with no Analyse the rest button: ' + await page.textContent('[data-cover]'));
  // the accounts
  const tabs = await page.locator('[data-account]').allTextContents();
  ok(tabs.length === 3 && /All your games/.test(tabs[0]) && /zak · Lichess/i.test(tabs[1]), `the accounts' tabs: ${tabs.join(' | ')}`);
  await page.click('[data-account="lichess:friend"]');
  await settle();
  ok((await hash()) === '#/progress/account=lichess:friend', 'a tab puts the account in the address');
  ok(await page.isVisible('[data-whose]'), "someone else's account says whose games these are");
  ok((await page.textContent('.pg-games .pg-num')).trim() === '4', "the friend's 4 games");
  await page.click('[data-account=""]');
  await settle();
  ok((await hash()) === '#/progress', 'the first tab goes back to your games');
  await page.reload();
  await page.waitForSelector('.pg-career');
  // the filters: the speed menu, picking one narrows the numbers and goes in the address; Clear filters clears
  await page.click('button.dd[aria-label^="Speed"]');
  await page.waitForSelector('.menu .mi');
  await page.click('.menu .mi:has-text("Rapid")');
  await settle();
  ok(/speed=rapid/.test(await hash()) && (await page.textContent('.pg-games .pg-num')).trim() === '10', 'the speed filter (10 rapid games)');
  await page.click('[data-clear]');
  await settle();
  ok((await hash()) === '#/progress', 'Clear filters clears them');

  // the rating: a line per series, the chosen one in ink; hovering follows it with a card
  await page.locator('.pg-rating').scrollIntoViewIfNeeded();
  await page.waitForSelector('.pg-rating .pg-line-s');
  // (a rating is broken where it wasn't played for a long while, and a lone game is a dot)
  ok((await page.locator('.pg-rating .pg-line-s').count()) >= 1 && (await page.locator('.pg-rating :is(.pg-line-o, .pg-lone)').count()) >= 1, 'the rating chart: the chosen line and the other');
  const rb = await page.locator('.pg-rating').boundingBox();
  await page.mouse.move(rb.x + rb.width * 0.5, rb.y + rb.height * 0.6);
  await page.waitForSelector('.pg-card.on');
  ok(/Rating/i.test(await page.textContent('.pg-card')) && await page.isVisible('.pg-card.on'), 'hovering the rating shows its card');
  const was = await page.locator('.pg-series .lib-own.on').textContent();
  await page.click('.pg-series .lib-own:not(.on)');
  await page.waitForFunction((was) => document.querySelector('.pg-series .lib-own.on')?.textContent !== was, was);
  ok((await page.locator('.pg-series .lib-own.on').textContent()) !== was, 'a rating chip picks that rating');

  // the calendar: a square a day, a card on hover; the arrows step the years; the measure shows wins less losses
  await page.locator('.pg-cal').scrollIntoViewIfNeeded();
  await page.waitForSelector('.pg-cal .pg-day');
  const year = +(await page.textContent('[data-year-now]'));
  ok((await page.locator('.pg-cal .pg-day').count()) >= 365, `a square for every day of ${year}`);
  await page.locator('.pg-cal .pg-day[data-c]').first().hover();
  await page.waitForFunction(() => /won|drawn|lost/.test(document.querySelector('.pg-card')?.textContent || ''));
  ok(/won|drawn|lost/.test(await page.textContent('.pg-card')), "a day's card");
  await page.click('[data-year="-1"]');
  await page.waitForFunction((year) => document.querySelector('[data-year-now]')?.textContent.trim() === String(year - 1), year);
  ok(+(await page.textContent('[data-year-now]')) === year - 1, '‹ goes back a year');
  await page.click('[data-cal-mode] button.dd');
  await page.locator('.menu .mi', { hasText: /wins/i }).first().click();
  await page.waitForFunction(() => /More wins/.test(document.querySelector('[data-cal-legend]')?.textContent || ''));
  ok(/More wins/.test(await page.textContent('[data-cal-legend]')), 'the measure: wins less losses, with its legend');
  await page.click('[data-cal-mode] button.dd');
  await page.locator('.menu .mi').first().click();

  // the sunburst: a click opens a move out, the middle goes back
  await page.locator('.pg-sun').scrollIntoViewIfNeeded();
  await page.waitForSelector('.pg-arc');
  await page.locator('.pg-arc').first().dispatchEvent('click');
  await page.waitForFunction(() => /1\. e4/.test(document.querySelector('.pg-sun-line')?.textContent || ''));
  ok(/1\. e4/.test(await page.textContent('.pg-sun-line')), 'clicking an arc opens it out (1. e4)');
  await page.locator('.pg-sun-back').dispatchEvent('click');
  await page.waitForFunction(() => !document.querySelector('.pg-sun-line'));
  ok((await page.locator('.pg-sun-line').count()) === 0, 'the middle goes back');
  await page.click('.pg-sides [data-side="black"]');
  await page.waitForFunction(() => /As Black/.test(document.querySelector('.pg-sides .lib-own.on')?.textContent || ''));
  ok(/As Black/.test(await page.textContent('.pg-sides .lib-own.on')), 'As Black shows your moves as Black');
  const sun = await page.evaluate(() => { const a = document.querySelector('.pg-sun').getBoundingClientRect(), b = document.querySelector('.pg-sun-aside').getBoundingClientRect(); return { w: Math.round(a.width), h: Math.round(a.height), beside: b.left >= a.right - 1 }; });
  ok(sun.w <= 580 && Math.abs(sun.w - sun.h) < 12 && sun.beside, `the sunburst keeps its size (${sun.w} × ${sun.h}) with its key beside it`);

  // the opponents, the flow, the galleries
  ok((await page.locator('.pg-expect .pg-xp').count()) >= 3, 'expected and actual: the dots');
  ok((await page.locator('.pg-canvas canvas').count()) === 1, "the opponents' ratings on a canvas");
  ok((await page.locator('.pg-rival').count()) >= 3, 'rivals');
  ok((await page.locator('.pg-flow .pg-rib').count()) >= 1, 'the flow from move 20');
  ok((await page.locator('.pg-gallery .pg-gal').count()) >= 3, 'the mates you gave, as boards');

  // what needs analysed games or an engine, drawn by the modules from made-up numbers: accuracy as one chart with a tab for
  // each phase, the tilt sentence only when it says something, the opening table's top 8 and all, the strongest engine
  // beaten as a milestone
  const made = await page.evaluate(async () => {
    const play = await import('/static/views/progressplay.js'), games = await import('/static/views/progressgames.js'), time = await import('/static/views/progresstime.js'), kit = await import('/static/views/progresskit.js');
    const months = Array.from({ length: 30 }, (_, i) => ({ month: 2024 * 12 + i, n: 5, q: [60 + (i % 7), 70 + (i % 9), 80 + (i % 5)],
      phases: { opening: { n: 5, q: [70, 80, 90] }, middlegame: { n: 5, q: [60, 70, 80] }, ...(i < 12 ? {} : { endgame: { n: 3, q: [50, 65, 80] } }) } }));
    const holder = document.createElement('div');
    const draw = (kind, w) => { holder.innerHTML = play.accuracyChart(months, kind, w, new kit.Cards()); const s = holder.querySelector('svg'); return s ? { w: +s.getAttribute('width'), h: +s.getAttribute('height'), dots: holder.querySelectorAll('circle[data-c]').length, aria: s.getAttribute('aria-label') } : null; };
    const row = (i) => ({ name: 'Opening ' + i, eco: 'A0' + (i % 10), colour: i % 2 ? 'white' : 'black', g: 100 - i, w: 40, d: 10, l: 50 - i, acc: 70, accN: 5, out: 50, outN: 5 });
    const rows = Array.from({ length: 12 }, (_, i) => row(i));
    const html = (h) => { holder.innerHTML = h; return { rows: holder.querySelectorAll('tr[data-opening]').length, button: holder.querySelector('[data-open-all]')?.textContent.trim() || '' }; };
    const ms = (list) => { holder.innerHTML = play.milestones(list, (k) => k); return holder.textContent; };
    return {
      kinds: play.accKinds(months), wide: draw('game', 1200), narrow: draw('endgame', 340), none: play.accuracyChart([], 'game', 800, new kit.Cards()),
      tilts: time.tiltWords({ losses: { g: 50, s: 20 }, win: { g: 100, s: 50 } }, 0.5), fights: time.tiltWords({ losses: { g: 50, s: 30 }, win: { g: 100, s: 50 } }, 0.5),
      steady: time.tiltWords({ losses: { g: 50, s: 25 }, win: { g: 100, s: 50 } }, 0.5), few: time.tiltWords({ losses: { g: 4, s: 0 }, win: { g: 100, s: 50 } }, 0.5), afterWin: time.tiltWords({ losses: { g: 4, s: 0 }, win: { g: 100, s: 60 } }, 0.5),
      top: html(games.openingTable(rows)), all: html(games.openingTable(rows, true)), small: html(games.openingTable(rows.slice(0, 8))),
      bot: ms([{ kind: 'bot', day: 20000, id: 'g1', opp: 'Lichess AI', level: 3, n: 0 }]), botElo: ms([{ kind: 'bot', day: 20000, id: 'g1', opp: 'Stockfish', n: 1500 }]),
    };
  });
  ok(made.kinds.join() === 'game,opening,middlegame,endgame' && made.wide && made.wide.w === 1200 && made.wide.dots === 30 && made.wide.h <= 300, `accuracy is one chart a tab picks (${made.kinds.join('/')}, ${made.wide?.w} × ${made.wide?.h}, ${made.wide?.dots} months)`);
  ok(made.narrow && made.narrow.w === 340 && made.narrow.dots === 18 && /Endgame/.test(made.narrow.aria) && made.none === '', 'a phase tab draws only the months that reached it, at a phone\'s width too; no months, no chart');
  ok(/After two losses in a row you score 40%, 10 points under/.test(made.tilts) && /over your usual/.test(made.fights) && made.steady === '' && made.few === '' && /After a win you score 60%/.test(made.afterWin), 'the tilt sentence says something, or nothing');
  ok(made.top.rows === 8 && /All 12 openings/.test(made.top.button) && made.all.rows === 12 && made.all.button === '' && made.small.rows === 8 && made.small.button === '', 'the opening table: the top 8 and a button for all of them');
  ok(/The strongest engine you've beaten: Lichess AI level 3/.test(made.bot) && !/Against/.test(made.bot) && /Stockfish at 1,500/.test(made.botElo), 'the strongest engine beaten is a milestone');
  const payload = (await api('/api/stats/progress?tz=UTC')).body;
  ok(!('endings' in payload) && !('lengths' in payload) && !('bots' in payload) && !('exits' in payload.openings) && !('moves' in payload.habits) && !('median' in payload.habits) && Object.keys(payload.sessions.after).every((k) => k === 'win' || k === 'losses'), 'the numbers only the cut panels read are not sent');

  // the openings' table opens the library on that opening
  await page.locator('.pg-table tr[data-opening]').first().click();
  await page.waitForSelector('.lib-table tbody tr');
  ok(/#\/library\/.*opening=/.test(await hash()), "an opening's row opens the library on it");
  await page.goBack();
  await page.waitForSelector('.pg-gallery .pg-gal');
  await page.locator('.pg-gallery .pg-gal').first().click();
  await page.waitForSelector('.bp-wait, .board', { timeout: 10000 });
  await page.waitForFunction(() => /^#\/analyse\/li-zk\d+$/.test(location.hash));
  ok(/^#\/analyse\/li-zk\d+$/.test(await hash()), `a mate opens its game in Analyse (${await hash()})`);
  await page.goto(BASE + '#/progress');
  await page.waitForSelector('.pg-career');
  await settle();

  // the year in review: its button opens the years, Enter picks the newest; the cards step with →
  await page.click('[data-yir-host] button');
  await page.waitForSelector('.menu .mi');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.pg-yir-card');
  const first = await page.textContent('.pg-yir-card .label');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction((first) => document.querySelector('.pg-yir-card .label')?.textContent !== first && document.querySelector('.pg-yir-dots i:nth-child(2)')?.className === 'on', first);
  ok((await page.textContent('.pg-yir-card .label')) !== first && (await page.locator('.pg-yir-dots i').nth(1).getAttribute('class')) === 'on', 'the year in review steps through its cards');
  await snap(page, OUT + 'progress-review.png');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'hidden' });

  // then and now: two stretches, compared once scrolled to
  await page.locator('#pg-cmp-h').scrollIntoViewIfNeeded();
  await page.waitForSelector('.pg-cmp tbody tr', { timeout: 10000 });
  ok((await page.locator('.pg-cmp tbody tr').count()) >= 10, 'then and now: the table');
  await page.click('[data-cmp-jump]');
  await page.waitForSelector('.menu .mi');
  await page.click('.menu .mi:has-text("Your first half")');
  await page.waitForFunction(() => /Then ·/.test(document.querySelector('.pg-cmp thead')?.textContent || ''));
  ok(/Then ·/.test(await page.textContent('.pg-cmp thead')), 'another pair of stretches');

  // screenshots: both themes, and a phone
  for (const theme of ['light', 'dark']) {
    await page.evaluate((th) => { document.documentElement.dataset.theme = th; }, theme);
    await page.evaluate(() => scrollTo(0, 0));
    await still(page);
    await snap(page, OUT + `progress-${theme}.png`, { fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth + 1);
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'nothing runs off the side at 390 px');
  await snap(page, OUT + 'progress-390.png', { fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });

  // nothing matches: the empty state, and Clear filters brings everything back
  await page.goto(BASE + '#/progress/from=2030-01-01');
  await page.waitForSelector('.pg-empty');
  ok(/No games match/.test(await page.textContent('.pg-empty')), 'filters that match nothing say so');
  await page.click('[data-clear2]');
  await page.waitForSelector('.pg-career');
  ok((await hash()) === '#/progress', 'and clearing them brings the games back');

  ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' / ') : ''));
  await browser.close();
  done();
})().catch((e) => { console.error(e); process.exit(1); });
