// Play's live Lichess game (#/play/lichess/<id>, M6 Step 4b): the same board, strips, clocks, move list and result
// card as a local game, drawn from the boardView the server streams (S.lgames, kept by app.js) and played through
// POST /api/lichess/games/<id>/<action>. The server never applies a move: our move shows at once as a pending one and
// the next stream state is the truth. While it is the opponent's turn our pieces can be picked for a premove, held
// until their move arrives. No engine or book: the fair-play lock is on while the game runs.
import { S, app } from "../state.js";
import { api, esc, el, toast, ask, withKey } from "../ui.js";
import { Board, pieceSVG } from "../board/board.js";
import { MoveList } from "../analysis/movelist.js";
import { Chess } from "../vendor/chess.js";
import { START, startPly, checkSquare, pinned, replayLine } from "../position.js";
import { clockText, colourName, speedName, tcText } from "../words.js";
import { t, th } from "../i18n/i18n.js";

const LOW = 20000;  // under 20 s a clock turns red and pulses
const other = (c) => (c === "w" ? "b" : "w");
const side = (c) => (c === "w" ? "white" : "black");
const offerColour = (o) => (o === "white" ? "w" : o === "black" ? "b" : null);

// liveScreen(ctx, id): the live game's screen. ctx is Play's (ctx.show, ctx.setup), so its keys act on this.
export function liveScreen(ctx, id) {
  return new LiveGame(ctx, id);
}

class LiveGame {
  constructor(ctx, id) {
    this.ctx = ctx;
    this.root = ctx.root;
    this.id = id;
    this.screen = "game";
    this.lichess = true;   // play.js's keys that only make sense in a local game check this
    this.viewing = null;   // a ply number while looking back; null: the live position
    this.pending = null;   // our move sent but not yet in the stream: { uci }
    this.posting = false;  // its POST is in flight
    this.premoveMove = null; // { from, to, uci } held while it's the opponent's turn
    this.savedId = null;   // the library id once the server has it
    this.botError = "";    // always "": no bot here
    this.over = null;      // { status } once the game has ended
    this.finishing = false; // always false: the server finishes and saves
    this.serverUcis = [];
    this.built = false;
    this.dead = false;
    this.lastClaim = -2;
    this.v = S.lgames.get(id) || null;

    this.onLgame = (e) => { if (e.detail?.id === id) this.update(); };
    this.onSettings = () => { if (this.board) this.board.setOptions(this.boardPrefs()); };
    document.addEventListener("lgame", this.onLgame);
    document.addEventListener("settings", this.onSettings);

    if (this.v) this.build();
    else this.placeholder();
    this.tick = this.tick.bind(this);
    this.raf = requestAnimationFrame(this.tick);
  }

  // ── the view's data ──
  our() { return this.v?.color === "black" ? "b" : "w"; }
  opponentColour() { return other(this.our()); }
  playerOf(c) { return c === "w" ? this.v?.white : this.v?.black; }
  nameOf(c) {
    const p = this.playerOf(c);
    if (!p) return "?";
    if (p.ai) return t("play.live.ai", { n: p.ai });
    const rating = p.rating ? String(p.rating) + (p.provisional ? "?" : "") : "";
    return [p.title, p.name, rating].filter(Boolean).join(" ") || "?";
  }
  opponentName() {
    const p = this.playerOf(this.opponentColour());
    if (!p) return "?";
    return p.ai ? t("play.live.ai", { n: p.ai }) : p.name || "?";
  }
  moverOf(i) { return i % 2 === 0 ? this.startTurn : other(this.startTurn); }

  placeholder() {
    this.root.innerHTML = `<section class="pl"><p class="faint pad">${esc(t("play.live.notHere"))} <a href="#/play">${esc(t("play.live.backToPlay"))}</a></p></section>`;
  }

