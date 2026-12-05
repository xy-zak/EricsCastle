// Review: Analyse's game analysis, one section under the board (a game only). Its head has the depth (Quick /
// Standard / Extensive, the analysisPreset setting itself) and [ Analyse game ], which queues the game on the server's
// analysis queue; its progress comes over the socket, also when another window or the library started it. Analysed:
// the eval graph, the summary per side (accuracy, accuracy per phase, an estimated performance, label counts), who
// analysed it, the annotated PGN's export, and the slip at the cursor with its better move under the move list.
//
// It belongs to the view (host) and reads the game and the cursor from it: host.game, host.main, host.startPly,
// host.ply, host.vi, host.$(selector). It asks the view to jump(ply), to peek(ply) on the graph's hover, to
// reload(announce) the game when a job ends (the view owns the moves, the cursor and the variation), and for its
// exploreHTML() button, which sits with the export.
import { S, app, PRESETS as PRESET_LIST } from "../state.js";
import { api, esc, toast, withKey, stored } from "../ui.js";
import { pieceSVG } from "../board/board.js";
import { evalScore } from "../analysis/evalbar.js";
import { numbered, scoreText } from "../analysis/enginepanel.js";
import { EvalGraph } from "../analysis/evalgraph.js";
import { LABELS, label as labelOf, labelMark } from "../analysis/labels.js";
import { socket } from "../socket.js";
import { queueShape } from "../queue.js";
import { ensureEngine } from "../engine.js";
import { longDate, colourName } from "../words.js";
import { t, th, num } from "../i18n/i18n.js";

const SLIPS = ["inaccuracy", "mistake", "miss", "blunder"];  // what n / p visit, and what gets the better move
const PRESETS = PRESET_LIST.map((p) => p.value);  // the depth switch, in order (deep is said "Extensive")

// the eval graph's axis, remembered by this browser
const AXIS = "ericscastle.analyse.axis";

const PHASE_WORDS = { opening: t("analyse.graph.opening"), middlegame: t("analyse.graph.middlegame"), endgame: t("analyse.graph.endgame") };
// a preset's words, as Settings says them (state.js)
const presetWord = (p) => PRESET_LIST.find((x) => x.value === p)?.text || p || "";
const presetNote = (p) => PRESET_LIST.find((x) => x.value === p)?.note || "";
// an analysis that fits the game's mainline (one ply each), else none
const fits = (an, n) => (an && Array.isArray(an.plies) && an.plies.length === n ? an : null);
// a saved eval from White's side in words: "+1.20", "−M3", "#" (a mate written as cp is read as a mate)
function evalWords(e) {
  const s = evalScore(e);
  return s ? scoreText(s) : "–";
}
// the depth, which is the analysisPreset setting (Settings, auto-analyse and Analyse all use it)
function depth() {
  const p = S.settings?.analysisPreset;
  return PRESETS.includes(p) ? p : "standard";
}

// The section's frame: its head (the heading, the depth, [ Analyse game ]), what's happening (the sentence, the
// progress, an error), the eval graph, the summary per side, then who analysed it and the export. The graph and the
// depth stay put; render() draws the rest again as the analysis changes.
export function reviewHTML() {
  const cur = depth();
  const seg = (p) => `<button class="an-dep" type="button" role="radio" aria-checked="${p === cur}" data-preset="${p}" ` +
    `data-tip="${esc(withKey(t("analyse.depthTip", { preset: presetWord(p), note: presetNote(p) }), "q"))}">${esc(presetWord(p))}</button>`;
  return `
    <section class="an-sec an-review" data-review aria-labelledby="an-h-review">
      <div class="an-r-head">
        <h2 class="an-h" id="an-h-review">${th("analyse.gameAnalysis")}</h2>
        <div class="an-r-ctl">
          <div class="an-depth" role="radiogroup" aria-label="${esc(t("analyse.depth"))}" data-depth>${PRESETS.map(seg).join("")}</div>
          <span class="an-r-go" data-r-go></span>
        </div>
      </div>
      <div class="an-r-now" data-r-now></div>
      <div class="an-graph" data-graph></div>
      <div class="an-r-sum" data-r-sum></div>
      <div class="an-r-foot"><p class="an-r-by faint" data-r-by></p><p class="row an-out" data-r-out></p></div>
    </section>`;
}

