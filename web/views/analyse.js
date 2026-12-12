// Analyse: one game, move by move (#/analyse/<id>, or #/analyse/<id>/<ply> at a move), or a free board (#/analyse, #/analyse/fen/<FEN>). The board
// steps through the mainline; a move made on it starts a variation in memory, shown faint under the move it replaces.
// The live engine (on or off, remembered) analyses whatever is on the board: the eval bar beside it, the top three lines in
// the Engine tab (a move in a line previews that position), the best move as a green arrow and the second as a faint
// one. The Book tab has the offline opening name and, under it, Lichess's explorer (M6): the games that reached the
// position, with each move's record, from the masters database or Lichess's own (signed in, filtered by speed and
// rating); a move's row plays it, and hovering one draws it as an arrow.
//
// Analyse remembers what it shows (the game and its ply, or the free board's moves, and the variation explored):
// leaving it and coming back to #/analyse (its tab) shows the same again, also after a reload. [ New
// analysis ], in the top bar's middle, forgets it all: the free board at the start position. Explore other games
// from this position opens the Explorer's Other games on the board's position.
//
// Game analysis (M4, a game only) is one section under the board. Its head has the depth (Quick / Standard /
// Extensive: the analysisPreset setting itself) and [ Analyse game ], which starts the game at once on the server's
// analysis queue (a game being analysed goes back in the line behind it; queued behind others, [ Analyse now ] does
// the same); its progress comes over the socket, also when another window or the library started it, and a
// finished analysis is loaded in place (the cursor, the variation and a preview stay). Analysed, every move has its
// label (the move list's marks and the board's badge), the eval graph shows the game (hovering previews a position, a
// click jumps), the summary under it sums each side up (accuracy, accuracy per phase, an estimated performance, label
// counts), and on a slip (an inaccuracy, mistake, miss or blunder) the better move is an arrow in the label's colour,
// wavy like every engine arrow. The summary's label counts go to the next slip of each kind; the PGN with the
// analysis can be downloaded or copied. The keys: ← → step, ↑ ↓ (Home, End) go to the start and the end, F flips the
// board, Esc ends a preview.
//
// This file is the view: the board and the cursor, the variation, previewing a line, the opening, the game's actions
// and the keys. Its helpers, each drawn into its part of the page and reading what it needs from the view: game
// analysis is analysereview.js (Review), the Book tab analysebook.js (BookTab; its studies and Wikibooks page
// analysestudy.js (BookStudy)), the players' strips above and below the board analysestrips.js, the game's own
// details under it analyseheaders.js, an imported game's own tree in place of the move list analysetree.js
// (TreeMoves). The live engine is web/liveengine.js (LiveEngine), shared with the Study reader.
import { app, ANALYSE_PLACE, boardPrefs, fairLocked } from "../state.js";
import { api, esc, motion, toast, ask, key, withKey, stored } from "../ui.js";
import { Chess } from "../vendor/chess.js";
import { Board } from "../board/board.js";
import { MoveList } from "../analysis/movelist.js";
import { label as labelOf } from "../analysis/labels.js";
import { LiveEngine } from "../liveengine.js";
import { Review, reviewHTML } from "./analysereview.js";
import { BookStudy } from "./analysestudy.js";
import { BookTab, uciParts } from "./analysebook.js";
import { headersHTML } from "./analyseheaders.js";
import { stripHTML, clockOf } from "./analysestrips.js";
import { TreeMoves } from "./analysetree.js";
import { START, isStart, fullFen, startPly, checkSquare, pinned, checkPosition, replayLine } from "../position.js";
import { longDate } from "../words.js";
import { syncedToast } from "../accounts.js";
import { boardKeysBack } from "../board/keysback.js";
import { t, th } from "../i18n/i18n.js";

const NAMED_PLIES = 40;  // the openings list's longest line is 36 plies: past this nothing has a name
const SITES = ["lichess", "chesscom"];          // a game's source the Explorer can search; any other is "-"

// the tab on show, remembered by this browser (the engine's on or off and the graph's axis are live.js's and review.js's)
const TAB = "ericscastle.analyse.tab";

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
  root.innerHTML = `<section class="pad bp-wait"><p class="lede faint">${th("analyse.opening")}</p></section>`;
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

