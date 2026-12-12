// The two move lists' scroll box (analysis/movelist.js and analysis/movetree.js): the fade at an edge with more text
// beyond it, and keeping the current move in view inside the box only. Both boxes are the app's long lists, so the
// depth of the fade and the arithmetic that clears it must agree between them.
import { motion } from "../ui.js";

const FADE = 2.5;  // rem: the depth of the fade at an edge with more beyond it (board.css, movetree.css)

// The edge fade of a scroll box: while more text lies above or below what is in view, that edge fades out (the
// root's more-start / more-end classes; the mask itself is the stylesheet's). Returns the fade, to run again after
// the content changes, and stop, which ends it.
export function edgeFade(root) {
  const fade = () => {
    const more = root.scrollHeight - root.clientHeight;
    root.classList.toggle("more-start", more > 1 && root.scrollTop > 1);
    root.classList.toggle("more-end", more > 1 && root.scrollTop < more - 1);
  };
  root.addEventListener("scroll", fade, { passive: true });
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(fade) : null;
  ro?.observe(root);
  return { fade, stop() { root.removeEventListener("scroll", fade); ro?.disconnect(); } };
}

// the scroll the move lists use: smooth, or at once with motion off (or when the caller wants it instant)
export const scrollBehavior = (instant) => (instant || motion() === "off" ? "instant" : "smooth");

// Keep el in view inside its own scroll box (scrollIntoView would scroll the page too), and out from under the edge
// fade: a margin of the fade's depth or the element's own height, whichever is larger.
export function keepInView(root, el, behavior) {
  const rr = root.getBoundingClientRect(), br = el.getBoundingClientRect();
  const pad = Math.max(br.height, FADE * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16));
  const top = br.top - rr.top + root.scrollTop, bottom = top + br.height;
  if (top - pad < root.scrollTop) root.scrollTo({ top: Math.max(0, top - pad), behavior });
  else if (bottom + pad > root.scrollTop + root.clientHeight) root.scrollTo({ top: bottom + pad - root.clientHeight, behavior });
}
