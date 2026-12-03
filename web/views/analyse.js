// Analyse: one game, move by move (#/analyse/<id>), or a free board (#/analyse, #/analyse/fen/<FEN>). The board
// steps through the mainline; a move made on it starts a variation in memory, shown faint under the move it replaces.
// The live engine (e, remembered) analyses whatever is on the board: the eval bar beside it, the top three lines in
// the Engine tab (a move in a line previews that position), the best move as a green arrow and the second as a faint
// one. Game analysis and labels other than Book (M4) and the Lichess explorer (M5) are dashed placeholders until then.
import { S, app } from "../state.js";
import { api, esc, motion, toast, ask, key, withKey } from "../ui.js";
import { Chess, validateFen } from "../vendor/chess.js";
import { Board, pieceSVG } from "../board/board.js";
import { MoveList } from "../analysis/movelist.js";
import { EvalBar, winPct } from "../analysis/evalbar.js";
import { EnginePanel } from "../analysis/enginepanel.js";
import { socket } from "../socket.js";
import { engine, onEngine, ensureEngine } from "../engine.js";
import { START, fullFen, startPly, checkSquare, pinned } from "../position.js";
import { longDate, resultText, tcText, clockText, colourName } from "../words.js";
import { t, th, has } from "../i18n/i18n.js";

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const NAMED_PLIES = 40;  // the openings list's longest line is 36 plies: past this nothing has a name
const DEBOUNCE = 120;    // ms on a position before the live engine is asked about it, so stepping fast asks once
const REPLACED = t("analyse.eng.replaced");

// what this browser remembers for Analyse: the engine on or off (off the very first time) and the tab on show
const ENGINE_ON = "ericscastle.analyse.engine", TAB = "ericscastle.analyse.tab";
const remembered = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const remember = (k, v) => { try { localStorage.setItem(k, v); } catch { /* not remembered; nothing depends on it */ } };

let view = null;  // the analysis on screen, for the keys (registered once, below)

