// Which source paths each browser suite really exercises, so `node run.js --changed` can run only the suites a change
// can affect. Kept honest rather than perfect: when a file isn't listed anywhere the answer is the smoke set, never
// "nothing".
//
// Everything about a suite is ONE record in SUITES below (run.js derives its groups, engine, sites and time limits from
// it), so adding a suite means adding a record there, and nothing in run.js. The records' order is the run order.
//   group    optional: the name of the suite whose server and data folder this one shares (tour: "library"); the suite
//            it names comes first. Without it the suite has its own server
//   engine   optional: true when the suite needs a real engine (its server is given the dev Stockfish: 1 thread, 32 MB)
//   own      optional: true when the suite starts its servers itself (it needs programs of other versions and an
//            environment of its own, as update does): run.js starts no server for it and gives it, as its first
//            argument, the path of the program it built (version "dev") instead of a server's address
//   sites    optional: true when its server asks the fake sites (fakesites.js: Lichess, Chess.com, the explorer, the
//            tablebase, Wikibooks), whose address the suite gets as its second argument. run.js starts the fakes for
//            it, and a change to fakesites.js selects it
//   timeout  optional: seconds before a hung suite is killed (default 300): about three times what it takes on the Pi
//            alone (see "Test runs" in docs/AS-BUILT.md)
//   web      the web modules it drives (its views). Their static and dynamic imports are followed (resolveWeb below),
//            except into SHARED files, which select the smoke set instead; the .css next to a module comes with it
//   paths    everything else it covers: the Go files behind its routes, its fixtures, its fakes. A path ending in "/" is
//            a folder, one with "*" is a glob ("*" = any run of non-"/"), anything else is that exact file
// Files that match nothing here and aren't ignored (docs, *_test.go, the screenshots) fall back to SMOKE.
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");

// Shared by every suite (the shell of the app, the server's plumbing, the harness). A change here can break any suite;
// running them all for it would make --changed pointless, so it selects the smoke set: a handful of fast suites that
// between them open every tab, in about two minutes (lang: every view, in two languages; sync: the tab bar, the keys,
// the Explorer and its accounts; signin: Settings and the Lichess sign-in; book: Analyse and its Book tab; study: the
// Study shelf and a study's page; movetree: the reader's tree).
const SHARED = [
  "web/app.js", "web/index.html", "web/ui.js", "web/state.js", "web/socket.js", "web/i18n/i18n.js",
  "web/app.css", "web/theme.css", "web/tokens.css", "web/embed.go", "web/fonts/", "web/img/", "web/vendor/",
  "cmd/", "go.mod", "go.sum",
  "internal/server/server.go", "internal/server/http.go", "internal/server/guard.go", "internal/server/ws.go",
  "internal/store/store.go", "internal/store/fsutil.go", "internal/store/ids.go", "internal/fsutil/", "internal/useragent/", "internal/msg/",
  "test/e2e/lib.js", "test/e2e/run.js", "test/e2e/suites.js", "test/e2e/package.json", "test/e2e/package-lock.json",
];
const SMOKE = ["lang", "sync", "signin", "book", "study", "movetree"];

// Rules that aren't one suite's own: a path and the suites it selects.
const EXTRA = [
  // the fake sites: every suite with sites: true (read when needed: SUITES is defined below)
  { paths: ["test/e2e/fakesites.js"], get suites() { return Object.keys(SUITES).filter((n) => SUITES[n].sites); }, why: "the fake sites (Lichess, Chess.com, the explorer, the tablebase, Wikibooks)" },
  // every string and every view
  { paths: ["web/i18n/", "web/i18n.go", "web/views/"], suites: ["lang"], why: "lang opens every view in German" },
  // the fakes are made from the clients' own test data
  { paths: ["internal/lichess/testdata/", "internal/chesscom/testdata/"], suites: ["sync", "signin", "livegame", "book", "search", "study", "studyfind"], why: "the fake sites' answers are made from this test data" },
  // the Go/JS contract fixtures: the suites that check the browser side against them
  { paths: ["testdata/contract/"], suites: ["graph", "livestart"], why: "the shared Go/JS contract fixtures" },
];

