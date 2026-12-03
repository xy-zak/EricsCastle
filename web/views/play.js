// Play (#/play): a friend on this screen. A setup sheet, then the game: the board, clocks, the move list and the
// controls; when it ends, a result card. The game in progress lives on the server (play/current.json), saved after
// every move, so a reload or a crash picks it up again. The bot and hints need the engine (M3).
//
// #/play               resumes the game in progress, or shows the setup sheet
// #/play/fen/<FEN>     the setup sheet with that start position chosen (the editor and Analyse link here)
import { S, app } from "../state.js";
import { api, esc, el, toast, ask, dropdown, key, withKey } from "../ui.js";
import { Board, pieceSVG } from "../board/board.js";
import { MoveList } from "../analysis/movelist.js";
import { Chess } from "../vendor/chess.js";
import { checkPosition, START } from "./editor.js";

// ── the setup's choices ──
const TIMES = [
  { value: "none", text: "None", note: "no clocks" },
  { value: "3+2", text: "3+2", note: "blitz" },
  { value: "5+3", text: "5+3", note: "blitz" },
  { value: "10+5", text: "10+5", note: "rapid" },
  { value: "15+10", text: "15+10", note: "rapid" },
  { value: "30+0", text: "30+0", note: "classical" },
  { value: "custom", text: "Custom", note: "minutes + seconds" },
];
const STARTS = [
  { value: "standard", text: "Standard" },
  { value: "fen", text: "From FEN" },
  { value: "editor", text: "Board editor", note: "set it up" },
];
const LOW = 20000;  // under 20 s a clock turns red and pulses

// What the setup remembers between visits (names, time, options). localStorage can be missing or refuse
// (private windows, blocked storage), so every access is guarded and the defaults stand in.
const SAVED = "ericscastle.play.setup";
const DEFAULTS = { white: "", black: "", time: "10+5", minutes: "10", inc: "5", takebacks: true, autoFlip: false };
function loadSetup() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SAVED) || "{}") };
  } catch {
    return { ...DEFAULTS };
  }
}
function saveSetup(s) {
  try { localStorage.setItem(SAVED, JSON.stringify(s)); } catch { /* not remembered; nothing else depends on it */ }
}

// ── small chess helpers ──
const colourName = (c) => (c === "w" ? "White" : "Black");
const other = (c) => (c === "w" ? "b" : "w");
const side = (c) => (c === "w" ? "white" : "black");

function checkSquare(chess) {
  return chess.inCheck() ? chess.findPiece({ type: "k", color: chess.turn() })[0] || null : null;
}

// How a position ends by itself, or null. Threefold and fifty moves end the game at once (no claim needed here).
function ending(chess) {
  if (chess.isCheckmate()) return { result: chess.turn() === "w" ? "0-1" : "1-0", termination: "checkmate" };
  if (chess.isStalemate()) return { result: "1/2-1/2", termination: "stalemate" };
  if (chess.isInsufficientMaterial()) return { result: "1/2-1/2", termination: "insufficient" };
  if (chess.isThreefoldRepetition()) return { result: "1/2-1/2", termination: "repetition" };
  if (chess.isDrawByFiftyMoves()) return { result: "1/2-1/2", termination: "fifty" };
  return null;
}

// A flag falls: the other side wins, unless it has only its king left, which can never mate (FIDE 6.9). Every
// other material can mate with help from the flagged side's pieces, and the server accepts any result on time.
function onTime(chess, flagged) {
  const winner = other(flagged);
  const bare = chess.board().flat().every((p) => !p || p.color !== winner || p.type === "k");
  return { result: bare ? "1/2-1/2" : winner === "w" ? "1-0" : "0-1", termination: "time" };
}

