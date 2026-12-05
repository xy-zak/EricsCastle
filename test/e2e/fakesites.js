// A fake Lichess, Chess.com and Lichess explorer for the sync, sign-in, search and book suites: run.js starts it and
// points the app at it (ERICSCASTLE_LICHESS_URL = <url>lichess, ERICSCASTLE_CHESSCOM_URL = <url>chesscom/pub,
// ERICSCASTLE_EXPLORER_URL = <url>explorer), so no test ever asks the real sites. The answers are shaped like the
// real ones, made from the clients' own test data (internal/lichess/testdata, internal/chesscom/testdata).
//
//   Lichess    GET /api/user/{name}          DrNykterstein, Z_sl, Tactician, SlowStream, slowpoke; anyone else 404
//              GET /api/games/user/{name}    NDJSON, honouring since / until / max / sort=dateDesc / vs / rated /
//                                            perfType; slowpoke's first ask: 429. Tactician has 36 made-up games
//                                            (speeds, ratings, openings, opponents, a month apart from Jan 2023);
//                                            SlowStream 40, sent one every 300 ms
//              GET /oauth                  consent, auto-approved: 302 to redirect_uri with a code (and state), the
//                                            code remembering the challenge; with ?deny (or /_fake/oauth-deny first)
//                                            302 with error=access_denied instead
//              POST /api/token             checks code, PKCE S256 verifier and redirect_uri → {access_token, expires_in}
//              GET /api/account            the signed-in account (needs the bearer token)
//              DELETE /api/token           204 (needs the bearer token)
//              GET /api/stream/event       NDJSON kept open (a keep-alive every second), one stream at a time: the
//                                            games started and finished by the control endpoints below (needs the token)
//              GET /api/account/playing    {nowPlaying} the games in progress (needs the token)
//   Explorer   GET /explorer/masters?fen=   the start position, after 1.e4 and after 1.e4 e5 have moves (and games);
//              GET /explorer/lichess?fen=  any other position has none. Lichess's numbers are three times the
//                                            masters' and it has recent games; without the bearer token it is 401
//              GET /explorer/masters/pgn/{id}  a real, legal PGN for each of the top games' ids (a place as Site)
//   Lichess    POST /api/games/export/_ids  the top and recent games' records by id, in a shuffled order (NDJSON)
//   Chess.com  GET /pub/player/{name}        erik; anyone else 404 (as do its stats and archives)
//              …/stats, …/games/archives, …/games/{yyyy}/{mm}, /pub/match/{id}, /pub/tournament/{slug}
//   control    GET /_fake/log                every request so far: { site, path, query, ua, status }
//              GET /_fake/oauth-deny        the next consent is denied
//              POST /_fake/lichess/game/start   a game in progress: its fields (gameId, opponent…), sent on the event
//                                            stream as gameStart
//              POST /_fake/lichess/game/finish  {gameId}: it ends, sent as gameFinish
//
// Alone: `node fakesites.js [port]` serves until stopped, and prints where.
const http = require("http");
const crypto = require("crypto");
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
// made-up games for the search: the openings (SAN from the start), the speeds as Lichess names them (perf, its time
// control), the opponents. Game i is played by name with White when i is even, and a month after game i − 1.
const OPENINGS = [
  "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6",   // Sicilian Defence: Najdorf Variation (B90)
  "e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6",           // Italian Game (C5x)
  "d4 d5 c4 e6 Nc3 Nf6 Nf3 Be7",            // Queen's Gambit Declined
  "e4 e6 d4 d5 Nc3 Nf6 Bg5 Be7",            // French Defence
  "e4 c6 d4 d5 e5 Bf5 Nf3 e6",              // Caro-Kann Defence: Advance Variation
  "Nf3 c5 e4 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6",   // the Najdorf again, by another move order
];
const PERFS = [["bullet", "60+0"], ["blitz", "180+2"], ["rapid", "600+5"], ["classical", "1800+20"], ["blitz", "300+0"], ["ultraBullet", "15+0"], ["correspondence", "-"]];
const OPPONENTS = ["Rival", "Bobby", "Carla"];
const MONTH = 30.5 * 24 * HOUR;
function madeUser(name, ratings) {
  const perfs = Object.fromEntries(Object.entries(ratings).map(([k, r]) => [k, { games: 40, rating: r, rd: 60, prog: 0 }]));
  return { id: name.toLowerCase(), username: name, url: "https://lichess.org/@/" + name, perfs, createdAt: 1600000000000, count: { all: 40, rated: 30 } };
}
function madeGames(name, n, first) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const createdAt = first + Math.round(i * MONTH), d = new Date(createdAt);
    const [perf, tc] = PERFS[i % PERFS.length], opp = OPPONENTS[i % OPPONENTS.length];
    const rated = i % 3 !== 2, meWhite = i % 2 === 0;
    const mine = 1500 + i * 20, theirs = 1400 + ((i * 37) % 600);
    const [white, black] = meWhite ? [name, opp] : [opp, name];
    const [wElo, bElo] = meWhite ? [mine, theirs] : [theirs, mine];
    const winner = i % 4 === 3 ? "" : i % 4 === 1 ? "black" : "white";
    const result = winner === "white" ? "1-0" : winner === "black" ? "0-1" : "1/2-1/2";
    const id = (name.slice(0, 3) + String(i).padStart(5, "0")).slice(0, 8);
    const sans = OPENINGS[i % OPENINGS.length].split(" ");
    const text = sans.map((s, k) => (k % 2 ? s : `${k / 2 + 1}. ${s}`)).join(" ") + " " + result;
    const day = d.toISOString().slice(0, 10).replace(/-/g, "."), time = d.toISOString().slice(11, 19);
    const pgn = [
      ["Event", `${rated ? "Rated" : "Casual"} ${perf} game`], ["Site", "https://lichess.org/" + id], ["Date", day], ["White", white], ["Black", black],
      ["Result", result], ["GameId", id], ["UTCDate", day], ["UTCTime", time], ["WhiteElo", String(wElo)], ["BlackElo", String(bElo)],
      ["Variant", "Standard"], ["TimeControl", tc], ["Termination", "Normal"],
    ].map(([k, v]) => `[${k} "${v}"]`).join("\n") + "\n\n" + text + "\n\n\n";
    out.push({
      id, rated, variant: "standard", speed: perf === "ultraBullet" ? "ultraBullet" : perf, perf, createdAt, lastMoveAt: createdAt + 600e3,
      status: winner ? "resign" : "draw", ...(winner ? { winner } : {}), source: "pool",
      players: { white: { user: { name: white, id: white.toLowerCase() }, rating: wElo }, black: { user: { name: black, id: black.toLowerCase() }, rating: bElo } },
      moves: sans.join(" "), pgn,
    });
  }
  return out;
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
  // the search's player: 36 games, one a month from Jan 2023, in every speed, rated and casual, against three
  // opponents, in six openings (two of them the same Najdorf position by different move orders)
  tactician: { user: madeUser("Tactician", { blitz: 1880, rapid: 1910 }), games: madeGames("Tactician", 36, Date.UTC(2023, 0, 5, 12)), every: 15 },
  // a long, slow stream (a game every 300 ms): a sync of it is still running when a search starts
  slowstream: { user: madeUser("SlowStream", { blitz: 1700 }), games: madeGames("SlowStream", 40, Date.UTC(2024, 0, 3, 9)), every: 300 },
  // the sign-in's account: a few games, so its first sync has something to add
  z_sl: { user: madeUser("Z_sl", { blitz: 1900, rapid: 1850 }), games: madeGames("Z_sl", 3, Date.UTC(2024, 2, 3, 9)) },
  // asked us to slow down: its first ask for games is answered 429 (Lichess's rule: wait a minute)
  slowpoke: {
    user: { id: "slowpoke", username: "SlowPoke", url: "https://lichess.org/@/SlowPoke", perfs: { blitz: { games: 12, rating: 1503, rd: 80, prog: 0 } }, createdAt: 1700000000000, count: { all: 12, rated: 12 } },
    games: [],
    slow: 1,
  },
};

