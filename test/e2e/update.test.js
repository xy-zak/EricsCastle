// Updates from the app (docs/UPDATES.md). Run by run.js (record `update` in suites.js), which gives it the path of the program
// it built (version "dev") as its argument; or: node update.test.js <path of a built program>.
//
// The suite starts its own servers, because each needs a version and an environment of its own, and a fake GitHub
// (the release API and its files) that it signs with a key made for the run: the apps get its address and public key from
// ERICSCASTLE_UPDATE_API and ERICSCASTLE_UPDATE_KEY.
//   1. a development build: Home says only the version; Settings says it is a development build, shows the latest release
//      after Check for updates, and offers no install
//   2. a release build with the check on start turned off (nothing asks GitHub by itself): Check for updates, and the
//      states: the latest, a new version (Home's link scrolls Settings to the section), a failed check (quiet on Home),
//      a release with no file for this computer, a folder that can't be written to; the Check on start box
//   3. the check on start, a few seconds after the start, reaches an open Home by the socket
//   4. one real update on Linux: an old and a new build, the new one served by the fake and signed with the test key;
//      the button, the page coming back on the new version with "Updated to …", the .old file gone, the data kept
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const { ok, done, until, still, launch, watch, wait, request } = require('./lib.js');

const DEV = process.argv[2];
if (!DEV || !fs.existsSync(DEV)) {
  console.error('Usage: node update.test.js <path of the built program> (run.js builds it and passes it)');
  process.exit(2);
}
const ROOT = path.resolve(__dirname, '../..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ericscastle-update-'));
const PORT = 8800;
const OLD = '1.0.0_2026.01.01', NEW = '1.1.0_2026.02.01';
// as the page says them: the number, and on Home's version line and This version, the number and the day
const OLD_LONG = '1.0.0 (1 Jan 2026)', NEW_LONG = '1.1.0 (1 Feb 2026)';
const goenv = (k) => execFileSync('go', ['env', k]).toString().trim();
const GOOS = goenv('GOOS'), GOARCH = goenv('GOARCH');
const ASSET = `ericscastle-${GOOS}-${GOARCH}${GOOS === 'windows' ? '.exe' : ''}`;

// the test key: the apps are told its public half
const keys = crypto.generateKeyPairSync('ed25519');
const PUB = keys.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
const sign = (buf) => crypto.sign(null, buf, keys.privateKey).toString('base64') + '\n';

// ── a fake GitHub: GET /repos/xy-zak/EricsCastle/releases/latest and the files it lists ──
function fakeGitHub() {
  const gh = { tag: NEW, status: 0, files: {}, hide: new Set(), hits: 0, agents: [], base: '' };
  // publish(program): the release's files for this computer: the program, SHA256SUMS over it, and the signature
  gh.publish = (program) => {
    const sums = Buffer.from(crypto.createHash('sha256').update(program).digest('hex') + '  ' + ASSET + '\n');
    gh.files = { [ASSET]: program, SHA256SUMS: sums, 'SHA256SUMS.sig': Buffer.from(sign(sums)) };
  };
  gh.server = http.createServer((req, res) => {
    if (req.url === '/repos/xy-zak/EricsCastle/releases/latest') {
      gh.hits++;
      gh.agents.push(req.headers['user-agent']);
      if (gh.status) { res.writeHead(gh.status); return res.end('{}'); }
      const assets = Object.keys(gh.files).filter((n) => !gh.hide.has(n)).map((name) => ({ name, browser_download_url: gh.base + '/dl/' + name }));
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ tag_name: 'v' + gh.tag, html_url: 'https://github.com/xy-zak/EricsCastle/releases/tag/v' + gh.tag, assets }));
    }
    const body = gh.files[decodeURIComponent(req.url.replace(/^\/dl\//, ''))];
    if (!req.url.startsWith('/dl/') || !body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Length': body.length });
    res.end(body);
  });
  return new Promise((resolve) => gh.server.listen(0, '127.0.0.1', () => { gh.base = 'http://127.0.0.1:' + gh.server.address().port; resolve(gh); }));
}

// ── programs ──
function build(version, out) {
  execFileSync('go', ['build', '-ldflags', '-X main.version=' + version, '-o', out, './cmd/ericscastle'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, CGO_ENABLED: '0' } });
}