// 4:05 · 0:09.4 · 1:02:00
function fmt(ms) {
  ms = Math.max(0, ms);
  if (ms < 10000) return "0:0" + (Math.floor(ms / 100) / 10).toFixed(1);
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

// The result in words: a headline and a sentence, from the names.
function resultWords(st, { result, termination }) {
  const win = result === "1-0" ? "w" : result === "0-1" ? "b" : null;
  const name = (c) => (c === "w" ? st.white : st.black);
  const head = win ? `${name(win)} wins` : "Draw";
  const loser = win && other(win);
  const why = {
    checkmate: `Checkmate: ${name(win)} mated with ${colourName(win)}.`,
    resignation: `${name(loser)} resigned with ${colourName(loser)}.`,
    time: win ? `${name(loser)} ran out of time with ${colourName(loser)}.` : "A flag fell, but the other side has only its king, which can't mate.",
    stalemate: "Stalemate: the side to move has no legal move and isn't in check.",
    repetition: "The same position came up three times.",
    insufficient: "Neither side has enough pieces left to mate.",
    fifty: "Fifty moves each without a capture or a pawn move.",
    agreement: "Both players agreed a draw.",
  }[termination];
  return { head, why, score: result.replace("1/2", "½").replace("1/2", "½") };
}

// ── keys: registered once; they act on the screen showing now (live) ──
let live = null;  // { screen: "setup" | "game", … the screen's actions }
const P = { group: "Play", view: "play" };
const inGame = () => live?.screen === "game";
key({ ...P, keys: ["s"], label: "Start the game", when: () => live?.screen === "setup", run: () => live.start() });
key({ ...P, keys: ["c"], label: "Continue the game in progress", when: () => !!live?.resume, run: () => live.resume() });
key({ ...P, keys: ["u"], label: "Take back the last move", when: () => inGame() && live.canTakeback(), run: () => live.takeback() });
key({ ...P, keys: ["h"], label: "Hint (coming with the engine)", when: inGame, run: () => live.root.querySelector('[data-act="hint"]')?.click() });
key({ ...P, keys: ["d"], label: "Offer a draw", when: () => inGame() && live.playing(), run: () => live.offerDraw() });
key({ ...P, keys: ["r"], label: "Resign", when: () => inGame() && live.playing(), run: () => live.resign() });
key({ ...P, keys: ["f"], label: "Flip the board", when: inGame, run: () => live.flip() });
key({ ...P, keys: ["ArrowLeft"], label: "Look at the move before", when: inGame, run: () => live.step(-1) });
key({ ...P, keys: ["ArrowRight"], label: "Look at the move after", when: inGame, run: () => live.step(1) });
key({ ...P, keys: ["Home"], label: "Look at the start position", when: inGame, run: () => live.look(0) });
key({ ...P, keys: ["End"], label: "Back to the game", when: inGame, run: () => live.look(null) });
key({ ...P, keys: ["a"], label: "Analyse the finished game", when: () => inGame() && !!live.savedId, run: () => live.analyse() });
key({ ...P, keys: ["n"], label: "Rematch: same setup, colours swapped", when: () => inGame() && !!live.savedId, run: () => live.rematch() });
key({ ...P, keys: ["g"], label: "Set up a new game", when: () => inGame() && !!live.savedId, run: () => live.newGame() });
key({ ...P, keys: ["l"], label: "Go to the library", when: () => inGame() && !!live.savedId, run: () => app.go("library") });

// ── the setup sheet ──
function setupScreen(ctx, { fen = "", current = null } = {}) {
  const pref = loadSetup();
  const root = ctx.root;
  root.innerHTML = `
    <section class="pl">
      <div class="pl-main"><div class="pl-board"></div></div>
      <aside class="pl-side">
        <p class="label faint">Play</p>
        <h1 class="pl-h">A new game</h1>
        ${current ? `<p class="pl-note">A game is in progress: ${esc(current.white)} against ${esc(current.black)}, ${current.moves.length} ${current.moves.length === 1 ? "move" : "moves"}. <button class="bk" type="button" data-act="resume" data-tip="${esc(withKey("Continue that game", "c"))}">Resume</button></p>` : ""}
        <div class="pl-form">
          <div class="pl-row"><span class="label faint">Opponent</span><span class="pl-opp"><span>Friend, on this screen</span>
            <button class="bk" type="button" aria-disabled="true" data-soon="Playing the bot" data-tip="The bot needs the engine: coming soon">Bot</button></span></div>
          <div class="pl-row"><label class="label faint" for="pl-white">White</label><input class="field" id="pl-white" maxlength="100" placeholder="White" autocomplete="off" value="${esc(pref.white)}"></div>
          <div class="pl-row"><label class="label faint" for="pl-black">Black</label><input class="field" id="pl-black" maxlength="100" placeholder="Black" autocomplete="off" value="${esc(pref.black)}"></div>
          <div class="pl-row"><span class="label faint" id="pl-l-time">Time</span><span class="pl-cell"><span data-slot="time"></span>
            <span class="pl-custom" hidden><input class="field num" id="pl-min" inputmode="decimal" aria-label="Minutes each" value="${esc(pref.minutes)}"><span class="faint">min +</span>
            <input class="field num" id="pl-inc" inputmode="decimal" aria-label="Seconds added per move" value="${esc(pref.inc)}"><span class="faint">s a move</span></span></span></div>
          <div class="pl-row"><span class="label faint" id="pl-l-start">Start</span><span class="pl-cell"><span data-slot="start"></span></span></div>
          <div class="pl-row pl-row-wide pl-fen-row" hidden><label class="label faint" for="pl-fen">FEN</label><input class="field num" id="pl-fen" spellcheck="false" autocomplete="off" aria-describedby="pl-fen-check" placeholder="Paste a position"></div>
          <div class="pl-row"><span class="label faint">Options</span><span class="pl-opts">
            <label class="pl-check"><input type="checkbox" id="pl-takebacks"${pref.takebacks ? " checked" : ""}> Takebacks</label>
            <label class="pl-check"><input type="checkbox" id="pl-autoflip"${pref.autoFlip ? " checked" : ""}> Auto-flip</label></span></div>
        </div>
        <p class="pl-check-line" id="pl-fen-check" role="status" hidden></p>
        <p class="row"><button class="do" type="button" data-act="start" data-tip="${esc(withKey("Start the game", "s"))}">Start</button>
          <span class="faint pl-small">Clocks start after White's first move.</span></p>
      </aside>
    </section>`;

  const $ = (s) => root.querySelector(s);
  const timeDD = dropdown(TIMES, pref.time, { name: "Time" });
  const startDD = dropdown(STARTS, fen ? "fen" : "standard", { name: "Start" });
  timeDD.setAttribute("aria-labelledby", "pl-l-time");
  startDD.setAttribute("aria-labelledby", "pl-l-start");
  $('[data-slot="time"]').replaceWith(timeDD);
  $('[data-slot="start"]').replaceWith(startDD);
  const fenEl = $("#pl-fen"), fenCheck = $("#pl-fen-check");
  fenEl.value = fen;

  const board = new Board($(".pl-board"), { coords: S.settings.coords });
  let chosen = null;  // the checked start position, or null when the FEN can't be used

  // the start position: the preview board follows it, and a FEN that can't be played says why
  function showStart() {
    const useFen = startDD.value === "fen";
    $(".pl-fen-row").hidden = !useFen;
    fenCheck.hidden = !useFen;
    if (!useFen) {
      chosen = { fen: START, turn: "w" };
      board.set(START);
      return;
    }
    const c = fenEl.value.trim() ? checkPosition(fenEl.value) : { ok: false, error: "Paste a FEN to start from." };
    const bad = !c.ok || c.over;
    chosen = bad ? null : { fen: c.fen, turn: c.chess.turn() };
    fenCheck.classList.toggle("bad", bad);
    fenCheck.textContent = "";
    fenCheck.append(el("span", "pl-glyph", bad ? "×" : "✓"),
      document.createTextNode(!c.ok ? c.error : c.over ? `It's ${c.over} already: there's nothing to play.` : `A legal position, ${colourName(c.chess.turn())} to move.`));
    if (c.ok) board.set(c.fen);
    $(".pl-small").textContent = `Clocks start after ${colourName(chosen?.turn || "w")}'s first move.`;
  }
  const showTime = () => {
    $(".pl-custom").hidden = timeDD.value !== "custom";
    $(".pl-small").hidden = timeDD.value === "none";
  };

  function prefs() {
    return {
      white: $("#pl-white").value.trim(), black: $("#pl-black").value.trim(), time: timeDD.value,
      minutes: $("#pl-min").value.trim(), inc: $("#pl-inc").value.trim(),
      takebacks: $("#pl-takebacks").checked, autoFlip: $("#pl-autoflip").checked,
    };
  }

  // the time control, or a sentence saying what's wrong with the custom one
  function timeControl(p) {
    if (p.time === "none") return { tc: null };
    if (p.time !== "custom") {
      const [m, i] = p.time.split("+").map(Number);
      return { tc: { base: m * 60000, inc: i * 1000 } };
    }
    const m = Number(p.minutes.replace(",", ".")), i = Number(p.inc.replace(",", ".") || "0");
    if (!(m > 0 && m <= 600)) return { error: "Custom time: the minutes must be more than 0 and at most 600." };
    if (!(i >= 0 && i <= 180)) return { error: "Custom time: the seconds added per move must be between 0 and 180." };
    return { tc: { base: Math.round(m * 60000), inc: Math.round(i * 1000) } };
  }

  async function start() {
    const p = prefs();
    saveSetup(p);
    const t = timeControl(p);
    if (t.error) return toast(t.error);
    if (!chosen) return toast(fenCheck.textContent.slice(1) || "That position can't be played.");
    if (current && !(await ask("Start a new game?", `The game in progress (${current.white} against ${current.black}) will be thrown away.`, "Start", "do del"))) return;
    const state = {
      white: p.white || "White", black: p.black || "Black", opponent: "friend",
      start: chosen.fen === START ? "" : chosen.fen, timeControl: t.tc,
      options: { takebacks: p.takebacks, autoFlip: p.autoFlip },
      moves: [], clocks: [], takebacks: 0, started: "",
    };
    await ctx.begin(state);
  }

  timeDD.addEventListener("change", showTime);
  startDD.addEventListener("change", () => {
    // the editor is a view of its own: go there, taking a usable FEN along
    if (startDD.value === "editor") return app.go("editor", ...(chosen && chosen.fen !== START ? [chosen.fen] : []));
    showStart();
  });
  fenEl.addEventListener("input", showStart);
  const onClick = (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "start") start();
    if (act === "resume") ctx.resume(current);
  };
  root.addEventListener("click", onClick);
  // names and options are remembered as soon as they change, not only on Start
  const onChange = () => saveSetup(prefs());
  root.addEventListener("change", onChange);
  const onSettings = () => board.setOptions({ coords: S.settings.coords });
  document.addEventListener("settings", onSettings);

  showTime();
  showStart();
  live = { screen: "setup", root, start, resume: current && (() => ctx.resume(current)) };
  return () => {
    root.removeEventListener("click", onClick);
    root.removeEventListener("change", onChange);
    document.removeEventListener("settings", onSettings);
    board.destroy();
  };
}

