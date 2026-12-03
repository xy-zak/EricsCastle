// The move list: two columns (White, Black) with move numbers, the label's mark after a labelled move, and the
// current move inked and rounded. Clicking a move picks it; the current move is kept in view.
//
//   const ml = new MoveList(el, { onPick: (ply) => … });
//   ml.set(plies, startPly)   plies: [{ san, label? }]; startPly: the game's ply count at the start position
//                             (0 normally; odd when Black moves first, which shows "12… e5")
//   ml.current(ply)           ply: 1 = after plies[0], 0 = the start position (nothing inked)
//   ml.destroy()
import { esc, motion } from "../ui.js";
import { labelMark } from "./labels.js";

export class MoveList {
  constructor(el, { onPick } = {}) {
    this.onPick = onPick;
    this.plies = [];
    this.start = 0;
    this.cur = 0;
    this.root = document.createElement("div");
    this.root.className = "movelist";
    el.appendChild(this.root);
    // one delegated listener for every move
    this.click = (e) => {
      const b = e.target.closest("[data-ply]");
      if (b && this.root.contains(b)) this.onPick?.(+b.dataset.ply);
    };
    this.root.addEventListener("click", this.click);
  }

  set(plies, startPly = 0) {
    this.plies = Array.isArray(plies) ? plies : [];
    this.start = Math.max(0, startPly | 0);
    if (!this.plies.length) {
      this.root.innerHTML = `<p class="ml-empty faint">No moves yet.</p>`;
      return;
    }
    let h = "";
    this.plies.forEach((m, i) => {
      const abs = this.start + i + 1;  // 1 = White's first move of the game
      const white = abs % 2 === 1;
      if (white || i === 0) h += `<span class="ml-n">${Math.ceil(abs / 2)}.</span>`;
      if (!white && i === 0) h += `<span class="ml-m ml-skip" aria-hidden="true">…</span>`;
      h += `<button class="ml-m" type="button" tabindex="-1" data-ply="${i + 1}"><span class="ml-san">${esc(m.san)}</span>${m.label ? labelMark(m.label) : ""}</button>`;
    });
    this.root.innerHTML = `<div class="ml-grid" role="list">${h}</div>`;
    this.current(Math.min(this.cur, this.plies.length), true);
  }

  current(ply, instant = false) {
    this.cur = Math.max(0, ply | 0);
    this.root.querySelector(".ml-m.cur")?.classList.remove("cur");
    this.root.querySelector("[aria-current]")?.removeAttribute("aria-current");
    const b = this.cur ? this.root.querySelector(`[data-ply="${this.cur}"]`) : null;
    const behavior = instant || motion() === "off" ? "instant" : "smooth";
    if (!b) {
      this.root.scrollTo({ top: 0, behavior });
      return;
    }
    b.classList.add("cur");
    b.setAttribute("aria-current", "step");
    // keep it in view inside the list only: scrollIntoView would scroll the page too
    const pad = b.offsetHeight, top = b.offsetTop, view = this.root;
    if (top - pad < view.scrollTop) view.scrollTo({ top: Math.max(0, top - pad), behavior });
    else if (top + b.offsetHeight + pad > view.scrollTop + view.clientHeight) view.scrollTo({ top: top + b.offsetHeight + pad - view.clientHeight, behavior });
  }

  destroy() {
    this.root.removeEventListener("click", this.click);
    this.root.remove();
  }
}
