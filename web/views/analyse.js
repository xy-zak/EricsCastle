// Analyse: one game, move by move (#/analyse/<id>, or #/analyse/<id>/<ply> at a move), or a free board (#/analyse, #/analyse/fen/<FEN>). The board
// steps through the mainline; a move made on it starts a variation in memory, shown faint under the move it replaces.
// The live engine (e, remembered) analyses whatever is on the board: the eval bar beside it, the top three lines in
// the Engine tab (a move in a line previews that position), the best move as a green arrow and the second as a faint
// one. The Book tab has the offline opening name and, under it, Lichess's explorer (M6): the games that reached the
// position, with each move's record, from the masters database or Lichess's own (signed in, filtered by speed and
// rating); a move's row plays it, and hovering one draws it as an arrow.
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
//
// This file is the view: the board and the cursor, the variation, previewing a line, the players' strips, the opening
// and the Book tab, the game's actions and the keys. The live engine is analyselive.js (LiveEngine), game analysis
// analysereview.js (Review); each is drawn into its part of the page and reads the cursor from the view.
import { S, app, ANALYSE_PLACE, fairLocked, fairSentence } from "../state.js";
import { api, esc, motion, toast, ask, key, withKey, stored } from "../ui.js";
import { Chess } from "../vendor/chess.js";
import { Board, pieceSVG } from "../board/board.js";
import { MoveList } from "../analysis/movelist.js";
import { label as labelOf } from "../analysis/labels.js";
import { LiveEngine } from "./analyselive.js";
import { Review, reviewHTML } from "./analysereview.js";
import { START, fullFen, startPly, checkSquare, pinned, checkPosition, replayLine } from "../position.js";
import { longDate, resultText, tcText, clockText, colourName } from "../words.js";
import { syncedToast } from "../accounts.js";
import { socket } from "../socket.js";
import { t, th, has, num } from "../i18n/i18n.js";

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const NAMED_PLIES = 40;  // the openings list's longest line is 36 plies: past this nothing has a name
const SITES = ["lichess", "chesscom"];          // a game's source the Explorer can search; any other is "-"

