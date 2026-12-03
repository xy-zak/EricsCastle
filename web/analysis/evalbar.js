// The eval bar (docs/PLAN.md, "eval bar and graph"): White's chances as paper over ink, beside the board. Its height
// is the win % (Lichess's formula) on the spring; the number sits at the leading edge, inside the side that's ahead,
// in tabular Allo ("0.3", "12", "M5"). Scores are from White's point of view, as the server sends them.
//
//   const bar = new EvalBar(el, { orientation: "white" })
//   bar.set({ cp } | { mate } | null, turn)   null: no score (the engine is off, missing or elsewhere): an empty
//                                             dashed slot. mate 0 is a mate on the board: turn ("w" | "b") is the side
//                                             that's been mated
//   bar.orient("white" | "black")             White's side at the bottom or the top, like the board
//   bar.destroy()
// The height moves with a CSS transition on --spring, so motion off (and calm) are the stylesheet's (theme.css
// zeroes every duration); nothing here starts an animation.

export const winPct = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);

// White's win % for a score, and the number to show
export function barValue(score, turn) {
  if (!score) return { p: 50, text: "" };
  if (score.mate != null) {
    if (score.mate === 0) return { p: turn === "w" ? 0 : 100, text: "#" };
    return { p: score.mate > 0 ? 100 : 0, text: "M" + Math.abs(score.mate) };
  }
  const cp = score.cp || 0, v = Math.abs(cp) / 100;
  return { p: winPct(cp), text: v < 9.95 ? v.toFixed(1) : String(Math.round(v)) };
}

export class EvalBar {
  constructor(el, { orientation = "white" } = {}) {
    this.el = el;
    el.classList.add("evalbar");
    el.setAttribute("aria-hidden", "true");  // the engine panel says the same in words
    el.innerHTML = `<i class="eb-w"></i><span class="eb-n num"></span>`;
    [this.fill, this.num] = el.children;
    this.p = 50;
    this.orient(orientation);
    this.set(null);
  }

  set(score, turn = "w") {
    const { p, text } = barValue(score, turn);
    this.p = p;
    this.el.style.setProperty("--p", (p / 100).toFixed(4));
    this.num.textContent = text;
    // the number goes inside the side that's ahead (White's at 50%), at the edge between the two
    this.el.classList.toggle("eb-black-ahead", p < 50);
    this.el.classList.toggle("eb-off", !score);
  }

  orient(orientation) {
    this.el.classList.toggle("eb-flip", orientation === "black");
  }

  destroy() {
    this.el.classList.remove("evalbar", "eb-flip", "eb-off", "eb-black-ahead");
    this.el.replaceChildren();
  }
}
