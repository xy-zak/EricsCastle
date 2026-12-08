// Browser tests: builds the app, then runs each suite against its own server with a fresh data folder, one at a
// time. `npm test` here (after `npm install`), or `node run.js board play` for some of them.
//
//   node run.js                    every suite (15-20 minutes on the Pi): once before a PR or a merge
//   node run.js board play         just these
//   node run.js --changed [base]   the suites the changes since <base> (default: HEAD, so what isn't committed; `main` for the whole branch), the working
//                                  tree and the untracked files can affect, from suites.js; with a changed shared file
//                                  (app.js, ui.js, the server's plumbing, lib.js…), the smoke set. Prints why, one line each
//   node run.js --list [--changed] print that selection (or the whole list) and stop
//   --shots                        write the screenshots to shots/ (off by default; same as E2E_SHOTS=1)
//   --no-lock                      don't take the heavy-run lock (for a run already inside one; ERICSCASTLE_NO_LOCK=1 too)
//
// One run at a time per machine: a run holds an exclusive lock (/tmp/ericscastle-heavy.lock, or
// ERICSCASTLE_HEAVY_LOCK) for its whole run, and scripts/gotest takes the same one, so browser and Go runs queue
// instead of starving each other. The lock is released if the run dies.
//
// Each suite is a plain Node script: `node <name>.test.js <baseURL>`, printing "ok"/"FAIL" lines and exiting 1 on a
// failure. The suites in one group share one server and one data folder: the tour runs on the library suite's
// server (so it is prepended to the group when only tour is asked for), and the library suite's games are what it
// looks at.
const { spawn, spawnSync, execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const fakeSites = require("./fakesites.js");
const suiteMap = require("./suites.js");

const ROOT = path.resolve(__dirname, "../..");
const GROUPS = [["board"], ["graph"], ["play"], ["library", "tour"], ["lang"], ["sync"], ["autosync"], ["signin"], ["fairplay"], ["livegame"], ["livestart"], ["search"], ["book"], ["topgames"], ["engine"], ["bot"], ["accuracy"], ["analysis"], ["progress"], ["study"], ["studyfind"], ["movetree"], ["studyreader"], ["studynotes"], ["studywiki"], ["analysestudy"], ["analysetree"]];
// groups that need a real engine: their server gets the dev Stockfish as its engine (1 thread, 32 MB) before they run
const NEEDS_ENGINE = new Set(["engine", "bot", "accuracy", "analysis", "fairplay", "studyreader", "studynotes", "studywiki"]);
// groups that sync: their server asks a fake Lichess and Chess.com (fakesites.js), whose address the suite gets too
const NEEDS_SITES = new Set(["sync", "autosync", "signin", "fairplay", "livegame", "livestart", "search", "book", "topgames", "study", "studyfind", "studyreader", "studynotes", "studywiki", "analysestudy"]);
const STOCKFISH = process.env.ERICSCASTLE_STOCKFISH || path.join(os.homedir(), ".cache/ericscastle-dev/stockfish/stockfish-linux-arm64-universal");
const PORT = 8700; // each group gets its own port (8700 + its index), so a server slow to exit can't collide with the next

// ── arguments ──
const ALL = GROUPS.flat();
const argv = process.argv.slice(2);
const opt = { changed: false, base: null, list: false, shots: false, noLock: !!process.env.ERICSCASTLE_NO_LOCK };
const named = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--changed") {
    opt.changed = true;
    if (argv[i + 1] && !argv[i + 1].startsWith("-") && !ALL.includes(argv[i + 1])) opt.base = argv[++i];
  } else if (a.startsWith("--changed=")) { opt.changed = true; opt.base = a.slice(10); }
  else if (a === "--list") opt.list = true;
  else if (a === "--shots") opt.shots = true;
  else if (a === "--no-lock") opt.noLock = true;
  else if (a === "-h" || a === "--help") { console.log(fs.readFileSync(__filename, "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n")); process.exit(0); }
  else if (a.startsWith("-")) { console.error(`Unknown option ${a} (see node run.js --help).`); process.exit(2); }
  else named.push(a);
}
const unknown = named.filter((w) => !ALL.includes(w));
if (unknown.length) {
  console.error(`No suite called ${unknown.join(", ")}. The suites: ${ALL.join(", ")}.`);
  process.exit(2);
}
for (const s of ALL) if (!suiteMap.SUITES[s]) console.error(`suites.js has no entry for ${s}: --changed can't select it.`);