const SUITES = {
  board: {
    timeout: 150,
    web: ["web/board/board.js", "web/board/anim.js", "web/board/arrows.js"],
    paths: ["web/board/", "web/vendor/chess.js"],
  },
  graph: {
    timeout: 60,
    web: ["web/analysis/evalgraph.js"],
    paths: ["web/analysis/evalgraph.*", "web/analysis/evalgeom.js", "web/analysis/labels.js"],
  },
  play: {
    timeout: 380,
    web: ["web/views/play.js", "web/views/editor.js", "web/views/settings.js", "web/views/settingsengine.js", "web/views/settingsupdate.js", "web/board/keysback.js"],
    paths: ["web/views/play.css", "internal/server/play.go", "internal/server/board.go", "internal/server/clock.go", "internal/store/play.go", "internal/store/settings.go", "internal/pgn/"],
  },
  library: {
    timeout: 220,
    web: ["web/views/library.js", "web/views/librarytable.js", "web/views/libraryqueue.js", "web/views/librarysel.js", "web/views/analyse.js", "web/views/import.js", "web/views/home.js", "web/views/openingboard.js", "web/views/homegames.js", "web/bookfilters.js"],
    paths: ["web/boardpage.css", "web/views/library.css", "web/views/analyse.css", "internal/index/", "internal/pgn/", "internal/openings/", "internal/store/games.go", "internal/store/library.go", "internal/store/trash.go",
      "internal/server/games.go", "internal/server/gameload.go", "internal/server/library.go", "internal/server/import.go", "internal/server/openings.go", "internal/server/trash.go", "internal/server/variations.go", "internal/server/pages.go", "test/e2e/fixtures/*.pgn"],
  },
  // runs on library's server and games; changes to either select both
  tour: {
    group: "library", timeout: 90,
    web: ["web/views/home.js", "web/views/play.js", "web/views/analyse.js", "web/views/library.js", "web/views/sync.js", "web/views/progress.js", "web/views/guide.js", "web/views/settings.js", "web/views/openingboard.js", "web/views/homegames.js"],
    paths: ["internal/server/pages.go", "internal/index/"],
  },
  lang: {
    timeout: 130,
    web: ["web/views/home.js", "web/views/library.js", "web/views/analyse.js", "web/views/study.js", "web/views/play.js", "web/views/progress.js", "web/views/guide.js", "web/views/settings.js", "web/views/editor.js", "web/views/sync.js"],
    paths: ["web/i18n/", "web/i18n.go", "internal/server/pages.go", "internal/msg/"],
  },
  sync: {
    sites: true, timeout: 90,
    web: ["web/views/sync.js", "web/views/players.js", "web/views/search.js", "web/accounts.js", "web/views/home.js", "web/syncprogress.js"],
    paths: ["web/views/sync.css", "internal/syncer/", "internal/lichess/", "internal/chesscom/", "internal/search/", "internal/server/sync.go", "internal/server/search.go", "internal/server/playercard.go", "internal/store/settings.go", "internal/index/"],
  },
  autosync: {
    sites: true, timeout: 60,
    web: ["web/views/sync.js", "web/accounts.js"],
    paths: ["internal/syncer/", "internal/lichess/", "internal/chesscom/", "internal/server/sync.go"],
  },
  signin: {
    sites: true, timeout: 60,
    web: ["web/views/settings.js", "web/lichess.js", "web/accounts.js"],
    paths: ["internal/lichess/", "internal/server/auth.go", "internal/store/auth.go", "internal/server/handoff.go"],
  },
  fairplay: {
    engine: true, sites: true, timeout: 60,
    web: ["web/views/analyse.js", "web/views/play.js", "web/views/playlive.js", "web/lichess.js", "web/liveengine.js", "web/challenges.js"],
    paths: ["internal/lichess/", "internal/engine/", "internal/server/live.go", "internal/server/auth.go", "internal/server/engine.go", "internal/server/explorer.go", "internal/store/auth.go", "internal/explorer/", "internal/fetchcache/"],
  },
  livegame: {
    sites: true, timeout: 190,
    web: ["web/views/play.js", "web/views/playlive.js", "web/views/playercard.js", "web/lichessrules.js", "web/challenges.js", "web/lichess.js", "web/board/keysback.js"],
    paths: ["internal/lichess/", "internal/server/live.go", "internal/server/challenge.go", "internal/server/challengelobby.go", "internal/server/challengeroutes.go", "internal/server/lichessform.go", "internal/server/playercard.go", "internal/server/auth.go", "internal/store/auth.go", "internal/store/play.go"],
  },
  livestart: {
    sites: true, timeout: 60,
    web: ["web/views/play.js", "web/views/playsetup.js", "web/views/playsetuplichess.js", "web/views/playlive.js", "web/challenges.js", "web/lichess.js"],
    paths: ["internal/lichess/", "internal/server/live.go", "internal/server/challenge.go", "internal/server/challengelobby.go", "internal/server/challengeroutes.go", "internal/server/lichessform.go", "internal/server/auth.go", "internal/store/auth.go"],
  },
  search: {
    sites: true, timeout: 90,
    web: ["web/views/sync.js", "web/views/search.js", "web/views/searchpreview.js", "web/views/searchresults.js", "web/views/analyse.js", "web/accounts.js", "web/bookfilters.js", "web/syncprogress.js"],
    paths: ["web/boardpage.css", "web/views/sync.css", "internal/search/", "internal/lichess/", "internal/chesscom/", "internal/syncer/", "internal/server/search.go", "internal/server/sync.go", "internal/index/"],
  },
  book: {
    sites: true, timeout: 60,
    web: ["web/views/analyse.js", "web/views/analysebook.js", "web/views/analyseheaders.js", "web/views/analysestrips.js", "web/views/analysestudy.js", "web/views/sync.js", "web/lichess.js", "web/bookfilters.js"],
    paths: ["internal/explorer/", "internal/fetchcache/", "internal/lichess/", "internal/server/explorer.go", "internal/server/auth.go", "internal/store/auth.go", "internal/openings/"],
  },
  topgames: {
    sites: true, timeout: 60,
    web: ["web/views/analyse.js", "web/views/sync.js", "web/views/search.js", "web/lichess.js", "web/bookfilters.js"],
    paths: ["internal/explorer/", "internal/fetchcache/", "internal/lichess/", "internal/search/", "internal/server/explorer.go", "internal/server/search.go", "internal/server/auth.go", "internal/store/auth.go"],
  },
  engine: {
    engine: true, timeout: 160,
    web: ["web/views/analyse.js", "web/liveengine.js", "web/engine.js", "web/analysis/enginepanel.js", "web/analysis/evalbar.js"],
    paths: ["web/boardpage.css", "internal/engine/", "internal/server/engine.go", "internal/server/analysis.go", "internal/store/settings.go"],
  },
  bot: {
    engine: true, timeout: 190,
    web: ["web/views/play.js", "web/views/playkit.js", "web/views/settings.js", "web/views/settingsengine.js", "web/views/settingsupdate.js", "web/engine.js", "web/liveengine.js"],
    paths: ["internal/engine/", "internal/server/play.go", "internal/server/engine.go", "internal/server/clock.go", "internal/store/play.go", "internal/store/settings.go"],
  },
  accuracy: {
    engine: true, timeout: 220,
    web: ["web/views/library.js", "web/views/settings.js", "web/queue.js"],
    paths: ["internal/analysis/", "internal/engine/", "internal/index/", "internal/server/analysis.go", "internal/store/analysis.go", "internal/store/settings.go"],
  },
  analysis: {
    engine: true, timeout: 230,
    web: ["web/views/analyse.js", "web/views/analysereview.js", "web/views/analysebook.js", "web/views/analyseheaders.js", "web/views/analysestrips.js", "web/analysis/evalgraph.js", "web/analysis/movelist.js", "web/analysis/scrollbox.js", "web/queue.js", "web/board/keysback.js"],
    paths: ["web/boardpage.css", "internal/analysis/", "internal/engine/", "internal/server/analysis.go", "internal/store/analysis.go", "internal/store/settings.go"],
  },
  progress: {
    timeout: 70,
    web: ["web/views/progress.js", "web/views/progressgames.js", "web/views/progresskit.js", "web/views/progressplay.js", "web/views/progressstory.js", "web/views/progresstime.js", "web/days.js"],
    paths: ["web/views/progress.css", "internal/index/", "internal/server/progress.go", "internal/analysis/", "internal/store/analysis.go"],
  },
  study: {
    sites: true, timeout: 100,
    web: ["web/views/study.js", "web/views/studyshelf.js", "web/views/studypage.js", "web/views/studyimport.js", "web/views/studykit.js"],
    paths: ["web/views/study.css", "internal/study/", "internal/store/studies.go", "internal/store/studyside.go", "internal/store/studytrash.go", "internal/server/study.go", "internal/server/studylichess.go", "internal/lichess/study.go", "internal/lichess/oauth.go", "internal/pgn/", "internal/server/auth.go", "internal/store/auth.go"],
  },
  studyfind: {
    sites: true, timeout: 60,
    web: ["web/views/study.js", "web/views/studyshelf.js", "web/views/studypage.js", "web/views/studyimport.js", "web/views/studykit.js"],
    paths: ["web/views/study.css", "internal/study/", "internal/store/studies.go", "internal/store/studyside.go", "internal/store/studytrash.go", "internal/server/study.go", "internal/server/studylichess.go", "internal/lichess/", "internal/pgn/", "internal/server/auth.go", "internal/store/auth.go"],
  },
  movetree: {
    timeout: 60,
    web: ["web/analysis/movetree.js", "web/analysis/scrollbox.js"],
    paths: ["web/analysis/movetree.css", "internal/pgn/", "internal/study/read.go", "internal/study/chapter.go", "internal/server/study.go", "internal/store/studies.go", "internal/store/studyside.go", "internal/store/studytrash.go", "test/e2e/fixtures/movetree.pgn"],
  },
  studyreader: {
    engine: true, sites: true, timeout: 190,
    web: ["web/views/studyreader.js", "web/views/studynotes.js", "web/views/studypane.js", "web/wikibooks.js", "web/board/keysback.js", "web/views/study.js", "web/analysis/movetree.js", "web/liveengine.js", "web/analysis/enginepanel.js"],
    paths: ["web/boardpage.css", "web/analysis/movetree.css", "web/views/study.css", "internal/study/", "internal/tablebase/", "internal/fetchcache/", "internal/engine/", "internal/pgn/", "internal/server/study.go", "internal/server/tablebase.go", "internal/server/engine.go", "internal/store/studies.go", "internal/store/studyside.go", "internal/store/studytrash.go", "internal/store/settings.go", "internal/lichess/", "test/e2e/fixtures/studyreader.pgn"],
  },
  studynotes: {
    // the suite reads no fake address itself, but its reader asks for the tablebase: the fakes keep that off the real site
    sites: true,
    timeout: 90,
    web: ["web/views/studyreader.js", "web/views/studynotes.js", "web/views/study.js", "web/analysis/movetree.js"],
    paths: ["web/analysis/movetree.css", "web/views/study.css", "internal/study/", "internal/pgn/", "internal/server/study.go", "internal/store/studies.go", "internal/store/studyside.go", "internal/store/studytrash.go", "internal/engine/", "test/e2e/fixtures/studynotes.pgn"],
  },
  studywiki: {
    engine: true, sites: true, timeout: 120,
    web: ["web/views/studyreader.js", "web/views/studywiki.js", "web/views/studypane.js", "web/wikibooks.js", "web/views/studyimport.js", "web/views/studyshelf.js", "web/views/study.js", "web/analysis/movetree.js", "web/liveengine.js"],
    paths: ["web/boardpage.css", "web/analysis/movetree.css", "web/views/study.css", "internal/wikibooks/", "internal/fetchcache/", "internal/study/", "internal/pgn/", "internal/server/wikibooks.go", "internal/server/study.go", "internal/store/studies.go", "internal/store/studyside.go", "internal/store/studytrash.go", "internal/engine/", "test/e2e/fakesites.js"],
  },
  // Analyse's Book tab lists the studies and the Wikibooks page for the position
  analysestudy: {
    sites: true, timeout: 100,
    web: ["web/views/analyse.js", "web/views/analysestudy.js", "web/wikibooks.js"],
    paths: ["web/views/analyse.css", "internal/study/", "internal/pgn/", "internal/wikibooks/", "internal/fetchcache/", "internal/server/wikibooks.go", "internal/server/study.go", "internal/store/studies.go", "internal/store/studyside.go", "internal/store/studytrash.go", "internal/explorer/", "internal/fetchcache/", "internal/lichess/", "internal/server/explorer.go", "internal/server/auth.go", "internal/store/auth.go", "test/e2e/fakesites.js"],
  },
  // updates from the app: the Home line and Settings' Updates section against a fake GitHub, and one real update on Linux
  // (an old and a new build, the new one served from a fake release signed by a test key). It starts its own servers
  update: {
    own: true, timeout: 420,
    web: ["web/views/home.js", "web/views/settings.js", "web/views/settingsengine.js", "web/views/settingsupdate.js", "web/update.js"],
    paths: ["internal/update/", "internal/server/update.go", "internal/store/settings.go", "internal/server/ws.go"],
  },
  // Analyse's move panel for a game with its own variations and comments (the game payload's tree, drawn with MoveTree)
  analysetree: {
    timeout: 100,
    web: ["web/views/analyse.js", "web/views/analysetree.js", "web/analysis/movetree.js"],
    paths: ["web/analysis/movetree.css", "web/views/library.css", "web/views/analyse.css", "internal/pgn/", "internal/server/games.go", "internal/server/gameload.go", "internal/server/library.go", "internal/server/import.go", "internal/server/openings.go", "internal/server/variations.go", "internal/index/", "test/e2e/fixtures/analysetree.pgn"],
  },
};

