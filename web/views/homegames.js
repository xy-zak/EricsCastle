// The title page's openings (openingboard.js): famous games, each as the moves of its opening up to the position the
// board shows. A play picks one at random, and a side, White's or Black's: the board is the four ranks on that side's
// half, from its side, and the pieces hop from where they started to where the opening left them.
//
//   GAMES                   [{ id, white, black, year, result, eco, opening, moves }]
//   pick(last)              a game and a side at random, never the game just shown: { game, side: "w" | "b" }
//   replay(game)            the position and where every piece went: { fen, sans, pieces }, below
//
// moves: the opening in SAN, without numbers. eco and opening: the deepest name the app's openings list
// (internal/openings) gives the line, as Analyse would name it; web/homegames_test.go replays every line and checks
// the names, so a slip in the moves can't stay. The place, and a line about the game, are words to translate:
// app.home.game.<id>.where and app.home.game.<id>.note.
import { Chess } from "../vendor/chess.js";

export const GAMES = [
  { id: "immortal", white: "Adolf Anderssen", black: "Lionel Kieseritzky", year: 1851, result: "1-0", eco: "C33", opening: "King's Gambit Accepted: Bishop's Gambit, Bryan Countergambit",
    moves: "e4 e5 f4 exf4 Bc4 Qh4+ Kf1 b5 Bxb5 Nf6 Nf3 Qh6 d3 Nh5 Nh4 Qg5 Nf5 c6" },
  { id: "evergreen", white: "Adolf Anderssen", black: "Jean Dufresne", year: 1852, result: "1-0", eco: "C52", opening: "Italian Game: Evans Gambit, Dufresne Defense",
    moves: "e4 e5 Nf3 Nc6 Bc4 Bc5 b4 Bxb4 c3 Ba5 d4 exd4 O-O d3 Qb3 Qf6 e5 Qg6 Re1 Nge7 Ba3 b5" },
  { id: "opera", white: "Paul Morphy", black: "Duke Karl of Brunswick and Count Isouard", year: 1858, result: "1-0", eco: "C41", opening: "Philidor Defense",
    moves: "e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3" },
  { id: "hastings", white: "Wilhelm Steinitz", black: "Curt von Bardeleben", year: 1895, result: "1-0", eco: "C54", opening: "Italian Game: Giuoco Piano, Greco's Attack",
    moves: "e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d4 exd4 cxd4 Bb4+ Nc3 d5 exd5 Nxd5 O-O Be6 Bg5 Be7" },
  { id: "rubinstein", white: "Georg Rotlewi", black: "Akiba Rubinstein", year: 1907, result: "0-1", eco: "D32", opening: "Tarrasch Defense: Symmetrical Variation",
    moves: "d4 d5 Nf3 e6 e3 c5 c4 Nc6 Nc3 Nf6 dxc5 Bxc5 a3 a6 b4 Bd6 Bb2 O-O Qd2 Qe7 Bd3 dxc4 Bxc4 b5 Bd3 Rd8 Qe2 Bb7 O-O" },
  { id: "reti", white: "Richard Réti", black: "Savielly Tartakower", year: 1910, result: "1-0", eco: "B15", opening: "Caro-Kann Defense: Main Line",
    moves: "e4 c6 d4 d5 Nc3 dxe4 Nxe4 Nf6 Qd3 e5 dxe5 Qa5+ Bd2 Qxe5 O-O-O" },
  { id: "lasker", white: "Edward Lasker", black: "George Alan Thomas", year: 1912, result: "1-0", eco: "A40", opening: "Horwitz Defense",
    moves: "d4 e6 Nf3 f5 Nc3 Nf6 Bg5 Be7 Bxf6 Bxf6 e4 fxe4 Nxe4 b6 Ne5 O-O Bd3 Bb7 Qh5 Qe7" },
  { id: "marshall", white: "José Raúl Capablanca", black: "Frank Marshall", year: 1918, result: "1-0", eco: "C89", opening: "Ruy Lopez: Marshall Attack, Original Marshall Attack",
    moves: "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 O-O c3 d5 exd5 Nxd5 Nxe5 Nxe5 Rxe5 Nf6" },
  { id: "avro", white: "Mikhail Botvinnik", black: "José Raúl Capablanca", year: 1938, result: "1-0", eco: "E40", opening: "Nimzo-Indian Defense: Rubinstein System",
    moves: "d4 Nf6 c4 e6 Nc3 Bb4 e3 d5 a3 Bxc3+ bxc3 c5 cxd5 exd5 Bd3 O-O Ne2 b6 O-O Ba6 Bxa6 Nxa6" },
  { id: "century", white: "Donald Byrne", black: "Robert James Fischer", year: 1956, result: "0-1", eco: "A15", opening: "English Opening: Anglo-Indian Defense, King's Indian Formation",
    moves: "Nf3 Nf6 c4 g6 Nc3 Bg7 d4 O-O Bf4 d5 Qb3 dxc4 Qxc4 c6 e4 Nbd7 Rd1 Nb6 Qc5 Bg4" },
  { id: "reykjavik", white: "Robert James Fischer", black: "Boris Spassky", year: 1972, result: "1-0", eco: "D59", opening: "Queen's Gambit Declined: Tartakower Defense",
    moves: "c4 e6 Nf3 d5 d4 Nf6 Nc3 Be7 Bg5 O-O e3 h6 Bh4 b6 cxd5 Nxd5 Bxe7 Qxe7 Nxd5 exd5 Rc1 Be6 Qa4 c5 Qa3 Rc8 Bb5" },
  { id: "octopus", white: "Anatoly Karpov", black: "Garry Kasparov", year: 1985, result: "0-1", eco: "B44", opening: "Sicilian Defense: Taimanov Variation, Gary Gambit",
    moves: "e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nc6 Nb5 d6 c4 Nf6 N1c3 a6 Na3 d5 cxd5 exd5 exd5 Nb4 Be2 Bc5 O-O O-O Bf3 Bf5 Bg5 Re8 Qd2 b5 Rad1 Nd3" },
  { id: "tilburg", white: "Nigel Short", black: "Jan Timman", year: 1991, result: "1-0", eco: "B04", opening: "Alekhine Defense: Modern Variation, Alburt Variation",
    moves: "e4 Nf6 e5 Nd5 d4 d6 Nf3 g6 Bc4 Nb6 Bb3 Bg7 Qe2 Nc6 O-O O-O h3 a5 a4" },
  { id: "deepblue", white: "Deep Blue", black: "Garry Kasparov", year: 1997, result: "1-0", eco: "B17", opening: "Caro-Kann Defense: Karpov Variation, Modern Variation",
    moves: "e4 c6 d4 d5 Nc3 dxe4 Nxe4 Nd7 Ng5 Ngf6 Bd3 e6 N1f3 h6 Nxe6 Qe7 O-O fxe6 Bg6+ Kd8 Bf4" },
  { id: "wijk", white: "Garry Kasparov", black: "Veselin Topalov", year: 1999, result: "1-0", eco: "B07", opening: "Pirc Defense",
    moves: "e4 d6 d4 Nf6 Nc3 g6 Be3 Bg7 Qd2 c6 f3 b5 Nge2 Nbd7 Bh6 Bxh6 Qxh6 Bb7 a3 e5 O-O-O Qe7 Kb1 a6" },
  { id: "berlin", white: "Judit Polgár", black: "Garry Kasparov", year: 2002, result: "1-0", eco: "C67", opening: "Ruy Lopez: Berlin Defense, l'Hermet Variation, Berlin Wall Defense",
    moves: "e4 e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4 d4 Nd6 Bxc6 dxc6 dxe5 Nf5 Qxd8+ Kxd8" },
];