export class Review {
  // drawn into reviewHTML()'s section, already in the page, with the game's analysis as the payload had it
  constructor(host) {
    this.host = host;
    this.dead = false;
    // an = the payload's analysis (null: none, or stale), job = this game on the server's queue:
    // null | { state: "queued" | "running" | "error", ply, plies, preset, position, error, points }
    this.an = fits(host.game.analysis, host.main.length);
    this.stale = !!host.game.analysisStale;
    this.job = null;
    this.paused = "";     // why the queue waits ("fairplay": a Lichess game in progress)
    this.offs = [];       // the socket's analysis and queue handlers
    this.qseen = "";      // the last queue message's shape, so the queue is asked again only when it changes
    this.qseq = 0;        // the newest queue request: an older answer is dropped
    this.graph = new EvalGraph(host.$("[data-graph]"), {
      mode: stored.text(AXIS, "win"),
      onHover: (k) => host.peek(k),
      onPick: (k) => host.jump(k),
      onMode: (m) => stored.setText(AXIS, m),
    });
    this.graph.set(this.graphData());
    // ← → (↑ ↓, Home, End) move between the depth choices while focus is in the group. Analyse's ← → step the
    // moves, so the group keeps them for itself: a radiogroup is expected to work this way.
    this.onDepthKeys = (e) => {
      const b = e.target.closest?.("[data-preset]");
      // after a pointer click the group gives the arrows back to the view (as the board does); Tab into it keeps them
      if (!b || !b.matches(":focus-visible")) return;
      const i = PRESETS.indexOf(b.dataset.preset);
      const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
      const to = step ? (i + step + PRESETS.length) % PRESETS.length : e.key === "Home" ? 0 : e.key === "End" ? PRESETS.length - 1 : -1;
      if (to < 0) return;
      e.preventDefault();
      e.stopPropagation();
      const p = PRESETS[to];
      this.setDepth(p);
      this.host.root.querySelector(`[data-preset="${p}"]`)?.focus();
    };
    host.root.addEventListener("keydown", this.onDepthKeys);
    this.render();
  }

  // use(): a new analysis (or none) for the game on screen, drawn in place
  use(an, stale) {
    this.an = fits(an, this.host.main.length);
    this.stale = !!stale;
    this.drawGraph();
    this.cursor();
    this.render();
  }
  // the graph's cursor: the mainline ply on show (none in a variation)
  cursor() {
    this.graph.cursor(this.host.vi ? null : this.host.ply);
  }

  // ── the graph: the analysis of this game running now as far as it has got (it grows, with no labels until it's
  //    done), else the saved analysis (or nothing) ──
  drawGraph() {
    const live = this.liveData();
    this.graphLive = !!live;
    this.graph.set(live || this.graphData());
  }
  // a job's request failed to bring the finished analysis: a live graph doesn't outlast its job
  dropLive() {
    if (!this.dead && this.graphLive && !this.job) this.drawGraph();
  }
  liveData() {
    const j = this.job, pts = j?.state === "running" && Array.isArray(j.points) ? j.points : null;
    if (!pts?.length) return null;
    const { main, startPly } = this.host, n = Math.min(pts.length - 1, main.length);
    return {
      live: true, total: main.length, start: pts[0], times: this.times()?.slice(0, n) || null,
      plies: pts.slice(1, n + 1).map((p, i) => {
        const abs = startPly + i + 1;
        return { ply: i + 1, san: main[i].san, moveNo: Math.ceil(abs / 2), side: abs % 2 ? "w" : "b", win: p.win, eval: p.eval };
      }),
    };
  }
  graphData() {
    const a = this.an;
    if (!a) return null;
    const { main, startPly } = this.host;
    return {
      start: a.start, accuracy: a.accuracy, phases: a.phases, phaseAccuracy: a.phaseAccuracy, times: this.times(),
      plies: a.plies.map((p, i) => {
        const abs = startPly + i + 1;
        return { ply: i + 1, san: main[i].san, moveNo: Math.ceil(abs / 2), side: abs % 2 ? "w" : "b", win: p.win, eval: p.eval,
          label: p.label, acc: p.acc, loss: p.loss, best: p.best ? { san: p.best.san, eval: p.best.eval } : null };
      }),
    };
  }

