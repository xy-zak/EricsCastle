// Analyse: one game, move by move (#/analyse/<id>, or #/analyse/<id>/<ply> at a move), or a free board (#/analyse, #/analyse/fen/<FEN>). The board
// steps through the mainline; a move made on it starts a variation in memory, shown faint under the move it replaces.
// The live engine (e, remembered) analyses whatever is on the board: the eval bar beside it, the top three lines in
// the Engine tab (a move in a line previews that position), the best move as a green arrow and the second as a faint
// one. The Lichess explorer (M5) is a dashed placeholder until then.
//
// Analyse remembers what it shows (the game and its ply, or the free board's moves, and the variation explored):
// leaving it and coming back to #/analyse (its tab, its key) shows the same again, also after a reload. [ New
// analysis ] (z), in the top bar's middle, forgets it all: the free board at the start position. Explore other games
// from this position (w) opens the Explorer's Other games on the board's position.
//
// Game analysis (M4, a game only) is one section under the board. Its head has the depth (Quick / Standard /
// Extensive, q: the analysisPreset setting itself) and [ Analyse game ] (a), which queues the game on the server's
// analysis queue; its progress comes over the socket, also when another window or the library started it, and a
// finished analysis is loaded in place (the cursor, the variation and a preview stay). Analysed, every move has its
// label (the move list's marks and the board's badge), the eval graph shows the game (hovering previews a position, a
// click jumps), the summary under it sums each side up (accuracy, accuracy per phase, an estimated performance, label
// counts), and on a slip (an inaccuracy, mistake, miss or blunder) the better move is an arrow in the label's colour,
// wavy like every engine arrow, with "Best was Nf3 (+1.20)." and its line under the move list (h, or a click,
// previews it). n / p go to the next and previous slip, v changes the graph's axis, d downloads and c copies the
// annotated PGN.
import { S, app, ANALYSE_PLACE } from "../state.js";
import { api, esc, motion, toast, ask, key, withKey } from "../ui.js";
import { Chess } from "../vendor/chess.js";
import { Board, pieceSVG } from "../board/board.js";
import { MoveList } from "../analysis/movelist.js";
import { EvalBar, winPct, evalScore } from "../analysis/evalbar.js";
import { EnginePanel, numbered, scoreText } from "../analysis/enginepanel.js";
import { EvalGraph } from "../analysis/evalgraph.js";
import { LABELS, label as labelOf, labelMark } from "../analysis/labels.js";
import { socket } from "../socket.js";
import { engine, onEngine, ensureEngine } from "../engine.js";
import { START, fullFen, startPly, checkSquare, pinned, checkPosition } from "../position.js";
import { longDate, resultText, tcText, clockText, colourName } from "../words.js";
import { syncedToast } from "../accounts.js";
import { t, th, has, num } from "../i18n/i18n.js";

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const NAMED_PLIES = 40;  // the openings list's longest line is 36 plies: past this nothing has a name
const DEBOUNCE = 120;    // ms on a position before the live engine is asked about it, so stepping fast asks once
const REPLACED = t("analyse.eng.replaced");

const SLIPS = ["inaccuracy", "mistake", "miss", "blunder"];  // what n / p visit, and what gets the better move
const PRESETS = ["quick", "standard", "deep"];  // the depth switch, in order (deep is said "Extensive")
const SITES = ["lichess", "chesscom"];          // a game's source the Explorer can search; any other is "-"

// what this browser remembers for Analyse: the engine on or off (off the very first time), the tab on show and the
// eval graph's axis
const ENGINE_ON = "ericscastle.analyse.engine", TAB = "ericscastle.analyse.tab", AXIS = "ericscastle.analyse.axis";
const remembered = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const remember = (k, v) => { try { localStorage.setItem(k, v); } catch { /* not remembered; nothing depends on it */ } };

// ── what Analyse shows, kept while another view is shown (here) and through a reload (this tab's sessionStorage):
//    { kind: "game", id, ply, vr, vi, orientation } or { kind: "free", start, main: [uci], ply, vr, vi, orientation },
//    vr = { at, moves: [uci] } | null. Moves are kept as UCI and played again on the way back. ──
const PLACE = ANALYSE_PLACE;  // state.js, so the Library can mark the game open here
let kept = (() => { try { return JSON.parse(sessionStorage.getItem(PLACE)) || null; } catch { return null; } })();
function keep(k) {
  kept = k;
  try {
    if (k) sessionStorage.setItem(PLACE, JSON.stringify(k));
    else sessionStorage.removeItem(PLACE);
  } catch { /* kept for this page only */ }
}
// the address the page was loaded with: only then does an address that names the place kept (its game, its free
// board's start) come back to it, as a reload. Arriving there from elsewhere (the library) opens it afresh.
const BOOT = location.hash;
let booted = false;

let view = null;  // the analysis on screen, for the keys (registered once, below)

export default {
  title: t("app.view.analyse"),
  render(root, args) {
    const reloaded = !booted && location.hash === BOOT;
    booted = true;
    open(root, args, reloaded);
    return () => {
      view?.destroy();
      view = null;
    };
  },
};

// open(): the analysis for the address; #/analyse alone is the place kept (else the free board at the start)
function open(root, args, reloaded) {
  root.innerHTML = `<section class="pad an-wait"><p class="lede faint">${th("analyse.opening")}</p></section>`;
  const a = new Analysis(root);
  view = a;
  const k = kept;
  if (!args.length) {
    if (k?.kind === "game") a.loadGame(k.id, k, true);
    else a.free(k?.kind === "free" ? k.start : "", k?.kind === "free" ? k : null);
  } else if (args[0] === "fen") {
    const fen = args.slice(1).join("/");  // a FEN typed into the address may keep its slashes
    a.free(fen, reloaded && k?.kind === "free" && fen && k.start === fullFen(fen) ? k : null);
  } else if (/^\d+$/.test(args[1] || "")) {
    // #/analyse/<id>/<ply>[/black] (Progress's galleries and milestones): that move, from that side; the address then
    // names only the game, so a reload keeps the place as usual
    a.loadGame(args[0], { ply: +args[1], orientation: args[2] === "black" ? "black" : "white" });
    app.setArgs([args[0]], { replace: true });
  } else a.loadGame(args[0], reloaded && k?.kind === "game" && k.id === args[0] ? k : null);
}

// [ New analysis ] (z): everything kept forgotten, the free board at the start position. Picked, so a new history
// entry: Back goes to the game left.
function newAnalysis(root) {
  keep(null);
  view?.destroy();
  app.setArgs([]);
  open(root, [], false);
}
function newButton(root) {
  const b = document.createElement("button");
  b.className = "do an-new";  // an outlined box: starting afresh is a thing to do, not a quiet aside
  b.type = "button";
  b.textContent = t("analyse.new");
  b.dataset.tip = withKey(t("analyse.newTip"), "z");
  b.addEventListener("click", () => newAnalysis(root));
  return b;
}

class Analysis {
  constructor(root) {
    this.root = root;
    this.dead = false;
    this.mode = "free";   // "game" | "free"
    this.game = null;     // the Game payload (game mode)
    this.start = START;
    this.main = [];       // the mainline: [{ san, uci, fen, from, to, clock, comment, book, opening }]
    this.ply = 0;         // the cursor on the mainline: 0 = the start position
    this.vr = null;       // the variation: { at: the mainline ply it leaves from, moves: [same shape as main] }
    this.vi = 0;          // the cursor in the variation: 0 = not in it, 1… = after vr.moves[vi - 1]
    this.arrowsOn = true; // the user's right-button arrows shown (x)
    this.looks = new Map();  // FEN → the openings lookup (a promise), so stepping back and forth asks once
    this.pv = null;       // previewing an engine line: { line, ply, moves: [same shape as main] }; the cursor stays
    this.engOn = remembered(ENGINE_ON, "off") === "on";
    // the live engine: at = the position the panel describes, sent = the one the server is analysing for us (null:
    // none), state = "" (thinking or about to) | "wait" | "missing" | "installing" | "replaced" | "error" | "over"
    this.eng = { at: null, sent: null, state: "", info: null, offs: [], timer: 0, paused: false, asked: false };
    // game analysis: an = the payload's analysis (null: none, or stale), job = this game on the server's queue:
    // null | { state: "queued" | "running" | "error", ply, plies, preset, position, error }
    this.an = null;
    this.stale = false;
    this.job = null;
    this.offs = [];       // the socket's analysis and queue handlers (game mode)
    this.peeking = false; // the graph's hovered move is on the board (the cursor stays)
    this.qseen = "";      // the last queue message's shape, so the queue is asked again only when it changes
    this.qseq = 0;        // the newest queue request: an older answer is dropped
  }

  // ── arriving ──
  // k: the place kept to come back to (its ply, variation and side), or none. fromKept: the address didn't name the
  // game, so one gone meanwhile (deleted) leaves the free board instead of a message.
  async loadGame(id, k = null, fromKept = false) {
    let g;
    try {
      g = await api("/api/games/" + encodeURIComponent(id));
    } catch (err) {
      if (this.dead) return;
      if (fromKept && err.status === 404) {
        keep(null);
        return this.free("");
      }
      this.missing(err.message);
      return;
    }
    if (this.dead) return;
    this.mode = "game";
    this.game = g;
    this.start = g.start || START;
    this.main = g.plies.map((p) => ({ ...p, from: p.uci.slice(0, 2), to: p.uci.slice(2, 4) }));
    this.an = fits(g.analysis, this.main.length);
    this.stale = !!g.analysisStale;
    this.place(k);
    this.build(k?.orientation === "black" ? "black" : "white");
    this.watch();
  }

  free(fen, k = null) {
    const f = fen ? fullFen(fen) : START;
    const c = checkPosition(f);
    // a free board may analyse an odd position (the side not to move in check), but castling rights and en passant
    // must fit the pieces, as they must for Play's setup
    const lenient = !c.ok && (c.error === t("play.pos.checkW") || c.error === t("play.pos.checkB"));
    if (!c.ok && !lenient) return this.missing(t("analyse.badFen", { error: c.error.replace(/\.$/, "") }));
    this.mode = "free";
    this.start = c.ok ? c.fen : f;
    if (k) this.main = lineMoves(this.start, k.main).map(blank);
    this.place(k);
    this.build(k?.orientation ? (k.orientation === "black" ? "black" : "white") : this.start.split(" ")[1] === "b" ? "black" : "white");
  }

