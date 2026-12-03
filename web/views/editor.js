// The board editor (#/editor, or #/editor/<FEN>): set up any position, then play it or analyse it. It has no tab of
// its own; Play's setup sheet and the Analyse view link here.
//
// Also the one place that decides whether a FEN is a position worth starting from (checkPosition), so Play's
// "From FEN" and the editor give the same reasons in the same words.
import { S, app } from "../state.js";
import { esc, el, key, withKey, dropdown, toast } from "../ui.js";
import { Board, pieceSVG } from "../board/board.js";
import { parseFen, sqName, sqFR } from "../board/anim.js";
import { Chess, validateFen, SQUARES } from "../vendor/chess.js";
import { START } from "./stage.js";

export { START };

// ── positions ──

// What a castling letter needs on its home squares: the king and the rook.
const CASTLE = {
  K: { king: ["e1", "wK"], rook: ["h1", "wR"], name: "White short (O-O)" },
  Q: { king: ["e1", "wK"], rook: ["a1", "wR"], name: "White long (O-O-O)" },
  k: { king: ["e8", "bK"], rook: ["h8", "bR"], name: "Black short (O-O)" },
  q: { king: ["e8", "bK"], rook: ["a8", "bR"], name: "Black long (O-O-O)" },
};
const canCastle = (pos, c) => pos.get(CASTLE[c].king[0]) === CASTLE[c].king[1] && pos.get(CASTLE[c].rook[0]) === CASTLE[c].rook[1];

// En passant squares that make sense for the side to move: just behind a pawn that could have come two squares,
// with both squares it crossed empty.
export function epSquares(pos, turn) {
  const [behind, pawnRank, fromRank, pawn] = turn === "w" ? [5, 4, 6, "bP"] : [2, 3, 1, "wP"];
  const out = [];
  for (let f = 0; f < 8; f++) {
    if (pos.get(sqName(f, pawnRank)) === pawn && !pos.has(sqName(f, behind)) && !pos.has(sqName(f, fromRank))) out.push(sqName(f, behind));
  }
  return out;
}

// Map("e4" → "wP") → the FEN's placement field
export function placement(pos) {
  let out = "";
  for (let r = 7; r >= 0; r--) {
    let gap = 0;
    for (let f = 0; f < 8; f++) {
      const code = pos.get(sqName(f, r));
      if (!code) { gap++; continue; }
      if (gap) out += gap;
      gap = 0;
      out += code[0] === "w" ? code[1] : code[1].toLowerCase();
    }
    if (gap) out += gap;
    if (r) out += "/";
  }
  return out;
}

// A FEN with its missing trailing fields filled in ("… w KQkq -" is common), and its spaces tidied.
export function fullFen(fen) {
  const t = String(fen || "").trim().split(/\s+/).filter(Boolean);
  const fill = ["w", "-", "-", "0", "1"];
  while (t.length && t.length < 6) t.push(fill[t.length - 1]);
  return t.join(" ");
}

// chess.js's reasons, in our words
const REASONS = [
  [/six space-delimited/, "A FEN needs six parts: the pieces, the side to move, castling, en passant and two move counts."],
  [/move number/, "The move number (the last part) must be 1 or more."],
  [/half move/, "The half-move count (the fifth part) must be 0 or more."],
  [/en-passant square is invalid|illegal en-passant/, "The en passant square doesn't fit: it must be on the sixth rank when White is to move, or the third when Black is."],
  [/castling availability/, "Castling must be written with K, Q, k and q, or - for none."],
  [/side-to-move/, "The side to move must be w or b."],
  [/8 '\/'-delimited rows/, "The pieces need eight ranks, separated by /."],
  [/consecutive number|invalid piece|too many squares/, "One of the ranks doesn't add up to eight squares."],
  [/missing white king/, "White has no king."],
  [/missing black king/, "Black has no king."],
  [/too many white kings/, "White has more than one king."],
  [/too many black kings/, "Black has more than one king."],
  [/pawns are on the edge/, "A pawn can't stand on the first or last rank."],
];