// [ New analysis ]: everything kept forgotten, the free board at the start position. Picked, so a new history
// entry: Back goes to the game left.
function newAnalysis(root) {
  keep(null);
  view?.destroy();
  app.setArgs([]);
  open(root, [], false);
}
function newButton(root) {
  const b = document.createElement("button");
  b.className = "do go an-new";  // an outlined box: starting afresh is a thing to do, not a quiet aside
  b.type = "button";
  b.textContent = t("analyse.new");
  b.dataset.tip = t("analyse.newTip");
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
    this.saved = [];      // the game's saved variations (the payload's), as { at, moves: [same shape as main] }
    this.vrFrom = null;   // the saved variation the current one is (its index), or null
    this.vrBase = [];     // its moves when it was taken, as UCI: another line is unsaved
    this.arrowsOn = true; // the user's right-button arrows shown
    this.looks = new Map();  // FEN → the openings lookup (a promise), so stepping back and forth asks once
    // the Book tab (analysebook.js): its choices, the explorer's answers and the Lichess account
    this.book = new BookTab(this, new BookStudy(() => !this.dead));
    this.pv = null;       // previewing an engine line: { fen, line, ply, moves: [same shape as main] }; the cursor stays
    this.peeking = false; // the graph's hovered move is on the board (the cursor stays)
    this.live = null;     // the live engine (LiveEngine), once the page is drawn
    this.review = null;   // game analysis (Review), a game only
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
    this.saved = savedVariations(g);
    this.place(k);
    this.build(k?.orientation === "black" ? "black" : "white");
    this.review.watch();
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
    this.followSaved();
  }
  // save(): what's on show, kept for the way back (on every draw: the cursor, a move made, a flip)
  save() {
    if (this.dead || !this.b) return;
    const vr = this.vr && { at: this.vr.at, moves: this.vr.moves.map((m) => m.uci) };
    const at = { ply: this.ply, vr, vi: this.vi, orientation: this.b.orientation };
    keep(this.mode === "game" ? { kind: "game", id: this.game.id, ...at } : { kind: "free", start: this.start, main: this.main.map((m) => m.uci), ...at });
  }

  // ── the game's saved variations: the current one is one of them while its moves are unchanged ──
  followSaved() {
    this.vrFrom = null;
    this.vrBase = [];
    if (!this.vr) return;
    const uci = this.vr.moves.map((m) => m.uci);
    const i = this.saved.findIndex((v) => v.at === this.vr.at && v.moves.length === uci.length && v.moves.every((m, j) => m.uci === uci[j]));
    if (i >= 0) {
      this.vrFrom = i;
      this.vrBase = uci;
    }
  }
  dirty() {
    if (this.vrFrom == null) return true;
    return this.vr.moves.length !== this.vrBase.length || this.vr.moves.some((m, i) => m.uci !== this.vrBase[i]);
  }

  missing(msg) {
    this.root.innerHTML = `<section class="pad bp-wait"><p class="empty-big">${esc(msg)}</p>
      <p class="row"><a class="bk" href="#/library" data-tip="${esc(t("app.view.library"))}">${th("app.view.library")}</a><button class="bk" type="button" data-new data-tip="${esc(t("analyse.freeTip"))}">${th("analyse.freeBoard")}</button></p></section>`;
    this.root.querySelector("[data-new]").addEventListener("click", () => newAnalysis(this.root));  // #/analyse would be the place kept
  }

  // ── the page ──
  build(orientation = "white") {
    const g = this.game;
    this.root.innerHTML = `
      <section class="bp">
        <div class="bp-left">
          <div class="bp-col">
            <div class="an-strip" data-strip="top"></div>
            <div class="bp-bwrap"><div class="bp-eval" data-evalbar data-tip="${esc(t("analyse.evalTip"))}"></div><div class="bp-board" data-board></div></div>
            <div class="an-strip" data-strip="bottom"></div>
            <p class="row bp-ctl">
              <button class="bk" type="button" data-go="start" data-tip="${esc(t("analyse.start"))}" aria-label="${esc(t("analyse.start"))}">⇤</button>
              <button class="bk" type="button" data-go="prev" data-tip="${esc(t("analyse.prev"))}" aria-label="${esc(t("analyse.prev"))}">←</button>
              <button class="bk" type="button" data-go="next" data-tip="${esc(t("analyse.next"))}" aria-label="${esc(t("analyse.next"))}">→</button>
              <button class="bk" type="button" data-go="end" data-tip="${esc(t("analyse.end"))}" aria-label="${esc(t("analyse.end"))}">⇥</button>
              <button class="bk" type="button" data-go="flip" data-tip="${esc(withKey(t("analyse.flipTip"), "f"))}">${th("analyse.flip")}</button>
              <button class="bk" type="button" data-go="arrows" aria-pressed="true" data-tip="${esc(t("analyse.arrowsTip"))}">${th("analyse.arrows")}</button>
            </p>
          </div>
        </div>
        <div class="bp-side an-side">
          <p class="an-new-row" data-newrow></p>
          <div class="an-h-moves"><h2 class="an-h">${th("analyse.moves")}</h2>${g ? this.starHTML() : ""}</div>
          <p class="an-open" data-open aria-live="polite">&nbsp;</p>
          <div class="an-moves" data-moves></div>
          <p class="row an-var-row" data-varrow hidden><span class="faint">${th("analyse.exploring")}</span>
            <button class="bk" type="button" data-go="back" data-tip="${esc(t(this.mode === "game" ? "analyse.backToGameTip" : "analyse.backToMainTip"))}">${th(this.mode === "game" ? "analyse.backToGame" : "analyse.backToMain")}</button></p>
          <p class="row an-var-row" data-pvrow hidden><span class="faint" data-pvtext></span>
            <button class="bk" type="button" data-go="pvback" data-tip="${esc(t("analyse.pvBackTip"))}">${th("analyse.pvBack")}</button></p>
          <p class="an-note" data-note hidden></p>
          <div class="bp-tools">
            <div class="bp-tabs" role="tablist" aria-label="${esc(t("analyse.tabs"))}">
              <button class="bp-tab" type="button" role="tab" aria-selected="false" aria-controls="an-engine" id="an-tab-engine" data-tab="engine" data-tip="${esc(t("analyse.tab.engineTip"))}">${th("analyse.tab.engine")}</button>
              <button class="bp-tab" type="button" role="tab" aria-selected="false" aria-controls="an-book" id="an-tab-book" data-tab="book" data-tip="${esc(t("analyse.tab.bookTip"))}">${th("analyse.tab.book")}</button>
            </div>
          </div>
          <div class="bp-engine" id="an-engine" role="tabpanel" aria-labelledby="an-tab-engine" data-engine>
            <label class="check bp-eng-on" data-tip="${esc(t("analyse.eng.toggle"))}"><input type="checkbox" data-eng-toggle> <span data-eng-name>Stockfish</span></label>
            <div data-ep></div>
          </div>
          <div class="an-book" id="an-book" role="tabpanel" aria-labelledby="an-tab-book" data-book hidden></div>
          ${g ? "" : this.freeHTML()}
        </div>
        ${g ? `<div class="an-wide">
          ${reviewHTML()}
          ${headersHTML(g)}
        </div>` : ""}
      </section>`;
    this.$ = (s) => this.root.querySelector(s);
    this.boardHost = this.$("[data-board]");
    this.b = new Board(this.boardHost, {
      orientation,
      ...boardPrefs(),
      interactive: true,
      movable: null,
      dests: (sq) => this.pos.moves({ square: sq, verbose: true }).map((m) => m.to),
      pinned: (sq) => pinned(this.pos, sq),
      onMove: (from, to, promotion) => this.played(from, to, promotion),
    });
    this.ml = new MoveList(this.$("[data-moves]"), {
      onPick: (ply) => this.jump(ply),
      onPickVariation: (v, i) => this.pickVariation(v, i),
      onVariationAction: (v, kind) => (kind === "save" ? this.saveVariation() : kind === "remove" ? this.removeVariation() : null),
    });
    // a game with its own variations and comments: its tree in place of the move list (analysetree.js)
    this.tm = new TreeMoves(this.$("[data-moves]"), {
      tree: () => (this.mode === "game" ? this.game?.tree : null),
      cursor: () => ({ ply: this.ply, vr: this.vr, vi: this.vi, rav: this.vrFrom != null ? this.saved[this.vrFrom]?.n : 0 }),
      saved: () => this.saved,
      labels: () => this.main.map((_, i) => this.labelAt(i + 1) || ""),
      jump: (k) => this.jump(k),
      jumpSaved: (i, n) => this.jumpSaved(i, n),
      enterLine: (at, nodes, vi) => this.enterLine(at, nodes, vi),
      removeVariation: (i, leave) => this.removeVariation(i, leave),
    });
    this.live = new LiveEngine(
      { bar: this.$("[data-evalbar]"), panel: this.$("[data-ep]"), toggle: this.$("[data-eng-toggle]"), name: this.$("[data-eng-name]") },
      { fen: () => this.fen, previewing: () => !!this.pv, endPreview: () => this.endPreview(), arrows: (o) => this.arrowsHere(o), showTab: () => this.tab("engine") },
      { orientation, onPreview: (i, ply, line) => this.preview(i, ply, line) });
    this.startPly = startPly(this.start);
    if (g) this.review = new Review(this);
    this.renderMoves();
    this.$("[data-newrow]").append(newButton(this.root));
    this.bind();
    this.tab(stored.text(TAB, "engine"), false);
    this.live.begin();
    this.draw(false);
    // the address names what's on show (#/analyse alone came back to it): a reload, back and forward find it again
    app.setArgs(this.mode === "game" ? [g.id] : isStart(this.start) ? [] : ["fen", this.start], { replace: true });
  }

  freeHTML() {
    return `
      <section class="an-info">
        <p class="an-hint">${th("analyse.freeHint")}</p>
        <p class="row"><a class="bk" href="#/library" data-tip="${esc(t("app.view.library"))}">${th("app.view.library")}</a>
          <button class="bk" type="button" data-go="play" data-tip="${esc(t("analyse.playTip"))}">${th("analyse.play")}</button>
          <button class="bk" type="button" data-go="edit" data-tip="${esc(t("analyse.editTip"))}">${th("analyse.edit")}</button></p>
        <p class="row an-out">${this.exploreHTML()}</p>
      </section>`;
  }
  exploreHTML() {
    return `<button class="bk an-explore" type="button" data-go="explore" data-tip="${esc(t("analyse.exploreTip"))}">${th("analyse.explore")}</button>`;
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
    this.markCursor();
    this.review?.cursor();
    this.$("[data-varrow]").hidden = !this.vi;
    this.strips();
    this.note();
    this.opening();
    this.book.draw();
    this.live.here();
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
  // a mainline move's label: the analysis's, else Book from the openings list (0: the start has none). While a Lichess
  // game is in progress the book labels are hidden (the book is an aid); a saved analysis's labels stay.
  labelAt(k) {
    if (!k) return null;
    const an = this.review?.an;
    if (an) return an.plies[k - 1]?.label || null;
    if (fairLocked()) return null;
    return this.main[k - 1]?.book ? "book" : null;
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
  // jumpSaved(n, i): into the game's n-th saved variation, at its move i (it becomes the current one)
  jumpSaved(n, i) {
    const v = this.saved[n];
    if (!v) return;
    this.vr = { at: v.at, moves: v.moves.slice() };
    this.vrFrom = n;
    this.vrBase = v.moves.map((m) => m.uci);
    this.ply = v.at;
    this.vi = Math.max(1, Math.min(i, v.moves.length));
    this.renderMoves();
    this.draw();
  }
  // enterLine(at, nodes, vi): the cursor into an unsaved line of tree nodes, leaving mainline ply `at`, at its vi-th move
  enterLine(at, nodes, vi) {
    this.vr = { at, moves: nodes.map((n) => blank({ san: n.san, uci: n.uci, fen: n.fen, from: n.uci.slice(0, 2), to: n.uci.slice(2, 4) })) };
    this.vi = vi;
    this.ply = at;
    this.followSaved();
    this.renderMoves();
    this.draw();
  }
  // pickVariation(v, i): a move of the move list's v-th variation row: the current one, or a saved one (which
  // becomes the current one)
  pickVariation(v, i) {
    const row = this.varRows?.[v];
    if (!row) return;
    if (row.current) return this.jumpVar(i);
    if (row.n != null) this.jumpSaved(row.n, i);
  }
  backToGame() {
    if (!this.vi) return;
    this.vi = 0;
    this.draw();
  }
  flip() {
    this.b.flip();
    this.live.bar.orient(this.b.orientation);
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
    this.vrFrom = null;
    this.vrBase = [];
    this.vi = 1;
    return true;
  }

  // ── saving the variation into the game's PGN (a game only) ──
  async saveVariation() {
    if (this.mode !== "game" || !this.vr) return;
    if (this.vr.at >= this.main.length) return toast(t("analyse.var.atEnd"));
    const id = this.game.id, at = this.vr.at, moves = this.vr.moves.map((m) => m.uci), old = this.vrFrom;
    let g;
    try {
      g = await api(`/api/games/${encodeURIComponent(id)}/variations`, { method: "POST", body: { at, moves } });
    } catch (err) {
      return toast(err.message);
    }
    if (this.dead || this.game?.id !== id) return;
    if (old != null) {
      // a saved one grown into another line: the old one is replaced, not left beside it
      try {
        g = await api(`/api/games/${encodeURIComponent(id)}/variations/${this.saved[old].n}`, { method: "DELETE" });
      } catch (err) {
        toast(err.message);
      }
    }
    if (this.dead || this.game?.id !== id) return;
    this.applyGame(g);
    toast(t("analyse.var.saved"));
  }
  // removeVariation(i): the i-th saved variation (the current one by default) out of the PGN; leave: the cursor goes
  // back to the game (when it is in that variation, as it is by default)
  async removeVariation(i = this.vrFrom, leave = i === this.vrFrom) {
    if (this.mode !== "game" || i == null || !this.saved[i]) return;
    const yes = await ask(t("analyse.var.removeTitle"), t("analyse.var.removeText"), t("analyse.var.remove"), "do stop");
    if (!yes || this.dead) return;
    const id = this.game.id, n = this.saved[i].n, at = this.saved[i].at;
    let g;
    try {
      g = await api(`/api/games/${encodeURIComponent(id)}/variations/${n}`, { method: "DELETE" });
    } catch (err) {
      return toast(err.message);
    }
    if (this.dead || this.game?.id !== id) return;
    if (leave) {
      this.vr = null;
      this.vi = 0;
      this.vrFrom = null;
      this.vrBase = [];
      this.ply = Math.min(at, this.main.length);
    }
    this.applyGame(g);
    this.draw(false);
    toast(t("analyse.var.removed"));
  }
  // applyGame(g): the game payload after a variation was saved or removed, drawn in place: the cursor, the
  // variation and the place kept stay.
  applyGame(g) {
    this.game = g;
    this.saved = savedVariations(g);
    this.followSaved();
    this.renderMoves();
    this.markCursor(true);
    this.save();
  }

  // ── previewing an engine line: the board shows the line's position after move `ply`; the cursor stays ──
  preview(i, ply, line) {
    if (this.live.at !== this.fen) return;  // the lines on show are for another position
    const moves = lineMoves(this.fen, line.uci.slice(0, this.live.panel.plies));  // as far as the panel shows the line
    if (!moves.length) return;
    this.pv = { fen: this.fen, line: i, ply: Math.max(1, Math.min(ply, moves.length)), moves };
    this.drawPreview();
  }
  drawPreview() {
    const { line, ply, moves } = this.pv, m = moves[ply - 1];
    this.peeking = false;
    this.pos = new Chess(m.fen);
    this.b.set(m.fen, { lastMove: [m.from, m.to], check: checkSquare(this.pos), animate: true });
    this.b.arrows([]);  // the engine's arrows are about the position, not the preview
    this.b.setOptions({ movable: this.pos.turn() === "w" ? "white" : "black" });
    this.live.panel.preview(line, ply);
    const fen = this.pv.fen.split(" "), first = fen[1] === "b", n = (+fen[5] || 1) + Math.floor((ply - 1 + (first ? 1 : 0)) / 2);
    const white = (ply % 2 === 1) !== first, move = `${n}${white ? "." : "…"} ${m.san}`;
    this.$("[data-pvtext]").textContent = t("analyse.previewing", { line: line + 1, move });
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
    this.live.panel.preview(null);
    this.$("[data-pvrow]").hidden = true;
  }

  // ── the move list, and the variations under the moves they replace ──
  // With the game's tree on show the MoveList has no mainline and no saved variation, only the row of the line being
  // explored (hidden when there is none).
  renderMoves() {
    this.tm.sync();
    const tree = this.tm.on;
    this.ml.set(tree ? [] : this.main.map((p, i) => ({ san: p.san, label: this.labelAt(i + 1) })), this.startPly);
    this.varRows = this.variationRows();
    this.ml.variations(this.varRows);
    this.ml.root.hidden = tree && !this.varRows.length;
  }
  // markCursor(instant): the cursor's move inked in the tree, or in the move list. With a tree the list inks only the
  // exploring row's move, and only when the tree doesn't have the one on show.
  markCursor(instant = false) {
    if (!this.tm.on) return this.ml.current(this.vi ? this.vr.at : this.ply, this.vi, instant);
    this.ml.current(0, this.tm.cursor() ? 0 : this.vi, true);
  }
  // variationRows(): the saved variations, and the current one (with Save or Remove) in place of the saved one it is.
  // The rows onPickVariation indexes into. With a tree: only the current one, and not when the tree has all of it.
  variationRows() {
    const list = [], tree = this.tm.on;
    this.saved.forEach((v, i) => {
      if (tree || (this.vr && i === this.vrFrom)) return;  // in the tree; or drawn as the current one
      list.push({ at: v.at, plies: v.moves, saved: true, n: i });
    });
    if (this.vr && !(tree && this.tm.inTree(this.vr))) {
      const actions = [];
      if (this.mode === "game") {
        if (this.dirty()) actions.push({ kind: "save", label: t("analyse.var.save"), tip: t("analyse.var.save") });
        else if (this.vrFrom != null) actions.push({ kind: "remove", label: t("analyse.var.remove"), tip: t("analyse.var.remove") });
      }
      list.push({ at: this.vr.at, plies: this.vr.moves, current: true, saved: this.vrFrom != null && !this.dirty(), actions });
    }
    return list;
  }

  // ── the players above and below the board: name, Elo, captured material and the clock at this ply
  //    (analysestrips.js draws them) ──
  strips() {
    const flipped = this.b.orientation === "black";
    const fill = (where, side) => {
      const s = this.$(`[data-strip="${where}"]`);
      s.innerHTML = stripHTML(side, { headers: this.game?.headers || {}, start: this.start, boardFen: this.boardFen, turn: this.pos.turn() === side, clock: this.clockAt(side) });
    };
    fill("top", flipped ? "w" : "b");
    fill("bottom", flipped ? "b" : "w");
  }
  // the clock a side had at the cursor: from the last move it made, else the time control's start
  clockAt(side) {
    return clockOf(side, { mode: this.mode, main: this.main, start: this.start, ply: this.ply, vi: this.vi, vr: this.vr, base: this.game?.row?.base });
  }

  // the comment on the move just played (game mode), under the move list
  note() {
    const n = this.$("[data-note]"), text = this.vi || this.tm.on ? "" : this.here?.comment || "";  // the tree prints the comments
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
    const text = o ? `${o.eco} · ${o.name}` : this.ply || this.vi ? "" : isStart(this.start) ? t("analyse.startPos") : t("analyse.setUp");
    if (box.textContent === text) return;
    box.textContent = text || "\u00a0";
    box.classList.toggle("faint", !o);
    if (motion() !== "off") box.animate({ opacity: [0.2, 1] }, { duration: 220, easing: "ease-out" });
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
    if (save) stored.setText(TAB, name);
    if (name === "book") this.book.draw();  // shown: ask for this position (the answer may be kept already)
    else this.book.cancel();
  }

  // The program's arrows for the cursor's position: on a slip, the better move (from the position before it) as a wavy
  // arrow in the label's colour, at the bottom; then the live engine's (engine: false leaves them out). None during a
  // preview or a peek.
  arrowsHere({ engine = true } = {}) {
    if (!this.b) return;
    if (this.pv || this.peeking) return this.b.arrows([]);
    const list = [], s = this.review?.slipAt();
    if (s) {
      const u = s.best.uci[0];
      list.push({ from: u.slice(0, 2), to: u.slice(2, 4), colour: labelOf(s.label).colour, wave: true });
    }
    if (engine && this.live) list.push(...this.live.arrows(this.fen));
    this.b.arrows(list);
  }

  // ── game analysis (review.js) ──
  // useAnalysis(): a new analysis (or none) for the game on screen, drawn in place: the cursor, the variation and a
  // preview stay
  useAnalysis(an, stale) {
    this.review.use(an, stale);
    this.renderMoves();
    if (this.pv || this.peeking) return;  // the cursor's badge and arrows come back when the preview ends
    const lab = this.vi ? null : this.labelAt(this.ply);
    this.b.badge(lab ? this.here.to : null, lab);
    this.arrowsHere();
  }

  // the game again from the server (a job finished): the same game drawn in place with its analysis; a game whose
  // moves changed (edited by hand meanwhile) starts again from its new moves, at the same ply
  async reload(announce = false) {
    const id = this.game.id;
    let g;
    try {
      g = await api("/api/games/" + encodeURIComponent(id));
    } catch {
      this.review?.dropLive();
      return;
    }
    if (this.dead || this.game.id !== id) return;
    const start = g.start || START;
    const same = start === this.start && g.plies.length === this.main.length && g.plies.every((p, i) => p.uci === this.main[i].uci);
    this.game = g;
    this.saved = savedVariations(g);
    if (!same) {
      if (this.pv) this.endPreviewQuietly();
      this.start = start;
      this.startPly = startPly(start);
      this.main = g.plies.map((p) => ({ ...p, from: p.uci.slice(0, 2), to: p.uci.slice(2, 4) }));
      this.vr = null;
      this.vi = 0;
      this.vrFrom = null;
      this.vrBase = [];
      this.ply = Math.min(this.ply, this.main.length);
      this.useAnalysis(g.analysis, g.analysisStale);
      this.draw(false);
    } else {
      this.followSaved();
      this.useAnalysis(g.analysis, g.analysisStale);
    }
    if (announce && this.review.an) toast(t("analyse.review.ready"));
  }

  // ── Explore other games from this position: the Explorer's Other games, searched at once from the cursor's
  //    position (in a variation too), on the game's own site; "-" (a game played here or imported, the free board)
  //    lets the Explorer choose ──
  explore() {
    const src = this.mode === "game" ? this.game.row?.source : "";
    app.go("explorer", "position", SITES.includes(src) ? src : "-", this.fen);
  }

  // ── the star beside Moves: the game a favourite or not (POST /api/games/favourite, one id) ──
  starHTML() {
    const on = !!this.game?.row?.favourite, tip = t(on ? "library.fav.on" : "library.fav.off");
    return `<button class="lib-star an-star${on ? " on" : ""}" type="button" data-go="star" aria-pressed="${on}" aria-label="${esc(tip)}" data-tip="${esc(tip)}">${on ? "★" : "☆"}</button>`;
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
  // ── delete: asks first, then the file goes to the data folder's trash ──
  async remove() {
    if (this.mode !== "game") return;
    const g = this.game, h = g.headers;
    // a game synced from an account in Live sync stays: the toast says how to let it go (no question first)
    if (g.row?.synced) return this.syncedSay(g.row.account);
    const who = { white: h.White || t("app.white"), black: h.Black || t("app.black"), date: longDate(g.row?.date) };
    const yes = await ask(t("analyse.deleteTitle"), t(who.date ? "analyse.deleteText" : "analyse.deleteTextNoDate", who), t("analyse.delete"), "do stop");
    if (!yes || this.dead || this.game?.id !== g.id) return;
    let res;
    try {
      res = await api("/api/games/" + encodeURIComponent(g.id), { method: "DELETE" });
    } catch (err) {
      toast(err.message);
      return;
    }
    // the view may have moved to another game while the request was in flight
    if (this.dead || this.game?.id !== g.id) return;
    const id = g.id;
    toast(t("analyse.deleted"), { action: res?.trash ? [t("analyse.undo"), () => this.undoDelete(res.trash, id)] : null });
    keep(null);
    app.go("library");
  }
  // Undo a delete: the game comes back from the trash, and opens in Analyse again
  async undoDelete(key, id) {
    try {
      await api("/api/trash/restore", { method: "POST", body: { keys: [key] } });
    } catch (err) {
      return toast(err.message);
    }
    app.go("analyse", id);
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
        pvback: () => this.endPreview(), analyse: () => this.review.analyse(), now: () => this.review.analyse(), stop: () => this.review.stop(), download: () => this.review.download(),
        copy: () => this.review.copy(), explore: () => this.explore() };
      if (go && acts[go]) return acts[go]();
      const dep = e.target.closest("[data-preset]");
      if (dep) {
        this.review.setDepth(dep.dataset.preset);
        // a pointer click gives ← → back to the moves (as the board does); Tab into the group keeps them
        if (e.detail) dep.blur();
        return;
      }
      const cnt = e.target.closest("[data-lab]");
      if (cnt) return this.review.jumpLabel(cnt.dataset.lab, cnt.dataset.side);
      const t = e.target.closest("[data-tab]");
      if (t) this.tab(t.dataset.tab);
      const db = e.target.closest("[data-db]");
      if (db) return this.book.switchDB(db.dataset.db);
      const sp = e.target.closest("[data-speed]");
      if (sp) return this.book.toggleSpeed(sp.dataset.speed);
      const row = e.target.closest("[data-uci]");
      if (row) { const p = uciParts(row.dataset.uci); return this.played(p.from, p.to, p.promotion); }
    };
    this.root.addEventListener("click", this.onClick);
    // a Book row has focus: Enter or Space plays it
    this.onKeyDown = (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const row = e.target.closest?.("[data-uci]");
      if (!row) return;
      e.preventDefault();
      e.stopPropagation();
      const p = uciParts(row.dataset.uci);
      this.played(p.from, p.to, p.promotion);
    };
    this.root.addEventListener("keydown", this.onKeyDown);
    // a Book row hovered or focused: its move as an arrow; leaving: the cursor's arrows again
    this.onOver = (e) => {
      const row = e.target.closest?.("[data-uci]");
      if (!row || (e.relatedTarget && row.contains(e.relatedTarget))) return;
      this.book.arrow(row.dataset.uci);
    };
    this.onOut = (e) => {
      const row = e.target.closest?.("[data-uci]");
      if (!row || (e.relatedTarget && row.contains(e.relatedTarget))) return;
      this.book.arrow(null);
    };
    this.onFocusIn = (e) => { const row = e.target.closest?.("[data-uci]"); if (row) this.book.arrow(row.dataset.uci); };
    this.onFocusOut = (e) => { if (e.target.closest?.("[data-uci]")) this.book.arrow(null); };
    this.root.addEventListener("pointerover", this.onOver);
    this.root.addEventListener("pointerout", this.onOut);
    this.root.addEventListener("focusin", this.onFocusIn);
    this.root.addEventListener("focusout", this.onFocusOut);
    // a click or drag on the board focuses it, and a focused board keeps ← → for its own cursor: give them back
    this.boardKeysBack = boardKeysBack(this.boardHost);
    this.onSettings = () => {
      this.b.setOptions(boardPrefs());
      this.review?.depthHere();  // the depth as saved
    };
    document.addEventListener("settings", this.onSettings);
    this.onFairplay = () => this.fairplayChanged();
    document.addEventListener("fairplay", this.onFairplay);
  }

  // fairplayChanged(): a Lichess game started or ended. The engine restarts only if it was on, the book labels and
  // the Book tab come back or go, and the game analysis section says it waits.
  fairplayChanged() {
    if (this.dead || !this.b) return;
    this.live.fairplay();
    this.renderMoves();
    if (this.tabName === "book") this.book.now();
    this.review?.fairplay();
    if (this.pv || this.peeking) return;
    const lab = this.vi ? null : this.labelAt(this.ply);
    this.b.badge(lab && this.here ? this.here.to : null, lab);
    this.arrowsHere();
  }

  destroy() {
    this.book.destroy();
    if (!this.b) { this.dead = true; return; }
    this.live.destroy();  // live.stop, and every socket and status handler off
    this.dead = true;
    this.root.removeEventListener("click", this.onClick);
    this.root.removeEventListener("keydown", this.onKeyDown);
    this.root.removeEventListener("pointerover", this.onOver);
    this.root.removeEventListener("pointerout", this.onOut);
    this.root.removeEventListener("focusin", this.onFocusIn);
    this.root.removeEventListener("focusout", this.onFocusOut);
    this.boardKeysBack();
    document.removeEventListener("settings", this.onSettings);
    document.removeEventListener("fairplay", this.onFairplay);
    this.b.destroy();
    this.ml.destroy();
    this.tm.off();
    this.review?.destroy();  // the analysis and queue handlers, the graph
  }
}

