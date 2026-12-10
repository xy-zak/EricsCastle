// The shared harness of the browser suites: the ok/fail count and its final line, the browser/context/page,
// the errors a suite fails on, screenshots (only with E2E_SHOTS=1), waits, the page-side api and until. Each suite keeps its own
// area-specific helpers.
const { chromium } = require('playwright');

let fails = 0;
const ok = (cond, what) => { console.log((cond ? 'ok   ' : 'FAIL ') + what); if (!cond) fails++; };
const failures = () => fails;
// the last line every suite prints: its count, and exit 1 on a failure
const done = () => {
  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// frames(page): two animation frames, for the browser to have drawn and laid out what it was just asked to
const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
// still(page): no finite animation is running any more (an entrance, a transition), before a screenshot or a
// measurement; an endless one (a waiting bar, a caret) never ends and is left alone
const still = (page) => page.waitForFunction(() => document.getAnimations().every((a) => {
  const t = a.effect?.getTiming?.();
  return a.playState !== 'running' || t?.iterations === Infinity;
}));

// until(fn, ms): polls fn (120 ms apart) until it answers something truthy or the time is up; its last answer
async function until(fn, ms = 20000, step = 120) {
  const end = Date.now() + ms;
  let v;
  while (!(v = await fn()) && Date.now() < end) await wait(step);
  return v;
}

// launch(opts): a browser, a context (the usual viewport and light colour scheme unless given) and a page
async function launch(opts = {}) {
  const { viewport = { width: 1280, height: 820 }, colorScheme = 'light', ...rest } = opts;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport, colorScheme, ...rest });
  const page = await ctx.newPage();
  return { browser, ctx, page };
}

// watch(page, opts): the listeners a suite fails on, pushing into errors (opts.errors, or a new array, returned).
//   expected(status, url, method)  a refusal the step asks for (a 409 without an engine, a 404 of a deleted game)
//   ignoreConsole(text, url)       other console lines to let pass
//   ignoreFailed(url, text, method) enables the requestfailed listener and says which aborts are on purpose
//   response: false / console: false / dialog: false  turn a listener off
//   name  a page's name when several are watched; websocket  its own handler
function watch(page, opts = {}) {
  const errors = opts.errors || [];
  const name = opts.name ? opts.name + ' ' : '';
  const expected = opts.expected || (() => false);
  const ignoreConsole = opts.ignoreConsole || (() => false);
  const levels = opts.levels || ['error', 'warning'];
  if (opts.console !== false) page.on('console', (m) => {
    if (!levels.includes(m.type())) return;
    const url = m.location().url || '';
    if (ignoreConsole(m.text(), url)) return;
    const refused = /Failed to load resource: the server responded with a status of (\d+)/.exec(m.text());
    if (refused && expected(+refused[1], url)) return;
    errors.push(`${name}${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`${name}pageerror: ${e.message}`));
  if (opts.response !== false) page.on('response', (r) => {
    if (r.status() >= 400 && !expected(r.status(), r.url(), r.request().method())) errors.push(`${name}${r.status()} ${r.url()}`);
  });
  if (opts.dialog !== false) page.on('dialog', (d) => { errors.push(`${name}browser dialog: ${d.message()}`); d.dismiss(); });
  if (opts.ignoreFailed) page.on('requestfailed', (r) => {
    const text = r.failure()?.errorText || '';
    if (opts.ignoreFailed(r.url(), text, r.method())) return;
    errors.push(`${name}failed request ${r.url()} ${text}`);
  });
  if (opts.websocket) page.on('websocket', opts.websocket);
  return errors;
}

// api(page, path, opt): the app's own JSON routes, from inside the page (its origin, its cookies)
const api = (page, path, opt = {}) => page.evaluate(async ([path, opt]) => {
  const res = await fetch(path, { method: opt.method || 'GET', headers: opt.body ? { 'Content-Type': 'application/json' } : {}, body: opt.body ? JSON.stringify(opt.body) : undefined });
  return { status: res.status, body: res.status === 204 ? null : await res.json().catch(() => null) };
}, [path, opt]);

// request(base, path, opt): the same from node, for setup before a page exists
async function request(base, path, opt = {}) {
  const res = await fetch(base + path.replace(/^\//, ''), { method: opt.method || 'GET', headers: opt.body ? { 'Content-Type': 'application/json' } : {}, body: opt.body ? JSON.stringify(opt.body) : undefined });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body };
}

// shot(target, file, opts): a screenshot of a page or a locator, written to file (suites pass their shots/ path). Nothing
// checks the pictures, they are for a person to look at after a UI change, so they are off unless E2E_SHOTS=1 (or
// `node run.js --shots`): then shot() does nothing and answers undefined at once. A suite must not use what shot()
// returns.
const SHOTS = !!process.env.E2E_SHOTS && process.env.E2E_SHOTS !== '0';
const shot = (target, file, opts = {}) => (SHOTS ? target.screenshot({ path: file, ...opts }).then(() => undefined) : Promise.resolve());

module.exports = { ok, failures, done, wait, frames, still, until, launch, watch, api, request, shot, chromium };
