// The move tree for reading: a study chapter's moves as a book would print them, with every variation, comment and
// annotation glyph. Its sibling is movelist.js (a game's mainline and one level of variations, for Analyse and Play);
// this one takes a whole tree, from internal/pgn/tree.go (the chapter route's JSON).
//
//   const mt = new MoveTree(el, { onPick: (path, node) => …, intro: true, notes: { label, for: (path) => text },
//                                  ravAction: { label, tip, show?: (rav) => bool, onAction: (rav) => … }, mark: (path, node) => html });
//   mt.set(chapter)       chapter: {comment, moves, …} (GET /api/studies/{id}/chapters/{n}); builds the DOM once.
//                         The cursor is back at the start: call current() after it.
//   mt.current(path)      ink that move ("" or a path that isn't there: nothing inked), keep it in view; no rebuild.
//                         A third argument true leaves the scroll alone when nothing is inked (Analyse, off the tree)
//   mt.refresh()          build the text again (a note changed) with the cursor and the scroll where they were
//   mt.destroy()
//
// Notes. The tree knows nothing of whose they are: notes.for(path) gives the text of a note that belongs at that node
// ("" or nothing for none; "" is the start, which comes after the chapter's opening comment) and notes.label the words
// that mark it ("Your note"). A note is shown after the node's own comment as a block of its own, set apart by a left
// border and a tint and headed by the label; inside parentheses it stays inline, led by the label.
//
// The layout. The chapter's own comment (before the first move) comes first, as paragraphs (intro: false leaves it out).
// The mainline runs on as text: "1. e4 e5 2. Nf3 Nc6", a number before every White move and before a Black move that
// starts a line or follows a comment or a variation ("3… a6"). A comment after a move breaks the flow, as paragraphs
// (a comment before a move, which is a variation's opening comment, goes just before it); then the moves go on.
// A variation comes after the move it replaces and that move's comment: as an indented block of smaller, fainter type
// when it leaves the mainline, and in parentheses, inline, when it is a variation of a variation (any depth), so a deep
// tree doesn't march off the right edge. Every line starts with a number. A comment inside parentheses is kept inline,
// its paragraphs run together.
//
// Glyphs. A move glyph ($1 ! · $2 ? · $3 !! · $4 ?? · $5 !? · $6 ?!) goes straight after the move, in the colour of
// the move labels (labels.js); a position glyph (below) after it, each with a tip in words. Every other NAG is left
// out: an unexplained "$7" says nothing to a reader. Shapes, clocks and evals are not shown.
//
// Two hooks for Analyse, which shows a game's own tree (views/analysetree.js); the reader leaves both out. ravAction puts
// a small button at the end of each top-level variation of a game (a block whose first node has rav > 0, the number it
// has among the game's RAVs: Variation.N in internal/pgn), calling onAction(rav); show(rav) may say no for one that
// can't be acted on. mark(path, node) gives markup put after a move's glyphs inside its button (the analysis's label dots
// on the mainline); mt.refresh() draws it again.
//
// Every move is a <button data-path="…"> in the text; the buttons are not tab stops except the current one (or the
// first), since a chapter can have hundreds: the reader moves through them with prevPath / nextPath.
//
// The paths are the Go tree's (internal/pgn/tree.go, At / Walk / PathOf): dot-separated tokens, a number n follows the
// first child n times, vN takes child N (N ≥ 1) of the current node, or of the chapter's moves at the start;
// "11.v1.4" is eleven mainline moves, the first variation's first move, then four more. "" is the start position.
// The helpers below give the same canonical paths as Go and accept what Go's At accepts. `tree` is the chapter JSON.
import { esc, motion } from "../ui.js";
import { t, has } from "../i18n/i18n.js";

// ── the paths (no DOM) ──

const count = (s) => (/^\d{1,6}$/.test(s) ? +s : null);

