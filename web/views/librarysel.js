// LibrarySel: the library's selection: the row boxes (a shift-click ticks the range), Select all matching, the bar
// over the table and its buttons, the stars and favourites, and deleting the ticked games (with Undo). It belongs to
// the Library view (host) and reads from it: host.rows, host.known, host.total, host.$(), host.root, host.ac.signal,
// host.again(), host.fresh(). The library keeps the set itself as host.selection.sel (the rows' ctx reads it).
// Imported only by views/library.js.
import { app } from "../state.js";
import { api, ask, esc, toast } from "../ui.js";
import { syncedWords } from "../accounts.js";
import { starHTML } from "./librarytable.js";
import { t, th, num } from "../i18n/i18n.js";

export const MAX_ANALYSE = 100;  // ticked games Analyse all selected takes at a time (the server refuses more: analysis.go maxAnalyseIDs)

export class Selection {
  constructor(host) {
    this.host = host;
    this.sel = new Set();  // the ticked games' ids, kept across paging and sorting (the filters changing clears it)
    this.anchor = -1;      // the row last ticked, where a shift-click's range starts
    this.selAll = null;    // { size, synced }: Select all matching's answer, while the selection is still exactly it
  }

  // ── ticking games: the first column; a shift-click ticks the range from the last one ticked ──
  tick(i, on, shift = false) {
    const r = this.host.rows[i];
    if (!r) return;
    if (shift && this.anchor >= 0 && this.anchor < this.host.rows.length) {
      for (let k = Math.min(this.anchor, i); k <= Math.max(this.anchor, i); k++) on ? this.sel.add(this.host.rows[k].id) : this.sel.delete(this.host.rows[k].id);
    } else if (on) this.sel.add(r.id);
    else this.sel.delete(r.id);
    this.anchor = i;
    this.selAll = null;
    this.drawTicks();
  }
  // the header's box: every row on screen
  tickPage(on) {
    for (const r of this.host.rows) on ? this.sel.add(r.id) : this.sel.delete(r.id);
    this.selAll = null;
    this.drawTicks();
  }
  // Select all matching: every game the filters match, not only the rows shown (GET /api/library/ids)
  async selectAll(qs) {
    let res;
    try {
      res = await api(`/api/library/ids?${qs}`);
    } catch (err) {
      return toast(err.message);
    }
    if (this.host.ac.signal.aborted) return;
    this.sel = new Set(res.ids || []);
    this.selAll = { size: this.sel.size, synced: res.synced || 0 };
    this.drawTicks();
  }
  clear() {
    if (!this.sel.size && this.anchor < 0) return;
    this.sel.clear();
    this.anchor = -1;
    this.selAll = null;
    this.drawTicks();
  }
  // the rows' boxes, the header's, and the bar over the table
  drawTicks() {
    if (this.host.ac.signal.aborted) return;
    let on = 0;
    this.host.root.querySelectorAll(".lib-table tbody tr").forEach((tr) => {
      const ticked = this.sel.has(tr.dataset.id), box = tr.querySelector("[data-tick]");
      if (box) box.checked = ticked;
      tr.classList.toggle("sel", ticked);
      if (ticked) on++;
    });
    const all = this.host.root.querySelector("[data-tick-page]");
    if (all) {
      all.checked = !!this.host.rows.length && on === this.host.rows.length;
      all.indeterminate = on > 0 && on < this.host.rows.length;
    }
    this.drawSel();
  }
  // "12 selected · Select all 4,212 matching · Analyse · ★ Favourite · ☆ Unfavourite · Clear · − Delete" (Delete
  // last, as every red action is)
  drawSel() {
    const bar = this.host.$("[data-sel]"), n = this.sel.size;
    bar.hidden = !n;
    if (!n) return void (bar.dataset.shape = "");
    const shape = `${n} ${this.host.total}`;  // (n says too many to analyse, too)
    if (bar.dataset.shape === shape) return;
    bar.dataset.shape = shape;
    bar.innerHTML = `<span class="lib-sel-n num">${th("library.sel.count", { n, count: num(n) })}</span>` +
      (this.host.total > n ? `<button class="inl add" type="button" data-sel-all data-tip="${esc(t("library.sel.allTip"))}">${th("library.sel.all", { n: this.host.total, count: num(this.host.total) })}</button>` : "") +
      `<span class="lib-sel-do">${this.analyseButton(n)}` +
      `<button class="inl" type="button" data-sel-fav data-tip="${esc(t("library.sel.favTip"))}">${th("library.sel.fav")}</button>` +
      `<button class="inl" type="button" data-sel-unfav data-tip="${esc(t("library.sel.unfavTip"))}">${th("library.sel.unfav")}</button>` +
      `<button class="inl" type="button" data-sel-clear data-tip="${esc(t("library.sel.clearTip"))}">${th("library.sel.clear")}</button>` +
      `<button class="do stop" type="button" data-sel-del data-tip="${esc(t("library.sel.deleteTip"))}">${th("library.sel.delete")}</button></span>`;
  }