  // ── the page ──
  build() {
    const strip = (pos) => `
      <div class="pl-strip" data-pos="${pos}">
        <span class="pl-who"><span class="pl-king"></span><span class="pl-name"></span><span class="pl-turn label">${th("play.toMove")}</span></span>
        <span class="pl-clock num" role="timer" aria-live="off"></span>
      </div>`;
    this.root.innerHTML = `
      <section class="pl pl-game">
        <div class="pl-main">${strip("top")}<div class="pl-board"></div>${strip("bottom")}</div>
        <aside class="pl-side">
          <p class="pl-live-meta"><span class="label">Lichess</span><span class="pl-live-speed"></span></p>
          <div class="pl-head">
            <p class="pl-status" role="status"></p>
            <button class="bk" type="button" data-act="flip" data-tip="${esc(withKey(t("play.flipBoard"), "f"))}">${th("play.flip")}</button>
          </div>
          <div class="pl-result" hidden></div>
          <p class="row pl-ctrl">
            <button class="bk" type="button" data-act="resign" data-tip="${esc(withKey(t("play.resign"), "r"))}">${th("play.resign")}</button>
            <button class="bk" type="button" data-act="draw" data-tip="${esc(withKey(t("play.drawTip"), "d"))}">${th("play.draw")}</button>
            <button class="bk" type="button" data-act="takeback" data-tip="${esc(withKey(t("play.takebackTip"), "u"))}">${th("play.takeback")}</button>
            <button class="bk" type="button" data-act="claim-victory" hidden>${th("play.live.claimVictory")}</button>
            <button class="bk" type="button" data-act="claim-draw" hidden>${th("play.live.claimDraw")}</button>
          </p>
          <div class="pl-moves"></div>
        </aside>
      </section>`;
    this.strips = {};
    for (const s of this.root.querySelectorAll(".pl-strip")) this.strips[s.dataset.pos] = s;
    this.boardHost = this.root.querySelector(".pl-board");
    this.board = new Board(this.boardHost, {
      orientation: side(this.our()),
      dests: (sq) => this.dests(sq),
      pinned: (sq) => this.pinnedAt(sq),
      onMove: (from, to, promotion) => this.move(from, to, promotion),
      ...this.boardPrefs(),
    });
    this.list = new MoveList(this.root.querySelector(".pl-moves"), { onPick: (ply) => this.look(ply === this.sans.length ? null : ply) });
    this.wire();
    this.serverUcis = this.v.moves ? this.v.moves.split(" ").filter(Boolean) : [];
    this.savedId = this.v.saved || null;
    this.over = this.v.status === "created" || this.v.status === "started" ? null : { status: this.v.status };
    this.rebuild();
    this.resetClocks();
    this.built = true;
    this.render(false);
  }

  wire() {
    this.onClick = (e) => {
      const b = e.target.closest("[data-act]");
      if (!b || b.disabled || b.getAttribute("aria-disabled") === "true") return;
      ({
        resign: () => this.resign(), draw: () => this.offerDraw(), takeback: () => this.takeback(),
        "claim-victory": () => this.action("claim-victory"), "claim-draw": () => this.action("claim-draw"),
        "draw-accept": () => this.answerDraw(true), "draw-decline": () => this.answerDraw(false),
        "takeback-accept": () => this.answerTakeback(true), "takeback-decline": () => this.answerTakeback(false),
        flip: () => this.flip(), live: () => this.look(null), analyse: () => this.analyse(),
        setup: () => this.newGame(), library: () => app.go("library"),
      })[b.dataset.act]?.();
    };
    this.root.addEventListener("click", this.onClick);
    // a premove is cancelled by a click on an empty square, a right-click or Esc
    this.onBoardDown = (e) => {
      if (!this.premoveMove) return;
      if (e.button === 2) return this.setPremove(null);
      if (e.button !== 0) return;
      const sq = this.board.sqAt(e.clientX, e.clientY);
      if (sq && !this.board.pos.get(sq)) this.setPremove(null);
    };
    this.boardHost.addEventListener("pointerdown", this.onBoardDown, true);
    this.onKey = (e) => {
      if (e.key === "Escape" && this.premoveMove) { e.preventDefault(); this.setPremove(null); }
    };
    document.addEventListener("keydown", this.onKey);
  }