// ── the game ──
class Game {
  constructor(ctx, state) {
    this.ctx = ctx;
    this.root = ctx.root;
    this.screen = "game";
    this.st = state;
    this.viewing = null;    // a ply number while looking back; null: the live position
    this.finishing = false; // a finish request is on its way
    this.over = null;       // { result, termination } once the game has ended
    this.savedId = null;    // the library id once the server has it
    this.saving = Promise.resolve();
    this.replay();
    this.draw();
    this.board = new Board(this.root.querySelector(".pl-board"), {
      orientation: this.st.options.autoFlip ? side(this.chess.turn()) : "white",
      dests: (sq) => [...new Set(this.chess.moves({ square: sq, verbose: true }).map((m) => m.to))],
      onMove: (from, to, promotion) => this.move(from, to, promotion),
      ...this.boardPrefs(),
    });
    this.list = new MoveList(this.root.querySelector(".pl-moves"), { onPick: (ply) => this.look(ply === this.sans.length ? null : ply) });
    this.wire();
    this.resetClocks();
    this.render(false);
    this.tick = this.tick.bind(this);
    if (this.st.timeControl) this.raf = requestAnimationFrame(this.tick);
    // a game saved after its last move but before the server took the result (a reload, a failed finish): end it now
    const end = ending(this.chess);
    if (end) this.finish(end);
  }

