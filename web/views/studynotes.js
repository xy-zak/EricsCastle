// Eric's notes in the Study reader (the reader's own helper, imported by studyreader.js only).
//
// A note belongs to a node by the position the node's move is played from and the move (the chapter route's `notes`:
// key, uci, text; `startKey` and each node's `key` give the keys), not by its path, so a transposition shows it twice.
//
//   ChapterNotes   one chapter's notes: what the tree shows of them (text(path)), and the box under the tree that holds
//                  the note of the node on show: an "Add a note" button when it has none, else a text area. It is saved
//                  as he types (NOTE_AFTER ms after the last key), says "Saved" quietly, and says so when it can't;
//                  moving to another node, leaving the chapter or closing the page sends what is pending first, so
//                  nothing typed is lost. An empty text removes the note. In an explored line there is no node to
//                  attach a note to: the box is hidden.
//   NoteSaver      the one send path for every note save, a new text or a retry: one request at a time and in order,
//                  with a sequence number per save so an older one failing late never brings its text back. A save that
//                  fails after the reader moved on (its box is gone) is not lost either: it is kept in `pending`, which
//                  outlives the reader, and sent again with the next save, on arriving at a chapter, on leaving, and by
//                  a timer that backs off; a toast says so with the server's sentence, and the note stays shown in the
//                  tree (it is still going to be saved). A refusal that no retry can fix (a 4xx) is said and the tree goes
//                  back to what the server has. The reader on screen hears of confirmations and refusals through the
//                  listener ChapterNotes attaches, never the other way round.
import { api, esc, toast } from "../ui.js";
import { t, th } from "../i18n/i18n.js";
import { walk } from "../analysis/movetree.js";

const NOTE_AFTER = 800;  // ms after the last key before a note is saved
const NOTE_MAX = 20000;  // characters in a note (the server's limit)
const RETRY_AFTER = 5000, RETRY_MAX = 60000;  // ms: the first retry, and the longest wait between two

const trimmed = (text) => text.replace(/\s+$/, "");
// a failure another try can cure: no answer, a busy or failing server; a 400 or 404 is a no
const retryable = (err) => !err?.status || err.status >= 500 || err.status === 408 || err.status === 429;

class NoteSaver {
  constructor() {
    // pending: "<study>|<chapter>|<note id>" → { study, chapter, id, text, what, seq, tries, told, busy }: the newest text
    // of each note whose save failed with nobody looking at its box
    this.pending = new Map();
    this.latest = new Map();  // the same keys → the seq of the newest save of the note
    this.queue = Promise.resolve();
    this.seq = 0;
    this.timer = 0;
    this.listener = null;  // the reader on screen: { study, chapter, confirmed(e), refused(e) }
  }

  attach(listener) {
    this.listener = listener;
    return () => { if (this.listener === listener) this.listener = null; };
  }
  // the reader on screen, if it is on this note's chapter
  showing(e) {
    const l = this.listener;
    return l && l.study === e.study && l.chapter === e.chapter ? l : null;
  }
  noteKey(e) { return `${e.study}|${e.chapter}|${e.id}`; }

  // the notes of a chapter still on their way: the newest word, whatever the server has
  pendingFor(study, chapter) {
    return [...this.pending.values()].filter((e) => e.study === study && e.chapter === chapter);
  }

  // save({ study, chapter, id, text, what }, { keepalive, ok, fail }): send this text of a note. ok() when the server has
  // it; fail(err) when it didn't, and returns true when a box on screen took the failure (it will send the text again);
  // otherwise the note is kept for a retry, or refused. keepalive: the page is closing, so the request outlives it and
  // nothing is waited for.
  save(note, { keepalive = false, ok, fail } = {}) {
    const e = { ...note, seq: ++this.seq, tries: 0, told: false, busy: false };
    const pk = this.noteKey(e);
    this.latest.set(pk, e.seq);
    this.pending.delete(pk);  // this text is newer than any that is waiting
    if (keepalive) return this.send(e, { keepalive });
    this.send(e, {
      ok: () => { ok?.(); this.retry(); },  // the server answers: whatever else is waiting may go now
      fail: (err) => { if (!fail?.(err)) this.failed(e, err); },
    });
  }

  // retry({ keepalive }): every note that is waiting is sent again (once each at a time)
  retry({ keepalive = false } = {}) {
    clearTimeout(this.timer);
    this.timer = 0;
    for (const [pk, e] of [...this.pending]) {
      if (keepalive) {
        this.send(e, { keepalive });
        continue;
      }
      if (e.busy) continue;
      e.busy = true;
      e.tries++;
      this.send(e, {
        ok: () => {
          e.busy = false;
          if (this.pending.get(pk) !== e) return;  // a newer text took its place
          this.pending.delete(pk);
          this.confirmed(e);
        },
        fail: (err) => {
          e.busy = false;
          if (this.pending.get(pk) !== e) return;
          if (!retryable(err)) this.refused(e, err?.message || "");
        },
      });
    }
    if (!keepalive) this.queue = this.queue.then(() => this.schedule());
  }

