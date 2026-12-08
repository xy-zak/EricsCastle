// Analyse's move panel for a game that has more than a move list can show: its own variations at any depth, its
// comments and annotation glyphs (docs/STUDY.md, step 11). The server sends such a game's `tree` with the payload
// (GET /api/games/{id}, internal/pgn Game.Annotated); here it is drawn with MoveTree, in place of the MoveList. Imported
// by analyse.js only.
//
// Analyse keeps its own cursor (`ply` on the mainline, a variation `vr = { at, moves }` with `vi` into it, `saved`, `vrFrom`);
// this maps it to the tree's paths and back, so the board, the keys, the engine and the analysis know nothing of the tree:
//   - a mainline node (path "k") is mainline ply k;
//   - a node on a saved (top-level) variation's own line (a node's `rav` is its Variation.N) is that saved variation at
//     that move: Analyse's jumpSaved;
//   - a node deeper, inside a variation of a variation, is the unsaved variation `vr`: `at` the mainline ply the top-level
//     variation leaves from, `moves` every move on the path from there, flattened into one line (and on along the node's
//     own main continuation, so → goes on), `vi` the node's place in it.
// The way back: the tree inks the node the cursor is on, found by playing vr's moves from ply `at` down the tree. A line
// that leaves the tree (a move made on the board that no variation has) inks nothing, and shows below the tree as one
// compact row of the MoveList's (the one-variation list stays for exploring), with its Save. A line that is in the tree
// shows no row: it is in the game already (and so would be saved twice). Remove is on each top-level variation's block.
//
// The MoveList is still there, kept hidden: in tree mode it holds only that exploring row, so the view's calls into it
// (set, variations, current) stay as they are.
import { MoveTree, childrenAt, lineTo, walk } from "../analysis/movetree.js";
import { labelMark } from "../analysis/labels.js";
import { t } from "../i18n/i18n.js";

export class TreeMoves {
  // a: the Analysis (analyse.js)
  constructor(a) {
    this.a = a;
    this.mt = null;     // the MoveTree, while the game has a tree
    this.host = null;   // the box it and the MoveList are in
    this.tree = null;   // the payload's tree it shows
    this.sig = "";      // what the text was made from besides the tree (the labels), to draw it again only when it changes
  }

  get on() { return !!this.mt; }

  // sync(): after the move list was set: show the tree if the game has one (the exploring row in the MoveList), else
  // the MoveList as it is
  sync() {
    const a = this.a, tree = a.mode === "game" ? a.game?.tree : null;
    if (!tree?.moves?.length && !tree?.comment) return this.off();
    const host = a.ml.root.parentElement;
    if (!this.mt) {
      this.host = host;
      this.mt = new MoveTree(host, {
        onPick: (path) => this.pick(path),
        intro: false,  // the game's opening comment is in "About this game" already
        ravAction: { label: t("analyse.var.remove"), tip: t("analyse.var.removeTip"), show: (rav) => a.saved.some((v) => v.n === rav), onAction: (rav) => this.remove(rav) },
        mark: (path) => (/^\d+$/.test(path) ? labelMark(a.labelAt(+path)) : ""),
      });
      a.ml.root.before(this.mt.root);
      host.classList.add("an-treeon");
      this.tree = null;
    }
    const sig = a.main.map((_, i) => a.labelAt(i + 1) || "").join(",");
    if (tree !== this.tree) {
      const top = this.mt.root.scrollTop;
      this.tree = tree;
      this.sig = sig;
      this.mt.set(tree);
      this.mt.root.scrollTop = top;
    } else if (sig !== this.sig) {
      this.sig = sig;
      this.mt.refresh();
    }
    // the MoveList keeps only the line being explored, when it isn't in the tree; the view's picks index into this list
    a.varRows = a.varRows.filter((r) => r.current && !this.inTree());
    a.ml.set([], a.startPly);
    a.ml.variations(a.varRows);
    a.ml.root.hidden = !a.varRows.length;
    this.cursor();
  }

  // the MoveList again, the tree gone (or never there)
  off() {
    if (!this.mt) return;
    this.mt.destroy();
    this.mt = null;
    this.tree = null;
    this.host.classList.remove("an-treeon");
    this.a.ml.root.hidden = false;
  }