// ── matching ──
const isShared = (f) => SHARED.some((p) => matches(p, f));
function matches(pattern, file) {
  if (pattern.endsWith("/")) return file.startsWith(pattern);
  if (!pattern.includes("*")) return file === pattern;
  const re = new RegExp("^" + pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*") + "$");
  return re.test(file);
}

// resolveWeb(entries): the web modules (repo-relative) the entries import, transitively, not following into SHARED files;
// plus the .css of the same name beside each one
function resolveWeb(entries) {
  const seen = new Set();
  const todo = [...entries];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f) || isShared(f)) continue;
    seen.add(f);
    let src;
    try { src = fs.readFileSync(path.join(ROOT, f), "utf8"); } catch { continue; }
    for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["'](\.[^"']+\.js)["']/gm)) {
      todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1])));
    }
  }
  for (const f of [...seen]) if (f.endsWith(".js")) seen.add(f.replace(/\.js$/, ".css"));
  return seen;
}

const webCache = {};
const webOf = (name) => (webCache[name] ||= resolveWeb(SUITES[name].web || []));

// select(files): for each suite a changed file selects, the reasons ([{ suite, file, why }]); `unmapped` lists the
// source files that matched nothing (they select the smoke set); `ignored` the files that can't affect a suite
function select(files) {
  const picks = new Map(); // suite → [[priority, reason]]
  const add = (suite, file, why, prio) => { if (!picks.has(suite)) picks.set(suite, []); picks.get(suite).push([prio, `${file}: ${why}`]); };
  const unmapped = [], ignored = [];
  for (const f of files) {
    // a suite itself
    const own = /^test\/e2e\/([a-z]+)\.test\.js$/.exec(f);
    if (own && SUITES[own[1]]) { add(own[1], f, "the suite itself", 0); continue; }
    if (/(^docs\/|\.md$|_test\.go$|^test\/e2e\/shots\/|^scripts\/|^\.|^test\/e2e\/node_modules)/.test(f)) { ignored.push(f); continue; }
    let hit = false;
    for (const r of EXTRA) if (r.paths.some((p) => matches(p, f))) { for (const s of r.suites) add(s, f, r.why, 3); hit = hit || r.suites.length > 0; }
    // Go test data is for go test (and the fakes, above); it isn't an e2e input
    if (/\/testdata\//.test(f) && !f.startsWith("test/e2e/")) { if (!hit) ignored.push(f); continue; }
    if (isShared(f)) { for (const s of SMOKE) add(s, f, "shared: the smoke set", 4); hit = true; }
    for (const [name, def] of Object.entries(SUITES)) {
      if ((def.paths || []).some((p) => matches(p, f))) { add(name, f, "covered", 1); hit = true; }
      else if (webOf(name).has(f)) { add(name, f, "imported by its views", 2); hit = true; }
    }
    if (!hit) {
      if (/^(web|internal|cmd|test\/e2e)\//.test(f) || /\.(go|js)$/.test(f)) { unmapped.push(f); for (const s of SMOKE) add(s, f, "not in suites.js: the smoke set", 5); }
      else ignored.push(f);
    }
  }
  for (const [s, rs] of picks) picks.set(s, rs.sort((x, y) => x[0] - y[0]).map((x) => x[1]));
  return { picks, unmapped, ignored };
}

module.exports = { SHARED, SMOKE, SUITES, EXTRA, select, resolveWeb };
