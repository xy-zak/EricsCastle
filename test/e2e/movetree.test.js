// MoveTree (web/analysis/movetree.js), the reader's tree of moves. Run by run.js on a server with an EMPTY data folder
// (no fake sites, no engine); or: node movetree.test.js <baseURL>.
// Imports fixtures/movetree.pgn as a study (three chapters: variations four deep, comments in every place, NAGs, a set-up
// position with Black to move and a variation on its first move), fetches each chapter's JSON and mounts a MoveTree in
// the page. Checks: the text and the move numbers ("3… a6" after a comment, the Black-first set-up), the variations
// (a block at depth 1, parentheses deeper), the glyphs and their tips (hovered, too), a click calling onPick, current()
// inking one element and keeping it in view without rebuilding, the path helpers against every node and against Go's
// paths (GET /api/studies/at), escaped comment text, a chapter of 700 moves, intro: false, phone width, both themes,
// movetree.css loading, console errors. Screenshots go to ./shots/.
const fs = require('fs');
const { ok, done, until, frames, still, launch, watch, request, shot: snap } = require('./lib.js');
const BASE = process.argv[2] || 'http://localhost:8484/';
const OUT = __dirname + '/shots/';  // gitignored
const PGN = fs.readFileSync(__dirname + '/fixtures/movetree.pgn', 'utf8');

