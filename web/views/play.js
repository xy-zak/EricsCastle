// Play (#/play): a friend on this screen, or the bot (Stockfish at a chosen Elo). A setup sheet, then the game: the
// board, clocks, the move list and the controls; when it ends, a result card. The game in progress lives on the
// server (play/current.json), saved after every move, so a reload or a crash picks it up again. Against the bot, its
// moves come from POST /api/play/bot-move and go through the same path as yours; hints from POST /api/play/hint.
//
// #/play               resumes the game in progress, or a Lichess game going on (then the setup sheet)
// #/play/fen/<FEN>     the setup sheet with that start position chosen (the editor and Analyse link here)
// #/play/lichess/<id>  a live Lichess game on this board (views/playlive.js)
import { S, app, fairLocked, fairSentence, liveGame } from "../state.js";
import { api, esc, el, toast, ask, key, withKey } from "../ui.js";
import { ensureEngine } from "../engine.js";
import { Board, pieceSVG } from "../board/board.js";
import { MoveList } from "../analysis/movelist.js";
import { Chess } from "../vendor/chess.js";
import { START, startPly, checkSquare, pinned, replayLine } from "../position.js";
import { clockText, colourName } from "../words.js";
import { setupScreen } from "./playsetup.js";
import { liveScreen } from "./playlive.js";
import { LOW, other, side, stripHTML, material, paintCaps, statusButton, lookingBack, premoveDests, Premove } from "./playkit.js";
import { t, th } from "../i18n/i18n.js";

// the bot's feel comes from the server (/api/info): the wait before its move shows, and the share of its clock that
// wait is capped at (app.js has S.info before any view draws)
const botInfo = () => S.info.bot;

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

// A player called "You" (play.setup.you: what a bot game calls you unless you type a name, or typed as a name) is a
// person, not a name, so the sentences about them have their own words: "You win", not "You wins".
const isYou = (name) => String(name ?? "").trim().toLowerCase() === t("play.setup.you").toLowerCase();

// The result in words: a headline and a sentence, from the names.
function resultWords(st, { result, termination }) {
  const win = result === "1-0" ? "w" : result === "0-1" ? "b" : null;
  const name = (c) => (c === "w" ? st.white : st.black);
  const you = (c) => isYou(name(c));
  const head = !win ? t("play.result.draw") : you(win) ? t("play.result.winsYou") : t("play.result.wins", { name: name(win) });
  const loser = win && other(win);
  const by = (c) => ({ name: name(c), colour: colourName(c) });
  const why = {
    checkmate: () => (you(win) ? t("play.end.checkmateYou", by(win)) : t("play.end.checkmate", by(win))),
    resignation: () => (you(loser) ? t("play.end.resignationYou", by(loser)) : t("play.end.resignation", by(loser))),
    time: () => (!win ? t("play.end.timeBare") : you(loser) ? t("play.end.timeYou", by(loser)) : t("play.end.time", by(loser))),
    stalemate: () => t("play.end.stalemate"),
    repetition: () => t("play.end.repetition"),
    insufficient: () => t("play.end.insufficient"),
    fifty: () => t("play.end.fifty"),
    agreement: () => t("play.end.agreement"),
  }[termination]?.();
  return { head, why, score: result.replace("1/2", "½").replace("1/2", "½") };
}

