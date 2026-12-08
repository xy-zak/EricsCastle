// The Study reader (#/study/<id>/<chapter>[/<path>]): one chapter of a study, move by move. It is study.js's own helper.
// Like Analyse, the board (with the eval bar, when the engine is on) is on the left and a side column on the right: the
// header (back to the study, the chapter's name, Chapter n of m, previous and next, a picker), the chapter's tree of moves
// (analysis/movetree.js: comments, variations, glyphs) in a box of its own, and under it two tools in tabs, Engine
// (liveengine.js, off until switched on, remembered under its own key), Tablebase and Wikibooks (studywiki.js).
//
// Where the reader stands is a path (the Go tree's, movetree.js's helpers): the board shows that node's position with its
// move marked and its shapes drawn (green, red, yellow and blue arrows and squares), the address follows it (a reload
// comes back to the same move), and the study keeps it (PUT /api/studies/<id>/place, debounced, and when leaving) so the
// study's page can Continue reading. A chapter counts as read once the reader has moved in it.
//
// A move made on the board goes to the child of the current node that it is, if there is one (a side line too);
// otherwise it starts an explored line: a short strip under the tree, not saved, that Back to the study (or Esc) leaves
// for the node it started from. The engine and the tablebase follow the board, the explored line's positions included.
// The tablebase is asked (≤ 7 pieces, no castling) only when its tab is shown and the position has stood still for a
// moment; answers are kept per position while the reader is open. The Wikibooks pane works the same way: it asks
// (GET /api/wikibooks) only while its tab is shown, and says what Wikibooks' Chess Opening Theory has on the position,
// with the attribution and licence, or that it has no page; its moves play on the board like the tablebase's.
//
// The fair-play lock: while a Lichess game is in progress the reader shows the lock's sentence instead of the chapter,
// with a link to the game; when it lifts the chapter loads again where it was.
//
// Eric's notes (step 6). A note belongs to a node by the position the node's move is played from and the move (the
// chapter route's `notes`: key, uci, text; `startKey` and each node's `key` give the keys), not by its path, so a
// transposition shows it twice. The tree shows each one marked as his (MoveTree's notes option) and a box under the
// tree holds the note of the node on show: an "Add a note" button when it has none, else a text area with the note. It
// is saved as he types (PUT /api/studies/<id>/notes, NOTE_AFTER ms after the last key, one request at a time), says
// "Saved" quietly, and says so when it can't; moving to another node, leaving the chapter or closing the page sends
// what is pending first, so nothing typed is lost. A save that fails after the reader moved on (its box is gone) is not
// lost either: it goes to `pending` (below), which outlives the reader, and is sent again with the next save, the next
// flush, on arriving at a chapter, on leaving, and by a timer; a toast says so with the server's sentence, and the
// note stays shown in the tree (it is still going to be saved, and the toast said it isn't yet). A refusal that no
// retry can fix (a 4xx) is said and the tree goes back to what the server has. In an explored line there is no node to attach a note to: the box is
// hidden. An empty text removes the note.
//
// The keys are Analyse's small set, for this view only: ← →, Home End, f, and Esc to leave an explored line. They
// stay out of a text area (ui.js's key() leaves typing alone), and Esc there gives the focus back.
import { S, app, fairLocked, fairSentence, fairGame } from "../state.js";
import { api, el, esc, dropdown, key, withKey, stored, toast } from "../ui.js";
import { Chess } from "../vendor/chess.js";
import { Board } from "../board/board.js";
import { MoveTree, at, walk, prevPath, nextPath, childrenAt } from "../analysis/movetree.js";
import { numbered } from "../analysis/enginepanel.js";
import { LiveEngine } from "../liveengine.js";
import { checkSquare, pinned, replayLine } from "../position.js";
import { t, th, has, num } from "../i18n/i18n.js";
import { boardKeysBack } from "./playkit.js";
import { studyTitle, chapterName } from "./studykit.js";
import { wikiPane } from "./studywiki.js";

const TAB = "ericscastle.study.tab";            // the tool on show, remembered by this browser
const ENGINE_ON = "ericscastle.study.engine";   // the engine on or off, remembered apart from Analyse's
const PLACE_AFTER = 1500;                       // ms the reader stands still before its place is saved
const TB_AFTER = 300;                           // ms a position stays put before the tablebase (or Wikibooks) is asked about it
const NOTE_AFTER = 800;                         // ms after the last key before a note is saved
const NOTE_MAX = 20000;                         // characters in a note (the server's limit)
const MAX_PIECES = 7;
// Lichess's shape colours as the board names its own (board.css: .c-<name>); red is the board's "del" red, and yellow
// its one yellow (the pin's)
const SHAPE = { green: "green", red: "del", yellow: "yellow", blue: "blue" };

const enc = encodeURIComponent;

let view = null;  // the reader on screen, for the keys (registered once, at the end)

// ── notes that couldn't be saved after their box was gone ──
// pending: "<study>|<chapter>|<note id>" → { study, chapter, id, text, what, seq, tries, told, busy }: the newest text
// of each note whose save failed with nobody looking at its box. Module-level, so it outlives the reader (moving to
// another chapter makes a new one). noteQ keeps every note save, a new one or a retry, one at a time and in order;
// latest says which save of a note is the newest, so an older one failing late never brings its text back.
const pending = new Map();
const latest = new Map();
let noteQ = Promise.resolve();
let noteSeq = 0;
let retryT = 0;
const RETRY_AFTER = 5000, RETRY_MAX = 60000;  // ms: the first retry, and the longest wait between two

const pendKey = (e) => `${e.study}|${e.chapter}|${e.id}`;
const noteUrl = (e) => `/api/studies/${enc(e.study)}/notes`;
const noteBody = (e) => { const [key, uci] = e.id.split("|"); return { chapter: e.chapter, key, uci, text: e.text }; };
// a failure another try can cure: no answer, a busy or failing server; a 400 or 404 is a no
const retryable = (err) => !err?.status || err.status >= 500 || err.status === 408 || err.status === 429;

// the reader on screen, if it is on this note's chapter
const showing = (e) => (view && view.id === e.study && view.n === e.chapter ? view : null);

