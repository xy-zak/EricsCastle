// A fake Lichess, Chess.com, Lichess explorer, endgame tablebase and Wikibooks for the sync, sign-in, search, book and study suites:
// run.js starts it and points the app at it (ERICSCASTLE_LICHESS_URL = <url>lichess, ERICSCASTLE_CHESSCOM_URL =
// <url>chesscom/pub, ERICSCASTLE_EXPLORER_URL = <url>explorer, ERICSCASTLE_TABLEBASE_URL = <url>tablebase, ERICSCASTLE_WIKIBOOKS_URL = <url>wikibooks), so no test
// ever asks the real sites. The answers are shaped like the
// real ones, made from the clients' own test data (internal/lichess/testdata, internal/chesscom/testdata).
//
//   Lichess    GET /api/user/{name}          DrNykterstein, Z_sl, Tactician, SlowStream, slowpoke, Rival; anyone else 404.
//                                            Z_sl and Rival have a profile.flag and some provisional perfs, for the
//                                            player cards (live game); Rival is an IM
//              GET /api/games/user/{name}    NDJSON, honouring since / until / max / sort=dateDesc / vs / rated /
//                                            perfType; slowpoke's first ask: 429. Tactician has 36 made-up games
//                                            (speeds, ratings, openings, opponents, a month apart from Jan 2023);
//                                            SlowStream 40, sent one every 300 ms. With moves=false (a player card's
//                                            record) the lines are slim and come from LI_RECORDS (Z_sl against Rival:
//                                            two wins, a draw, two losses, an aborted game and one still going)
//              GET|HEAD /api/study/{id}.pgn  one study, FkStudy1 (three chapters, Lichess's chapter tags, a set position, comments,
//                                            a variation; written for the tests), with Last-Modified. Any other id is a small generic study
//                                            (two chapters), so every id of the app's catalogue can be fetched; except FkGone… and NoSuch… (404) and
//                                            FkPriv… (private: 404 without the bearer token). A study "changes" (POST /_fake/lichess/study
//                                            {id}): a new Last-Modified, one more chapter
//              GET /api/study/by/{user}    NDJSON {id, name, createdAt, updatedAt, topics}: Z_sl has FkMine01 and a private FkPriv01 (only
//                                            with the token), Tactician FkStudy1 and FkTact02; any other name an empty list, as Lichess answers
//              POST /_fake/lichess/user/game  {name}: one more game for the player (a month after their newest), as a
//                                            game they just played: the next sync from the cursor brings it (autosync)
//              GET /oauth                  consent, auto-approved: 302 to redirect_uri with a code (and state), the
//                                            code remembering the challenge; with ?deny (or /_fake/oauth-deny first)
//                                            302 with error=access_denied instead
//              POST /api/token             checks code, PKCE S256 verifier and redirect_uri → {access_token, expires_in}
//              GET /api/account            the signed-in account (needs the bearer token)
//              DELETE /api/token           204 (needs the bearer token)
//              GET /api/stream/event       NDJSON kept open (a keep-alive every second), one stream at a time: the
//                                            games started and finished by the control endpoints below (needs the token)
//              GET /api/account/playing    {nowPlaying} the games in progress, without compat as Lichess's has none
//                                            (needs the token). Games are in Lichess's own shape: the variant an
//                                            object, the computer's opponent id null (TestEventRealShape)
//              GET /api/board/game/stream/{id}  a live game: gameFull, then a gameState on each change, a keep-alive
//                                            every second (needs the token)
//              GET /game/export/{id}       a live or finished game's settings as JSON: its clock in seconds, or its
//                                            days per turn (the fair-play view's clock); 404 otherwise
//              POST /api/board/game/{id}/…     move/{uci} (?offeringDraw=true), resign, abort, draw/{yes|no},
//                                            takeback/{yes|no}, claim-victory, claim-draw: updates the game and
//                                            pushes its state (a move the opponent replies to 300 ms later)
//              POST /api/board/seek           a seek: real-time held open (an empty line a second, one at a time)
//                                            until its connection closes, 400 under rapid; days → {id} at once
//              POST /api/challenge/{name}     a challenge to a name the fake knows (LICHESS, or Rival), 400 otherwise:
//                                            real-time held open (the ChallengeJson, then a line a second),
//                                            correspondence the ChallengeJson at once
//              POST /api/challenge/ai         {id}: a live game against the AI, its clock and colour from the form
//              POST /api/challenge/open       a ChallengeOpenJson (challenger null, open {}); the account is seated
//                                            by accept?color=
//              POST /api/challenge/{id}/accept|decline|cancel   accept?color= (seats an open challenge, starts an
//                                            incoming one's game), decline (a reason), cancel (an outgoing one)
//              GET /api/challenge             {in, out}: the pending challenges
//   Explorer   GET /explorer/masters?fen=   the start position, after 1.e4 and after 1.e4 e5 have moves (and games);
//              GET /explorer/lichess?fen=  any other position has none. Lichess's numbers are three times the
//                                            masters' and it has recent games; without the bearer token it is 401
//              GET /explorer/masters/pgn/{id}  a real, legal PGN for each of the top games' ids (a place as Site)
//   Tablebase  GET /tablebase/standard?fen=  a few endgames written for the tests, from the tablebase's own point of
//                                            view (the top level is the side to move's, each move's category, dtz and
//                                            dtm are the opponent's, the server flips them): KQ against K, White to
//                                            move (a win; the same with the halfmove clock at 90 is a cursed win; after
//                                            1.Qc6 it is Black to move, a loss), two knights against a king (a draw) and
//                                            a stalemate. Any other position: "unknown", no moves. The halfmove clock
//                                            is part of the key, as the 50-move rule makes it matter
//   Wikibooks  GET /wikibooks/w/api.php     a MediaWiki: action=parse (page=: the wikitext and revid) and
//                                            action=query&list=allpages (apprefix, apcontinue, apfilterredir: the titles
//                                            below, three to a page) for Chess Opening Theory pages written for the tests: the
//                                            root, 1. e4, 1. e4 e5, 1. e4 e5 2. Nf3, 1. e4 c5 and 1. e4 e5 2. Nf3 Nc6 3. Bb5
//                                            (a header, responses, a theory table, a reference, a diagram). Any other
//                                            title under "Chess Opening Theory/" is a small generic page, except …/1. e4/1...g6 and
//                                            …/1. e4/1...d6 (missingtitle); other titles: missingtitle
//   Lichess    POST /api/games/export/_ids  the top and recent games' records by id, and finished live games', in a
//                                            shuffled order (NDJSON)
//   Chess.com  GET /pub/player/{name}        erik; anyone else 404 (as do its stats and archives)
//              …/stats, …/games/archives, …/games/{yyyy}/{mm}, /pub/match/{id}, /pub/tournament/{slug}
//   control    GET /_fake/log                every request so far: { site, path, query, ua, status, form? } (form:
//                                            the parsed body of a POST)
//              GET /_fake/oauth-deny        the next consent is denied
//              POST /_fake/tablebase/fail   {status, count}: the next `count` tablebase requests (default 1) answer `status`
//                                            (429 busy, 500 broken); {status: 0} stops it
//              POST /_fake/wikibooks/fail   {status, count}: the next `count` Wikibooks requests answer `status` (429 busy, with
//                                            Retry-After: 1; 500 broken; "maxlag" is a 200 with the maxlag error); {status: 0} stops it
//              POST /_fake/lichess/game/start   a game in progress: its fields (gameId, compat, clock, color,
//                                            opponent, replies…), sent on the event stream as gameStart
//              POST /_fake/lichess/game/finish  {gameId}: it ends, sent as gameFinish
//              POST /_fake/lichess/game/state   {gameId, …fields}: merges them into the game's state and pushes a
//                                            gameState (type "opponentGone" pushes that line instead); refuseNext
//                                            makes the next move refused, opponentMove plays that move for the opponent,
//                                            and replyDelay changes how long the scripted reply waits
//              POST /_fake/lichess/challenge/incoming  {id?, from, limit, increment, days, rated, color, rematchOf,
//                                            variant}: a pending incoming challenge, pushed as an event; answers its id
//              POST /_fake/lichess/challenge/answer    {id, answer, reason?}: accept, decline or cancel a pending one
//                                            (accept on a seated open one is the friend joining)
//              POST /_fake/lichess/seek/accept  {gameId?, opponent?, color?}: a game takes the held seek
//              POST /_fake/lichess/seek/expire  ends the held seek with no game
//              GET  /_fake/lichess/pending      {seek: form|null, in: [...], out: [...]}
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
function madeUser(name, ratings, extra = {}) {
  const perfs = Object.fromEntries(Object.entries(ratings).map(([k, r]) => [k, { games: 40, rating: r, rd: 60, prog: 0 }]));
  return { id: name.toLowerCase(), username: name, url: "https://lichess.org/@/" + name, perfs, createdAt: 1600000000000, count: { all: 40, rated: 30 }, ...extra };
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
  z_sl: {
    user: madeUser("Z_sl", { blitz: 1900, rapid: 1850 }, { profile: { flag: "GB-SCT", bio: "hi" }, title: "FM" }),
    games: madeGames("Z_sl", 3, Date.UTC(2024, 2, 3, 9)),
  },
  // the opponent of the live games' cards: an IM from Germany, a provisional rapid rating, no bullet games, and (an
  // older account) the country in profile.country alone is covered by the Go tests
  rival: {
    user: {
      id: "rival", username: "RiVaL", title: "IM", url: "https://lichess.org/@/RiVaL", profile: { flag: "DE" }, createdAt: 1500000000000,
      perfs: { bullet: { games: 0, rating: 1500, rd: 500, prog: 0, prov: true }, blitz: { games: 1532, rating: 1950, rd: 60, prog: 4 },
        rapid: { games: 9, rating: 1700, rd: 140, prog: 0, prov: true }, classical: { games: 150, rating: 1850, rd: 70, prog: -2 },
        puzzle: { games: 400, rating: 2300 }, chess960: { games: 12, rating: 1600, prov: true } },
      count: { all: 1700, rated: 1600 },
    },
    games: [],
  },
  // asked us to slow down: its first ask for games is answered 429 (Lichess's rule: wait a minute)
  slowpoke: {
    user: { id: "slowpoke", username: "SlowPoke", url: "https://lichess.org/@/SlowPoke", perfs: { blitz: { games: 12, rating: 1503, rd: 80, prog: 0 } }, createdAt: 1700000000000, count: { all: 12, rated: 12 } },
    games: [],
    slow: 1,
  },
};