  boardPrefs() {
    return { coords: S.settings.coords, legalDots: S.settings.legalDots, promote: S.settings.autoQueen ? () => "q" : undefined };
  }

  // the chess.js game, the SANs, the FEN and last move after every ply, from the saved start and moves
  replay() {
    this.chess = new Chess(this.st.start || START);
    this.startTurn = this.chess.turn();
    const [, , , , , full] = this.chess.fen().split(" ");
    this.startPly = (Number(full) - 1) * 2 + (this.startTurn === "b" ? 1 : 0);
    this.fens = [this.chess.fen()];
    this.lasts = [null];
    this.sans = [];
    for (const uci of this.st.moves) {
      const m = this.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      this.fens.push(this.chess.fen());
      this.lasts.push([m.from, m.to]);
      this.sans.push(m.san);
    }
  }
  // who made move i (0-based)
  moverOf(i) { return i % 2 === 0 ? this.startTurn : other(this.startTurn); }

  draw() {
    const strip = (pos) => `
      <div class="pl-strip" data-pos="${pos}">
        <span class="pl-who"><span class="pl-king"></span><span class="pl-name"></span><span class="pl-turn label">To move</span></span>
        <span class="pl-clock num" role="timer" aria-live="off"></span>
      </div>`;
    this.root.innerHTML = `
      <section class="pl pl-game">
        <div class="pl-main">${strip("top")}<div class="pl-board"></div>${strip("bottom")}</div>
        <aside class="pl-side">
          <div class="pl-head">
            <p class="pl-status" role="status"></p>
            <button class="bk" type="button" data-act="flip" data-tip="${esc(withKey("Flip the board", "f"))}">Flip</button>
          </div>
          <div class="pl-result" hidden></div>
          <p class="row pl-ctrl">
            ${this.st.options.takebacks ? `<button class="bk" type="button" data-act="takeback" data-tip="${esc(withKey("Take back the last move", "u"))}">Takeback</button>` : ""}
            <button class="bk" type="button" data-act="hint" aria-disabled="true" data-soon="Hints" data-tip="${esc(withKey("Hints need the engine: coming soon", "h"))}">Hint</button>
            <button class="bk" type="button" data-act="draw" data-tip="${esc(withKey("Offer a draw", "d"))}">Draw</button>
            <button class="bk" type="button" data-act="resign" data-tip="${esc(withKey("Resign", "r"))}">Resign</button>
          </p>
          <div class="pl-moves"></div>
        </aside>
      </section>`;
    this.strips = {};
    for (const s of this.root.querySelectorAll(".pl-strip")) this.strips[s.dataset.pos] = s;
  }