// ── the opening explorer: the start position, after 1.e4 and after 1.e4 e5 have moves ──
// A position is its first four FEN fields (the app drops the counters too).
const pos = (fen) => (fen || "").split(/\s+/).slice(0, 4).join(" ");
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";
const E4_FEN = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -";
const E4E5_FEN = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -";
function explore(opening, moves, top, recent) {
  const sum = (k) => moves.reduce((n, m) => n + m[k], 0);
  return { opening, moves, top, recent, white: sum("white"), draws: sum("draws"), black: sum("black") };
}
const EXPLORER = {
  [START_FEN]: explore(
    { eco: "A00", name: "Starting position" },
    [{ uci: "e2e4", san: "e4", averageRating: 2400, white: 400, draws: 300, black: 300 },
      { uci: "d2d4", san: "d4", averageRating: 2380, white: 250, draws: 200, black: 150 },
      { uci: "g1f3", san: "Nf3", averageRating: 2350, white: 100, draws: 80, black: 70 }],
    [{ uci: "e2e4", id: "Ab12Cd34", winner: null, white: { name: "Carlsen, M.", rating: 2839 }, black: { name: "Nakamura, Hi", rating: 2816 }, year: 2025 },
      { uci: "d2d4", id: "Ef56Gh78", winner: "white", white: { name: "Kasparov, G.", rating: 2812 }, black: { name: "Karpov, A.", rating: 2780 }, year: 2024 }],
    [{ uci: "g1f3", id: "Ij90Kl12", winner: "black", speed: "blitz", mode: "rated", white: { name: "TAFLOH-07", rating: 1968 }, black: { name: "Diar015", rating: 1951 }, year: 2026, month: "2026-10" }]),
  [E4_FEN]: explore(
    { eco: "B00", name: "King's Pawn Opening" },
    [{ uci: "e7e5", san: "e5", averageRating: 2390, white: 300, draws: 200, black: 200 },
      { uci: "c7c5", san: "c5", averageRating: 2410, white: 200, draws: 150, black: 150 },
      { uci: "e7e6", san: "e6", averageRating: 2360, white: 100, draws: 80, black: 80 }],
    [{ uci: "c7c5", id: "Mn34Op56", winner: "black", white: { name: "Firouzja, A.", rating: 2750 }, black: { name: "Carlsen, M.", rating: 2839 }, year: 2025 }],
    [{ uci: "e7e5", id: "Qr78St90", winner: "white", speed: "rapid", mode: "rated", white: { name: "Z_sl", rating: 1900 }, black: { name: "Rival", rating: 1880 }, year: 2026, month: "2026-11" }]),
  [E4E5_FEN]: explore(
    { eco: "C20", name: "King's Pawn Game" },
    [{ uci: "g1f3", san: "Nf3", averageRating: 2400, white: 120, draws: 100, black: 90 },
      { uci: "f1c4", san: "Bc4", averageRating: 2320, white: 80, draws: 70, black: 60 },
      { uci: "d2d4", san: "d4", averageRating: 2370, white: 60, draws: 50, black: 40 }],
    [{ uci: "g1f3", id: "Uv12Wx34", winner: null, white: { name: "Nakamura, Hi", rating: 2816 }, black: { name: "Firouzja, A.", rating: 2750 }, year: 2025 }],
    [{ uci: "f1c4", id: "Yz56Ab78", winner: "white", speed: "blitz", mode: "casual", white: { name: "Diar015", rating: 1951 }, black: { name: "TAFLOH-07", rating: 1968 }, year: 2026, month: "2026-10" }]),
};

