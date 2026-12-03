// The engine's lines (Analyse's Engine tab): a status line, then the top lines, each with its score from White's
// point of view and its moves in SAN with move numbers. Clicking a move asks the view to preview it on the board;
// while a preview is shown the lines hold still (new snapshots are kept and shown when it ends).
//
//   const p = new EnginePanel(el, { onPreview(lineIndex, ply, line) {…}, lines: 3, plies: 14 })
//   p.set(info)               a live.info message: { fen, depth, lines: [{ multipv, depth, uci, san, cp?, mate? }] }
//   p.state(text, { button: { label, tip, run }, stale })   a state in words instead of the depth, with an optional
//                             quiet button; stale keeps the lines on show, faint (otherwise they go). state(null): thinking
//   p.clear()                 no lines (a new position)
//   p.line(i)                 the line on show: { uci, san, cp?, mate? } | null
//   p.preview(i, ply)         ink move `ply` (1-based) of line i and hold the lines; p.preview(null) lets go
//   p.destroy()
// The move buttons are updated in place rather than redrawn, so a click isn't lost to a snapshot arriving between
// the press and the release.
import { esc } from "../ui.js";
import { t } from "../i18n/i18n.js";

// "+0.34", "−1.20", "+M3" (White mates in 3), "−M2", "0.00"
export function scoreText(l) {
  if (!l) return "";
  if (l.mate != null) return l.mate === 0 ? "#" : (l.mate > 0 ? "+M" : "−M") + Math.abs(l.mate);
  const v = (l.cp || 0) / 100, a = Math.abs(v);
  return (v > 0 ? "+" : v < 0 ? "−" : "") + (a < 9.995 ? a.toFixed(2) : a.toFixed(1));
}

// each move of a line from fen, with the number to print before it: "12." before White's, "12…" before Black's first
export function numbered(fen, sans) {
  const f = (fen || "").split(" ");
  const black = f[1] === "b";
  let n = Math.max(1, parseInt(f[5], 10) || 1);
  return sans.map((san, k) => {
    const white = (k % 2 === 0) !== black;
    const no = white ? `${n}.` : k === 0 ? `${n}…` : "";
    if (!white) n++;
    return { no, san };
  });
}

export class EnginePanel {
  constructor(el, { onPreview, lines = 3, plies = 14 } = {}) {
    this.el = el;
    this.onPreview = onPreview;
    this.n = lines;
    this.plies = plies;
    this.info = null;    // the newest snapshot
    this.shown = null;   // the snapshot on show (older than info while held)
    this.held = null;    // [line, ply] while a preview is shown
    this.mode = "";      // null: thinking (the depth shows); a string: a state in words
    this.action = null;
    el.classList.add("ep");
    el.innerHTML = `<p class="ep-state"><span class="ep-text" aria-live="polite"></span><span class="ep-depth num"></span>` +
      `<button class="bk ep-act" type="button" hidden></button></p><ol class="ep-lines" aria-label="${esc(t("analyse.eng.lines"))}"></ol>`;
    this.text = el.querySelector(".ep-text");
    this.depth = el.querySelector(".ep-depth");
    this.act = el.querySelector(".ep-act");
    this.list = el.querySelector(".ep-lines");
    this.lis = [];
    for (let i = 0; i < this.n; i++) {
      const li = document.createElement("li");
      li.className = "ep-line";
      this.empty(li, true);
      li.innerHTML = `<b class="ep-ev num"></b><span class="ep-mvs"></span>`;
      this.list.appendChild(li);
      this.lis.push(li);
    }
    this.click = (e) => {
      if (e.target.closest(".ep-act")) return this.action?.run();
      const b = e.target.closest(".ep-mv");
      if (!b || !el.contains(b)) return;
      const i = +b.dataset.l, ply = +b.dataset.p, line = this.line(i);
      if (line) this.onPreview?.(i, ply, line);
    };
    el.addEventListener("click", this.click);
  }

  set(info) {
    this.info = info;
    if (this.mode === null) this.drawDepth();
    if (!this.held) this.draw(info);
  }

  // idle: the engine is off, so the lines give up their room (otherwise it is kept, so the panel never changes height)
  state(text, { button = null, stale = false, idle = false } = {}) {
    this.mode = text;
    this.text.textContent = text || "";
    this.action = button;
    this.act.hidden = !button;
    if (button) {
      this.act.textContent = button.label;
      if (button.tip) this.act.dataset.tip = button.tip;
      else delete this.act.dataset.tip;
    }
    this.el.classList.toggle("ep-stale", !!stale && text !== null);
    this.el.classList.toggle("ep-says", text !== null);
    this.el.classList.toggle("ep-idle", !!idle && text !== null);
    if (text !== null && !stale) this.clear();
    this.drawDepth();
  }

  clear() {
    this.info = this.shown = null;
    this.held = null;
    this.el.querySelectorAll(".ep-mv.cur").forEach((b) => b.classList.remove("cur"));
    for (const li of this.lis) { this.empty(li, true); li.classList.remove("open"); }
    this.drawDepth();
  }

  // a line with nothing in it keeps its slot (two rows high), unseen
  empty(li, on) {
    li.classList.toggle("ep-none", on);
    if (on) li.setAttribute("aria-hidden", "true");
    else li.removeAttribute("aria-hidden");
  }

  line(i) {
    const l = this.shown?.lines?.[i];
    return l && l.san?.length ? l : null;
  }

  preview(i, ply) {
    this.held = i == null ? null : [i, ply];
    this.el.querySelectorAll(".ep-mv.cur").forEach((b) => b.classList.remove("cur"));
    this.lis.forEach((li, k) => li.classList.toggle("open", !!this.held && k === i));  // the previewed line shows all its moves
    if (!this.held) {
      if (this.info !== this.shown) this.draw(this.info);
      return;
    }
    this.lis[i]?.querySelector(`.ep-mv[data-p="${ply}"]`)?.classList.add("cur");
  }

  drawDepth() {
    const d = this.mode === null && this.info ? this.info.depth : 0;
    this.depth.textContent = this.mode === null ? (d ? t("analyse.eng.depth", { depth: d }) : t("analyse.eng.thinking")) : "";
  }

  draw(info) {
    this.shown = info;
    const lines = info ? [...(info.lines || [])].sort((a, b) => a.multipv - b.multipv) : [];
    this.lis.forEach((li, i) => {
      const l = lines[i];
      if (!l || !l.san?.length) { this.empty(li, true); return; }
      this.empty(li, false);
      li.querySelector(".ep-ev").textContent = scoreText(l);
      const box = li.querySelector(".ep-mvs");
      const moves = numbered(info.fen, l.san.slice(0, this.plies));
      moves.forEach(({ no, san }, k) => {
        let b = box.children[k];
        if (!b) {
          b = document.createElement("button");
          b.type = "button";
          b.className = "ep-mv";
          b.dataset.l = i;
          b.dataset.p = k + 1;
          if (k) b.tabIndex = -1;  // one stop per line; l and the arrows walk the best line from the keyboard
          box.appendChild(b);
        }
        const key = no + " " + san;
        if (b.dataset.k !== key) {
          b.dataset.k = key;
          b.innerHTML = (no ? `<span class="ep-no">${esc(no)}</span>` : "") + esc(san);
        }
      });
      while (box.children.length > moves.length) box.lastChild.remove();
    });
  }

  destroy() {
    this.el.removeEventListener("click", this.click);
    this.el.classList.remove("ep", "ep-stale", "ep-says", "ep-idle");
    this.el.replaceChildren();
  }
}
