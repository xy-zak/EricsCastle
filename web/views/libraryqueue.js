// LibraryQueue: the library's analysis queue as the socket tells it (the running game and how far it has got, how
// many wait and about how long they take) and the line under the filters that says it, with Cancel. It belongs to
// the Library view (host) and reads from it: host.$, host.root, host.rows, host.games, host.facets, host.f,
// host.total, host.ctx(), host.later(name, fn, ms), host.again(), host.ac.signal. The row's Accuracy cell and the
// queue's line share the queue's state (host.queue.q). Imported only by views/library.js.
import { S } from "../state.js";
import { api, esc } from "../ui.js";
import { socket } from "../socket.js";
import { queueShape } from "../queue.js";
import { duration } from "../words.js";
import { accHTML, sidesOf } from "./librarytable.js";
import { t, th, num } from "../i18n/i18n.js";

export class Queue {
  constructor(host) {
    this.host = host;
    // the analysis queue as the socket tells it: the running job, how many wait (and which, from GET), auto or not
    this.q = { running: null, queued: 0, ids: new Set(), auto: false, left: 0, eta: 0 };
    this.seq = 0;   // the newest queue answer: older ones are dropped
  }

  // the socket: the queue's every change (and its running job's progress); a game analysed on its own (Analyse);
  // after a reconnect, the queue as it is now
  listen() {
    const offs = [
      socket.on("queue", (m) => this.onMessage(m)),
      socket.on("analysis", (m) => { if (m.state === "done") this.host.later("rows", () => this.host.again(), 500); }),
      socket.on("open", () => this.load()),
    ];
    this.host.ac.signal.addEventListener("abort", () => offs.forEach((off) => off()));
    this.load();
  }
  async load() {
    const seq = ++this.seq;
    let st;
    try {
      st = await api("/api/analysis/queue");
    } catch {
      return;
    }
    if (seq !== this.seq || this.host.ac.signal.aborted) return;
    const was = this.q;
    this.q = { running: st.running, queued: st.queued.length, ids: new Set(st.queued), auto: st.auto, left: st.left || 0, eta: st.eta || 0 };
    this.changed(was, true);
  }
  onMessage(m) {
    const was = this.q;
    this.q = { running: m.running, queued: m.queuedCount, ids: was.ids, auto: m.auto, left: m.left || 0, eta: m.eta || 0 };
    // which games wait isn't in the message: ask when the queue's shape changes
    if (queueShape(this.q) !== queueShape(was)) this.host.later("queue", () => this.load(), 300);
    this.changed(was, false);
  }
  changed(was, ids) {
    const now = this.q, before = was.running?.id, after = now.running?.id;
    // a game that stopped running is done (or cancelled): fetch the rows again for its accuracy
    if (before && before !== after) this.host.later("rows", () => this.host.again(), 500);
    if (ids || before !== after) this.redrawCells(); else if (after) this.drawProgress();
    this.draw();
  }
  // every row's Accuracy cell again (running, queued, or neither)
  redrawCells() {
    const h = this.host, ctx = h.ctx();
    h.root.querySelectorAll(".lib-table tbody tr").forEach((tr) => {
      const r = h.rows[+tr.dataset.i];
      if (!r) return;
      const html = accHTML(r, ctx, sidesOf(r, ctx));
      const td = tr.querySelector(".c-acc");
      if (td && td.outerHTML !== html) td.outerHTML = html;
    });
  }
  // the running game's progress: its cell's bar and number, and the queue's line
  drawProgress() {
    const h = this.host, run = this.q.running;
    if (!run) return;
    const pct = run.plies ? Math.round((100 * run.ply) / run.plies) : 0;
    const tr = h.root.querySelector(`.lib-table tbody tr[data-id="${CSS.escape(run.id)}"]`);
    tr?.querySelector(".acc-bar i")?.style.setProperty("width", pct + "%");
    const n = tr?.querySelector(".acc-run .num");
    if (n) n.textContent = t("library.acc.pct", { pct });
    const run_ = tr?.querySelector(".acc-run");
    if (run_) run_.dataset.tip = t("library.acc.runningTip", { ply: run.ply, plies: run.plies });
  }
  // the line under the filters: what's being analysed (and how far it's got), how many wait and about how long the
  // whole queue takes, and Cancel; with nothing to do, how many of the games here are analysed. The progress and the
  // time have elements of their own, which the socket's messages (4 a second) change without drawing the line again.
  draw() {
    const h = this.host, p = h.$("[data-queue]"), q = this.q, run = q.running;
    // the analysed facet leaves out its own filter: with that filter set, the table's total is the one that counts
    const an = h.facets.analysed || [], fa = h.f.analysed;
    const yes = fa ? (fa === "yes" ? h.total : 0) : an.find((x) => x.value === "yes")?.count || 0;
    const no = fa ? (fa === "no" ? h.total : 0) : an.find((x) => x.value === "no")?.count || 0;
    const eta = q.eta > 0;
    const shape = run ? `run ${run.id} ${q.auto} ${q.queued} ${eta}` : q.queued ? `wait ${q.queued} ${eta}` : `idle ${yes} ${no} ${S.settings.autoAnalyse}`;
    if (p.dataset.shape === shape) {
      if (run) this.progress(p, run);
      this.eta(p);
      return;
    }
    p.dataset.shape = shape;
    p.classList.toggle("on", !!(run || q.queued));
    const left = eta ? `<span class="faint lib-q-eta"></span>` : "";
    const cancel = `<button class="bk" type="button" data-cancel-queue data-tip="${esc(t("library.queue.cancelTip"))}">${th("library.queue.cancel")}</button>`;
    if (run) {
      const name = h.games.get(run.id);
      if (!name) this.nameOf(run.id);
      const game = { html: `<a class="lib-q-game" href="#/analyse/${encodeURIComponent(run.id)}">${esc(name || t("library.queue.aGame"))}</a>` };
      p.innerHTML = `<span class="lib-q-what">${th(q.auto ? "library.queue.auto" : "library.queue.running", { game })}</span>` +
        `<span class="lib-q-bar" aria-hidden="true"><i></i></span><span class="num faint lib-q-n"></span>` +
        (q.queued ? `<span class="faint">${th("library.queue.more", { n: q.queued, count: num(q.queued) })}</span>` : "") + left + cancel;
      this.progress(p, run);
    } else if (q.queued) {
      p.innerHTML = `<span class="lib-q-what">${th("library.queue.waiting", { n: q.queued, count: num(q.queued) })}</span>${left}${cancel}`;
    } else {
      p.innerHTML = `<span class="faint">${th("library.queue.idle", { n: yes + no, done: num(yes), count: num(yes + no) })}</span>` +
        (S.settings.autoAnalyse === false ? `<a class="inl" href="#/settings" data-tip="${esc(t("app.view.settings"))}">${th("library.queue.autoOff")}</a>` : "");
    }
  }
  progress(p, run) {
    const pct = run.plies ? Math.min(100, (100 * run.ply) / run.plies) : 0;
    const bar = p.querySelector(".lib-q-bar i"), n = p.querySelector(".lib-q-n");
    if (bar) bar.style.width = pct.toFixed(1) + "%";
    if (n) n.textContent = t("library.queue.progress", { ply: run.ply, plies: run.plies });
    this.eta(p);
  }
  // "about 25 min left" (the element is there while the time is known)
  eta(p) {
    const e = p.querySelector(".lib-q-eta");
    if (!e || !(this.q.eta > 0)) return;
    const text = t("library.queue.eta", { time: duration(this.q.eta) });
    if (e.textContent !== text) e.textContent = text;
  }
  // a running game that isn't in the rows shown: its players, once
  async nameOf(id) {
    const h = this.host;
    if (h.games.has(id)) return;
    h.games.set(id, "");
    try {
      const g = await api(`/api/games/${encodeURIComponent(id)}`);
      if (h.ac.signal.aborted) return;
      h.games.set(id, t("library.queue.game", { white: g.row?.white || "?", black: g.row?.black || "?" }));
      const a = h.$(".lib-q-game");
      if (a && this.q.running?.id === id) a.textContent = h.games.get(id);
    } catch {
      /* gone: it stays "a game" */
    }
  }
}