// checkPosition(fen) → { ok: true, fen, chess, over } or { ok: false, error: "<a sentence>" }.
// Legal here means what the server will accept as a start: chess.js's checks, castling rights that the pieces
// allow, an en passant square behind a pawn, and the side not to move not in check. over: "checkmate" or
// "stalemate" when there is nothing left to play.
export function checkPosition(raw) {
  const fen = fullFen(raw);
  if (!fen) return { ok: false, error: "There's no FEN to read." };
  const v = validateFen(fen);
  if (!v.ok) {
    const hit = REASONS.find(([re]) => re.test(v.error));
    return { ok: false, error: hit ? hit[1] : v.error.replace(/^Invalid FEN: /, "") };
  }
  const [place, turn, castling, ep] = fen.split(" ");
  const pos = parseFen(place);
  for (const c of castling.replace("-", "")) {
    if (!canCastle(pos, c)) return { ok: false, error: `${CASTLE[c].name} castling needs the king on ${CASTLE[c].king[0]} and the rook on ${CASTLE[c].rook[0]}.` };
  }
  if (ep !== "-" && !epSquares(pos, turn).includes(ep)) {
    return { ok: false, error: `There's no pawn that could just have passed ${ep}, so en passant on it can't be right.` };
  }
  let chess;
  try {
    chess = new Chess(fen);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  const other = turn === "w" ? "b" : "w";
  const king = chess.findPiece({ type: "k", color: other })[0];
  if (chess.isAttacked(king, turn)) {
    const [mover, idle] = turn === "w" ? ["White", "Black"] : ["Black", "White"];
    return { ok: false, error: `${idle}'s king is in check, but it's ${mover}'s move.` };
  }
  return { ok: true, fen: chess.fen(), chess, over: chess.isCheckmate() ? "checkmate" : chess.isStalemate() ? "stalemate" : null };
}

// ── the view ──

const PIECES = ["K", "Q", "R", "B", "N", "P"];
const PIECE_NAMES = { K: "king", Q: "queen", R: "rook", B: "bishop", N: "knight", P: "pawn" };
const toolName = (t) => (t === "x" ? "Eraser" : t ? (t[0] === "w" ? "White " : "Black ") + PIECE_NAMES[t[1]] : "Move pieces");
// the eraser and the hand, drawn in the pieces' manner (stroke in currentColor)
const ICONS = {
  x: `<svg class="ed-ico" viewBox="0 0 100 100" aria-hidden="true"><path d="M22 66 58 30a8 8 0 0 1 11 0l13 13a8 8 0 0 1 0 11L56 80H36Z M41 47l25 25 M28 84h52" fill="none" stroke="currentColor" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/></svg>`,
  hand: `<svg class="ed-ico" viewBox="0 0 100 100" aria-hidden="true"><path d="M32 18v52l12-11 9 21 9-4-9-20h17Z" fill="none" stroke="currentColor" stroke-width="5" stroke-linejoin="round"/></svg>`,
};

let live = null;  // the editor on screen, for its keys

const ED = { group: "Board editor", view: "editor" };
key({ ...ED, keys: ["v"], label: "Move pieces (put the tool down)", run: () => live?.setTool(null) });
for (const p of PIECES) {
  key({ ...ED, keys: [p.toLowerCase()], label: `Place a ${PIECE_NAMES[p]} (again: the other colour)`, run: () => live?.pieceKey(p) });
}
key({ ...ED, keys: ["e"], label: "Eraser", run: () => live?.setTool("x") });
key({ ...ED, keys: ["Escape"], label: "Put the tool down", when: () => !!live?.tool, run: () => live?.setTool(null) });
key({ ...ED, keys: ["w"], label: "Switch the side to move", run: () => live?.setTurn(live.turn === "w" ? "b" : "w") });
key({ ...ED, keys: ["f"], label: "Flip the board", run: () => live?.flip() });
key({ ...ED, keys: ["x"], label: "Clear the board", run: () => live?.clear() });
key({ ...ED, keys: ["i"], label: "Start position", run: () => live?.load(START) });
key({ ...ED, keys: ["g"], label: "Play from here", run: () => live?.play() });
key({ ...ED, keys: ["a"], label: "Analyse this position", run: () => live?.analyse() });

class Editor {
  constructor(root, fen) {
    this.root = root;
    this.tool = null;     // null: move pieces on the board; "wQ" … "bP": place that piece; "x": erase
    this.pos = new Map();
    this.turn = "w";
    this.want = new Set("KQkq");  // castling the user asked for; only what the pieces allow is written
    this.ep = "-";
    this.counts = "0 1";
    this.off = [];        // cleanups
    this.draw();
    this.board = new Board(root.querySelector(".ed-board"), {
      coords: S.settings.coords, interactive: true, movable: "both", legalDots: false, promote: null,
      dests: (sq) => SQUARES.filter((s) => s !== sq),  // anywhere: onto a piece replaces it
      onMove: (from, to) => this.moved(from, to),
    });
    this.wire();
    if (fen && !readable(fen)) toast("That FEN can't be read, so the editor starts from the start position.");
    this.load(fen && readable(fen) ? fen : START, false);
    const onSettings = () => this.board.setOptions({ coords: S.settings.coords });
    document.addEventListener("settings", onSettings);
    this.off.push(() => document.removeEventListener("settings", onSettings));
  }

  draw() {
    const pal = (c) => PIECES.map((p) => {
      const code = c + p;
      return `<button class="ed-tool" type="button" data-tool="${code}" aria-pressed="false" aria-label="${toolName(code)}" data-tip="${esc(withKey(toolName(code), p.toLowerCase()))}">${pieceSVG(code)}</button>`;
    }).join("");
    this.root.innerHTML = `
      <section class="pl ed">
        <div class="pl-main">
          <div class="ed-pal" data-c="b">${pal("b")}<button class="ed-tool" type="button" data-tool="x" aria-pressed="false" aria-label="Eraser" data-tip="${esc(withKey("Eraser", "e"))}">${ICONS.x}</button></div>
          <div class="pl-board ed-board"></div>
          <div class="ed-pal" data-c="w">${pal("w")}<button class="ed-tool" type="button" data-tool="" aria-pressed="true" aria-label="Move pieces" data-tip="${esc(withKey("Move pieces", "v"))}">${ICONS.hand}</button></div>
        </div>
        <aside class="pl-side">
          <p class="label faint">Board editor</p>
          <h1 class="pl-h">Set up a position</h1>
          <p class="ed-hint faint">Pick a piece, then click or drag it onto the board. Drag a piece off the board to take it away.</p>
          <div class="pl-form">
            <div class="pl-row"><span class="label faint" id="ed-l-turn">To move</span><span data-slot="turn"></span></div>
            <div class="pl-row"><span class="label faint">Castling</span><span class="ed-castle">
              ${["K", "Q", "k", "q"].map((c) => `<label class="pl-check"><input type="checkbox" data-castle="${c}"> ${c === c.toUpperCase() ? "White" : "Black"} ${c.toLowerCase() === "k" ? "O-O" : "O-O-O"}</label>`).join("")}
            </span></div>
            <div class="pl-row"><span class="label faint" id="ed-l-ep">En passant</span><span data-slot="ep"></span></div>
            <div class="pl-row pl-row-wide"><label class="label faint" for="ed-fen">FEN</label><input class="field ed-fen num" id="ed-fen" spellcheck="false" autocomplete="off" aria-describedby="ed-check"></div>
          </div>
          <p class="pl-check-line" id="ed-check" role="status"></p>
          <p class="row ed-quiet">
            <button class="bk" type="button" data-act="clear" data-tip="${esc(withKey("Clear the board", "x"))}">Clear</button>
            <button class="bk" type="button" data-act="start" data-tip="${esc(withKey("Start position", "i"))}">Start position</button>
            <button class="bk" type="button" data-act="flip" data-tip="${esc(withKey("Flip the board", "f"))}">Flip</button>
          </p>
          <p class="row">
            <button class="do" type="button" data-act="play" data-tip="${esc(withKey("Play from here", "g"))}">Play from here</button>
            <button class="do" type="button" data-act="analyse" data-tip="${esc(withKey("Analyse this position", "a"))}">Analyse</button>
          </p>
        </aside>
      </section>`;
    this.turnDD = dropdown([{ value: "w", text: "White" }, { value: "b", text: "Black" }], "w", { name: "To move" });
    this.turnDD.setAttribute("aria-labelledby", "ed-l-turn");
    this.turnDD.dataset.tip = withKey("Switch the side to move", "w");
    this.root.querySelector('[data-slot="turn"]').replaceWith(this.turnDD);
    this.epDD = this.makeEp([]);
    this.root.querySelector('[data-slot="ep"]').replaceWith(this.epDD);
    this.fenEl = this.root.querySelector(".ed-fen");
    this.checkEl = this.root.querySelector("#ed-check");
  }

  wire() {
    const r = this.root;
    const on = (t, ev, fn, opt) => { t.addEventListener(ev, fn, opt); this.off.push(() => t.removeEventListener(ev, fn, opt)); };
    on(r, "click", (e) => {
      const b = e.target.closest("button[data-act]");
      if (b) ({ clear: () => this.clear(), start: () => this.load(START), flip: () => this.flip(), play: () => this.play(), analyse: () => this.analyse() })[b.dataset.act]?.();
    });
    on(r, "change", (e) => {
      const c = e.target.dataset?.castle;
      if (!c) return;
      if (e.target.checked) this.want.add(c);
      else this.want.delete(c);
      this.update();
    });
    this.turnDD.addEventListener("change", () => this.setTurn(this.turnDD.value));
    // the FEN field: a pasted or typed FEN loads as soon as it can be read; until then the board stays as it was
    on(this.fenEl, "input", () => this.typed(false));
    on(this.fenEl, "change", () => this.typed(true));
    on(this.fenEl, "keydown", (e) => { if (e.key === "Enter") this.typed(true); });

    // the palettes: click picks a tool (again: puts it down); dragging a piece out of one drops it on a square
    for (const pal of r.querySelectorAll(".ed-pal")) {
      on(pal, "pointerdown", (e) => this.palDown(e));
      on(pal, "click", (e) => {
        const b = e.target.closest(".ed-tool");
        if (!b || this.palDragged) return;
        const t = b.dataset.tool || null;
        this.setTool(this.tool === t ? null : t);
      });
    }

    // placing and erasing on the board, and dragging a piece off it. In the capture phase, so we see the pointer
    // before the board does (it captures the pointer on its own element).
    const host = r.querySelector(".ed-board");
    on(host, "pointerdown", (e) => this.boardDown(e), true);
    on(host, "pointermove", (e) => this.boardMove(e), true);
    on(host, "pointerup", (e) => this.boardUp(e), true);
    on(host, "pointercancel", () => { this.paint = null; this.lift = null; }, true);
  }

  // ── tools ──
  setTool(t) {
    this.tool = t || null;
    this.root.querySelectorAll(".ed-tool").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.tool || null) === this.tool)));
    // with a tool in hand the board only takes placements; without, its pieces move
    this.board.setOptions({ interactive: !this.tool });
    this.root.querySelector(".ed-board").dataset.tool = this.tool || "";
  }
  // K Q R B N P: the white piece, and the black one if white is already in hand
  pieceKey(p) {
    this.setTool(this.tool === "w" + p ? "b" + p : "w" + p);
  }

  // the square under a point on the screen, or null off the board
  sqAt(x, y) {
    const r = this.board.root.getBoundingClientRect();
    const fx = Math.floor(((x - r.left) / r.width) * 8), fy = Math.floor(((y - r.top) / r.height) * 8);
    if (fx < 0 || fx > 7 || fy < 0 || fy > 7) return null;
    return this.board.orientation === "black" ? sqName(7 - fx, fy) : sqName(fx, 7 - fy);
  }

  put(sq, code) {
    if (!sq || this.pos.get(sq) === code || (!code && !this.pos.has(sq))) return;
    if (code) this.pos.set(sq, code);
    else this.pos.delete(sq);
    this.update();
  }

  boardDown(e) {
    if (e.button !== 0 || !e.isPrimary) return;
    const sq = this.sqAt(e.clientX, e.clientY);
    if (this.tool) {
      // a tool in hand: place (or erase) here, and on every square the pointer is dragged over
      e.preventDefault();
      e.stopPropagation();
      const code = this.tool === "x" ? null : this.tool;
      // clicking the same piece again takes it away, so a misplaced piece is one more click
      this.put(sq, code && this.pos.get(sq) === code ? null : code);
      this.paint = { id: e.pointerId, code, last: sq };
      e.currentTarget.setPointerCapture?.(e.pointerId);
      return;
    }
    // no tool: the board moves the piece; we only watch for a drop off the board
    this.lift = sq && this.pos.has(sq) ? { sq, id: e.pointerId, x: e.clientX, y: e.clientY } : null;
  }
  boardMove(e) {
    const p = this.paint;
    if (!p || e.pointerId !== p.id) return;
    const sq = this.sqAt(e.clientX, e.clientY);
    if (sq && sq !== p.last) {
      p.last = sq;
      this.put(sq, p.code);
    }
  }
  boardUp(e) {
    if (this.paint && e.pointerId === this.paint.id) { this.paint = null; return; }
    const l = this.lift;
    this.lift = null;
    if (!l || e.pointerId !== l.id || Math.hypot(e.clientX - l.x, e.clientY - l.y) < 4) return;
    if (this.sqAt(e.clientX, e.clientY)) return;  // a drop on the board is the board's move
    // dropped off the board: the piece is taken away (set() ends the board's drag before its own pointerup)
    this.put(l.sq, null);
  }

  // dragging a piece out of the palette onto the board
  palDown(e) {
    const b = e.target.closest(".ed-tool");
    this.palDragged = false;
    if (!b || e.button !== 0 || !b.dataset.tool || b.dataset.tool === "x") return;
    const code = b.dataset.tool, x0 = e.clientX, y0 = e.clientY;
    let ghost = null;
    const move = (m) => {
      if (!ghost) {
        if (Math.hypot(m.clientX - x0, m.clientY - y0) < 5) return;
        ghost = el("div", "ed-ghost");
        ghost.innerHTML = pieceSVG(code);
        ghost.style.width = ghost.style.height = this.board.root.offsetWidth / 8 + "px";
        document.body.appendChild(ghost);
        this.palDragged = true;
      }
      ghost.style.transform = `translate(${m.clientX}px, ${m.clientY}px) translate(-50%, -50%)`;
    };
    const up = (u) => {
      b.removeEventListener("pointermove", move);
      b.removeEventListener("pointerup", up);
      b.removeEventListener("pointercancel", up);
      if (!ghost) return;
      ghost.remove();
      if (u.type === "pointerup") this.put(this.sqAt(u.clientX, u.clientY), code);
      setTimeout(() => { this.palDragged = false; });  // the click that follows a drag isn't a pick
    };
    b.setPointerCapture(e.pointerId);
    b.addEventListener("pointermove", move);
    b.addEventListener("pointerup", up);
    b.addEventListener("pointercancel", up);
  }

  // a move on the board (no tool in hand): the piece goes there, replacing whatever stood on it
  moved(from, to) {
    const code = this.pos.get(from);
    if (!code) return false;
    this.pos.delete(from);
    this.pos.set(to, code);
    this.update();
  }

  // ── the rest of the FEN ──
  setTurn(t) {
    this.turn = t;
    this.turnDD.value = t;
    this.update();
  }
  flip() {
    this.board.flip();
    this.root.querySelector(".pl-main").classList.toggle("ed-flipped", this.board.orientation === "black");
  }
  clear() {
    this.pos = new Map();
    this.ep = "-";
    this.update();
  }

  // load(fen): a FEN that can be read (legal or not) replaces everything
  load(fen, animate = true) {
    const t = fullFen(fen).split(" ");
    this.pos = parseFen(t[0]);
    this.turn = t[1] === "b" ? "b" : "w";
    this.want = new Set(t[2].replace(/[^KQkq]/g, ""));
    this.ep = /^[a-h][36]$/.test(t[3]) ? t[3] : "-";
    this.counts = /^\d+$/.test(t[4]) && /^\d+$/.test(t[5]) && +t[5] > 0 ? t[4] + " " + t[5] : "0 1";
    this.turnDD.value = this.turn;
    this.update(animate);
  }

  typed(final) {
    const v = this.fenEl.value;
    if (!readable(v)) {
      const c = checkPosition(v);
      if (final) this.showCheck({ ok: false, error: "That FEN can't be read. " + (c.ok ? "Write it in the usual six parts." : c.error) });
      return;
    }
    this.load(v);
  }

  fen() {
    const rights = ["K", "Q", "k", "q"].filter((c) => this.want.has(c) && canCastle(this.pos, c)).join("") || "-";
    return [placement(this.pos), this.turn, rights, this.ep, this.counts].join(" ");
  }

  // everything that follows from the position: the board, castling boxes, en passant choices, the FEN, the check
  update(animate = true) {
    const eps = epSquares(this.pos, this.turn);
    if (!eps.includes(this.ep)) this.ep = "-";
    // the dropdown's choices are fixed when it's made: a new one only when they change, so focus stays put
    if (eps.join() !== this.epDD.dataset.eps) this.epDD.replaceWith(this.epDD = this.makeEp(eps));
    this.epDD.value = this.ep;
    for (const box of this.root.querySelectorAll("[data-castle]")) {
      const c = box.dataset.castle, can = canCastle(this.pos, c);
      box.disabled = !can;  // auto-disabled while the king or rook isn't home; the wish comes back with them
      box.checked = can && this.want.has(c);
      box.closest("label").dataset.tip = can ? CASTLE[c].name : `${CASTLE[c].name}: needs the king on ${CASTLE[c].king[0]} and the rook on ${CASTLE[c].rook[0]}`;
    }
    const fen = this.fen();
    if (document.activeElement !== this.fenEl) this.fenEl.value = fen;  // not while it's being typed in
    this.board.set(fen, { animate });
    this.showCheck(checkPosition(fen));
  }
  makeEp(eps) {
    const dd = dropdown([{ value: "-", text: "None" }, ...eps.map((s) => ({ value: s, text: s }))], this.ep, { name: "En passant" });
    dd.setAttribute("aria-labelledby", "ed-l-ep");
    dd.dataset.eps = eps.join();
    dd.disabled = !eps.length;
    dd.dataset.tip = eps.length ? "The square a pawn just passed, if it moved two" : "No pawn could just have moved two squares";
    dd.addEventListener("change", () => { this.ep = dd.value; this.update(); });
    return dd;
  }

  showCheck(c) {
    this.legal = c.ok ? c : null;
    this.checkEl.classList.toggle("bad", !c.ok);
    this.checkEl.textContent = "";
    this.checkEl.append(el("span", "pl-glyph", c.ok ? "✓" : "×"), document.createTextNode(c.ok
      ? `A legal position, ${this.turn === "w" ? "White" : "Black"} to move${c.over ? `. It's ${c.over} already.` : "."}`
      : c.error));
    for (const b of this.root.querySelectorAll('[data-act="play"], [data-act="analyse"]')) b.disabled = !c.ok;
    // nothing to play in a finished position, though it can still be looked at
    this.root.querySelector('[data-act="play"]').disabled = !c.ok || !!c.over;
  }

  play() {
    if (!this.legal) return toast(this.checkEl.textContent.slice(1));
    if (this.legal.over) return toast(`It's ${this.legal.over} already: there's nothing to play.`);
    app.go("play", "fen", this.legal.fen);
  }
  analyse() {
    if (!this.legal) return toast(this.checkEl.textContent.slice(1));
    app.go("analyse", "fen", this.legal.fen);
  }

  destroy() {
    this.off.forEach((f) => f());
    this.board.destroy();
  }
}

// a FEN whose fields can at least be read into the editor (it may still be illegal: two white kings, say)
function readable(fen) {
  const t = fullFen(fen).split(" ");
  if (t.length !== 6 || !/^[wb]$/.test(t[1]) || !/^(-|[KQkq]+)$/.test(t[2]) || !/^(-|[a-h][36])$/.test(t[3])) return false;
  const rows = t[0].split("/");
  return rows.length === 8 && rows.every((row) => {
    let n = 0;
    for (const ch of row) n += /[1-8]/.test(ch) ? +ch : /[KQRBNPkqrbnp]/.test(ch) ? 1 : 99;
    return n === 8;
  });
}

export default {
  title: "Board editor",
  render(root, args) {
    const ed = (live = new Editor(root, args[0] || ""));
    return () => {
      ed.destroy();
      if (live === ed) live = null;
    };
  },
};