  // the time each move took, from the clocks after each move and the game's clock (the row's base and inc, read
  // from the TimeControl by the server): what the mover had after their previous move (or the base, for their
  // first), minus what they have now, plus the increment. null where a clock is missing; null altogether without
  // clocks or a clock the server can read (the increment unknown, no time is right)
  times() {
    const { main, startPly, game } = this.host;
    if (!main.some((p) => p.clock != null)) return null;
    const row = game?.row;
    if (!row?.base) return null;
    const base = row.base * 1000, inc = (row.inc || 0) * 1000, last = { w: base, b: base };
    return main.map((p, i) => {
      const side = (startPly + i + 1) % 2 ? "w" : "b", before = last[side];
      last[side] = p.clock;
      if (p.clock == null || before == null) return null;
      const spent = before - p.clock + inc;
      return spent >= 0 ? spent : null;
    });
  }

  // ── the slip the cursor is on (a mainline move labelled inaccuracy, mistake, miss or blunder, with a better move
  //    than the one played): { ply, label, best: { uci, san, eval } } | null ──
  slipAt() {
    const { vi, ply, main } = this.host;
    if (!this.an || vi || !ply) return null;
    const p = this.an.plies[ply - 1], m = main[ply - 1];
    if (!p || !SLIPS.includes(p.label) || !p.best?.uci?.length || !p.best.san?.length || p.best.uci[0] === m.uci) return null;
    return { ply, label: p.label, best: p.best };
  }
  // under the move list on a slip: the label, "Best was Nf3 (+1.20)." and the better line, each move a button that
  // previews it (h previews its first). Drawn again only when the slip changes, so a click is never lost.
  renderSlip() {
    const box = this.host.$("[data-slip]");
    if (!box) return;
    const s = this.slipAt(), k = s ? s.ply + " " + s.best.uci.join(" ") : "";
    if (box.dataset.k === k) return;
    box.dataset.k = k;
    box.hidden = !s;
    if (!s) return box.replaceChildren();
    const l = labelOf(s.label), items = numbered(this.host.fenAt(s.ply - 1), s.best.san);
    box.innerHTML = `<p class="an-slip-h">${labelMark(l.id, "open")}<b class="an-slip-w">${esc(l.word)}</b> <span>${th("analyse.slip.best", { move: { html: `<b>${esc(s.best.san[0])}</b>` }, eval: evalWords(s.best.eval) })}</span></p>` +
      `<p class="an-slip-line" role="group" aria-label="${esc(t("analyse.slip.line"))}" data-tip="${esc(withKey(t("analyse.slip.line"), "h"))}">` +
      items.map((x, i) => `<button class="ep-mv" type="button" tabindex="-1" data-bp="${i + 1}">${x.no ? `<span class="ep-no">${esc(x.no)}</span>` : ""}${esc(x.san)}</button>`).join("") + `</p>`;
  }

  // ── this game on the server's queue. The socket says how a job goes (also one another window or the library
  //    started); the queue is asked over HTTP on arrival, on a reconnect and when its shape changes (a game queued in
  //    bulk has no events of its own until it runs) ──
  watch() {
    if (this.dead) return;
    this.offs = [
      socket.on("analysis", (m) => this.onAnalysis(m)),
      socket.on("queue", (m) => this.onQueue(m)),
      socket.on("open", () => this.syncQueue()),
    ];
    this.syncQueue();
  }
  async syncQueue() {
    const id = this.host.game.id, seq = ++this.qseq;
    let q;
    try {
      q = await api("/api/analysis/queue");
    } catch {
      return;
    }
    if (this.dead || this.host.game.id !== id || seq !== this.qseq) return;
    this.paused = q.paused || "";
    const r = q.running, i = (q.queued || []).indexOf(id);
    if (r?.id === id) return this.setJob({ state: "running", ply: r.ply, plies: r.plies, preset: r.preset, points: r.points });
    if (i >= 0) return this.setJob({ state: "queued", position: i + (r ? 1 : 0), preset: this.job?.preset });
    if (this.job && this.job.state !== "error") {  // it ended while we weren't listening
      this.setJob(null, true);
      this.host.reload();
    }
  }
  onAnalysis(m) {
    if (this.dead || !m || m.id !== this.host.game.id) return;
    if (m.state === "queued") {
      this.setJob({ state: "queued", position: this.job?.position ?? 0, preset: m.preset });
      this.syncQueue();  // how many are ahead
    } else if (m.state === "running") this.setJob({ state: "running", ply: m.ply, plies: m.plies, preset: m.preset, points: m.points });
    else if (m.state === "done") {
      this.setJob(null, true);
      this.host.reload(true);
    } else if (m.state === "error") this.setJob({ state: "error", error: m.error || "", preset: m.preset });
    else if (m.state === "cancelled") this.setJob(null);
  }
  onQueue(m) {
    this.paused = m.paused || "";
    const shape = queueShape(m);
    if (this.dead || shape === this.qseen) return;
    this.qseen = shape;
    if (this.job?.state !== "running") this.syncQueue();
    else this.render(); // the running job's progress is drawn by its own messages; the pause is not
  }
  // fairplay(): a Lichess game started or ended: what the section says may change (its queue waits)
  fairplay() {
    if (!this.dead) this.render();
  }
  // done: the live graph stays until the finished analysis is loaded (reload), so it never blinks back to the old one
  setJob(job, done = false) {
    const was = this.job?.state;
    this.job = job;
    if (job?.state === "running" && job.points?.length) this.drawGraph();
    else if (this.graphLive && !done) this.drawGraph();
    if (job?.state === "running" && was === "running" && this.updateProgress()) return;
    this.render();
  }