// ── the top games' PGNs: the explorer's ids, each a real, legal game ──
// The masters database gives a game's PGN by id (Site a place); Lichess exports its games by id (Site a URL). The
// same ids are in the explorer's lists above, so a Book row and an Other games search meet in one game.
const TOP_GAMES = {
  Ab12Cd34: { white: "Carlsen, M.", black: "Nakamura, Hi", wElo: 2839, bElo: 2816, date: "2025.03.01", moves: "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6", result: "1-0" },
  Ef56Gh78: { white: "Kasparov, G.", black: "Karpov, A.", wElo: 2812, bElo: 2780, date: "2024.06.12", moves: "e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6", result: "1/2-1/2" },
  Mn34Op56: { white: "Firouzja, A.", black: "Carlsen, M.", wElo: 2750, bElo: 2839, date: "2025.09.20", moves: "d4 d5 c4 e6 Nc3 Nf6 Nf3 Be7", result: "0-1" },
  Uv12Wx34: { white: "Nakamura, Hi", black: "Firouzja, A.", wElo: 2816, bElo: 2750, date: "2025.11.02", moves: "e4 e6 d4 d5 Nc3 Nf6 Bg5 Be7", result: "1-0" },
  Ij90Kl12: { white: "TAFLOH-07", black: "Diar015", wElo: 1968, bElo: 1951, date: "2026.10.03", moves: "e4 c6 d4 d5 e5 Bf5 Nf3 e6", result: "1-0" },
  Qr78St90: { white: "Z_sl", black: "Rival", wElo: 1900, bElo: 1880, date: "2026.11.08", moves: "Nf3 c5 e4 d6 d4 cxd4 Nxd4 Nf6", result: "0-1" },
  Yz56Ab78: { white: "Diar015", black: "TAFLOH-07", wElo: 1951, bElo: 1968, date: "2026.10.17", moves: "e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6", result: "1/2-1/2" },
};
function gamePGN(id, g, site) {
  const tags = [["Event", "Explorer"], ["Site", site], ["Date", g.date], ["Round", "1"], ["White", g.white], ["Black", g.black],
    ["Result", g.result], ["WhiteElo", String(g.wElo)], ["BlackElo", String(g.bElo)]];
  if (site.startsWith("http")) tags.push(["TimeControl", "180+0"]); // Lichess's export has it; a masters PGN doesn't
  tags.push(["LichessId", id]);
  const text = g.moves.split(" ").map((s, k) => (k % 2 ? s : `${k / 2 + 1}. ${s}`)).join(" ") + " " + g.result;
  return tags.map(([k, v]) => `[${k} "${v}"]`).join("\n") + "\n\n" + text + "\n";
}
const mastersPGN = (id) => (TOP_GAMES[id] ? gamePGN(id, TOP_GAMES[id], "Saint Louis USA") : "");
function liExport(id) {
  const g = TOP_GAMES[id];
  if (!g) return null;
  const date = g.date.replace(/\./g, "-") + "T12:00:00Z", at = Date.parse(date);
  return {
    id, rated: true, variant: "standard", speed: "blitz", perf: "blitz", createdAt: at, lastMoveAt: at + 600e3,
    status: g.result === "1/2-1/2" ? "draw" : "resign", ...(g.result === "1-0" ? { winner: "white" } : g.result === "0-1" ? { winner: "black" } : {}),
    players: { white: { user: { name: g.white, id: "w" }, rating: g.wElo }, black: { user: { name: g.black, id: "b" }, rating: g.bElo } },
    moves: g.moves, pgn: gamePGN(id, g, "https://lichess.org/" + id),
  };
}