// startApp: the program at bin on a data folder, answering as a release of the fake; resolves to { url, out(), stop() }
function startApp(gh, bin, name, port, { config, env = {} } = {}) {
  const data = path.join(TMP, 'data-' + name);
  fs.mkdirSync(data, { recursive: true });
  if (config) fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify(config));
  const srv = spawn(bin, ['--no-browser', '--port', String(port), '--data', data], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ERICSCASTLE_UPDATE_API: gh.base, ERICSCASTLE_UPDATE_KEY: PUB, ...env },
  });
  let out = '';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { srv.kill(); reject(new Error("The server didn't start:\n" + out)); }, 20000);
    const read = (b) => {
      out += b;
      const m = out.match(/http:\/\/localhost:\d+\//);
      if (!m || srv.listening) return;
      srv.listening = true;
      clearTimeout(timer);
      resolve({ url: m[0], data, out: () => out, pid: srv.pid, stop: () => new Promise((d) => { if (srv.exitCode !== null) return d(); srv.once('exit', d); srv.kill(); }) });
    };
    srv.stdout.on('data', read);
    srv.stderr.on('data', (b) => { out += b; });
    srv.once('exit', (code) => { clearTimeout(timer); if (!srv.listening) reject(new Error(`The server stopped (${code}):\n` + out)); });
  });
}

const text = (page, sel) => page.textContent(sel).then((s) => s.replace(/\s+/g, ' ').trim()).catch(() => '');
const toast = (page) => page.locator('.toast .toast-t').textContent().catch(() => '');
const gotoView = async (page, url, hash, ready) => { await page.goto(url + hash); await page.waitForSelector(ready); await still(page); };
// where a heading is, under the top bar; and whether the page can't scroll any further (the Updates section is near its end,
// so its heading rests lower than the top when the page is short)
const atTop = (page, id) => page.evaluate((id) => Math.round(document.getElementById(id).getBoundingClientRect().top - document.getElementById('top').offsetHeight), id);
const atEnd = (page) => page.evaluate(() => Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight - 2);