  // ── the section's changing parts: the button in its head (a): Analyse game, Analyse again (at the depth beside
  //    it), Stop while queued or running, Try again after an error; under the head what's happening; the summary; who
  //    analysed it; the export ──
  render() {
    const $ = this.host.$;
    if (!$("[data-review]")) return;
    const j = this.job, a = this.an, busy = j && j.state !== "error";
    const go = (cls, act, word, tip) => `<button class="${cls}" type="button" data-go="${act}" data-tip="${esc(withKey(t(tip), "a"))}">${th(word)}</button>`;
    $("[data-r-go]").innerHTML = busy ? go("bk", "stop", "analyse.review.stop", "analyse.review.stopTip")
      : j ? go("do go", "analyse", "analyse.review.tryAgain", "analyse.review.tryAgainTip")
      : a ? go("do go", "analyse", "analyse.review.again", "analyse.review.againTip")
      : go("do go", "analyse", this.stale ? "analyse.review.again" : "analyse.analyseGame", "analyse.review.analyseTip");
    const now = $("[data-r-now]");
    now.innerHTML = j?.state === "error" ? `<p class="an-r-err">${esc(j.error)}</p>`
      : this.paused === "fairplay" ? `<p class="an-r-text">${th("analyse.review.fairplayWait")}</p>`
      : j ? this.progressHTML(j)
      : a ? "" : `<p class="an-r-text">${th(this.stale ? "analyse.review.stale" : "analyse.review.none")}</p>`;
    now.hidden = !now.innerHTML;
    const sum = $("[data-r-sum]");
    sum.innerHTML = a ? this.summaryHTML() : "";
    sum.hidden = !a;
    const by = $("[data-r-by]");
    by.textContent = a ? this.byText() : "";
    by.hidden = !a;
    $("[data-r-out]").innerHTML = (a
      ? `<button class="bk" type="button" data-go="download" data-tip="${esc(withKey(t("analyse.review.downloadTip"), "d"))}">${th("analyse.review.download")}</button>` +
        `<button class="bk" type="button" data-go="copy" data-tip="${esc(withKey(t("analyse.review.copyTip"), "c"))}">${th("analyse.review.copy")}</button>`
      : "") + this.host.exploreHTML();
  }
  progressHTML(j) {
    const run = j.state === "running", p = run && j.plies ? Math.min(1, j.ply / j.plies) : 0;
    const text = run ? this.runningText() : j.position > 0 ? t("analyse.review.queued", { n: j.position }) : t("analyse.review.starting");
    return `<div class="an-prog${run ? "" : " wait"}">` +
      `<p class="an-prog-row"><span class="an-prog-t num" data-prog-t>${esc(text)}</span></p>` +
      `<div class="an-pbar" role="progressbar" aria-label="${esc(t("analyse.gameAnalysis"))}" aria-valuemin="0" aria-valuemax="100"${run ? ` aria-valuenow="${Math.round(p * 100)}"` : ""}><i data-prog-b style="--p: ${p.toFixed(4)}"></i></div></div>`;
  }
  runningText() {
    const j = this.job;
    return t("analyse.review.running", { ply: num(j.ply || 0), plies: num(j.plies || 0), preset: presetWord(j.preset) });
  }
  // a running job's new ply, without drawing the section again (it comes up to 4 times a second)
  updateProgress() {
    const text = this.host.$("[data-prog-t]"), bar = this.host.$("[data-prog-b]");
    if (!text || !bar) return false;
    const j = this.job, p = j.plies ? Math.min(1, j.ply / j.plies) : 0;
    text.textContent = this.runningText();
    bar.style.setProperty("--p", p.toFixed(4));
    bar.parentElement.setAttribute("aria-valuenow", String(Math.round(p * 100)));
    return true;
  }
  // per side, one column each: accuracy, accuracy per phase and the estimated performance; beside them (under them
  // when narrow) the label counts, each a button to that side's next move with the label
  summaryHTML() {
    const a = this.an, h = this.host.game.headers;
    const sides = [["w", "white", h.White || colourName("w")], ["b", "black", h.Black || colourName("b")]];
    const row = (cls, head, tip, cells) => `<tr class="${cls}"><th scope="row"${tip ? ` data-tip="${esc(tip)}"` : ""}>${head}</th>${cells.map((c) => `<td class="num">${c}</td>`).join("")}</tr>`;
    const dash = `<span class="faint">–</span>`;
    const rows = [  // the numbers, then the label counts (rows2)
      row("an-sum-acc", th("analyse.review.accuracy"), t("analyse.review.accuracyTip"), sides.map(([, s]) => (a.accuracy?.[s] == null ? dash : esc(num(a.accuracy[s], 1))))),
    ], rows2 = [];
    for (const [ph, word] of Object.entries(PHASE_WORDS)) {
      const v = sides.map(([, s]) => a.phaseAccuracy?.[s]?.[ph]);
      if (v.every((x) => x == null)) continue;
      rows.push(row("an-sum-ph", esc(word), t("analyse.review.phaseTip", { phase: word }), v.map((x) => (x == null ? dash : esc(num(Math.round(x)))))));
    }
    rows.push(row("an-sum-perf", th("analyse.review.perf"), t("analyse.review.perfTip"), sides.map(([, s]) => (a.perf?.[s] == null ? dash : esc(t("analyse.review.perfValue", { n: a.perf[s] }))))));
    for (const l of LABELS) {
      const n = sides.map(([, s]) => a.counts?.[s]?.[l.id] || 0);
      if (!n[0] && !n[1]) continue;
      rows2.push(row("an-sum-lab", `${labelMark(l.id)}<span>${esc(l.word)}</span>`, `${l.word}: ${l.note}`, n.map((c, i) => (c
        ? `<button class="an-cnt" type="button" data-lab="${l.id}" data-side="${sides[i][0]}" data-tip="${esc(t("analyse.review.jumpTip", { name: sides[i][2], label: l.word }))}">${c}</button>`
        : `<span class="faint">0</span>`))));
    }
    const head = `<thead><tr><td></td>${sides.map(([c, , name]) => `<th scope="col"><span class="an-sum-who">${pieceSVG(c + "K", "an-king")}<span class="an-sum-name">${esc(name)}</span></span></th>`).join("")}</tr></thead>`;
    return `<div class="an-sums"><table class="an-sum">${head}<tbody>${rows.join("")}</tbody></table>` +
      (rows2.length ? `<table class="an-sum an-sum-labs">${head}<tbody>${rows2.join("")}</tbody></table>` : "") + `</div>`;
  }
  // who analysed it, how deep and when: "Stockfish 19 · Quick · 3 Dec 2026" (its own key without the date)
  byText() {
    const a = this.an, made = /^(\d{4})-(\d\d)-(\d\d)/.exec(a.created || "");
    const words = { engine: a.engine || "Stockfish", preset: presetWord(a.preset) };
    if (!made) return t("analyse.review.byNoDate", words);
    return t("analyse.review.by", { ...words, date: longDate(`${made[1]}.${made[2]}.${made[3]}`) });
  }