  // place(k): the cursor and the variation kept, on the mainline as it is now (a game edited meanwhile keeps as much
  // as still fits)
  place(k) {
    if (!k) return;
    this.ply = Math.max(0, Math.min(+k.ply || 0, this.main.length));
    const at = k.vr?.at;
    if (Number.isInteger(at) && at >= 0 && at <= this.main.length) {
      const moves = lineMoves(this.fenAt(at), k.vr.moves).map(blank);
      if (moves.length) {
        this.vr = { at, moves };
        this.vi = Math.max(0, Math.min(+k.vi || 0, moves.length));
        if (this.vi) this.ply = at;
      }
    }
  }
  // save(): what's on show, kept for the way back (on every draw: the cursor, a move made, a flip)
  save() {
    if (this.dead || !this.b) return;
    const vr = this.vr && { at: this.vr.at, moves: this.vr.moves.map((m) => m.uci) };
    const at = { ply: this.ply, vr, vi: this.vi, orientation: this.b.orientation };
    keep(this.mode === "game" ? { kind: "game", id: this.game.id, ...at } : { kind: "free", start: this.start, main: this.main.map((m) => m.uci), ...at });
  }

  missing(msg) {
    this.root.innerHTML = `<section class="pad an-wait"><p class="empty-big">${esc(msg)}</p>
      <p class="row"><a class="bk" href="#/library" data-tip="${esc(withKey(t("app.view.library"), "2"))}">${th("app.view.library")}</a><button class="bk" type="button" data-new data-tip="${esc(withKey(t("analyse.freeTip"), "z"))}">${th("analyse.freeBoard")}</button></p></section>`;
    this.root.querySelector("[data-new]").addEventListener("click", () => newAnalysis(this.root));  // #/analyse would be the place kept
  }

  // ── the page ──
  build(orientation = "white") {
    const g = this.game;
    this.root.innerHTML = `
      <section class="an">
        <div class="an-left">
          <div class="an-col">
            <div class="an-strip" data-strip="top"></div>
            <div class="an-bwrap"><div class="an-eval" data-evalbar data-tip="${esc(withKey(t("analyse.evalTip"), "e"))}"></div><div class="an-board" data-board></div></div>
            <div class="an-strip" data-strip="bottom"></div>
            <p class="row an-ctl">
              <button class="bk" type="button" data-go="start" data-tip="${esc(withKey(t("analyse.start"), "Home"))}" aria-label="${esc(t("analyse.start"))}">⇤</button>
              <button class="bk" type="button" data-go="prev" data-tip="${esc(withKey(t("analyse.prev"), "ArrowLeft"))}" aria-label="${esc(t("analyse.prev"))}">←</button>
              <button class="bk" type="button" data-go="next" data-tip="${esc(withKey(t("analyse.next"), "ArrowRight"))}" aria-label="${esc(t("analyse.next"))}">→</button>
              <button class="bk" type="button" data-go="end" data-tip="${esc(withKey(t("analyse.end"), "End"))}" aria-label="${esc(t("analyse.end"))}">⇥</button>
              <button class="bk" type="button" data-go="flip" data-tip="${esc(withKey(t("analyse.flipTip"), "f"))}">${th("analyse.flip")}</button>
              <button class="bk" type="button" data-go="arrows" aria-pressed="true" data-tip="${esc(withKey(t("analyse.arrowsTip"), "x"))}">${th("analyse.arrows")}</button>
            </p>
          </div>
        </div>
        <div class="an-side">
          <p class="an-new-row" data-newrow></p>
          <div class="an-h-moves"><h2 class="an-h">${th("analyse.moves")}</h2>${g ? this.starHTML() : ""}</div>
          <p class="an-open" data-open aria-live="polite">&nbsp;</p>
          <div class="an-moves" data-moves></div>
          <p class="row an-var-row" data-varrow hidden><span class="faint">${th("analyse.exploring")}</span>
            <button class="bk" type="button" data-go="back" data-tip="${esc(withKey(t(this.mode === "game" ? "analyse.backToGameTip" : "analyse.backToMainTip"), "Backspace"))}">${th(this.mode === "game" ? "analyse.backToGame" : "analyse.backToMain")}</button></p>
          <p class="row an-var-row" data-pvrow hidden><span class="faint" data-pvtext></span>
            <button class="bk" type="button" data-go="pvback" data-tip="${esc(withKey(t("analyse.pvBackTip"), "Escape"))}">${th("analyse.pvBack")}</button></p>
          <p class="an-note" data-note hidden></p>
          ${g ? `<div class="an-slip" data-slip hidden></div>` : ""}
          <div class="an-tools">
            <div class="an-tabs" role="tablist" aria-label="${esc(t("analyse.tabs"))}">
              <button class="an-tab" type="button" role="tab" aria-selected="false" aria-controls="an-engine" id="an-tab-engine" data-tab="engine" data-tip="${esc(withKey(t("analyse.tab.engineTip"), "b"))}">${th("analyse.tab.engine")}</button>
              <button class="an-tab" type="button" role="tab" aria-selected="false" aria-controls="an-book" id="an-tab-book" data-tab="book" data-tip="${esc(withKey(t("analyse.tab.bookTip"), "b"))}">${th("analyse.tab.book")}</button>
            </div>
          </div>
          <div class="an-engine" id="an-engine" role="tabpanel" aria-labelledby="an-tab-engine" data-engine>
            <label class="check an-eng-on" data-tip="${esc(withKey(t("analyse.eng.toggle"), "e"))}"><input type="checkbox" data-eng-toggle${this.engOn ? " checked" : ""}> <span data-eng-name>Stockfish</span></label>
            <div data-ep></div>
          </div>
          <div class="an-book" id="an-book" role="tabpanel" aria-labelledby="an-tab-book" data-book hidden></div>
          ${g ? "" : this.freeHTML()}
        </div>
        ${g ? `<div class="an-wide">
          ${this.reviewHTML()}
          ${this.headersHTML()}
        </div>` : ""}
      </section>`;
    this.$ = (s) => this.root.querySelector(s);
    this.boardHost = this.$("[data-board]");
    this.b = new Board(this.boardHost, {
      orientation,
      coords: S.settings?.coords ?? true,
      legalDots: S.settings?.legalDots ?? true,
      interactive: true,
      movable: null,
      dests: (sq) => this.pos.moves({ square: sq, verbose: true }).map((m) => m.to),
      pinned: (sq) => pinned(this.pos, sq),
      onMove: (from, to, promotion) => this.played(from, to, promotion),
      promote: S.settings?.autoQueen ? () => "q" : undefined,
    });
    this.ml = new MoveList(this.$("[data-moves]"), { onPick: (ply) => this.jump(ply), onPickVariation: (i) => this.jumpVar(i) });
    this.bar = new EvalBar(this.$("[data-evalbar]"), { orientation });
    this.panel = new EnginePanel(this.$("[data-ep]"), { onPreview: (i, ply, line) => this.preview(i, ply, line) });
    this.startPly = startPly(this.start);
    if (g) {
      this.graph = new EvalGraph(this.$("[data-graph]"), {
        mode: remembered(AXIS, "win"),
        onHover: (k) => this.peek(k),
        onPick: (k) => this.jump(k),
        onMode: (m) => remember(AXIS, m),
      });
      this.graph.set(this.graphData());
      this.renderReview();
    }
    this.renderMoves();
    this.$("[data-newrow]").append(newButton(this.root));
    this.bind();
    this.tab(remembered(TAB, "engine"), false);
    if (this.engOn) this.engineStart();
    else this.engineOff();
    this.draw(false);
    // the address names what's on show (#/analyse alone came back to it): a reload, back and forward find it again
    app.setArgs(this.mode === "game" ? [g.id] : this.start === START ? [] : ["fen", this.start], { replace: true });
  }