// a line of UCI moves from fen, as far as it's legal: [{ san, uci, fen, from, to }]
const lineMoves = (fen, ucis) => replayLine(new Chess(fen), ucis);
// a move of a line made a mainline move (as the server sends a game's), for a free board's line or a variation
const blank = (m) => ({ ...m, clock: null, comment: "", book: false, opening: null });
// a game payload's saved variations, their plies as the mainline's
const savedVariations = (g) => (g.variations || []).map((v) => ({ at: v.at, n: v.n, moves: v.plies.map((p) => ({ ...p, from: p.uci.slice(0, 2), to: p.uci.slice(2, 4) })) }));

// ── the keys (registered once; they act on the analysis on screen) ──
const on = (fn) => () => view?.b && fn(view);
const V = { view: "analyse" };
key({ ...V, keys: ["ArrowLeft"], run: on((a) => (a.pv ? a.pvStep(-1) : a.prev())) });
key({ ...V, keys: ["ArrowRight"], run: on((a) => (a.pv ? a.pvStep(1) : a.next())) });
key({ ...V, keys: ["ArrowUp", "Home"], run: on((a) => a.first()) });
key({ ...V, keys: ["ArrowDown", "End"], run: on((a) => a.last()) });
key({ ...V, keys: ["f"], run: on((a) => a.flip()) });
key({ ...V, keys: ["Escape"], when: () => !!view?.pv, run: on((a) => a.endPreview()) });