// a save that failed with its box gone
function noteFailed(e, err) {
  const pk = pendKey(e);
  if (latest.get(pk) !== e.seq) return;  // a newer text of this note has been sent since: this one no longer matters
  const why = err?.message || "";
  if (retryable(err)) {
    pending.set(pk, e);
    if (!e.told) {
      e.told = true;
      toast(t("study.rd.note.kept", { what: e.what, why }));
    }
    scheduleRetry();
    return;
  }
  noteRefused(e, why);
}
// the server won't take the note, whatever is tried: said, and the tree goes back to what the server has
function noteRefused(e, why) {
  pending.delete(pendKey(e));
  toast(t("study.rd.note.lost", { what: e.what, why }));
  showing(e)?.unshow(e.id, e.text.replace(/\s+$/, ""));
}
// the server has it: a note that was waiting says so, and the box of it on screen stops saying it failed
function noteConfirmed(e) {
  if (e.told) toast(t("study.rd.note.savedLater", { what: e.what }));
  const r = showing(e);
  if (!r) return;
  r.noteKnown(e.id, e.text.replace(/\s+$/, ""));
  if (r.nb?.id === e.id && !r.nb.dirty) {
    r.nb.failed = null;
    r.noteSay(true);
  }
}
function scheduleRetry() {
  if (retryT || !pending.size) return;
  const tries = Math.max(...[...pending.values()].map((e) => e.tries));
  retryT = setTimeout(() => { retryT = 0; retryPending(); }, Math.min(RETRY_AFTER * 2 ** tries, RETRY_MAX));
}
// retryPending(): every note that is waiting is sent again (once each at a time). keepalive is the page closing: the
// requests are sent to outlive it and nothing is waited for.
function retryPending({ keepalive = false } = {}) {
  clearTimeout(retryT);
  retryT = 0;
  for (const [pk, e] of [...pending]) {
    if (keepalive) {
      try {
        fetch(noteUrl(e), { method: "PUT", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(noteBody(e)) }).catch(() => {});
      } catch { /* it stays as it was */ }
      continue;
    }
    if (e.busy) continue;
    e.busy = true;
    e.tries++;
    const send = () => api(noteUrl(e), { method: "PUT", body: noteBody(e) });
    noteQ = noteQ.then(send, send).then(() => {
      e.busy = false;
      if (pending.get(pk) !== e) return;  // a newer text took its place
      pending.delete(pk);
      noteConfirmed(e);
    }, (err) => {
      e.busy = false;
      if (pending.get(pk) !== e) return;
      if (!retryable(err)) noteRefused(e, err?.message || "");
    });
  }
  if (!keepalive) noteQ = noteQ.then(scheduleRetry);
}

// renderReader(root, id, chapter, path): draws the reader into the view and returns its cleanup. chapter is a number;
// path is the address's, "" for the chapter's start.
export function renderReader(root, id, chapter, path = "") {
  const r = new Reader(root, id, chapter, path);
  view = r;
  return () => {
    r.destroy();
    if (view === r) view = null;
  };
}

class Reader {
  constructor(root, id, n, path) {
    this.root = root;
    this.id = id;
    this.n = n;
    this.want = path;     // the path the address named; one that isn't in the chapter is the start
    this.dead = false;
    this.ac = new AbortController();
    this.seq = 0;
    this.mode = "";       // "" loading | "ready" | "lock" | "error"
    this.study = null;    // GET /api/studies/<id>
    this.ch = null;       // the chapter (GET …/chapters/<n>)
    this.path = "";       // the node on show ("" the start)
    this.explore = null;  // an explored line: { from: the node it left, moves: [{ san, uci, fen, from, to }], i: moves shown }
    this.resume = null;   // what the reader was showing when the lock came, for when it lifts
    this.dirty = false;   // the place has changed since it was last saved
    this.placeT = 0;
    this.tbT = 0;
    this.tbSeq = 0;
    this.tbMemo = new Map();  // FEN → the tablebase's answer, for this view's life
    this.wbT = 0;
    this.wbMemo = new Map();  // the position's key → Wikibooks' answer, for this view's life
    this.notes = new Map();   // "<key>|<uci>" → Eric's note, for the chapter on show
    this.nk = new Map();      // path → the "<key>|<uci>" of the node's note ("" the start's)
    this.base = new Map();    // "<key>|<uci>" → the note as the server has it, for the chapter on show
    this.nb = null;           // the note box's state: { id, what, text, open, dirty, timer, failed }
    this.onFair = () => this.fairChanged();
    document.addEventListener("fairplay", this.onFair);
    this.onHide = () => this.leaving();
    addEventListener("pagehide", this.onHide);
    root.replaceChildren(el("p", "pad faint rd-wait", t("study.rd.loading")));
    this.load();
  }

  // ── arriving ──
  async load() {
    const n = ++this.seq;
    this.mode = "";
    if (fairLocked()) return this.lock(fairSentence());
    const base = "/api/studies/" + enc(this.id), signal = this.ac.signal;
    let study, ch;
    try {
      study = await api(base, { signal });
    } catch (err) {
      if (signal.aborted || n !== this.seq) return;
      return this.fail(err.status === 404 ? t("study.page.missing") : err.message, "shelf");
    }
    try {
      ch = await api(`${base}/chapters/${this.n}`, { signal });
    } catch (err) {
      if (signal.aborted || n !== this.seq) return;
      if (err.status === 403) return this.lock(err.message);  // the lock, before this window knew of it
      return this.fail(err.status === 404 ? t("study.rd.noChapter", { n: this.n }) : err.message, "study");
    }
    if (signal.aborted || n !== this.seq) return;
    if (fairLocked()) return this.lock(fairSentence());  // a game began while the chapter was on its way
    study.chapters = Array.isArray(study.chapters) ? study.chapters : [];
    this.study = study;
    this.ch = ch;
    this.indexNotes();
    retryPending();  // arriving is a good time to send what couldn't be sent
    const r = this.resume;
    this.resume = null;
    const p = r ? r.path : this.want;
    this.path = at(ch, p) === undefined ? "" : p;
    this.explore = r?.explore && at(ch, r.explore.from) !== undefined ? r.explore : null;
    this.build();
  }