  boardPrefs() {
    return { coords: S.settings.coords, legalDots: S.settings.legalDots, promote: S.settings.autoQueen ? () => "q" : undefined };
  }

  // ── the stream's state ──
  update() {
    if (this.dead) return;
    const v = S.lgames.get(this.id);
    if (!v) return;  // dropped (ten minutes after it ended, or at sign-out): the page can stay as it is
    this.v = v;
    if (!this.built) return this.build();
    this.savedId = v.saved || null;
    this.over = v.status === "created" || v.status === "started" ? null : { status: v.status };
    const next = v.moves ? v.moves.split(" ").filter(Boolean) : [];
    const old = this.serverUcis;
    const prefix = next.length >= old.length && old.every((u, i) => next[i] === u);
    if (prefix) {
      this.serverUcis = next;
      // our move came back: done. Something else came in its place after Lichess took the POST (the turn wasn't
      // ours after all): the stream is the truth, and the pending move goes
      if (this.pending && next.length > old.length && (next[old.length] === this.pending.uci || !this.posting)) this.pending = null;
    } else {
      // a takeback, or a rewrite: start again from the stream's list
      this.serverUcis = next;
      if (!this.posting) this.pending = null;
    }
    this.rebuild();
    if (!this.pending) this.resetClocks();
    if (this.over) this.setPremove(null);
    this.tryPremove();
    this.render();
  }

  // the position, the SANs, the FENs and the last move after every ply, from the start and the stream's moves, plus
  // our pending move on top
  rebuild() {
    const v = this.v;
    const startFen = v.initialFen && v.initialFen !== "startpos" ? v.initialFen : START;
    const chess = new Chess(startFen);
    this.startTurn = chess.turn();
    this.startPlyN = startPly(startFen);
    const moves = replayLine(chess, this.serverUcis);
    this.fens = [startFen];
    this.lasts = [null];
    this.sans = [];
    this.ucis = [];
    for (const m of moves) {
      this.fens.push(m.fen);
      this.lasts.push([m.from, m.to]);
      this.sans.push(m.san);
      this.ucis.push(m.uci);
    }
    if (this.pending) {
      try {
        const pm = chess.move({ from: this.pending.uci.slice(0, 2), to: this.pending.uci.slice(2, 4), promotion: this.pending.uci[4] });
        this.fens.push(chess.fen());
        this.lasts.push([pm.from, pm.to]);
        this.sans.push(pm.san);
        this.ucis.push(this.pending.uci);
      } catch {
        this.pending = null;
      }
    }
    this.chess = chess;
    this.pre = this.makePremovePosition();
  }

  // The position with our side to move, for a premove's destinations: it's the opponent's turn in the real one.
  // Null when that can't be a position (the opponent is in check, or the game is over).
  makePremovePosition() {
    if (!this.chess || this.chess.isGameOver() || this.chess.inCheck()) return null;
    const parts = this.chess.fen().split(" ");
    parts[1] = this.our();
    parts[3] = "-";  // no en passant: the opponent's last move may not make sense for us
    try { return new Chess(parts.join(" ")); } catch { return null; }
  }

  // the position the board's destinations come from: ours to move, or the premove one
  inputChess() {
    if (!this.chess || this.pending || this.viewing !== null || !this.playing()) return null;
    return this.chess.turn() === this.our() ? this.chess : this.pre;
  }
  dests(sq) {
    const c = this.inputChess();
    return c ? [...new Set(c.moves({ square: sq, verbose: true }).map((m) => m.to))] : [];
  }
  pinnedAt(sq) {
    const c = this.inputChess();
    return c ? pinned(c, sq) : false;
  }