// ── keys: registered once; they act on the screen showing now (live) ──
let live = null;  // { screen: "setup" | "game", … the screen's actions }
const P = { group: t("app.view.play"), view: "play" };
const inGame = () => live?.screen === "game";
const inSetup = () => live?.screen === "setup";
const vsBot = () => inSetup() && live.bot();
key({ ...P, keys: ["s"], label: t("play.setup.goTip"), when: inSetup, run: () => live.start() });
key({ ...P, keys: ["o"], label: t("play.key.opponent"), when: inSetup, run: () => live.pick("opponent") });
key({ ...P, keys: ["e"], label: t("play.key.elo"), when: vsBot, run: () => live.focusElo() });
key({ ...P, keys: ["["], label: t("play.key.stopDown"), when: vsBot, run: () => live.stepStop(-1) });
key({ ...P, keys: ["]"], label: t("play.key.stopUp"), when: vsBot, run: () => live.stepStop(1) });
key({ ...P, keys: ["y"], label: t("play.key.colour"), when: vsBot, run: () => live.pick("colour") });
key({ ...P, keys: ["k"], label: t("play.key.time"), when: inSetup, run: () => live.pick("time") });
key({ ...P, keys: ["p"], label: t("play.key.start"), when: inSetup, run: () => live.pick("start") });
key({ ...P, keys: ["u"], label: t("play.key.takebacks"), when: inSetup, run: () => live.toggle("#pl-takebacks") });
key({ ...P, keys: ["h"], label: t("play.key.hints"), when: vsBot, run: () => live.toggle("#pl-hints") });
key({ ...P, keys: ["f"], label: t("play.key.autoFlip"), when: () => inSetup() && !live.bot(), run: () => live.toggle("#pl-autoflip") });
key({ ...P, keys: ["c"], label: t("play.key.resume"), when: () => !!live?.resume, run: () => live.resume() });
key({ ...P, keys: ["u"], label: t("play.key.takeback"), when: () => inGame() && live.canTakeback(), run: () => live.takeback() });
key({ ...P, keys: ["h"], label: t("play.hintTip"), when: () => inGame() && !live.lichess && live.canHint(), run: () => live.hint() });
key({ ...P, keys: ["b"], label: t("play.key.askBot"), when: () => inGame() && !live.lichess && !!live.botError, run: () => live.askBot() });
key({ ...P, keys: ["d"], label: t("play.drawTip"), when: () => inGame() && live.playing(), run: () => live.offerDraw() });
key({ ...P, keys: ["r"], label: t("play.resign"), when: () => inGame() && live.playing(), run: () => live.resign() });
key({ ...P, keys: ["f"], label: t("play.flipBoard"), when: inGame, run: () => live.flip() });
key({ ...P, keys: ["ArrowLeft"], label: t("play.key.before"), when: inGame, run: () => live.step(-1) });
key({ ...P, keys: ["ArrowRight"], label: t("play.key.after"), when: inGame, run: () => live.step(1) });
key({ ...P, keys: ["Home"], label: t("play.key.startPos"), when: inGame, run: () => live.look(0) });
key({ ...P, keys: ["End"], label: t("play.status.back"), when: inGame, run: () => live.look(null) });
key({ ...P, keys: ["a"], label: t("play.key.analyse"), when: () => inGame() && !!live.savedId, run: () => live.analyse() });
key({ ...P, keys: ["n"], label: t("play.key.rematch"), when: () => inGame() && !live.lichess && !!live.savedId, run: () => live.rematch() });
key({ ...P, keys: ["n"], label: t("play.key.rematchLive"), when: () => inGame() && !!live.lichess && !!live.canRematch?.(), run: () => live.rematch() });
key({ ...P, keys: ["r"], label: t("play.lichess.routeKey"), when: () => inSetup() && live.lichess(), run: () => live.pick("route") });
key({ ...P, keys: ["l"], label: t("play.lichess.levelKey"), when: () => inSetup() && live.lichessAi(), run: () => live.pick("level") });
key({ ...P, keys: ["x"], label: t("play.lichess.copyKey"), when: () => inSetup() && !!live.link?.(), run: () => live.copyLink() });
key({ ...P, keys: ["g"], label: t("play.result.newGameTip"), when: () => inGame() && !!live.savedId, run: () => live.newGame() });
key({ ...P, keys: ["l"], label: t("play.result.libraryTip"), when: () => inGame() && !!live.savedId, run: () => app.go("library") });
key({ ...P, keys: ["w"], label: t("play.result.tryAgainTip"), when: () => inGame() && !live.lichess && !!live?.over && !live.savedId && !live.finishing, run: () => live.finish(live.over) });