  // a message with a way out: back to the study's page, or to the shelf
  fail(text, where) {
    this.teardown();
    this.mode = "error";
    const box = el("section", "page rd-msg");
    const back = el("a", "bk", t(where === "shelf" ? "study.page.back" : "study.rd.toStudy"));
    back.href = where === "shelf" ? "#/study" : "#/study/" + enc(this.id);
    back.dataset.back = "";
    const row = el("p", "row");
    row.appendChild(back);
    box.append(el("p", "empty-big", text), row);
    this.root.replaceChildren(box);
  }

  // the lock: the sentence and, when the game is known, a link to it; the chapter is not drawn at all
  lock(text) {
    if (this.mode === "ready") this.teardown();
    this.mode = "lock";
    const box = el("section", "page rd-msg rd-lock");
    box.dataset.lock = "";
    const back = el("a", "bk", t("study.rd.toStudy"));
    back.href = "#/study/" + enc(this.id);
    back.dataset.back = "";
    const row = el("p", "row");
    row.appendChild(back);
    const g = fairGame();
    if (g?.url) {
      const a = el("a", "bk", t("app.fair.open"));
      a.href = g.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.dataset.game = "";
      row.appendChild(a);
    }
    box.append(el("p", "empty-big", text || fairSentence()), row);
    this.root.replaceChildren(box);
  }
  fairChanged() {
    if (this.dead) return;
    if (fairLocked()) this.lock(fairSentence());
    else if (this.mode === "lock") this.load();
  }

  $(sel) { return this.root.querySelector(sel); }

  // ── the page ──
  build() {
    const s = this.study, ch = this.ch, id = this.id, count = s.chapters.length;
    const orientation = ch.orientation === "black" ? "black" : "white";
    document.title = `${chapterName({ number: ch.number, name: ch.name })} · ${studyTitle(s)} · Eric's Castle`;
    this.root.innerHTML = `
      <section class="rd">
        <div class="rd-left">
          <div class="rd-col">
            <div class="rd-bwrap"><div class="rd-eval" data-evalbar hidden data-tip="${esc(t("study.rd.evalTip"))}"></div><div class="rd-board" data-board></div></div>
            <p class="row rd-ctl">
              <button class="bk" type="button" data-go="first" data-tip="${esc(withKey(t("study.rd.first"), "Home"))}" aria-label="${esc(t("study.rd.first"))}">⇤</button>
              <button class="bk" type="button" data-go="prev" data-tip="${esc(withKey(t("study.rd.prev"), "ArrowLeft"))}" aria-label="${esc(t("study.rd.prev"))}">←</button>
              <button class="bk" type="button" data-go="next" data-tip="${esc(withKey(t("study.rd.next"), "ArrowRight"))}" aria-label="${esc(t("study.rd.next"))}">→</button>
              <button class="bk" type="button" data-go="last" data-tip="${esc(withKey(t("study.rd.last"), "End"))}" aria-label="${esc(t("study.rd.last"))}">⇥</button>
              <button class="bk" type="button" data-go="flip" data-tip="${esc(withKey(t("study.rd.flipTip"), "f"))}">${th("study.rd.flip")}</button>
              <button class="bk" type="button" data-go="analyse" data-tip="${esc(t("study.rd.analyseTip"))}">${th("study.rd.analyse")}</button>
            </p>
          </div>
        </div>
        <div class="rd-side">
          <header class="rd-head">
            <p class="rd-crumb"><a class="rd-back" href="#/study/${enc(id)}" data-back data-tip="${esc(t("study.rd.toStudy"))}"><span aria-hidden="true">← </span>${esc(studyTitle(s))}</a></p>
            <h1 class="rd-h" data-title>${esc(chapterName({ number: ch.number, name: ch.name }))}</h1>
            <div class="rd-nav">
              <span class="rd-of faint" data-of>${th("study.rd.of", { n: ch.number, m: count })}</span>
              <button class="bk" type="button" data-go="prevch" data-tip="${esc(t("study.rd.prevCh"))}" ${ch.number > 1 ? "" : "disabled"}>${th("study.rd.prevChShort")}</button>
              <button class="bk" type="button" data-go="nextch" data-tip="${esc(t("study.rd.nextCh"))}" ${ch.number < count ? "" : "disabled"}>${th("study.rd.nextChShort")}</button>
              <span data-pick></span>
            </div>
          </header>
          <div class="rd-tree" data-tree></div>
          <div class="rd-note" data-notebox hidden></div>
          <p class="rd-line" data-line hidden></p>
          <div class="rd-tools">
            <div class="rd-tabs" role="tablist" aria-label="${esc(t("study.rd.tools"))}">
              <button class="rd-tab" type="button" role="tab" aria-selected="false" aria-controls="rd-engine" id="rd-tab-engine" data-tab="engine" data-tip="${esc(t("study.rd.tab.engineTip"))}">${th("study.rd.tab.engine")}</button>
              <button class="rd-tab" type="button" role="tab" aria-selected="false" aria-controls="rd-tb" id="rd-tab-tablebase" data-tab="tablebase" data-tip="${esc(t("study.rd.tab.tablebaseTip"))}">${th("study.rd.tab.tablebase")}</button>
              <button class="rd-tab" type="button" role="tab" aria-selected="false" aria-controls="rd-wb" id="rd-tab-wikibooks" data-tab="wikibooks" data-tip="${esc(t("study.rd.tab.wikibooksTip"))}">${th("study.rd.tab.wikibooks")}</button>
            </div>
          </div>
          <div class="rd-engine" id="rd-engine" role="tabpanel" aria-labelledby="rd-tab-engine" data-engine>
            <label class="check rd-eng-on" data-tip="${esc(t("analyse.eng.toggle"))}"><input type="checkbox" data-eng-toggle> <span data-eng-name>Stockfish</span></label>
            <div data-ep></div>
          </div>
          <div class="rd-tb" id="rd-tb" role="tabpanel" aria-labelledby="rd-tab-tablebase" data-tb hidden></div>
          <div class="rd-wb" id="rd-wb" role="tabpanel" aria-labelledby="rd-tab-wikibooks" data-wb hidden></div>
        </div>
      </section>`;
    this.mode = "ready";
    // the chapter picker
    const opts = s.chapters.map((c) => ({ value: String(c.number), text: `${c.number}. ${chapterName(c)}` }));
    const pick = dropdown(opts, String(ch.number), { name: t("study.rd.pick"), cls: "rd-pick" });
    pick.dataset.pick = "";
    pick.addEventListener("change", () => app.go("study", id, pick.value));
    this.$("[data-pick]").replaceWith(pick);

    this.boardHost = this.$("[data-board]");
    this.b = new Board(this.boardHost, {
      orientation,
      coords: S.settings?.coords ?? true,
      legalDots: S.settings?.legalDots ?? true,
      interactive: true,
      movable: null,
      dests: (sq) => (this.pos ? this.pos.moves({ square: sq, verbose: true }).map((m) => m.to) : []),
      pinned: (sq) => !!this.pos && pinned(this.pos, sq),
      onMove: (from, to, promotion) => this.played(from, to, promotion),
      promote: S.settings?.autoQueen ? () => "q" : undefined,
    });
    this.b.root.dataset.orientation = orientation;  // the board names its side only once flipped; the page (and its tests) want it from the start
    this.mountTree();
    this.live = new LiveEngine(
      { bar: this.$("[data-evalbar]"), panel: this.$("[data-ep]"), toggle: this.$("[data-eng-toggle]"), name: this.$("[data-eng-name]") },
      { fen: () => this.fen, previewing: () => false, endPreview: () => {}, arrows: (o) => this.drawArrows(o), showTab: () => this.tab("engine") },
      { orientation, key: ENGINE_ON, onPreview: (i, ply, line) => this.preview(line, ply) });
    // the eval bar is there while the engine is on
    const bar = this.$("[data-evalbar]"), box = this.$("[data-eng-toggle]");
    bar.hidden = !this.live.on;
    this.onToggle = () => { bar.hidden = !box.checked; };
    box.addEventListener("change", this.onToggle);
    this.bind();
    this.tab(stored.text(TAB, "engine"), false);
    this.live.begin();
    this.draw(false);
  }