// at(tree, path): the node, null for the start (""), undefined for a path that is badly formed or leaves the tree
export function at(tree, path) {
  if (path === "" || path == null) return null;
  if (typeof path !== "string") return undefined;
  let cur = null, kids = tree?.moves || [];
  for (const tok of path.split(".")) {
    if (tok[0] === "v") {
      const i = count(tok.slice(1));
      if (i === null || i < 1 || i >= kids.length) return undefined;
      cur = kids[i];
      kids = cur.children || [];
      continue;
    }
    let n = count(tok);
    if (n === null) return undefined;
    for (; n > 0; n--) {
      if (!kids.length) return undefined;
      cur = kids[0];
      kids = cur.children || [];
    }
  }
  return cur;
}

// The path of the node at index i of the children of a position whose path is prefix(+run): Go's walk, one step.
// Returns {p, r, path}: p and r are what the node's own children are reached from (a prefix and a run of first-child
// steps), path the node's canonical path.
function step(prefix, run, i) {
  let p = prefix, r = run;
  if (i === 0) r++;
  else {
    if (run > 0) p = join(p, String(run));
    p = join(p, "v" + i);
    r = 0;
  }
  return { p, r, path: r > 0 ? join(p, String(r)) : p };
}
const join = (path, tok) => (path === "" ? tok : path + "." + tok);

// walk(tree, fn(path, node, parent)): every node in Go's Walk order (depth first, a node's main continuation before
// its variations), with its canonical path and its parent (null for a first move). fn answering false stops the walk.
// Not recursive: a long mainline doesn't use the stack.
export function walk(tree, fn) {
  const stack = [{ nodes: tree?.moves || [], parent: null, prefix: "", run: 0, i: 0 }];
  while (stack.length) {
    const f = stack[stack.length - 1];
    if (f.i >= f.nodes.length) { stack.pop(); continue; }
    const i = f.i++, n = f.nodes[i], s = step(f.prefix, f.run, i);
    if (fn(s.path, n, f.parent) === false) return;
    if (n.children?.length) stack.push({ nodes: n.children, parent: n, prefix: s.p, run: s.r, i: 0 });
  }
}

// pathOf(tree, node): the node's canonical path; "" for null (the start); undefined when it isn't in the tree
export function pathOf(tree, node) {
  if (node == null) return "";
  let found;
  walk(tree, (path, n) => {
    if (n !== node) return true;
    found = path;
    return false;
  });
  return found;
}

// A path as canonical tokens (adjacent numbers added, zeros dropped), or null when At would refuse it.
function tokens(tree, path) {
  if (at(tree, path) === undefined) return null;
  const out = [];
  for (const tok of path === "" || path == null ? [] : path.split(".")) {
    if (tok[0] === "v") { out.push(tok); continue; }
    const n = +tok;
    if (!n) continue;
    if (out.length && out[out.length - 1][0] !== "v") out[out.length - 1] = String(+out[out.length - 1] + n);
    else out.push(String(n));
  }
  return out;
}

// The path of child i of the position at tokens: the main continuation (0) or variation i.
function child(toks, i) {
  const out = toks.slice();
  if (i > 0) out.push("v" + i);
  else if (out.length && out[out.length - 1][0] !== "v") out[out.length - 1] = String(+out[out.length - 1] + 1);
  else out.push("1");
  return out.join(".");
}

// parentPath(tree, path): the position before this move: the move before it in its line, or, for a variation's first
// move, the move the variation leaves from. null for the start (it has none); undefined for a bad path. This is also
// "the previous move" for ← in a line.
export function parentPath(tree, path) {
  const toks = tokens(tree, path);
  if (!toks) return undefined;
  if (!toks.length) return null;
  const last = toks[toks.length - 1];
  if (last[0] === "v" || +last === 1) toks.pop();
  else toks[toks.length - 1] = String(+last - 1);
  return toks.join(".");
}
export const prevPath = parentPath;

// nextPath(tree, path): the main continuation of this position; null at a line's end; undefined for a bad path
export function nextPath(tree, path) {
  const node = at(tree, path);
  if (node === undefined) return undefined;
  if (!(node ? node.children : tree?.moves)?.length) return null;
  return child(tokens(tree, path), 0);
}