export default {
  title: t("app.view.analyse"),
  render(root, args) {
    root.innerHTML = `<section class="pad an-wait"><p class="lede faint">${th("analyse.opening")}</p></section>`;
    const a = new Analysis(root);
    view = a;
    if (args[0] === "fen") a.free(args.slice(1).join("/"));  // a FEN typed into the address may keep its slashes
    else if (args[0]) a.loadGame(args[0]);
    else a.free("");
    return () => {
      a.destroy();
      if (view === a) view = null;
    };
  },
};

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
  }

  // ── arriving ──
  async loadGame(id) {
    let g;
    try {
      g = await api("/api/games/" + encodeURIComponent(id));
    } catch (err) {
      if (!this.dead) this.missing(err.message);
      return;
    }
    if (this.dead) return;
    this.mode = "game";
    this.game = g;
    this.start = g.start || START;
    this.main = g.plies.map((p) => ({ ...p, from: p.uci.slice(0, 2), to: p.uci.slice(2, 4) }));
    this.build();
  }

  free(fen) {
    const f = fen ? fullFen(fen) : START;
    const ok = validateFen(f);
    if (!ok.ok) return this.missing(t("analyse.badFen", { error: ok.error.replace(/^Invalid FEN: /, "").replace(/\.$/, "") }));  // chess.js's words
    this.mode = "free";
    this.start = f;
    this.build(fen ? f.split(" ")[1] === "b" ? "black" : "white" : "white");
  }

  missing(msg) {
    this.root.innerHTML = `<section class="pad an-wait"><p class="empty-big">${esc(msg)}</p>
      <p class="row"><a class="bk" href="#/library" data-tip="${esc(withKey(t("app.view.library"), "1"))}">${th("app.view.library")}</a><a class="bk" href="#/analyse" data-tip="${esc(t("analyse.freeTip"))}">${th("analyse.freeBoard")}</a></p></section>`;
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
          <p class="an-open" data-open aria-live="polite">&nbsp;</p>
          <div class="an-moves" data-moves></div>
          <p class="row an-var-row" data-varrow hidden><span class="faint">${th("analyse.exploring")}</span>
            <button class="bk" type="button" data-go="back" data-tip="${esc(withKey(t(this.mode === "game" ? "analyse.backToGameTip" : "analyse.backToMainTip"), "Backspace"))}">${th(this.mode === "game" ? "analyse.backToGame" : "analyse.backToMain")}</button></p>
          <p class="row an-var-row" data-pvrow hidden><span class="faint" data-pvtext></span>
            <button class="bk" type="button" data-go="pvback" data-tip="${esc(withKey(t("analyse.pvBackTip"), "Escape"))}">${th("analyse.pvBack")}</button></p>
          <p class="an-note" data-note hidden></p>
          <div class="an-tools">
            <div class="an-tabs" role="tablist" aria-label="${esc(t("analyse.tabs"))}">
              <button class="an-tab" type="button" role="tab" aria-selected="false" aria-controls="an-engine" id="an-tab-engine" data-tab="engine" data-tip="${esc(withKey(t("analyse.tab.engineTip"), "b"))}">${th("analyse.tab.engine")}</button>
              <button class="an-tab" type="button" role="tab" aria-selected="false" aria-controls="an-book" id="an-tab-book" data-tab="book" data-tip="${esc(withKey(t("analyse.tab.bookTip"), "b"))}">${th("analyse.tab.book")}</button>
            </div>
            ${g ? `<button class="do" type="button" aria-disabled="true" data-soon="${esc(t("analyse.gameAnalysis"))}" data-tip="${esc(t("app.comingSoon"))}">${th("analyse.analyseGame")}</button>` : ""}
          </div>
          <div class="an-engine" id="an-engine" role="tabpanel" aria-labelledby="an-tab-engine" data-engine>
            <label class="check an-eng-on" data-tip="${esc(withKey(t("analyse.eng.toggle"), "e"))}"><input type="checkbox" data-eng-toggle${this.engOn ? " checked" : ""}> <span data-eng-name>Stockfish</span></label>
            <div data-ep></div>
          </div>
          <div class="an-book" id="an-book" role="tabpanel" aria-labelledby="an-tab-book" data-book hidden></div>
          ${g ? this.headersHTML() : this.freeHTML()}
        </div>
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
    this.renderMoves();
    this.bind();
    this.tab(remembered(TAB, "engine"), false);
    if (this.engOn) this.engineStart();
    else this.engineOff();
    this.draw(false);
  }

  headersHTML() {
    const g = this.game, h = g.headers, v = (k) => (h[k] && h[k] !== "?" && h[k] !== "-" ? h[k] : "");
    const rows = [];
    const add = (label, html) => html && rows.push(`<dt class="label faint">${label}</dt><dd>${html}</dd>`);
    add(th("analyse.head.event"), esc(v("Event")) + (v("Round") ? ` <span class="faint">${th("analyse.head.round", { round: v("Round") })}</span>` : ""));
    const link = (text) => (/^https?:\/\//i.test(text) ? `<a class="an-link" href="${esc(text)}" target="_blank" rel="noopener noreferrer">${esc(text.replace(/^https?:\/\/(www\.)?/i, ""))}</a>` : esc(text));
    // Chess.com's PGN says Site "Chess.com" and keeps the game's address in Link
    add(th("analyse.head.site"), link(!/^https?:\/\//i.test(v("Site")) && /^https?:\/\//i.test(v("Link")) ? v("Link") : v("Site")));
    add(th("analyse.head.date"), esc(longDate(g.row?.date || v("Date"))));
    // how it ended: the library's own word for a game played here or synced (row.ending), else the PGN's Termination
    const ended = g.row?.ending ? t("analyse.ending." + g.row.ending) : v("Termination") ? terminationWord(v("Termination")) : "";
    add(th("analyse.head.result"), esc(resultText(g.result)) + (ended ? ` <span class="faint">${esc(ended)}</span>` : ""));
    // rated or casual, the variant and the tournament: known for games played here and synced from Lichess only
    if (g.row?.rated != null) add(th("analyse.head.rated"), th(g.row.rated ? "analyse.rated" : "analyse.casual"));
    if (g.row?.variant) add(th("analyse.head.variant"), esc(has("analyse.variant." + g.row.variant) ? t("analyse.variant." + g.row.variant) : g.row.variant));
    if (g.row?.tournament) add(th("analyse.head.tournament"), g.row.source === "local" ? th("analyse.thisApp") : link(g.row.tournament));
    const tc = tcText(v("TimeControl"));
    add(th("analyse.head.timeControl"), tc ? `<span class="num">${esc(tc)}</span> <span class="faint">${esc(speedWord(g.row?.speed))}</span>` : esc(g.row?.speed === "correspondence" ? speedWord("correspondence") : ""));
    if (g.opening) add(th("analyse.head.opening"), `${esc(g.opening.name)} <span class="faint num">${esc(g.opening.eco)}</span>`);
    return `
      <section class="an-info" aria-label="${esc(t("analyse.about"))}">
        <dl class="an-props">${rows.join("")}</dl>
        ${g.comment ? `<p class="an-comment">${esc(g.comment)}</p>` : ""}
        <p class="row an-end"><button class="bk" type="button" data-go="edit" data-tip="${esc(withKey(t("analyse.editTip"), "p"))}">${th("analyse.edit")}</button><button class="do del" type="button" data-go="delete" data-tip="${esc(withKey(t("analyse.deleteTip"), "Delete"))}">${th("analyse.delete")}</button></p>
      </section>`;
  }

  freeHTML() {
    return `
      <section class="an-info">
        <p class="an-hint">${th("analyse.freeHint")}</p>
        <p class="row"><a class="bk" href="#/library" data-tip="${esc(withKey(t("app.view.library"), "1"))}">${th("app.view.library")}</a>
          <button class="bk" type="button" data-go="play" data-tip="${esc(withKey(t("analyse.playTip"), "g"))}">${th("analyse.play")}</button>
          <button class="bk" type="button" data-go="edit" data-tip="${esc(withKey(t("analyse.editTip"), "p"))}">${th("analyse.edit")}</button></p>
      </section>`;
  }

  // ── where the cursor is ──
  get here() {
    if (this.vi) return this.vr.moves[this.vi - 1];
    return this.ply ? this.main[this.ply - 1] : null;
  }
  get fen() { return this.here?.fen || this.start; }

  // the position on the board: the cursor's, or the engine line's move being previewed
  get boardFen() { return this.pv ? this.pv.moves[this.pv.ply - 1].fen : this.fen; }

  // draw(): the board and everything around it, for the cursor. The board animates from wherever it is. It ends any
  // preview of an engine line, so every way of moving the cursor (or clicking the current move) leaves it.
  draw(animate = true) {
    if (this.pv) this.endPreviewQuietly();
    const m = this.here, fen = this.fen;
    this.pos = new Chess(fen);
    this.b.set(fen, { lastMove: m ? [m.from, m.to] : null, check: checkSquare(this.pos), animate });
    if (!this.vi && m?.book) this.b.badge(m.to, "book");
    this.b.setOptions({ movable: this.pos.turn() === "w" ? "white" : "black" });
    this.ml.current(this.vi ? this.vr.at : this.ply, this.vi);
    this.$("[data-varrow]").hidden = !this.vi;
    this.strips();
    this.note();
    this.opening();
    this.book();
    if (this.engOn) this.engineHere();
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
    this.vi = 1;
    return true;
  }

  // ── previewing an engine line: the board shows the line's position after move `ply`; the cursor stays ──
  preview(i, ply, line) {
    if (this.eng.at !== this.fen) return;  // the lines on show are for another position
    const c = new Chess(this.fen), moves = [];
    for (const u of line.uci.slice(0, this.panel.plies)) {  // as far as the panel shows the line
      let m;
      try { m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; }
      moves.push({ san: m.san, uci: u, fen: c.fen(), from: m.from, to: m.to });
    }
    if (!moves.length) return;
    this.pv = { line: i, ply: Math.max(1, Math.min(ply, moves.length)), moves };
    this.drawPreview();
  }
  drawPreview() {
    const { line, ply, moves } = this.pv, m = moves[ply - 1];
    this.pos = new Chess(m.fen);
    this.b.set(m.fen, { lastMove: [m.from, m.to], check: checkSquare(this.pos), animate: true });
    this.b.arrows([]);  // the engine's arrows are about the position, not the preview
    this.b.setOptions({ movable: this.pos.turn() === "w" ? "white" : "black" });
    this.panel.preview(line, ply);
    const fen = this.fen.split(" "), first = fen[1] === "b", n = (+fen[5] || 1) + Math.floor((ply - 1 + (first ? 1 : 0)) / 2);
    const white = (ply % 2 === 1) !== first;
    this.$("[data-pvtext]").textContent = t("analyse.previewing", { line: line + 1, move: `${n}${white ? "." : "…"} ${m.san}` });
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
    this.$("[data-pvrow]").hidden = true;
  }

  // ── the move list, and the variation under the move it replaces ──
  renderMoves() {
    this.ml.set(this.main.map((p) => ({ san: p.san, label: p.book ? "book" : null })), this.startPly);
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
    const base = /^(\d+)/.exec(this.game.headers.TimeControl || "");
    return base ? +base[1] * 1000 : null;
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
    this.b?.arrows([]);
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
    if (e.at === fen) { this.engineArrows(); return; }
    e.at = fen;
    e.info = null;
    this.panel.clear();
    this.b.arrows([]);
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
    if (!this.engOn || this.dead || e.at !== this.fen || e.state === "over") return;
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
    if (!this.pv) this.engineArrows();
  }
  // each line's first move as a wavy green arrow (the engine's arrows wiggle; only the user's are straight), graded
  // by how good it is for the side to move: the best opaque, the others more transparent by how much they give away
  // (in win chance) and never as strong as the one above. Drawn weakest first, so the best is on top.
  engineArrows() {
    const info = this.eng.info;
    if (!info || this.pv || !this.engOn) return this.b.arrows([]);
    const lines = [...(info.lines || [])].sort((a, b) => a.multipv - b.multipv).filter((l) => l.uci?.[0]);
    const pov = info.fen.split(" ")[1] === "b" ? -1 : 1;
    const win = (l) => winPct(pov * (l.mate != null ? (l.mate > 0 ? 1 : -1) * (100000 - Math.abs(l.mate) * 100) : l.cp || 0));
    const list = [], seen = new Set();
    let top = null, strength = 1;
    for (const l of lines) {
      const mv = l.uci[0].slice(0, 4);
      if (seen.has(mv)) continue;
      seen.add(mv);
      const w = win(l);
      if (top == null) top = w;
      else strength = Math.max(0, Math.min(strength - 0.2, 0.7 * (1 - (top - w) / 25)));
      list.push({ from: mv.slice(0, 2), to: mv.slice(2, 4), colour: "green", wave: true, strength });
    }
    this.b.arrows(list.reverse());
  }

  onStopped(m) {
    const e = this.eng;
    if (this.dead || !m || m.fen !== e.sent) return;
    e.sent = null;
    if (m.reason === "replaced") {
      e.state = "replaced";
      this.showReplaced(true, m.error);
    } else if (m.reason === "missing") {
      e.state = "missing";
      this.panel.state(m.error || t("analyse.eng.missing"), { button: this.installButton() });
      this.bar.set(null);
      this.b.arrows([]);
    } else {
      e.state = "error";
      this.panel.state(m.error || t("analyse.eng.stopped"), { button: { label: t("analyse.eng.tryAgain"), tip: withKey(t("analyse.eng.tryAgainTip"), "r"), run: () => this.takeBack() } });
      this.bar.set(null);
      this.b.arrows([]);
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
    this.b.arrows([]);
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

  // ── delete: asks first, then the file goes to the data folder's trash ──
  async remove() {
    if (this.mode !== "game") return;
    const g = this.game, h = g.headers;
    const who = { white: h.White || t("app.white"), black: h.Black || t("app.black"), date: longDate(g.row?.date) };
    const yes = await ask(t("analyse.deleteTitle"), t(who.date ? "analyse.deleteText" : "analyse.deleteTextNoDate", who), t("analyse.delete"), "do del");
    if (!yes || this.dead) return;
    try {
      await api("/api/games/" + encodeURIComponent(g.id), { method: "DELETE" });
    } catch (err) {
      toast(err.message);
      return;
    }
    toast(t("analyse.deleted"));
    app.go("library");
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
        arrows: () => this.toggleArrows(), back: () => this.backToGame(), delete: () => this.remove(), play: () => this.playFromHere(), edit: () => this.editHere(),
        pvback: () => this.endPreview() };
      if (go && acts[go]) return acts[go]();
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
    this.onUp = () => setTimeout(() => { if (this.boardHost.contains(document.activeElement)) document.activeElement.blur(); });
    this.boardHost.addEventListener("pointerup", this.onUp);
    this.onSettings = () => this.b.setOptions({ coords: S.settings.coords, legalDots: S.settings.legalDots, promote: S.settings.autoQueen ? () => "q" : undefined });
    document.addEventListener("settings", this.onSettings);
  }

  destroy() {
    clearTimeout(this.bookT);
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
  }
}

// ── a game's words from its data: the speed ("blitz") and the PGN's Termination ("Time forfeit"), in this
//    language when the catalog knows them (analyse.speed.<speed>, analyse.termination.<termination in camelCase>) ──
const speedWord = (sp) => (sp && has("analyse.speed." + sp) ? t("analyse.speed." + sp) : sp || "");
function terminationWord(term) {
  const low = term.toLowerCase(), k = "analyse.termination." + low.replace(/ (\w)/g, (_, c) => c.toUpperCase());
  return has(k) ? t(k) : low;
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
key({ keys: ["p"], label: t("analyse.key.edit"), group: G, view: "analyse", run: on((a) => a.editHere()) });
key({ keys: ["g"], label: t("analyse.key.play"), group: G, view: "analyse", when: () => view?.mode === "free", run: on((a) => a.playFromHere()) });