  // the tree of moves; a chapter with no moves has its note and a line saying so instead
  mountTree() {
    const host = this.$("[data-tree]"), ch = this.ch;
    this.tree = null;
    this.bare = null;
    if (ch.moves?.length) {
      this.tree = new MoveTree(host, {
        onPick: (path) => this.goto(path),
        notes: { label: t("study.rd.note.label"), for: (path) => this.notes.get(this.nk.get(path)) || "" },
      });
      this.tree.set(ch);
      return;
    }
    this.bare = el("div", "movetree rd-bare");
    host.appendChild(this.bare);
    this.drawBare();
  }
  drawBare() {
    const bare = this.bare, ch = this.ch;
    bare.replaceChildren();
    for (const para of String(ch.comment || "").split(/\n\s*\n/)) {
      if (para.trim()) bare.appendChild(el("p", "mt-c mt-intro", para.trim().replace(/\s*\n\s*/g, " ")));
    }
    const mine = this.notes.get(this.nk.get(""));
    if (mine) {
      const box = el("div", "mt-note");
      box.setAttribute("role", "note");
      box.append(el("p", "mt-nl", t("study.rd.note.label")));
      for (const para of mine.split(/\n\s*\n/)) {
        if (para.trim()) box.appendChild(el("p", "mt-nt", para.trim().replace(/\s*\n\s*/g, " ")));
      }
      bare.appendChild(box);
    }
    bare.appendChild(el("p", "faint rd-nomoves", t("study.rd.noMoves")));
  }

  // ── where the reader stands ──
  get node() { return at(this.ch, this.explore ? this.explore.from : this.path); }
  fenAt(path) {
    const n = at(this.ch, path);
    return n ? n.fen : this.ch.start;
  }
  // the position on the board: the explored line's, else the node's
  get fen() {
    const e = this.explore;
    return e && e.i > 0 ? e.moves[e.i - 1].fen : this.fenAt(e ? e.from : this.path);
  }

  // draw(): the board and everything around it, for where the reader stands
  draw(animate = true) {
    if (this.dead || !this.b) return;
    const fen = this.fen, e = this.explore;
    try {
      this.pos = new Chess(fen);
    } catch {
      this.pos = null;  // a position chess.js won't take: shown, but nothing can be played from it
    }
    let last = null;
    if (e && e.i > 0) last = [e.moves[e.i - 1].from, e.moves[e.i - 1].to];
    else if (this.node) last = [this.node.uci.slice(0, 2), this.node.uci.slice(2, 4)];
    this.b.set(fen, { lastMove: last, check: this.pos ? checkSquare(this.pos) : null, animate });
    this.b.setOptions({ movable: this.pos ? (this.pos.turn() === "w" ? "white" : "black") : null });
    this.drawArrows();
    this.tree?.current(e ? e.from : this.path);
    this.strip();
    this.syncNote();
    this.buttons();
    this.address();
    this.live.here();
    this.tbShow();
    this.wbShow();
  }

  // the node's shapes as marks and arrows (the explored line's moves have none), then the engine's arrows
  shapes() {
    const e = this.explore;
    if (e && e.i > 0) return [];
    const n = this.node;
    return (n ? n.shapes : this.ch.shapes) || [];
  }
  drawArrows({ engine = true } = {}) {
    if (!this.b) return;
    const sh = this.shapes();
    const list = sh.filter((s) => s.to).map((s) => ({ from: s.from, to: s.to, colour: SHAPE[s.colour] || "green" }));
    if (engine && this.live) list.push(...this.live.arrows(this.fen));
    this.b.arrows(list);
    this.b.marks(sh.filter((s) => !s.to).map((s) => ({ square: s.from, colour: SHAPE[s.colour] || "green" })));
  }

  // the address follows the node (not the explored line): a reload comes back to the same move
  address() {
    if (this.dead) return;
    const args = [this.id, String(this.n)];
    if (this.path) args.push(this.path);
    app.setArgs(args, { replace: true });
  }

  buttons() {
    const e = this.explore, c = this.ch;
    const set = (go, off) => { const b = this.$(`[data-go="${go}"]`); if (b) b.disabled = off; };
    const atStart = e ? e.i === 0 : !this.path;
    const atEnd = e ? e.i === e.moves.length : nextPath(c, this.path) == null;
    set("first", atStart);
    set("prev", atStart);
    set("next", atEnd);
    set("last", atEnd);
  }

