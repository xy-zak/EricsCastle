// The move list: two columns (White, Black) with move numbers, the label's dot after a labelled move (it opens into a
// square with the glyph on the current move), and the current move inked and rounded. Clicking a move picks it; the
// current move is kept in view, clear of the fade. One variation can hang under the mainline move it replaces, in small
// faint type, indented. Where more moves lie below (or above) the visible part, that edge fades out (board.css: the
// root's more-end / more-start, the same alpha mask as the top bar's tabs).
//
//   const ml = new MoveList(el, { onPick: (ply) => …, onPickVariation: (i) => … });
//   ml.set(plies, startPly)   plies: [{ san, label? }]; startPly: the game's ply count at the start position
//                             (0 normally; odd when Black moves first, which shows "12… e5")
//   ml.variation(v)           v: { at, plies: [{ san }] }: a line leaving the mainline after ply `at`; null: none
//   ml.current(ply, vi = 0)   ply: 1 = after plies[0], 0 = the start position (nothing inked). vi > 0: the cursor is
//                             on the variation's move vi (1-based), and mainline ply `ply` keeps a hairline frame
//   ml.destroy()
import { esc, motion } from "../ui.js";
import { labelMark } from "./labels.js";
import { t } from "../i18n/i18n.js";

const FADE = 2.5;  // rem: the depth of the fade at an edge with more beyond it (board.css)

export class MoveList {
  constructor(el, { onPick, onPickVariation } = {}) {
    this.onPick = onPick;
    this.onPickVariation = onPickVariation;
    this.plies = [];
    this.start = 0;
    this.vr = null;
    this.cur = 0;
    this.vi = 0;
    this.root = document.createElement("div");
    this.root.className = "movelist";
    el.appendChild(this.root);
    // one delegated listener for every move
    this.click = (e) => {
      const v = e.target.closest("[data-vi]");
      if (v && this.root.contains(v)) return this.onPickVariation?.(+v.dataset.vi);
      const b = e.target.closest("[data-ply]");
      if (b && this.root.contains(b)) this.onPick?.(+b.dataset.ply);
    };
    this.root.addEventListener("click", this.click);
    this.fade = () => {
      const r = this.root, more = r.scrollHeight - r.clientHeight;
      r.classList.toggle("more-start", more > 1 && r.scrollTop > 1);
      r.classList.toggle("more-end", more > 1 && r.scrollTop < more - 1);
    };
    this.root.addEventListener("scroll", this.fade, { passive: true });
    this.ro = typeof ResizeObserver === "function" ? new ResizeObserver(this.fade) : null;
    this.ro?.observe(this.root);
  }

  set(plies, startPly = 0) {
    this.plies = Array.isArray(plies) ? plies : [];
    this.start = Math.max(0, startPly | 0);
    this.render();
  }

  variation(v) {
    this.vr = v && v.plies?.length ? { at: Math.max(0, v.at | 0), plies: v.plies } : null;
    this.render();
  }

  render() {
    let h = "";
    this.plies.forEach((m, i) => {
      const abs = this.start + i + 1;  // 1 = White's first move of the game
      const white = abs % 2 === 1;
      if (white || i === 0) h += `<span class="ml-n">${Math.ceil(abs / 2)}.</span>`;
      if (!white && i === 0) h += `<span class="ml-m ml-skip" aria-hidden="true">…</span>`;
      h += `<button class="ml-m" type="button" tabindex="-1" data-ply="${i + 1}"><span class="ml-san">${esc(m.san)}</span>${m.label ? labelMark(m.label) : ""}</button>`;
    });
    this.root.innerHTML = this.plies.length ? `<div class="ml-grid" role="list">${h}</div>` : this.vr ? "" : `<p class="ml-empty faint">${esc(t("analyse.noMoves"))}</p>`;
    if (this.vr) this.renderVariation();
    this.current(Math.min(this.cur, this.plies.length), this.vi, true);
    this.fade();
  }

  // the variation as a row of its own, under the grid row holding the move it replaces (or at the end)
  renderVariation() {
    const { at, plies } = this.vr;
    const row = document.createElement("div");
    row.className = "ml-var";
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", t("analyse.variation"));
    let h = "";
    plies.forEach((m, i) => {
      const abs = this.start + at + i + 1, white = abs % 2 === 1;
      if (white || i === 0) h += `<span class="ml-vn">${Math.ceil(abs / 2)}${white ? "." : "…"}</span>`;
      h += `<button class="ml-vm" type="button" data-vi="${i + 1}">${esc(m.san)}</button>`;
    });
    row.innerHTML = h;
    const grid = this.root.querySelector(".ml-grid");
    const alt = grid?.querySelector(`[data-ply="${at + 1}"]`);
    if (!alt) return (grid || this.root).appendChild(row);
    // a White move's row ends with Black's reply, if there is one
    const partner = (this.start + at + 1) % 2 === 1 ? grid.querySelector(`[data-ply="${at + 2}"]`) : null;
    (partner || alt).after(row);
  }

  current(ply, vi = 0, instant = false) {
    this.cur = Math.max(0, ply | 0);
    this.vi = this.vr ? Math.max(0, Math.min(vi | 0, this.vr.plies.length)) : 0;
    this.root.querySelectorAll(".cur, .from").forEach((e) => e.classList.remove("cur", "from"));
    this.root.querySelector("[aria-current]")?.removeAttribute("aria-current");
    const main = this.cur ? this.root.querySelector(`[data-ply="${this.cur}"]`) : null;
    let b = main;
    if (this.vi) {
      main?.classList.add("from");  // where the variation leaves the mainline: a hairline frame
      b = this.root.querySelector(`[data-vi="${this.vi}"]`);
    }
    const behavior = instant || motion() === "off" ? "instant" : "smooth";
    // The mainline is one tab stop: the move on show (the view's ← → move it). A variation's moves are each a stop,
    // so they can be picked without a pointer.
    const stop = main || this.root.querySelector("[data-ply]");
    this.root.querySelectorAll("[data-ply]").forEach((x) => x.setAttribute("tabindex", x === stop ? "0" : "-1"));
    if (!b) {
      this.root.scrollTo({ top: 0, behavior });
      this.fade();
      return;
    }
    b.classList.add("cur");
    b.setAttribute("aria-current", "step");
    // keep it in view inside the list only (scrollIntoView would scroll the page too), and out from under the fade
    const pad = Math.max(b.offsetHeight, FADE * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16)), top = b.offsetTop, view = this.root;
    if (top - pad < view.scrollTop) view.scrollTo({ top: Math.max(0, top - pad), behavior });
    else if (top + b.offsetHeight + pad > view.scrollTop + view.clientHeight) view.scrollTo({ top: top + b.offsetHeight + pad - view.clientHeight, behavior });
    this.fade();
  }

  destroy() {
    this.root.removeEventListener("click", this.click);
    this.root.removeEventListener("scroll", this.fade);
    this.ro?.disconnect();
    this.root.remove();
  }
}
