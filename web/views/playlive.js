// Play's live Lichess game (#/play/lichess/<id>, M6 Step 4b): the same board, strips, clocks, move list and result
// card as a local game, drawn from the boardView the server streams (S.lgames, kept by app.js) and played through
// POST /api/lichess/games/<id>/<action>. The server never applies a move: our move shows at once as a pending one and
// the next stream state is the truth. While it is the opponent's turn our pieces can be picked for a premove, held
// until their move arrives. No engine or book: the fair-play lock is on while the game runs.
import { S, app } from "../state.js";
import { api, esc, el, toast, ask, withKey } from "../ui.js";
import { expectGame, markLocal } from "../challenges.js";
import { speedOf } from "./lichessrules.js";
import { Board, pieceSVG } from "../board/board.js";
import { MoveList } from "../analysis/movelist.js";
import { Chess } from "../vendor/chess.js";
import { START, startPly, checkSquare, pinned, replayLine } from "../position.js";
import { clockText, colourName, speedName, tcText } from "../words.js";
import { t, th } from "../i18n/i18n.js";
import { PlayerCards } from "./playercard.js";
import { LOW, other, side, stripHTML, material, paintCaps, statusButton, lookingBack, uciOf, premoveDests, Premove } from "./playkit.js";
import { boardKeysBack } from "../board/keysback.js";

const offerColour = (o) => (o === "white" ? "w" : o === "black" ? "b" : null);

// liveScreen(ctx, id): the live game's screen. ctx is Play's (ctx.show, ctx.setup); play.js's game keys (← → Home End f) act on this.
export function liveScreen(ctx, id) {
  return new LiveGame(ctx, id);
}