  // ── stepping ──
  goto(path) {
    if (this.dead || at(this.ch, path) === undefined) return;
    this.explore = null;
    const moved = path !== this.path;
    this.path = path;
    if (moved) this.moved();
    this.draw();
  }
  prev() {
    const e = this.explore;
    if (e) {
      if (e.i > 0) { e.i--; this.draw(); }
      return;
    }
    const p = prevPath(this.ch, this.path);
    if (p != null) this.goto(p);
  }
  next() {
    const e = this.explore;
    if (e) {
      if (e.i < e.moves.length) { e.i++; this.draw(); }
      return;
    }
    const p = nextPath(this.ch, this.path);
    if (p != null) this.goto(p);
  }
  // the start of the chapter, or of the explored line
  first() {
    const e = this.explore;
    if (e) {
      if (e.i > 0) { e.i = 0; this.draw(); }
      return;
    }
    if (this.path) this.goto("");
  }
  // the end of the line the reader is in: its last move
  last() {
    const e = this.explore;
    if (e) {
      if (e.i < e.moves.length) { e.i = e.moves.length; this.draw(); }
      return;
    }
    let p = this.path;
    for (let q = nextPath(this.ch, p); q != null; q = nextPath(this.ch, p)) p = q;
    if (p !== this.path) this.goto(p);
  }
  flip() {
    this.b.flip();
    this.live.bar.orient(this.b.orientation);
  }
  analyse() {
    app.go("analyse", "fen", this.fen);
  }
  backToStudy() {
    const e = this.explore;
    if (!e) return;
    this.explore = null;
    this.draw();
  }

  // ── playing moves: a child of the node (a side line too) is a step in the study; any other move is an explored line ──
  played(from, to, promotion) {
    if (!this.pos) return false;
    let mv;
    try {
      mv = this.pos.move({ from, to, promotion });
    } catch {
      return false;  // not legal: the board puts the piece back
    }
    this.add({ san: mv.san, uci: from + to + (mv.promotion || ""), fen: this.pos.fen(), from, to });
    this.draw();
  }
  // add(m): the move is a child of the node on show (then the study steps there), else it goes on the explored line
  add(m) {
    const e = this.explore;
    if (!e || e.i === 0) {
      const from = e ? e.from : this.path, kid = childrenAt(this.ch, from)?.find((c) => c.node.uci === m.uci);
      if (kid) {
        this.explore = null;
        if (kid.path !== this.path) { this.path = kid.path; this.moved(); }
        return;
      }
    }
    const x = this.explore || (this.explore = { from: this.path, moves: [], i: 0 });
    if (x.moves[x.i]?.uci === m.uci) x.i++;
    else {
      x.moves = [...x.moves.slice(0, x.i), m];
      x.i = x.moves.length;
    }
  }
  // playUcis(list): moves from the position on show, as far as they are legal, drawn once (a tablebase move, an engine
  // line up to the move clicked)
  playUcis(ucis) {
    if (!this.pos) return;
    const moves = replayLine(new Chess(this.fen), ucis);
    if (!moves.length) return;
    for (const m of moves) this.add(m);
    this.draw();
  }
  // a move of one of the engine's lines: the line up to it, from the position the lines are about
  preview(line, ply) {
    if (!this.live || this.live.at !== this.fen) return;
    this.playUcis(line.uci.slice(0, ply));
  }

  // ── the explored line's strip: "Your line: 12. Nf3 Nc6 …" and Back to the study ──
  strip() {
    const box = this.$("[data-line]"), e = this.explore;
    box.hidden = !e;
    if (!e) {
      box.replaceChildren();
      return;
    }
    const sans = e.moves.map((m) => m.san), parts = numbered(this.fenAt(e.from), sans);
    const kids = [el("span", "rd-line-l", t("study.rd.line"))];
    const mv = el("span", "rd-line-mv");
    parts.forEach((p, k) => {
      if (p.no) mv.append(el("span", "rd-ln", p.no), " ");
      const b = el("button", "rd-lm" + (k + 1 === e.i ? " cur" : ""), p.san);
      b.type = "button";
      b.dataset.ei = String(k + 1);
      if (k + 1 === e.i) b.setAttribute("aria-current", "true");
      mv.append(b, " ");
    });
    if (!parts.length) mv.append(el("span", "faint", t("study.rd.lineEmpty")));
    kids.push(mv);
    const back = el("button", "bk", t("study.rd.backToStudy"));
    back.type = "button";
    back.dataset.go = "back";
    back.dataset.tip = withKey(t("study.rd.backToStudyTip"), "Escape");
    kids.push(back);
    box.replaceChildren(...kids);
  }

