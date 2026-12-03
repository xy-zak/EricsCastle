// Analyse: one game, move by move (#/analyse/<id>), or a free board (#/analyse, #/analyse/fen/<FEN>). The board
// steps through the mainline; a move made on it starts a variation in memory, shown faint under the move it replaces.
// The engine (M3), labels other than Book (M4) and the Lichess explorer (M5) are dashed placeholders until then.
import { S, app } from "../state.js";
import { api, el, esc, motion, toast, ask, key, withKey } from "../ui.js";
import { Chess, validateFen } from "../vendor/chess.js";
import { Board, pieceSVG } from "../board/board.js";
import { MoveList } from "../analysis/movelist.js";
import { longDate, resultText, tcText, fullFen } from "./library.js";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const NAMED_PLIES = 40;  // the openings list's longest line is 36 plies: past this nothing has a name

let view = null;  // the analysis on screen, for the keys (registered once, below)

export default {
  title: "Analyse",
  render(root, args) {
    root.innerHTML = `<section class="pad an-wait"><p class="lede faint">Opening…</p></section>`;
    const a = new Analysis(root);
    view = a;
    if (args[0] === "fen") a.free(args[1] || "");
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
    this.arrowsOn = true;
    this.looks = new Map();  // FEN → the openings lookup (a promise), so stepping back and forth asks once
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
    if (!ok.ok) return this.missing("That position can't be set up: " + ok.error.replace(/^Invalid FEN: /, "").replace(/\.?$/, "."));
    this.mode = "free";
    this.start = f;
    this.build(fen ? f.split(" ")[1] === "b" ? "black" : "white" : "white");
  }

  missing(msg) {
    this.root.innerHTML = `<section class="pad an-wait"><p class="empty-big">${esc(msg)}</p>
      <p class="row"><a class="bk" href="#/library" data-tip="${withKey("Library", "1")}">Library</a><a class="bk" href="#/analyse" data-tip="Analyse from the start position">Free board</a></p></section>`;
  }

  // ── the page ──
  build(orientation = "white") {
    const g = this.game;
    this.root.innerHTML = `
      <section class="an">
        <div class="an-left">
          <div class="an-eval" data-tip="The eval bar arrives with the engine" aria-hidden="true"></div>
          <div class="an-col">
            <div class="an-strip" data-strip="top"></div>
            <div class="an-board" data-board></div>
            <div class="an-strip" data-strip="bottom"></div>
            <p class="row an-ctl">
              <button class="bk" type="button" data-go="start" data-tip="${withKey("Start", "Home")}" aria-label="Start">⇤</button>
              <button class="bk" type="button" data-go="prev" data-tip="${withKey("Previous move", "ArrowLeft")}" aria-label="Previous move">←</button>
              <button class="bk" type="button" data-go="next" data-tip="${withKey("Next move", "ArrowRight")}" aria-label="Next move">→</button>
              <button class="bk" type="button" data-go="end" data-tip="${withKey("End", "End")}" aria-label="End">⇥</button>
              <button class="bk" type="button" data-go="flip" data-tip="${withKey("Flip the board", "f")}">Flip</button>
              <button class="bk" type="button" data-go="arrows" data-tip="${withKey("Your arrows on or off (right-drag draws one)", "x")}">Arrows</button>
            </p>
          </div>
        </div>
        <div class="an-side">
          <p class="an-open" data-open aria-live="polite">&nbsp;</p>
          <div class="an-moves" data-moves></div>
          <p class="row an-var-row" data-varrow hidden><span class="faint">Exploring a variation. It isn't saved.</span>
            <button class="bk" type="button" data-go="back" data-tip="${withKey(this.mode === "game" ? "Back to the game" : "Back to the main line", "Backspace")}">${this.mode === "game" ? "Back to game" : "Back to main line"}</button></p>
          <p class="an-note" data-note hidden></p>
          <div class="an-tools">
            <div class="an-tabs" role="tablist" aria-label="Analysis">
              <button class="an-tab" type="button" role="tab" aria-selected="false" aria-disabled="true" data-soon="The engine" data-tip="Coming soon">Engine</button>
              <button class="an-tab" type="button" role="tab" aria-selected="true" aria-controls="an-book" data-tab="book" data-tip="${withKey("Book: the opening", "b")}">Book</button>
            </div>
            ${g ? `<button class="do" type="button" aria-disabled="true" data-soon="Game analysis" data-tip="Coming soon">Analyse game</button>` : ""}
          </div>
          <div class="an-book" id="an-book" role="tabpanel" data-book></div>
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
      onMove: (from, to, promotion) => this.played(from, to, promotion),
      promote: S.settings?.autoQueen ? () => "q" : undefined,
    });
    this.ml = new MoveList(this.$("[data-moves]"), { onPick: (ply) => this.jump(ply) });
    this.startPly = startPly(this.start);
    this.renderMoves();
    this.bind();
    this.draw(false);
  }

  headersHTML() {
    const g = this.game, h = g.headers, v = (k) => (h[k] && h[k] !== "?" && h[k] !== "-" ? h[k] : "");
    const rows = [];
    const add = (label, html) => html && rows.push(`<dt class="label faint">${label}</dt><dd>${html}</dd>`);
    add("Event", esc(v("Event")) + (v("Round") ? ` <span class="faint">round ${esc(v("Round"))}</span>` : ""));
    const site = v("Site");
    add("Site", /^https?:\/\//i.test(site) ? `<a class="an-link" href="${esc(site)}" target="_blank" rel="noopener noreferrer">${esc(site.replace(/^https?:\/\/(www\.)?/i, ""))}</a>` : esc(site));
    add("Date", esc(longDate(g.row?.date || v("Date"))));
    add("Result", esc(resultText(g.result)) + (v("Termination") ? ` <span class="faint">${esc(v("Termination").toLowerCase())}</span>` : ""));
    const tc = tcText(v("TimeControl"));
    add("Time control", tc ? `<span class="num">${esc(tc)}</span> <span class="faint">${esc(g.row?.speed || "")}</span>` : esc(g.row?.speed === "correspondence" ? "correspondence" : ""));
    if (g.opening) add("Opening", `${esc(g.opening.name)} <span class="faint num">${esc(g.opening.eco)}</span>`);
    return `
      <section class="an-info" aria-label="About this game">
        <dl class="an-props">${rows.join("")}</dl>
        ${g.comment ? `<p class="an-comment">${esc(g.comment)}</p>` : ""}
        <p class="row an-end"><button class="bk" type="button" data-go="edit" data-tip="${withKey("Set this position up in the board editor", "p")}">Edit position</button><button class="do del" type="button" data-go="delete" data-tip="${withKey("Delete this game", "Delete")}">− Delete</button></p>
      </section>`;
  }

  freeHTML() {
    return `
      <section class="an-info">
        <p class="an-hint">A free board: make moves for both sides. To step through a game, open it from the library.</p>
        <p class="row"><a class="bk" href="#/library" data-tip="${withKey("Library", "1")}">Library</a>
          <button class="bk" type="button" data-go="play" data-tip="${withKey("Play from this position", "g")}">Play from here</button>
          <button class="bk" type="button" data-go="edit" data-tip="${withKey("Set this position up in the board editor", "p")}">Edit position</button></p>
      </section>`;
  }

  // ── where the cursor is ──
  get here() {
    if (this.vi) return this.vr.moves[this.vi - 1];
    return this.ply ? this.main[this.ply - 1] : null;
  }
  get fen() { return this.here?.fen || this.start; }

  // draw(): the board and everything around it, for the cursor. The board animates from wherever it is.
  draw(animate = true) {
    const m = this.here, fen = this.fen;
    this.pos = new Chess(fen);
    this.b.set(fen, { lastMove: m ? [m.from, m.to] : null, check: checkSquare(this.pos), animate });
    if (!this.vi && m?.book) this.b.badge(m.to, "book");
    this.b.setOptions({ movable: this.pos.turn() === "w" ? "white" : "black" });
    this.ml.current(this.vi ? this.vr.at : this.ply);
    this.$("[data-moves]").classList.toggle("in-var", !!this.vi);
    this.markVar();
    this.$("[data-varrow]").hidden = !this.vi;
    this.strips();
    this.note();
    this.opening();
    this.book();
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
    this.strips();
  }
  toggleArrows() {
    this.arrowsOn = !this.arrowsOn;
    this.boardHost.classList.toggle("no-arrows", !this.arrowsOn);
    toast(this.arrowsOn ? "Arrows on" : "Arrows off");
  }

  // ── exploring: a move made on the board ──
  played(from, to, promotion) {
    let mv;
    try {
      mv = this.pos.move({ from, to, promotion });
    } catch {
      return false;  // not legal: the board puts the piece back
    }
    const p = { san: mv.san, uci: from + to + (mv.promotion || ""), fen: this.pos.fen(), from, to, clock: null, comment: "", book: false, opening: null };
    const same = (q) => q && q.uci === p.uci;
    if (this.vi) {
      if (same(this.vr.moves[this.vi])) this.vi++;
      else { this.vr.moves = [...this.vr.moves.slice(0, this.vi), p]; this.vi++; this.renderMoves(); }
    } else if (same(this.main[this.ply])) {
      this.ply++;                     // the game's own move: just step
    } else if (this.mode === "free" && this.ply === this.main.length) {
      this.main.push(p);              // a free board's line grows at its end
      this.ply++;
      this.renderMoves();
    } else {
      this.vr = { at: this.ply, moves: [p] };  // one variation at a time: a new one replaces the old
      this.vi = 1;
      this.renderMoves();
    }
    this.draw();
  }

  // ── the move list, and the variation as a faint indented row under the move it replaces ──
  renderMoves() {
    this.ml.set(this.main.map((p) => ({ san: p.san, label: p.book ? "book" : null })), this.startPly);
    if (!this.vr) return;
    const grid = this.ml.root.querySelector(".ml-grid") || this.ml.root;
    const row = el("div", "ml-var");
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", "Variation");
    let h = "";
    this.vr.moves.forEach((m, i) => {
      const abs = this.startPly + this.vr.at + i + 1, white = abs % 2 === 1;
      if (white || i === 0) h += `<span class="ml-vn">${Math.ceil(abs / 2)}${white ? "." : "…"}</span>`;
      h += `<button class="ml-vm" type="button" tabindex="-1" data-vi="${i + 1}">${esc(m.san)}</button>`;
    });
    row.innerHTML = h;
    // under the row of the mainline move the variation replaces (or at the end, from the last position)
    const alt = grid.querySelector(`[data-ply="${this.vr.at + 1}"]`);
    if (!alt) return grid.appendChild(row);
    const altWhite = (this.startPly + this.vr.at + 1) % 2 === 1;
    const partner = altWhite ? grid.querySelector(`[data-ply="${this.vr.at + 2}"]`) : null;
    (partner || alt).after(row);
  }
  markVar() {
    const box = this.ml.root;
    box.querySelector(".ml-vm.cur")?.classList.remove("cur");
    if (!this.vi) return;
    const b = box.querySelector(`.ml-vm[data-vi="${this.vi}"]`);
    if (!b) return;
    b.classList.add("cur");
    // keep it in view inside the list only
    const top = b.offsetTop, bottom = top + b.offsetHeight;
    if (top < box.scrollTop || bottom > box.scrollTop + box.clientHeight) box.scrollTo({ top: Math.max(0, top - box.clientHeight / 2), behavior: motion() === "off" ? "instant" : "smooth" });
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
    const name = (white ? h.White : h.Black) || (white ? "White" : "Black");
    const elo = white ? h.WhiteElo : h.BlackElo;
    const turn = this.pos.turn() === side;
    const { caps, adv } = material(this.start, this.fen, side);
    const clock = this.clockAt(side);
    return `<span class="an-who">${pieceSVG(side + "K", "an-king")}<b class="an-name">${esc(name)}</b>${elo && elo !== "?" ? `<span class="faint num">${esc(elo)}</span>` : ""}</span>` +
      `<span class="an-caps" aria-label="Captured: ${caps.length ? caps.map((c) => NAMES[c]).join(", ") : "nothing"}">${caps.map((c) => pieceSVG((white ? "b" : "w") + c.toUpperCase(), "an-cap")).join("")}${adv > 0 ? `<span class="faint num">+${adv}</span>` : ""}</span>` +
      (clock != null ? `<span class="an-clock num${turn ? " turn" : ""}"${turn ? ' aria-label="to move"' : ""}>${esc(clockText(clock))}</span>` : turn ? `<span class="an-turn label faint">to move</span>` : "");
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
    if (!this.vi && this.mode === "game") o = this.ply ? this.main[this.ply - 1].opening : null;
    else {
      // a variation or a free board: the deepest named position along the line, looked up by position
      const line = [...this.main.slice(0, this.vi ? this.vr.at : this.ply), ...(this.vi ? this.vr.moves.slice(0, this.vi) : [])];
      const want = this.fen;
      const looks = await Promise.all(line.slice(0, NAMED_PLIES).map((p) => this.lookup(p.fen)));
      if (this.dead || want !== this.fen) return;
      for (const l of looks) if (l?.name) o = l;
    }
    const box = this.$("[data-open]");
    const text = o ? `${o.eco} · ${o.name}` : this.ply || this.vi ? "" : this.start === START ? "The starting position" : "A set-up position";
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
      if (!l) h = `<p class="faint">The openings list can't be reached right now.</p>`;
      else if (want === START) h = `<p class="an-bk-name">The starting position</p><p class="faint">Every opening in the list starts from here.</p>`;
      else if (l.name) h = `<p class="an-bk-name"><span class="num an-eco">${esc(l.eco)}</span> ${esc(l.name)}</p><p class="faint">This position is in the openings list.</p>`;
      else if (l.book) h = `<p class="an-bk-name">In book</p><p class="faint">This position lies on a line of the openings list, without a name of its own.</p>`;
      else h = `<p class="an-bk-name">Out of book</p><p class="faint">This position isn't in the openings list.</p>`;
      box.innerHTML = h + `<p class="row"><button class="bk" type="button" aria-disabled="true" data-soon="The Lichess explorer" data-tip="Coming soon">Sign in to Lichess for move statistics</button></p>`;
    }, 120);
  }
  lookup(fen) {
    if (!this.looks.has(fen)) this.looks.set(fen, api("/api/openings?fen=" + encodeURIComponent(fen)).catch(() => null));
    return this.looks.get(fen);
  }

  // ── delete: asks first, then the file goes to the data folder's trash ──
  async remove() {
    if (this.mode !== "game") return;
    const g = this.game, h = g.headers;
    const yes = await ask("Delete this game?", `${h.White || "White"} – ${h.Black || "Black"}, ${longDate(g.row?.date) || "no date"}. Its file moves to the trash folder in the data folder.`, "− Delete", "do del");
    if (!yes || this.dead) return;
    try {
      await api("/api/games/" + encodeURIComponent(g.id), { method: "DELETE" });
    } catch (err) {
      toast(err.message);
      return;
    }
    toast("Game deleted. Its file is in the data folder's trash.");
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
      const vm = e.target.closest("[data-vi]");
      if (vm) return this.jumpVar(+vm.dataset.vi);
      const acts = { start: () => this.first(), prev: () => this.prev(), next: () => this.next(), end: () => this.last(), flip: () => this.flip(),
        arrows: () => this.toggleArrows(), back: () => this.backToGame(), delete: () => this.remove(), play: () => this.playFromHere(), edit: () => this.editHere() };
      if (go && acts[go]) acts[go]();
    };
    this.root.addEventListener("click", this.onClick);
    // A click or drag on the board focuses it, and a focused board keeps ← → for its own cursor. After a pointer
    // move, give the keys back to the view so ← → step again; a board reached with Tab keeps them.
    this.onUp = () => setTimeout(() => { if (this.boardHost.contains(document.activeElement)) document.activeElement.blur(); });
    this.boardHost.addEventListener("pointerup", this.onUp);
    this.onSettings = () => this.b.setOptions({ coords: S.settings.coords, legalDots: S.settings.legalDots, promote: S.settings.autoQueen ? () => "q" : undefined });
    document.addEventListener("settings", this.onSettings);
  }

  destroy() {
    this.dead = true;
    clearTimeout(this.bookT);
    if (!this.b) return;
    this.root.removeEventListener("click", this.onClick);
    this.boardHost.removeEventListener("pointerup", this.onUp);
    document.removeEventListener("settings", this.onSettings);
    this.b.destroy();
    this.ml.destroy();
  }
}

