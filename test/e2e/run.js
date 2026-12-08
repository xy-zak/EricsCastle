// Browser tests: builds the app, then runs each suite against its own server with a fresh data folder, one at a
// time. `npm test` here (after `npm install`), or `node run.js board play` for some of them. Screenshots go to shots/.
//
// Each suite is a plain Node script: `node <name>.test.js <baseURL>`, printing "ok"/"FAIL" lines and exiting 1 on a
// failure. The suites in one group share one server and one data folder: the tour runs on the library suite's
// server (so it is prepended to the group when only tour is asked for), and the library suite's games are what it
// looks at.
const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const fakeSites = require("./fakesites.js");

const ROOT = path.resolve(__dirname, "../..");
const GROUPS = [["board"], ["graph"], ["play"], ["library", "tour"], ["lang"], ["sync"], ["autosync"], ["signin"], ["fairplay"], ["livegame"], ["livestart"], ["search"], ["book"], ["topgames"], ["engine"], ["bot"], ["accuracy"], ["analysis"], ["progress"], ["study"], ["studyfind"], ["movetree"], ["studyreader"], ["studynotes"]];
// groups that need a real engine: their server gets the dev Stockfish as its engine (1 thread, 32 MB) before they run
const NEEDS_ENGINE = new Set(["engine", "bot", "accuracy", "analysis", "fairplay", "studyreader", "studynotes"]);
// groups that sync: their server asks a fake Lichess and Chess.com (fakesites.js), whose address the suite gets too
const NEEDS_SITES = new Set(["sync", "autosync", "signin", "fairplay", "livegame", "livestart", "search", "book", "topgames", "study", "studyfind", "studyreader", "studynotes"]);
const STOCKFISH = process.env.ERICSCASTLE_STOCKFISH || path.join(os.homedir(), ".cache/ericscastle-dev/stockfish/stockfish-linux-arm64-universal");
const PORT = 8700; // each group gets its own port (8700 + its index), so a server slow to exit can't collide with the next

const wanted = process.argv.slice(2);
const unknown = wanted.filter((w) => !GROUPS.flat().includes(w));
if (unknown.length) {
  console.error(`No suite called ${unknown.join(", ")}. The suites: ${GROUPS.flat().join(", ")}.`);
  process.exit(2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ericscastle-e2e-"));
const bin = path.join(tmp, "ericscastle");
fs.mkdirSync(path.join(__dirname, "shots"), { recursive: true });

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

// A hung suite would hang the whole run: give each one a generous timeout (15 min unless E2E_SUITE_TIMEOUT_MS says
// otherwise), kill it, and go on to the next.
const SUITE_TIMEOUT = Number(process.env.E2E_SUITE_TIMEOUT_MS) || 15 * 60 * 1000;

function run(suite, url, ...more) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(__dirname, suite + ".test.js"), url, ...more], { stdio: "inherit" });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      console.log(`\n── ${suite}: still running after ${Math.round(SUITE_TIMEOUT / 1000)} s, killed ──`);
      p.kill("SIGKILL");
    }, SUITE_TIMEOUT);
    p.once("exit", (code) => {
      clearTimeout(timer);
      resolve(!timedOut && code === 0);
    });
  });
}

(async () => {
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
    const srv = await start(group[0], sites ? { ...sites.env, ERICSCASTLE_EXPLORER_URL: sites.url + "explorer", ERICSCASTLE_TABLEBASE_URL: sites.url + "tablebase", ERICSCASTLE_AUTOSYNC_EVERY: group[0] === "autosync" ? "1s" : "1h" } : {}, PORT + gi);
    if (NEEDS_ENGINE.has(group[0])) await useEngine(srv.url);
    for (const s of suites) {
      console.log(`\n── ${s} (${srv.url}) ──`);
      results.push([s, await run(s, srv.url, ...(sites ? [sites.url] : []))]);
    }
    await srv.stop();
    if (sites) await sites.stop();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("\n" + results.map(([s, ok]) => `${ok ? "passed" : "FAILED"}  ${s}`).join("\n"));
  process.exit(results.every(([, ok]) => ok) ? 0 : 1);
})().catch((err) => {
  console.error(err.message);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
});
