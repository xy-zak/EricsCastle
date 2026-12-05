// The board editor (#/editor, or #/editor/<FEN>): set up any position, then play it or analyse it. It has no tab of
// its own; Play's setup sheet and the Analyse view link here. Whether the position can be played is checkPosition's
// call (position.js), so the editor and Play's "From FEN" give the same reasons.
import { S, app } from "../state.js";
import { esc, el, key, withKey, dropdown, openDropdown, toast } from "../ui.js";
import { Board, pieceSVG } from "../board/board.js";
import { parseFen } from "../board/anim.js";
import { SQUARES } from "../vendor/chess.js";
import { START, CASTLE, canCastle, epSquares, placement, fullFen, checkPosition, legalWords, nothingToPlay } from "../position.js";
import { t, th } from "../i18n/i18n.js";

// ── the view ──

const PIECES = ["K", "Q", "R", "B", "N", "P"];
// a tool's name: "wQ" … "bP" (play.editor.tool.<code>), "x" the eraser, null the hand
const toolName = (tool) => (tool === "x" ? t("play.editor.eraser") : tool ? t("play.editor.tool." + tool) : t("play.editor.hand"));
// K Q R B N P's keys: place that piece
const PLACE = { K: t("play.editor.key.K"), Q: t("play.editor.key.Q"), R: t("play.editor.key.R"), B: t("play.editor.key.B"), N: t("play.editor.key.N"), P: t("play.editor.key.P") };
// the castling boxes, by their letters
const BOXES = { K: t("play.editor.box.K"), Q: t("play.editor.box.Q"), k: t("play.editor.box.k"), q: t("play.editor.box.q") };
// the eraser and the hand, drawn in the pieces' manner (stroke in currentColor)
const ICONS = {
  x: `<svg class="ed-ico" viewBox="0 0 100 100" aria-hidden="true"><path d="M22 66 58 30a8 8 0 0 1 11 0l13 13a8 8 0 0 1 0 11L56 80H36Z M41 47l25 25 M28 84h52" fill="none" stroke="currentColor" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/></svg>`,
  hand: `<svg class="ed-ico" viewBox="0 0 100 100" aria-hidden="true"><path d="M32 18v52l12-11 9 21 9-4-9-20h17Z" fill="none" stroke="currentColor" stroke-width="5" stroke-linejoin="round"/></svg>`,
};

let live = null;  // the editor on screen, for its keys

