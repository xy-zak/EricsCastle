// Results: Other games' results table, the rows of the search's results and the bar over them (Select all / None and
// + Add n games), and adding the ticked ones to the library. It belongs to Search (host) and reads from it:
// host.results, host.ticked, host.state, host.preview.id, host.box, host.$(selector), host.signal. Search keeps the
// search's state and asks it to draw(all, added), to tickAll(on) and to add(ids).
// Imported only by views/search.js.
import { app } from "../state.js";
import { api, esc, toast } from "../ui.js";
import { movesOf, resultText, scoreBox, shortDate, speedName, tcText } from "../words.js";
import { t, th, num } from "../i18n/i18n.js";

// a speed's name on its site, as the form's chips say it
export const speedWord = (s, site) => speedName(s, site) || s;

export class Results {
  constructor(host) {
    this.host = host;
    this.adding = false;
  }

  draw(all, added = this.host.results) {
    const h = this.host, res = h.$("[data-sres]"), body = h.$("[data-srows]");
    res.hidden = !h.results.length;
    const html = added.map((r) => this.rowHTML(r)).join("");
    if (all) body.innerHTML = html;
    else body.insertAdjacentHTML("beforeend", html);
    this.drawBar();
    h.checkWantRef();
  }
  rowHTML(r) {
    const h = this.host;
    const sc = scoreBox(r.result);
    const score = sc ? sc.map(([v, o]) => `<span class="sc sc-${o}" aria-hidden="true">${v}</span>`).join("") : `<span class="faint" aria-hidden="true">–</span>`;
    const tc = tcText(r.base, r.inc), on = h.ticked.has(r.id), cur = h.preview.id === r.id;
    const pick = r.inLibrary
      ? `<span class="sy-in" data-tip="${esc(t("sync.res.inTip"))}">${th("sync.res.in")}</span>`
      : `<input type="checkbox" data-stick${on ? " checked" : ""} aria-label="${esc(t("sync.res.pickTip"))}">`;
    const site = h.state?.params?.site;
    // top games say which list they came from (a Lichess position has both)
    const list = r.list ? ` <span class="faint sy-list">${esc(t(r.list === "recent" ? "sync.res.recent" : "sync.res.top"))}</span>` : "";
    // a side's cell: its name and its rating in brackets (as the library's), White's right-aligned against the score
    const player = (name, side, elo) => `<td class="c-player c-${side[0]}"><span class="pn-cell"><span class="pn">${esc(name || "?")}</span>` +
      (elo ? ` <span class="pn-elo num">(${esc(String(elo))})</span>` : "") + `</span></td>`;
    return `<tr data-id="${esc(r.id)}" class="${r.inLibrary ? "r-in" : ""}${cur ? " cur" : ""}">` +
      `<td class="c-pick">${pick}</td><td class="num c-date">${esc(shortDate(r.date))}${list}</td>` +
      player(r.white, "white", r.whiteElo) +
      `<td class="c-score num" aria-label="${esc(resultText(r.result))}">${score}</td>` +
      player(r.black, "black", r.blackElo) +
      `<td class="c-open">${r.opening ? esc(r.opening) : `<span class="faint">—</span>`}${r.eco ? ` <span class="faint num nw">${esc(r.eco)}</span>` : ""}</td>` +
      `<td class="c-speed">${esc(speedWord(r.speed, site))}${tc ? ` <span class="faint num">${esc(tc)}</span>` : ""}</td>` +
      `<td class="c-moves num">${movesOf(r.plies)}</td></tr>`;
  }
  drawBar() {
    const h = this.host, bar = h.$("[data-sbar]"), n = h.ticked.size, open = h.results.filter((r) => !r.inLibrary).length;
    const shape = `${n} ${open}`;
    if (bar.dataset.shape === shape) return;
    bar.dataset.shape = shape;
    bar.innerHTML = `<span class="sy-res-sel"><button class="inl" type="button" data-sall ${open ? "" : "disabled"} data-tip="${esc(t("sync.res.allTip"))}">${th("sync.res.all")}</button>` +
      `<button class="inl" type="button" data-snone ${n ? "" : "disabled"} data-tip="${esc(t("sync.res.noneTip"))}">${th("sync.res.none")}</button>` +
      `<span class="faint num">${th("sync.res.ticked", { n, count: num(n) })}</span></span>` +
      `<button class="do go" type="button" data-sadd ${n ? "" : "disabled"} data-tip="${esc(t("sync.res.addTip"))}">${n ? th("sync.res.add", { n, count: num(n) }) : th("sync.res.addNone")}</button>`;
  }
  tickAll(on) {
    const h = this.host;
    h.ticked = new Set(on ? h.results.filter((r) => !r.inLibrary).map((r) => r.id) : []);
    h.box.querySelectorAll("[data-stick]").forEach((b) => (b.checked = h.ticked.has(b.closest("tr").dataset.id)));
    this.drawBar();
  }
  addTicked() {
    if (this.host.ticked.size) this.add([...this.host.ticked]);
  }
  async add(ids) {
    const h = this.host;
    if (this.adding || !ids.length) return;
    this.adding = true;
    let res;
    try {
      res = await api("/api/search/add", { method: "POST", body: { ids } });
    } catch (err) {
      if (!h.signal.aborted) toast(err.message);
      return;
    } finally {
      this.adding = false;
    }
    if (h.signal.aborted) return;
    const set = new Set(ids);
    for (const r of h.results) if (set.has(r.id)) r.inLibrary = true;
    for (const id of ids) h.ticked.delete(id);
    this.draw(true);
    if (h.preview.id && set.has(h.preview.id)) h.preview.draw();
    const added = res?.added || 0, seen = res?.seen || 0;
    const words = [t("sync.res.added", { n: added, count: num(added) })];
    if (seen) words.push(t("sync.res.seen", { n: seen, count: num(seen) }));
    toast(words.join(" · "), { action: [t("sync.res.open"), () => app.go("library")] });
  }
}