  // ── the depth switch ──
  // the depth on show: picked a moment ago, maybe not saved yet
  shownDepth() {
    return this.host.$("[data-preset][aria-checked=true]")?.dataset.preset || depth();
  }
  // shown at once, then saved; a refusal (setSettings toasts it) puts the switch back
  async setDepth(p, say = false) {
    if (!PRESETS.includes(p)) return;
    this.depthHere(p);
    if (say) toast(t("analyse.depthIs", { preset: presetWord(p) }));
    if (p === depth()) return;
    await app.setSettings({ analysisPreset: p });
    if (!this.dead) this.depthHere();
  }
  depthHere(p = depth()) {
    for (const b of this.host.root.querySelectorAll("[data-preset]")) {
      const on = b.dataset.preset === p;  // every one stays reachable with Tab; ← → move between them while the group has the keyboard
      b.setAttribute("aria-checked", String(on));
    }
  }
  // q: the next depth, round the three
  nextDepth() {
    const on = this.shownDepth();
    this.setDepth(PRESETS[(PRESETS.indexOf(on) + 1) % PRESETS.length], true);
  }

  // ── asking for one (at the depth shown), stopping it, a ──
  // A 409 (no engine to use) opens the install dialog and asks again once it's ready (as Play does).
  async analyse(preset = this.shownDepth(), retried = false) {
    if (this.asking || this.dead) return;
    this.asking = true;
    const id = this.host.game.id;
    let r;
    try {
      r = await api(`/api/games/${encodeURIComponent(id)}/analyse`, { method: "POST", body: { preset } });
    } catch (err) {
      this.asking = false;
      if (this.dead) return;
      if (err.status === 409 && !retried) {
        const ok = await ensureEngine("analyse");
        if (this.dead) return;
        if (ok) return this.analyse(preset, true);
      }
      this.setJob({ state: "error", error: err.message, preset });
      return;
    }
    this.asking = false;
    if (this.dead || this.host.game.id !== id) return;
    if (this.job?.state !== "running") this.setJob({ state: "queued", position: r?.position ?? 0, preset });
  }
  async stop() {
    try {
      await api(`/api/games/${encodeURIComponent(this.host.game.id)}/analyse`, { method: "DELETE" });
    } catch (err) {
      toast(err.message);
      return;
    }
    if (this.dead) return;
    this.setJob(null);
    toast(t("analyse.review.stopped"));
  }
  // a: analyse (again) at the depth shown; queued or running, stop it
  keyAnalyse() {
    if (this.job && this.job.state !== "error") return this.stop();
    this.analyse();
  }