  headersHTML() {
    const g = this.game, h = g.headers, v = (k) => (h[k] && h[k] !== "?" && h[k] !== "-" ? h[k] : "");
    const rows = [];
    const add = (label, html) => html && rows.push(`<div class="an-prop"><dt class="label faint">${label}</dt><dd>${html}</dd></div>`);
    add(th("analyse.head.event"), esc(v("Event")) + (v("Round") ? ` <span class="faint">${th("analyse.head.round", { round: v("Round") })}</span>` : ""));
    const link = (text) => (/^https?:\/\//i.test(text) ? `<a class="an-link" href="${esc(text)}" target="_blank" rel="noopener noreferrer">${esc(text.replace(/^https?:\/\/(www\.)?/i, ""))}</a>` : esc(text));
    // Chess.com's PGN says Site "Chess.com" and keeps the game's address in Link
    add(th("analyse.head.site"), link(!/^https?:\/\//i.test(v("Site")) && /^https?:\/\//i.test(v("Link")) ? v("Link") : v("Site")));
    add(th("analyse.head.date"), esc(longDate(g.row?.date || v("Date"))));
    // how it ended: the library's own word for a game played here or synced (row.ending), else the PGN's Termination
    const ending = g.row?.ending;
    const ended = ending ? (has("analyse.ending." + ending) ? t("analyse.ending." + ending) : ending) : v("Termination") ? terminationWord(v("Termination")) : "";
    add(th("analyse.head.result"), esc(resultText(g.result)) + (ended ? ` <span class="faint">${esc(ended)}</span>` : ""));
    // rated or casual, the variant and the tournament: known for games played here and synced from Lichess only
    if (g.row?.rated != null) add(th("analyse.head.rated"), th(g.row.rated ? "analyse.rated" : "analyse.casual"));
    if (g.row?.variant) add(th("analyse.head.variant"), esc(has("analyse.variant." + g.row.variant) ? t("analyse.variant." + g.row.variant) : g.row.variant));
    if (g.row?.tournament) add(th("analyse.head.tournament"), g.row.source === "local" ? th("analyse.thisApp") : link(g.row.tournament));
    const tc = tcText(g.row?.base, g.row?.inc);
    add(th("analyse.head.timeControl"), tc ? `<span class="num">${esc(tc)}</span> <span class="faint">${esc(speedWord(g.row?.speed))}</span>` : esc(g.row?.speed === "correspondence" ? speedWord("correspondence") : ""));
    if (g.opening) add(th("analyse.head.opening"), `${esc(g.opening.name)} <span class="faint num">${esc(g.opening.eco)}</span>`);
    return `
      <section class="an-sec an-info" aria-labelledby="an-h-info">
        <h2 class="an-h" id="an-h-info">${th("analyse.about")}</h2>
        <dl class="an-props">${rows.join("")}</dl>
        ${g.comment ? `<p class="an-comment">${esc(g.comment)}</p>` : ""}
        <p class="row an-end"><button class="bk" type="button" data-go="edit" data-tip="${esc(withKey(t("analyse.editTip"), "o"))}">${th("analyse.edit")}</button><button class="do del" type="button" data-go="delete" data-tip="${esc(withKey(t("analyse.deleteTip"), "Delete"))}">${th("analyse.delete")}</button></p>
      </section>`;
  }

  freeHTML() {
    return `
      <section class="an-info">
        <p class="an-hint">${th("analyse.freeHint")}</p>
        <p class="row"><a class="bk" href="#/library" data-tip="${esc(withKey(t("app.view.library"), "2"))}">${th("app.view.library")}</a>
          <button class="bk" type="button" data-go="play" data-tip="${esc(withKey(t("analyse.playTip"), "g"))}">${th("analyse.play")}</button>
          <button class="bk" type="button" data-go="edit" data-tip="${esc(withKey(t("analyse.editTip"), "o"))}">${th("analyse.edit")}</button></p>
        <p class="row an-out">${this.exploreHTML()}</p>
      </section>`;
  }
  exploreHTML() {
    return `<button class="bk an-explore" type="button" data-go="explore" data-tip="${esc(withKey(t("analyse.exploreTip"), "w"))}">${th("analyse.explore")}</button>`;
  }

  // Game analysis, one section: its head (the heading, the depth, [ Analyse game ]), what's happening (the sentence,
  // the progress, an error), the eval graph, the summary per side, then who analysed it and the export. The graph
  // and the depth stay put; renderReview() draws the rest again as the analysis changes.
  reviewHTML() {
    const cur = this.depth();
    const seg = (p) => `<button class="an-dep" type="button" role="radio" aria-checked="${p === cur}" data-preset="${p}" ` +
      `data-tip="${esc(withKey(t("analyse.depthTip", { preset: presetWord(p), note: presetNote(p) }), "q"))}">${esc(presetWord(p))}</button>`;
    return `
      <section class="an-sec an-review" data-review aria-labelledby="an-h-review">
        <div class="an-r-head">
          <h2 class="an-h" id="an-h-review">${th("analyse.gameAnalysis")}</h2>
          <div class="an-r-ctl">
            <div class="an-depth" role="radiogroup" aria-label="${esc(t("analyse.depth"))}" data-depth>${PRESETS.map(seg).join("")}</div>
            <span class="an-r-go" data-r-go></span>
          </div>
        </div>
        <div class="an-r-now" data-r-now></div>
        <div class="an-graph" data-graph></div>
        <div class="an-r-sum" data-r-sum></div>
        <div class="an-r-foot"><p class="an-r-by faint" data-r-by></p><p class="row an-out" data-r-out></p></div>
      </section>`;
  }

  // ── where the cursor is ──
  get here() {
    if (this.vi) return this.vr.moves[this.vi - 1];
    return this.ply ? this.main[this.ply - 1] : null;
  }
  get fen() { return this.here?.fen || this.start; }
  fenAt(k) { return k ? this.main[k - 1].fen : this.start; }

  // the position on the board: the cursor's, or the engine line's move being previewed
  get boardFen() { return this.pv ? this.pv.moves[this.pv.ply - 1].fen : this.fen; }

  // draw(): the board and everything around it, for the cursor. The board animates from wherever it is. It ends any
  // preview of an engine line, so every way of moving the cursor (or clicking the current move) leaves it.
  draw(animate = true) {
    if (this.pv) this.endPreviewQuietly();
    this.peeking = false;
    this.pos = new Chess(this.fen);
    this.boardHere(animate);
    this.b.setOptions({ movable: this.pos.turn() === "w" ? "white" : "black" });
    this.ml.current(this.vi ? this.vr.at : this.ply, this.vi);
    this.graph?.cursor(this.vi ? null : this.ply);
    this.$("[data-varrow]").hidden = !this.vi;
    this.strips();
    this.note();
    this.renderSlip();
    this.opening();
    this.book();
    if (this.engOn) this.engineHere();
    this.save();
  }
  // the cursor's position on the board, with its move's label as the badge and the program's arrows
  boardHere(animate = true) {
    const m = this.here;
    this.b.set(this.fen, { lastMove: m ? [m.from, m.to] : null, check: checkSquare(this.pos), animate });
    const lab = this.vi ? null : this.labelAt(this.ply);
    this.b.badge(lab ? m.to : null, lab);
    this.arrowsHere();
  }
  // a mainline move's label: the analysis's, else Book from the openings list (0: the start has none)
  labelAt(k) {
    if (!k) return null;
    return this.an ? this.an.plies[k - 1]?.label || null : this.main[k - 1]?.book ? "book" : null;
  }

  // ── the graph's hovered move: on the board for as long as the pointer is on it; the cursor stays ──
  peek(k) {
    if (!this.b || this.dead) return;
    if (k == null) {
      if (!this.peeking) return;
      this.peeking = false;
      if (this.pv) this.drawPreview();
      else this.boardHere();
      return;
    }
    if (k > this.main.length) return;
    this.peeking = true;
    const m = k ? this.main[k - 1] : null, fen = m ? m.fen : this.start;
    this.b.set(fen, { lastMove: m ? [m.from, m.to] : null, check: checkSquare(new Chess(fen)), animate: true });
    const lab = this.labelAt(k);
    this.b.badge(lab ? m.to : null, lab);
    this.b.arrows([]);
  }

  // ── stepping ──
  next() {
    if (this.vi) { if (this.vi < this.vr.moves.length) this.vi++; else return; }
    else if (this.ply < this.main.length) this.ply++;
    else return;
    this.draw();
  }
  prev() {
    if (this.vi) this.vi--;            // back to 0 is the mainline ply the variation leaves from
    else if (this.ply > 0) this.ply--;
    else return;
    this.draw();
  }
  first() {
    if (!this.vi && !this.ply) return;
    this.vi = 0;
    this.ply = 0;
    this.draw();
  }
  last() {
    if (this.vi) { if (this.vi === this.vr.moves.length) return; this.vi = this.vr.moves.length; }
    else { if (this.ply === this.main.length) return; this.ply = this.main.length; }
    this.draw();
  }
  jump(ply) {
    this.vi = 0;
    this.ply = Math.max(0, Math.min(ply, this.main.length));
    this.draw();
  }
  jumpVar(i) {
    this.ply = this.vr.at;
    this.vi = i;
    this.draw();
  }
  backToGame() {
    if (!this.vi) return;
    this.vi = 0;
    this.draw();
  }
  flip() {
    this.b.flip();
    this.bar.orient(this.b.orientation);
    this.strips();
    this.save();
  }
  // the user's right-button arrows and marks only: the engine's (M3) stay
  toggleArrows() {
    this.arrowsOn = !this.arrowsOn;
    this.b.setOptions({ userArrows: this.arrowsOn });
    this.$('[data-go="arrows"]').setAttribute("aria-pressed", String(this.arrowsOn));
    toast(t(this.arrowsOn ? "analyse.arrowsOn" : "analyse.arrowsOff"));
  }

  // ── exploring: a move made on the board ──
  // From a previewed engine line, the line's moves up to the preview come first, then the move made.
  played(from, to, promotion) {
    let mv;
    try {
      mv = this.pos.move({ from, to, promotion });
    } catch {
      return false;  // not legal: the board puts the piece back
    }
    const before = this.pv ? this.pv.moves.slice(0, this.pv.ply) : [];
    if (this.pv?.src === "best") {  // the better line leaves the game before the slip
      this.vi = 0;
      this.ply = this.pv.at;
    }
    let changed = false;
    for (const p of before) changed = this.addMove(p) || changed;
    changed = this.addMove({ san: mv.san, uci: from + to + (mv.promotion || ""), fen: this.pos.fen(), from, to }) || changed;
    if (changed) this.renderMoves();
    this.draw();
  }
  // addMove(p): the cursor moves on by p, into the mainline, the variation or a new variation. True if the move
  // list must be drawn again.
  addMove(m) {
    const p = { san: m.san, uci: m.uci, fen: m.fen, from: m.from, to: m.to, clock: null, comment: "", book: false, opening: null };
    const same = (q) => q && q.uci === p.uci;
    if (this.vi) {
      if (same(this.vr.moves[this.vi])) { this.vi++; return false; }
      this.vr.moves = [...this.vr.moves.slice(0, this.vi), p];
      this.vi++;
      return true;
    }
    if (same(this.main[this.ply])) { this.ply++; return false; }  // the game's own move: just step
    if (this.mode === "free" && this.ply === this.main.length) {
      this.main.push(p);              // a free board's line grows at its end
      this.ply++;
      return true;
    }
    this.vr = { at: this.ply, moves: [p] };  // one variation at a time: a new one replaces the old
    this.vi = 1;
    return true;
  }

  // ── previewing an engine line: the board shows the line's position after move `ply`; the cursor stays ──
  preview(i, ply, line) {
    if (this.eng.at !== this.fen) return;  // the lines on show are for another position
    const moves = lineMoves(this.fen, line.uci.slice(0, this.panel.plies));  // as far as the panel shows the line
    if (!moves.length) return;
    this.pv = { src: "engine", fen: this.fen, line: i, ply: Math.max(1, Math.min(ply, moves.length)), moves };
    this.drawPreview();
  }
  // previewing the better move's line on a slip: from the position before the slip (at: its mainline ply), so a move
  // made from it explores from there
  previewBest(ply) {
    const s = this.slipAt();
    if (!s) return;
    const fen = this.fenAt(s.ply - 1), moves = lineMoves(fen, s.best.uci);
    if (!moves.length) return;
    this.pv = { src: "best", fen, at: s.ply - 1, line: 0, ply: Math.max(1, Math.min(ply, moves.length)), moves };
    this.drawPreview();
  }
  drawPreview() {
    const { src, line, ply, moves } = this.pv, m = moves[ply - 1];
    this.peeking = false;
    this.pos = new Chess(m.fen);
    this.b.set(m.fen, { lastMove: [m.from, m.to], check: checkSquare(this.pos), animate: true });
    this.b.arrows([]);  // the engine's arrows are about the position, not the preview
    this.b.setOptions({ movable: this.pos.turn() === "w" ? "white" : "black" });
    this.panel.preview(src === "engine" ? line : null, ply);
    this.root.querySelectorAll("[data-bp]").forEach((b) => b.classList.toggle("cur", src === "best" && +b.dataset.bp === ply));
    const fen = this.pv.fen.split(" "), first = fen[1] === "b", n = (+fen[5] || 1) + Math.floor((ply - 1 + (first ? 1 : 0)) / 2);
    const white = (ply % 2 === 1) !== first, move = `${n}${white ? "." : "…"} ${m.san}`;
    this.$("[data-pvtext]").textContent = src === "engine" ? t("analyse.previewing", { line: line + 1, move }) : t("analyse.previewingBest", { move });
    this.$("[data-pvrow]").hidden = false;
    this.strips();
  }
  pvStep(d) {
    const ply = this.pv.ply + d;
    if (ply < 1) return this.endPreview();
    if (ply > this.pv.moves.length) return;
    this.pv.ply = ply;
    this.drawPreview();
  }
  endPreview() {
    if (this.pv) this.draw();
  }
  endPreviewQuietly() {
    this.pv = null;
    this.panel.preview(null);
    this.root.querySelectorAll("[data-bp].cur").forEach((b) => b.classList.remove("cur"));
    this.$("[data-pvrow]").hidden = true;
  }

  // ── the move list, and the variation under the move it replaces ──
  renderMoves() {
    this.ml.set(this.main.map((p, i) => ({ san: p.san, label: this.labelAt(i + 1) })), this.startPly);
    this.ml.variation(this.vr && { at: this.vr.at, plies: this.vr.moves });
  }

  // ── the players above and below the board: name, Elo, captured material and the clock at this ply ──
  strips() {
    const flipped = this.b.orientation === "black";
    const fill = (where, side) => {
      const s = this.$(`[data-strip="${where}"]`);
      s.innerHTML = this.stripHTML(side);
    };
    fill("top", flipped ? "w" : "b");
    fill("bottom", flipped ? "b" : "w");
  }
  stripHTML(side) {
    const h = this.game?.headers || {}, white = side === "w";
    const name = (white ? h.White : h.Black) || colourName(side);
    const elo = white ? h.WhiteElo : h.BlackElo;
    const turn = this.pos.turn() === side;
    const { caps, adv } = material(this.start, this.boardFen, side);
    const clock = this.clockAt(side);
    return `<span class="an-who">${pieceSVG(side + "K", "an-king")}<b class="an-name">${esc(name)}</b>${elo && elo !== "?" ? `<span class="faint num">${esc(elo)}</span>` : ""}</span>` +
      `<span class="an-caps" aria-label="${esc(caps.length ? t("analyse.captured", { pieces: caps.map((c) => t("board.name." + c)).join(", ") }) : t("analyse.capturedNone"))}">${caps.map((c) => pieceSVG((white ? "b" : "w") + c.toUpperCase(), "an-cap")).join("")}${adv > 0 ? `<span class="faint num">+${adv}</span>` : ""}</span>` +
      (clock != null ? `<span class="an-clock num${turn ? " turn" : ""}"${turn ? ` aria-label="${esc(t("analyse.toMove"))}"` : ""}>${esc(clockText(clock))}</span>` : turn ? `<span class="an-turn label faint">${th("analyse.toMove")}</span>` : "");
  }
  // the clock a side had at the cursor: from the last move it made, else the time control's start
  clockAt(side) {
    if (this.mode !== "game" || !this.main.some((p) => p.clock != null)) return null;
    const firstMover = this.start.split(" ")[1] || "w";
    for (let k = this.vi ? this.vr.at : this.ply; k >= 1; k--) {
      const mover = k % 2 === 1 ? firstMover : firstMover === "w" ? "b" : "w";
      if (mover === side && this.main[k - 1].clock != null) return this.main[k - 1].clock;
    }
    const base = this.game.row?.base;
    return base ? base * 1000 : null;
  }

  // the comment on the move just played (game mode), under the move list
  note() {
    const n = this.$("[data-note]"), text = this.vi ? "" : this.here?.comment || "";
    n.hidden = !text;
    n.textContent = text;
  }

  // ── the opening's name over the move list, as it was at this ply ──
  async opening() {
    let o = null;
    const from = this.vi ? this.vr.at : this.ply;  // the mainline plies on the way here
    // in a game, the server has named every mainline ply (the deepest named position reached so far)
    if (this.mode === "game") o = from ? this.main[from - 1].opening : null;
    if (this.vi || this.mode === "free") {
      // a variation or a free board: the deepest named position along the rest of the line, looked up by position
      const line = this.mode === "game" ? this.vr.moves.slice(0, this.vi) : [...this.main.slice(0, from), ...(this.vi ? this.vr.moves.slice(0, this.vi) : [])];
      const skip = this.mode === "game" ? from : 0;
      const want = this.fen;
      const looks = await Promise.all(line.slice(0, Math.max(0, NAMED_PLIES - skip)).map((p) => this.lookup(p.fen)));
      if (this.dead || want !== this.fen) return;
      for (const l of looks) if (l?.name) o = l;
    }
    const box = this.$("[data-open]");
    const text = o ? `${o.eco} · ${o.name}` : this.ply || this.vi ? "" : this.start === START ? t("analyse.startPos") : t("analyse.setUp");
    if (box.textContent === text) return;
    box.textContent = text || "\u00a0";
    box.classList.toggle("faint", !o);
    if (motion() !== "off") box.animate({ opacity: [0.2, 1] }, { duration: 220, easing: "ease-out" });
  }

  // ── the Book tab: the offline openings list for this position (the explorer needs Lichess, M5) ──
  book() {
    clearTimeout(this.bookT);
    const want = this.fen;
    this.bookT = setTimeout(async () => {  // while stepping fast, only the position stopped on is looked up
      const l = await this.lookup(want);
      if (this.dead || want !== this.fen) return;
      const box = this.$("[data-book]");
      let h;
      if (!l) h = `<p class="faint">${th("analyse.book.offline")}</p>`;
      else if (want === START) h = `<p class="an-bk-name">${th("analyse.startPos")}</p><p class="faint">${th("analyse.book.startNote")}</p>`;
      else if (l.name) h = `<p class="an-bk-name"><span class="num an-eco">${esc(l.eco)}</span> ${esc(l.name)}</p><p class="faint">${th("analyse.book.named")}</p>`;
      else if (l.book) h = `<p class="an-bk-name">${th("analyse.book.in")}</p><p class="faint">${th("analyse.book.inNote")}</p>`;
      else h = `<p class="an-bk-name">${th("analyse.book.out")}</p><p class="faint">${th("analyse.book.outNote")}</p>`;
      box.innerHTML = h + `<p class="row"><button class="bk" type="button" aria-disabled="true" data-soon="${esc(t("analyse.book.explorer"))}" data-tip="${esc(t("app.comingSoon"))}">${th("analyse.book.signIn")}</button></p>`;
    }, 120);
  }
  lookup(fen) {
    if (!this.looks.has(fen)) this.looks.set(fen, api("/api/openings?fen=" + encodeURIComponent(fen)).catch(() => null));
    return this.looks.get(fen);
  }

  // ── the tabs: Engine | Book (remembered) ──
  tab(name, save = true) {
    if (name !== "book") name = "engine";
    for (const t of this.root.querySelectorAll("[data-tab]")) t.setAttribute("aria-selected", String(t.dataset.tab === name));
    this.$("[data-engine]").hidden = name !== "engine";
    this.$("[data-book]").hidden = name !== "book";
    this.tabName = name;
    if (save) remember(TAB, name);
  }

  // ── the live engine ──
  // On: listen to the socket and the engine's status, and analyse each position the cursor stops on (DEBOUNCE ms).
  // Off: stop it, and the bar and the panel say so. Leaving the view stops it too (destroy).
  toggleEngine(on = !this.engOn) {
    if (on === this.engOn) return;
    this.engOn = on;
    remember(ENGINE_ON, on ? "on" : "off");
    this.$("[data-eng-toggle]").checked = on;
    if (on) {
      this.tab("engine");
      this.engineStart(true);
      if (this.pv) this.endPreview();
      else this.engineHere();
    } else {
      this.engineStop();
      this.engineOff();
    }
  }
  engineOff() {
    this.panel.state(t("analyse.eng.off"), { idle: true });
    this.bar.set(null);
    this.arrowsHere();
  }
  // ask: turned on just now, so a missing engine opens the install dialog (once); remembered on, it only offers it
  engineStart(ask = false) {
    const e = this.eng;
    e.asked = !ask;
    e.state = "";
    e.at = null;
    e.offs = [
      socket.on("live.info", (m) => this.onInfo(m)),
      socket.on("live.stopped", (m) => this.onStopped(m)),
      socket.on("open", () => this.onOpen()),
      socket.on("close", () => this.onClose()),
      onEngine((st) => this.onStatus(st)),
    ];
  }
  engineStop() {
    const e = this.eng;
    clearTimeout(e.timer);
    if (e.sent) socket.send({ t: "live.stop" });
    e.sent = e.at = e.info = null;
    e.state = "";
    e.paused = false;
    for (const off of e.offs) off();
    e.offs = [];
  }

  // engineHere(): the cursor is on a position (maybe the same one again, after a preview or a redraw)
  engineHere() {
    const e = this.eng, fen = this.fen;
    if (e.at === fen) { this.arrowsHere(); return; }
    e.at = fen;
    e.info = null;
    this.panel.clear();
    this.arrowsHere();
    clearTimeout(e.timer);
    // a game that's over has nothing to analyse
    const over = this.pos.isCheckmate() ? "mate" : this.pos.isStalemate() ? "stalemate" : "";
    if (over) {
      if (e.sent) socket.send({ t: "live.stop" });
      e.sent = null;
      if (["", "wait", "error", "over"].includes(e.state)) e.state = "over";
      if (e.state === "over") {
        const loser = this.pos.turn();
        this.panel.state(over === "mate" ? t(loser === "w" ? "analyse.eng.mateBlack" : "analyse.eng.mateWhite") : t("analyse.eng.stalemate"));
        this.bar.set(over === "mate" ? { mate: 0 } : { cp: 0 }, loser);
        return;
      }
    }
    if (e.state === "over" || e.state === "error") e.state = "";
    const st = engine.status;
    if (st && st.state !== "ready") return this.onStatus(st);
    if (e.state === "replaced") return this.showReplaced(false);
    if (e.state === "missing" || e.state === "installing") return;
    this.panel.state(null);  // thinking…
    e.timer = setTimeout(() => this.send(), DEBOUNCE);
  }

  // send(): ask the server to analyse the position the cursor is on (it replaces anything this window asked before)
  send() {
    const e = this.eng;
    clearTimeout(e.timer);
    // only [ Use it here ] (takeBack) clears "replaced": a replaced window never takes the engine back by itself
    if (!this.engOn || this.dead || e.at !== this.fen || e.state === "over" || e.state === "replaced") return;
    if (document.visibilityState === "hidden") { e.paused = true; return; }  // asked again when the window is back
    e.state = "";
    if (socket.send({ t: "live.start", fen: e.at, multipv: 3 })) e.sent = e.at;
    else { e.sent = null; e.state = "wait"; }  // not connected yet: sent on "open"
  }

  onOpen() {
    const e = this.eng;
    if (e.state === "wait") {
      e.state = "";
      if (e.info) this.panel.state(null);
      this.send();
    }
  }
  onClose() {
    const e = this.eng;
    if (!e.sent && e.state !== "wait") return;
    e.sent = null;
    e.state = "wait";
    this.panel.state(t("analyse.eng.lost"), { stale: true });
  }

  onInfo(m) {
    const e = this.eng;
    if (this.dead || !m || m.fen !== e.sent || m.fen !== e.at) return;
    e.info = m;
    if (this.panel.mode !== null) this.panel.state(null);
    this.panel.set(m);
    const best = [...(m.lines || [])].sort((a, b) => a.multipv - b.multipv)[0];
    if (best) this.bar.set(best.mate != null ? { mate: best.mate } : { cp: best.cp || 0 }, m.fen.split(" ")[1]);
    if (!this.pv) this.arrowsHere();
  }
  // The program's arrows for the cursor's position. On a slip, the better move (from the position before it) as a wavy
  // arrow in the label's colour, at the bottom. With the engine (engine: false leaves its arrows out), each line's
  // first move as a wavy green arrow (the engine's arrows wiggle; only the user's are straight), graded by how good it
  // is for the side to move: the best opaque, the others more transparent by how much they give away (in win chance)
  // and never as strong as the one above. Drawn weakest first, so the best is on top. None during a preview or a peek.
  arrowsHere({ engine = true } = {}) {
    if (!this.b) return;
    if (this.pv || this.peeking) return this.b.arrows([]);
    const list = [], s = this.slipAt();
    if (s) {
      const u = s.best.uci[0];
      list.push({ from: u.slice(0, 2), to: u.slice(2, 4), colour: labelOf(s.label).colour, wave: true });
    }
    const info = this.eng.info;
    if (engine && info && this.engOn && info.fen === this.fen) {
      const lines = [...(info.lines || [])].sort((a, b) => a.multipv - b.multipv).filter((l) => l.uci?.[0]);
      const pov = info.fen.split(" ")[1] === "b" ? -1 : 1;
      // a mate is a win or a loss however big the cp: winPct clamps at ±1000 cp, where a mate would tie a huge cp
      const win = (l) => {
        const s = evalScore(l), m = s?.mate;
        if (m != null) return m === 0 ? (pov > 0 ? 0 : 100) : (m > 0) === (pov > 0) ? 100 : 0;
        return winPct(pov * (s?.cp || 0));
      };
      const eng = [], seen = new Set();
      let top = null, strength = 1;
      for (const l of lines) {
        const mv = l.uci[0].slice(0, 4);
        if (seen.has(mv)) continue;
        seen.add(mv);
        const w = win(l);
        if (top == null) top = w;
        else strength = Math.max(0, Math.min(strength - 0.2, 0.7 * (1 - (top - w) / 25)));
        eng.push({ from: mv.slice(0, 2), to: mv.slice(2, 4), colour: "green", wave: true, strength });
      }
      list.push(...eng.reverse());
    }
    this.b.arrows(list);
  }

  onStopped(m) {
    const e = this.eng;
    if (this.dead || !m || m.fen !== e.sent) return;
    clearTimeout(e.timer);  // a position asked about before this answer must not send after it
    e.sent = null;
    if (m.reason === "replaced") {
      e.state = "replaced";
      this.showReplaced(true, m.error);
    } else if (m.reason === "missing") {
      e.state = "missing";
      this.panel.state(m.error || t("analyse.eng.missing"), { button: this.installButton() });
      this.bar.set(null);
      this.arrowsHere({ engine: false });
    } else {
      e.state = "error";
      this.panel.state(m.error || t("analyse.eng.stopped"), { button: { label: t("analyse.eng.tryAgain"), tip: withKey(t("analyse.eng.tryAgainTip"), "r"), run: () => this.takeBack() } });
      this.bar.set(null);
      this.arrowsHere({ engine: false });
    }
  }
  // another window (or a hint in Play) has the live engine: what this window last had stays on show, faint
  showReplaced(keep, text = REPLACED) {
    const button = { label: t("analyse.eng.useHere"), tip: withKey(t("analyse.eng.useHereTip"), "r"), run: () => this.takeBack() };
    this.panel.state(text || REPLACED, { button, stale: keep });
    if (!keep) this.bar.set(null);
  }
  // "Use it here" / "Try again": ask again for the position on the board
  takeBack() {
    const e = this.eng;
    if (!this.engOn || !["replaced", "error"].includes(e.state)) return;
    e.state = "";
    if (e.info) this.panel.state(null);
    else { e.at = null; return this.engineHere(); }
    this.send();
  }

  installButton() {
    return { label: t("analyse.eng.install"), tip: withKey(t("analyse.eng.installTip"), "i"), run: () => this.install() };
  }
  async install() {
    await ensureEngine("analyse");  // a ready engine comes back through onStatus
  }

  onStatus(st) {
    const e = this.eng;
    if (this.dead || !this.engOn) return;
    this.$("[data-eng-name]").textContent = st.name || "Stockfish";  // the panel's status then needs only the depth
    if (st.state === "ready") {
      if (e.state === "missing" || e.state === "installing") {
        e.state = "";
        e.at = null;
        if (!this.pv) this.engineHere();
      } else if (this.panel.mode === null) this.panel.state(null);  // the name may have changed
      return;
    }
    if (e.state === "over") return;
    if (e.sent) socket.send({ t: "live.stop" });
    e.sent = null;
    clearTimeout(e.timer);
    this.bar.set(null);
    this.arrowsHere({ engine: false });
    if (st.state === "installing") {
      e.state = "installing";
      const p = st.progress, mb = (n) => Math.round(n / 1048576);
      const text = p?.stage === "download" && p.total > 0 ? t("analyse.eng.installingMb", { done: mb(p.done), total: mb(p.total) }) : t("analyse.eng.installing");
      this.panel.state(text, { button: { label: t("analyse.eng.showProgress"), tip: withKey(t("analyse.eng.showProgressTip"), "i"), run: () => this.install() } });
      return;
    }
    // missing or broken: offer the download (and open its dialog once, when the engine has just been turned on)
    e.state = "missing";
    const text = st.state === "broken" ? st.error || t("analyse.eng.broken") : st.asset ? t("analyse.eng.download", { mb: Math.round(st.asset.size / 1048576) }) : t("analyse.eng.downloadFew");
    this.panel.state(text, { button: this.installButton() });
    if (!e.asked) {
      e.asked = true;
      this.install();
    }
  }

  // ── game analysis: the analysis loaded, its graph's data, the move times, the slip at the cursor ──
  // useAnalysis(): a new analysis (or none) for the game on screen, drawn in place: the cursor, the variation and a
  // preview stay
  useAnalysis(an, stale) {
    this.an = fits(an, this.main.length);
    this.stale = !!stale;
    if (!this.b) return;
    this.renderMoves();
    this.drawGraph();
    this.graph?.cursor(this.vi ? null : this.ply);
    this.renderReview();
    this.renderSlip();
    if (this.pv || this.peeking) return;  // the cursor's badge and arrows come back when the preview ends
    const lab = this.vi ? null : this.labelAt(this.ply);
    this.b.badge(lab ? this.here.to : null, lab);
    this.arrowsHere();
  }

  // the graph: the analysis of this game running now as far as it has got (it grows, with no labels until it's done),
  // else the saved analysis (or nothing)
  drawGraph() {
    if (!this.graph) return;
    const live = this.liveData();
    this.graphLive = !!live;
    this.graph.set(live || this.graphData());
  }
  liveData() {
    const j = this.job, pts = j?.state === "running" && Array.isArray(j.points) ? j.points : null;
    if (!pts?.length) return null;
    const n = Math.min(pts.length - 1, this.main.length);
    return {
      live: true, total: this.main.length, start: pts[0], times: this.times()?.slice(0, n) || null,
      plies: pts.slice(1, n + 1).map((p, i) => {
        const abs = this.startPly + i + 1;
        return { ply: i + 1, san: this.main[i].san, moveNo: Math.ceil(abs / 2), side: abs % 2 ? "w" : "b", win: p.win, eval: p.eval };
      }),
    };
  }

  graphData() {
    const a = this.an;
    if (!a) return null;
    return {
      start: a.start, accuracy: a.accuracy, phases: a.phases, phaseAccuracy: a.phaseAccuracy, times: this.times(),
      plies: a.plies.map((p, i) => {
        const abs = this.startPly + i + 1;
        return { ply: i + 1, san: this.main[i].san, moveNo: Math.ceil(abs / 2), side: abs % 2 ? "w" : "b", win: p.win, eval: p.eval,
          label: p.label, acc: p.acc, loss: p.loss, best: p.best ? { san: p.best.san, eval: p.best.eval } : null };
      }),
    };
  }

  // the time each move took, from the clocks after each move and the game's clock (the row's base and inc, read
  // from the TimeControl by the server): what the mover had after their previous move (or the base, for their
  // first), minus what they have now, plus the increment. null where a clock is missing; null altogether without
  // clocks or a clock the server can read (the increment unknown, no time is right)
  times() {
    if (!this.main.some((p) => p.clock != null)) return null;
    const row = this.game?.row;
    if (!row?.base) return null;
    const base = row.base * 1000, inc = (row.inc || 0) * 1000, last = { w: base, b: base };
    return this.main.map((p, i) => {
      const side = (this.startPly + i + 1) % 2 ? "w" : "b", before = last[side];
      last[side] = p.clock;
      if (p.clock == null || before == null) return null;
      const spent = before - p.clock + inc;
      return spent >= 0 ? spent : null;
    });
  }

  // the slip the cursor is on (a mainline move labelled inaccuracy, mistake, miss or blunder, with a better move
  // than the one played): { ply, label, best: { uci, san, eval } } | null
  slipAt() {
    if (!this.an || this.vi || !this.ply) return null;
    const p = this.an.plies[this.ply - 1], m = this.main[this.ply - 1];
    if (!p || !SLIPS.includes(p.label) || !p.best?.uci?.length || !p.best.san?.length || p.best.uci[0] === m.uci) return null;
    return { ply: this.ply, label: p.label, best: p.best };
  }

  // under the move list on a slip: the label, "Best was Nf3 (+1.20)." and the better line, each move a button that
  // previews it (h previews its first). Drawn again only when the slip changes, so a click is never lost.
  renderSlip() {
    const box = this.$("[data-slip]");
    if (!box) return;
    const s = this.slipAt(), k = s ? s.ply + " " + s.best.uci.join(" ") : "";
    if (box.dataset.k === k) return;
    box.dataset.k = k;
    box.hidden = !s;
    if (!s) return box.replaceChildren();
    const l = labelOf(s.label), items = numbered(this.fenAt(s.ply - 1), s.best.san);
    box.innerHTML = `<p class="an-slip-h">${labelMark(l.id, "open")}<b class="an-slip-w">${esc(l.word)}</b> <span>${th("analyse.slip.best", { move: { html: `<b>${esc(s.best.san[0])}</b>` }, eval: evalWords(s.best.eval) })}</span></p>` +
      `<p class="an-slip-line" role="group" aria-label="${esc(t("analyse.slip.line"))}" data-tip="${esc(withKey(t("analyse.slip.line"), "h"))}">` +
      items.map((x, i) => `<button class="ep-mv" type="button" tabindex="-1" data-bp="${i + 1}">${x.no ? `<span class="ep-no">${esc(x.no)}</span>` : ""}${esc(x.san)}</button>`).join("") + `</p>`;
  }

  // ── game analysis: this game on the server's queue. The socket says how a job goes (also one another window or
  //    the library started); the queue is asked over HTTP on arrival, on a reconnect and when its shape changes (a
  //    game queued in bulk has no events of its own until it runs) ──
  watch() {
    if (this.mode !== "game" || this.dead) return;
    this.offs = [
      socket.on("analysis", (m) => this.onAnalysis(m)),
      socket.on("queue", (m) => this.onQueue(m)),
      socket.on("open", () => this.syncQueue()),
    ];
    this.syncQueue();
  }
  async syncQueue() {
    const id = this.game.id, seq = ++this.qseq;
    let q;
    try {
      q = await api("/api/analysis/queue");
    } catch {
      return;
    }
    if (this.dead || this.game.id !== id || seq !== this.qseq) return;
    const r = q.running, i = (q.queued || []).indexOf(id);
    if (r?.id === id) return this.setJob({ state: "running", ply: r.ply, plies: r.plies, preset: r.preset, points: r.points });
    if (i >= 0) return this.setJob({ state: "queued", position: i + (r ? 1 : 0), preset: this.job?.preset });
    if (this.job && this.job.state !== "error") {  // it ended while we weren't listening
      this.setJob(null, true);
      this.reload();
    }
  }
  onAnalysis(m) {
    if (this.dead || !m || m.id !== this.game.id) return;
    if (m.state === "queued") {
      this.setJob({ state: "queued", position: this.job?.position ?? 0, preset: m.preset });
      this.syncQueue();  // how many are ahead
    } else if (m.state === "running") this.setJob({ state: "running", ply: m.ply, plies: m.plies, preset: m.preset, points: m.points });
    else if (m.state === "done") {
      this.setJob(null, true);
      this.reload(true);
    } else if (m.state === "error") this.setJob({ state: "error", error: m.error || "", preset: m.preset });
    else if (m.state === "cancelled") this.setJob(null);
  }
  onQueue(m) {
    const shape = (m?.running?.id || "") + " " + (m?.queued ?? "");
    if (this.dead || shape === this.qseen) return;
    this.qseen = shape;
    if (this.job?.state !== "running") this.syncQueue();
  }
  // done: the live graph stays until the finished analysis is loaded (reload), so it never blinks back to the old one
  setJob(job, done = false) {
    const was = this.job?.state;
    this.job = job;
    if (job?.state === "running" && job.points?.length) this.drawGraph();
    else if (this.graphLive && !done) this.drawGraph();
    if (job?.state === "running" && was === "running" && this.updateProgress()) return;
    this.renderReview();
  }

  // the analysis again from the server (a job finished): the same game drawn in place; a game whose moves changed
  // (edited by hand meanwhile) starts again from its new moves, at the same ply
  async reload(announce = false) {
    const id = this.game.id;
    let g;
    try {
      g = await api("/api/games/" + encodeURIComponent(id));
    } catch {
      if (!this.dead && this.graphLive && !this.job) this.drawGraph();  // a live graph doesn't outlast its job
      return;
    }
    if (this.dead || this.game.id !== id) return;
    const start = g.start || START;
    const same = start === this.start && g.plies.length === this.main.length && g.plies.every((p, i) => p.uci === this.main[i].uci);
    this.game = g;
    if (!same) {
      if (this.pv) this.endPreviewQuietly();
      this.start = start;
      this.startPly = startPly(start);
      this.main = g.plies.map((p) => ({ ...p, from: p.uci.slice(0, 2), to: p.uci.slice(2, 4) }));
      this.vr = null;
      this.vi = 0;
      this.ply = Math.min(this.ply, this.main.length);
      this.an = fits(g.analysis, this.main.length);
      this.useAnalysis(g.analysis, g.analysisStale);
      this.draw(false);
    } else this.useAnalysis(g.analysis, g.analysisStale);
    if (announce && this.an) toast(t("analyse.review.ready"));
  }

  // ── game analysis: the section's changing parts ──
  // the button in its head (a): Analyse game, Analyse again (at the depth beside it), Stop while queued or running,
  // Try again after an error; under the head what's happening; the summary; who analysed it; the export
  renderReview() {
    const box = this.$("[data-review]");
    if (!box) return;
    const j = this.job, a = this.an, busy = j && j.state !== "error";
    const go = (cls, act, word, tip) => `<button class="${cls}" type="button" data-go="${act}" data-tip="${esc(withKey(t(tip), "a"))}">${th(word)}</button>`;
    this.$("[data-r-go]").innerHTML = busy ? go("bk", "stop", "analyse.review.stop", "analyse.review.stopTip")
      : j ? go("do", "analyse", "analyse.review.tryAgain", "analyse.review.tryAgainTip")
      : a ? go("bk", "analyse", "analyse.review.again", "analyse.review.againTip")
      : go("do", "analyse", this.stale ? "analyse.review.again" : "analyse.analyseGame", "analyse.review.analyseTip");
    const now = this.$("[data-r-now]");
    now.innerHTML = j?.state === "error" ? `<p class="an-r-err">${esc(j.error)}</p>`
      : j ? this.progressHTML(j)
      : a ? "" : `<p class="an-r-text">${th(this.stale ? "analyse.review.stale" : "analyse.review.none")}</p>`;
    now.hidden = !now.innerHTML;
    const sum = this.$("[data-r-sum]");
    sum.innerHTML = a ? this.summaryHTML() : "";
    sum.hidden = !a;
    const by = this.$("[data-r-by]");
    by.textContent = a ? this.byText() : "";
    by.hidden = !a;
    this.$("[data-r-out]").innerHTML = (a
      ? `<button class="bk" type="button" data-go="download" data-tip="${esc(withKey(t("analyse.review.downloadTip"), "d"))}">${th("analyse.review.download")}</button>` +
        `<button class="bk" type="button" data-go="copy" data-tip="${esc(withKey(t("analyse.review.copyTip"), "c"))}">${th("analyse.review.copy")}</button>`
      : "") + this.exploreHTML();
  }
  progressHTML(j) {
    const run = j.state === "running", p = run && j.plies ? Math.min(1, j.ply / j.plies) : 0;
    const text = run ? this.runningText() : j.position > 0 ? t("analyse.review.queued", { n: j.position }) : t("analyse.review.starting");
    return `<div class="an-prog${run ? "" : " wait"}">` +
      `<p class="an-prog-row"><span class="an-prog-t num" data-prog-t>${esc(text)}</span></p>` +
      `<div class="an-pbar" role="progressbar" aria-label="${esc(t("analyse.gameAnalysis"))}" aria-valuemin="0" aria-valuemax="100"${run ? ` aria-valuenow="${Math.round(p * 100)}"` : ""}><i data-prog-b style="--p: ${p.toFixed(4)}"></i></div></div>`;
  }
  runningText() {
    const j = this.job;
    return t("analyse.review.running", { ply: num(j.ply || 0), plies: num(j.plies || 0), preset: presetWord(j.preset) });
  }
  // a running job's new ply, without drawing the section again (it comes up to 4 times a second)
  updateProgress() {
    const text = this.$("[data-prog-t]"), bar = this.$("[data-prog-b]");
    if (!text || !bar) return false;
    const j = this.job, p = j.plies ? Math.min(1, j.ply / j.plies) : 0;
    text.textContent = this.runningText();
    bar.style.setProperty("--p", p.toFixed(4));
    bar.parentElement.setAttribute("aria-valuenow", String(Math.round(p * 100)));
    return true;
  }
  // per side, one column each: accuracy, accuracy per phase and the estimated performance; beside them (under them
  // when narrow) the label counts, each a button to that side's next move with the label
  summaryHTML() {
    const a = this.an, h = this.game.headers;
    const sides = [["w", "white", h.White || colourName("w")], ["b", "black", h.Black || colourName("b")]];
    const row = (cls, head, tip, cells) => `<tr class="${cls}"><th scope="row"${tip ? ` data-tip="${esc(tip)}"` : ""}>${head}</th>${cells.map((c) => `<td class="num">${c}</td>`).join("")}</tr>`;
    const dash = `<span class="faint">–</span>`;
    const rows = [  // the numbers, then the label counts (rows2)
      row("an-sum-acc", th("analyse.review.accuracy"), t("analyse.review.accuracyTip"), sides.map(([, s]) => (a.accuracy?.[s] == null ? dash : esc(num(a.accuracy[s], 1))))),
    ], rows2 = [];
    for (const [ph, word] of Object.entries(PHASE_WORDS)) {
      const v = sides.map(([, s]) => a.phaseAccuracy?.[s]?.[ph]);
      if (v.every((x) => x == null)) continue;
      rows.push(row("an-sum-ph", esc(word), t("analyse.review.phaseTip", { phase: word }), v.map((x) => (x == null ? dash : esc(num(Math.round(x)))))));
    }
    rows.push(row("an-sum-perf", th("analyse.review.perf"), t("analyse.review.perfTip"), sides.map(([, s]) => (a.perf?.[s] == null ? dash : esc(t("analyse.review.perfValue", { n: a.perf[s] }))))));
    for (const l of LABELS) {
      const n = sides.map(([, s]) => a.counts?.[s]?.[l.id] || 0);
      if (!n[0] && !n[1]) continue;
      rows2.push(row("an-sum-lab", `${labelMark(l.id)}<span>${esc(l.word)}</span>`, `${l.word}: ${l.note}`, n.map((c, i) => (c
        ? `<button class="an-cnt" type="button" data-lab="${l.id}" data-side="${sides[i][0]}" data-tip="${esc(t("analyse.review.jumpTip", { name: sides[i][2], label: l.word }))}">${c}</button>`
        : `<span class="faint">0</span>`))));
    }
    const head = `<thead><tr><td></td>${sides.map(([c, , name]) => `<th scope="col"><span class="an-sum-who">${pieceSVG(c + "K", "an-king")}<span class="an-sum-name">${esc(name)}</span></span></th>`).join("")}</tr></thead>`;
    return `<div class="an-sums"><table class="an-sum">${head}<tbody>${rows.join("")}</tbody></table>` +
      (rows2.length ? `<table class="an-sum an-sum-labs">${head}<tbody>${rows2.join("")}</tbody></table>` : "") + `</div>`;
  }
  // who analysed it, how deep and when: "Stockfish 19 · Quick · 3 Dec 2026"
  byText() {
    const a = this.an, made = /^(\d{4})-(\d\d)-(\d\d)/.exec(a.created || "");
    return t("analyse.review.by", { engine: a.engine || "Stockfish", preset: presetWord(a.preset), date: made ? longDate(`${made[1]}.${made[2]}.${made[3]}`) : "" }).replace(/ · $/, "");
  }

  // ── game analysis: the depth, which is the analysisPreset setting (Settings, auto-analyse and Analyse all use it) ──
  depth() {
    const p = S.settings?.analysisPreset;
    return PRESETS.includes(p) ? p : "standard";
  }
  // the depth on show: picked a moment ago, maybe not saved yet
  shownDepth() {
    return this.$("[data-preset][aria-checked=true]")?.dataset.preset || this.depth();
  }
  // shown at once, then saved; a refusal (setSettings toasts it) puts the switch back
  async setDepth(p, say = false) {
    if (!PRESETS.includes(p)) return;
    this.depthHere(p);
    if (say) toast(t("analyse.depthIs", { preset: presetWord(p) }));
    if (p === this.depth()) return;
    await app.setSettings({ analysisPreset: p });
    if (!this.dead) this.depthHere();
  }
  depthHere(p = this.depth()) {
    for (const b of this.root.querySelectorAll("[data-preset]")) {
      const on = b.dataset.preset === p;  // every one stays reachable with Tab: ← → are the moves' keys here
      b.setAttribute("aria-checked", String(on));
    }
  }
  // q: the next depth, round the three
  nextDepth() {
    const on = this.shownDepth();
    this.setDepth(PRESETS[(PRESETS.indexOf(on) + 1) % PRESETS.length], true);
  }

  // ── game analysis: asking for one (at the depth shown), stopping it, a ──
  // A 409 (no engine to use) opens the install dialog and asks again once it's ready (as Play does).
  async analyse(preset = this.shownDepth(), retried = false) {
    if (this.mode !== "game" || this.asking || this.dead) return;
    this.asking = true;
    const id = this.game.id;
    let r;
    try {
      r = await api(`/api/games/${encodeURIComponent(id)}/analyse`, { method: "POST", body: { preset } });
    } catch (err) {
      this.asking = false;
      if (this.dead) return;
      if (err.status === 409 && !retried) {
        const ok = await ensureEngine("analyse");
        if (this.dead) return;
        if (ok) return this.analyse(preset, true);
      }
      this.setJob({ state: "error", error: err.message, preset });
      return;
    }
    this.asking = false;
    if (this.dead || this.game.id !== id) return;
    if (this.job?.state !== "running") this.setJob({ state: "queued", position: r?.position ?? 0, preset });
  }
  async stopAnalysis() {
    try {
      await api(`/api/games/${encodeURIComponent(this.game.id)}/analyse`, { method: "DELETE" });
    } catch (err) {
      toast(err.message);
      return;
    }
    if (this.dead) return;
    this.setJob(null);
    toast(t("analyse.review.stopped"));
  }
  // a: analyse (again) at the depth shown; queued or running, stop it
  keyAnalyse() {
    if (this.job && this.job.state !== "error") return this.stopAnalysis();
    this.analyse();
  }

  // ── Explore other games from this position (w): the Explorer's Other games, searched at once from the cursor's
  //    position (in a variation too), on the game's own site; "-" (a game played here or imported, the free board)
  //    lets the Explorer choose ──
  explore() {
    const src = this.mode === "game" ? this.game.row?.source : "";
    app.go("explorer", "position", SITES.includes(src) ? src : "-", this.fen);
  }

  // ── game analysis: n / p, the counts, v ──
  nextSlip(dir) {
    if (!this.an) return toast(t(this.stale ? "analyse.review.stale" : "analyse.slip.notYet"));
    if (!this.an.plies.some((p) => SLIPS.includes(p.label))) return toast(t("analyse.slip.noneAtAll"));
    const from = this.vi ? this.vr.at : this.ply;
    for (let k = from + dir; k >= 1 && k <= this.main.length; k += dir) if (SLIPS.includes(this.an.plies[k - 1]?.label)) return this.jump(k);
    toast(t(dir > 0 ? "analyse.slip.noMore" : "analyse.slip.noEarlier"));
  }
  // a side's next move with a label, after the cursor (round to the start again)
  jumpLabel(id, side) {
    const n = this.main.length, from = this.vi ? this.vr.at : this.ply;
    for (let i = 1; i <= n; i++) {
      const k = ((from + i - 1) % n) + 1;
      if (((this.startPly + k) % 2 ? "w" : "b") === side && this.an?.plies[k - 1]?.label === id) return this.jump(k);
    }
  }
  toggleAxis() {
    const m = this.graph.mode() === "win" ? "eval" : "win";
    this.graph.mode(m);
    remember(AXIS, m);
  }

  // ── game analysis: the annotated PGN, downloaded (d) or copied (c) ──
  async pgnText() {
    let res;
    try {
      res = await fetch(`/api/games/${encodeURIComponent(this.game.id)}/pgn?annotated=1`);
    } catch {
      throw new Error(t("app.offline"));
    }
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || res.statusText);
    return res.text();
  }
  async download() {
    if (!this.an) return toast(t(this.stale ? "analyse.review.stale" : "analyse.slip.notYet"));
    let text;
    try {
      text = await this.pgnText();
    } catch (err) {
      return toast(err.message);
    }
    if (this.dead) return;
    const file = this.game.id + ".pgn";
    if (this.blobUrl) URL.revokeObjectURL(this.blobUrl);
    this.blobUrl = URL.createObjectURL(new Blob([text], { type: "application/x-chess-pgn" }));
    const a = document.createElement("a");
    a.href = this.blobUrl;
    a.download = file;
    a.hidden = true;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast(t("analyse.review.downloaded", { file }));
  }
  async copy() {
    if (!this.an) return toast(t(this.stale ? "analyse.review.stale" : "analyse.slip.notYet"));
    let text;
    try {
      text = await this.pgnText();
    } catch (err) {
      return toast(err.message);
    }
    if (this.dead) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return toast(t("analyse.review.cantCopy"));
    }
    toast(t("analyse.review.copied"));
  }

  // ── delete: asks first, then the file goes to the data folder's trash ──
  // the star beside Moves: the game a favourite or not (POST /api/games/favourite, one id)
  starHTML() {
    const on = !!this.game?.row?.favourite, tip = t(on ? "library.fav.on" : "library.fav.off");
    return `<button class="lib-star an-star${on ? " on" : ""}" type="button" data-go="star" aria-pressed="${on}" aria-label="${esc(tip)}" data-tip="${esc(withKey(tip, "s"))}">${on ? "★" : "☆"}</button>`;
  }
  async star() {
    if (this.mode !== "game" || !this.game.row) return;
    const g = this.game, on = !g.row.favourite;
    try {
      await api("/api/games/favourite", { method: "POST", body: { ids: [g.id], favourite: on } });
    } catch (err) {
      return toast(err.message);
    }
    if (this.dead || this.game !== g) return;
    g.row.favourite = on;
    this.$("[data-go=star]")?.replaceWith(Object.assign(document.createElement("template"), { innerHTML: this.starHTML() }).content);
    toast(t(on ? "library.fav.added" : "library.fav.removed"));
  }
  async remove() {
    if (this.mode !== "game") return;
    const g = this.game, h = g.headers;
    // a game synced from an account in Live sync stays: the toast says how to let it go (no question first)
    if (g.row?.synced) return this.syncedSay(g.row.account);
    const who = { white: h.White || t("app.white"), black: h.Black || t("app.black"), date: longDate(g.row?.date) };
    const yes = await ask(t("analyse.deleteTitle"), t(who.date ? "analyse.deleteText" : "analyse.deleteTextNoDate", who), t("analyse.delete"), "do del");
    if (!yes || this.dead || this.game?.id !== g.id) return;
    try {
      await api("/api/games/" + encodeURIComponent(g.id), { method: "DELETE" });
    } catch (err) {
      toast(err.message);
      return;
    }
    // the view may have moved to another game while the request was in flight
    if (this.dead || this.game?.id !== g.id) return;
    toast(t("analyse.deleted"));
    keep(null);
    app.go("library");
  }
  // "lichess:z_sl" → the account as Live sync spells it (GET /api/players), in the toast
  async syncedSay(account) {
    const [site, user] = String(account || "").split(":");
    let name = user || "?";
    try {
      const res = await api("/api/players");
      const p = (res.players || []).find((x) => x.site === site && x.name.toLowerCase() === user);
      if (p) name = p.name;
    } catch { /* the lower-case name will do */ }
    if (!this.dead) syncedToast([{ site, name }]);
  }
  editHere() {
    app.go("editor", this.fen);
  }
  playFromHere() {
    if (this.mode === "free") app.go("play", "fen", this.fen);
  }

  // ── events ──
  bind() {
    this.onClick = (e) => {
      const go = e.target.closest("[data-go]")?.dataset.go;
      const acts = { start: () => this.first(), prev: () => this.prev(), next: () => this.next(), end: () => this.last(), flip: () => this.flip(),
        arrows: () => this.toggleArrows(), back: () => this.backToGame(), delete: () => this.remove(), star: () => this.star(), play: () => this.playFromHere(), edit: () => this.editHere(),
        pvback: () => this.endPreview(), analyse: () => this.analyse(), stop: () => this.stopAnalysis(), download: () => this.download(), copy: () => this.copy(),
        explore: () => this.explore() };
      if (go && acts[go]) return acts[go]();
      const dep = e.target.closest("[data-preset]");
      if (dep) return this.setDepth(dep.dataset.preset);
      const bp = e.target.closest("[data-bp]");
      if (bp) return this.previewBest(+bp.dataset.bp);
      const cnt = e.target.closest("[data-lab]");
      if (cnt) return this.jumpLabel(cnt.dataset.lab, cnt.dataset.side);
      const t = e.target.closest("[data-tab]");
      if (t) this.tab(t.dataset.tab);
    };
    this.root.addEventListener("click", this.onClick);
    this.onChange = (e) => { if (e.target.matches("[data-eng-toggle]")) this.toggleEngine(e.target.checked); };
    this.root.addEventListener("change", this.onChange);
    // a window out of sight doesn't keep a core busy: its analysis stops, and starts again when it's back
    this.onVis = () => {
      const e = this.eng;
      if (!this.engOn) return;
      if (document.visibilityState === "hidden" && e.sent) {
        socket.send({ t: "live.stop" });
        e.sent = null;
        e.paused = true;
      } else if (document.visibilityState === "visible" && e.paused) {
        e.paused = false;
        this.send();
      }
    };
    document.addEventListener("visibilitychange", this.onVis);
    // A click or drag on the board focuses it, and a focused board keeps ← → for its own cursor. After a pointer
    // move, give the keys back to the view so ← → step again; a board reached with Tab keeps them.
    this.onUp = () => {
      clearTimeout(this.upT);
      this.upT = setTimeout(() => { if (this.boardHost.contains(document.activeElement)) document.activeElement.blur(); });
    };
    this.boardHost.addEventListener("pointerup", this.onUp);
    this.onSettings = () => {
      this.b.setOptions({ coords: S.settings.coords, legalDots: S.settings.legalDots, promote: S.settings.autoQueen ? () => "q" : undefined });
      this.depthHere();  // the depth as saved
    };
    document.addEventListener("settings", this.onSettings);
  }

  destroy() {
    clearTimeout(this.bookT);
    clearTimeout(this.upT);
    if (!this.b) { this.dead = true; return; }
    this.engineStop();  // live.stop, and every socket and status handler off
    this.dead = true;
    this.root.removeEventListener("click", this.onClick);
    this.root.removeEventListener("change", this.onChange);
    this.boardHost.removeEventListener("pointerup", this.onUp);
    document.removeEventListener("settings", this.onSettings);
    document.removeEventListener("visibilitychange", this.onVis);
    this.b.destroy();
    this.ml.destroy();
    this.bar.destroy();
    this.panel.destroy();
    for (const off of this.offs) off();  // the analysis and queue handlers
    this.offs = [];
    this.graph?.destroy();
    if (this.blobUrl) URL.revokeObjectURL(this.blobUrl);
  }
}

// ── a game's words from its data: the speed ("blitz") and the PGN's Termination ("Time forfeit"), in this
//    language when the catalog knows them (analyse.speed.<speed>, analyse.termination.<termination in camelCase>) ──
const speedWord = (sp) => (sp && has("analyse.speed." + sp) ? t("analyse.speed." + sp) : sp || "");
function terminationWord(term) {
  const low = term.toLowerCase(), k = "analyse.termination." + low.replace(/ (\w)/g, (_, c) => c.toUpperCase());
  return has(k) ? t(k) : low;
}

// ── game analysis's words and checks ──
const PHASE_WORDS = { opening: t("analyse.graph.opening"), middlegame: t("analyse.graph.middlegame"), endgame: t("analyse.graph.endgame") };
const PRESET_WORDS = { quick: t("analyse.preset.quick"), standard: t("analyse.preset.standard"), deep: t("analyse.preset.deep") };
const PRESET_NOTES = { quick: t("analyse.presetNote.quick"), standard: t("analyse.presetNote.standard"), deep: t("analyse.presetNote.deep") };
const presetWord = (p) => PRESET_WORDS[p] || p || "";
const presetNote = (p) => PRESET_NOTES[p] || "";
// an analysis that fits the game's mainline (one ply each), else none
const fits = (an, n) => (an && Array.isArray(an.plies) && an.plies.length === n ? an : null);
// a saved eval from White's side in words: "+1.20", "−M3", "#" (a mate written as cp is read as a mate)
function evalWords(e) {
  const s = evalScore(e);
  return s ? scoreText(s) : "–";
}
// a line of UCI moves from fen, as far as it's legal: [{ san, uci, fen, from, to }]
// a move of a line made a mainline move (as the server sends a game's), for a free board's line or a variation
const blank = (m) => ({ ...m, clock: null, comment: "", book: false, opening: null });
function lineMoves(fen, ucis) {
  const c = new Chess(fen), moves = [];
  for (const u of ucis || []) {
    let m;
    try { m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; }
    moves.push({ san: m.san, uci: u, fen: c.fen(), from: m.from, to: m.to });
  }
  return moves;
}

// ── material ──
function counts(fen) {
  const c = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const ch of fen.split(" ")[0]) {
    const t = ch.toLowerCase();
    if (t in VALUE) c[ch === t ? "b" : "w"][t]++;
  }
  return c;
}
// what side has captured since the start position (so a set-up position counts from its own material), and its lead
function material(startFen, fen, side) {
  const s = counts(startFen), n = counts(fen), them = side === "w" ? "b" : "w";
  const caps = [];
  for (const t of ["q", "r", "b", "n", "p"]) for (let i = 0; i < s[them][t] - n[them][t]; i++) caps.push(t);
  const sum = (c) => Object.entries(c).reduce((a, [t, k]) => a + VALUE[t] * k, 0);
  const adv = (sum(n[side]) - sum(n[them])) - (sum(s[side]) - sum(s[them]));
  return { caps, adv };
}