  // cursor(): the cursor moved: ink its node in the tree (nothing when the line it is in isn't there)
  cursor() {
    if (!this.mt) return;
    const a = this.a, path = this.pathNow();
    this.mt.current(path ?? "", false, path == null);
    // the exploring row inks its own move only when the tree doesn't have the one on show
    a.ml.current(0, path == null ? a.vi : 0, true);
  }

  // ── Analyse's cursor → a path ──

  // pathNow(): the tree path of the move on show, "" for the start; null when it isn't in the tree
  pathNow() {
    const a = this.a;
    if (!a.vi) return a.ply ? String(a.ply) : "";
    return this.find(a.vi);
  }

  // inTree(): is the whole variation in the tree (so it has no row of its own)? Never true with no variation.
  inTree() {
    const a = this.a;
    return !!a.vr && this.find(a.vr.moves.length) != null;
  }

  // find(n): the path of the n-th move of the variation, playing its moves from mainline ply `at` down the tree; null
  // when one of them isn't there. Siblings may play the same move (a hand-built tree needn't merge them): every way is
  // tried, a saved variation's own block first. Two saved variations that begin alike are one block in the tree (the
  // first one's rav on it), so the other is found inside it too.
  find(n) {
    const a = this.a, vr = a.vr;
    if (!vr || n < 1 || n > vr.moves.length) return null;
    const want = a.vrFrom != null ? a.saved[a.vrFrom]?.n : 0;
    const go = (path, i) => {
      if (i === n) return path;
      let kids = (childrenAt(this.tree, path) || []).filter((k) => k.node.uci === vr.moves[i].uci);
      if (i === 0 && want) kids = [...kids.filter((k) => k.node.rav === want), ...kids.filter((k) => k.node.rav !== want)];
      for (const k of kids) {
        const found = go(k.path, i + 1);
        if (found != null) return found;
      }
      return null;
    };
    return go(vr.at ? String(vr.at) : "", 0);
  }

  // ── a click in the tree → Analyse's cursor ──
  pick(path) {
    const a = this.a, line = lineTo(this.tree, path);
    if (!line?.length) return;
    const toks = path.split(".");
    const k = /^\d+$/.test(toks[0]) ? +toks[0] : 0;   // the mainline moves before the variation
    if (toks.length === 1 && k) return a.jump(k);
    const rest = line.slice(k), own = toks.slice(k ? 1 : 0);
    // a saved variation's own line: "vN" and then a run of its moves
    if (rest[0].rav > 0 && own.length <= 2 && /^v\d+$/.test(own[0]) && (own.length === 1 || /^\d+$/.test(own[1]))) {
      const i = a.saved.findIndex((v) => v.n === rest[0].rav);
      const v = a.saved[i];
      if (v && v.at === k && rest.every((m, j) => v.moves[j]?.uci === m.uci)) return a.jumpSaved(i, rest.length);
    }
    // anywhere else: an unsaved variation, the path flattened into one line, and the line goes on from the move picked
    // along its main continuation, so → has somewhere to go (as in a saved variation)
    const upto = rest.length;
    for (let n = rest[upto - 1]; n.children?.length; ) rest.push((n = n.children[0]));
    a.vr = { at: k, moves: rest.map((n) => ({ san: n.san, uci: n.uci, fen: n.fen, from: n.uci.slice(0, 2), to: n.uci.slice(2, 4), clock: null, comment: "", book: false, opening: null })) };
    a.vi = upto;
    a.ply = k;
    a.followSaved();
    a.renderMoves();
    a.draw();
  }

  // ── Remove on a top-level variation's block ──
  remove(rav) {
    const a = this.a, i = a.saved.findIndex((v) => v.n === rav);
    if (i < 0) return;
    // the cursor goes back to the game when it is inside the block being removed
    let inside = false;
    if (a.vi) {
      let first = null;
      walk(this.tree, (p, n) => {
        if (n.rav !== rav) return true;
        first = p;
        return false;
      });
      const here = this.pathNow();
      inside = first != null && here != null && (here === first || here.startsWith(first + "."));
    }
    return a.removeVariation(i, inside);
  }
}