  // ── clocks: Lichess's times, aged by the view's "age", counted down locally ──
  resetClocks() {
    if (!this.v) return;
    const at = S.lgameAt.get(this.id) ?? performance.now();
    const stateAt = at - (this.v.age || 0);
    const elapsed = Math.max(0, performance.now() - stateAt);
    this.left = { w: this.v.wtime || 0, b: this.v.btime || 0 };
    this.since = performance.now();
    this.stateAt = stateAt;
    if (this.running()) {
      const turn = this.chess.turn();
      this.left[turn] = Math.max(0, this.left[turn] - elapsed);
    }
  }
  running() {
    return !!this.v?.clock && this.v.status === "started" && this.sans.length >= 2 && !this.over;
  }
  timeLeft(c) {
    const ms = this.left?.[c] ?? 0;
    return this.running() && c === this.chess.turn() ? Math.max(0, ms - (performance.now() - this.since)) : ms;
  }
  tick() {
    this.raf = requestAnimationFrame(this.tick);
    if (this.dead || !this.built) return;
    this.paintClocks();
    const claim = this.claimLeft();
    if (claim !== this.lastClaim) {
      this.lastClaim = claim;
      this.renderStatus();
      this.renderControls();
    }
  }
  paintClocks() {
    for (const s of Object.values(this.strips || {})) {
      const c = s.dataset.c;
      if (!c) continue;
      const ms = this.timeLeft(c), clock = s.querySelector(".pl-clock");
      const text = this.v?.clock ? clockText(ms) : "";
      if (clock.textContent !== text) clock.textContent = text;
      s.classList.toggle("low", !!this.v?.clock && ms < LOW && !this.over);
    }
  }
  // seconds until the win can be claimed (0 now, -1 none), aged like the clocks
  claimLeft() {
    const v = this.v;
    if (!v?.opponentGone || !(v.claimWinIn >= 0)) return -1;
    const elapsed = Math.max(0, performance.now() - (this.stateAt ?? performance.now())) / 1000;
    return Math.max(0, Math.ceil(v.claimWinIn - elapsed));
  }

  // ── drawing ──
  render(animate = true) {
    if (!this.built || !this.v) return;
    const n = this.sans.length, ply = this.viewing ?? n;
    const turn = this.chess.turn();
    const playable = this.viewing === null && this.playing() && !this.pending;
    this.board.setOptions({ interactive: playable, movable: playable ? side(this.our()) : null });
    const check = checkSquare(ply === n ? this.chess : new Chess(this.fens[ply]));
    this.board.set(this.fens[ply], { lastMove: this.lasts[ply], check, animate });
    this.board.premove(this.premoveMove?.from, this.premoveMove?.to);
    const meta = this.root.querySelector(".pl-live-speed");
    if (meta) meta.textContent = this.metaText();
    const bottom = this.board.orientation === "white" ? "w" : "b";
    for (const [pos, c] of [["bottom", bottom], ["top", other(bottom)]]) this.paintStrip(pos, c, turn);
    this.list.set(this.sans.map((san) => ({ san })), this.startPlyN);
    this.list.current(ply);
    this.renderStatus();
    this.renderControls();
    if (!this.playing()) this.renderResult();
  }

  metaText() {
    const v = this.v;
    const bits = [speedName(v.speed) || v.speed];
    if (v.clock) bits.push(tcText(Math.round(v.clock.initial / 1000), Math.round(v.clock.increment / 1000)) || clockText(v.clock.initial));
    bits.push(v.rated ? t("analyse.rated") : t("analyse.casual"));
    return " · " + bits.filter(Boolean).join(" · ");
  }

  paintStrip(pos, c, turn) {
    const s = this.strips[pos];
    s.dataset.c = c;
    s.querySelector(".pl-king").innerHTML = pieceSVG(c + "K");
    const nameEl = s.querySelector(".pl-name");
    const name = this.nameOf(c);
    nameEl.replaceChildren();
    if (c !== this.our() && this.v.url) {
      const a = el("a", null, name);
      a.href = this.v.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      nameEl.append(a);
    } else nameEl.textContent = name;
    const on = !this.over && turn === c;
    s.classList.toggle("on", on);
    s.classList.toggle("ticking", on && this.running());
    s.querySelector(".pl-clock").setAttribute("aria-label", t("play.clock", { colour: colourName(c) }));
  }