// changedFiles(base): the files that differ between base (default HEAD; "main" means its merge base) and the working tree, plus
// the untracked ones
function changedFiles(base) {
  const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
  if (!base) base = "HEAD";
  if (base === "main") {
    base = null;
    for (const m of ["main", "origin/main", "master"]) {
      try { base = git("merge-base", "HEAD", m)[0]; break; } catch { /* no such branch */ }
    }
    base = base || "HEAD";
  }
  return { base, files: [...new Set([...git("diff", "--name-only", "--no-renames", base), ...git("ls-files", "--others", "--exclude-standard")])].sort() };
}

// the suites asked for: the names, plus what --changed selects (printed with its reasons); none given means all
let wanted = [...named];
if (opt.changed) {
  const { base, files } = changedFiles(opt.base);
  const { picks, unmapped, ignored } = suiteMap.select(files);
  console.log(`${files.length} files changed since ${base.slice(0, 10)} (and untracked), ${picks.size} suites picked:`);
  for (const s of ALL) {
    if (!picks.has(s)) continue;
    const why = picks.get(s);
    console.log(`  ${s.padEnd(12)} ${why[0]}${why.length > 1 ? `  (+${why.length - 1} more)` : ""}`);
  }
  if (unmapped.length) console.log(`  not in suites.js, so the smoke set (${suiteMap.SMOKE.join(", ")}) for: ${unmapped.slice(0, 5).join(", ")}${unmapped.length > 5 ? `, and ${unmapped.length - 5} more` : ""}`);
  if (ignored.length) console.log(`  ${ignored.length} files can't affect a suite (docs, Go tests, scripts…)`);
  wanted = [...new Set([...wanted, ...picks.keys()])];
  if (!wanted.length) { console.log("Nothing to run."); process.exit(0); }
}
if (opt.list) {
  const list = wanted.length ? ALL.filter((s) => wanted.includes(s)) : ALL;
  console.log(`${opt.changed ? "would run" : "suites"}: ${list.join(" ")}`);
  process.exit(0);
}
if (opt.shots) process.env.E2E_SHOTS = "1";

// ── the heavy-run lock ──
// Held by this process for its whole run: flock(1) locks the open file, and the lock goes when the process does, however
// it dies. The file descriptor is not given to any child. scripts/gotest takes the same lock.
const LOCK = process.env.ERICSCASTLE_HEAVY_LOCK || "/tmp/ericscastle-heavy.lock";
function takeLock() {
  const fd = fs.openSync(LOCK, "a");
  const flock = (...args) => spawnSync("flock", [...args, "3"], { stdio: ["ignore", "inherit", "inherit", fd] });
  let r = flock("-n", "-E", "99");
  if (r.error) { console.error(`flock isn't available (${r.error.message}): running without the lock.`); return fd; }
  if (r.status === 99) {
    console.log(`waiting for another test run to finish (lock ${LOCK})`);
    r = flock();
  }
  if (r.status !== 0) throw new Error(`couldn't take the lock ${LOCK} (flock exited ${r.status})`);
  return fd;
}
let lockFd = null;
if (!opt.noLock) lockFd = takeLock();

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ericscastle-e2e-"));
const bin = path.join(tmp, "ericscastle");
if (process.env.E2E_SHOTS && process.env.E2E_SHOTS !== "0") fs.mkdirSync(path.join(__dirname, "shots"), { recursive: true });

// start(): a server on a fresh data folder (env: added to its environment); resolves to { url, stop() } once it says
// where it listens
function start(name, env = {}, port = PORT) {
  const data = path.join(tmp, "data-" + name);
  const srv = spawn(bin, ["--no-browser", "--port", String(port), "--data", data], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
  let out = "";
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { srv.kill(); reject(new Error("The server didn't start:\n" + out)); }, 15000);
    const read = (b) => {
      out += b;
      const m = out.match(/http:\/\/localhost:\d+\//);
      if (!m) return;
      clearTimeout(timer);
      srv.stdout.off("data", read);
      resolve({
        url: m[0],
        stop: () => new Promise((done) => { srv.once("exit", done); srv.kill(); }),
      });
    };
    srv.stdout.on("data", read);
    srv.stderr.on("data", (b) => { out += b; });
    srv.once("exit", (code) => { clearTimeout(timer); reject(new Error(`The server stopped (${code}):\n` + out)); });
  });
}