// the tab on show, remembered by this browser (the engine's on or off and the graph's axis are live.js's and review.js's)
const TAB = "ericscastle.analyse.tab";
// the Book tab's choices, remembered by this browser: the database, and Lichess's filters
const BOOK_DB = "ericscastle.analyse.book.db";
const BOOK_SPEEDS = "ericscastle.analyse.book.speeds";
const BOOK_RATINGS = "ericscastle.analyse.book.ratings";
const SPEEDS = ["ultraBullet", "bullet", "blitz", "rapid", "classical", "correspondence"];
const RATINGS = [0, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500];
const SPEEDS_DEFAULT = ["bullet", "blitz", "rapid", "classical"];
const RATINGS_DEFAULT = [1600, 1800, 2000, 2200, 2500];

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
    this.saved = [];      // the game's saved variations (the payload's), as { at, moves: [same shape as main] }
    this.vrFrom = null;   // the saved variation the current one is (its index), or null
    this.vrBase = [];     // its moves when it was taken, as UCI: another line is unsaved
    this.arrowsOn = true; // the user's right-button arrows shown (x)
    this.looks = new Map();  // FEN → the openings lookup (a promise), so stepping back and forth asks once
    // the Book tab: its choices (remembered), the explorer's answers for them, and the Lichess account
    this.bookT = 0;          // the debounce
    this.bookSeq = 0;        // which Book draw is current: a slow answer for an old one is dropped
    this.bookDB = stored.text(BOOK_DB, "masters") === "lichess" ? "lichess" : "masters";
    this.bookSpeeds = storedList(BOOK_SPEEDS, SPEEDS_DEFAULT, SPEEDS);
    this.bookRatings = storedList(BOOK_RATINGS, RATINGS_DEFAULT.map(String), RATINGS.map(String)).map(Number);
    this.bookMemo = new Map();  // (db, position, filters) → a promise of the explorer's answer
    this.bookLast = null;      // { key, res }: the last answer shown (kept, dimmed, while the next one comes)
    this.sans = new Map();     // (fen, uci) → SAN, for the games lists
    this.account = null;      // the Lichess account view (GET /api/lichess/account), once per view
    this.accountOff = null;   // the socket's account handler
    this.accountLoading = false;
    this.pv = null;       // previewing a line: { src: "engine" | "best", fen, at, line, ply, moves: [same shape as main] }; the cursor stays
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
            <label class="check an-eng-on" data-tip="${esc(withKey(t("analyse.eng.toggle"), "e"))}"><input type="checkbox" data-eng-toggle> <span data-eng-name>Stockfish</span></label>
            <div data-ep></div>
          </div>
          <div class="an-book" id="an-book" role="tabpanel" aria-labelledby="an-tab-book" data-book hidden></div>
          ${g ? "" : this.freeHTML()}
        </div>
        ${g ? `<div class="an-wide">
          ${reviewHTML()}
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
    this.ml = new MoveList(this.$("[data-moves]"), {
      onPick: (ply) => this.jump(ply),
      onPickVariation: (v, i) => this.pickVariation(v, i),
      onVariationAction: (v, kind) => (kind === "save" ? this.saveVariation() : kind === "remove" ? this.removeVariation() : null),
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
    this.review?.cursor();
    this.$("[data-varrow]").hidden = !this.vi;
    this.strips();
    this.note();
    this.review?.renderSlip();
    this.opening();
    this.book();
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
  async removeVariation() {
    if (this.mode !== "game" || !this.vr || this.vrFrom == null) return;
    const yes = await ask(t("analyse.var.removeTitle"), t("analyse.var.removeText"), t("analyse.var.remove"), "do del");
    if (!yes || this.dead) return;
    const id = this.game.id, n = this.saved[this.vrFrom].n, at = this.vr.at;
    let g;
    try {
      g = await api(`/api/games/${encodeURIComponent(id)}/variations/${n}`, { method: "DELETE" });
    } catch (err) {
      return toast(err.message);
    }
    if (this.dead || this.game?.id !== id) return;
    this.vr = null;
    this.vi = 0;
    this.vrFrom = null;
    this.vrBase = [];
    this.ply = Math.min(at, this.main.length);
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
    this.ml.current(this.vi ? this.vr.at : this.ply, this.vi, true);
    this.save();
  }

  // ── previewing an engine line: the board shows the line's position after move `ply`; the cursor stays ──
  preview(i, ply, line) {
    if (this.live.at !== this.fen) return;  // the lines on show are for another position
    const moves = lineMoves(this.fen, line.uci.slice(0, this.live.panel.plies));  // as far as the panel shows the line
    if (!moves.length) return;
    this.pv = { src: "engine", fen: this.fen, line: i, ply: Math.max(1, Math.min(ply, moves.length)), moves };
    this.drawPreview();
  }
  // previewing the better move's line on a slip: from the position before the slip (at: its mainline ply), so a move
  // made from it explores from there
  previewBest(ply) {
    const s = this.review?.slipAt();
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
    this.live.panel.preview(src === "engine" ? line : null, ply);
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
    this.live.panel.preview(null);
    this.root.querySelectorAll("[data-bp].cur").forEach((b) => b.classList.remove("cur"));
    this.$("[data-pvrow]").hidden = true;
  }

  // ── the move list, and the variations under the moves they replace ──
  renderMoves() {
    this.ml.set(this.main.map((p, i) => ({ san: p.san, label: this.labelAt(i + 1) })), this.startPly);
    this.varRows = this.variationRows();
    this.ml.variations(this.varRows);
  }
  // variationRows(): the saved variations, and the current one (with Save or Remove) in place of the saved one it is
  variationRows() {
    const list = [];
    this.saved.forEach((v, i) => {
      if (this.vr && i === this.vrFrom) return;  // drawn as the current one
      list.push({ at: v.at, plies: v.moves, saved: true, n: i });
    });
    if (this.vr) {
      const actions = [];
      if (this.mode === "game") {
        if (this.dirty()) actions.push({ kind: "save", label: t("analyse.var.save"), tip: withKey(t("analyse.var.save"), "k") });
        else if (this.vrFrom != null) actions.push({ kind: "remove", label: t("analyse.var.remove"), tip: withKey(t("analyse.var.remove"), "Shift+K") });
      }
      list.push({ at: this.vr.at, plies: this.vr.moves, current: true, saved: this.vrFrom != null && !this.dirty(), actions });
    }
    return list;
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

  // ── the Book tab: the offline openings list, then Lichess's explorer (M6): the games that reached this position,
  //    from the masters database or, signed in, Lichess's own, filtered by speed and rating. A move's row plays it;
  //    hovering one draws it as an arrow. The answers are memoised per position and filters, and only the Book tab
  //    that's on show asks. ──
  book() {
    clearTimeout(this.bookT);
    this.bookT = setTimeout(() => this.bookNow(), 120);  // while stepping fast, only the position stopped on is asked
  }
  async bookNow() {
    clearTimeout(this.bookT);
    if (this.dead || !this.b || this.tabName !== "book") return;
    const box = this.$("[data-book]");
    if (fairLocked()) {
      // the book is an aid: nothing is asked or shown of the openings while a Lichess game is in progress
      this.bookSeq++;
      if (box) box.innerHTML = `<p class="an-bk-say">${esc(fairSentence())}</p>`;
      return;
    }
    const want = this.fen, seq = ++this.bookSeq, db = this.bookDB;
    this.bookOpening(want);
    this.watchAccount();
    if (this.account === null) this.loadAccount();
    if (!box) return;
    const key = this.bookKey(db, want);
    box.innerHTML = this.bookControlsHTML() + this.bookPanelHTML(key);
    if (db === "lichess" && !this.signedIn()) return;  // the sign-in line; nothing is asked
    let res, err;
    try { res = await this.fetchExplorer(db, want); } catch (e) { err = e; }
    // a slow answer for an old position (or filters, or a tab left meanwhile) never overwrites the current one
    if (this.dead || want !== this.fen || seq !== this.bookSeq || this.tabName !== "book") return;
    const body = this.$("[data-bk-body]");
    if (!body) return;
    body.classList.remove("is-loading");
    if (err) { body.innerHTML = `<p class="an-bk-say faint">${esc(err.message)}</p>`; return; }
    this.bookLast = { key, res };
    body.innerHTML = this.bookBodyHTML(res);
  }
  // the opening's name block, from the openings list (as before the explorer)
  async bookOpening(want) {
    const l = await this.lookup(want);
    if (this.dead || want !== this.fen) return;
    const box = this.$("[data-book-open]");
    if (!box) return;
    let h;
    if (!l) h = `<p class="faint">${th("analyse.book.offline")}</p>`;
    else if (want === START) h = `<p class="an-bk-name">${th("analyse.startPos")}</p><p class="faint">${th("analyse.book.startNote")}</p>`;
    else if (l.name) h = `<p class="an-bk-name"><span class="num an-eco">${esc(l.eco)}</span> ${esc(l.name)}</p><p class="faint">${th("analyse.book.named")}</p>`;
    else if (l.book) h = `<p class="an-bk-name">${th("analyse.book.in")}</p><p class="faint">${th("analyse.book.inNote")}</p>`;
    else h = `<p class="an-bk-name">${th("analyse.book.out")}</p><p class="faint">${th("analyse.book.outNote")}</p>`;
    box.innerHTML = h;
  }
  // one key for a request: the database, the position (counters dropped: the explorer ignores them) and the filters
  bookKey(db, fen) {
    return db + "|" + fenKey(fen) + "|" + (db === "lichess" ? [...this.bookSpeeds].sort().join(",") + "|" + [...this.bookRatings].sort((a, b) => a - b).join(",") : "");
  }
  // the explorer's answer for a request, asked once: a promise is kept per key, also while it's in flight
  fetchExplorer(db, fen) {
    const key = this.bookKey(db, fen);
    if (this.bookMemo.has(key)) return this.bookMemo.get(key);
    const q = new URLSearchParams({ db, fen: fenKey(fen) });
    if (db === "lichess") {
      q.set("speeds", [...this.bookSpeeds].sort().join(","));
      q.set("ratings", [...this.bookRatings].sort((a, b) => a - b).join(","));
    }
    const p = api("/api/explorer?" + q.toString()).catch((err) => { this.bookMemo.delete(key); throw err; });
    this.bookMemo.set(key, p);
    return p;
  }
  // the database switch and (for Lichess) the filters
  bookControlsHTML() {
    const db = this.bookDB;
    const chip = (attr, value, on, label) => `<button class="an-bk-chip" type="button" ${attr}="${esc(value)}" aria-pressed="${on}">${esc(label)}</button>`;
    let h = `<div class="an-bk-open" data-book-open aria-live="polite"></div>
      <div class="an-bk-dbs" role="group" aria-label="${esc(t("analyse.book.database"))}">
      <button class="an-bk-db" type="button" data-db="masters" aria-pressed="${db === "masters"}">${th("analyse.book.masters")}</button>
      <button class="an-bk-db" type="button" data-db="lichess" aria-pressed="${db === "lichess"}">${th("analyse.book.lichess")}</button>
    </div>`;
    if (db === "lichess") h += `<div class="an-bk-filters">
      <p class="an-bk-frow"><span class="label faint">${th("analyse.book.speeds")}</span><span class="an-bk-chips">${SPEEDS.map((sp) => chip("data-speed", sp, this.bookSpeeds.includes(sp), this.speedName(sp))).join("")}</span></p>
      <p class="an-bk-frow"><span class="label faint">${th("analyse.book.ratings")}</span><span class="an-bk-chips">${RATINGS.map((n) => chip("data-rating", String(n), this.bookRatings.includes(n), String(n))).join("")}</span></p>
    </div>`;
    return h;
  }
  speedName(sp) {
    const k = "analyse.speed." + sp.toLowerCase();
    return has(k) ? t(k) : sp;
  }
  // the table (the last one, dimmed, while another comes) or the sign-in line
  bookPanelHTML(key) {
    if (this.bookDB === "lichess" && this.account === null) return `<div class="an-bk-body is-loading" data-bk-body><p class="faint" aria-live="polite">…</p></div>`;
    if (this.bookDB === "lichess" && !this.signedIn()) return `<div class="an-bk-signin">
      <p class="faint">${th("analyse.book.signInLine")}</p>
      <p class="row"><a class="bk" href="#/explorer">${th("analyse.book.signInGo")}</a></p></div>`;
    if (this.bookLast) return `<div class="an-bk-body${this.bookLast.key === key ? "" : " is-loading"}" data-bk-body>${this.bookBodyHTML(this.bookLast.res)}</div>`;
    return `<div class="an-bk-body is-loading" data-bk-body><p class="faint" aria-live="polite">…</p></div>`;
  }
  bookBodyHTML(r) {
    const moves = r.moves || [], shown = moves.reduce((n, m) => n + m.white + m.draws + m.black, 0);
    const all = r.white + r.draws + r.black || shown;  // the shares are of the whole position, not only the moves shown
    const rows = moves.map((m) => {
      const n = m.white + m.draws + m.black, share = all ? Math.round(100 * n / all) : 0;
      return `<tr class="an-bk-row" tabindex="0" data-uci="${esc(m.uci)}">
        <th scope="row" class="an-bk-mv">${esc(m.san)}</th>
        <td class="an-bk-gn num">${num(n)} <span class="faint">${num(share)}%</span></td>
        <td class="an-bk-barcell">${barHTML(m.white, m.draws, m.black)}</td>
        <td class="an-bk-rt num faint">${m.averageRating ? m.averageRating : "–"}</td>
      </tr>`;
    }).join("");
    // the whole position: the explorer's totals, and the moves' ratings weighted by their games
    const played = moves.reduce((n, m) => n + (m.averageRating ? (m.white + m.draws + m.black) : 0), 0);
    const rated = moves.reduce((n, m) => n + (m.averageRating ? m.averageRating * (m.white + m.draws + m.black) : 0), 0);
    const table = moves.length ? `<table class="an-bk-table">
      <thead><tr><th scope="col">${th("analyse.book.move")}</th><th scope="col">${th("analyse.book.games")}</th><th scope="col"><span class="sr">${th("analyse.book.results")}</span></th><th scope="col">${th("analyse.book.rating")}</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr class="an-bk-total">
        <th scope="row">${th("analyse.book.total")}</th>
        <td class="an-bk-gn num">${num(r.white + r.draws + r.black)}</td>
        <td class="an-bk-barcell">${barHTML(r.white, r.draws, r.black)}</td>
        <td class="an-bk-rt num faint">${played ? Math.round(rated / played) : "–"}</td>
      </tr></tfoot></table>` : `<p class="an-bk-say faint">${th("analyse.book.noGames")}</p>`;
    return table + this.bookGamesHTML(r);
  }
  bookGamesHTML(r) {
    const group = (games, heading) => games.length ? `<h3 class="an-bk-gh label faint">${esc(heading)}</h3>
      <ol class="an-bk-games">${games.map((g) => this.bookGameHTML(g)).join("")}</ol>` : "";
    const top = this.bookDB === "masters" ? (r.topGames || []).slice(0, 8) : (r.topGames || []);  // masters sends 15; 8 fit
    return group(top, t("analyse.book.top")) + (this.bookDB === "lichess" ? group(r.recentGames || [], t("analyse.book.recent")) : "");
  }
  // one game: White (rating) – Black (rating), the result, the year or month and the move from here. It opens in
  // Other games, in top mode from this position, previewed.
  bookGameHTML(g) {
    const res = g.winner == null ? "1/2-1/2" : g.winner === "white" ? "1-0" : "0-1";
    const san = this.sanAt(g.uci);
    // masters names the year, Lichess's games their month
    const when = this.bookDB === "lichess" ? g.month || (g.year ? String(g.year) : "") : g.year ? String(g.year) : g.month || "";
    const side = (p) => `<span class="an-bk-gp">${esc(p.name || "?")}${p.rating ? ` <span class="faint num">${p.rating}</span>` : ""}</span>`;
    const inner = `${side(g.white)}<span class="an-bk-gdash faint" aria-hidden="true">–</span>${side(g.black)}
      <span class="an-bk-gres num">${esc(resultText(res))}</span>
      ${when ? `<span class="an-bk-gwhen faint num">${esc(when)}</span>` : ""}
      ${san ? `<span class="an-bk-gsan">${esc(san)}</span>` : ""}`;
    const href = g.id ? `#/explorer/top/${this.bookDB}/${encodeURIComponent(this.fen)}/${encodeURIComponent(g.id)}` : "";
    return `<li>${href
      ? `<a class="an-bk-game" href="${href}" data-tip="${esc(t("analyse.book.openTip"))}">${inner}</a>`
      : `<div class="an-bk-game">${inner}</div>`}</li>`;
  }
  // the SAN of a move at the cursor's position (the explorer sends UCI)
  sanAt(uci) {
    const key = this.fen + "|" + uci;
    if (this.sans.has(key)) return this.sans.get(key);
    let san = "";
    try {
      const p = uciParts(uci), pos = new Chess(this.fen), mv = pos.move({ from: p.from, to: p.to, promotion: p.promotion });
      san = mv ? mv.san : "";
    } catch { /* not a legal move here: no words */ }
    this.sans.set(key, san);
    return san;
  }
  switchDB(db = this.bookDB === "masters" ? "lichess" : "masters") {
    if (db !== "masters" && db !== "lichess") return;
    this.bookDB = db;
    stored.setText(BOOK_DB, db);
    this.bookNow();
  }
  toggleFilter(kind, value) {
    const list = kind === "speed" ? this.bookSpeeds : this.bookRatings;
    const i = list.indexOf(value);
    if (i < 0) list.push(value);
    else if (list.length > 1) list.splice(i, 1);  // at least one stays on
    else return;
    stored.setText(kind === "speed" ? BOOK_SPEEDS : BOOK_RATINGS, list.join(","));
    this.bookNow();
  }
  // the sign-in, once per view over HTTP, then kept current by the socket
  async loadAccount() {
    if (this.accountLoading) return;
    this.accountLoading = true;
    try { this.account = (await api("/api/lichess/account")) || { signedIn: false }; }
    catch { this.account = { signedIn: false }; }
    this.accountLoading = false;
    if (!this.dead && this.tabName === "book") this.book();
  }
  watchAccount() {
    if (this.accountOff) return;
    this.accountOff = socket.on("account", (m) => {
      this.account = m;
      if (!this.dead && this.tabName === "book") this.bookNow();
    });
  }
  signedIn() { return !!this.account?.signedIn && !this.account?.invalid; }
  // a row hovered or focused: its move as an arrow (the user's own colour, straight), then the cursor's arrows back.
  // A preview or a peek owns the board, so it's left alone.
  explorerArrow(uci) {
    if (!this.b || this.dead || this.pv || this.peeking) return;
    if (!uci) { this.arrowsHere(); return; }
    const p = uciParts(uci);
    this.b.arrows([{ from: p.from, to: p.to, colour: "ink" }]);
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
    if (name === "book") this.book();  // shown: ask for this position (the answer may be kept already)
    else clearTimeout(this.bookT);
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
    this.review.renderSlip();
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

  // ── Explore other games from this position (w): the Explorer's Other games, searched at once from the cursor's
  //    position (in a variation too), on the game's own site; "-" (a game played here or imported, the free board)
  //    lets the Explorer choose ──
  explore() {
    const src = this.mode === "game" ? this.game.row?.source : "";
    app.go("explorer", "position", SITES.includes(src) ? src : "-", this.fen);
  }

  // ── the star beside Moves: the game a favourite or not (POST /api/games/favourite, one id) ──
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
  // ── delete: asks first, then the file goes to the data folder's trash ──
  async remove() {
    if (this.mode !== "game") return;
    const g = this.game, h = g.headers;
    // a game synced from an account in Live sync stays: the toast says how to let it go (no question first)
    if (g.row?.synced) return this.syncedSay(g.row.account);
    const who = { white: h.White || t("app.white"), black: h.Black || t("app.black"), date: longDate(g.row?.date) };
    const yes = await ask(t("analyse.deleteTitle"), t(who.date ? "analyse.deleteText" : "analyse.deleteTextNoDate", who), t("analyse.delete"), "do del");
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
        pvback: () => this.endPreview(), analyse: () => this.review.analyse(), stop: () => this.review.stop(), download: () => this.review.download(),
        copy: () => this.review.copy(), explore: () => this.explore() };
      if (go && acts[go]) return acts[go]();
      const dep = e.target.closest("[data-preset]");
      if (dep) {
        this.review.setDepth(dep.dataset.preset);
        // a pointer click gives ← → back to the moves (as the board does); Tab into the group keeps them
        if (e.detail) dep.blur();
        return;
      }
      const bp = e.target.closest("[data-bp]");
      if (bp) return this.previewBest(+bp.dataset.bp);
      const cnt = e.target.closest("[data-lab]");
      if (cnt) return this.review.jumpLabel(cnt.dataset.lab, cnt.dataset.side);
      const t = e.target.closest("[data-tab]");
      if (t) this.tab(t.dataset.tab);
      const db = e.target.closest("[data-db]");
      if (db) return this.switchDB(db.dataset.db);
      const sp = e.target.closest("[data-speed]");
      if (sp) return this.toggleFilter("speed", sp.dataset.speed);
      const ra = e.target.closest("[data-rating]");
      if (ra) return this.toggleFilter("rating", +ra.dataset.rating);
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
      this.explorerArrow(row.dataset.uci);
    };
    this.onOut = (e) => {
      const row = e.target.closest?.("[data-uci]");
      if (!row || (e.relatedTarget && row.contains(e.relatedTarget))) return;
      this.explorerArrow(null);
    };
    this.onFocusIn = (e) => { const row = e.target.closest?.("[data-uci]"); if (row) this.explorerArrow(row.dataset.uci); };
    this.onFocusOut = (e) => { if (e.target.closest?.("[data-uci]")) this.explorerArrow(null); };
    this.root.addEventListener("pointerover", this.onOver);
    this.root.addEventListener("pointerout", this.onOut);
    this.root.addEventListener("focusin", this.onFocusIn);
    this.root.addEventListener("focusout", this.onFocusOut);
    // A click or drag on the board focuses it, and a focused board keeps ← → for its own cursor. After a pointer
    // move, give the keys back to the view so ← → step again; a board reached with Tab keeps them.
    this.onUp = () => {
      clearTimeout(this.upT);
      this.upT = setTimeout(() => { if (this.boardHost.contains(document.activeElement)) document.activeElement.blur(); });
    };
    this.boardHost.addEventListener("pointerup", this.onUp);
    this.onSettings = () => {
      this.b.setOptions({ coords: S.settings.coords, legalDots: S.settings.legalDots, promote: S.settings.autoQueen ? () => "q" : undefined });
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
    if (this.tabName === "book") this.bookNow();
    this.review?.fairplay();
    if (this.pv || this.peeking) return;
    const lab = this.vi ? null : this.labelAt(this.ply);
    this.b.badge(lab && this.here ? this.here.to : null, lab);
    this.arrowsHere();
  }

  destroy() {
    clearTimeout(this.bookT);
    clearTimeout(this.upT);
    if (this.accountOff) { this.accountOff(); this.accountOff = null; }
    if (!this.b) { this.dead = true; return; }
    this.live.destroy();  // live.stop, and every socket and status handler off
    this.dead = true;
    this.root.removeEventListener("click", this.onClick);
    this.root.removeEventListener("keydown", this.onKeyDown);
    this.root.removeEventListener("pointerover", this.onOver);
    this.root.removeEventListener("pointerout", this.onOut);
    this.root.removeEventListener("focusin", this.onFocusIn);
    this.root.removeEventListener("focusout", this.onFocusOut);
    this.boardHost.removeEventListener("pointerup", this.onUp);
    document.removeEventListener("settings", this.onSettings);
    document.removeEventListener("fairplay", this.onFairplay);
    this.b.destroy();
    this.ml.destroy();
    this.review?.destroy();  // the analysis and queue handlers, the graph
  }
}