  // Analyse all selected: unavailable (aria-disabled, so its tip still shows, and a click only says why) over MAX_ANALYSE
  analyseButton(n) {
    const over = n > MAX_ANALYSE, max = MAX_ANALYSE;
    return `<button class="inl${over ? " off" : ""}" type="button" data-sel-analyse${over ? ` aria-disabled="true"` : ""} ` +
      `data-tip="${esc(over ? t("library.sel.analyseMax", { max }) : t("library.sel.analyseTip", { max }))}">${th("library.sel.analyse")}</button>`;
  }

  // ── favourites: the ticked games (or one, its star) ──
  async favourite(on, ids = [...this.sel], words = true) {
    if (!ids.length) return false;
    try {
      await api("/api/games/favourite", { method: "POST", body: { ids, favourite: on } });
    } catch (err) {
      toast(err.message);
      return false;
    }
    if (this.host.ac.signal.aborted) return false;
    for (const id of ids) { const r = this.host.known.get(id); if (r) r.favourite = on; }
    if (words) toast(t(on ? "library.sel.faved" : "library.sel.unfaved", { n: ids.length, count: num(ids.length) }));
    this.host.again();
    return true;
  }
  // a row's star: that one game, at once (the server's answer redraws it, or puts it back on a failure)
  star(i) {
    const h = this.host, r = h.rows[i];
    if (!r) return;
    const on = !r.favourite, sel = `.lib-table tbody tr[data-id="${CSS.escape(r.id)}"] [data-star]`;
    const b = h.root.querySelector(sel), hadFocus = b && document.activeElement === b;
    if (b) b.outerHTML = starHTML({ ...r, favourite: on });
    if (hadFocus) h.root.querySelector(sel)?.focus();
    this.favourite(on, [r.id], false).then((ok) => {
      if (h.ac.signal.aborted) return;
      if (ok) return toast(t(on ? "library.fav.added" : "library.fav.removed"));
      const back = h.root.querySelector(sel);  // failed: the error toast is the server's
      if (back) back.outerHTML = starHTML(r);
    });
  }

  // ── deleting the ticked games: asks first, unless every one is synced from an account in Live sync (those stay,
  //    and a toast says how to let them go) ──
  async deleteSel() {
    const ids = [...this.sel];
    if (!ids.length) return;
    const kept = this.keptOf(ids);
    if (kept.exact && kept.n === ids.length) return this.deleteNow(ids);  // nothing would go: the server says whose they are
    const go = ids.length - kept.n;
    const text = kept.n ? t("library.del.textKept", { n: kept.n, count: num(kept.n) }) : t("library.del.text");
    if (!(await ask(t("library.del.title", { n: go, count: num(go) }), text, t("library.del.button"), "do stop"))) return;
    this.deleteNow(ids);
  }
  // how many of ids are synced (protected), and whether that's known for each of them
  keptOf(ids) {
    if (this.selAll && this.selAll.size === ids.length) return { n: this.selAll.synced, exact: true };
    let n = 0, exact = true;
    for (const id of ids) {
      const r = this.host.known.get(id);
      if (!r) exact = false;
      else if (r.synced) n++;
    }
    return { n, exact };
  }
  async deleteNow(ids) {
    const h = this.host;
    let res;
    try {
      res = await api("/api/games/delete", { method: "POST", body: { ids } });
    } catch (err) {
      return toast(err.message);
    }
    if (h.ac.signal.aborted) return;
    this.clear();
    const words = [];
    if (res?.deleted) words.push(t("library.del.done", { n: res.deleted, count: num(res.deleted) }));
    const keys = res?.trash || [];
    const undo = keys.length ? [t("library.del.undo"), () => this.undoTrash(keys)] : null;
    if (res?.kept) {
      words.push(syncedWords(res.accounts || []));
      toast(words.join(" "), { action: undo || [t("library.del.openSync"), () => app.go("explorer")] });
    } else toast(words.join(" ") || t("library.del.done", { n: 0, count: num(0) }), { action: undo });
    h.fresh();
  }
  // Undo: the games just deleted come back from the trash, and the table shows them again
  async undoTrash(keys) {
    let res;
    try {
      res = await api("/api/trash/restore", { method: "POST", body: { keys } });
    } catch (err) {
      return toast(err.message);
    }
    const n = res?.restored?.length || 0;
    toast(t("library.restore", { n, count: num(n) }));
    if (!this.host.ac.signal.aborted) this.host.fresh();
  }
}
