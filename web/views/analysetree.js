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
// The MoveList is still there, kept hidden: in tree mode analyse.js gives it no mainline, only the row of the line being
// explored (variationRows() leaves out what the tree has), so the view's calls into it stay as they are.
//
// TreeMoves knows Analyse only through the `io` it is given (as LiveEngine does), and never touches its fields:
//   tree()                   the payload's tree, or null when the game has none (or it is no game)
//   cursor()                 {ply, vr, vi, rav}: the mainline ply, the variation `vr = {at, moves}` with `vi` into it, and
//                            `rav`, the Variation.N of the saved variation the cursor is, else 0
//   saved()                  the game's saved variations [{n, at, moves}]
//   labels()                 each mainline move's label id ("" for none), for the marks
//   jump(k), jumpSaved(i, n) the cursor to mainline ply k; into the i-th saved variation at its move n
//   enterLine(at, nodes, vi) the cursor into the unsaved line `nodes` (tree nodes) leaving mainline ply `at`, at its vi-th
//   removeVariation(i, leave) as the move list's Remove
import { MoveTree, childrenAt, lineTo, walk } from "../analysis/movetree.js";
import { labelMark } from "../analysis/labels.js";
import { t } from "../i18n/i18n.js";

export class TreeMoves {
  // host: the box the MoveList is in (the tree goes in front of it); io: what is above
  constructor(host, io) {
    this.host = host;
    this.io = io;
    this.mt = null;     // the MoveTree, while the game has a tree
    this.tree = null;   // the payload's tree it shows
    this.labels = [];   // the mainline's labels the marks were made from
    this.sig = "";      // the labels as one text, to draw the tree again only when they change
  }

  get on() { return !!this.mt; }

  // sync(): show the tree if the game has one, else nothing (analyse.js then fills the MoveList)
  sync() {
    const tree = this.io.tree();
    if (!tree?.moves?.length && !tree?.comment) return this.off();
    if (!this.mt) {
      this.mt = new MoveTree(this.host, {
        onPick: (path) => this.pick(path),
        intro: false,  // the game's opening comment is in "About this game" already
        ravAction: { label: t("analyse.var.remove"), tip: t("analyse.var.removeTip"), show: (rav) => this.io.saved().some((v) => v.n === rav), onAction: (rav) => this.remove(rav) },
        mark: (path) => (/^\d+$/.test(path) ? labelMark(this.labels[+path - 1]) : ""),
      });
      this.host.prepend(this.mt.root);
      this.host.classList.add("an-treeon");
      this.tree = null;
    }
    this.labels = this.io.labels();
    const sig = this.labels.join(",");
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
  }

  // the tree gone (or never there)
  off() {
    if (!this.mt) return;
    this.mt.destroy();
    this.mt = null;
    this.tree = null;
    this.host.classList.remove("an-treeon");
  }

  // cursor(): the cursor moved: ink its node in the tree (nothing when the line it is in isn't there). True when the
  // tree has the move on show (else the exploring row inks it).
  cursor() {
    if (!this.mt) return false;
    const path = this.pathNow();
    this.mt.current(path ?? "", false, path == null);
    return path != null;
  }

  // ── Analyse's cursor → a path ──

  // pathNow(): the tree path of the move on show, "" for the start; null when it isn't in the tree
  pathNow() {
    const { ply, vr, vi, rav } = this.io.cursor();
    if (!vi) return ply ? String(ply) : "";
    return this.find(vr, vi, rav);
  }

  // inTree(vr): is the whole variation in the tree (so it has no row of its own)? Never true with no variation.
  inTree(vr) {
    return !!vr && this.find(vr, vr.moves.length, this.io.cursor().rav) != null;
  }

  // find(vr, n, rav): the path of the n-th move of the variation, playing its moves from mainline ply `at` down the tree;
  // null when one of them isn't there. Siblings may play the same move (a hand-built tree needn't merge them): every way
  // is tried, a saved variation's (`rav`) own block first. Two saved variations that begin alike are one block in the
  // tree (the first one's rav on it), so the other is found inside it too.
  find(vr, n, rav) {
    if (!vr || n < 1 || n > vr.moves.length) return null;
    const go = (path, i) => {
      if (i === n) return path;
      let kids = (childrenAt(this.tree, path) || []).filter((k) => k.node.uci === vr.moves[i].uci);
      if (i === 0 && rav) kids = [...kids.filter((k) => k.node.rav === rav), ...kids.filter((k) => k.node.rav !== rav)];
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
    const line = lineTo(this.tree, path);
    if (!line?.length) return;
    const toks = path.split(".");
    const k = /^\d+$/.test(toks[0]) ? +toks[0] : 0;   // the mainline moves before the variation
    if (toks.length === 1 && k) return this.io.jump(k);
    const rest = line.slice(k), own = toks.slice(k ? 1 : 0);
    // a saved variation's own line: "vN" and then a run of its moves
    if (rest[0].rav > 0 && own.length <= 2 && /^v\d+$/.test(own[0]) && (own.length === 1 || /^\d+$/.test(own[1]))) {
      const i = this.io.saved().findIndex((v) => v.n === rest[0].rav);
      const v = this.io.saved()[i];
      if (v && v.at === k && rest.every((m, j) => v.moves[j]?.uci === m.uci)) return this.io.jumpSaved(i, rest.length);
    }
    // anywhere else: an unsaved variation, the path flattened into one line, and the line goes on from the move picked
    // along its main continuation, so → has somewhere to go (as in a saved variation)
    const upto = rest.length;
    for (let n = rest[upto - 1]; n.children?.length; ) rest.push((n = n.children[0]));
    this.io.enterLine(k, rest, upto);
  }

  // ── Remove on a top-level variation's block ──
  remove(rav) {
    const i = this.io.saved().findIndex((v) => v.n === rav);
    if (i < 0) return;
    // the cursor goes back to the game when it is inside the block being removed
    let inside = false;
    if (this.io.cursor().vi) {
      let first = null;
      walk(this.tree, (p, n) => {
        if (n.rav !== rav) return true;
        first = p;
        return false;
      });
      const here = this.pathNow();
      inside = first != null && here != null && (here === first || here.startsWith(first + "."));
    }
    return this.io.removeVariation(i, inside);
  }
}