  // the one send path
  send(e, { keepalive = false, ok, fail } = {}) {
    const go = () => api(`/api/studies/${encodeURIComponent(e.study)}/notes`, {
      method: "PUT", keepalive, body: { chapter: e.chapter, key: e.id.split("|")[0], uci: e.id.split("|")[1], text: e.text },
    });
    if (keepalive) return void go().catch(() => {});  // it stays as it was
    this.queue = this.queue.then(go, go).then(ok, fail);
  }

  // a save that failed with its box gone
  failed(e, err) {
    const pk = this.noteKey(e);
    if (this.latest.get(pk) !== e.seq) return;  // a newer text of this note has been sent since: this one no longer matters
    if (!retryable(err)) return this.refused(e, err?.message || "");
    this.pending.set(pk, e);
    if (!e.told) {
      e.told = true;
      toast(t("study.rd.note.kept", { what: e.what, why: err?.message || "" }));
    }
    this.schedule();
  }
  // the server won't take the note, whatever is tried: said, and the tree goes back to what the server has
  refused(e, why) {
    this.pending.delete(this.noteKey(e));
    toast(t("study.rd.note.lost", { what: e.what, why }));
    this.showing(e)?.refused(e);
  }
  // the server has it: a note that was waiting says so, and the box of it on screen stops saying it failed
  confirmed(e) {
    if (e.told) toast(t("study.rd.note.savedLater", { what: e.what }));
    this.showing(e)?.confirmed(e);
  }
  schedule() {
    if (this.timer || !this.pending.size) return;
    const tries = Math.max(...[...this.pending.values()].map((e) => e.tries));
    this.timer = setTimeout(() => { this.timer = 0; this.retry(); }, Math.min(RETRY_AFTER * 2 ** tries, RETRY_MAX));
  }
}

// module-level, so it outlives the reader (moving to another chapter makes a new one)
const saver = new NoteSaver();
// retryPending(): the reader arrived at a chapter, left it, or is closing: what couldn't be sent goes again
export const retryNotes = (opts) => saver.retry(opts);

export class ChapterNotes {
  // refresh(): the reader draws the tree (or the bare chapter) again, a note having changed; title(path): the words the
  // box is headed by, for the node at path ("Note on 12. Nf3")
  constructor({ study, chapter, refresh, title }) {
    this.study = study;
    this.chapter = chapter;
    this.refresh = refresh;
    this.title = title;
    this.notes = new Map();  // "<key>|<uci>" → Eric's note, as the tree shows it
    this.base = new Map();   // "<key>|<uci>" → the note as the server has it
    this.nk = new Map();     // path → the "<key>|<uci>" of the node's note ("" the start's)
    this.nb = null;          // the box's state: { id, what, text, open, dirty, timer, failed }
    this.host = null;
    this.path = "";
    this.off = saver.attach({ study, chapter, confirmed: (e) => this.confirmed(e), refused: (e) => this.refused(e) });
  }

  // index(ch): the chapter's notes by "<key>|<uci>", and each node's own id (the position its move is played from, and the
  // move; the start has the start's key and no move)
  index(ch) {
    this.notes = new Map((Array.isArray(ch.notes) ? ch.notes : []).map((n) => [`${n.key}|${n.uci}`, n.text]));
    this.base = new Map(this.notes);
    this.nk = new Map([["", `${ch.startKey}|`]]);
    walk(ch, (path, n, parent) => this.nk.set(path, `${parent ? parent.key : ch.startKey}|${n.uci}`));
    for (const e of saver.pendingFor(this.study, this.chapter)) {
      const kept = trimmed(e.text);
      if (kept) this.notes.set(e.id, kept);
      else this.notes.delete(e.id);
    }
  }
  // the note of the node at path, as the tree shows it
  text(path) { return this.notes.get(this.nk.get(path)) || ""; }

  // mount(host, signal): the box's element; its listeners go with signal
  mount(host, signal) {
    this.host = host;
    host.addEventListener("click", (e) => { if (e.target.closest("[data-note-add]")) this.add(); }, { signal });
    host.addEventListener("input", (e) => { if (e.target.matches?.("[data-note-text]")) this.typed(e.target.value); }, { signal });
    host.addEventListener("keydown", (e) => { if (e.key === "Escape" && e.target.matches?.("[data-note-text]")) e.target.blur(); }, { signal });
  }