  renderStatus() {
    const s = this.root.querySelector(".pl-status");
    if (!s) return;
    s.replaceChildren();
    s.classList.remove("bad");
    const btn = (text, act, cls = "bk") => {
      const b = el("button", cls, text);
      b.type = "button";
      b.dataset.act = act;
      return b;
    };
    if (this.viewing !== null) {
      const v = this.viewing;
      const move = `${Math.ceil((this.startPlyN + v) / 2)}${(this.startPlyN + v) % 2 ? "." : "…"} ${this.sans[v - 1]}`;
      s.innerHTML = (v === 0 ? th("play.status.lookingStart") : th("play.status.lookingAt", { move })) + " ";
      for (const b of s.querySelectorAll("b")) b.replaceWith(el("span", "label faint", b.textContent));
      s.append(btn(t("play.status.back"), "live"));
      return;
    }
    if (!this.v) return;
    if (this.over) { s.append(el("span", "label faint", t("play.live.over"))); return; }
    if (this.v.stream === "retrying") {
      s.classList.add("bad");
      s.append(el("span", "pl-glyph", "×"), t("play.live.reconnecting"));
      return;
    }
    const claim = this.claimLeft();
    if (this.v.opponentGone) {
      const name = this.opponentName();
      s.append(claim > 0 ? t("play.live.gone", { name, n: claim }) : t("play.live.goneNow", { name }));
      return;
    }
    const drawOffer = offerColour(this.v.drawOffer), takebackOffer = offerColour(this.v.takebackOffer);
    if (drawOffer === this.opponentColour()) {
      s.append(t("play.live.offersDraw", { name: this.opponentName() }), btn(t("play.live.accept"), "draw-accept", "do"), btn(t("play.live.decline"), "draw-decline"));
      return;
    }
    if (takebackOffer === this.opponentColour()) {
      s.append(t("play.live.asksTakeback", { name: this.opponentName() }), btn(t("play.live.accept"), "takeback-accept", "do"), btn(t("play.live.decline"), "takeback-decline"));
      return;
    }
    if (drawOffer === this.our()) { s.append(t("play.live.drawOffered")); return; }
    if (takebackOffer === this.our()) { s.append(t("play.live.takebackOffered")); return; }
    const turn = this.chess.turn();
    if (turn === this.our()) {
      s.append(el("span", "label", t("play.live.yourMove")));
      if (this.chess.inCheck()) s.append(" · " + t("play.status.inCheckYou"));
    } else {
      const name = this.nameOf(turn);
      s.append(el("span", "label", t("play.live.opponentMove", { name })));
      if (this.chess.inCheck()) s.append(" · " + t("play.status.inCheck", { name }));
    }
    if (!this.v.clock && this.v.daysPerTurn) s.append(" · " + t("play.live.daysPerTurn", { n: this.v.daysPerTurn }));
  }

  renderControls() {
    if (!this.built) return;
    const q = (a) => this.root.querySelector(`[data-act="${a}"]`);
    const abort = this.playing() && this.sans.length < 2;
    const resign = q("resign");
    if (resign) {
      resign.textContent = abort ? t("play.live.abort") : t("play.resign");
      resign.dataset.tip = withKey(abort ? t("play.live.abort") : t("play.resign"), "r");
      resign.disabled = !this.playing();
    }
    const draw = q("draw");
    if (draw) draw.disabled = !this.playing() || offerColour(this.v?.drawOffer) === this.our();
    const takeback = q("takeback");
    if (takeback) takeback.disabled = !this.canTakeback();
    const victory = q("claim-victory");
    if (victory) victory.hidden = !(this.v?.opponentGone && this.claimLeft() === 0 && this.playing());
    const claimDraw = q("claim-draw");
    if (claimDraw) claimDraw.hidden = !(this.playing() && (this.chess.isThreefoldRepetition() || this.chess.isDrawByFiftyMoves()));
  }