// ── a game's words from its data: the speed ("blitz") and the PGN's Termination ("Time forfeit"), in this
//    language when the catalog knows them (analyse.speed.<speed>, analyse.termination.<termination in camelCase>) ──
const speedWord = (sp) => (sp && has("analyse.speed." + sp) ? t("analyse.speed." + sp) : sp || "");
function terminationWord(term) {
  const low = term.toLowerCase(), k = "analyse.termination." + low.replace(/ (\w)/g, (_, c) => c.toUpperCase());
  return has(k) ? t(k) : low;
}

// a line of UCI moves from fen, as far as it's legal: [{ san, uci, fen, from, to }]
const lineMoves = (fen, ucis) => replayLine(new Chess(fen), ucis);
// a move of a line made a mainline move (as the server sends a game's), for a free board's line or a variation
const blank = (m) => ({ ...m, clock: null, comment: "", book: false, opening: null });
// a game payload's saved variations, their plies as the mainline's
const savedVariations = (g) => (g.variations || []).map((v) => ({ at: v.at, n: v.n, moves: v.plies.map((p) => ({ ...p, from: p.uci.slice(0, 2), to: p.uci.slice(2, 4) })) }));

// a remembered filter list (the Book tab's speeds, ratings): only the known values, and never empty
function storedList(key, fallback, all) {
  const got = stored.text(key, fallback.join(",")).split(",").map((v) => v.trim()).filter((v) => all.includes(v));
  return got.length ? [...new Set(got)] : fallback.slice();
}