  wire() {
    this.onClick = (e) => {
      const b = e.target.closest("[data-act]");
      if (!b || b.getAttribute("aria-disabled") === "true") return;
      ({
        takeback: () => this.takeback(), draw: () => this.offerDraw(), resign: () => this.resign(), flip: () => this.flip(),
        live: () => this.look(null), analyse: () => this.analyse(), rematch: () => this.rematch(), setup: () => this.newGame(),
        library: () => app.go("library"), retry: () => this.finish(this.over),
      })[b.dataset.act]?.();
    };
    this.root.addEventListener("click", this.onClick);
    // looking back: a press on the board returns to the game
    this.onBoardDown = () => { if (this.viewing !== null) this.look(null); };
    this.root.querySelector(".pl-board").addEventListener("pointerdown", this.onBoardDown, true);
    this.onSettings = () => this.board.setOptions(this.boardPrefs());
    document.addEventListener("settings", this.onSettings);
  }

  // ── clocks: time left per side as of `since`; only the side to move's runs, once the first move is made ──
  resetClocks() {
    const tc = this.st.timeControl;
    this.left = { w: tc?.base ?? 0, b: tc?.base ?? 0 };
    this.st.clocks.forEach((ms, i) => { this.left[this.moverOf(i)] = ms; });
    this.since = performance.now();
  }
  running() {
    return !!this.st.timeControl && this.st.moves.length > 0 && !this.over && !this.finishing;
  }
  timeLeft(c) {
    const t = this.left[c];
    return this.running() && c === this.chess.turn() ? t - (performance.now() - this.since) : t;
  }
  tick() {
    this.raf = requestAnimationFrame(this.tick);
    const turn = this.chess.turn();
    if (this.running() && this.timeLeft(turn) <= 0) {
      this.left[turn] = 0;
      this.finish(onTime(this.chess, turn));
    }
    this.paintClocks();
  }
  paintClocks() {
    for (const s of Object.values(this.strips)) {
      const c = s.dataset.c, ms = this.timeLeft(c), clock = s.querySelector(".pl-clock");
      const text = this.st.timeControl ? fmt(ms) : "";
      if (clock.textContent !== text) clock.textContent = text;
      s.classList.toggle("low", !!this.st.timeControl && ms < LOW && !this.over);
    }
  }

