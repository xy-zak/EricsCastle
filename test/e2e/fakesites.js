// A fake Lichess and Chess.com for the sync suite: run.js starts it and points the app at it
// (ERICSCASTLE_LICHESS_URL = <url>lichess, ERICSCASTLE_CHESSCOM_URL = <url>chesscom/pub), so no test ever asks the
// real sites. The answers are shaped like the real ones, made from the clients' own test data
// (internal/lichess/testdata, internal/chesscom/testdata).
//
//   Lichess    GET /api/user/{name}          DrNykterstein, slowpoke; anyone else 404
//              GET /api/games/user/{name}    NDJSON, oldest first, honouring since / max; slowpoke's first ask: 429
//   Chess.com  GET /pub/player/{name}        erik; anyone else 404 (as do its stats and archives)
//              …/stats, …/games/archives, …/games/{yyyy}/{mm}, /pub/match/{id}, /pub/tournament/{slug}
//   control    GET /_fake/log                every request so far: { site, path, query, ua, status }
//
// Alone: `node fakesites.js [port]` serves until stopped, and prints where.
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const LI_GAME = JSON.parse(fs.readFileSync(path.join(ROOT, "internal/lichess/testdata/L07dBpjM.json"), "utf8"));
const LI_PGN = fs.readFileSync(path.join(ROOT, "internal/lichess/testdata/L07dBpjM.pgn"), "utf8");
const CC_GAMES = JSON.parse(fs.readFileSync(path.join(ROOT, "internal/chesscom/testdata/games.json"), "utf8")).games;

// ── Lichess ──
// DrNykterstein's three games: the real one, and two more an hour apart with their own ids (the same moves)
const HOUR = 3600e3;
const LI_IDS = ["L07dBpjM", "Ab12Cd34", "Xy98Zw76"];
function liGame(id, i) {
  const createdAt = LI_GAME.createdAt + i * HOUR;
  const d = new Date(createdAt), day = d.toISOString().slice(0, 10).replace(/-/g, "."), time = d.toISOString().slice(11, 19);
  const pgn = LI_PGN.replace(/L07dBpjM/g, id).replace(/\[(UTC)?Date "[^"]*"\]/g, (m, u) => `[${u || ""}Date "${day}"]`).replace(/\[UTCTime "[^"]*"\]/, `[UTCTime "${time}"]`);
  const body = pgn.slice(pgn.indexOf("\n\n") + 2);
  // what pgnInJson, clocks and evals add to Lichess's JSON: the moves, the clocks (centiseconds), the PGN
  const moves = body.replace(/\{[^}]*\}/g, " ").replace(/\d+\.(\.\.)?/g, " ").replace(/(1-0|0-1|1\/2-1\/2|\*)\s*$/, "").trim().split(/\s+/).join(" ");
  const clocks = [...body.matchAll(/%clk (\d+):(\d+):(\d+)/g)].map((m) => ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 100);
  return { ...LI_GAME, id, createdAt, lastMoveAt: createdAt + (LI_GAME.lastMoveAt - LI_GAME.createdAt), moves, clocks, pgn: pgn.trimEnd() + "\n\n\n" };
}
const LICHESS = {
  drnykterstein: {
    user: {
      id: "drnykterstein", username: "DrNykterstein", title: "GM", url: "https://lichess.org/@/DrNykterstein",
      perfs: { bullet: { games: 2210, rating: 3254, rd: 45, prog: 12 }, blitz: { games: 1532, rating: 3195, rd: 47, prog: -4 },
        rapid: { games: 0, rating: 1500, rd: 500, prog: 0, prov: true }, classical: { games: 0, rating: 1500, rd: 500, prog: 0, prov: true } },
      createdAt: 1563043575683, seenAt: LI_GAME.lastMoveAt, playTime: { total: 2911204, tv: 1400000 },
      count: { all: 3742, rated: 3742, ai: 0, draw: 400, drawH: 400, loss: 300, lossH: 300, win: 3042, winH: 3042, bookmark: 0, playing: 0, import: 0, me: 0 },
    },
    games: LI_IDS.map(liGame),
  },
  // asked us to slow down: its first ask for games is answered 429 (Lichess's rule: wait a minute)
  slowpoke: {
    user: { id: "slowpoke", username: "SlowPoke", url: "https://lichess.org/@/SlowPoke", perfs: { blitz: { games: 12, rating: 1503, rd: 80, prog: 0 } }, createdAt: 1700000000000, count: { all: 12, rated: 12 } },
    games: [],
    slow: 1,
  },
};

function lichess(req, res, url, log) {
  let m = /^\/api\/user\/([^/]+)$/.exec(url.pathname);
  if (m) {
    const p = LICHESS[decodeURIComponent(m[1]).toLowerCase()];
    if (!p) return json(res, 404, { error: "Not found" }, log);
    return json(res, 200, p.user, log);
  }
  m = /^\/api\/games\/user\/([^/]+)$/.exec(url.pathname);
  if (m) {
    const p = LICHESS[decodeURIComponent(m[1]).toLowerCase()];
    if (!p) return json(res, 404, { error: "Not found" }, log);
    if (p.slow) {
      p.slow--;
      return json(res, 429, { error: "Too many requests. Try again later." }, log);
    }
    const since = +(url.searchParams.get("since") || 0), max = +(url.searchParams.get("max") || 0);
    let games = p.games.filter((g) => g.createdAt >= since).sort((a, b) => a.createdAt - b.createdAt);
    if (max) games = games.slice(0, max);
    log.status = 200;
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    // one line at a time, as a stream
    let i = 0;
    const next = () => {
      if (i >= games.length) return res.end();
      res.write(JSON.stringify(games[i++]) + "\n");
      setTimeout(next, 30);
    };
    return next();
  }
  json(res, 404, { error: "Not found" }, log);
}