(async () => {
  const gh = await fakeGitHub();
  const apps = [];
  const app = async (...a) => { const s = await startApp(gh, ...a); apps.push(s); return s; };
  console.log('building the old and the new version…');
  fs.mkdirSync(path.join(TMP, 'bin'));
  const oldBin = path.join(TMP, 'bin', 'old'), newBin = path.join(TMP, 'bin', 'new');
  build(OLD, oldBin);
  build(NEW, newBin);
  const { browser, page } = await launch();
  let restarting = false;
  const errors = watch(page, { ignoreConsole: (t) => restarting && /WebSocket|Failed to load resource|ERR_/.test(t) });
  try {
    // ── 1. a development build ──
    gh.publish(fs.readFileSync(newBin));
    gh.tag = NEW;
    let s = await app(DEV, 'dev', PORT, { config: { checkUpdates: false } });
    await gotoView(page, s.url, '#/home', '[data-version]');
    ok(await text(page, '[data-version]') === 'Version dev' && !(await page.$('.home-update')), 'dev build: Home says only "Version dev": ' + await text(page, '[data-version]'));
    await gotoView(page, s.url, '#/settings/update', '#set-update-h');
    ok(await text(page, '[data-upd-version]') === 'dev', 'dev build: This version is dev');
    ok(/Not looked for yet/.test(await text(page, '[data-upd-latest]')) && await page.isVisible('[data-upd="check"]'), 'before any check: Not looked for yet, and the Check for updates button is there (the check on start is off)');
    ok(/development build/.test(await text(page, '[data-upd-state]')) && !(await page.$('[data-upd="install"]')), 'dev build: it says so and offers no install');
    await page.click('[data-upd="check"]');
    await until(async () => /latest release is 1\.1\.0 \(1 Feb 2026\)/.test(await text(page, '[data-upd-latest]')), 8000);
    ok(/The latest release is 1\.1\.0 \(1 Feb 2026\)/.test(await text(page, '[data-upd-latest]')), 'after Check for updates: the latest release is shown: ' + await text(page, '[data-upd-latest]'));
    ok(await page.getAttribute('[data-upd-latest] a', 'href') === 'https://github.com/xy-zak/EricsCastle/releases/tag/v1.1.0_2026.02.01', 'with a link to its page');
    ok(/Checked just now/.test(await text(page, '[data-upd-note]')), 'and when it was looked for: ' + await text(page, '[data-upd-note]'));
    ok(!(await page.$('[data-upd="install"]')), 'no Update button for a development build, though 1.1.0 is newer');
    const bad = await request(s.url, 'api/update/install', { method: 'POST', body: {} });
    ok(bad.status === 409, 'the server refuses to install over a development build: ' + bad.status);
    ok(gh.agents.every((a) => a === 'EricsCastle/dev (+https://github.com/xy-zak/EricsCastle)'), 'the check carries the app and its version and nothing personal: ' + gh.agents[0]);
    await gotoView(page, s.url, '#/home', '[data-version]');
    ok(await text(page, '[data-version]') === 'Version dev', 'Home still says only the version');
    await s.stop();

    // ── 2. a release build, the check on start off ──
    fs.mkdirSync(path.join(TMP, 'rel'));
    const relBin = path.join(TMP, 'rel', 'ericscastle');
    fs.copyFileSync(oldBin, relBin);
    fs.chmodSync(relBin, 0o755);
    gh.hits = 0;
    gh.tag = OLD;
    s = await app(relBin, 'rel', PORT + 1, { config: { checkUpdates: false } });
    await gotoView(page, s.url, '#/home', '[data-version]');
    await wait(7500); // longer than the delay of the check on start
    ok(gh.hits === 0, 'with the check on start off nothing asks GitHub by itself: ' + gh.hits + ' requests');
    ok(await text(page, '[data-version]') === 'Version ' + OLD_LONG, 'Home: ' + await text(page, '[data-version]'));
    await gotoView(page, s.url, '#/settings/update', '#set-update-h');
    ok(!(await page.isChecked('input[data-set="checkUpdates"]')), 'the Check on start box is off, as the setting says');
    ok(await text(page, '[data-upd-version]') === OLD_LONG, 'This version: ' + OLD_LONG);
    ok(await page.isVisible('[data-upd="check"]'), 'Check for updates is there with the check on start off');
    ok(!(await page.isVisible('[data-upd-row]')), 'nothing to install, so no Update row');

    // the latest
    await page.click('[data-upd="check"]');
    await until(async () => /latest version/.test(await text(page, '[data-upd-latest]')), 8000);
    ok(/You have the latest version/.test(await text(page, '[data-upd-latest]')) && !(await page.isVisible('[data-upd-row]')), 'the latest: "You have the latest version", no Update row: ' + await text(page, '[data-upd-latest]'));
    ok(/Checked just now/.test(await text(page, '[data-upd-note]')), 'Checked just now');

    // a new version
    gh.tag = NEW;
    await page.click('[data-upd="check"]');
    await until(async () => /1\.1\.0 \(1 Feb 2026\) is out/.test(await text(page, '[data-upd-latest]')), 8000);
    ok(/1\.1\.0 \(1 Feb 2026\) is out/.test(await text(page, '[data-upd-latest]')), 'a new version: ' + await text(page, '[data-upd-latest]'));
    ok(await page.getAttribute('[data-upd-latest] a', 'href') === 'https://github.com/xy-zak/EricsCastle/releases/tag/v1.1.0_2026.02.01' && await page.getAttribute('[data-upd-latest] a', 'target') === '_blank', 'with the release page, in a new tab');
    ok(await page.isVisible('[data-upd="install"]') && await text(page, '[data-upd="install"]') === 'Update to 1.1.0 and restart', 'the Update button: ' + await text(page, '[data-upd="install"]'));
    ok(!(await page.locator('[data-upd="install"]').isDisabled()), 'it is enabled');
    // Home follows, and its link goes to the section
    await gotoView(page, s.url, '#/home', '[data-version]');
    ok(await text(page, '[data-version]') === 'Version ' + OLD_LONG + ' · Update to 1.1.0', 'Home: ' + await text(page, '[data-version]'));
    ok(await page.getAttribute('.home-update', 'href') === '#/settings/update', 'its link is #/settings/update');
    await page.click('.home-update');
    await page.waitForSelector('#set-update-h');
    await until(async () => { const at = await atTop(page, 'set-update-h'); return at >= -2 && (at < 160 || await atEnd(page)); }, 5000);
    const at = await atTop(page, 'set-update-h');
    ok(page.url().endsWith('#/settings/update') && at >= -2 && (at < 160 || await atEnd(page)), 'the link scrolls Settings to the Updates section (at the top, or as far as the page goes): at ' + at + ' px, ' + page.url());

    // a failed check: said plainly in Settings, quiet on Home, and what was found stays
    gh.status = 500;
    await page.click('[data-upd="check"]');
    await until(async () => /500/.test(await text(page, '[data-upd-note]')), 8000);
    ok(/Couldn't look for a new version: GitHub answered 500/.test(await text(page, '[data-upd-note]')), 'a failed check says why: ' + await text(page, '[data-upd-note]'));
    ok(await page.isVisible('[data-upd="check"]') && !(await page.locator('[data-upd="check"]').isDisabled()), 'and Check for updates tries again');
    await gotoView(page, s.url, '#/home', '[data-version]');
    ok(await text(page, '[data-version]') === 'Version ' + OLD_LONG + ' · Update to 1.1.0', 'Home is quiet about it (the earlier answer stays): ' + await text(page, '[data-version]'));
    gh.status = 0;

    // a release with no file for this computer
    gh.hide.add(ASSET);
    await gotoView(page, s.url, '#/settings', '#set-update-h');
    await page.click('[data-upd="check"]');
    await until(async () => /no update for this computer/i.test(await text(page, '[data-upd-state]')), 8000);
    ok(/1\.1\.0 \(1 Feb 2026\) is out/.test(await text(page, '[data-upd-latest]')) && /There is no update for this computer/.test(await text(page, '[data-upd-state]')) && !(await page.$('[data-upd="install"]')),
      'a release without this computer\'s file: no update for this computer, no button: ' + await text(page, '[data-upd-state]'));
    await gotoView(page, s.url, '#/home', '[data-version]');
    ok(await text(page, '[data-version]') === 'Version ' + OLD_LONG, 'Home offers no link then: ' + await text(page, '[data-version]'));
    gh.hide.clear();

    // a folder that can't be written to (not as root, which can write anywhere)
    if (process.getuid && process.getuid() !== 0) {
      fs.chmodSync(path.dirname(relBin), 0o555);
      try {
        await gotoView(page, s.url, '#/settings', '#set-update-h');
        await page.click('[data-upd="check"]');
        await until(async () => /can't be written to/.test(await text(page, '[data-upd-state]')), 8000);
        ok(/can't be written to/.test(await text(page, '[data-upd-state]')) && !(await page.$('[data-upd="install"]')), 'a folder that can\'t be written to: it says so, with no button: ' + await text(page, '[data-upd-state]'));
        ok(await page.getAttribute('[data-upd-state-note] a', 'href') === 'https://github.com/xy-zak/EricsCastle/releases/tag/v1.1.0_2026.02.01', 'and links to the release page to download it by hand');
      } finally {
        fs.chmodSync(path.dirname(relBin), 0o755);
      }
      await page.click('[data-upd="check"]');
      await until(() => page.isVisible('[data-upd="install"]'), 8000);
      ok(await page.isVisible('[data-upd="install"]'), 'writable again: the button is back');
    }

    // the Check on start box
    const box = 'input[data-set="checkUpdates"]';
    await page.check(box);
    await until(async () => (await request(s.url, 'api/settings')).body.checkUpdates === true, 5000);
    ok((await request(s.url, 'api/settings')).body.checkUpdates === true, 'ticking the box saves checkUpdates');
    await page.reload();
    await page.waitForSelector(box);
    ok(await page.isChecked(box), 'and it stays ticked after a reload');
    await page.uncheck(box);
    await until(async () => (await request(s.url, 'api/settings')).body.checkUpdates === false, 5000);
    ok((await request(s.url, 'api/settings')).body.checkUpdates === false, 'unticking saves it off');
    ok(/GitHub/.test(await text(page, '#set-update')), 'the note says it asks GitHub');
    ok(errors.length === 0, 'no errors on Home and Settings: ' + errors.join(' | '));
    await s.stop();

    // ── 3. the check on start reaches an open Home by the socket ──
    gh.hits = 0;
    s = await app(relBin, 'start', PORT + 2);
    await gotoView(page, s.url, '#/home', '[data-version]');
    ok(await text(page, '[data-version]') === 'Version ' + OLD_LONG, 'at the start Home says only the version');
    await page.waitForSelector('.home-update', { timeout: 15000 });
    ok(await text(page, '[data-version]') === 'Version ' + OLD_LONG + ' · Update to 1.1.0' && gh.hits === 1, 'the check a few seconds after the start puts "Update to 1.1.0" on the open Home, with one request: ' + gh.hits);
    await s.stop();
    ok(errors.length === 0, 'still no errors: ' + errors.join(' | '));

    // ── 4. one real update, on Linux ──
    if (process.platform !== 'linux') {
      console.log('skipped: the real update is run on Linux');
    } else {
      fs.mkdirSync(path.join(TMP, 'real'));
      const exe = path.join(TMP, 'real', 'ericscastle');
      fs.copyFileSync(oldBin, exe);
      fs.chmodSync(exe, 0o755);
      gh.hits = 0;
      gh.tag = NEW;
      gh.publish(fs.readFileSync(newBin));
      s = await app(exe, 'real', PORT + 3);
      const pid = s.pid;
      const pgn = fs.readFileSync(__dirname + '/fixtures/analysis-short.pgn', 'utf8');
      const imp = await request(s.url, 'api/games/import', { method: 'POST', body: { pgn } });
      const before = (await request(s.url, 'api/library?limit=5')).body.total;
      ok(imp.status === 200 && before >= 1, 'a game is in the library before the update: ' + before);
      await gotoView(page, s.url, '#/settings/update', '#set-update-h');
      await page.waitForSelector('[data-upd="install"]', { timeout: 15000 }); // the check on start finds it
      ok(/Update to 1\.1\.0 and restart/.test(await text(page, '[data-upd="install"]')), 'the check on start found it: ' + await text(page, '[data-upd="install"]'));
      restarting = true;
      await page.click('[data-upd="install"]'); // nothing running or queued: it doesn't ask
      const version = async () => {
        try { const r = await fetch(s.url + 'api/info'); return (await r.json()).version; } catch { return null; }
      };
      await until(async () => (await version()) === NEW, 60000, 60);
      ok((await version()) === NEW, 'the server came back as ' + NEW);
      await until(async () => /Updated to 1\.1\.0/.test(await toast(page)), 30000);
      ok(/Updated to 1\.1\.0/.test(await toast(page)), 'the page, reconnected by itself, says: ' + await toast(page));
      await until(() => !fs.existsSync(exe + '.old'), 15000);
      ok(!fs.existsSync(exe + '.old'), 'the .old file is gone');
      ok(fs.readFileSync(exe).equals(fs.readFileSync(newBin)), "the program's file is now the new build");
      ok((fs.statSync(exe).mode & 0o111) !== 0, 'and executable');
      ok(fs.readdirSync(path.dirname(exe)).join() === 'ericscastle', 'nothing else is left beside it: ' + fs.readdirSync(path.dirname(exe)).join());
      ok(/Updated: restarting/.test(s.out()) && /ERIC'S CASTLE 1\.1\.0_2026\.02\.01/.test(s.out()), 'the same console shows the restart and the new banner');
      ok((() => { try { process.kill(pid, 0); return true; } catch { return false; } })(), 'it is the same process (exec): pid ' + pid + ' still runs');
      const info = (await request(s.url, 'api/update')).body;
      ok(info.current === NEW && info.updatedFrom === OLD && info.available === false, 'the server says it was updated from ' + OLD + ': ' + JSON.stringify({ c: info.current, f: info.updatedFrom }));
      ok((await request(s.url, 'api/library?limit=5')).body.total === before, 'the data folder is as it was: the game is still there');
      restarting = false;
      await page.reload();
      await page.waitForSelector('#set-update-h');
      await until(async () => (await text(page, '[data-upd-version]')) === NEW_LONG, 5000);
      ok(await text(page, '[data-upd-version]') === NEW_LONG && !(await page.isVisible('[data-upd-row]')), 'Settings, reloaded, shows the new version and nothing more to install');
      await gotoView(page, s.url, '#/home', '[data-version]');
      ok(await text(page, '[data-version]') === 'Version ' + NEW_LONG, 'Home: ' + await text(page, '[data-version]'));
      ok(errors.length === 0, 'no errors through the whole update: ' + errors.join(' | '));
      await s.stop();
    }
  } catch (err) {
    ok(false, 'the suite stopped: ' + (err.stack || err));
    for (const a of apps) console.log('--- ' + a.data + '\n' + a.out());
  } finally {
    await browser.close();
    for (const a of apps) await a.stop().catch(() => {});
    gh.server.close();
    fs.rmSync(TMP, { recursive: true, force: true });
  }
  done();
})();