  // ── drawing the state ──
  render(animate = true) {
    const turn = this.chess.turn(), n = this.sans.length;
    const ply = this.viewing ?? n;
    // the board: the live position (movable by the side to move) or a look back (still)
    const playable = this.viewing === null && this.playing();
    this.board.setOptions({ interactive: playable, movable: playable ? side(turn) : null });
    const fen = this.fens[ply];
    this.board.set(fen, { lastMove: this.lasts[ply], check: checkSquare(ply === n ? this.chess : new Chess(fen)), animate });
    // strips: the side at the bottom of the board is the bottom strip
    const bottom = this.board.orientation === "white" ? "w" : "b";
    for (const [pos, c] of [["bottom", bottom], ["top", other(bottom)]]) {
      const s = this.strips[pos];
      s.dataset.c = c;
      s.querySelector(".pl-king").innerHTML = pieceSVG(c + "K");
      s.querySelector(".pl-name").textContent = c === "w" ? this.st.white : this.st.black;
      const toMove = !this.over && turn === c;
      s.classList.toggle("on", toMove);
      s.classList.toggle("ticking", toMove && this.running());
      s.querySelector(".pl-clock").setAttribute("aria-label", `${colourName(c)}'s clock`);
    }
    this.paintClocks();
    this.list.set(this.sans.map((san) => ({ san })), this.startPly);
    this.list.current(ply);
    this.renderStatus();
    const tb = this.root.querySelector('[data-act="takeback"]');
    if (tb) tb.disabled = !this.canTakeback();
    for (const a of ["draw", "resign"]) this.root.querySelector(`[data-act="${a}"]`).disabled = !this.playing();
  }

  renderStatus() {
    const s = this.root.querySelector(".pl-status");
    s.replaceChildren();
    if (this.viewing !== null) {
      const v = this.viewing;
      const where = v === 0 ? "the start position" : `${Math.ceil((this.startPly + v) / 2)}${(this.startPly + v) % 2 ? "." : "…"} ${this.sans[v - 1]}`;
      s.append(el("span", "label faint", "Looking back"), ` at ${where} `);
      const back = el("button", "bk", "Back to the game");
      back.type = "button";
      back.dataset.act = "live";
      back.dataset.tip = withKey("Back to the game", "End");
      s.appendChild(back);
      return;
    }
    if (this.over) { s.append(el("span", "label faint", "Final position")); return; }
    const turn = this.chess.turn();
    s.append(el("span", "label", `${colourName(turn)} to move`), ` · ${turn === "w" ? this.st.white : this.st.black}${this.chess.inCheck() ? ", in check" : ""}`);
  }