// childrenAt(tree, path): the moves that can follow this position, [{path, node}], the main continuation first
export function childrenAt(tree, path) {
  const node = at(tree, path);
  if (node === undefined) return undefined;
  const toks = tokens(tree, path);
  return (node ? node.children || [] : tree?.moves || []).map((n, i) => ({ path: child(toks, i), node: n }));
}

// variationsAt(tree, path): the moves that could stand in this one's place, with this one among them, in order:
// [{path, node}]. Empty for the start; undefined for a bad path.
export function variationsAt(tree, path) {
  const par = parentPath(tree, path);
  if (par === undefined) return undefined;
  if (par === null) return [];
  return childrenAt(tree, par);
}

// lineTo(tree, path): the moves from the first one to this one, [node, …] (empty for the start), so the reader can set
// the board and make a UCI list; undefined for a bad path
export function lineTo(tree, path) {
  if (at(tree, path) === undefined) return undefined;
  const out = [];
  let kids = tree?.moves || [];
  for (const tok of path === "" || path == null ? [] : path.split(".")) {
    if (tok[0] === "v") {
      out.push(kids[+tok.slice(1)]);
      kids = out[out.length - 1].children || [];
      continue;
    }
    for (let n = +tok; n > 0; n--) {
      out.push(kids[0]);
      kids = kids[0].children || [];
    }
  }
  return out;
}

// ── the glyphs ──

// move glyphs: NAG → glyph and the label colour it shares (labels.js): ! blue (great), !! cyan (brilliant), ? orange
// (mistake), ?? red (blunder), ?! orange (inaccuracy), !? violet (no label has it)
const MOVE = { 1: ["!", "blue"], 2: ["?", "orange"], 3: ["!!", "cyan"], 4: ["??", "del"], 5: ["!?", "violet"], 6: ["?!", "orange"] };
// position glyphs: NAG → glyph (the words are in the catalog, board.tree.nag.<n>)
const POS = {
  10: "=", 13: "∞", 14: "⩲", 15: "⩱", 16: "±", 17: "∓", 18: "+−", 19: "−+", 22: "⨀", 23: "⨀", 32: "⟳", 33: "⟳",
  36: "↑", 37: "↑", 40: "→", 41: "→", 132: "⇆", 133: "⇆", 138: "⊕", 139: "⊕", 140: "∆", 146: "N",
};

// the words of a NAG, "" when it has none
const words = (n) => (has(`board.tree.nag.${n}`) ? t(`board.tree.nag.${n}`) : "");

// A move's glyph markup and its spoken form: {html, say}. The first move glyph only; every position glyph there is.
function glyphs(nags) {
  let html = "", say = "", moved = false;
  for (const n of nags || []) {
    if (MOVE[n] && !moved) {
      moved = true;
      const [g, colour] = MOVE[n], w = words(n);
      html += `<span class="mt-g mt-${colour}"${w ? ` data-tip="${esc(w)}"` : ""} aria-hidden="true">${esc(g)}</span>`;
      if (w) say += ", " + w;
    } else if (POS[n]) {
      const w = words(n);
      html += `<span class="mt-p"${w ? ` data-tip="${esc(w)}"` : ""} aria-hidden="true">${esc(POS[n])}</span>`;
      if (w) say += ", " + w;
    }
  }
  return { html, say };
}

// ── building the text ──

// Comment text is plain text: paragraphs are split on blank lines, a line break inside one is a space.
const paragraphs = (text) => String(text ?? "").split(/\n[ \t]*\n/).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);
const para = (text, cls = "mt-c") => paragraphs(text).map((p) => `<p class="${cls}">${esc(p)}</p>`).join("");