  // ── Eric's notes ──
  // indexNotes(): the chapter's notes by "<key>|<uci>", and each node's own id (the position its move is played from, and
  // the move; the start has the start's key and no move)
  indexNotes() {
    const ch = this.ch;
    this.notes = new Map((Array.isArray(ch.notes) ? ch.notes : []).map((n) => [`${n.key}|${n.uci}`, n.text]));
    this.base = new Map(this.notes);
    this.nk = new Map([["", `${ch.startKey}|`]]);
    walk(ch, (path, n, parent) => this.nk.set(path, `${parent ? parent.key : ch.startKey}|${n.uci}`));
    for (const e of pending.values()) {  // notes still on their way are the newest word, whatever the server has
      if (e.study !== this.id || e.chapter !== this.n) continue;
      const kept = e.text.replace(/\s+$/, "");
      if (kept) this.notes.set(e.id, kept);
      else this.notes.delete(e.id);
    }
  }
  // noteKnown(id, text): the server has this text for the note now
  noteKnown(id, text) {
    if (text) this.base.set(id, text);
    else this.base.delete(id);
  }
  // unshow(id, text): the server refused this text, so if the tree still shows it, it shows what the server has again
  unshow(id, text) {
    if (this.dead || (this.notes.get(id) || "") !== text) return;
    const b = this.base.get(id);
    if (b) this.notes.set(id, b);
    else this.notes.delete(id);
    if (this.tree) this.tree.refresh();
    else if (this.bare) this.drawBare();
  }
  // the words the note box is headed by: the node it is on
  noteTitle() {
    const n = at(this.ch, this.path);
    return n ? t("study.rd.note.on", { move: `${n.n}${n.black ? "…" : "."} ${n.san}` }) : t("study.rd.note.onStart");
  }
  // syncNote(): the box for the node on show. The same note (a transposition) keeps the box and what is being typed;
  // another node sends what is pending first and starts afresh; an explored line has none.
  syncNote() {
    const host = this.$("[data-notebox]");
    if (!host) return;
    const id = this.explore ? null : this.nk.get(this.path) ?? null;
    if (this.nb && this.nb.id === id) {
      host.hidden = false;
      return;
    }
    this.flushNote();
    this.nb = null;
    host.replaceChildren();
    host.hidden = id === null;
    if (id === null) return;
    const text = this.notes.get(id) || "";
    this.nb = { id, what: this.noteTitle(), text, open: text !== "", dirty: false, timer: 0, failed: null };
    this.noteDraw();
  }
  noteDraw() {
    const host = this.$("[data-notebox]"), nb = this.nb;
    if (!host || !nb) return;
    if (!nb.open) {
      host.innerHTML = `<button class="bk rd-note-add" type="button" data-note-add data-tip="${esc(t("study.rd.note.addTip"))}">${th("study.rd.note.add")}</button>`;
      return;
    }
    host.innerHTML = `<label class="rd-note-l" for="rd-note-t">${esc(this.noteTitle())}</label>
      <textarea id="rd-note-t" class="rd-note-t" data-note-text rows="4" maxlength="${NOTE_MAX}" spellcheck="true" placeholder="${esc(t("study.rd.note.placeholder"))}"></textarea>
      <p class="rd-note-s faint" data-note-state role="status" aria-live="polite"></p>`;
    this.$("[data-note-text]").value = nb.text;
    this.noteSay();
  }
  // the quiet line under the text: nothing while typing, "Saved" once it is, a sentence when it couldn't be
  noteSay(saved = false) {
    const line = this.$("[data-note-state]"), nb = this.nb;
    if (!line || !nb) return;
    const failed = !!nb.failed;
    line.textContent = failed ? t("study.rd.note.failed", { why: nb.failed.message || "" }) : saved ? t("study.rd.note.saved") : "";
    line.classList.toggle("is-bad", failed);
    line.setAttribute("role", failed ? "alert" : "status");
  }
  noteAdd() {
    const nb = this.nb;
    if (!nb || nb.open) return;
    nb.open = true;
    this.noteDraw();
    this.$("[data-note-text]")?.focus();
  }
  noteTyped(value) {
    const nb = this.nb;
    if (!nb) return;
    nb.text = value;
    nb.dirty = true;
    nb.failed = null;
    this.noteSay();
    clearTimeout(nb.timer);
    nb.timer = setTimeout(() => this.noteSave(nb), NOTE_AFTER);
  }
  // noteSave(nb): send nb's text if it changed since it was last sent; the tree shows it at once. nb is the box the text
  // was typed in, which may no longer be the one on show (the reader moved on): its own id says where the note goes.
  // If the send fails while the box is on show, the box says so and the text is sent again with the next key or when
  // the reader moves on; if the box is gone by then, the note goes to `pending` (noteFailed).
  noteSave(nb, { keepalive = false } = {}) {
    clearTimeout(nb.timer);
    if (!nb.dirty || !this.ch) return;
    nb.dirty = false;
    const text = nb.text;
    const e = { study: this.id, chapter: this.n, id: nb.id, text, what: nb.what, seq: ++noteSeq, tries: 0, told: false, busy: false };
    const pk = pendKey(e);
    latest.set(pk, e.seq);
    pending.delete(pk);  // this text is newer than any that is waiting
    const kept = text.replace(/\s+$/, "");
    if ((this.notes.get(nb.id) || "") !== kept) {
      if (kept) this.notes.set(nb.id, kept);
      else this.notes.delete(nb.id);
      if (this.tree) this.tree.refresh();
      else if (this.bare) this.drawBare();
    }
    if (keepalive) {  // the page is closing
      try {
        fetch(noteUrl(e), { method: "PUT", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(noteBody(e)) }).catch(() => {});
      } catch { /* the note is as it was last saved */ }
      return;
    }
    const send = () => api(noteUrl(e), { method: "PUT", body: noteBody(e) });
    noteQ = noteQ.then(send, send).then(() => {
      nb.failed = null;
      this.noteKnown(nb.id, kept);
      if (this.nb === nb && !nb.dirty) this.noteSay(true);
      retryPending();  // the server answers: whatever else is waiting may go now
    }, (err) => {
      if (this.nb === nb) {
        nb.failed = err || { message: "" };
        nb.dirty = true;  // sent again with the next key, or when the reader moves on
        this.noteSay();
      } else {
        noteFailed(e, err);
      }
    });
  }
  // flushNote(): whatever is pending goes now
  flushNote(opts) {
    if (this.nb?.dirty) this.noteSave(this.nb, opts);
  }