  // ── moves ──
  playing() { return !this.over && !this.finishing; }
  canTakeback() { return this.st.options.takebacks && this.playing() && this.st.moves.length > 0; }

  move(from, to, promotion) {
    if (!this.playing() || this.viewing !== null) return false;
    let m;
    try {
      m = this.chess.move({ from, to, promotion });
    } catch {
      return false;  // not legal: the board puts the piece back
    }
    const mover = m.color, now = performance.now();
    const tc = this.st.timeControl;
    if (tc) {
      // the first move of the game is free (the clocks weren't running); after that, time used plus the increment
      if (this.st.moves.length > 0) this.left[mover] = Math.max(0, this.left[mover] - (now - this.since)) + tc.inc;
      this.st.clocks.push(Math.round(this.left[mover]));
      this.since = now;
    }
    this.st.moves.push(m.from + m.to + (m.promotion || ""));
    this.fens.push(this.chess.fen());
    this.lasts.push([m.from, m.to]);
    this.sans.push(m.san);
    if (this.st.options.autoFlip) this.board.flip(side(this.chess.turn()));
    this.render();
    this.save();
    const end = ending(this.chess);
    if (end) this.finish(end);
  }

  takeback() {
    if (!this.canTakeback()) return;
    this.st.moves.pop();
    if (this.st.timeControl) this.st.clocks.pop();
    this.st.takebacks++;
    this.chess.undo();
    this.fens.pop();
    this.lasts.pop();
    this.sans.pop();
    this.resetClocks();  // the side to move again has the time it had before that move
    this.viewing = null;
    if (this.st.options.autoFlip) this.board.flip(side(this.chess.turn()));
    this.render();
    this.save();
  }

  // saves one at a time, in order, so a finish never races an older save (which would bring the game back)
  save() {
    const state = structuredClone(this.st);
    this.saving = this.saving.then(() => api("/api/play/current", { method: "PUT", body: state }).catch((err) => toast(err.message)));
    return this.saving;
  }

  flip() {
    this.board.flip();
    this.render(false);
  }

  // look(ply): show the position after that ply, still; null: back to the game
  look(ply) {
    if (ply !== null) ply = Math.max(0, Math.min(ply, this.sans.length));
    if (ply === this.sans.length) ply = null;
    if (ply === this.viewing) return;
    this.viewing = ply;
    this.render();
  }
  step(d) {
    this.look((this.viewing ?? this.sans.length) + d);
  }

  async offerDraw() {
    if (!this.playing()) return;
    if (await ask("Agree a draw?", "Both players agree to end the game as a draw. It goes into the library as ½–½.", "Draw")) {
      if (this.playing()) this.finish({ result: "1/2-1/2", termination: "agreement" });
    }
  }
  async resign() {
    if (!this.playing()) return;
    const c = this.chess.turn(), name = c === "w" ? this.st.white : this.st.black, winner = c === "w" ? this.st.black : this.st.white;
    if (await ask("Resign?", `${name} resigns with ${colourName(c)}, and ${winner} wins.`, "Resign")) {
      if (this.playing()) this.finish({ result: c === "w" ? "0-1" : "1-0", termination: "resignation" });
    }
  }

  // ── the end ──
  async finish(end) {
    if (this.finishing || this.savedId) return;
    // the clocks stop where they are
    const turn = this.chess.turn();
    if (this.running()) this.left[turn] = Math.max(0, this.timeLeft(turn));
    this.finishing = true;
    this.viewing = null;
    this.render();
    try {
      await this.saving;
      const { id } = await api("/api/play/finish", { method: "POST", body: { state: this.st, result: end.result, termination: end.termination } });
      if (this.dead) return;
      this.finishing = false;
      this.over = end;
      this.savedId = id;
      this.render();
      this.showResult();
    } catch (err) {
      if (this.dead) return;
      toast(err.message);
      this.finishing = false;
      this.since = performance.now();
      if (end.termination === "resignation" || end.termination === "agreement") {
        this.render();  // the game goes on
        return;
      }
      // the board says it's over, but the library doesn't have it yet: say so and offer to try again
      this.over = end;
      this.render();
      this.showResult(err.message);
    }
  }

