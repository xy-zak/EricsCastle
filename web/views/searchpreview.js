// Preview: Other games' game preview, the aside beside the results table (below it when narrow): the board stepping
// through the moves (← →), its move list, the players and result, and + Add this game (or a link into Analyse for a
// game already in the library). It belongs to Search (host) and reads from it: host.results, host.box,
// host.$(selector), host.signal. Search asks it to show(id) a game, to draw() again (a game added), and to close().
// Imported only by views/search.js.
import { S } from "../state.js";
import { api, el, esc } from "../ui.js";
import { Board } from "../board/board.js";
import { MoveList } from "../analysis/movelist.js";
import { START, startPly } from "../position.js";
import { longDate, resultText } from "../words.js";
import { t, th } from "../i18n/i18n.js";

export class Preview {
  constructor(host) {
    this.host = host;
    this.pre = null;     // the game previewed: { id, game, ply }
    this.board = null;
    this.ml = null;
  }
  get id() { return this.pre?.id; }

  async show(id) {
    const h = this.host;
    if (this.pre?.id === id) return;
    const r = h.results.find((x) => x.id === id);
    if (!r) return;
    this.pre = { id, game: null, ply: 0 };
    h.box.querySelectorAll("[data-srows] tr.cur").forEach((tr) => tr.classList.remove("cur"));
    h.box.querySelector(`[data-srows] tr[data-id="${CSS.escape(id)}"]`)?.classList.add("cur");
    const aside = h.$("[data-spre]");
    aside.hidden = false;
    h.$("[data-sres]").classList.add("has-pre");
    this.draw();
    let g;
    try {
      g = await api(`/api/search/games/${encodeURIComponent(id)}`);
    } catch (err) {
      if (this.pre?.id === id && !h.signal.aborted) aside.querySelector("[data-pre-body]").replaceChildren(el("p", "plr-bad", err.message));
      return;
    }
    if (this.pre?.id !== id || h.signal.aborted) return;
    this.pre.game = g;
    this.pre.ply = g.plies.length;
    this.draw();
    if (matchMedia("(max-width: 900px)").matches) aside.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
  draw() {
    const h = this.host, aside = h.$("[data-spre]"), pr = this.pre;
    if (!pr) return;
    const r = h.results.find((x) => x.id === pr.id) || {}, g = pr.game;
    const side = (name, elo) => `<span class="sy-pre-pl"><span class="pn">${esc(name || "?")}</span>${elo ? ` <span class="faint num">${elo}</span>` : ""}</span>`;
    const act = r.inLibrary
      ? `<span class="faint">${th("sync.pre.inLibrary")}</span><a class="bk" href="#/analyse/${encodeURIComponent(pr.id)}" data-tip="${esc(t("sync.pre.openTip"))}">${th("sync.pre.open")}</a>`
      : `<button class="do go" type="button" data-pre-add data-tip="${esc(t("sync.pre.addOneTip"))}">${th("sync.pre.addOne")}</button>`;
    const head = `<div class="sy-pre-head"><h3 class="label" id="sy-pre-h">${th("sync.pre.h")}</h3><button class="bk" type="button" data-pre-close data-tip="${esc(t("sync.pre.closeTip"))}">${th("sync.pre.close")}</button></div>
      <p class="sy-pre-who">${side(r.white, r.whiteElo)}<span class="num sy-pre-res">${esc(resultText(r.result))}</span>${side(r.black, r.blackElo)}</p>
      <p class="faint sy-pre-meta">${esc([longDate(r.date), r.opening].filter(Boolean).join(" · "))}</p>`;
    if (aside.dataset.id !== pr.id || !aside.querySelector("[data-pre-body]")) {
      this.board?.destroy();
      this.ml?.destroy();
      this.board = this.ml = null;
      aside.dataset.id = pr.id;
      aside.innerHTML = `<div data-pre-head></div><div data-pre-body><p class="faint">${th("sync.pre.loading")}</p></div>`;
    }
    aside.querySelector("[data-pre-head]").innerHTML = head;
    if (!g) return;
    const body = aside.querySelector("[data-pre-body]");
    if (!this.board) {
      body.innerHTML = `<div class="sy-pre-board" data-pre-board></div>
        <p class="row sy-pre-ctl"><button class="bk" type="button" data-pre-step="-1" aria-label="${esc(t("sync.pre.prev"))}" data-tip="${esc(t("sync.pre.prev"))}">←</button>
          <button class="bk" type="button" data-pre-step="1" aria-label="${esc(t("sync.pre.next"))}" data-tip="${esc(t("sync.pre.next"))}">→</button></p>
        <div class="sy-pre-moves" data-pre-moves></div>
        <p class="row sy-pre-acts" data-pre-acts></p>`;
      this.board = new Board(body.querySelector("[data-pre-board]"), { coords: S.settings?.coords ?? true, interactive: false, userArrows: false });
      this.ml = new MoveList(body.querySelector("[data-pre-moves]"), { onPick: (ply) => this.jump(ply) });
      this.ml.set(g.plies.map((p) => ({ san: p.san })), startPly(g.start || START));
      this.jump(pr.ply, false);
    }
    body.querySelector("[data-pre-acts]").innerHTML = act;
  }
  jump(ply, animate = true) {
    const pr = this.pre, g = pr?.game;
    if (!g || !this.board) return;
    pr.ply = Math.max(0, Math.min(g.plies.length, ply));
    const p = g.plies[pr.ply - 1];
    this.board.set(p ? p.fen : g.start || START, { lastMove: p ? [p.uci.slice(0, 2), p.uci.slice(2, 4)] : null, animate });
    this.ml.current(pr.ply);
  }
  step(d) {
    if (this.pre?.game) this.jump(this.pre.ply + d);
  }
  close() {
    if (!this.pre) return;
    const h = this.host;
    this.pre = null;
    this.board?.destroy();
    this.ml?.destroy();
    this.board = this.ml = null;
    const aside = h.$("[data-spre]");
    aside.hidden = true;
    aside.replaceChildren();
    delete aside.dataset.id;
    h.$("[data-sres]").classList.remove("has-pre");
    h.box.querySelectorAll("[data-srows] tr.cur").forEach((tr) => tr.classList.remove("cur"));
  }
  destroy() {
    this.board?.destroy();
    this.ml?.destroy();
  }
}