  renderResult() {
    const box = this.root.querySelector(".pl-result");
    if (!box || !this.v) return;
    const v = this.v;
    const key = `${v.status}|${v.winner}|${v.saved}|${v.saveError}`;
    if (key === this.resultKey) return;
    this.resultKey = key;
    const us = this.our();
    const won = v.winner && v.winner === side(us), lost = v.winner && v.winner !== side(us);
    const head = v.status === "aborted" ? t("play.live.aborted") : v.status === "noStart" ? t("play.live.noStart")
      : won ? t("play.result.winsYou") : lost ? t("play.live.youLost") : t("play.result.draw");
    const why = {
      mate: () => (won ? t("play.live.end.mateYou") : t("play.live.end.mate")),
      resign: () => t("play.live.end.resign", { name: this.nameOf(lost ? us : this.opponentColour()) }),
      outoftime: () => t("play.live.end.time", { name: this.nameOf(lost ? us : this.opponentColour()) }),
      timeout: () => t("play.live.end.timeout", { name: this.opponentName() }),
      draw: () => t("play.live.end.draw"),
      stalemate: () => t("play.live.end.stalemate"),
      aborted: () => t("play.live.end.aborted"),
      noStart: () => t("play.live.end.noStart"),
    }[v.status]?.() || t("play.live.end.over");
    const score = v.winner ? (v.winner === "white" ? "1-0" : "0-1") : v.status === "draw" || v.status === "stalemate" ? "½–½" : "*";
    const quiet = v.status === "aborted" || v.status === "noStart";
    const save = quiet ? "" : v.saved ? "" : v.saveError
      ? `<p class="pl-res-why bad"><span class="pl-glyph">×</span>${esc(t("play.result.notSaved", { error: v.saveError }))}</p>`
      : `<p class="pl-res-why faint">${esc(t("play.live.saving"))}</p>`;
    box.innerHTML = `
      <p class="label faint">${th("play.result.over")} · <span class="num">${esc(score)}</span></p>
      <h2 class="pl-res-h">${esc(head)}</h2>
      <p class="pl-res-why">${esc(why)}</p>
      ${save}
      <p class="row pl-res-acts">
        ${v.saved && !quiet ? `<button class="do" type="button" data-act="analyse" data-tip="${esc(withKey(t("play.result.analyseTip"), "a"))}">${th("play.analyse")}</button>` : ""}
        <a class="bk" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">${esc(t("app.fair.open"))}</a>
        <button class="bk" type="button" data-act="setup">${th("play.result.newGame")}</button>
        <button class="bk" type="button" data-act="library">${th("app.view.library")}</button>
      </p>`;
    box.hidden = false;
    const ctrl = this.root.querySelector(".pl-ctrl");
    if (ctrl) ctrl.hidden = true;
  }

  // ── moves ──
  playing() {
    return !!this.v && (this.v.status === "created" || this.v.status === "started");
  }

  // a move made on the board: ours, or (on the opponent's turn) a premove
  move(from, to, promotion) {
    if (!this.playing() || this.viewing !== null || this.pending) return false;
    if (this.chess.turn() !== this.our()) {
      const pre = this.pre;
      if (!pre) return false;
      const cands = pre.moves({ square: from, verbose: true }).filter((m) => m.to === to);
      if (!cands.length) return false;
      const m = cands.find((x) => !x.promotion) || cands.find((x) => x.promotion === "q") || cands[0];
      this.setPremove({ from, to, uci: from + to + (m.promotion || "") });
      this.render();
      return false;  // the board takes its piece back: a premove is a highlight, not a move
    }
    const cands = this.chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
    if (!cands.length) return false;
    const m = cands.find((x) => !x.promotion) || cands.find((x) => x.promotion === (promotion || "q")) || cands[0];
    this.playMove(from + to + (m.promotion || ""));
    return true;
  }