// ── the keys (registered once; they act on the analysis on screen) ──
const on = (fn) => () => view?.b && fn(view);
const G = t("app.view.analyse");
key({ keys: ["ArrowLeft"], label: t("analyse.key.prev"), group: G, view: "analyse", run: on((a) => (a.pv ? a.pvStep(-1) : a.prev())) });
key({ keys: ["ArrowRight"], label: t("analyse.key.next"), group: G, view: "analyse", run: on((a) => (a.pv ? a.pvStep(1) : a.next())) });
key({ keys: ["ArrowUp", "Home"], label: t("analyse.start"), group: G, view: "analyse", run: on((a) => a.first()) });
key({ keys: ["ArrowDown", "End"], label: t("analyse.end"), group: G, view: "analyse", run: on((a) => a.last()) });
key({ keys: ["f"], label: t("analyse.flipTip"), group: G, view: "analyse", run: on((a) => a.flip()) });
key({ keys: ["x"], label: t("analyse.key.arrows"), group: G, view: "analyse", run: on((a) => a.toggleArrows()) });
key({ keys: ["e"], label: t("analyse.eng.toggle"), group: G, view: "analyse", run: on((a) => a.toggleEngine()) });
key({ keys: ["l"], label: t("analyse.key.line"), group: G, view: "analyse", when: () => !!view?.panel?.line(0) && view.eng.at === view.fen, run: on((a) => (a.pv ? a.endPreview() : a.preview(0, 1, a.panel.line(0)))) });
key({ keys: ["Escape"], label: t("analyse.key.pvBack"), group: G, view: "analyse", when: () => !!view?.pv, run: on((a) => a.endPreview()) });
key({ keys: ["r"], label: t("analyse.key.takeBack"), group: G, view: "analyse", when: () => ["replaced", "error"].includes(view?.eng.state) && view.engOn, run: on((a) => a.takeBack()) });
key({ keys: ["i"], label: t("analyse.eng.install"), group: G, view: "analyse", when: () => ["missing", "installing"].includes(view?.eng.state) && view.engOn, run: on((a) => a.install()) });
key({ keys: ["b"], label: t("analyse.key.tab"), group: G, view: "analyse", run: on((a) => { a.tab(a.tabName === "book" ? "engine" : "book"); a.$(".an-tools").scrollIntoView({ block: "nearest", behavior: motion() === "off" ? "instant" : "smooth" }); }) });
key({ keys: ["Backspace"], label: t("analyse.key.back"), group: G, view: "analyse", when: () => !!view?.vi, run: on((a) => a.backToGame()) });
key({ keys: ["Delete"], label: t("analyse.deleteTip"), group: G, view: "analyse", when: () => view?.mode === "game", run: on((a) => a.remove()) });
key({ keys: ["o"], label: t("analyse.key.edit"), group: G, view: "analyse", run: on((a) => a.editHere()) });
key({ keys: ["s"], label: t("analyse.key.fav"), group: G, view: "analyse", when: () => view?.mode === "game", run: on((a) => a.star()) });
key({ keys: ["z"], label: t("analyse.key.new"), group: G, view: "analyse", run: () => view && newAnalysis(view.root) });
key({ keys: ["w"], label: t("analyse.key.explore"), group: G, view: "analyse", run: on((a) => a.explore()) });
// game analysis
const inGame = () => view?.mode === "game";
key({ keys: ["a"], label: t("analyse.key.analyse"), group: G, view: "analyse", when: inGame, run: on((a) => a.keyAnalyse()) });
key({ keys: ["q"], label: t("analyse.key.depth"), group: G, view: "analyse", when: inGame, run: on((a) => a.nextDepth()) });
key({ keys: ["n"], label: t("analyse.key.nextSlip"), group: G, view: "analyse", when: inGame, run: on((a) => a.nextSlip(1)) });
key({ keys: ["p"], label: t("analyse.key.prevSlip"), group: G, view: "analyse", when: inGame, run: on((a) => a.nextSlip(-1)) });
key({ keys: ["h"], label: t("analyse.key.bestLine"), group: G, view: "analyse", when: () => !!view?.b && !!view.slipAt(), run: on((a) => (a.pv?.src === "best" ? a.endPreview() : a.previewBest(1))) });
key({ keys: ["v"], label: t("analyse.key.axis"), group: G, view: "analyse", when: () => !!view?.graph, run: on((a) => a.toggleAxis()) });
key({ keys: ["d"], label: t("analyse.key.download"), group: G, view: "analyse", when: inGame, run: on((a) => a.download()) });
key({ keys: ["c"], label: t("analyse.key.copy"), group: G, view: "analyse", when: inGame, run: on((a) => a.copy()) });
key({ keys: ["g"], label: t("analyse.key.play"), group: G, view: "analyse", when: () => view?.mode === "free", run: on((a) => a.playFromHere()) });