// a FEN without its halfmove and fullmove counters: the explorer ignores them, so requests (and the memo) do too
const fenKey = (fen) => fen.split(" ").slice(0, 4).join(" ");

// the explorer's UCI move as the board's from / to / promotion. Castling may come as the king's move (e1g1) or to the
// rook's square (e1h1); played() wants the king's.
function uciParts(uci) {
  const from = uci.slice(0, 2), to = uci.slice(2, 4), promotion = uci.slice(4, 5) || undefined;
  const castle = { e1h1: "g1", e1a1: "c1", e8h8: "g8", e8a8: "c8" };
  return { from, to: castle[from + to] || to, promotion };
}

// a White / draw / Black bar, in the three ink tones, with the share inside when a part has room
function barHTML(white, draws, black) {
  const n = white + draws + black;
  if (!n) return `<span class="an-bk-bar" aria-hidden="true"></span>`;
  const seg = (cls, v) => {
    const p = (100 * v) / n;
    return `<i class="an-bk-seg ${cls}" style="width:${p.toFixed(3)}%">${p >= 12 ? `<span>${num(Math.round(p))}%</span>` : ""}</i>`;
  };
  const label = t("analyse.book.bar", { white: Math.round((100 * white) / n), draws: Math.round((100 * draws) / n), black: Math.round((100 * black) / n) });
  return `<span class="an-bk-bar" role="img" aria-label="${esc(label)}">${seg("an-bk-w", white)}${seg("an-bk-d", draws)}${seg("an-bk-b", black)}</span>`;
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
key({ keys: ["e"], label: t("analyse.eng.toggle"), group: G, view: "analyse", run: on((a) => a.live.toggle()) });
key({ keys: ["l"], label: t("analyse.key.line"), group: G, view: "analyse", when: () => !!view?.live?.panel.line(0) && view.live.at === view.fen, run: on((a) => (a.pv ? a.endPreview() : a.preview(0, 1, a.live.panel.line(0)))) });
key({ keys: ["Escape"], label: t("analyse.key.pvBack"), group: G, view: "analyse", when: () => !!view?.pv, run: on((a) => a.endPreview()) });
key({ keys: ["r"], label: t("analyse.key.takeBack"), group: G, view: "analyse", when: () => ["replaced", "error"].includes(view?.live?.state) && view.live.on, run: on((a) => a.live.takeBack()) });
key({ keys: ["i"], label: t("analyse.eng.install"), group: G, view: "analyse", when: () => ["missing", "installing"].includes(view?.live?.state) && view.live.on, run: on((a) => a.live.install()) });
key({ keys: ["b"], label: t("analyse.key.tab"), group: G, view: "analyse", run: on((a) => { a.tab(a.tabName === "book" ? "engine" : "book"); a.$(".an-tools").scrollIntoView({ block: "nearest", behavior: motion() === "off" ? "instant" : "smooth" }); }) });
key({ keys: ["m"], label: t("analyse.key.db"), group: G, view: "analyse", when: () => view?.tabName === "book", run: on((a) => a.switchDB()) });
key({ keys: ["Backspace"], label: t("analyse.key.back"), group: G, view: "analyse", when: () => !!view?.vi, run: on((a) => a.backToGame()) });
key({ keys: ["Delete"], label: t("analyse.deleteTip"), group: G, view: "analyse", when: () => view?.mode === "game", run: on((a) => a.remove()) });
key({ keys: ["o"], label: t("analyse.key.edit"), group: G, view: "analyse", run: on((a) => a.editHere()) });
key({ keys: ["s"], label: t("analyse.key.fav"), group: G, view: "analyse", when: () => view?.mode === "game", run: on((a) => a.star()) });
key({ keys: ["k"], label: t("analyse.key.saveVar"), group: G, view: "analyse", when: () => view?.mode === "game" && !!view.vr && view.dirty(), run: on((a) => a.saveVariation()) });
key({ keys: ["k"], shift: true, label: t("analyse.key.removeVar"), group: G, view: "analyse", when: () => view?.mode === "game" && !!view.vr && view.vrFrom != null && !view.dirty(), run: on((a) => a.removeVariation()) });
key({ keys: ["z"], label: t("analyse.key.new"), group: G, view: "analyse", run: () => view && newAnalysis(view.root) });
key({ keys: ["w"], label: t("analyse.key.explore"), group: G, view: "analyse", run: on((a) => a.explore()) });
// game analysis
const inGame = () => view?.mode === "game";
key({ keys: ["a"], label: t("analyse.key.analyse"), group: G, view: "analyse", when: inGame, run: on((a) => a.review.keyAnalyse()) });
key({ keys: ["q"], label: t("analyse.key.depth"), group: G, view: "analyse", when: inGame, run: on((a) => a.review.nextDepth()) });
key({ keys: ["n"], label: t("analyse.key.nextSlip"), group: G, view: "analyse", when: inGame, run: on((a) => a.review.nextSlip(1)) });
key({ keys: ["p"], label: t("analyse.key.prevSlip"), group: G, view: "analyse", when: inGame, run: on((a) => a.review.nextSlip(-1)) });
key({ keys: ["h"], label: t("analyse.key.bestLine"), group: G, view: "analyse", when: () => !!view?.b && !!view.review?.slipAt(), run: on((a) => (a.pv?.src === "best" ? a.endPreview() : a.previewBest(1))) });
key({ keys: ["v"], label: t("analyse.key.axis"), group: G, view: "analyse", when: () => !!view?.review, run: on((a) => a.review.toggleAxis()) });
key({ keys: ["d"], label: t("analyse.key.download"), group: G, view: "analyse", when: inGame, run: on((a) => a.review.download()) });
key({ keys: ["c"], label: t("analyse.key.copy"), group: G, view: "analyse", when: inGame, run: on((a) => a.review.copy()) });
key({ keys: ["g"], label: t("analyse.key.play"), group: G, view: "analyse", when: () => view?.mode === "free", run: on((a) => a.playFromHere()) });