// a game and a side, at random; never the game just shown (last: its id)
export function pick(last) {
  const pool = GAMES.length > 1 ? GAMES.filter((g) => g.id !== last) : GAMES;
  return { game: pool[Math.floor(Math.random() * pool.length)], side: Math.random() < 0.5 ? "w" : "b" };
}

// The opening played through, every piece followed from its square at the start:
//   fen      the position the board shows
//   sans     the moves, as played
//   pieces   [{ code: "wN", home: "g1" | null, at: "f3" | null, last, gone }] every piece that was on the board:
//            home its square at the start, at its square now (null once taken), last the ply (1 = White's first move)
//            it last moved on (0: never), gone the ply it was taken on (0: it wasn't). A promoted pawn has its new code.
export function replay(game) {
  const chess = new Chess();
  const on = new Map();  // square → piece
  const pieces = [];
  for (const row of chess.board()) {
    for (const p of row) {
      if (!p) continue;
      const pc = { code: p.color + p.type.toUpperCase(), home: p.square, at: p.square, last: 0, gone: 0 };
      pieces.push(pc);
      on.set(p.square, pc);
    }
  }
  const sans = [];
  game.moves.split(/\s+/).forEach((san, i) => {
    const m = chess.move(san);  // throws on a move that isn't legal: the test keeps the lines right
    const ply = i + 1;
    sans.push(m.san);
    const taken = m.flags.includes("e") ? m.to[0] + m.from[1] : m.captured ? m.to : null;
    if (taken) { const v = on.get(taken); on.delete(taken); v.at = null; v.gone = ply; }
    const pc = on.get(m.from);
    on.delete(m.from);
    on.set(m.to, pc);
    pc.at = m.to;
    pc.last = ply;
    if (m.promotion) pc.code = m.color + m.promotion.toUpperCase();
    if (m.flags.includes("k") || m.flags.includes("q")) {  // castling: the rook too, on the same ply
      const r = m.from[1], [from, to] = m.flags.includes("k") ? ["h" + r, "f" + r] : ["a" + r, "d" + r];
      const rook = on.get(from);
      on.delete(from);
      on.set(to, rook);
      rook.at = to;
      rook.last = ply;
    }
  });
  return { fen: chess.fen(), sans, pieces };
}