function explorer(req, res, url, log) {
  const pgn = /^\/masters\/pgn\/([^/]+)$/.exec(url.pathname);
  if (pgn) {
    const text = mastersPGN(decodeURIComponent(pgn[1]));
    if (!text) return json(res, 404, { error: "Not found" }, log);
    log.status = 200;
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end(text);
  }
  const db = url.pathname.replace(/^\/+/, "");
  if (db !== "masters" && db !== "lichess") return json(res, 404, { error: "Not found" }, log);
  if (db === "lichess" && req.headers.authorization !== "Bearer " + LI_TOKEN) return json(res, 401, { error: "Unauthorized" }, log);
  const found = EXPLORER[pos(url.searchParams.get("fen"))];
  if (!found) return json(res, 200, { white: 0, draws: 0, black: 0, moves: [], opening: { eco: "", name: "" } }, log);
  const mul = db === "lichess" ? 3 : 1;
  const moves = found.moves.map((m) => ({ ...m, white: m.white * mul, draws: m.draws * mul, black: m.black * mul, game: null }));
  const out = {
    white: found.white * mul, draws: found.draws * mul, black: found.black * mul, moves,
    opening: db === "lichess" ? { eco: "C20", name: "King's Pawn Game" } : found.opening,
    topGames: found.top,
  };
  if (db === "lichess") out.recentGames = found.recent;
  return json(res, 200, out, log);
}