class LiveGame {
  constructor(ctx, id) {
    this.ctx = ctx;
    this.root = ctx.root;
    this.id = id;
    this.screen = "game";
    this.viewing = null;   // a ply number while looking back; null: the live position
    this.pending = null;   // our move sent but not yet in the stream: { uci }
    this.posting = false;  // its POST is in flight
    this.premove = null;   // our premove (playkit's Premove), made once the board is
    this.savedId = null;   // the library id once the server has it
    this.botError = "";    // always "": no bot here
    this.over = null;      // { status } once the game has ended
    this.finishing = false; // always false: the server finishes and saves
    this.serverUcis = [];
    this.built = false;
    this.dead = false;
    this.lastClaim = -2;
    this.rematchId = null;    // the rematch challenge we sent, while it waits
    this.rematchGone = null;  // {why, reason} once it's declined or expired
    this.localId = null;     // a challenge the result card shows itself, so the global card stays away
    this.v = S.lgames.get(id) || null;

    this.onLgame = (e) => { if (e.detail?.id === id) this.update(); };
    this.onSettings = () => { if (this.board) this.board.setOptions(this.boardPrefs()); };
    this.onChallenges = (e) => this.challengesChanged(e.detail || {});
    document.addEventListener("lgame", this.onLgame);
    document.addEventListener("settings", this.onSettings);
    document.addEventListener("challenges", this.onChallenges);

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
    this.root.innerHTML = `
      <section class="pl pl-game">
        <div class="pl-main">${stripHTML("top")}<div class="pl-board"></div>${stripHTML("bottom")}</div>
        <aside class="pl-side">
          <p class="pl-live-meta"><span class="label">Lichess</span><span class="pl-live-speed"></span><a class="pl-live-link" target="_blank" rel="noopener noreferrer" hidden>${th("play.live.gameLink")}</a></p>
          <div class="pl-head">
            <p class="pl-status" role="status"></p>
            <button class="bk" type="button" data-act="flip" data-tip="${esc(withKey(t("play.flipBoard"), "f"))}">${th("play.flip")}</button>
          </div>
          <p class="pl-fm-line" role="timer" aria-live="off" hidden></p><p class="sr pl-fm-say" role="status"></p>
          <div class="pl-result" hidden></div>
          <p class="row pl-ctrl">
            <button class="do" type="button" data-act="draw" data-tip="${esc(t("play.drawTip"))}">${th("play.draw")}</button>
            <button class="do" type="button" data-act="takeback" data-tip="${esc(t("play.takebackTip"))}">${th("play.takeback")}</button>
            <button class="do" type="button" data-act="claim-victory" hidden>${th("play.live.claimVictory")}</button>
            <button class="do" type="button" data-act="claim-draw" hidden>${th("play.live.claimDraw")}</button>
            <button class="do stop" type="button" data-act="resign" data-tip="${esc(t("play.resign"))}">${th("play.resign")}</button>
          </p>
          <div class="pl-moves"></div>
        </aside>
      </section>`;
    this.cards?.destroy();
    this.cards = new PlayerCards({ game: this.id, speed: this.v.speed });
    this.strips = {};
    for (const s of this.root.querySelectorAll(".pl-strip")) {
      this.strips[s.dataset.pos] = s;
      // the first move's countdown, drawn in the strip of the side that has to move (aria-hidden: the line under the board says it)
      const chip = el("span", "pl-fm");
      chip.hidden = true;
      chip.setAttribute("aria-hidden", "true");
      chip.append(el("span", "pl-fm-l label", t("play.live.firstMove.label")), el("span", "pl-fm-n num"));
      s.querySelector(".pl-clock").before(chip);
    }
    this.fmKey = "";
    this.fmSaid = "";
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
        rematch: () => this.rematch(), "rematch-cancel": () => this.cancelRematch(),
        "rematch-accept": () => this.answerRematch(true), "rematch-decline": () => this.answerRematch(false),
      })[b.dataset.act]?.();
    };
    this.root.addEventListener("click", this.onClick);
    this.premove = new Premove(this.board, this.boardHost);
    this.boardKeysBack = boardKeysBack(this.boardHost);  // a click or a move on the board gives ← → back to the view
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
    if (this.over) this.premove.clear();
    this.playPremove();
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
    this.caught = [];  // the piece type each move took ("": none), for the strips' captures
    for (const m of moves) {
      this.caught.push(m.captured);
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
        this.caught.push(pm.captured || "");
        this.ucis.push(this.pending.uci);
      } catch {
        this.pending = null;
      }
    }
    this.chess = chess;
  }

  // on the opponent's turn (our pending move included) a move of ours is a premove
  premoving() { return this.chess.turn() !== this.our(); }
  // where a picked piece may go: its legal moves; on the opponent's turn, its premoves (legal or not: that's for
  // when our turn comes)
  dests(sq) {
    if (!this.chess || this.viewing !== null || !this.playing()) return [];
    if (this.premoving()) return premoveDests(this.chess, sq, this.our());
    return [...new Set(this.chess.moves({ square: sq, verbose: true }).map((m) => m.to))];
  }
  // a pinned piece won't lift on our move; a premove may move it
  pinnedAt(sq) {
    return !!this.chess && !this.premoving() && pinned(this.chess, sq);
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
    this.paintFirstMove();
    const rclock = this.root.querySelector("[data-rematch-clock]");
    const rc = this.rematchId && S.challenges.get(this.rematchId);
    if (rclock && rc) rclock.textContent = clockText(Math.max(0, Date.now() - (rc.since || Date.now())));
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
  // ── the first move's countdown: each side has a short time for its first move (the view's firstMove: ms left as of its
  // state, and the whole time), or Lichess aborts the game. Aged like the clocks, and ticked by the same frame loop. ──
  // → { c: the side that has to move, ms: left now, total } or null
  firstMove() {
    const f = this.v?.firstMove;
    if (!f || !this.playing() || this.pending || this.serverUcis.length >= 2) return null;
    const elapsed = Math.max(0, performance.now() - (this.stateAt ?? performance.now()));
    return { c: this.moverOf(this.serverUcis.length), ms: Math.max(0, f.left - elapsed), total: f.total };
  }
  paintFirstMove() {
    const f = this.firstMove();
    const secs = f ? Math.ceil(f.ms / 1000) : -1;
    const low = !!f && secs <= 10;
    for (const s of Object.values(this.strips || {})) {
      const on = !!f && s.dataset.c === f.c;
      if (on) s.style.setProperty("--fm", String(Math.min(1, f.ms / (f.total || 1))));  // the bar under the strip, smoothly
      else s.style.removeProperty("--fm");
    }
    const key = f ? `${f.c}|${secs}` : "";
    if (key === this.fmKey) return;
    this.fmKey = key;
    const line = this.root.querySelector(".pl-fm-line"), say = this.root.querySelector(".pl-fm-say");
    for (const s of Object.values(this.strips || {})) {
      const on = !!f && s.dataset.c === f.c, chip = s.querySelector(".pl-fm");
      s.classList.toggle("fm", on);
      s.classList.toggle("fm-low", on && low);
      chip.hidden = !on;
      if (on) chip.querySelector(".pl-fm-n").textContent = t("play.live.firstMove.secs", { n: secs });
    }
    if (!line || !say) return;
    if (!f) {
      line.hidden = true;
      line.textContent = "";
      line.classList.remove("fm-low");
      say.textContent = this.fmSaid = "";
      return;
    }
    const ours = f.c === this.our(), late = secs <= 0, name = this.opponentName();
    line.hidden = false;
    line.classList.toggle("fm-low", low);
    line.textContent = late ? t("play.live.firstMove.late") : ours ? t("play.live.firstMove.you", { n: secs }) : t("play.live.firstMove.them", { name, n: secs });
    // a screen reader hears it once for each side's wait (and once more if the time runs out), not every second
    const said = `${f.c}|${late}`;
    if (said !== this.fmSaid) {
      this.fmSaid = said;
      say.textContent = late ? t("play.live.firstMove.late") : ours ? t("play.live.firstMove.sayYou", { n: secs }) : t("play.live.firstMove.sayThem", { name, n: secs });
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
    const playable = this.viewing === null && this.playing();  // our move, or a premove on theirs
    this.board.setOptions({ interactive: playable, movable: playable ? side(this.our()) : null });
    const check = checkSquare(ply === n ? this.chess : new Chess(this.fens[ply]));
    this.board.set(this.fens[ply], { lastMove: this.lasts[ply], check, animate });
    this.premove.draw();
    const meta = this.root.querySelector(".pl-live-speed");
    if (meta) meta.textContent = this.metaText();
    const link = this.root.querySelector(".pl-live-link");  // the game on lichess.org (the names open the player cards)
    if (link) {
      link.hidden = !this.v.url;
      if (this.v.url && link.getAttribute("href") !== this.v.url) link.href = this.v.url;
    }
    const bottom = this.board.orientation === "white" ? "w" : "b";
    const mat = material(this.caught, this.startTurn, this.fens[ply], ply);  // what each side has taken by the position on show
    for (const [pos, c] of [["bottom", bottom], ["top", other(bottom)]]) this.paintStrip(pos, c, turn, mat[c]);
    this.fmKey = null;  // the strips may have changed sides
    this.paintFirstMove();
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

  paintStrip(pos, c, turn, mat) {
    const s = this.strips[pos];
    s.dataset.c = c;
    paintCaps(s, mat);
    s.querySelector(".pl-king").innerHTML = pieceSVG(c + "K");
    this.paintName(s.querySelector(".pl-name"), c);
    const on = !this.over && turn === c;
    s.classList.toggle("on", on);
    s.classList.toggle("ticking", on && this.running());
    s.querySelector(".pl-clock").setAttribute("aria-label", t("play.clock", { colour: colourName(c) }));
  }

  // A person's name is a button that opens their card (the computer's, or a side with no name yet, is plain text).
  // This runs on every repaint, so the button stays as it is (and keeps the focus, and an open card) when nothing changed.
  paintName(nameEl, c) {
    const p = this.playerOf(c), text = this.nameOf(c);
    const btn = nameEl.firstElementChild;
    if (!p || p.ai || !p.name) {
      if (btn || nameEl.textContent !== text) nameEl.textContent = text;
      return;
    }
    const b = btn || this.cards.button();
    if (!btn) nameEl.replaceChildren(b);
    if (b.textContent !== text) b.textContent = text;
    this.cards.bind(b, { name: p.name, title: p.title, self: c === this.our() });
  }

  renderStatus() {
    const s = this.root.querySelector(".pl-status");
    if (!s) return;
    s.replaceChildren();
    s.classList.remove("bad");
    const btn = (text, act, cls) => statusButton(text, act, { cls });
    if (this.viewing !== null) return lookingBack(s, this.viewing, this.startPlyN, this.sans);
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
      s.append(t("play.live.offersDraw", { name: this.opponentName() }), btn(t("play.live.accept"), "draw-accept", "do go"), btn(t("play.live.decline"), "draw-decline", "do stop"));
      return;
    }
    if (takebackOffer === this.opponentColour()) {
      s.append(t("play.live.asksTakeback", { name: this.opponentName() }), btn(t("play.live.accept"), "takeback-accept", "do go"), btn(t("play.live.decline"), "takeback-decline", "do stop"));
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
      resign.dataset.tip = abort ? t("play.live.abort") : t("play.resign");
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
    const rc = this.rematchChallenge();
    this.syncLocal(rc);
    const key = `${v.status}|${v.winner}|${v.saved}|${v.saveError}|${this.rematchId}|${this.rematchGone?.why || ""}|${rc?.id || ""}`;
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
    // a rematch: offered (to the AI or the same person), waiting for an answer, and what came of it
    const rematch = this.canRematch()
      ? `<button class="do go" type="button" data-act="rematch" data-tip="${esc(t("play.result.rematchTip"))}">${th("play.result.rematch")}</button>` : "";
    const wanted = rc
      ? `<p class="pl-res-rematch">${th("play.lichess.rematchWants", { name: rc.challenger?.name || this.opponentName() })} <button class="do go" type="button" data-act="rematch-accept">${th("play.live.accept")}</button> <button class="do stop" type="button" data-act="rematch-decline">${th("play.live.decline")}</button></p>` : "";
    box.innerHTML = `
      <p class="label faint">${th("play.result.over")} · <span class="num">${esc(score)}</span></p>
      <h2 class="pl-res-h">${esc(head)}</h2>
      <p class="pl-res-why">${esc(why)}</p>
      ${save}
      ${this.rematchLine()}
      ${wanted}
      <p class="row pl-res-acts">
        ${v.saved && !quiet ? `<button class="do go" type="button" data-act="analyse" data-tip="${esc(t("play.result.analyseTip"))}">${th("play.analyse")}</button>` : ""}
        <a class="bk" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">${esc(t("app.fair.open"))}</a>
        ${rematch}
        <button class="do go" type="button" data-act="setup">${th("play.result.newGame")}</button>
        <button class="bk" type="button" data-act="library">${th("app.view.library")}</button>
      </p>`;
    box.hidden = false;
    const ctrl = this.root.querySelector(".pl-ctrl");
    if (ctrl) ctrl.hidden = true;
  }

  // ── a rematch: a challenge to the same opponent (or the AI), with the colours swapped ──
  tc() {
    const c = this.v?.clock;
    if (c) return { limit: Math.round(c.initial / 1000), inc: Math.round(c.increment / 1000), days: 0 };
    return { limit: 0, inc: 0, days: this.v?.daysPerTurn || 0 };
  }
  canRematch() {
    if (!this.v || this.playing()) return false;
    const opp = this.playerOf(this.opponentColour());
    if (!opp || (!opp.ai && !opp.name)) return false;
    const tc = this.tc(), speed = speedOf(tc.limit, tc.inc, tc.days);
    return speed !== "bullet" && speed !== "ultraBullet";  // the Board API couldn't have played it anyway
  }
  async rematch() {
    if (!this.canRematch() || this.rematchId) return;
    const opp = this.playerOf(this.opponentColour()), tc = this.tc();
    const color = other(this.our()) === "w" ? "white" : "black";
    try {
      const res = opp.ai
        ? await api("/api/lichess/challenge/ai", { method: "POST", body: { level: opp.ai, limit: tc.limit, increment: tc.inc, days: tc.days, color } })
        : await api("/api/lichess/challenge", { method: "POST", body: { username: opp.name, limit: tc.limit, increment: tc.inc, days: tc.days, rated: !!this.v.rated, color } });
      if (this.dead) return;
      this.rematchId = res?.gameId || res?.challenge?.id || null;
      // the AI starts at once (30 s is plenty); a person may answer much later, so that one lasts until it's gone
      if (this.rematchId) expectGame(this.rematchId, res?.gameId ? 30000 : Infinity);
      this.rematchGone = null;
      this.resultKey = null;
      this.renderResult();
    } catch (err) {
      if (!this.dead) toast(err.message);
    }
  }
  async cancelRematch() {
    if (!this.rematchId) return;
    try {
      await api(`/api/lichess/challenges/${encodeURIComponent(this.rematchId)}/cancel`, { method: "POST" });
    } catch (err) {
      if (!this.dead) toast(err.message);
    }
  }
  async answerRematch(accept) {
    const c = this.rematchChallenge();
    if (!c) return;
    try {
      if (accept) {
        await api(`/api/lichess/challenges/${encodeURIComponent(c.id)}/accept`, { method: "POST" });
        expectGame(c.id);
      } else {
        await api(`/api/lichess/challenges/${encodeURIComponent(c.id)}/decline`, { method: "POST", body: { reason: "generic" } });
      }
    } catch (err) {
      if (!this.dead) toast(err.message);
    }
  }
  // the incoming rematch for this game: its rematchOf, or (when that's missing) the same opponent's, just after it
  rematchChallenge() {
    if (!this.v || this.playing()) return null;
    const opp = this.playerOf(this.opponentColour());
    return [...S.challenges.values()].find((c) => c.direction === "in" &&
      (c.rematchOf === this.v.id || (!c.rematchOf && opp?.name && c.challenger?.name === opp.name && Date.now() - (c.since || 0) < 120000))) || null;
  }
  // the rematch challenge shown on the card is hidden from the global stack while this screen draws it
  syncLocal(c) {
    const id = c?.id || null;
    if (id === this.localId) return;
    if (this.localId) markLocal(this.localId, false);
    this.localId = id;
    if (id) markLocal(id, true);
  }
  rematchLine() {
    if (this.rematchGone) {
      const name = this.opponentName();
      if (this.rematchGone.why === "expired") return `<p class="pl-res-why">${esc(t("play.lichess.noAnswer", { name }))}</p>`;
      if (this.rematchGone.why === "declined") return `<p class="pl-res-why">${esc(t("play.lichess.declined", { name, reason: this.rematchGone.reason || t("play.lichess.noReason") }))}</p>`;
      return "";
    }
    const c = this.rematchId && S.challenges.get(this.rematchId);
    if (!c) return "";
    const secs = Math.max(0, Math.floor((Date.now() - (c.since || Date.now())) / 1000));
    return `<p class="pl-res-why">${esc(t("play.lichess.rematchOffered", { name: this.opponentName() }))} · <span class="num" data-rematch-clock>${esc(clockText(secs * 1000))}</span> <button class="do stop" type="button" data-act="rematch-cancel">${th("play.lichess.cancel")}</button></p>`;
  }
  challengesChanged(d) {
    if (this.dead) return;
    if (d.gone && d.gone.id === this.rematchId) {
      this.rematchGone = { why: d.gone.why, reason: d.gone.reason };
      if (d.gone.why !== "accepted") this.rematchId = null;
    }
    if (this.over) {
      this.resultKey = null;
      this.renderResult();
    }
  }

  // ── moves ──
  playing() {
    return !!this.v && (this.v.status === "created" || this.v.status === "started");
  }

  // a move made on the board: ours, or (on the opponent's turn) a premove
  move(from, to, promotion) {
    if (!this.playing() || this.viewing !== null) return false;
    if (this.premoving()) {
      this.premove.pick(this.chess, from, to, this.our(), promotion);
      return false;  // the board takes its piece back: a premove is a highlight, not a move
    }
    const uci = uciOf(this.chess, from, to, promotion);
    if (!uci) return false;
    this.playMove(uci);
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
      this.premove.clear();  // it was for after a move that didn't happen
      toast(err.message);
      this.rebuild();
      this.resetClocks();
      this.render();
    });
  }

  // when the opponent's move arrives, the premove is sent if it is legal now, and dropped quietly if not
  playPremove() {
    if (!this.premove.move || this.pending || !this.playing() || this.chess.turn() !== this.our()) return;
    const uci = this.premove.take(this.chess);
    if (uci) this.playMove(uci);
  }

  // ── offers and actions ──
  canTakeback() {
    if (!this.v || !this.playing()) return false;
    if (offerColour(this.v.takebackOffer) === this.our()) return false;
    const last = this.sans.length - 1;
    return last >= 0 && this.moverOf(last) === this.our();
  }
  action(name, body) {
    this.premove.clear();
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
      t("play.resign"), "do stop");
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
    if (this.localId) markLocal(this.localId, false);
    document.removeEventListener("lgame", this.onLgame);
    document.removeEventListener("settings", this.onSettings);
    document.removeEventListener("challenges", this.onChallenges);
    this.root.removeEventListener("click", this.onClick);
    this.premove?.destroy();
    this.boardKeysBack?.();
    this.list?.destroy();
    this.board?.destroy();
    this.cards?.destroy();
  }
}