  // ── the place: saved when the reader has moved and stood still for a moment, and when it leaves ──
  moved() {
    this.dirty = true;
    clearTimeout(this.placeT);
    this.placeT = setTimeout(() => this.savePlace(), PLACE_AFTER);
  }
  savePlace() {
    clearTimeout(this.placeT);
    if (!this.dirty || !this.ch) return;
    this.dirty = false;
    // not tied to the view's abort: leaving is exactly when this is sent
    api(`/api/studies/${enc(this.id)}/place`, { method: "PUT", body: { chapter: this.n, path: this.path } }).catch(() => {});
  }
  // the page is closing or reloading: a request that survives it
  leaving() {
    this.flushNote({ keepalive: true });
    retryPending({ keepalive: true });
    clearTimeout(this.placeT);
    if (!this.dirty || !this.ch) return;
    this.dirty = false;
    try {
      fetch(`/api/studies/${enc(this.id)}/place`, { method: "PUT", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chapter: this.n, path: this.path }) }).catch(() => {});
    } catch { /* the place is as it was last saved */ }
  }

  // ── the tools: Engine | Tablebase | Wikibooks (remembered) ──
  tab(name, save = true) {
    if (name !== "tablebase" && name !== "wikibooks") name = "engine";
    for (const b of this.root.querySelectorAll("[data-tab]")) b.setAttribute("aria-selected", String(b.dataset.tab === name));
    this.$("[data-engine]").hidden = name !== "engine";
    this.$("[data-tb]").hidden = name !== "tablebase";
    this.$("[data-wb]").hidden = name !== "wikibooks";
    this.tabName = name;
    if (save) stored.setText(TAB, name);
    if (name === "tablebase") this.tbShow();
    else clearTimeout(this.tbT);
    if (name === "wikibooks") this.wbShow();
    else clearTimeout(this.wbT);
  }

  // ── the tablebase: only while its tab is shown; the position has to stand still for TB_AFTER ms before it is asked ──
  // why there is nothing to ask: more than 7 pieces, or castling still possible
  tbWhy(fen) {
    let n = 0;
    for (const c of fen.split(" ")[0]) if (/[a-z]/i.test(c)) n++;
    if (n > MAX_PIECES) return "pieces";
    const p = this.pos;
    if (p && ["w", "b"].some((c) => { const r = p.getCastlingRights(c); return r.k || r.q; })) return "castling";
    return "";
  }
  tbShow() {
    clearTimeout(this.tbT);
    if (this.dead || this.mode !== "ready" || this.tabName !== "tablebase") return;
    const box = this.$("[data-tb]"), fen = this.fen;
    const why = this.tbWhy(fen);
    if (why) {
      box.classList.remove("is-loading");
      box.replaceChildren(el("p", "rd-tb-say faint", t("study.tb." + why)));
      return;
    }
    const hit = this.tbMemo.get(fen);
    if (hit) return this.tbDraw(hit);
    // the last answer stays, faint, while the next is on its way
    box.classList.add("is-loading");
    if (!box.children.length || box.querySelector(".rd-tb-say")) box.replaceChildren(el("p", "rd-tb-say faint", t("study.tb.loading")));
    this.tbT = setTimeout(() => this.tbAsk(fen), TB_AFTER);
  }
  async tbAsk(fen) {
    if (this.dead || fen !== this.fen || this.tabName !== "tablebase") return;
    let res;
    try {
      res = await api("/api/tablebase?fen=" + enc(fen), { signal: this.ac.signal });
    } catch (err) {
      if (this.ac.signal.aborted || this.dead || fen !== this.fen || this.tabName !== "tablebase") return;
      return this.tbFail(err);
    }
    this.tbMemo.set(fen, res);
    if (this.dead || this.mode !== "ready" || fen !== this.fen || this.tabName !== "tablebase") return;
    this.tbDraw(res);
  }
  tbFail(err) {
    const box = this.$("[data-tb]");
    box.classList.remove("is-loading");
    const say = (text, retry) => {
      const kids = [el("p", "rd-tb-say", text)];
      if (retry) {
        const b = el("button", "bk", t("study.tb.retry"));
        b.type = "button";
        b.dataset.retry = "";
        b.addEventListener("click", () => this.tbShow());
        const row = el("p", "row");
        row.appendChild(b);
        kids.push(row);
      }
      box.replaceChildren(...kids);
    };
    if (err.status === 429 || err.status === 503) say(t("study.tb.busy"), true);
    else if (err.status === 502) say(t("study.tb.unreachable"), true);
    else if (err.status === 403) say(err.message || fairSentence());
    else say(err.message);
  }
  tbDraw(res) {
    const box = this.$("[data-tb]");
    box.classList.remove("is-loading");
    const white = this.fen.split(" ")[1] !== "b";
    const camel = (c) => String(c || "").replace(/-(\w)/g, (_, x) => x.toUpperCase());  // "cursed-win" → cursedWin, the catalog's key
    const word = (c) => (has("study.tb.cat." + camel(c)) ? t("study.tb.cat." + camel(c)) : c || "");
    // the distances, as the side that moves has them: how far to the next capture or pawn move (DTZ) and to mate (DTM)
    const dist = (r) => ["dtz", "dtm"].filter((k) => r[k] != null)
      .map((k) => `<span class="rd-tb-d" data-tip="${esc(t("study.tb." + k + "Tip"))}">${esc(t("study.tb." + k, { n: num(Math.abs(r[k])) }))}</span>`).join(" ");
    let h;
    if (res.checkmate) h = `<p class="rd-tb-head" data-tb-result="checkmate">${th("study.tb.checkmate")}</p>`;
    else if (res.stalemate) h = `<p class="rd-tb-head" data-tb-result="stalemate">${th("study.tb.stalemate")}</p>`;
    else if (res.insufficient) h = `<p class="rd-tb-head" data-tb-result="draw">${th("study.tb.insufficient")}</p>`;
    else {
      const tip = has("study.tb.tip." + camel(res.category)) ? `<p class="rd-tb-tip faint">${th("study.tb.tip." + camel(res.category))}</p>` : "";
      h = `<p class="rd-tb-head" data-tb-result="${esc(res.category)}">${th("study.tb.head", { side: t(white ? "study.tb.white" : "study.tb.black"), result: word(res.category) })} ${dist(res)}</p>${tip}`;
    }
    const moves = Array.isArray(res.moves) ? res.moves : [];
    let list = "";
    if (moves.length) {
      list = `<ol class="rd-tb-moves" aria-label="${esc(t("study.tb.moves"))}">${moves.map((m) =>
        `<li><button class="rd-tbm" type="button" data-uci="${esc(m.uci)}" data-tip="${esc(t("study.tb.play", { move: m.san }))}"><span class="rd-tbm-san">${esc(m.san)}</span> <span class="rd-tbm-res">${esc(word(m.category))}</span> <span class="rd-tbm-dist">${dist(m)}</span></button></li>`).join("")}</ol>`;
    } else if (!res.checkmate && !res.stalemate && !res.insufficient) list = `<p class="faint rd-tb-say">${th("study.tb.noMoves")}</p>`;
    box.innerHTML = h + list;
  }

  // ── Wikibooks: only while its tab is shown; the position has to stand still for TB_AFTER ms before it is asked ──
  wbKey(fen) { return fen.split(" ").slice(0, 4).join(" "); }
  wbShow() {
    clearTimeout(this.wbT);
    if (this.dead || this.mode !== "ready" || this.tabName !== "wikibooks") return;
    const box = this.$("[data-wb]"), fen = this.fen;
    const hit = this.wbMemo.get(this.wbKey(fen));
    if (hit) return this.wbDraw(hit);
    // the last answer stays, faint, while the next is on its way
    box.classList.add("is-loading");
    if (!box.children.length || box.querySelector(".rd-wb-say")) box.replaceChildren(el("p", "rd-wb-say faint", t("study.wb.loading")));
    this.wbT = setTimeout(() => this.wbAsk(fen), TB_AFTER);
  }
  async wbAsk(fen) {
    if (this.dead || fen !== this.fen || this.tabName !== "wikibooks") return;
    let res;
    try {
      res = await api("/api/wikibooks?fen=" + enc(fen), { signal: this.ac.signal });
    } catch (err) {
      if (this.ac.signal.aborted || this.dead || fen !== this.fen || this.tabName !== "wikibooks") return;
      return this.wbFail(err);
    }
    this.wbMemo.set(this.wbKey(fen), res);
    if (this.dead || this.mode !== "ready" || fen !== this.fen || this.tabName !== "wikibooks") return;
    this.wbDraw(res);
  }
  wbFail(err) {
    const box = this.$("[data-wb]");
    box.classList.remove("is-loading");
    const say = (text, retry) => {
      const kids = [el("p", "rd-wb-say", text)];
      if (retry) {
        const b = el("button", "bk", t("study.wb.retry"));
        b.type = "button";
        b.dataset.retry = "";
        b.addEventListener("click", () => this.wbShow());
        const row = el("p", "row");
        row.appendChild(b);
        kids.push(row);
      }
      box.replaceChildren(...kids);
    };
    if (err.status === 429 || err.status === 503) say(t("study.wb.busy"), true);
    else if (err.status === 502) say(t("study.wb.unreachable"), true);
    else if (err.status === 403) say(err.message || fairSentence());
    else say(err.message);
  }
  wbDraw(res) {
    const box = this.$("[data-wb]");
    box.classList.remove("is-loading");
    if (!res.page) {
      box.replaceChildren(el("p", "rd-wb-say faint", t("study.wb.none")));
      box.dataset.wbNone = "";
      return;
    }
    delete box.dataset.wbNone;
    box.replaceChildren(wikiPane(res.page));
  }

  // ── events ──
  bind() {
    this.onClick = (e) => {
      const go = e.target.closest("[data-go]")?.dataset.go;
      const acts = {
        first: () => this.first(), prev: () => this.prev(), next: () => this.next(), last: () => this.last(), flip: () => this.flip(),
        analyse: () => this.analyse(), back: () => this.backToStudy(),
        prevch: () => this.chapter(this.n - 1), nextch: () => this.chapter(this.n + 1),
      };
      if (go && acts[go]) return acts[go]();
      const tab = e.target.closest("[data-tab]");
      if (tab) return this.tab(tab.dataset.tab);
      if (e.target.closest("[data-note-add]")) return this.noteAdd();
      const ei = e.target.closest("[data-ei]");
      if (ei && this.explore) {
        this.explore.i = +ei.dataset.ei;
        return this.draw();
      }
      const line = e.target.closest("[data-ucis]");
      if (line) return this.playUcis(line.dataset.ucis.split(" "));
      const row = e.target.closest("[data-uci]");
      if (row) this.playUcis([row.dataset.uci]);
    };
    this.root.addEventListener("click", this.onClick);
    // the note box: typing is saved after a pause; Esc gives the focus back
    this.onInput = (e) => { if (e.target.matches?.("[data-note-text]")) this.noteTyped(e.target.value); };
    this.onNoteKey = (e) => { if (e.key === "Escape" && e.target.matches?.("[data-note-text]")) e.target.blur(); };
    this.root.addEventListener("input", this.onInput);
    this.root.addEventListener("keydown", this.onNoteKey);
    // a click or drag on the board focuses it, and a focused board keeps ← → for its own cursor: give them back
    this.boardKeysBack = boardKeysBack(this.boardHost);
    this.onSettings = () => this.b.setOptions({ coords: S.settings.coords, legalDots: S.settings.legalDots, promote: S.settings.autoQueen ? () => "q" : undefined });
    document.addEventListener("settings", this.onSettings);
  }
  chapter(n) {
    if (n >= 1 && n <= this.study.chapters.length) app.go("study", this.id, String(n));
  }

  // taking the board, the tree and the engine down (the lock, an error, leaving); the page's own events stay for load()
  teardown() {
    this.flushNote();
    retryPending();
    clearTimeout(this.nb?.timer);
    this.nb = null;
    if (this.mode === "ready") {
      // where the reader was, for when the lock lifts
      this.resume = { path: this.path, explore: this.explore };
      this.savePlace();
    }
    clearTimeout(this.tbT);
    clearTimeout(this.wbT);
    this.tbSeq++;
    if (this.live) {
      this.$("[data-eng-toggle]")?.removeEventListener("change", this.onToggle);
      this.live.destroy();  // live.stop, and every socket and status handler off
      this.live = null;
    }
    if (this.onClick) this.root.removeEventListener("click", this.onClick);
    this.onClick = null;
    if (this.onInput) this.root.removeEventListener("input", this.onInput);
    if (this.onNoteKey) this.root.removeEventListener("keydown", this.onNoteKey);
    this.onInput = this.onNoteKey = null;
    this.boardKeysBack?.();
    this.boardKeysBack = null;
    if (this.onSettings) document.removeEventListener("settings", this.onSettings);
    this.onSettings = null;
    this.tree?.destroy();
    this.tree = null;
    this.b?.destroy();
    this.b = null;
    this.pos = null;
  }

  destroy() {
    if (this.dead) return;
    this.savePlace();
    this.dead = true;
    this.seq++;
    this.ac.abort();
    this.teardown();
    document.removeEventListener("fairplay", this.onFair);
    removeEventListener("pagehide", this.onHide);
  }
}

// ── the keys (registered once; they act on the reader on screen): Analyse's small set ──
const on = (fn) => () => view?.b && fn(view);
const here = () => !!view?.b;
const V = { view: "study", when: here };
key({ ...V, keys: ["ArrowLeft"], run: on((r) => r.prev()) });
key({ ...V, keys: ["ArrowRight"], run: on((r) => r.next()) });
key({ ...V, keys: ["Home"], run: on((r) => r.first()) });
key({ ...V, keys: ["End"], run: on((r) => r.last()) });
key({ ...V, keys: ["f"], run: on((r) => r.flip()) });
key({ view: "study", keys: ["Escape"], when: () => !!view?.b && !!view.explore, run: on((r) => r.backToStudy()) });