// ── Chess.com: erik's games from the client's test data, by the month they ended in ──
const API = "https://api.chess.com/pub";
const erikGames = CC_GAMES.filter((g) => [g.white.username, g.black.username].includes("erik"));
const monthOf = (g) => new Date(g.end_time * 1000).toISOString().slice(0, 7).replace("-", "/");
const CHESSCOM = {
  erik: {
    profile: { avatar: "https://images.chesscomfiles.com/uploads/v1/user/41.jpeg", player_id: 41, "@id": API + "/player/erik", url: "https://www.chess.com/member/erik",
      name: "Erik", username: "erik", title: "", followers: 5000, country: API + "/country/US", last_online: 1794700000, joined: 1178556600, status: "staff", is_streamer: false, verified: false, league: "Champion" },
    stats: {
      chess_daily: { last: { rating: 1502, date: 1794695679, rd: 60 }, best: { rating: 1600, date: 1600000000, game: "https://www.chess.com/game/daily/1" }, record: { win: 120, loss: 80, draw: 10, time_per_move: 3000, timeout_percent: 0 } },
      chess_rapid: { last: { rating: 1875, date: 1794242268, rd: 50 }, best: { rating: 1950, date: 1700000000, game: "https://www.chess.com/game/live/1" }, record: { win: 300, loss: 290, draw: 20 } },
      fide: 0, tactics: { highest: { rating: 2000, date: 1600000000 }, lowest: { rating: 400, date: 1500000000 } },
    },
    months: [...new Set(erikGames.map(monthOf))].sort(),
    games: erikGames,
  },
};

function chesscom(req, res, url, log) {
  const p = url.pathname.replace(/^(\/pub)+/, "");  // the app's base may or may not end in /pub
  let m = /^\/player\/([^/]+)(\/stats|\/games\/archives|\/games\/(\d{4})\/(\d{2}))?$/.exec(p);
  if (m) {
    const name = decodeURIComponent(m[1]).toLowerCase(), pl = CHESSCOM[name];
    if (!pl) return json(res, 404, { code: 0, message: `User "${name}" not found.` }, log);
    if (!m[2]) return json(res, 200, pl.profile, log);
    if (m[2] === "/stats") return json(res, 200, pl.stats, log);
    if (m[2] === "/games/archives") return json(res, 200, { archives: pl.months.map((mo) => `${API}/player/${name}/games/${mo}`) }, log);
    return json(res, 200, { games: pl.games.filter((g) => monthOf(g) === `${m[3]}/${m[4]}`) }, log);
  }
  if ((m = /^\/match\/(\d+)$/.exec(p))) return json(res, 200, { name: "Team USA vs Team Europe", url: "https://www.chess.com/club/matches/" + m[1], status: "finished" }, log);
  if ((m = /^\/tournament\/([^/]+)$/.exec(p))) return json(res, 200, { name: "Titled Tuesday Blitz", url: "https://www.chess.com/tournament/live/" + m[1], status: "finished" }, log);
  json(res, 404, { code: 0, message: "Data provider not found for key \"" + p + "\"." }, log);
}

function json(res, status, body, log) {
  log.status = status;
  res.writeHead(status, { "Content-Type": "application/json", ...(status === 429 ? { "Retry-After": "60" } : {}) });
  res.end(JSON.stringify(body));
}

// start(port): resolves to { url, env, stop() } once it listens on 127.0.0.1 (port 0: any free one)
function start(port = 0) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://fake");
    if (url.pathname === "/_fake/log") return res.end(JSON.stringify(requests));
    const site = url.pathname.startsWith("/lichess/") ? "lichess" : url.pathname.startsWith("/chesscom/") ? "chesscom" : "";
    const log = { site, path: url.pathname.replace(/^\/(lichess|chesscom)/, ""), query: Object.fromEntries(url.searchParams), ua: req.headers["user-agent"] || "", status: 0 };
    requests.push(log);
    url.pathname = log.path;
    if (req.method !== "GET") return json(res, 405, { error: "GET only" }, log);
    if (site === "lichess") return lichess(req, res, url, log);
    if (site === "chesscom") return chesscom(req, res, url, log);
    json(res, 404, { error: "Not found" }, log);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${server.address().port}/`;
      resolve({
        url,
        env: { ERICSCASTLE_LICHESS_URL: url + "lichess", ERICSCASTLE_CHESSCOM_URL: url + "chesscom/pub" },
        stop: () => new Promise((done) => { server.closeAllConnections?.(); server.close(() => done()); }),
      });
    });
  });
}

module.exports = { start };

if (require.main === module) {
  start(+(process.argv[2] || 0)).then((f) => console.log(`Fake Lichess and Chess.com at ${f.url}\n` + Object.entries(f.env).map(([k, v]) => `  ${k}=${v}`).join("\n")));
}