// liAddGame gives the player one more game, after their newest (the autosync suite: a game played while the app polls).
function liAddGame(name) {
  const p = LICHESS[String(name).toLowerCase()];
  if (!p) return "no such player";
  const all = madeGames(p.user.username, p.games.length + 1, p.games[0].createdAt);
  p.games.push(all[all.length - 1]);
  return "ok";
}

// What a player card's record asks for (GET /api/games/user/{user}?vs=…&moves=false…): slim lines, by "user|vs".
const slim = (id, white, black, status, winner) => ({ id, status, ...(winner ? { winner } : {}),
  players: { white: { user: { name: white, id: white.toLowerCase() } }, black: { user: { name: black, id: black.toLowerCase() } } } });
const LI_RECORDS = {
  "z_sl|rival": [
    slim("rec00001", "Z_sl", "RiVaL", "mate", "white"),           // a win
    slim("rec00002", "RiVaL", "Z_sl", "resign", "black"),         // a win, with Black
    slim("rec00003", "Z_sl", "RiVaL", "resign", "black"),         // a loss
    slim("rec00004", "RiVaL", "Z_sl", "outoftime", "white"),      // a loss, with Black
    slim("rec00005", "RiVaL", "Z_sl", "stalemate"),               // a draw
    slim("rec00006", "Z_sl", "RiVaL", "aborted"),                 // not counted
    slim("rec00007", "Z_sl", "RiVaL", "started"),                 // the game going on now: not counted
  ],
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

// ── the endgame tablebase: a few positions, written for the tests (nothing of the real tablebase) ──
// The real answer's shape. The top level is the side to move's view; each move's category, dtz and dtm are those of the
// side to move AFTER the move, the opponent's (the server turns them round).
const tbMove = (uci, san, category, dtz, dtm, extra = {}) => ({
  uci, san, zeroing: false, checkmate: false, stalemate: false, variant_win: false, variant_loss: false, insufficient_material: false,
  dtz, precise_dtz: dtz, dtm, category, ...extra,
});
const tbAnswer = (category, dtz, dtm, moves, extra = {}) => ({
  checkmate: false, stalemate: false, variant_win: false, variant_loss: false, insufficient_material: false,
  dtz, precise_dtz: dtz, dtm, category, moves, ...extra,
});
const KQK = "8/8/8/4k3/8/8/2Q5/4K3 w - -";
const TABLEBASE = {
  // KQ against K, White to move: a win in 13 (dtz) and 23 (dtm) half-moves. Qc6 and Qb3 keep it (the opponent is lost:
  // "loss" with a negative distance), Qe4+ hangs the queen to the king (a draw)
  [KQK + " 0"]: tbAnswer("win", 13, 23, [
    tbMove("c2c6", "Qc6", "loss", -12, -22), tbMove("c2b3", "Qb3", "loss", -14, -24), tbMove("c2e4", "Qe4+", "draw", 0, null, { zeroing: true }),
  ]),
  // the same with the halfmove clock at 90: the 50-move rule makes it a cursed win, its moves blessed losses
  [KQK + " 90"]: tbAnswer("cursed-win", 13, 23, [
    tbMove("c2c6", "Qc6", "blessed-loss", -12, -22), tbMove("c2b3", "Qb3", "blessed-loss", -14, -24), tbMove("c2e4", "Qe4+", "draw", 0, null, { zeroing: true }),
  ]),
  // after 1.Qc6 (a quiet move: the clock is 1): Black to move and lost; both king moves leave White winning
  "8/8/2Q5/4k3/8/8/8/4K3 b - - 1": tbAnswer("loss", -12, -22, [tbMove("e5f5", "Kf5", "win", 11, 21), tbMove("e5d4", "Kd4", "win", 11, 21)]),
  // two knights against a king: a draw whatever is played
  "8/8/8/4k3/8/8/1NN5/K7 w - - 0": tbAnswer("draw", 0, null, [
    tbMove("b2d3", "Nd3+", "draw", 0, null), tbMove("b2a4", "Na4", "draw", 0, null), tbMove("c2e3", "Ne3", "draw", 0, null), tbMove("a1b1", "Kb1", "draw", 0, null),
  ]),
  // Black to move with no move and no check: stalemate
  "7k/5Q2/8/8/8/8/8/K7 b - - 0": tbAnswer("draw", 0, 0, [], { stalemate: true }),
};
let tbFail = { status: 0, count: 0 };  // POST /_fake/tablebase/fail

function tablebase(req, res, url, log) {
  if (url.pathname !== "/standard") return json(res, 404, { error: "Not found" }, log);
  if (tbFail.status && tbFail.count > 0) {
    tbFail.count--;
    return json(res, tbFail.status, { error: "The tablebase says no." }, log);
  }
  const key = (url.searchParams.get("fen") || "").split(/\s+/).slice(0, 5).join(" ");
  return json(res, 200, TABLEBASE[key] || tbAnswer("unknown", null, null, []), log);
}

// ── Wikibooks' Chess Opening Theory: a MediaWiki with a few pages written for the tests (nothing of the real book) ──
const WB = "Chess Opening Theory";
const WIKI = {
  [WB]: { revid: 9001, text: `{{Chess Opening Theory/Position|Starting position
|responses=<br>
* [[/1. e4|1. e4 · King's Pawn opening]]
* [[/1. d4|1. d4 · Queen's Pawn opening]]
}}
== Starting position ==
The fake book's first page. White has twenty possible first moves.
{{Chess/board|moves=|caption=Start}}
== References ==
{{reflist}}` },
  [WB + "/1. e4"]: { revid: 9002, text: `{{Chess Opening Theory/Position
|name=King's Pawn opening
|eco=[[Chess/ECOB|B00–B99]], [[Chess/ECOC|C00–99]]
|parent=[[../|Starting position]]
|responses=<br>
* [[/1...c5|1...c5 · Sicilian Defence]]
* [[/1...e5|1...e5 · Open Game]]
}}
== 1. e4 · King's Pawn opening ==
'''1. e4''', the '''King's Pawn Opening''', is the most popular first move: it opens lines for the queen and the king's bishop.<ref name="x">{{cite book |title=Fake}}</ref>

=== Control the centre ===
[[/1...e5|'''1...e5''']] and [[/1...c5|1...c5]] are the main replies.
{{Chess/board|moves=1. e4 e5|caption=Open game}}

== Theory table ==
{{Chess/theory table
|line1=1. e4 c5 2. Nf3 d6
|name1=Sicilian Defence
|eval1=+=
}}
== References ==
{{reflist}}` },
  [WB + "/1. e4/1...e5"]: { revid: 9003, text: `{{Chess Opening Theory/Position
|name=Open Game
|eco=[[Chess/ECOC|C20–C99]]
|responses=<br>
* [[/2. Nf3|2. Nf3 · King's Knight Opening]]
}}
== 1...e5 · Open Game ==
Black takes a share of the centre at once and keeps the position symmetrical.` },
  [WB + "/1. e4/1...e5/2. Nf3"]: { revid: 9004, text: `{{Chess Opening Theory/Position
|name=King's Knight Opening
|eco=[[Chess/ECOC|C40]]
|responses=<br>
* [[/2...Nc6|2...Nc6 · Normal]]
* [[/2...Nf6|2...Nf6 · Petrov's Defence]]
}}
== 2. Nf3 · King's Knight Opening ==
White develops a piece and attacks e5.

== Theory table ==
<table border="0">
 <tr><th></th><th>2</th><th>3</th><th>Eval</th></tr>
 <tr><th align="right">Normal</th><td>...<br>[[/2...Nc6|Nc6]]</td><td>Bb5<br>a6</td><td>=</td></tr>
</table>
{{ChessMid}}` },
  [WB + "/1. e4/1...c5"]: { revid: 9005, text: `{{Chess Opening Theory/Position
|name=Sicilian Defence
|eco=[[Chess/ECOB|B20–B99]]
|responses=<br>
* [[/2. Nf3|2. Nf3 · Open Sicilian]]
}}
== 1...c5 · Sicilian Defence ==
Black fights for d4 with a flank pawn.` },
  [WB + "/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5"]: { revid: 9006, text: `{{Chess Opening Theory/Position
|name=Ruy López
|eco=[[Chess/ECOC|C60—99]]
|responses=<br>
* [[/3...a6|3...a6 · Morphy defence]]
}}
== 3. Bb5 · Ruy López ==
The Ruy López pins the knight that defends e5, '''a fake page''' with {braces} in it.` },
};
const WB_MISSING = new Set([WB + "/1. e4/1...g6", WB + "/1. e4/1...d6"]);
let wbFail = { status: 0, count: 0 };  // POST /_fake/wikibooks/fail

function wikibooks(req, res, url, log) {
  if (url.pathname !== "/w/api.php") return json(res, 404, { error: "Not found" }, log);
  if (wbFail.count > 0 && wbFail.status) {
    wbFail.count--;
    if (wbFail.status === "maxlag") return json(res, 200, { error: { code: "maxlag", info: "Waiting for a database server: 5 seconds lagged" } }, log);
    res.setHeader("Retry-After", "1");
    return json(res, wbFail.status, { error: "Wikibooks says no." }, log);
  }
  const q = url.searchParams, action = q.get("action");
  if (action === "parse") {
    const title = q.get("page") || "";
    const page = WIKI[title] || (title.startsWith(WB + "/") && !WB_MISSING.has(title)
      ? { revid: 9100, text: `{{Chess Opening Theory/Position|Generic page\n|eco=[[Chess/ECOB|B01]]\n}}\n== ${title.split("/").pop()} ==\nFake text for ${title}.` } : null);
    if (!page) return json(res, 200, { error: { code: "missingtitle", info: "The page you specified doesn't exist." } }, log);
    return json(res, 200, { parse: { title, pageid: 1, revid: page.revid, wikitext: page.text } }, log);
  }
  if (action === "query" && q.get("list") === "allpages") {
    const prefix = q.get("apprefix") || "", from = q.get("apcontinue") || "";
    const all = Object.keys(WIKI).filter((t) => t.startsWith(prefix) && t.replace(/ /g, "_") >= from).sort();
    const first = all.slice(0, 3), rest = all.slice(3);
    return json(res, 200, { batchcomplete: true, ...(rest.length ? { continue: { apcontinue: rest[0].replace(/ /g, "_"), continue: "-||" } } : {}),
      query: { allpages: q.get("apfilterredir") === "redirects" ? [] : first.map((title, i) => ({ pageid: 100 + i, ns: 0, title })) } }, log);
  }
  return json(res, 200, { error: { code: "badvalue", info: "Unrecognized value for parameter action." } }, log);
}

// ── Lichess sign-in (OAuth PKCE) ──
const LI_TOKEN = "lip_fake_token";
const LI_ACCOUNT = { id: "z_sl", username: "Z_sl", title: "FM", url: "https://lichess.org/@/Z_sl", perfs: { blitz: { games: 9, rating: 1900 }, rapid: { games: 4, rating: 1850 } } };
const liCodes = new Map(); // code → { challenge, redirect }
let liSeq = 0, liDeny = false;
// the games in progress (the event stream and /api/account/playing), and the open event streams (one at a time)
const liPlaying = new Map();
const liStreams = new Set();
// the live games the Board API plays (state, open game streams, the opponent's scripted replies), and the finished
// ones the id export gives
const liLive = new Map();
const liFinished = new Map();
// the lobby: the open seek (its answer and form), the pending challenges (in and out), the held answers of the ones
// we made, and a counter for new ids
let liSeek = null;
const liChallenges = new Map();
const liHeld = new Map();
let liChallengeSeq = 0;

// the event stream's line for one event, to every open stream
function liPush(type, game) {
  const line = JSON.stringify({ type, game }) + "\n";
  for (const res of liStreams) res.write(line);
}

// the event stream's line for one challenge event, to every open stream
function liPushChallenge(type, challenge, extra = {}) {
  const line = JSON.stringify({ type, challenge, ...extra }) + "\n";
  for (const res of liStreams) res.write(line);
}

// Lichess's speed for a time control (limit and increment in seconds, or days per turn): the contract's rule.
function liSpeed(limit = 0, increment = 0, days = 0) {
  if (days > 0) return "correspondence";
  const est = limit + 40 * increment;
  return est < 30 ? "ultraBullet" : est < 180 ? "bullet" : est < 480 ? "blitz" : est < 1500 ? "rapid" : "classical";
}

// compat.board as Lichess says it: blitz or slower (a challenge is a friend's game). Lichess's Board API plays the
// variants too, so a Chess960 or Atomic challenge is board-compatible here as there: the app must refuse it itself.
const liBoardable = (ch) => ch.speed !== "bullet" && ch.speed !== "ultraBullet";

// a new Lichess id: 8 letters and digits
const liNewID = () => ("c" + (++liChallengeSeq).toString(36)).padEnd(8, "x");

// the account as a ChallengeUser
const liMe = () => ({ id: LI_ACCOUNT.id, name: LI_ACCOUNT.username, title: LI_ACCOUNT.title, rating: 1900 });

// liChallenge(fields): a ChallengeJson as Lichess writes it (the variant an object, the time control clock or days).
function liChallenge(fields = {}) {
  const limit = fields.limit ?? 600, increment = fields.increment ?? 0, days = fields.days ?? 0;
  const speed = fields.speed || liSpeed(limit, increment, days);
  const color = fields.color || "random";
  const finalColor = fields.finalColor || (color === "random" ? "white" : color);
  const timeControl = days ? { type: "correspondence", daysPerTurn: days } : { type: "clock", limit, increment, show: `${limit / 60}+${increment}` };
  const id = fields.id || liNewID();
  return {
    id, url: fields.url || "https://lichess.org/" + id, status: fields.status || "created",
    challenger: fields.challenger === undefined ? liMe() : fields.challenger,
    destUser: fields.destUser === undefined ? null : fields.destUser,
    variant: { key: fields.variant || "standard", name: "Standard", short: "Std" },
    rated: !!fields.rated, speed, timeControl, color, finalColor, perf: { icon: "", name: speed },
    direction: fields.direction || "in",
    ...(fields.open ? { open: {} } : {}),
    ...(fields.rematchOf ? { rematchOf: fields.rematchOf } : {}),
  };
}

// the decline reasons Lichess gives (the text; the key is the form's reason)
const LI_DECLINE = {
  generic: "I'm not accepting challenges at the moment.",
  later: "I'll be back later.",
  tooFast: "This time control is too fast for me.",
  tooSlow: "This time control is too slow for me.",
  timeControl: "I don't like this time control.",
  rated: "I don't play rated games.",
  casual: "I only play rated games.",
  standard: "I don't play standard chess.",
  variant: "I don't play this variant.",
  noBot: "I don't play against bots.",
  onlyBot: "I only play against bots.",
};

// liStartFromChallenge(ch, color, opponent): the live game a challenge starts (its id is the challenge's).
function liStartFromChallenge(ch, color, opponent) {
  const tc = ch.timeControl || {};
  const clock = tc.type === "clock" ? { initial: (tc.limit || 0) * 1000, increment: (tc.increment || 0) * 1000 } : null;
  return liStartGame({
    gameId: ch.id, color: color === "black" ? "black" : "white", clock,
    daysPerTurn: tc.type === "correspondence" ? tc.daysPerTurn : 0,
    speed: ch.speed, rated: ch.rated, opponent, compat: { board: liBoardable(ch), bot: false },
  });
}

// a game in progress, from a control request's fields, with what the app reads filled in
function liFakeGame(body = {}) {
  const id = body.gameId || "qf9BRm9Q";
  return {
    gameId: id, fullId: body.fullId || id + "abcd", color: body.color || "white", speed: body.speed || "blitz",
    perf: body.perf || body.speed || "blitz", rated: !!body.rated, source: body.source || "friend",
    variant: { key: body.variant || "standard", name: "Standard" }, compat: body.compat || { board: true, bot: false },
    opponent: body.opponent || { id: "rival", username: "Rival", rating: 1800 },
    status: body.status || { id: 20, name: "started" }, fen: body.fen || "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    isMyTurn: body.isMyTurn ?? true,
  };
}

// ── the Board API's live games ──
const LI_START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// whose turn it is: white starts, and each move changes it
// whose move it is: the start position's side to move (a game may start from a FEN), then turn about
const liFirst = (g) => (g.initialFen !== "startpos" && g.initialFen.split(" ")[1] === "b" ? "black" : "white");
const liTurn = (g) => (g.moves.length % 2 === 0 ? liFirst(g) : liFirst(g) === "white" ? "black" : "white");
const liOver = (g) => g.status && g.status !== "started" && g.status !== "created";
const liStatusID = (name) => ({ created: 10, started: 20, aborted: 25, noStart: 26, timeout: 30, resign: 31, outoftime: 32, mate: 33, draw: 34 }[name] || 30);

// liStartGame(fields): a game in progress (compat, clock, colour, opponent, replies are the body's), sent on the
// event stream as gameStart.
function liStartGame(fields = {}) {
  const id = fields.gameId || "qf9BRm9Q";
  const color = fields.color || "white";
  const clock = fields.clock === null ? null : fields.clock || { initial: 300000, increment: 0 };
  const opp = fields.opponent || { id: "rival", username: "Rival", rating: 1800 };
  const me = { id: LI_ACCOUNT.id, name: LI_ACCOUNT.username, title: LI_ACCOUNT.title, rating: 1900 };
  const them = opp.ai ? { aiLevel: opp.ai } : { id: opp.id || "rival", name: opp.username || "Rival", rating: opp.rating || 1800 };
  const g = {
    id, fullId: fields.fullId || id + "abcd", color, speed: fields.speed || "rapid", perf: fields.perf || fields.speed || "rapid",
    rated: !!fields.rated, compat: fields.compat || { board: true, bot: !!opp.ai },
    clock, daysPerTurn: fields.daysPerTurn || 0, initialFen: fields.fen || "startpos",
    white: color === "white" ? me : them, black: color === "white" ? them : me,
    moves: [], wtime: clock?.initial || 0, btime: clock?.initial || 0, winc: clock?.increment || 0, binc: clock?.increment || 0,
    status: "started", winner: "", wdraw: false, bdraw: false, wtakeback: false, btakeback: false,
    gone: false, claimWinIn: 0, replies: (fields.replies || []).slice(), replyDelay: fields.replyDelay ?? 300, pgn: fields.pgn || "",
    streams: new Set(), startedAt: Date.now(), idleAt: Date.now(), idlePlies: 0, firstMoveMs: fields.firstMoveMs,
  };
  liLive.set(id, g);
  liPlaying.set(id, liEventGame(g));
  liPush("gameStart", liEventGame(g));
  return g;
}

// liEventGame(g) is g as the event stream and /api/account/playing give it.
function liEventGame(g) {
  const opp = g.color === "white" ? g.black : g.white;
  return {
    gameId: g.id, fullId: g.fullId, color: g.color, speed: g.speed, perf: g.perf, rated: g.rated, source: opp.aiLevel ? "ai" : "friend",
    variant: { key: "standard", name: "Standard" }, compat: g.compat,
    opponent: opp.aiLevel ? { id: null, username: "Stockfish level " + opp.aiLevel, ai: opp.aiLevel } : { id: opp.id || "", username: opp.name || "", rating: opp.rating || 0 },
    status: { id: liStatusID(g.status), name: g.status }, fen: g.initialFen === "startpos" ? LI_START_FEN : g.initialFen,
    isMyTurn: liTurn(g) === g.color,
  };
}

// the time each side has for its first move, by speed (lila's Game.timeForFirstMove), in ms
const LI_FIRST_MOVE = { ultraBullet: 15000, bullet: 20000, blitz: 25000, rapid: 30000, classical: 35000 };

// liGameState(g): the state a gameState and a gameFull's state carry.
function liGameState(g) {
  const st = { moves: g.moves.join(" "), wtime: g.wtime, btime: g.btime, winc: g.winc, binc: g.binc, status: g.status };
  if (g.winner) st.winner = g.winner;
  for (const k of ["wdraw", "bdraw", "wtakeback", "btakeback"]) if (g[k]) st[k] = true;
  // like Lichess: while a real-time game against a person still has a first move to come (White's, then Black's), the
  // time idle (since the start, or the last move) and the time each side has for its first move
  if (g.moves.length !== g.idlePlies) [g.idlePlies, g.idleAt] = [g.moves.length, Date.now()];
  const first = LI_FIRST_MOVE[g.speed];
  if (first && g.clock && !g.white.aiLevel && !g.black.aiLevel && g.status === "started" && g.moves.length < 2) {
    st.expiration = { idleMillis: Date.now() - g.idleAt, millisToMove: (g.firstMoveMs ?? first) };
  }
  return st;
}

function liGameFull(g) {
  return {
    type: "gameFull", id: g.id, variant: { key: "standard" }, speed: g.speed, perf: { name: g.perf }, rated: g.rated,
    createdAt: g.startedAt, white: g.white, black: g.black, initialFen: g.initialFen, clock: g.clock,
    ...(g.daysPerTurn ? { daysPerTurn: g.daysPerTurn } : {}), state: liGameState(g),
  };
}

// liPushGame writes one line to every open stream of g.
function liPushGame(g, line) {
  const text = JSON.stringify(line) + "\n";
  for (const res of g.streams) if (!res.destroyed) res.write(text);
}

const liChanged = (g) => liPushGame(g, { type: "gameState", ...liGameState(g) });

// liEnded: the game is over: the event stream hears gameFinish, the export keeps it, and the game streams end.
function liEnded(g) {
  liPlaying.delete(g.id);
  liPush("gameFinish", liEventGame(g));
  liFinished.set(g.id, g);
  const streams = [...g.streams];
  g.streams.clear();
  setTimeout(() => { for (const res of streams) try { res.end(); } catch { /* gone */ } }, 100);
}

// liReply plays the opponent's next scripted move, replyDelay ms after ours (300 by default).
function liReply(g) {
  if (!g.replies.length) return;
  setTimeout(() => {
    if (g.status !== "started" || liTurn(g) === g.color) return;
    g.moves.push(g.replies.shift());
    liChanged(g);
  }, g.replyDelay ?? 300);
}

// liBoardAction answers one of a game's actions (POST /api/board/game/{id}/…), updating its state.
function liBoardAction(req, res, url, log) {
  if (req.headers.authorization !== "Bearer " + LI_TOKEN) return json(res, 401, { error: "Unauthorized" }, log);
  const m = /^\/api\/board\/game\/([^/]+)\/(.+)$/.exec(url.pathname);
  const g = m && liLive.get(decodeURIComponent(m[1]));
  if (!g) return json(res, 404, { error: "No such game" }, log);
  const [action, arg] = m[2].split("/");
  const ours = g.color, theirs = ours === "white" ? "black" : "white";
  const refuse = (why) => json(res, 400, { error: why }, log);
  if (action === "move") {
    if (g.refuseNext) {
      g.refuseNext = false;
      return refuse("Not your turn, or game already over");
    }
    if (g.status !== "started" || liTurn(g) !== ours) return refuse("Not your turn, or game already over");
    g.moves.push(arg);
    if (url.searchParams.get("offeringDraw") === "true") g[ours === "white" ? "wdraw" : "bdraw"] = true;
    liChanged(g);
    liReply(g);
  } else if (action === "resign") {
    g.status = "resign";
    g.winner = theirs;
  } else if (action === "abort") {
    g.status = "aborted";
  } else if (action === "draw" || action === "takeback") {
    const mine = action === "draw" ? (ours === "white" ? "wdraw" : "bdraw") : (ours === "white" ? "wtakeback" : "btakeback");
    const theirs = action === "draw" ? (ours === "white" ? "bdraw" : "wdraw") : (ours === "white" ? "btakeback" : "wtakeback");
    if (arg === "yes") {
      if (g[theirs]) {
        g[theirs] = false;
        if (action === "draw") g.status = "draw";
        else for (let i = 0; i < 2 && g.moves.length; i++) g.moves.pop();  // one move each
      } else {
        g[mine] = true;
      }
    } else {
      g[theirs] = false;
    }
  } else if (action === "claim-victory") {
    g.status = "outoftime";
    g.winner = ours;
  } else if (action === "claim-draw") {
    g.status = "draw";
  } else {
    return json(res, 404, { error: "Not found" }, log);
  }
  liChanged(g);
  if (liOver(g)) liEnded(g);
  return json(res, 200, { ok: true }, log);
}

// liControlState merges a test's fields into a game's state and pushes it (POST /_fake/lichess/game/state); a
// type "opponentGone" body pushes that line instead.
function liControlState(body) {
  let fields = {};
  try { fields = JSON.parse(body || "{}"); } catch { /* the defaults then */ }
  const g = liLive.get(fields.gameId || "qf9BRm9Q");
  if (!g) return "no game";
  if (fields.type === "opponentGone") {
    g.gone = fields.gone ?? true;
    liPushGame(g, { type: "opponentGone", gone: g.gone, ...(g.gone ? { claimWinInSeconds: fields.claimWinInSeconds ?? 10 } : {}) });
    return "ok";
  }
  if ("replyDelay" in fields) g.replyDelay = fields.replyDelay;
  if ("idleMs" in fields) [g.idlePlies, g.idleAt] = [g.moves.length, Date.now() - fields.idleMs];  // the expiration's idleMillis
  if ("refuseNext" in fields) g.refuseNext = fields.refuseNext;
  if (fields.opponentMove) {
    g.moves.push(fields.opponentMove);
    liChanged(g);
  }
  for (const k of ["status", "winner", "wtime", "btime", "wdraw", "bdraw", "wtakeback", "btakeback", "gone", "winc", "binc"]) if (k in fields) g[k] = fields[k];
  if ("moves" in fields) g.moves = Array.isArray(fields.moves) ? fields.moves : String(fields.moves).split(" ").filter(Boolean);
  liChanged(g);
  if (liOver(g)) liEnded(g);
  return "ok";
}

// liExportLive(id) is a finished live game as the id export gives it (its PGN from the start's body, or a bare one).
function liExportLive(id) {
  const g = liFinished.get(id);
  if (!g) return null;
  const name = (p) => p.name || (p.aiLevel ? "Stockfish level " + p.aiLevel : "Lichess AI");
  const pgn = g.pgn || `[Event "Live game"]\n[Site "https://lichess.org/${id}"]\n[White "${name(g.white)}"]\n[Black "${name(g.black)}"]\n[Result "*"]\n\n*\n`;
  return {
    id, rated: g.rated, variant: "standard", speed: g.speed, perf: g.perf, createdAt: g.startedAt, lastMoveAt: Date.now(),
    status: g.status, ...(g.winner ? { winner: g.winner } : {}),
    players: { white: { user: { name: name(g.white) }, rating: g.white.rating || 0 }, black: { user: { name: name(g.black) }, rating: g.black.rating || 0 } },
    moves: g.moves.join(" "), pgn,
  };
}

function redirect(res, to) {
  res.writeHead(302, { Location: to.toString() });
  res.end();
}

// the fake study: three chapters in Lichess's own export shape (Event "<study>: <chapter>", StudyName, ChapterName,
// ChapterURL, Annotator, Orientation; a chapter from a set position has FEN and SetUp), written for the tests
const STUDY_ID = "FkStudy1";
const STUDY_MODIFIED = "Wed, 02 Dec 2026 10:00:00 GMT";
// Step 9: the studies that have "changed" (POST /_fake/lichess/study), by id → how many times
const studyChanges = new Map();
const studyChapter = (n, id, name, tags, moves) => [
  ["Event", `Fake Study: ${name}`], ["Site", `https://lichess.org/study/${STUDY_ID}/${id}`], ["Result", "*"],
  ["UTCDate", "2026.12.01"], ["UTCTime", "10:00:00"], ["Variant", "Standard"],
  ["Annotator", "https://lichess.org/@/someone"], ["StudyName", "Fake Study"], ["ChapterName", name],
  ["ChapterURL", `https://lichess.org/study/${STUDY_ID}/${id}`], ...tags,
].map(([k, v]) => `[${k} "${v}"]`).join("\n") + "\n\n" + moves + "\n\n";
const STUDY_PGN =
  studyChapter(1, "Ch4pter1", "Opening ideas", [["ECO", "C60"], ["Opening", "Ruy Lopez"], ["Orientation", "white"]],
    "{ The Ruy Lopez: White pins the knight that guards e5.\n\nA second paragraph of the note. } 1. e4 e5 2. Nf3 { Develops with a threat. } Nc6 ( 2... d6 { A quieter reply. } 3. d4 ) 3. Bb5 a6 { The Morphy Defence. } 4. Ba4 Nf6 5. O-O *") +
  studyChapter(2, "Ch4pter2", "The Queen's Gambit, from Black's side", [["ECO", "D30"], ["Opening", "Queen's Gambit Declined"], ["Orientation", "black"]],
    "1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 *") +
  studyChapter(3, "Ch4pter3", "Pawn ending", [["ECO", "?"], ["Opening", "?"], ["Orientation", "white"], ["FEN", "8/8/8/4k3/8/4K3/4P3/8 w - - 0 1"], ["SetUp", "1"]],
    "{ The opposition decides: the pawn only gets through if the king leads it. } 1. Kd3 Kd5 2. e3 Ke5 3. e4 Kd6 4. Kc4 Ke6 5. Kd4 Kd6 6. e5+ Ke6 7. Ke4 Ke7 8. Kd5 Kd7 9. e6+ Ke7 10. Ke5 Ke8 11. Kd6 Kd8 12. e7+ Ke8 13. Ke6 1/2-1/2");

// a generic study for any id (step 9): two chapters, and one more each time it "changes"
function genericStudy(id, changes) {
  const chapter = (name, moves) => [
    ["Event", `Generic ${id}: ${name}`], ["Site", `https://lichess.org/study/${id}/${name.replace(/\W/g, "").padEnd(8, "x").slice(0, 8)}`], ["Result", "*"],
    ["UTCDate", "2026.12.01"], ["UTCTime", "10:00:00"], ["Variant", "Standard"], ["Annotator", "https://lichess.org/@/fakeauthor"],
    ["StudyName", `Generic ${id}`], ["ChapterName", name], ["ChapterURL", `https://lichess.org/study/${id}/${name.replace(/\W/g, "").padEnd(8, "x").slice(0, 8)}`],
  ].map(([k, v]) => `[${k} "${v}"]`).join("\n") + "\n\n" + moves + "\n\n";
  let text = chapter("First chapter", "{ A note in the generic study. } 1. e4 e5 2. Nf3 Nc6 *") + chapter("Second chapter", "1. d4 d5 2. c4 *");
  for (let i = 1; i <= changes; i++) text += chapter("Added chapter " + i, "1. c4 e5 *");
  return text;
}
// the study's text and Last-Modified (one more hour for each change), or null: no such study
function studyOf(id) {
  const changes = studyChanges.get(id) || 0;
  const base = id === STUDY_ID ? Date.parse(STUDY_MODIFIED) : Date.parse("Tue, 01 Dec 2026 10:00:00 GMT");
  const modified = new Date(base + changes * 3600e3).toUTCString();
  if (id === STUDY_ID) {
    const extra = genericStudy(id, changes).split("[Event ").slice(3).map((c) => "[Event " + c).join("");
    return { text: STUDY_PGN + extra, modified };
  }
  if (id.startsWith("FkGone") || id.startsWith("NoSuch")) return null;
  return { text: genericStudy(id, changes), modified };
}
// Lichess's list of a player's studies: Z_sl's own, a private one among them; Tactician's, public
const LI_STUDIES = {
  Z_sl: [["FkMine01", "My own opening notes", false], ["FkPriv01", "My private repertoire", true]],
  Tactician: [["FkStudy1", "Fake Study", false], ["FkTact02", "Tactics by Tactician", false]],
};

function lichess(req, res, url, log, body = "") {
  // a player's studies (step 9)
  const by = /^\/api\/study\/by\/([^/]+)$/.exec(url.pathname);
  if (by && req.method === "GET") {
    const name = decodeURIComponent(by[1]), signedIn = req.headers.authorization === "Bearer " + LI_TOKEN;
    log.status = 200;
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    (LI_STUDIES[name] || []).forEach(([id, title, priv], i) => {
      if (!priv || signedIn) res.write(JSON.stringify({ id, name: title, createdAt: Date.UTC(2026, 0, 5 + i), updatedAt: Date.UTC(2026, 10, 20 - i), topics: i ? [] : ["Opening"] }) + "\n");
    });
    return res.end();
  }
  // a study (GET: every chapter in one PGN; HEAD: only its Last-Modified)
  const study = /^\/api\/study\/([^/]+)\.pgn$/.exec(url.pathname);
  if (study && (req.method === "GET" || req.method === "HEAD")) {
    const id = decodeURIComponent(study[1]), found = studyOf(id);
    if (!found || id.startsWith("FkPriv") && req.headers.authorization !== "Bearer " + LI_TOKEN) return json(res, 404, { error: "Not found" }, log);
    log.status = 200;
    res.writeHead(200, { "Content-Type": "application/x-chess-pgn", "Last-Modified": found.modified });
    return res.end(found.text);
  }
  // a game's settings by id (the fair-play view's clock): JSON, no moves. Lichess's clock is in seconds here.
  const exp = /^\/game\/export\/([^/]+)$/.exec(url.pathname);
  if (exp && req.method === "GET") {
    const id = decodeURIComponent(exp[1]);
    const g = liLive.get(id) || liFinished.get(id);
    if (!g) return json(res, 404, { error: "Not found" }, log);
    const side = (p) => p.aiLevel ? { aiLevel: p.aiLevel } : { user: { name: p.name, id: p.id || "" }, rating: p.rating || 0 };
    const out = {
      id, rated: g.rated, variant: "standard", speed: g.speed, perf: g.perf, createdAt: g.startedAt, status: g.status,
      players: { white: side(g.white), black: side(g.black) },
    };
    if (g.daysPerTurn) out.daysPerTurn = g.daysPerTurn;
    else if (g.clock) out.clock = { initial: g.clock.initial / 1000, increment: g.clock.increment / 1000, totalTime: g.clock.initial / 1000 + 40 * g.clock.increment / 1000 };
    return json(res, 200, out, log);
  }
  // a live game's stream: gameFull first, then a gameState on every change, an empty keep-alive every second
  const stream = /^\/api\/board\/game\/stream\/([^/]+)$/.exec(url.pathname);
  if (stream && req.method === "GET") {
    if (req.headers.authorization !== "Bearer " + LI_TOKEN) return json(res, 401, { error: "Unauthorized" }, log);
    const g = liLive.get(decodeURIComponent(stream[1]));
    if (!g) return json(res, 404, { error: "No such game" }, log);
    log.status = 200;
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    res.flushHeaders?.();
    res.write(JSON.stringify(liGameFull(g)) + "\n");
    g.streams.add(res);
    const tick = setInterval(() => res.write("\n"), 1000);
    req.on("close", () => { clearInterval(tick); g.streams.delete(res); });
    return;
  }
  // a live game's actions: move, resign, abort, draw, takeback, claim-victory, claim-draw
  if (url.pathname.startsWith("/api/board/game/") && req.method === "POST") {
    return liBoardAction(req, res, url, log);
  }
  // the lobby: a seek held open (one at a time) or posted, challenges, the AI, open challenges, answers
  if (url.pathname === "/api/board/seek" && req.method === "POST") {
    if (req.headers.authorization !== "Bearer " + LI_TOKEN) return json(res, 401, { error: "Unauthorized" }, log);
    const form = new URLSearchParams(body), days = +(form.get("days") || 0);
    const limit = +(form.get("time") || 0) * 60, increment = +(form.get("increment") || 0);
    if (!days && limit + 40 * increment < 480) return json(res, 400, { error: "Too fast: seeks are rapid and slower" }, log);
    if (days) return json(res, 200, { id: liNewID() }, log);
    if (liSeek) return json(res, 400, { error: "A seek is already open" }, log);
    log.status = 200;
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    res.flushHeaders?.();
    const seek = { res, form: Object.fromEntries(form) };
    liSeek = seek;
    const tick = setInterval(() => res.write("\n"), 1000);
    res.on("close", () => { clearInterval(tick); if (liSeek === seek) liSeek = null; });
    return;
  }
  if (url.pathname === "/api/challenge/ai" && req.method === "POST") {
    if (req.headers.authorization !== "Bearer " + LI_TOKEN) return json(res, 401, { error: "Unauthorized" }, log);
    const form = new URLSearchParams(body), level = +(form.get("level") || 1);
    const limit = +(form.get("clock.limit") || 0), increment = +(form.get("clock.increment") || 0), days = +(form.get("days") || 0);
    const color = form.get("color") || "random", seat = color === "random" ? "white" : color, id = liNewID();
    liStartGame({
      gameId: id, opponent: { ai: level }, color: seat, speed: liSpeed(limit, increment, days),
      clock: days ? null : { initial: limit * 1000, increment: increment * 1000 }, daysPerTurn: days || 0,
      compat: { board: true, bot: false },
    });
    return json(res, 201, { id, speed: liSpeed(limit, increment, days), url: "https://lichess.org/" + id }, log);
  }
  if (url.pathname === "/api/challenge/open" && req.method === "POST") {
    if (req.headers.authorization !== "Bearer " + LI_TOKEN) return json(res, 401, { error: "Unauthorized" }, log);
    const form = new URLSearchParams(body);
    const ch = liChallenge({
      direction: "out", open: true, challenger: null, destUser: null,
      limit: +(form.get("clock.limit") || 0), increment: +(form.get("clock.increment") || 0), days: +(form.get("days") || 0),
      rated: form.get("rated") === "true",
    });
    ch.url = "https://lichess.org/game/" + ch.id;
    ch.urlWhite = ch.url + "?color=white";
    ch.urlBlack = ch.url + "?color=black";
    liChallenges.set(ch.id, ch);
    return json(res, 200, ch, log);
  }
  let lm;
  if ((lm = /^\/api\/challenge\/([^/]+)$/.exec(url.pathname)) && req.method === "POST") {
    if (req.headers.authorization !== "Bearer " + LI_TOKEN) return json(res, 401, { error: "Unauthorized" }, log);
    const name = decodeURIComponent(lm[1]), form = new URLSearchParams(body);
    if (!LICHESS[name.toLowerCase()] && name !== "Rival") return json(res, 400, { error: "No such user" }, log);
    const ch = liChallenge({
      direction: "out", destUser: { id: name.toLowerCase(), name, rating: 1800 },
      limit: +(form.get("clock.limit") || 0), increment: +(form.get("clock.increment") || 0), days: +(form.get("days") || 0),
      rated: form.get("rated") === "true", color: form.get("color") || "random",
    });
    liChallenges.set(ch.id, ch);
    liPushChallenge("challenge", ch, { compat: { board: liBoardable(ch), bot: false } });
    if (form.get("keepAliveStream") !== "true") return json(res, 200, ch, log);
    log.status = 200;
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    res.flushHeaders?.();
    res.write(JSON.stringify(ch) + "\n");
    liHeld.set(ch.id, res);
    const tick = setInterval(() => res.write("\n"), 1000);
    res.on("close", () => { clearInterval(tick); liHeld.delete(ch.id); });
    return;
  }
  if ((lm = /^\/api\/challenge\/([^/]+)\/(accept|decline|cancel)$/.exec(url.pathname)) && req.method === "POST") {
    if (req.headers.authorization !== "Bearer " + LI_TOKEN) return json(res, 401, { error: "Unauthorized" }, log);
    const form = new URLSearchParams(body), id = lm[1], action = lm[2], ch = liChallenges.get(id);
    if (!ch) return json(res, 404, { error: "Not found" }, log);
    const held = liHeld.get(id);
    const end = (line) => { if (!held) return; held.write(JSON.stringify(line) + "\n"); held.end(); liHeld.delete(id); };
    if (action === "accept") {
      const color = url.searchParams.get("color");
      if (ch.open && ch.challenger == null) { // the account takes its seat in an open challenge: no game yet
        ch.challenger = liMe();
        ch.color = ch.finalColor = color || ch.finalColor || "white";
        ch.direction = "out";
        return json(res, 200, { ok: true }, log);
      }
      liChallenges.delete(id);
      liStartFromChallenge(ch, color || ch.finalColor || ch.color,
        ch.challenger ? { id: ch.challenger.id, username: ch.challenger.name, rating: ch.challenger.rating } : { id: "friend", username: "Friend", rating: 1500 });
      return json(res, 200, { ok: true }, log);
    }
    if (action === "decline") {
      const reason = form.get("reason") || "generic";
      liChallenges.delete(id);
      liPushChallenge("challengeDeclined", { ...ch, declineReason: LI_DECLINE[reason] || LI_DECLINE.generic, declineReasonKey: reason });
      return json(res, 200, { ok: true }, log);
    }
    liChallenges.delete(id);
    liPushChallenge("challengeCanceled", ch);
    end({ done: "canceled" });
    return json(res, 200, { ok: true }, log);
  }
  if (url.pathname === "/api/challenge" && req.method === "GET") {
    if (req.headers.authorization !== "Bearer " + LI_TOKEN) return json(res, 401, { error: "Unauthorized" }, log);
    const all = [...liChallenges.values()];
    return json(res, 200, { in: all.filter((c) => c.direction === "in"), out: all.filter((c) => c.direction !== "in") }, log);
  }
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
    const records = ids.map((id) => liExport(id) || liExportLive(id)).filter(Boolean).reverse();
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
    // as Lichess's: no compat here (the event stream's gameStart says it)
    return json(res, 200, { nowPlaying: [...liPlaying.values()].map(({ compat, ...g }) => g), nbMyTurn: 0 }, log);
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
    for (const ch of liChallenges.values()) res.write(JSON.stringify({ type: "challenge", challenge: ch, compat: { board: liBoardable(ch), bot: false } }) + "\n");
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
    const q = url.searchParams;
    if (q.get("moves") === "false") { // a player card's record: slim lines, one request, no delay between them
      const lines = LI_RECORDS[decodeURIComponent(m[1]).toLowerCase() + "|" + (q.get("vs") || "").toLowerCase()] || [];
      log.status = 200;
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      return res.end(lines.map((g) => JSON.stringify(g) + "\n").join(""));
    }
    const since = +(q.get("since") || 0), until = +(q.get("until") || 0), max = +(q.get("max") || 0);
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
  res.writeHead(status, { "Content-Type": "application/json", ...(status === 429 && !res.getHeader("Retry-After") ? { "Retry-After": "60" } : {}) });  // a fake that set its own wait keeps it
  res.end(JSON.stringify(body));
}

// start(port): resolves to { url, env, stop() } once it listens on 127.0.0.1 (port 0: any free one)
// liReset(): a new fake Lichess for each group (run.js starts one per group in the same process): no game left in
// progress by the group before, which would hold the next one's fair-play lock, and no seek or challenge either.
function liReset() {
  tbFail = { status: 0, count: 0 };
  wbFail = { status: 0, count: 0 };
  studyChanges.clear();
  liCodes.clear();
  liSeq = 0;
  liDeny = false;
  liPlaying.clear();
  liStreams.clear();
  liLive.clear();
  liFinished.clear();
  liSeek = null;
  liChallenges.clear();
  liHeld.clear();
  liChallengeSeq = 0;
}

function start(port = 0) {
  liReset();
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://fake");
    if (url.pathname === "/_fake/log") return res.end(JSON.stringify(requests));
    if (url.pathname === "/_fake/oauth-deny") { liDeny = true; return res.end("ok"); }
    if (url.pathname === "/_fake/lichess/pending") {
      const all = [...liChallenges.values()];
      return res.end(JSON.stringify({ seek: liSeek ? liSeek.form : null, in: all.filter((c) => c.direction === "in"), out: all.filter((c) => c.direction !== "in") }));
    }
    const site = url.pathname.startsWith("/lichess/") ? "lichess" : url.pathname.startsWith("/chesscom/") ? "chesscom" : url.pathname.startsWith("/explorer/") ? "explorer" : url.pathname.startsWith("/tablebase/") ? "tablebase" : url.pathname.startsWith("/wikibooks/") ? "wikibooks" : "";
    const log = { site, method: req.method, path: url.pathname.replace(/^\/(lichess|chesscom|explorer|tablebase|wikibooks)/, ""), query: Object.fromEntries(url.searchParams), ua: req.headers["user-agent"] || "", auth: !!req.headers.authorization, status: 0 };
    requests.push(log);
    url.pathname = log.path;
    if (req.method === "GET" || req.method === "HEAD" && site === "lichess") {
      if (site === "lichess") return lichess(req, res, url, log);
      if (site === "chesscom") return chesscom(req, res, url, log);
      if (site === "explorer") return explorer(req, res, url, log);
      if (site === "tablebase") return tablebase(req, res, url, log);
      if (site === "wikibooks") return wikibooks(req, res, url, log);
      return json(res, 404, { error: "Not found" }, log);
    }
    // a body (the token exchange): read it, then answer
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      if (/application\/x-www-form-urlencoded/.test(req.headers["content-type"] || "")) log.form = Object.fromEntries(new URLSearchParams(body));
      // the study finder's control: a study changes on Lichess (a new Last-Modified, one more chapter)
      if (url.pathname === "/_fake/lichess/study" && req.method === "POST") {
        let fields = {};
        try { fields = JSON.parse(body || "{}"); } catch { /* none then */ }
        studyChanges.set(fields.id, (studyChanges.get(fields.id) || 0) + 1);
        return res.end("ok");
      }
      // the study reader's control: the next tablebase requests fail
      if (url.pathname === "/_fake/tablebase/fail" && req.method === "POST") {
        let fields = {};
        try { fields = JSON.parse(body || "{}"); } catch { /* none then */ }
        tbFail = { status: +fields.status || 0, count: fields.count ?? 1 };
        return res.end("ok");
      }
      // the Wikibooks suite's control: the next requests fail
      if (url.pathname === "/_fake/wikibooks/fail" && req.method === "POST") {
        let fields = {};
        try { fields = JSON.parse(body || "{}"); } catch { /* none then */ }
        wbFail = { status: fields.status || 0, count: fields.count ?? 1 };
        return res.end("ok");
      }
      // the autosync suite's control: the player has played one more game
      if (url.pathname === "/_fake/lichess/user/game" && req.method === "POST") {
        let fields = {};
        try { fields = JSON.parse(body || "{}"); } catch { /* none then */ }
        return res.end(liAddGame(fields.name));
      }
      // the fair-play suite's control: start and finish a game in progress
      if (url.pathname === "/_fake/lichess/game/start" && req.method === "POST") {
        let fields = {};
        try { fields = JSON.parse(body || "{}"); } catch { /* the defaults then */ }
        liStartGame(fields);
        return res.end("ok");
      }
      if (url.pathname === "/_fake/lichess/game/finish" && req.method === "POST") {
        let fields = {};
        try { fields = JSON.parse(body || "{}"); } catch { /* the defaults then */ }
        const id = fields.gameId || "qf9BRm9Q";
        const g = liLive.get(id);
        if (g) {
          g.status = (typeof fields.status === "string" ? fields.status : fields.status?.name) || "resign";
          if (fields.winner) g.winner = fields.winner;
          liChanged(g);
          liEnded(g);
        } else {
          const game = liPlaying.get(id) || liFakeGame({ gameId: id });
          liPlaying.delete(id);
          liPush("gameFinish", { ...game, status: fields.status || { id: 30, name: "resign" } });
        }
        return res.end("ok");
      }
      // the live game suite's control: merge fields into a game's state and push it (or an opponentGone line)
      if (url.pathname === "/_fake/lichess/game/state" && req.method === "POST") {
        return res.end(liControlState(body));
      }
      // the lobby suite's controls: a challenge coming in, how one is answered, the seek taken or expiring
      if (url.pathname === "/_fake/lichess/challenge/incoming" && req.method === "POST") {
        let fields = {};
        try { fields = JSON.parse(body || "{}"); } catch { /* the defaults then */ }
        const from = fields.from || { name: "Rival", rating: 1800 };
        const ch = liChallenge({
          id: fields.id, direction: "in", variant: fields.variant, limit: fields.limit, increment: fields.increment,
          days: fields.days, rated: fields.rated, color: fields.color, rematchOf: fields.rematchOf,
          challenger: { id: from.name.toLowerCase(), name: from.name, rating: from.rating },
          destUser: { id: LI_ACCOUNT.id, name: LI_ACCOUNT.username, rating: 1900 },
        });
        liChallenges.set(ch.id, ch);
        liPushChallenge("challenge", ch, { compat: { board: liBoardable(ch), bot: false } });
        return res.end(ch.id);
      }
      if (url.pathname === "/_fake/lichess/challenge/answer" && req.method === "POST") {
        let fields = {};
        try { fields = JSON.parse(body || "{}"); } catch { /* then nothing */ }
        const ch = liChallenges.get(fields.id);
        if (!ch) return res.end("no challenge");
        const held = liHeld.get(fields.id);
        const end = (line) => { if (!held) return; held.write(JSON.stringify(line) + "\n"); held.end(); liHeld.delete(fields.id); };
        if (fields.answer === "accept") {
          liChallenges.delete(ch.id);
          const opponent = ch.direction === "in"
            ? { id: ch.challenger?.id, username: ch.challenger?.name, rating: ch.challenger?.rating }
            : (ch.destUser ? { id: ch.destUser.id, username: ch.destUser.name, rating: ch.destUser.rating } : { id: "friend", username: "Friend", rating: 1500 });
          liStartFromChallenge(ch, ch.finalColor || ch.color, opponent);
          end({ done: "accepted" });
        } else if (fields.answer === "decline") {
          const reason = fields.reason || "generic";
          liChallenges.delete(ch.id);
          liPushChallenge("challengeDeclined", { ...ch, declineReason: LI_DECLINE[reason] || LI_DECLINE.generic, declineReasonKey: reason });
          end({ done: "declined" });
        } else if (fields.answer === "cancel") {
          liChallenges.delete(ch.id);
          liPushChallenge("challengeCanceled", ch);
          end({ done: "canceled" });
        }
        return res.end("ok");
      }
      if (url.pathname === "/_fake/lichess/seek/accept" && req.method === "POST") {
        let fields = {};
        try { fields = JSON.parse(body || "{}"); } catch { /* the defaults then */ }
        const form = liSeek?.form || {}, limit = +(form.time || 0) * 60, increment = +(form.increment || 0), id = fields.gameId || liNewID();
        liStartGame({
          gameId: id, clock: { initial: limit * 1000, increment: increment * 1000 }, color: fields.color || "white",
          speed: liSpeed(limit, increment), opponent: fields.opponent,
        });
        if (liSeek) { liSeek.res.end(); liSeek = null; }
        return res.end(id);
      }
      if (url.pathname === "/_fake/lichess/seek/expire" && req.method === "POST") {
        if (liSeek) { liSeek.res.end(); liSeek = null; }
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
        env: {
          ERICSCASTLE_LICHESS_URL: url + "lichess", ERICSCASTLE_CHESSCOM_URL: url + "chesscom/pub", ERICSCASTLE_EXPLORER_URL: url + "explorer",
          ERICSCASTLE_TABLEBASE_URL: url + "tablebase", ERICSCASTLE_WIKIBOOKS_URL: url + "wikibooks",
        },
        stop: () => new Promise((done) => { server.closeAllConnections?.(); server.close(() => done()); }),
      });
    });
  });
}

module.exports = { start };

if (require.main === module) {
  start(+(process.argv[2] || 0)).then((f) => console.log(`Fake Lichess and Chess.com at ${f.url}\n` + Object.entries(f.env).map(([k, v]) => `  ${k}=${v}`).join("\n")));
}
