// Browser tests: builds the app, then runs each suite against its own server with a fresh data folder, one at a
// time. `npm test` here (after `npm install`), or `node run.js board play` for some of them. Screenshots go to shots/.
//
// Each suite is a plain Node script: `node <name>.test.js <baseURL>`, printing "ok"/"FAIL" lines and exiting 1 on a
// failure. Groups share one server: the tour looks at the games the library suite imported.
const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const GROUPS = [["board"], ["play"], ["library", "tour"]];
const PORT = 8700; // the server moves to the next free port if it's taken, and says where it is

const wanted = process.argv.slice(2);
const unknown = wanted.filter((w) => !GROUPS.flat().includes(w));
if (unknown.length) {
  console.error(`No suite called ${unknown.join(", ")}. The suites: ${GROUPS.flat().join(", ")}.`);
  process.exit(2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ericscastle-e2e-"));
const bin = path.join(tmp, "ericscastle");
fs.mkdirSync(path.join(__dirname, "shots"), { recursive: true });

// start(): a server on a fresh data folder; resolves to { url, stop() } once it says where it listens
function start(name) {
  const data = path.join(tmp, "data-" + name);
  const srv = spawn(bin, ["--no-browser", "--port", String(PORT), "--data", data], { stdio: ["ignore", "pipe", "pipe"] });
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

function run(suite, url) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(__dirname, suite + ".test.js"), url], { stdio: "inherit" });
    p.once("exit", (code) => resolve(code === 0));
  });
}

(async () => {
  console.log("Building…");
  execFileSync("go", ["build", "-o", bin, "./cmd/ericscastle"], { cwd: ROOT, stdio: "inherit", env: { ...process.env, CGO_ENABLED: "0" } });
  const results = [];
  for (const group of GROUPS) {
    const suites = group.filter((s) => !wanted.length || wanted.includes(s));
    if (!suites.length) continue;
    // the tour needs the library suite's games: run it with its group
    if (suites[0] !== group[0] && group[0] === "library") suites.unshift("library");
    const srv = await start(group[0]);
    for (const s of suites) {
      console.log(`\n── ${s} (${srv.url}) ──`);
      results.push([s, await run(s, srv.url)]);
    }
    await srv.stop();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("\n" + results.map(([s, ok]) => `${ok ? "passed" : "FAILED"}  ${s}`).join("\n"));
  process.exit(results.every(([, ok]) => ok) ? 0 : 1);
})().catch((err) => {
  console.error(err.message);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(1);
});