// ── the game ──
class Game {
  constructor(ctx, state) {
    this.ctx = ctx;
    this.root = ctx.root;
    this.screen = "game";
    this.st = state;
    this.bot = state.opponent === "bot" ? state.bot : null;  // { elo, side } against the bot
    this.you = this.bot ? (this.bot.side === "white" ? "b" : "w") : null;  // your colour against the bot
    this.viewing = null;    // a ply number while looking back; null: the live position
    this.finishing = false; // a finish request is on its way
    this.over = null;       // { result, termination } once the game has ended
    this.savedId = null;    // the library id once the server has it
    this.saving = Promise.resolve();
    this.botReq = null;     // the bot's move on its way: { ac, timer }
    this.botWaiting = false; // the bot's move waits for a Lichess game in progress to end
    this.botError = "";     // why the bot couldn't move (with a Retry)
    this.hintReq = null;    // a hint on its way: { ac }
    this.shownHint = null;  // { ply, from, to, san }: the hint on the board for that position
    this.replay();
    this.draw();
    this.board = new Board(this.root.querySelector(".pl-board"), {
      orientation: this.bot ? side(this.you) : this.st.options.autoFlip ? side(this.chess.turn()) : "white",
      dests: (sq) => this.dests(sq),
      pinned: (sq) => !this.premoving() && pinned(this.chess, sq),  // a premove may move a pinned piece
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
    else if (this.botTurn()) this.askBot();  // resumed on the bot's move: ask it again
  }

  boardPrefs() {
    return { coords: S.settings.coords, legalDots: S.settings.legalDots, promote: S.settings.autoQueen ? () => "q" : undefined };
  }

  // the chess.js game, the SANs, the FEN and last move after every ply, from the saved start and moves
  replay() {
    this.chess = new Chess(this.st.start || START);
    this.startTurn = this.chess.turn();
    this.startPly = startPly(this.chess.fen());
    const start = this.chess.fen();
    const moves = replayLine(this.chess, this.st.moves);
    if (moves.length !== this.st.moves.length) throw new Error(t("play.unplayable"));  // a hand-edited or older saved game: the setup sheet is the way out
    this.fens = [start, ...moves.map((m) => m.fen)];
    this.lasts = [null, ...moves.map((m) => [m.from, m.to])];
    this.sans = moves.map((m) => m.san);
    this.caught = moves.map((m) => m.captured);  // the piece type each move took ("": none), for the strips' captures
  }
  // who made move i (0-based)
  moverOf(i) { return i % 2 === 0 ? this.startTurn : other(this.startTurn); }
  nameOf(c) { return c === "w" ? this.st.white : this.st.black; }

  draw() {
    const o = this.st.options;
    this.root.innerHTML = `
      <section class="pl pl-game">
        <div class="pl-main">${stripHTML("top")}<div class="pl-board"></div>${stripHTML("bottom")}</div>
        <aside class="pl-side">
          <div class="pl-head">
            <p class="pl-status" role="status"></p>
            <button class="bk" type="button" data-act="flip" data-tip="${esc(withKey(t("play.flipBoard"), "f"))}">${th("play.flip")}</button>
          </div>
          <div class="pl-result" hidden></div>
          <p class="row pl-ctrl">
            ${o.takebacks ? `<button class="do" type="button" data-act="takeback" data-tip="${esc(withKey(t(this.bot ? "play.takebackTipBot" : "play.takebackTip"), "u"))}">${th("play.takeback")}</button>` : ""}
            ${this.bot && o.hints ? `<button class="bk" type="button" data-act="hint" data-tip="${esc(withKey(t("play.hintTip"), "h"))}">${th("play.hint")}</button>` : ""}
            <button class="do" type="button" data-act="draw" data-tip="${esc(withKey(t(this.bot ? "play.drawTipBot" : "play.drawTip"), "d"))}">${th("play.draw")}</button>
            <button class="do stop" type="button" data-act="resign" data-tip="${esc(withKey(t("play.resign"), "r"))}">${th("play.resign")}</button>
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
        takeback: () => this.takeback(), hint: () => this.hint(), draw: () => this.offerDraw(), resign: () => this.resign(),
        flip: () => this.flip(), live: () => this.look(null), analyse: () => this.analyse(), rematch: () => this.rematch(),
        setup: () => this.newGame(), library: () => app.go("library"), retry: () => this.finish(this.over), bot: () => this.askBot(),
      })[b.dataset.act]?.();
    };
    this.root.addEventListener("click", this.onClick);
    // looking back: a press on the board returns to the game
    this.onBoardDown = () => { if (this.viewing !== null) this.look(null); };
    this.boardHost = this.root.querySelector(".pl-board");
    this.boardHost.addEventListener("pointerdown", this.onBoardDown, true);
    // against the bot, a move made while it thinks is a premove, played as soon as its move comes
    this.premove = this.bot ? new Premove(this.board, this.boardHost) : null;
    this.onSettings = () => this.board.setOptions(this.boardPrefs());
    document.addEventListener("settings", this.onSettings);
    // the fair-play lock: a bot move in flight stops, the hint's button changes, and a waiting bot goes on when it lifts
    this.onFairplay = () => {
      if (this.dead) return;
      if (fairLocked() && this.botReq) {
        this.cancelBot();
        if (this.botTurn()) this.botWaiting = true;
      }
      this.renderControls();
      if (this.botWaiting && !fairLocked() && this.botTurn()) this.askBot();
      else this.renderStatus();
    };
    document.addEventListener("fairplay", this.onFairplay);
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
      const text = this.st.timeControl ? clockText(ms) : "";
      if (clock.textContent !== text) clock.textContent = text;
      s.classList.toggle("low", !!this.st.timeControl && ms < LOW && !this.over);
    }
  }

  // ── drawing the state ──
  render(animate = true) {
    const turn = this.chess.turn(), n = this.sans.length;
    const ply = this.viewing ?? n;
    // the board: the live position (movable by the side to move; against the bot, by you, a premove on its move) or a
    // look back
    const playable = this.viewing === null && this.playing();
    this.board.setOptions({ interactive: playable, movable: playable ? side(this.you || turn) : null });
    const fen = this.fens[ply];
    this.board.set(fen, { lastMove: this.lasts[ply], check: checkSquare(ply === n ? this.chess : new Chess(fen)), animate });
    this.renderHint();
    this.premove?.draw();
    // strips: the side at the bottom of the board is the bottom strip
    const bottom = this.board.orientation === "white" ? "w" : "b";
    const mat = material(this.caught, this.startTurn, fen, ply);  // what each side has taken by the position on show
    for (const [pos, c] of [["bottom", bottom], ["top", other(bottom)]]) {
      const s = this.strips[pos];
      s.dataset.c = c;
      paintCaps(s, mat[c]);
      s.querySelector(".pl-king").innerHTML = pieceSVG(c + "K");
      s.querySelector(".pl-name").textContent = this.nameOf(c);
      const toMove = !this.over && turn === c;
      s.classList.toggle("on", toMove);
      s.classList.toggle("ticking", toMove && this.running());
      s.querySelector(".pl-clock").setAttribute("aria-label", t("play.clock", { colour: colourName(c) }));
    }
    this.paintClocks();
    this.list.set(this.sans.map((san) => ({ san })), this.startPly);
    this.list.current(ply);
    this.renderStatus();
    this.renderControls();
  }
  renderControls() {
    const tb = this.root.querySelector('[data-act="takeback"]');
    if (tb) tb.disabled = !this.canTakeback();
    const hint = this.root.querySelector('[data-act="hint"]');
    if (hint) {
      const locked = fairLocked();
      hint.disabled = locked || !this.canHint();
      hint.dataset.tip = locked ? fairSentence() : withKey(t("play.hintTip"), "h");
    }
    for (const a of ["draw", "resign"]) this.root.querySelector(`[data-act="${a}"]`).disabled = !this.playing();
  }

  renderStatus() {
    const s = this.root.querySelector(".pl-status");
    s.replaceChildren();
    s.classList.remove("bad");
    if (this.viewing !== null) return lookingBack(s, this.viewing, this.startPly, this.sans);
    if (this.over) { s.append(el("span", "label faint", t("play.status.final"))); return; }
    const turn = this.chess.turn();
    if (this.botError) {
      // the bot couldn't move: say why, and offer to ask again (the game is never stuck)
      s.classList.add("bad");
      s.append(el("span", "pl-glyph", "×"), t("play.status.botFailed", { name: this.nameOf(turn), error: this.botError }) + " ", statusButton(t("play.status.retry"), "bot", { tip: withKey(t("play.status.retryTip"), "b") }));
      return;
    }
    const name = this.nameOf(turn);
    s.append(el("span", "label", t("play.status.toMove", { colour: colourName(turn) })), " · " + (!this.chess.inCheck() ? name : isYou(name) ? t("play.status.inCheckYou") : t("play.status.inCheck", { name })));
    if (this.botReq) s.append(el("span", "pl-think", t("play.status.thinking")));
    if (this.botWaiting) s.append(el("span", "pl-think", t("play.status.botWaiting")));
    if (this.hintReq) s.append(el("span", "pl-think", t("play.status.findingHint")));
    if (this.shownHint?.ply === this.sans.length) s.append(el("span", "pl-hint label", t("play.hint")), el("span", "num", this.shownHint.san));
  }

  // ── moves ──
  playing() { return !this.over && !this.finishing; }
  // against the bot: it's the bot's move in a game still going
  botTurn() { return !!this.bot && this.playing() && this.chess.turn() !== this.you; }
  // how many plies a takeback undoes: one against a friend; against the bot, back to your move (your move and the
  // bot's reply, or only yours while it thinks). 0: nothing of yours to take back.
  takebackPlies() {
    const n = this.st.moves.length;
    if (!this.bot) return n > 0 ? 1 : 0;
    const k = this.chess.turn() === this.you ? 2 : 1;
    return n >= k ? k : 0;
  }
  canTakeback() { return this.st.options.takebacks && this.playing() && this.takebackPlies() > 0; }
  canHint() {
    return !!this.bot && this.st.options.hints && this.playing() && this.viewing === null && this.chess.turn() === this.you &&
      !this.hintReq && this.shownHint?.ply !== this.sans.length;
  }

  // against the bot, on its move: a move of yours is a premove
  premoving() { return !!this.bot && this.chess.turn() !== this.you; }
  // where a picked piece may go: its legal moves; on the bot's move, its premoves (legal or not: that's for later)
  dests(sq) {
    if (this.premoving()) return premoveDests(this.chess, sq, this.you);
    return [...new Set(this.chess.moves({ square: sq, verbose: true }).map((m) => m.to))];
  }

  // a move made on the board (against the bot, on its move: a premove)
  move(from, to, promotion) {
    if (!this.playing() || this.viewing !== null) return false;
    if (this.premoving()) {
      this.premove.pick(this.chess, from, to, this.you, promotion);
      return false;  // the board takes its piece back: a premove is a highlight, not a move
    }
    let m;
    try {
      m = this.chess.move({ from, to, promotion });
    } catch {
      return false;  // not legal: the board puts the piece back
    }
    this.played(m);
  }

  // after any move, yours or the bot's: the clocks, the lists, the save, the end; then the bot's turn
  played(m) {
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
    this.caught.push(m.captured || "");
    this.cancelHint();
    if (this.st.options.autoFlip) this.board.flip(side(this.chess.turn()));
    this.render();
    this.save();
    const end = ending(this.chess);
    if (end) this.finish(end);
    else if (this.botTurn()) this.askBot();
    else this.playPremove();
  }

  // after the bot's move: your premove, if it is legal now (dropped quietly if not, or if you're looking back)
  playPremove() {
    if (!this.premove?.move) return;
    const uci = this.viewing === null && this.playing() ? this.premove.take(this.chess) : (this.premove.clear(), "");
    if (uci) this.move(uci.slice(0, 2), uci.slice(2, 4), uci[4]);
  }

  // ── the bot: asked after your move (and on a resume at its move). Its clock runs while it thinks; its move shows
  //    no sooner than the server's wait after yours. A takeback, a resignation, the end or leaving aborts the request. ──
  async askBot(retried = false) {
    this.cancelBot();
    this.botError = "";
    this.botWaiting = false;
    if (!this.botTurn()) return this.render(false);
    const req = { ac: new AbortController(), timer: 0 };
    this.botReq = req;
    this.renderStatus();
    const t0 = performance.now(), tc = this.st.timeControl;
    const waitFor = botInfo();
    let wait = waitFor.waitMin + Math.random() * (waitFor.waitMax - waitFor.waitMin);
    // the wait runs on the bot's clock: short of time, it waits no longer than the server lets it think
    if (tc) wait = Math.min(wait, Math.max(0, this.timeLeft(this.chess.turn())) / waitFor.clockShare);
    const body = { start: this.st.start, moves: [...this.st.moves], elo: this.bot.elo };
    if (tc) Object.assign(body, { wtime: Math.round(Math.max(0, this.timeLeft("w"))), btime: Math.round(Math.max(0, this.timeLeft("b"))), winc: tc.inc, binc: tc.inc });
    let res;
    try {
      res = await api("/api/play/bot-move", { method: "POST", body, signal: req.ac.signal });
      const rest = wait - (performance.now() - t0);
      if (rest > 0) await new Promise((done) => { req.done = done; req.timer = setTimeout(done, rest); });
    } catch (err) {
      if (this.botReq !== req || this.dead) return;  // taken back, resigned, over or left: nobody wants the answer
      this.botReq = null;
      if (err.status === 403 && fairLocked()) {
        // a Lichess game in progress: the bot waits, and is asked again when it ends (onFairplay)
        this.botWaiting = true;
        this.renderStatus();
        return;
      }
      if (err.status === 409 && !retried) {
        // no engine to ask (not installed, installing, broken): offer it, then ask again
        this.renderStatus();
        const ok = await ensureEngine("bot");
        if (this.dead || this.botReq || !this.botTurn()) return;
        if (ok) return this.askBot(true);
      }
      this.botError = err.message;
      toast(err.message);
      this.render(false);
      return;
    }
    if (this.botReq !== req || this.dead) return;
    this.botReq = null;
    if (!this.botTurn()) return this.renderStatus();
    let m;
    try {
      m = this.chess.move({ from: res.uci.slice(0, 2), to: res.uci.slice(2, 4), promotion: res.uci[4] });
    } catch {
      this.botError = t("play.status.botIllegal", { uci: res.uci });
      return this.render(false);
    }
    this.played(m);
  }
  cancelBot() {
    if (!this.botReq) return;
    this.botReq.ac.abort();
    clearTimeout(this.botReq.timer);
    this.botReq.done?.();  // the delay's promise settles even when its timer is cleared
    this.botReq = null;
  }

  // ── a hint: the engine's best move for you, as a blue arrow until the next move; counted in hints ──
  async hint() {
    if (fairLocked()) return toast(fairSentence()); // no hint while a Lichess game is in progress
    if (!this.canHint()) return;
    const req = { ac: new AbortController() }, ply = this.sans.length;
    this.hintReq = req;
    this.renderStatus();
    this.renderControls();
    let res;
    try {
      res = await api("/api/play/hint", { method: "POST", body: { start: this.st.start, moves: [...this.st.moves] }, signal: req.ac.signal });
    } catch (err) {
      if (this.hintReq !== req || this.dead) return;
      this.hintReq = null;
      this.renderStatus();
      this.renderControls();
      // no engine (missing, installing or broken): offer it, then ask again
      if (err.status === 409) {
        if (await ensureEngine("hints") && !this.dead) this.hint();
        return;
      }
      toast(err.message);
      return;
    }
    if (this.hintReq !== req || this.dead) return;
    this.hintReq = null;
    if (ply !== this.sans.length || !this.playing()) return this.render(false);
    this.shownHint = { ply, from: res.uci.slice(0, 2), to: res.uci.slice(2, 4), san: res.san };
    this.st.hints = (this.st.hints || 0) + 1;
    this.save();
    this.renderHint();
    this.renderStatus();
    this.renderControls();
  }
  cancelHint() {
    if (this.hintReq) { this.hintReq.ac.abort(); this.hintReq = null; }
  }
  // the hint's arrow shows on the live position it was for, and nowhere else
  renderHint() {
    const h = this.shownHint;
    const on = h && h.ply === this.sans.length && this.viewing === null && this.playing();
    const key = on ? h.from + h.to : "";
    if (key === this.arrowKey) return;
    this.arrowKey = key;
    this.board.arrows(on ? [{ from: h.from, to: h.to, colour: "blue", wave: true }] : []);
  }

  takeback() {
    if (!this.canTakeback()) return;
    const k = this.takebackPlies();
    this.cancelBot();
    this.cancelHint();
    this.premove?.clear();
    for (let i = 0; i < k; i++) {
      this.st.moves.pop();
      if (this.st.timeControl) this.st.clocks.pop();
      this.chess.undo();
      this.fens.pop();
      this.lasts.pop();
      this.sans.pop();
      this.caught.pop();
    }
    this.st.takebacks++;  // one takeback, however many plies it undid
    this.botError = "";
    this.shownHint = null;  // a hint was for a position that's gone (the same ply can come again by other moves)
    this.resetClocks();  // the side to move again has the time it had before that move
    this.viewing = null;
    if (this.st.options.autoFlip) this.board.flip(side(this.chess.turn()));
    this.render();
    this.save();
    if (this.botTurn()) this.askBot();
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
    // the bot doesn't take draws: it plays every game out (a mate, a stalemate or a draw on the board still ends it)
    if (this.bot) return toast(t("play.declines", { name: this.nameOf(other(this.you)) }));
    if (await ask(t("play.drawAsk"), t("play.drawAskText"), t("play.drawYes"))) {
      if (this.playing()) this.finish({ result: "1/2-1/2", termination: "agreement" });
    }
  }
  async resign() {
    if (!this.playing()) return;
    // against a friend the side to move resigns; against the bot, you do, whoever's move it is
    const c = this.you || this.chess.turn(), name = this.nameOf(c), winner = this.nameOf(other(c));
    const args = { name, colour: colourName(c), winner };
    const text = isYou(name) ? t("play.resignAskTextYou", args) : isYou(winner) ? t("play.resignAskTextYouWin", args) : t("play.resignAskText", args);
    if (await ask(t("play.resignAsk"), text, t("play.resign"), "do stop")) {
      if (this.playing()) this.finish({ result: c === "w" ? "0-1" : "1-0", termination: "resignation" });
    }
  }

  // ── the end ──
  async finish(end) {
    if (this.finishing || this.savedId) return;
    this.premove?.clear();
    this.cancelBot();
    this.cancelHint();
    this.botError = "";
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
        if (this.botTurn()) this.askBot();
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
      <p class="label faint">${th("play.result.over")} · <span class="num">${esc(w.score)}</span></p>
      <h2 class="pl-res-h">${esc(w.head)}</h2>
      <p class="pl-res-why">${esc(w.why)}</p>
      ${failed
        ? `<p class="pl-res-why bad"><span class="pl-glyph">×</span>${th("play.result.notSaved", { error: failed })}</p>
           <p class="row"><button class="do" type="button" data-act="retry" data-tip="${esc(withKey(t("play.result.tryAgainTip"), "w"))}">${th("play.result.tryAgain")}</button></p>`
        : `<p class="row pl-res-acts">
            <button class="do go" type="button" data-act="analyse" data-tip="${esc(withKey(t("play.result.analyseTip"), "a"))}">${th("play.analyse")}</button>
            <button class="do go" type="button" data-act="rematch" data-tip="${esc(withKey(t("play.result.rematchTip"), "n"))}">${th("play.result.rematch")}</button>
            <button class="do go" type="button" data-act="setup" data-tip="${esc(withKey(t("play.result.newGameTip"), "g"))}">${th("play.result.newGame")}</button>
            <button class="bk" type="button" data-act="library" data-tip="${esc(withKey(t("play.result.libraryTip"), "l"))}">${th("app.view.library")}</button>
          </p>`}`;
    box.hidden = false;
    this.root.querySelector(".pl-ctrl").hidden = true;
    box.querySelector(".do")?.focus({ preventScroll: true, focusVisible: false });
  }

  analyse() { if (this.savedId) app.go("analyse", this.savedId); }
  newGame() { this.ctx.setup(); }
  // the same setup with the colours swapped: against the bot, the same bot on the other side
  rematch() {
    const s = this.st;
    this.ctx.begin({
      white: s.black, black: s.white, opponent: s.opponent, start: s.start, timeControl: s.timeControl,
      bot: s.bot ? { elo: s.bot.elo, side: s.bot.side === "white" ? "black" : "white" } : null,
      options: { ...s.options }, moves: [], clocks: [], takebacks: 0, hints: 0, started: "",
    });
  }

  destroy() {
    this.dead = true;
    this.cancelBot();
    this.cancelHint();
    cancelAnimationFrame(this.raf);
    this.root.removeEventListener("click", this.onClick);
    this.boardHost.removeEventListener("pointerdown", this.onBoardDown, true);
    document.removeEventListener("settings", this.onSettings);
    document.removeEventListener("fairplay", this.onFairplay);
    this.premove?.destroy();
    this.list.destroy();
    this.board.destroy();
  }
}

export default {
  title: t("app.view.play"),
  render(root, args) {
    // ctx: the view on screen; one screen at a time (setup, game or live game), each with its own cleanup
    // make() returns the screen: { screen: "setup" | "game", destroy(), … what its keys call }
    let shown = null;
    const ctx = {
      root, dead: false,
      show(make) {
        if (ctx.dead) return;
        shown?.destroy();
        live = shown = null;
        live = shown = make();
      },
      setup(opts) { ctx.show(() => setupScreen(ctx, opts)); },
      // the game lives at #/play: from #/play/fen/… go there (the view draws again and picks the game up)
      resume(state) {
        if (ctx.dead) return;
        if (location.hash === "#/play") ctx.game(state);
        else app.go("play");
      },
      game(state) { ctx.show(() => new Game(ctx, state)); },
      live(id) { ctx.show(() => liveScreen(ctx, id)); },
      // a new game: saved on the server first, then played from what the server kept
      async begin(state) {
        try {
          const saved = await api("/api/play/current", { method: "PUT", body: state });
          ctx.resume(saved);
        } catch (err) {
          if (!ctx.dead) toast(err.message);
        }
      },
    };
    // a live game that starts while the setup sheet is on show takes the sheet's place; a local game on screen is
    // left alone (the toast is enough there)
    const onLgame = () => {
      if (ctx.dead || location.hash !== "#/play" || shown?.screen !== "setup") return;
      const g = liveGame();
      if (!g) return;
      app.setArgs(["lichess", g.id], { replace: true });
      ctx.live(g.id);
    };
    document.addEventListener("lgame", onLgame);
    root.innerHTML = `<section class="pl"><p class="faint pad">${th("play.loading")}</p></section>`;
    (async () => {
      let current = null;  // null (204) when no game is in progress
      try {
        current = await api("/api/play/current");
      } catch (err) {
        if (!ctx.dead) toast(err.message);
      }
      if (ctx.dead) return;
      if (args[0] === "lichess" && args[1]) ctx.live(args[1]);
      else if (args[0] === "fen") ctx.setup({ fen: args.slice(1).join("/"), current });  // a typed FEN may keep its slashes
      else if (liveGame()) {
        // a Lichess game in progress wins over the local one, which stays saved for after it
        app.setArgs(["lichess", liveGame().id], { replace: true });
        ctx.live(liveGame().id);
      } else if (current) ctx.game(current);
      else ctx.setup();
    })().catch((err) => {
      if (ctx.dead) return;
      toast(err.message);
      ctx.setup();  // a saved game that can't be replayed: the setup sheet is the way out
    });
    return () => {
      ctx.dead = true;
      document.removeEventListener("lgame", onLgame);
      shown?.destroy();
      live = shown = null;
    };
  },
};