  // our move at once, then the POST; the stream's next state settles it
  playMove(uci) {
    if (this.pending || !this.playing()) return;
    const increment = this.v.clock?.increment || 0;
    const left = this.running() ? this.timeLeft(this.our()) : this.left?.[this.our()] ?? 0;
    this.pending = { uci };
    this.posting = true;
    if (this.v.clock) {
      this.left[this.our()] = Math.max(0, left) + increment;
      this.since = performance.now();
    }
    this.rebuild();
    this.render();
    api(`/api/lichess/games/${this.id}/move`, { method: "POST", body: { uci } }).then(() => {
      this.posting = false;
    }, (err) => {
      if (this.dead) return;
      this.posting = false;
      this.pending = null;
      toast(err.message);
      this.rebuild();
      this.resetClocks();
      this.render();
    });
  }

  // ── premove ──
  setPremove(p) {
    this.premoveMove = p;
    this.board?.premove(p?.from, p?.to);
  }
  // when the opponent's move arrives and it is legal in the new position, send it; otherwise drop it quietly
  tryPremove() {
    const p = this.premoveMove;
    if (!p || this.pending || !this.playing() || !this.chess || this.chess.turn() !== this.our()) return;
    const cands = this.chess.moves({ square: p.from, verbose: true }).filter((m) => m.to === p.to);
    this.setPremove(null);
    if (!cands.length) return;
    const m = cands.find((x) => !x.promotion) || cands.find((x) => x.promotion === "q") || cands[0];
    this.playMove(p.from + p.to + (m.promotion || ""));
  }

  // ── offers and actions ──
  canTakeback() {
    if (!this.v || !this.playing()) return false;
    if (offerColour(this.v.takebackOffer) === this.our()) return false;
    const last = this.sans.length - 1;
    return last >= 0 && this.moverOf(last) === this.our();
  }
  action(name, body) {
    this.setPremove(null);
    return api(`/api/lichess/games/${this.id}/${name}`, { method: "POST", body }).catch((err) => {
      if (!this.dead) toast(err.message);
    });
  }
  takeback() {
    if (offerColour(this.v?.takebackOffer) === this.opponentColour()) return this.answerTakeback(true);
    if (!this.canTakeback()) return;
    this.action("takeback", { accept: true });
  }
  answerTakeback(accept) {
    if (offerColour(this.v?.takebackOffer) !== this.opponentColour()) return;
    this.action("takeback", { accept });
  }
  offerDraw() {
    if (!this.playing()) return;
    if (offerColour(this.v?.drawOffer) === this.opponentColour()) return this.answerDraw(true);
    if (offerColour(this.v?.drawOffer) === this.our()) return;
    this.action("draw", { accept: true });
  }
  answerDraw(accept) {
    if (offerColour(this.v?.drawOffer) !== this.opponentColour()) return;
    this.action("draw", { accept });
  }
  async resign() {
    if (!this.playing()) return;
    if (this.sans.length < 2) return this.action("abort");
    const ok = await ask(t("play.resignAsk"),
      t("play.resignAskText", { name: this.nameOf(this.our()), colour: colourName(this.our()), winner: this.opponentName() }),
      t("play.resign"));
    if (ok && !this.dead && this.playing()) this.action("resign");
  }

  // ── looking back, flipping, the end ──
  flip() {
    if (!this.board) return;
    this.board.flip();
    this.render(false);
  }
  look(ply) {
    if (!this.built) return;
    if (ply !== null) ply = Math.max(0, Math.min(ply, this.sans.length));
    if (ply === this.sans.length) ply = null;
    if (ply === this.viewing) return;
    this.viewing = ply;
    this.render();
  }
  step(d) {
    this.look((this.viewing ?? this.sans.length) + d);
  }
  canHint() { return false; }
  analyse() { if (this.savedId) app.go("analyse", this.savedId); }
  newGame() {
    app.setArgs([], { replace: true });  // back to #/play, so the setup sheet (not this game) is what a reload shows
    this.ctx.setup();
  }

  destroy() {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    document.removeEventListener("lgame", this.onLgame);
    document.removeEventListener("settings", this.onSettings);
    document.removeEventListener("keydown", this.onKey);
    this.root.removeEventListener("click", this.onClick);
    this.boardHost?.removeEventListener("pointerdown", this.onBoardDown, true);
    this.list?.destroy();
    this.board?.destroy();
  }
}