// ── Lichess sign-in (OAuth PKCE) ──
const LI_TOKEN = "lip_fake_token";
const LI_ACCOUNT = { id: "z_sl", username: "Z_sl", title: "FM", url: "https://lichess.org/@/Z_sl", perfs: { blitz: { games: 9, rating: 1900 }, rapid: { games: 4, rating: 1850 } } };
const liCodes = new Map(); // code → { challenge, redirect }
let liSeq = 0, liDeny = false;
// the games in progress (the event stream and /api/account/playing), and the open event streams (one at a time)
const liPlaying = new Map();
const liStreams = new Set();

// the event stream's line for one event, to every open stream
function liPush(type, game) {
  const line = JSON.stringify({ type, game }) + "\n";
  for (const res of liStreams) res.write(line);
}

// a game in progress, from a control request's fields, with what the app reads filled in
function liFakeGame(body = {}) {
  const id = body.gameId || "qf9BRm9Q";
  return {
    gameId: id, fullId: body.fullId || id + "abcd", color: body.color || "white", speed: body.speed || "blitz",
    perf: body.perf || body.speed || "blitz", rated: !!body.rated, source: body.source || "friend",
    variant: body.variant || "standard", compat: body.compat || { board: true, bot: false },
    opponent: body.opponent || { id: "rival", username: "Rival", rating: 1800 },
    status: body.status || { id: 20, name: "started" }, fen: body.fen || "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    isMyTurn: body.isMyTurn ?? true,
  };
}

function redirect(res, to) {
  res.writeHead(302, { Location: to.toString() });
  res.end();
}