const ED = { group: t("app.view.editor"), view: "editor" };
key({ ...ED, keys: ["v"], label: t("play.editor.key.hand"), run: () => live?.setTool(null) });
for (const p of PIECES) {
  key({ ...ED, keys: [p.toLowerCase()], label: PLACE[p], run: () => live?.pieceKey(p) });
}
key({ ...ED, keys: ["e"], label: t("play.editor.eraser"), run: () => live?.setTool("x") });
key({ ...ED, keys: ["Escape"], label: t("play.editor.key.putDown"), when: () => !!live?.tool, run: () => live?.setTool(null) });
key({ ...ED, keys: ["w"], label: t("play.editor.switchTurn"), run: () => live?.setTurn(live.turn === "w" ? "b" : "w") });
key({ ...ED, keys: ["c"], label: t("play.editor.key.castling"), run: () => live?.castling() });
key({ ...ED, keys: ["s"], label: t("play.editor.key.ep"), run: () => live?.pickEp() });
key({ ...ED, keys: ["f"], label: t("play.flipBoard"), run: () => live?.flip() });
key({ ...ED, keys: ["x"], label: t("play.editor.clearTip"), run: () => live?.clear() });
key({ ...ED, keys: ["i"], label: t("play.editor.startPos"), run: () => live?.load(START) });
key({ ...ED, keys: ["g"], label: t("play.editor.playHere"), run: () => live?.play() });
key({ ...ED, keys: ["a"], label: t("play.editor.analyseTip"), run: () => live?.analyse() });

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
    if (fen && !readable(fen)) toast(t("play.editor.unreadableStart"));
    this.load(fen && readable(fen) ? fen : START, false);
    const onSettings = () => this.board.setOptions({ coords: S.settings.coords });
    document.addEventListener("settings", onSettings);
    this.off.push(() => document.removeEventListener("settings", onSettings));
  }

  draw() {
    const pal = (c) => PIECES.map((p) => {
      const code = c + p;
      return `<button class="ed-tool" type="button" data-tool="${code}" aria-pressed="false" aria-label="${esc(toolName(code))}" data-tip="${esc(withKey(toolName(code), p.toLowerCase()))}">${pieceSVG(code)}</button>`;
    }).join("");
    this.root.innerHTML = `
      <section class="pl ed">
        <div class="pl-main">
          <div class="ed-pal" data-c="b">${pal("b")}<button class="ed-tool" type="button" data-tool="x" aria-pressed="false" aria-label="${esc(toolName("x"))}" data-tip="${esc(withKey(toolName("x"), "e"))}">${ICONS.x}</button></div>
          <div class="pl-board ed-board"></div>
          <div class="ed-pal" data-c="w">${pal("w")}<button class="ed-tool" type="button" data-tool="" aria-pressed="true" aria-label="${esc(toolName(null))}" data-tip="${esc(withKey(toolName(null), "v"))}">${ICONS.hand}</button></div>
        </div>
        <aside class="pl-side">
          <p class="label faint">${th("app.view.editor")}</p>
          <h1 class="pl-h">${th("play.editor.title")}</h1>
          <p class="ed-hint faint">${th("play.editor.hint")}</p>
          <div class="pl-form">
            <div class="pl-row"><span class="label faint" id="ed-l-turn">${th("play.toMove")}</span><span data-slot="turn"></span></div>
            <div class="pl-row"><span class="label faint" data-tip="${esc(withKey(t("play.editor.castling"), "c"))}">${th("play.editor.castling")}</span><span class="ed-castle">
              ${["K", "Q", "k", "q"].map((c) => `<label class="check"><input type="checkbox" data-castle="${c}"> ${esc(BOXES[c])}</label>`).join("")}
            </span></div>
            <div class="pl-row"><span class="label faint" id="ed-l-ep">${th("play.editor.enPassant")}</span><span data-slot="ep"></span></div>
            <div class="pl-row pl-row-wide"><label class="label faint" for="ed-fen">FEN</label><input class="field ed-fen num" id="ed-fen" spellcheck="false" autocomplete="off" aria-describedby="ed-check"></div>
          </div>
          <p class="pl-check-line" id="ed-check" role="status"></p>
          <p class="row ed-quiet">
            <button class="do stop" type="button" data-act="clear" data-tip="${esc(withKey(t("play.editor.clearTip"), "x"))}">${th("play.editor.clear")}</button>
            <button class="do" type="button" data-act="start" data-tip="${esc(withKey(t("play.editor.startPos"), "i"))}">${th("play.editor.startPos")}</button>
            <button class="bk" type="button" data-act="flip" data-tip="${esc(withKey(t("play.flipBoard"), "f"))}">${th("play.flip")}</button>
          </p>
          <p class="row">
            <button class="do go" type="button" data-act="play" data-tip="${esc(withKey(t("play.editor.playHere"), "g"))}">${th("play.editor.playHere")}</button>
            <button class="do go" type="button" data-act="analyse" data-tip="${esc(withKey(t("play.editor.analyseTip"), "a"))}">${th("play.analyse")}</button>
          </p>
        </aside>
      </section>`;
    this.turnDD = dropdown([{ value: "w", text: t("app.white") }, { value: "b", text: t("app.black") }], "w", { name: t("play.toMove") });
    this.turnDD.setAttribute("aria-labelledby", "ed-l-turn");
    this.turnDD.dataset.tip = withKey(t("play.editor.switchTurn"), "w");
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

  put(sq, code) {
    if (!sq || this.pos.get(sq) === code || (!code && !this.pos.has(sq))) return;
    if (code) this.pos.set(sq, code);
    else this.pos.delete(sq);
    this.update();
  }

  boardDown(e) {
    if (e.button !== 0 || !e.isPrimary) return;
    const sq = this.board.sqAt(e.clientX, e.clientY);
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
    const sq = this.board.sqAt(e.clientX, e.clientY);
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
    if (this.board.sqAt(e.clientX, e.clientY)) return;  // a drop on the board is the board's move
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
        ghost.innerHTML = pieceSVG(code, "", true);
        ghost.style.width = ghost.style.height = this.board.root.offsetWidth / 8 + "px";
        document.body.appendChild(ghost);
        this.palDragged = true;
      }
      ghost.style.transform = `translate(${m.clientX}px, ${m.clientY}px) translate(-50%, -50%)`;
    };
    // end(): the drag is over, however it ended (a drop, a cancel, or the editor going away mid-drag)
    const end = () => {
      b.removeEventListener("pointermove", move);
      b.removeEventListener("pointerup", up);
      b.removeEventListener("pointercancel", up);
      b.removeEventListener("lostpointercapture", up);
      ghost?.remove();
      this.endPalDrag = null;
    };
    const up = (u) => {
      const dragged = !!ghost;
      end();
      if (!dragged) return;
      if (u.type === "pointerup") this.put(this.board.sqAt(u.clientX, u.clientY), code);
      setTimeout(() => { this.palDragged = false; });  // the click that follows a drag isn't a pick
    };
    this.endPalDrag?.();
    this.endPalDrag = end;
    b.setPointerCapture(e.pointerId);
    b.addEventListener("pointermove", move);
    b.addEventListener("pointerup", up);
    b.addEventListener("pointercancel", up);
    b.addEventListener("lostpointercapture", up);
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
  castling() {
    const box = this.root.querySelector("[data-castle]:not(:disabled)");
    if (box) box.focus();
    else toast(t("play.editor.noCastle"));
  }
  pickEp() {
    if (!openDropdown(this.epDD)) toast(t("play.editor.noEp"));
  }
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
      if (final) this.showCheck({ ok: false, error: t("play.editor.unreadable", { reason: c.ok ? t("play.editor.sixParts") : c.error }) });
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
      box.closest("label").dataset.tip = can ? CASTLE[c].name : t("play.editor.castleNeeds", { castle: CASTLE[c].name, king: CASTLE[c].king[0], rook: CASTLE[c].rook[0] });
    }
    const fen = this.fen();
    if (document.activeElement !== this.fenEl) this.fenEl.value = fen;  // not while it's being typed in
    this.board.set(fen, { animate });
    this.showCheck(checkPosition(fen));
  }
  makeEp(eps) {
    const dd = dropdown([{ value: "-", text: t("play.editor.noEpChoice") }, ...eps.map((s) => ({ value: s, text: s }))], this.ep, { name: t("play.editor.enPassant") });
    dd.setAttribute("aria-labelledby", "ed-l-ep");
    dd.dataset.eps = eps.join();
    dd.disabled = !eps.length;
    dd.dataset.tip = withKey(t(eps.length ? "play.editor.epTip" : "play.editor.noEpTip"), "s");
    dd.addEventListener("change", () => { this.ep = dd.value; this.update(); });
    return dd;
  }

  showCheck(c) {
    this.legal = c.ok ? c : null;
    this.checkEl.classList.toggle("bad", !c.ok);
    this.checkEl.textContent = "";
    this.checkEl.append(el("span", "pl-glyph", c.ok ? "✓" : "×"), document.createTextNode(c.ok ? legalWords(this.turn, c.over) : c.error));
    for (const b of this.root.querySelectorAll('[data-act="play"], [data-act="analyse"]')) b.disabled = !c.ok;
    // nothing to play in a finished position, though it can still be looked at
    this.root.querySelector('[data-act="play"]').disabled = !c.ok || !!c.over;
  }

  play() {
    if (!this.legal) return toast(this.checkEl.textContent.slice(1));
    if (this.legal.over) return toast(nothingToPlay(this.legal.over));
    app.go("play", "fen", this.legal.fen);
  }
  analyse() {
    if (!this.legal) return toast(this.checkEl.textContent.slice(1));
    app.go("analyse", "fen", this.legal.fen);
  }

  destroy() {
    this.endPalDrag?.();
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
  title: t("app.view.editor"),
  render(root, args) {
    const ed = (live = new Editor(root, args.join("/")));  // a FEN typed into the address may keep its slashes
    return () => {
      ed.destroy();
      if (live === ed) live = null;
    };
  },
};