// useEngine(url): the settings and the custom engine a suite that needs Stockfish runs with
async function useEngine(url) {
  if (!fs.existsSync(STOCKFISH)) throw new Error(`No Stockfish at ${STOCKFISH}: set ERICSCASTLE_STOCKFISH to an engine's path.`);
  const call = async (method, route, body) => {
    const res = await fetch(url + route, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${await res.text()}`);
  };
  await call("PATCH", "api/settings", { engineThreads: 1, engineHash: 32 });
  await call("POST", "api/engine/custom", { path: STOCKFISH });
}

// A hung suite would hang the whole run: each one gets a time limit, then it is killed and fails and the run goes on.
// The limits are about three times what the suite takes on the Pi when it is the only thing running (see "Test runs" in
// docs/AS-BUILT.md for the measurements); the rest get the default. E2E_SUITE_TIMEOUT_MS overrides every limit.
const TIMEOUT_DEFAULT_S = 300;
const TIMEOUT_S = { board: 150, graph: 60, play: 380, library: 220, tour: 90, lang: 130, sync: 90, autosync: 60, signin: 60, fairplay: 60, livegame: 190, livestart: 60, search: 90, book: 60, topgames: 60, engine: 160, bot: 190, accuracy: 220, analysis: 230, progress: 70, study: 100, studyfind: 60, movetree: 60, studyreader: 190, studynotes: 90, studywiki: 120, analysestudy: 100, analysetree: 100 };
const timeoutMs = (suite) => Number(process.env.E2E_SUITE_TIMEOUT_MS) || (TIMEOUT_S[suite] || TIMEOUT_DEFAULT_S) * 1000;

// what is running now, so that an interrupt (or `timeout` killing this run) stops it and cleans up instead of leaving
// servers and browsers behind
const live = { child: null, srv: null, sites: null };
function cleanup() {
  if (live.child) live.child.kill("SIGKILL");
  if (live.srv) live.srv.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { cleanup(); process.exit(130); });

function run(suite, url, ...more) {
  return new Promise((resolve) => {
    const limit = timeoutMs(suite);
    const p = spawn(process.execPath, [path.join(__dirname, suite + ".test.js"), url, ...more], { stdio: "inherit" });
    live.child = p;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      console.log(`\n── ${suite}: still running after ${Math.round(limit / 1000)} s, killed ──`);
      p.kill("SIGKILL");
    }, limit);
    p.once("exit", (code) => {
      clearTimeout(timer);
      live.child = null;
      resolve(!timedOut && code === 0);
    });
  });
}

(async () => {
  const t0 = Date.now();
  console.log("Building…");
  execFileSync("go", ["build", "-o", bin, "./cmd/ericscastle"], { cwd: ROOT, stdio: "inherit", env: { ...process.env, CGO_ENABLED: "0" } });
  const results = [];
  for (const [gi, group] of GROUPS.entries()) {
    const suites = group.filter((s) => !wanted.length || wanted.includes(s));
    if (!suites.length) continue;
    // the tour needs the library suite's games: run it with its group
    if (suites[0] !== group[0] && group[0] === "library") {
      console.log("\n── tour needs the library suite's games: running library too ──");
      suites.unshift("library");
    }
    if (suites.some((s) => !fs.existsSync(path.join(__dirname, s + ".test.js")))) {
      console.log(`\n── ${suites.join(", ")}: no suite file yet, skipped ──`);
      continue;
    }
    const sites = NEEDS_SITES.has(group[0]) ? await fakeSites.start() : null;
    live.sites = sites;
    const srv = await start(group[0], sites ? { ...sites.env, ERICSCASTLE_EXPLORER_URL: sites.url + "explorer", ERICSCASTLE_TABLEBASE_URL: sites.url + "tablebase", ERICSCASTLE_AUTOSYNC_EVERY: group[0] === "autosync" ? "1s" : "1h" } : {}, PORT + gi);
    live.srv = srv;
    if (NEEDS_ENGINE.has(group[0])) await useEngine(srv.url);
    for (const s of suites) {
      console.log(`\n── ${s} (${srv.url}) ──`);
      const t = Date.now();
      const passed = await run(s, srv.url, ...(sites ? [sites.url] : []));
      results.push([s, passed, Math.round((Date.now() - t) / 1000)]);
    }
    await srv.stop();
    live.srv = null;
    if (sites) await sites.stop();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("\n" + results.map(([s, ok, secs]) => `${ok ? "passed" : "FAILED"}  ${s}  ${secs} s`).join("\n"));
  const total = Math.round((Date.now() - t0) / 1000);
  console.log(`\n${results.length} suites, ${results.filter(([, ok]) => !ok).length} failed, ${total} s in all (${Math.round(total / 6) / 10} min)`);
  process.exit(results.every(([, ok]) => ok) ? 0 : 1);
})().catch((err) => {
  console.error(err.message);
  cleanup();
  process.exit(1);
});