  showResult(failed = "") {
    const box = this.root.querySelector(".pl-result");
    const w = resultWords(this.st, this.over);
    box.innerHTML = `
      <p class="label faint">Game over · <span class="num">${esc(w.score)}</span></p>
      <h2 class="pl-res-h">${esc(w.head)}</h2>
      <p class="pl-res-why">${esc(w.why)}</p>
      ${failed
        ? `<p class="pl-res-why bad"><span class="pl-glyph">×</span>Not saved yet: ${esc(failed)}</p>
           <p class="row"><button class="do" type="button" data-act="retry" data-tip="Save it to the library">Try again</button></p>`
        : `<p class="row pl-res-acts">
            <button class="do" type="button" data-act="analyse" data-tip="${esc(withKey("Analyse the game", "a"))}">Analyse</button>
            <button class="bk" type="button" data-act="rematch" data-tip="${esc(withKey("Same setup, colours swapped", "n"))}">Rematch</button>
            <button class="bk" type="button" data-act="setup" data-tip="${esc(withKey("Set up a new game", "g"))}">New game</button>
            <button class="bk" type="button" data-act="library" data-tip="${esc(withKey("Go to the library", "l"))}">Library</button>
          </p>`}`;
    box.hidden = false;
    this.root.querySelector(".pl-ctrl").hidden = true;
    box.querySelector(".do")?.focus({ preventScroll: true, focusVisible: false });
  }

  analyse() { if (this.savedId) app.go("analyse", this.savedId); }
  newGame() { this.ctx.setup(); }
  rematch() {
    const s = this.st;
    this.ctx.begin({
      white: s.black, black: s.white, opponent: s.opponent, start: s.start, timeControl: s.timeControl,
      options: { ...s.options }, moves: [], clocks: [], takebacks: 0, started: "",
    });
  }

  destroy() {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    this.root.removeEventListener("click", this.onClick);
    document.removeEventListener("settings", this.onSettings);
    this.list.destroy();
    this.board.destroy();
  }
}

export default {
  title: "Play",
  render(root, args) {
    // ctx: the view on screen; one screen at a time (setup or game), each with its own cleanup
    let undo = null;
    const ctx = {
      root, dead: false,
      show(make) {
        if (ctx.dead) return;
        undo?.();
        live = null;
        undo = make();
      },
      setup(opts) { ctx.show(() => setupScreen(ctx, opts)); },
      // the game lives at #/play: from #/play/fen/… go there (the view draws again and picks the game up)
      resume(state) {
        if (location.hash === "#/play") ctx.game(state);
        else app.go("play");
      },
      game(state) {
        ctx.show(() => {
          const g = new Game(ctx, state);
          live = g;
          return () => g.destroy();
        });
      },
      // a new game: saved on the server first, then played from what the server kept
      async begin(state) {
        try {
          const saved = await api("/api/play/current", { method: "PUT", body: state });
          ctx.resume(saved);
        } catch (err) {
          toast(err.message);
        }
      },
    };
    root.innerHTML = `<section class="pl"><p class="faint pad">Loading…</p></section>`;
    (async () => {
      let current = null;
      try {
        current = await api("/api/play/current");
      } catch (err) {
        if (!/No game in progress/.test(err.message)) toast(err.message);
      }
      if (args[0] === "fen") ctx.setup({ fen: args[1] || "", current });
      else if (current) ctx.game(current);
      else ctx.setup();
    })();
    return () => {
      ctx.dead = true;
      undo?.();
      live = null;
    };
  },
};