  // ── n / p, the counts, v ──
  nextSlip(dir) {
    if (!this.an) return toast(t(this.stale ? "analyse.review.stale" : "analyse.slip.notYet"));
    if (!this.an.plies.some((p) => SLIPS.includes(p.label))) return toast(t("analyse.slip.noneAtAll"));
    const { vi, vr, ply, main } = this.host, from = vi ? vr.at : ply;
    for (let k = from + dir; k >= 1 && k <= main.length; k += dir) if (SLIPS.includes(this.an.plies[k - 1]?.label)) return this.host.jump(k);
    toast(t(dir > 0 ? "analyse.slip.noMore" : "analyse.slip.noEarlier"));
  }
  // a side's next move with a label, after the cursor (round to the start again)
  jumpLabel(id, side) {
    const { vi, vr, ply, main, startPly } = this.host, n = main.length, from = vi ? vr.at : ply;
    for (let i = 1; i <= n; i++) {
      const k = ((from + i - 1) % n) + 1;
      if (((startPly + k) % 2 ? "w" : "b") === side && this.an?.plies[k - 1]?.label === id) return this.host.jump(k);
    }
  }
  toggleAxis() {
    const m = this.graph.mode() === "win" ? "eval" : "win";
    this.graph.mode(m);
    stored.setText(AXIS, m);
  }

  // ── the annotated PGN, downloaded (d) or copied (c) ──
  async pgnText() {
    let res;
    try {
      res = await fetch(`/api/games/${encodeURIComponent(this.host.game.id)}/pgn?annotated=1`);
    } catch {
      throw new Error(t("app.offline"));
    }
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || res.statusText);
    return res.text();
  }
  async download() {
    if (!this.an) return toast(t(this.stale ? "analyse.review.stale" : "analyse.slip.notYet"));
    let text;
    try {
      text = await this.pgnText();
    } catch (err) {
      return toast(err.message);
    }
    if (this.dead) return;
    const file = this.host.game.id + ".pgn";
    if (this.blobUrl) URL.revokeObjectURL(this.blobUrl);
    this.blobUrl = URL.createObjectURL(new Blob([text], { type: "application/x-chess-pgn" }));
    const a = document.createElement("a");
    a.href = this.blobUrl;
    a.download = file;
    a.hidden = true;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast(t("analyse.review.downloaded", { file }));
  }
  async copy() {
    if (!this.an) return toast(t(this.stale ? "analyse.review.stale" : "analyse.slip.notYet"));
    let text;
    try {
      text = await this.pgnText();
    } catch (err) {
      return toast(err.message);
    }
    if (this.dead) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return toast(t("analyse.review.cantCopy"));
    }
    toast(t("analyse.review.copied"));
  }

  destroy() {
    this.dead = true;
    for (const off of this.offs) off();
    this.offs = [];
    this.host.root.removeEventListener("keydown", this.onDepthKeys);
    this.graph.destroy();
    if (this.blobUrl) URL.revokeObjectURL(this.blobUrl);
  }
}