// ── chess helpers ──
const NAMES = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen" };

// the game's ply count at its start position, for the move numbers (odd when Black moves first)
function startPly(fen) {
  const [, turn, , , , full] = fen.split(" ");
  return Math.max(0, ((+full || 1) - 1) * 2 + (turn === "b" ? 1 : 0));
}
function checkSquare(g) {
  if (!g.inCheck()) return null;
  for (const row of g.board()) for (const s of row) if (s && s.type === "k" && s.color === g.turn()) return s.square;
  return null;
}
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
// 298000 → "4:58"; under 10 s with tenths: "0:09.4"; an hour or more: "1:02:03"
function clockText(ms) {
  const t = Math.max(0, ms), s = Math.floor(t / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const mmss = (h ? h + ":" + String(m).padStart(2, "0") : String(m)) + ":" + String(x).padStart(2, "0");
  return t < 10000 ? mmss + "." + Math.floor((t % 1000) / 100) : mmss;
}

// ── the keys (registered once; they act on the analysis on screen) ──
const on = (fn) => () => view?.b && fn(view);
const G = "Analyse";
key({ keys: ["ArrowLeft"], label: "Previous move", group: G, view: "analyse", run: on((a) => a.prev()) });
key({ keys: ["ArrowRight"], label: "Next move", group: G, view: "analyse", run: on((a) => a.next()) });
key({ keys: ["ArrowUp", "Home"], label: "Start", group: G, view: "analyse", run: on((a) => a.first()) });
key({ keys: ["ArrowDown", "End"], label: "End", group: G, view: "analyse", run: on((a) => a.last()) });
key({ keys: ["f"], label: "Flip the board", group: G, view: "analyse", run: on((a) => a.flip()) });
key({ keys: ["x"], label: "Your arrows on or off", group: G, view: "analyse", run: on((a) => a.toggleArrows()) });
key({ keys: ["b"], label: "Book: the opening", group: G, view: "analyse", run: on((a) => a.$("[data-book]").scrollIntoView({ block: "nearest", behavior: motion() === "off" ? "instant" : "smooth" })) });
key({ keys: ["Backspace"], label: "Back to the game from a variation", group: G, view: "analyse", when: () => !!view?.vi, run: on((a) => a.backToGame()) });
key({ keys: ["Delete"], label: "Delete this game", group: G, view: "analyse", when: () => view?.mode === "game", run: on((a) => a.remove()) });
key({ keys: ["p"], label: "Edit this position in the board editor", group: G, view: "analyse", run: on((a) => a.editHere()) });
key({ keys: ["g"], label: "Play from this position (free board)", group: G, view: "analyse", when: () => view?.mode === "free", run: on((a) => a.playFromHere()) });