// The output: a flow of moves is one <p>, closed whenever a block (a comment, a variation) follows. inline > 0 inside
// parentheses, where nothing may close the flow.
class Out {
  constructor(notes, hooks) { this.h = ""; this.flow = false; this.inline = 0; this.notes = notes; this.hooks = hooks || {}; }
  open() {
    if (!this.flow && !this.inline) { this.h += `<p class="mt-flow">`; this.flow = true; }
  }
  put(s) {
    this.open();
    this.h += s + " ";
  }
  close() {
    if (this.flow) { this.h += "</p>"; this.flow = false; }
  }
  comment(text) {
    if (this.inline) return this.put(`<span class="mt-ic">${esc(paragraphs(text).join(" "))}</span>`);
    this.close();
    this.h += para(text);
  }
  // a note of the reader's own, after a node's comment
  note(path) {
    const text = this.notes?.for?.(path);
    if (!text || !paragraphs(text).length) return false;
    const label = esc(this.notes.label || "");
    if (this.inline) {
      this.put(`<span class="mt-ic mt-in" data-note="${path}"><span class="mt-nl">${label}:</span> ${esc(paragraphs(text).join(" "))}</span>`);
    } else {
      this.close();
      this.h += `<div class="mt-note" role="note" aria-label="${label}" data-note="${path}"><p class="mt-nl">${label}</p>${para(text, "mt-nt")}</div>`;
    }
    return true;
  }
  move(n, path, numbered) {
    const num = numbered ? `<span class="mt-n">${n.n}${n.black ? "…" : "."}</span> ` : "";
    const g = glyphs(n.nags), mark = this.hooks.mark?.(path, n) || "";
    // a number and its move stay together on a line
    this.put(`<span class="mt-w">${num}<button class="mt-m" type="button" tabindex="-1" data-path="${path}" aria-label="${esc(`${n.n}${n.black ? "…" : "."} ${n.san}${g.say}`)}">${esc(n.san)}${g.html}${mark}</button></span>`);
  }
}

// One line: sibs[from] and then each one's main continuation. A node's variations (its siblings) come after it and
// its comment; a variation that leaves the mainline (depth 1) is a block, a deeper one is in parentheses.
function line(w, sibs, prefix, run, depth, from = 0) {
  let numbered = true, i = from;
  for (;;) {
    const n = sibs[i], s = step(prefix, run, i);
    if (n.before) { w.comment(n.before); numbered = true; }
    w.move(n, s.path, numbered || !n.black);
    numbered = false;
    if (n.comment) { w.comment(n.comment); numbered = true; }
    if (w.note(s.path)) numbered = true;
    if (i === 0) {
      for (let j = 1; j < sibs.length; j++) {
        variation(w, sibs, prefix, run, depth + 1, j);
        numbered = true;
      }
    }
    if (!n.children?.length) return;
    sibs = n.children; prefix = s.p; run = s.r; i = 0;
  }
}

function variation(w, sibs, prefix, run, depth, j) {
  if (depth === 1) {
    w.close();
    w.h += `<div class="mt-var" role="group" aria-label="${esc(t("analyse.variation"))}">`;
    line(w, sibs, prefix, run, depth, j);
    w.close();
    const act = w.hooks.ravAction, rav = sibs[j].rav;
    if (act && rav > 0 && (!act.show || act.show(rav))) {
      w.h += `<p class="mt-vact"><button class="bk mt-vbtn" type="button" data-rav="${rav}" data-tip="${esc(act.tip || act.label)}">${esc(act.label)}</button></p>`;
    }
    w.h += `</div>`;
    return;
  }
  w.open();  // a comment before it may have closed the flow
  w.inline++;
  w.put(`<span class="mt-v">(`);
  w.h = w.h.trimEnd();  // no space after the (
  line(w, sibs, prefix, run, depth, j);
  w.h = w.h.trimEnd() + `)</span> `;
  w.inline--;
}

// the whole chapter's markup
function build(chapter, intro, notes, hooks) {
  const w = new Out(notes, hooks);
  if (intro && chapter.comment) w.h += `<div class="mt-intro">${para(chapter.comment)}</div>`;
  const hadIntro = w.h !== "";
  const hadNote = intro && w.note("");  // the start's note follows the opening comment
  const moves = chapter.moves || [];
  if (moves.length) line(w, moves, "", 0, 0);
  else if (!hadIntro && !hadNote) w.h += `<p class="mt-empty faint">${esc(t("analyse.noMoves"))}</p>`;
  w.close();
  return w.h;
}