(async () => {
  const { browser, page } = await launch();
  const errors = watch(page);
  const shot = (name, opts = {}) => snap(page, OUT + name + '.png', opts);
  const sheets = [];
  page.on('response', (r) => { if (/movetree\.css/.test(r.url())) sheets.push(r.status()); });

  // ── the study and its chapters, from the server ──
  const imp = await request(BASE, '/api/studies/import', { method: 'POST', body: { pgn: PGN } });
  ok(imp.status === 200 && imp.body.study.chapters === 3 && imp.body.errors.length === 0, 'the fixture imports as one study of three chapters');
  const id = imp.body.study.id;
  const chapters = [];
  for (let n = 1; n <= 3; n++) chapters.push((await request(BASE, `/api/studies/${id}/chapters/${n}`)).body);
  ok(chapters.every((c) => c.warnings.length === 0), 'no chapter has a warning');

  await page.goto(BASE);
  await page.waitForSelector('.tabs .tab');
  ok(sheets.length > 0 && sheets.every((s) => s === 200), 'movetree.css loads (200)');

  // the module, a host box, a MoveTree in it and a transcript of its text, in the page
  await page.evaluate(async () => {
    const m = await import('/static/analysis/movetree.js');
    window.__m = m;
    // the text as a reader sees it: {comment paragraphs}, the running moves, [a variation block]
    const dump = (node) => [...node.children].map((c) => {
      if (c.classList.contains('mt-intro')) return '{' + [...c.children].map((p) => p.textContent).join(' | ') + '}';
      if (c.classList.contains('mt-flow')) return c.textContent.replace(/\s+/g, ' ').trim();
      if (c.classList.contains('mt-c')) return '{' + c.textContent + '}';
      if (c.classList.contains('mt-var')) return '[' + dump(c) + ']';
      return '<' + c.className + '>';
    }).join(' ');
    window.__dump = () => dump(window.__t.root);
  });
  // mount(chapter, opts, css): a fresh MoveTree in a fixed box
  const mount = (chapter, opts = {}, css = '') => page.evaluate(([chapter, opts, css]) => {
    window.__t?.destroy();
    document.getElementById('mt-host')?.remove();
    const host = document.createElement('div');
    host.id = 'mt-host';
    host.style.cssText = 'position:fixed;inset:0;z-index:100;background:var(--bg);padding:1rem;box-sizing:border-box;' + css;
    document.body.appendChild(host);
    window.__picks = [];
    window.__ch = chapter;
    window.__t = new window.__m.MoveTree(host, { ...opts, onPick: (path, node) => window.__picks.push({ path, san: node?.san, same: node === window.__m.at(chapter, path) }) });
    window.__t.set(chapter);
    return window.__t.root.querySelectorAll('[data-path]').length;
  }, [chapter, opts, css]);
  const text = () => page.evaluate(() => window.__dump());
  const cur = () => page.evaluate(() => [...window.__t.root.querySelectorAll('.cur')].map((e) => e.dataset.path));

  // ── chapter 1: the text, the numbers, the nesting ──
  const buttons = await mount(chapters[0]);
  const count = (c) => { let n = 0; const go = (ns) => ns.forEach((m) => { n++; go(m.children || []); }); go(c.moves); return n; };
  ok(buttons === count(chapters[0]), `chapter 1: a button for each of its ${buttons} moves`);
  const t1 = await text();
  const expect1 =
    "{The first paragraph of the chapter's own note. | The second paragraph comes after a blank line. It has a line break inside it.} " +
    "1. e4 e5 2. Nf3 Nc6 3. Bc4! {The Italian bishop looks at f7.} {Black has three good replies.} 3… Bc5 " +
    "[3… Nf6!? {The Two Knights.} 4. Ng5 (4. d3 A quiet try. 4… Bc5 (4… d5 5. exd5 Nxd5 (5… Na5)) 5. c3) 4… d5 5. exd5 Nxd5] " +
    "[3… Be7 4. d4] " +
    "4. c3± {White builds the centre.} 4… Nf6 5. d4 exd4 6. cxd4 Bb4+ 7. Nc3 Nxe4?! 8. O-O Bxc3 9. d5";
  ok(t1 === expect1, 'chapter 1: the chapter note, the mainline as running text, comments breaking it, variations after the move they replace' + (t1 === expect1 ? '' : `\n  got:      ${t1}\n  expected: ${expect1}`));
  ok(/\{The Italian bishop looks at f7\.\} \{Black has three good replies\.\} 3… Bc5/.test(t1), 'chapter 1: a Black move after a comment has its number (3… Bc5)');
  ok(/\[3… Nf6!\? \{The Two Knights\.\} 4\. Ng5/.test(t1), 'chapter 1: a variation starts with its number and a comment after its first move breaks it');
  ok(/4\. Ng5 \(4\. d3 A quiet try\. 4… Bc5 /.test(t1) && /5\. c3\) 4… d5/.test(t1), 'chapter 1: a variation of a variation in parentheses, its comment inline, a number on the Black move after it');
  const nest = await page.evaluate(() => {
    const r = window.__t.root, q = (s) => r.querySelectorAll(s).length;
    return {
      blocks: q(':scope > .mt-var'), nestedBlocks: q('.mt-var .mt-var'), blockInParens: q('.mt-v .mt-var'),
      parens: q('.mt-v'), deepest: q('.mt-v .mt-v .mt-v'), outerParens: q(':scope > .mt-flow .mt-v'),
      varFlowMoves: q('.mt-var .mt-flow'), roles: [...r.querySelectorAll('.mt-var')].every((v) => v.getAttribute('role') === 'group' && v.getAttribute('aria-label')),
      size: [r.querySelector('.mt-flow .mt-m'), r.querySelector('.mt-var .mt-m')].map((e) => parseFloat(getComputedStyle(e).fontSize)),
      colour: [r.querySelector('.mt-flow .mt-m'), r.querySelector('.mt-var .mt-m')].map((e) => getComputedStyle(e).color),
    };
  });
  ok(nest.blocks === 2 && nest.nestedBlocks === 0 && nest.blockInParens === 0, 'chapter 1: two variation blocks at depth 1, none inside another');
  ok(nest.parens === 3 && nest.deepest === 1 && nest.outerParens === 0, 'chapter 1: three parenthesised variations (depth 2 to 4, nested), none in the mainline');
  ok(nest.roles, 'chapter 1: each block is a labelled group');
  ok(nest.size[1] < nest.size[0] && nest.colour[0] !== nest.colour[1], `chapter 1: a variation is in smaller, fainter type (${nest.size[1]}px vs ${nest.size[0]}px)`);
  const pad = await page.evaluate(() => { const v = window.__t.root.querySelector('.mt-var'), m = window.__t.root.querySelector('.mt-flow'); return v.getBoundingClientRect().left - m.getBoundingClientRect().left; });
  ok(pad > 8, `chapter 1: a variation block is indented (${Math.round(pad)}px)`);
  const labels = await page.evaluate(() => ['', '5.v1', '6'].map((p) => window.__t.root.querySelector(`[data-path="${p || '1'}"]`)?.getAttribute('aria-label')));
  ok(labels[0] === '1. e4' && labels[1] === '3… Nf6, Interesting move' && labels[2] === '3… Bc5', 'chapter 1: each move has a spoken label with its number: ' + labels.join(' | '));
  await frames(page);
  await shot('movetree-light', { fullPage: false });

  // ── chapter 2: a variation on Black's first move, a comment before a variation, multi-paragraph comments, NAGs ──
  await mount(chapters[1]);
  const t2 = await text();
  const expect2 =
    "1. e4 e5 [{A different game altogether.} 1… c5 2. Nf3 d6] 2. Nf3 Nc6 3. Bb5 {The Spanish.} {It is named after a bishop of Madrid.} " +
    "3… a6 4. Ba4= Nf6∞ 5. O-O⩲ Be7⩱ [5… Nxe4? 6. d4 b5 7. Bb3 d5] " +
    "6. Re1± b5∓ 7. Bb3+− d6−+ 8. c3⨀ O-O⨀ 9. h3⟳ Nb8⟳ 10. d4↑ Nbd7↑ 11. Nbd2→ Bb7→ 12. Bc2⇆ Re8⇆ 13. Nf1⊕ Bf8⊕ 14. Ng3∆ g6N 15. a4 c5";
  ok(t2 === expect2, 'chapter 2: a variation on Black\'s first move, its opening comment, the two-paragraph comment and "3… a6", the glyphs, unknown NAGs left out' + (t2 === expect2 ? '' : `\n  got:      ${t2}\n  expected: ${expect2}`));
  ok(/^1\. e4 e5 \[\{A different game altogether\.\} 1… c5/.test(t2), 'chapter 2: a variation\'s opening comment shows before its first move, which has its number');
  const glyphs = await page.evaluate(() => [...window.__t.root.querySelectorAll('.mt-p')].map((g) => [g.textContent, g.dataset.tip]));
  const words = {
    '=': 'Equal position', '∞': 'Unclear position', '⩲': 'White is slightly better', '⩱': 'Black is slightly better', '±': 'White is better', '∓': 'Black is better',
    '+−': 'White is winning', '−+': 'Black is winning', '⟳': ['White is ahead in development', 'Black is ahead in development'],
    '↑': ['White has the initiative', 'Black has the initiative'], '→': ['White has the attack', 'Black has the attack'],
    '⇆': ['White has counterplay', 'Black has counterplay'], '⊕': ['White is short of time', 'Black is short of time'], '∆': 'With the idea', 'N': 'Novelty',
  };
  const seen = {};
  const wrong = glyphs.filter(([g, tip]) => {
    if (g === '⨀') return !['White is in zugzwang', 'Black is in zugzwang'].includes(tip);
    const w = [].concat(words[g] || []), k = (seen[g] = (seen[g] || 0) + 1) - 1;
    return w.length === 0 || (w.length === 1 ? tip !== w[0] : tip !== w[k]);
  });
  ok(glyphs.length === 22 && wrong.length === 0, `chapter 2: ${glyphs.length} position glyphs, each with its tip in words` + (wrong.length ? ': ' + JSON.stringify(wrong) : ''));
  const nxe4 = await page.evaluate(() => {
    const e = [...window.__t.root.querySelectorAll('.mt-var .mt-m')].find((b) => b.textContent.startsWith('Nxe4'));
    const g = e.querySelector('.mt-g'), probe = document.createElement('i');
    probe.style.color = 'var(--orange)';
    document.body.appendChild(probe);
    const r = { text: g.textContent, tip: g.dataset.tip, cls: g.className, same: getComputedStyle(g).color === getComputedStyle(probe).color };
    probe.remove();
    return r;
  });
  ok(nxe4.text === '?' && nxe4.tip === 'Mistake' && nxe4.cls === 'mt-g mt-orange' && nxe4.same, 'chapter 2: $2 is a "?" in the label orange with the tip Mistake');
  // the same marks in chapter 1: ! blue, !? violet, ?! orange, with the tips
  await mount(chapters[0]);
  const m1 = await page.evaluate(() => {
    const out = {};
    for (const g of window.__t.root.querySelectorAll('.mt-g')) {
      const c = [...g.classList].find((x) => x !== 'mt-g'), probe = document.createElement('i');
      probe.style.color = `var(--${c.slice(3)})`;
      document.body.appendChild(probe);
      out[g.textContent] = [g.dataset.tip, c, getComputedStyle(g).color === getComputedStyle(probe).color];
      probe.remove();
    }
    return out;
  });
  ok(JSON.stringify(m1) === JSON.stringify({ '!': ['Good move', 'mt-blue', true], '!?': ['Interesting move', 'mt-violet', true], '?!': ['Dubious move', 'mt-orange', true] }),
    'chapter 1: ! (blue), !? (violet) and ?! (orange) straight after the SAN, in the label colours, with tips: ' + JSON.stringify(m1));
  ok(await page.evaluate(() => { const b = window.__t.root.querySelector('[data-path="5"]'); return b.firstChild.nodeType === 3 && b.firstChild.nodeValue === 'Bc4' && b.lastElementChild.classList.contains('mt-g'); }), 'the glyph comes straight after the SAN inside the move\'s button');
  // hovering a glyph shows the app's tooltip
  await page.hover('[data-path="7"] .mt-p');
  const tip = await until(() => page.evaluate(() => { const t = document.querySelector('.tip.on'); return t && t.textContent; }), 4000);
  ok(tip === 'White is better', 'hovering a position glyph shows its tip in the app\'s tooltip: ' + tip);
  await page.mouse.move(2, 2);

  // ── chapter 3: Black to move from a set-up position, a variation on Black's first move ──
  await mount(chapters[2]);
  const t3 = await text();
  const expect3 =
    "{Black to move in a set-up position.} 4… Nf6 [4… d6 5. d4 (5. d3 Nf6 (5… Be6)) 5… exd4] [4… Qe7 5. O-O] 5. d4 exd4 6. cxd4 Bb4+ 7. Nc3";
  ok(t3 === expect3, 'chapter 3: a set-up position with Black to move starts "4… Nf6", its variations on that move follow it, "5… exd4" after a variation' + (t3 === expect3 ? '' : `\n  got:      ${t3}\n  expected: ${expect3}`));

  // ── intro: false, an empty chapter ──
  await mount(chapters[2], { intro: false });
  ok(!(await page.evaluate(() => window.__t.root.querySelector('.mt-intro'))) && (await text()).startsWith('4… Nf6'), 'intro: false leaves the chapter\'s own comment out');
  await mount({ comment: '', moves: [] });
  ok((await page.evaluate(() => window.__t.root.textContent.trim())) === 'No moves yet.', 'a chapter with no moves says so');
  await mount({ comment: 'Only a note.', moves: [] });
  ok((await text()) === '{Only a note.}', 'a bare position with a note shows just the note');

  // ── onPick, current ──
  await mount(chapters[0]);
  await page.click('[data-path="5.v1"]');
  await page.click('[data-path="5.v1.1"]');
  const picks = await page.evaluate(() => window.__picks);
  ok(picks[0].path === '5.v1' && picks[0].san === 'Nf6' && picks[0].same, 'a click on a variation\'s first move picks "5.v1" (Nf6), with the tree\'s own node');
  ok(picks[1].path === '5.v1.1' && picks[1].san === 'Ng5' && picks[1].same, 'a click on the next one picks "5.v1.1" (Ng5)');
  await page.evaluate(() => { window.__picks.length = 0; });
  await page.click('[data-path="7"] .mt-p');
  ok((await page.evaluate(() => window.__picks.map((p) => p.path + ':' + p.san))).join() === '7:c3', 'a click on a glyph picks its move');

  await page.evaluate(() => {
    window.__marks = [...window.__t.root.querySelectorAll('[data-path]')];
    window.__t.current('5.v1.1');
  });
  ok((await cur()).join() === '5.v1.1', 'current("5.v1.1") inks Ng5 and nothing else');
  const aria = await page.evaluate(() => [...window.__t.root.querySelectorAll('[aria-current]')].map((e) => e.dataset.path + '=' + e.getAttribute('aria-current')));
  ok(aria.join() === '5.v1.1=true', 'aria-current="true" on that move only: ' + aria.join());
  const ink = await page.evaluate(() => { const e = document.createElement('i'); e.style.cssText = 'background:var(--ink);color:var(--bg)'; document.body.appendChild(e); const c = getComputedStyle(e); const r = [c.backgroundColor, c.color].join(); e.remove(); return r; });
  // the colour change is a short transition: wait for it to end
  const inked = await until(() => page.evaluate((ink) => { const c = getComputedStyle(window.__t.root.querySelector('.cur')); return [c.backgroundColor, c.color].join() === ink; }, ink), 3000);
  ok(inked, 'the current move is inked (ink background, paper text), as in the move list');
  await page.evaluate(() => window.__t.current('4'));
  ok((await cur()).join() === '4', 'current("4") moves the ink: still exactly one');
  await page.evaluate(() => window.__t.current(''));
  ok((await cur()).length === 0 && (await page.evaluate(() => window.__t.root.querySelectorAll('[aria-current]').length)) === 0, 'current("") inks nothing (the start)');
  await page.evaluate(() => window.__t.current('3.v9'));
  ok((await cur()).length === 0, 'current() with a path that isn\'t there inks nothing');
  ok(await page.evaluate(() => window.__t.root.querySelectorAll('[data-path]').length === window.__marks.length && [...window.__t.root.querySelectorAll('[data-path]')].every((e, i) => e === window.__marks[i])), 'current() rebuilt nothing: every move is the same element');
  await page.evaluate(() => window.__t.current('4'));
  const stops = await page.evaluate(() => [...window.__t.root.querySelectorAll('[tabindex="0"]')].map((e) => e.dataset.path));
  ok(stops.join() === '4', 'one tab stop in the whole tree, the current move: ' + stops.join());
  await page.evaluate(() => window.__t.current(''));
  ok((await page.evaluate(() => [...window.__t.root.querySelectorAll('[tabindex="0"]')].map((e) => e.dataset.path))).join() === '1', 'at the start the one tab stop is the first move');
  await page.evaluate(() => window.__t.set(window.__ch));
  ok((await cur()).length === 0, 'set() again starts with nothing inked');

  // ── keeping it in view: a short box, the page itself never scrolls ──
  await mount(chapters[1], {}, 'height:12rem;bottom:auto;overflow:hidden;');
  const box = await page.evaluate(() => { const r = window.__t.root; return { ch: r.clientHeight, sh: r.scrollHeight }; });
  ok(box.sh > box.ch + 40, `chapter 2 in a short box scrolls inside it (${box.sh}px of text in ${box.ch}px)`);
  const lastBtn = await page.evaluate(() => [...window.__t.root.querySelectorAll('[data-path]')].pop().dataset.path);
  await page.evaluate((p) => window.__t.current(p), lastBtn);
  const inView = () => page.evaluate(() => {
    const r = window.__t.root.getBoundingClientRect(), b = window.__t.root.querySelector('.cur').getBoundingClientRect();
    return { visible: b.top >= r.top - 1 && b.bottom <= r.bottom + 1, top: window.__t.root.scrollTop, page: [scrollY, document.scrollingElement.scrollTop] };
  });
  await until(async () => (await inView()).visible, 4000);
  let v = await inView();
  ok(v.visible && v.top > 0 && v.page.every((y) => y === 0), `the last move (${lastBtn}) is scrolled into view inside the tree (scrollTop ${Math.round(v.top)}), the page not at all`);
  await page.evaluate(() => window.__t.current('3'));
  await until(async () => (await inView()).visible, 4000);
  v = await inView();
  ok(v.visible, 'a move above the part in view is scrolled back into view');
  await page.evaluate(() => window.__t.current(''));
  await until(() => page.evaluate(() => window.__t.root.scrollTop === 0), 4000);
  ok(await page.evaluate(() => window.__t.root.scrollTop === 0), 'current("") scrolls back to the top');
  const fade = await until(() => page.evaluate(() => window.__t.root.classList.contains('more-end') && !window.__t.root.classList.contains('more-start')), 3000);
  ok(fade, 'the bottom edge fades while more text lies below');

  // ── the helpers, against every node ──
  await page.evaluate((cs) => { window.__chapters = cs; }, chapters);
  const h = await page.evaluate(async () => {
    const { at, pathOf, walk, parentPath, nextPath, prevPath, lineTo, variationsAt, childrenAt } = window.__m;
    const out = { nodes: 0, bad: [], parents: [], nexts: [], lines: [], dom: [] };
    for (const [ci, tree] of window.__chapters.entries()) {
      const want = new Set();
      walk(tree, (path, n, parent) => {
        out.nodes++;
        want.add(path);
        if (at(tree, path) !== n) out.bad.push(`at ${ci + 1}:${path}`);
        if (pathOf(tree, n) !== path) out.bad.push(`pathOf ${ci + 1}:${path}`);
        const pp = parentPath(tree, path);
        if (at(tree, pp) !== parent) out.parents.push(`${ci + 1}:${path}→${pp}`);
        if (prevPath(tree, path) !== pp) out.parents.push(`prev ${path}`);
        const np = nextPath(tree, path), kids = n.children || [];
        if (kids.length ? at(tree, np) !== kids[0] : np !== null) out.nexts.push(`${ci + 1}:${path}→${np}`);
        const line = lineTo(tree, path);
        if (line[line.length - 1] !== n || (parent && line[line.length - 2] !== parent) || (!parent && line.length !== 1)) out.lines.push(`lineTo ${ci + 1}:${path}`);
        const sibs = variationsAt(tree, path), pn = parent ? parent.children : tree.moves;
        if (sibs.length !== pn.length || !sibs.every((s, i) => s.node === pn[i] && at(tree, s.path) === pn[i]) || sibs.findIndex((s) => s.path === path) !== pn.indexOf(n)) out.lines.push(`siblings ${ci + 1}:${path}`);
        const ch = childrenAt(tree, path);
        if (ch.length !== kids.length || !ch.every((c, i) => c.node === kids[i] && at(tree, c.path) === kids[i])) out.lines.push(`children ${ci + 1}:${path}`);
      });
      // the DOM has exactly these paths, and each button says its own move
      const host = document.createElement('div');
      document.body.appendChild(host);
      const mt = new window.__m.MoveTree(host);
      mt.set(tree);
      const dom = [...host.querySelectorAll('[data-path]')];
      if (dom.length !== want.size || dom.some((b) => !want.has(b.dataset.path) || !b.textContent.startsWith(at(tree, b.dataset.path).san))) out.dom.push(`chapter ${ci + 1}: ${dom.length} buttons for ${want.size} nodes`);
      mt.destroy();
      host.remove();
    }
    return out;
  });
  ok(h.nodes > 80 && h.bad.length === 0, `at(pathOf(n)) === n and pathOf(at(p)) === p for all ${h.nodes} nodes of the three chapters` + (h.bad.length ? ': ' + h.bad.slice(0, 5) : ''));
  ok(h.parents.length === 0 && h.nexts.length === 0, 'parentPath / prevPath / nextPath agree with every node\'s parent and first child' + (h.parents.length + h.nexts.length ? ': ' + [...h.parents, ...h.nexts].slice(0, 5) : ''));
  ok(h.lines.length === 0, 'lineTo ends at the node and the one before it is its parent; variationsAt and childrenAt list the tree\'s own siblings and children, with paths that lead back to them' + (h.lines.length ? ': ' + h.lines.slice(0, 5) : ''));
  ok(h.dom.length === 0, 'each chapter\'s DOM has a button for each walked path and no other: ' + (h.dom.join('; ') || 'yes'));

  const edge = await page.evaluate(() => {
    const { at, nextPath, prevPath, parentPath, lineTo, variationsAt } = window.__m, tree = window.__chapters[0];
    const san = (p) => at(tree, p)?.san;
    return {
      start: at(tree, ''), zero: at(tree, '0'), nul: at(tree, null), first: san('1'), zeroOne: san('0.1'), run: san('2.1.1'),
      bad: ['x', '1..2', 'v0', 'v', 'v9', '-1', '99', '1.v', '1.v1', '5.v1.5', '1e2', '0000001000', '1.', '.1'].map((p) => at(tree, p)),
      v: san('5.v1'), vDeep: san('5.v1.v1.v1.1.v1'), vNot: san('5.v1.v1'),
      next: [nextPath(tree, ''), nextPath(tree, '5'), nextPath(tree, '5.v1'), nextPath(tree, '5.v1.1'), nextPath(tree, '5.v1.4'), nextPath(tree, '17')],
      nextBad: nextPath(tree, '99'),
      prev: [prevPath(tree, ''), prevPath(tree, '1'), prevPath(tree, '5'), prevPath(tree, '5.v1'), prevPath(tree, '5.v1.2'), prevPath(tree, '5.v2'), prevPath(tree, '5.v1.v1.v1.1.v1'), parentPath(tree, '0.3')],
      prevBad: prevPath(tree, 'v5'),
      sans: lineTo(tree, '5.v1.v1.v1.1.v1').map((n) => n.san).join(' '), none: lineTo(tree, '').length, badLine: lineTo(tree, 'v5'),
      sibs: variationsAt(tree, '5.v1').map((s) => s.path + ':' + s.node.san).join(' '), startSibs: variationsAt(tree, '').length, badSibs: variationsAt(tree, 'x'),
    };
  });
  ok(edge.start === null && edge.zero === null && edge.nul === null && edge.first === 'e4' && edge.zeroOne === 'e4' && edge.run === 'Nc6', 'at: "" and "0" are the start (null), "1" the first move, "0.1" and "2.1.1" add up');
  ok(edge.bad.every((n) => n === undefined), 'at: a path that is badly formed or leaves the tree is undefined, as Go\'s At refuses it');
  ok(edge.v === 'Nf6' && edge.vNot === 'd3' && edge.vDeep === 'Na5', `at: variations by vN, to depth four ("5.v1" is ${edge.v}, "5.v1.v1" ${edge.vNot}, "5.v1.v1.v1.1.v1" ${edge.vDeep})`);
  ok(JSON.stringify(edge.next) === JSON.stringify(['1', '6', '5.v1.1', '5.v1.2', null, null]) && edge.nextBad === undefined, 'nextPath: the main continuation (from the start too), null at a line\'s end, undefined for a bad path: ' + JSON.stringify(edge.next));
  ok(JSON.stringify(edge.prev) === JSON.stringify([null, '', '4', '5', '5.v1.1', '5', '5.v1.v1.v1.1', '2']) && edge.prevBad === undefined, 'prevPath / parentPath: the move before; a variation\'s first move leaves from the move it replaces; null at the start; non-canonical input ("0.3"): ' + JSON.stringify(edge.prev));
  ok(edge.sans === 'e4 e5 Nf3 Nc6 Bc4 Nf6 d3 d5 exd5 Na5', 'lineTo: every move from the first to the node, through the variations it sits in: ' + edge.sans);
  ok(edge.none === 0 && edge.badLine === undefined, 'lineTo: nothing for the start, undefined for a bad path');
  ok(edge.sibs === '6:Bc5 5.v1:Nf6 5.v2:Be7' && edge.startSibs === 0 && edge.badSibs === undefined, 'variationsAt: the move and its alternatives with their paths: ' + edge.sibs);

  // ── paths against Go's: the server finds a position's path in this study ──
  const sample = await page.evaluate(() => {
    const out = [];
    for (const [ci, tree] of window.__chapters.entries()) window.__m.walk(tree, (path, n) => { if (path.includes('v')) out.push({ chapter: ci + 1, path, fen: n.fen, san: n.san }); });
    return out;
  });
  const misses = [];
  for (const s of sample) {
    const res = await request(BASE, '/api/studies/at?fen=' + encodeURIComponent(s.fen));
    const mine = (res.body?.studies || []).filter((x) => x.id === id && x.chapter === s.chapter);
    if (!mine.length) { misses.push(`${s.chapter}:${s.path} not found`); continue; }
    // a position reached twice is listed under one of its paths: that one must lead to a node with this position
    const key = (f) => f.split(' ').slice(0, 4).join(' ');
    const there = await page.evaluate(([ci, paths]) => paths.map((p) => window.__m.at(window.__chapters[ci], p)?.fen), [s.chapter - 1, mine.map((x) => x.path)]);
    if (!there.every((f) => f && key(f) === key(s.fen))) misses.push(`${s.chapter}:${s.path} → ${mine.map((x) => x.path)} leads elsewhere`);
    else if (!mine.some((x) => x.path === s.path)) misses.push(`${s.chapter}:${s.path} is ${mine.map((x) => x.path)} in Go`);
  }
  ok(sample.length >= 20 && misses.length === 0, `Go's path for each of ${sample.length} side-line positions (GET /api/studies/at) is the one walk() gives, and at() finds that node` + (misses.length ? ': ' + misses.slice(0, 5).join('; ') : ''));

  // ── text is text, and a long chapter is fast ──
  await mount({
    comment: 'Intro <img src=x onerror="window.__xss=1"> & "quotes"\n\nSecond <b>paragraph</b>',
    moves: [{ san: 'e4<i>', n: 1, comment: 'A <script>window.__xss=2</script> note,\nwrapped.\n\n\nAnd another.', children: [{ san: 'e5', n: 1, black: true }] }],
  });
  await frames(page);
  const x = await page.evaluate(() => ({
    xss: window.__xss, imgs: window.__t.root.querySelectorAll('img, script, b, i').length, text: window.__dump(),
    label: window.__t.root.querySelector('[data-path="1"]').getAttribute('aria-label'),
  }));
  ok(x.xss === undefined && x.imgs === 0, 'comment text and a SAN are escaped: no element comes out of them');
  ok(x.text === '{Intro <img src=x onerror="window.__xss=1"> & "quotes" | Second <b>paragraph</b>} 1. e4<i> {A <script>window.__xss=2</script> note, wrapped.} {And another.} 1… e5', 'paragraphs are kept (blank lines), line breaks inside one are spaces: ' + x.text);
  const big = await page.evaluate(() => {
    const long = 'A long sentence about the structure of the position, the plans for both sides and the typical mistakes. '.repeat(12);
    let head = null, tail = null, n = 0;
    const mk = (i) => ({ san: 'Nf3', n: Math.floor(i / 2) + 1, black: i % 2 === 1, comment: i % 10 === 0 ? long + '\n\n' + long : undefined, children: [] });
    const side = (i, d) => { const s = mk(i); if (d < 3) s.children = [mk(i + 1), ...(i % 3 === 0 ? [side(i + 1, d + 1)] : [])]; return s; };
    const moves = [mk(0)];
    tail = moves[0];
    for (let i = 1; i < 700; i++) {
      const m = mk(i);
      tail.children = i % 25 === 0 ? [m, side(i, 1), side(i, 1)] : [m];
      tail = m;
    }
    const chapter = { comment: long, moves };
    const t0 = performance.now();
    window.__t?.destroy();
    document.getElementById('mt-host')?.remove();
    const host = document.createElement('div');
    host.style.cssText = 'height:20rem;';
    document.body.appendChild(host);
    const mt = new window.__m.MoveTree(host);
    mt.set(chapter);
    const built = performance.now() - t0;
    const buttons = mt.root.querySelectorAll('[data-path]').length;
    const t1 = performance.now();
    mt.current(mt.root.querySelectorAll('[data-path]')[500].dataset.path, true);
    const cur = performance.now() - t1;
    const walked = []; window.__m.walk(chapter, (p) => walked.push(p));
    const same = buttons === walked.length;
    mt.destroy(); host.remove();
    return { built, cur, buttons, same };
  });
  ok(big.same && big.buttons > 700 && big.built < 3000, `a chapter of ${big.buttons} moves with long comments is built in ${Math.round(big.built)} ms (limit 3000), current() in ${Math.round(big.cur)} ms`);

  // ── phone width and both themes ──
  await mount(chapters[0]);
  await page.evaluate(() => window.__t.current('5.v1.1'));
  await page.setViewportSize({ width: 390, height: 800 });
  await frames(page);
  const phone = await page.evaluate(() => ({ docW: document.documentElement.scrollWidth, innerW: innerWidth, rootW: window.__t.root.scrollWidth, rootC: window.__t.root.clientWidth }));
  ok(phone.docW <= phone.innerW && phone.rootW <= phone.rootC, `at 390 px nothing scrolls sideways (page ${phone.docW}/${phone.innerW}, tree ${phone.rootW}/${phone.rootC})`);
  await still(page);
  await shot('movetree-phone');
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await frames(page);
  await shot('movetree-dark');
  await mount(chapters[1]);
  await page.evaluate(() => window.__t.current('12'));
  await still(page);
  await shot('movetree-dark-glyphs');
  const dark = await page.evaluate(() => getComputedStyle(window.__t.root.querySelector('.cur')).backgroundColor);
  ok(dark !== 'rgba(0, 0, 0, 0)', 'the inked move shows in the dark theme too: ' + dark);
  await page.emulateMedia({ colorScheme: 'light' });

  // ── the app's own page still loads with the stylesheet ──
  await page.evaluate(() => { window.__t?.destroy(); document.getElementById('mt-host')?.remove(); });
  await page.goto(BASE + '#/library');
  await page.waitForSelector('.view-library');
  ok(sheets.every((s) => s === 200), 'movetree.css loaded on every page load (200)');

  ok(errors.length === 0, 'no console errors or failed requests' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
  await browser.close();
  done();
})().catch((err) => { console.error(err); process.exit(1); });