  // sync(path): the box for the node at path (null: an explored line, which has none). The same note (a transposition)
  // keeps the box and what is being typed; another node sends what is pending first and starts afresh.
  sync(path) {
    const host = this.host;
    if (!host) return;
    const id = path === null ? null : this.nk.get(path) ?? null;
    if (path !== null) this.path = path;
    if (this.nb && this.nb.id === id) {
      host.hidden = false;
      return;
    }
    this.flush();
    this.nb = null;
    host.replaceChildren();
    host.hidden = id === null;
    if (id === null) return;
    const text = this.notes.get(id) || "";
    this.nb = { id, what: this.title(this.path), text, open: text !== "", dirty: false, timer: 0, failed: null };
    this.draw();
  }
  // flush(opts): whatever is pending goes now
  flush(opts) {
    if (this.nb?.dirty) this.save(this.nb, opts);
  }
  // close(): the reader takes its page down (the lock, an error, leaving): what is pending goes, the box is gone
  close() {
    this.flush();
    clearTimeout(this.nb?.timer);
    this.nb = null;
    this.host = null;
  }
  destroy() {
    this.close();
    this.off();
  }

  draw() {
    const host = this.host, nb = this.nb;
    if (!host || !nb) return;
    if (!nb.open) {
      host.innerHTML = `<button class="bk rd-note-add" type="button" data-note-add data-tip="${esc(t("study.rd.note.addTip"))}">${th("study.rd.note.add")}</button>`;
      return;
    }
    host.innerHTML = `<label class="rd-note-l" for="rd-note-t">${esc(this.title(this.path))}</label>
      <textarea id="rd-note-t" class="rd-note-t" data-note-text rows="4" maxlength="${NOTE_MAX}" spellcheck="true" placeholder="${esc(t("study.rd.note.placeholder"))}"></textarea>
      <p class="rd-note-s faint" data-note-state role="status" aria-live="polite"></p>`;
    host.querySelector("[data-note-text]").value = nb.text;
    this.say();
  }
  // the quiet line under the text: nothing while typing, "Saved" once it is, a sentence when it couldn't be
  say(saved = false) {
    const line = this.host?.querySelector("[data-note-state]"), nb = this.nb;
    if (!line || !nb) return;
    const failed = !!nb.failed;
    line.textContent = failed ? t("study.rd.note.failed", { why: nb.failed.message || "" }) : saved ? t("study.rd.note.saved") : "";
    line.classList.toggle("is-bad", failed);
    line.setAttribute("role", failed ? "alert" : "status");
  }
  add() {
    const nb = this.nb;
    if (!nb || nb.open) return;
    nb.open = true;
    this.draw();
    this.host.querySelector("[data-note-text]")?.focus();
  }
  typed(value) {
    const nb = this.nb;
    if (!nb) return;
    nb.text = value;
    nb.dirty = true;
    nb.failed = null;
    this.say();
    clearTimeout(nb.timer);
    nb.timer = setTimeout(() => this.save(nb), NOTE_AFTER);
  }

  // the tree shows what the notes map holds: set it (an empty text removes the note) and say so
  show(id, kept) {
    if ((this.notes.get(id) || "") === kept) return;
    if (kept) this.notes.set(id, kept);
    else this.notes.delete(id);
    this.refresh();
  }
  known(id, text) {
    if (text) this.base.set(id, text);
    else this.base.delete(id);
  }

  // save(nb, { keepalive }): send nb's text if it changed since it was last sent; the tree shows it at once. nb is the
  // box the text was typed in, which may no longer be the one on show (the reader moved on): its own id says where the
  // note goes. If the send fails while the box is on show, the box says so and the text is sent again with the next key
  // or when the reader moves on; if the box is gone by then, the saver keeps the note and tries again.
  save(nb, { keepalive = false } = {}) {
    clearTimeout(nb.timer);
    if (!nb.dirty) return;
    nb.dirty = false;
    const kept = trimmed(nb.text);
    this.show(nb.id, kept);
    saver.save({ study: this.study, chapter: this.chapter, id: nb.id, text: nb.text, what: nb.what }, {
      keepalive,
      ok: () => {
        nb.failed = null;
        this.known(nb.id, kept);
        if (this.nb === nb && !nb.dirty) this.say(true);
      },
      fail: (err) => {
        if (this.nb !== nb) return false;
        nb.failed = err || { message: "" };
        nb.dirty = true;  // sent again with the next key, or when the reader moves on
        this.say();
        return true;
      },
    });
  }

  // the saver's word: the server has this text for the note now
  confirmed(e) {
    this.known(e.id, trimmed(e.text));
    if (this.nb?.id === e.id && !this.nb.dirty) {
      this.nb.failed = null;
      this.say(true);
    }
  }
  // the server refused this text, so if the tree still shows it, it shows what the server has again
  refused(e) {
    if ((this.notes.get(e.id) || "") !== trimmed(e.text)) return;
    this.show(e.id, this.base.get(e.id) || "");
  }
}