function lichess(req, res, url, log, body = "") {
  // the consent page: approve at once (or deny), and send the browser back with a code and the state
  if (url.pathname === "/oauth" && req.method === "GET") {
    const q = url.searchParams, to = new URL(q.get("redirect_uri"));
    if (q.get("state")) to.searchParams.set("state", q.get("state"));
    if (liDeny || q.has("deny")) {
      liDeny = false;
      to.searchParams.set("error", "access_denied");
      return redirect(res, to);
    }
    const code = "code" + (++liSeq);
    liCodes.set(code, { challenge: q.get("code_challenge"), redirect: q.get("redirect_uri") });
    to.searchParams.set("code", code);
    return redirect(res, to);
  }
  // games by id (Other games' top Lichess games): Lichess answers in its own order, not the one asked for
  if (url.pathname === "/api/games/export/_ids" && req.method === "POST") {
    const ids = body.split(",").map((s) => s.trim()).filter(Boolean);
    const records = ids.map(liExport).filter(Boolean).reverse();
    log.status = 200;
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    for (const r of records) res.write(JSON.stringify(r) + "\n");
    return res.end();
  }
  if (url.pathname === "/api/token" && req.method === "POST") {
    const form = new URLSearchParams(body), held = liCodes.get(form.get("code"));
    liCodes.delete(form.get("code"));
    const challenge = crypto.createHash("sha256").update(form.get("code_verifier") || "").digest("base64url");
    if (!held || held.challenge !== challenge || held.redirect !== form.get("redirect_uri") ||
      form.get("grant_type") !== "authorization_code" || form.get("client_id") !== "ericscastle") {
      return json(res, 400, { error: "invalid_grant" }, log);
    }
    return json(res, 200, { token_type: "Bearer", access_token: LI_TOKEN, expires_in: 31536000, refresh_token: "invalid_x" }, log);
  }
  if (url.pathname === "/api/account" && req.method === "GET") {
    if (req.headers.authorization !== "Bearer " + LI_TOKEN) return json(res, 401, { error: "Unauthorized" }, log);
    return json(res, 200, LI_ACCOUNT, log);
  }
  if (url.pathname === "/api/token" && req.method === "DELETE") {
    if (req.headers.authorization !== "Bearer " + LI_TOKEN) return json(res, 401, { error: "Unauthorized" }, log);
    log.status = 204;
    res.writeHead(204);
    return res.end();
  }
  // the games going on: the event stream says each start and finish as it happens
  if (url.pathname === "/api/account/playing" && req.method === "GET") {
    if (req.headers.authorization !== "Bearer " + LI_TOKEN) return json(res, 401, { error: "Unauthorized" }, log);
    return json(res, 200, { nowPlaying: [...liPlaying.values()], nbMyTurn: 0 }, log);
  }
  if (url.pathname === "/api/stream/event" && req.method === "GET") {
    if (req.headers.authorization !== "Bearer " + LI_TOKEN) return json(res, 401, { error: "Unauthorized" }, log);
    log.status = 200;
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    res.flushHeaders?.();
    // one stream at a time: a new one closes the old (as Lichess does with the same token)
    for (const old of liStreams) old.end();
    liStreams.clear();
    liStreams.add(res);
    res.write("\n"); // what's going on already: Lichess sends it when the stream opens
    for (const g of liPlaying.values()) res.write(JSON.stringify({ type: "gameStart", game: g }) + "\n");
    const tick = setInterval(() => res.write("\n"), 1000);
    req.on("close", () => { clearInterval(tick); liStreams.delete(res); });
    return;
  }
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
    // Lichess's own filters: since / until (ms, inclusive), sort (dateAsc here unless dateDesc), vs (the opponent,
    // any case), rated (true / false), perfType (a comma list), max (after the rest)
    const q = url.searchParams, since = +(q.get("since") || 0), until = +(q.get("until") || 0), max = +(q.get("max") || 0);
    const vs = (q.get("vs") || "").toLowerCase(), rated = q.get("rated"), perfs = (q.get("perfType") || "").split(",").filter(Boolean);
    const side = (g, c) => g.players?.[c]?.user?.name?.toLowerCase() || "";
    let games = p.games.filter((g) => g.createdAt >= since && (!until || g.createdAt <= until) &&
      (!vs || side(g, "white") === vs || side(g, "black") === vs) && (rated == null || String(g.rated) === rated) && (!perfs.length || perfs.includes(g.perf)));
    games.sort((a, b) => (q.get("sort") === "dateDesc" ? b.createdAt - a.createdAt : a.createdAt - b.createdAt));
    if (max) games = games.slice(0, max);
    log.status = 200;
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    // one line at a time, as a stream
    let i = 0;
    const next = () => {
      if (i >= games.length) return res.end();
      if (res.destroyed) return;  // the app stopped reading (a stopped search, a paused sync)
      res.write(JSON.stringify(games[i++]) + "\n");
      setTimeout(next, p.every || 30);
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
    if (url.pathname === "/_fake/oauth-deny") { liDeny = true; return res.end("ok"); }
    const site = url.pathname.startsWith("/lichess/") ? "lichess" : url.pathname.startsWith("/chesscom/") ? "chesscom" : url.pathname.startsWith("/explorer/") ? "explorer" : "";
    const log = { site, path: url.pathname.replace(/^\/(lichess|chesscom|explorer)/, ""), query: Object.fromEntries(url.searchParams), ua: req.headers["user-agent"] || "", status: 0 };
    requests.push(log);
    url.pathname = log.path;
    if (req.method === "GET") {
      if (site === "lichess") return lichess(req, res, url, log);
      if (site === "chesscom") return chesscom(req, res, url, log);
      if (site === "explorer") return explorer(req, res, url, log);
      return json(res, 404, { error: "Not found" }, log);
    }
    // a body (the token exchange): read it, then answer
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      // the fair-play suite's control: start and finish a game in progress
      if (url.pathname === "/_fake/lichess/game/start" && req.method === "POST") {
        let fields = {};
        try { fields = JSON.parse(body || "{}"); } catch { /* the defaults then */ }
        const g = liFakeGame(fields);
        liPlaying.set(g.gameId, g);
        liPush("gameStart", g);
        return res.end("ok");
      }
      if (url.pathname === "/_fake/lichess/game/finish" && req.method === "POST") {
        let fields = {};
        try { fields = JSON.parse(body || "{}"); } catch { /* the defaults then */ }
        const id = fields.gameId || "qf9BRm9Q";
        const g = liPlaying.get(id) || liFakeGame({ gameId: id });
        liPlaying.delete(id);
        liPush("gameFinish", { ...g, status: fields.status || { id: 30, name: "resign" } });
        return res.end("ok");
      }
      if (site === "lichess") return lichess(req, res, url, log, body);
      json(res, 404, { error: "Not found" }, log);
    });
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