const FADE = 2.5;  // rem: the depth of the fade at an edge with more beyond it (movetree.css)

export class MoveTree {
  constructor(el, { onPick, intro = true, notes = null, ravAction = null, mark = null } = {}) {
    this.onPick = onPick;
    this.intro = intro;
    this.notes = notes;
    this.ravAction = ravAction;
    this.mark = mark;
    this.chapter = null;
    this.els = new Map();  // path → its button
    this.cur = "";
    this.curEl = null;
    this.root = document.createElement("div");
    this.root.className = "movetree";
    el.appendChild(this.root);
    // one delegated listener for every move
    this.click = (e) => {
      const act = e.target.closest("[data-rav]");
      if (act && this.root.contains(act)) return this.ravAction?.onAction?.(+act.dataset.rav);
      const b = e.target.closest("[data-path]");
      if (!b || !this.root.contains(b)) return;
      this.onPick?.(b.dataset.path, at(this.chapter, b.dataset.path));
    };
    this.root.addEventListener("click", this.click);
    // where more text lies below (or above) the part in view, that edge fades out (the move list's mask)
    this.fade = () => {
      const r = this.root, more = r.scrollHeight - r.clientHeight;
      r.classList.toggle("more-start", more > 1 && r.scrollTop > 1);
      r.classList.toggle("more-end", more > 1 && r.scrollTop < more - 1);
    };
    this.root.addEventListener("scroll", this.fade, { passive: true });
    this.ro = typeof ResizeObserver === "function" ? new ResizeObserver(this.fade) : null;
    this.ro?.observe(this.root);
  }

  set(chapter) {
    this.chapter = chapter || { moves: [] };
    this.cur = "";
    this.draw();
    this.root.scrollTop = 0;
    this.fade();
  }

  // the text again, for notes that changed: the cursor and the scroll stay where they were
  refresh() {
    const top = this.root.scrollTop, cur = this.cur;
    this.draw();
    this.current(cur, true);
    this.root.scrollTop = top;
    this.fade();
  }

  draw() {
    this.root.innerHTML = build(this.chapter, this.intro, this.notes, { ravAction: this.ravAction, mark: this.mark });
    this.els = new Map();
    for (const b of this.root.querySelectorAll("[data-path]")) this.els.set(b.dataset.path, b);
    this.curEl = null;
    this.els.values().next().value?.setAttribute("tabindex", "0");
  }

  current(path = "", instant = false, keepScroll = false) {
    this.cur = path || "";
    const b = this.els.get(this.cur) || null;
    if (b !== this.curEl) {
      if (this.curEl) {
        this.curEl.classList.remove("cur");
        this.curEl.removeAttribute("aria-current");
      }
      // the one tab stop: the move on show, or the first move
      (this.curEl || this.els.values().next().value)?.setAttribute("tabindex", "-1");
      this.curEl = b;
      (b || this.els.values().next().value)?.setAttribute("tabindex", "0");
      if (b) {
        b.classList.add("cur");
        b.setAttribute("aria-current", "true");
      }
    }
    const behavior = instant || motion() === "off" ? "instant" : "smooth";
    if (!b) {
      if (!keepScroll) this.root.scrollTo({ top: 0, behavior });
      return;
    }
    // keep it in view inside the tree only (scrollIntoView would scroll the page too), and out from under the fade
    const r = this.root, rr = r.getBoundingClientRect(), br = b.getBoundingClientRect();
    const pad = Math.max(br.height, FADE * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16));
    const top = br.top - rr.top + r.scrollTop, bottom = top + br.height;
    if (top - pad < r.scrollTop) r.scrollTo({ top: Math.max(0, top - pad), behavior });
    else if (bottom + pad > r.scrollTop + r.clientHeight) r.scrollTo({ top: bottom + pad - r.clientHeight, behavior });
  }

  destroy() {
    this.root.removeEventListener("click", this.click);
    this.root.removeEventListener("scroll", this.fade);
    this.ro?.disconnect();
    this.root.remove();
  }
}
