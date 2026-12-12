// AnalyseBook: Analyse's Book tab: the offline opening's name, then Lichess's explorer (M6): the games that reached
// this position, with each move's record, from the masters database or Lichess's own (signed in, filtered by speed
// and rating), the studies that reach it (BookStudy), and the sign-in line. A move's row plays it; hovering one
// draws it as an arrow. The answers are memoised per position and filters, and only the Book tab that's on show asks.
//
// It belongs to the view (host) and reads from it: host.fen, host.b, host.pv, host.peeking, host.dead,
// host.tabName, host.$(selector), host.lookup(fen) (the openings list, shared with the opening's name over the
// moves), and host.arrowsHere() / host.played(from, to, promotion). Imported only by views/analyse.js.
import { fairLocked, fairSentence } from "../state.js";
import { api, esc, stored } from "../ui.js";
import { Chess } from "../vendor/chess.js";
import { isStart, fenKey } from "../position.js";
import { resultText } from "../words.js";
import { BOOK_SPEEDS, BOOK_RATINGS, SPEEDS, RATINGS, SPEEDS_DEFAULT, RATINGS_DEFAULT, ratingSpan, storedList } from "../bookfilters.js";
import * as lichess from "../lichess.js";
import { rangeSlider } from "../range.js";
import { speedWord } from "./analyseheaders.js";
import { t, th, num } from "../i18n/i18n.js";

// the Book tab's choices, remembered by this browser: the database, and Lichess's filters
const BOOK_DB = "ericscastle.analyse.book.db";

export class BookTab {
  // study: the BookStudy for the studies and the Wikibooks page (analysestudy.js, the view makes it)
  constructor(host, study) {
    this.host = host;
    // the Book tab: its choices (remembered), the explorer's answers for them, and the Lichess account
    this.t = 0;             // the debounce
    this.seq = 0;           // which Book draw is current: a slow answer for an old one is dropped
    this.db = stored.text(BOOK_DB, "masters") === "lichess" ? "lichess" : "masters";
    this.speeds = storedList(BOOK_SPEEDS, SPEEDS_DEFAULT, SPEEDS);
    this.ratings = ratingSpan(storedList(BOOK_RATINGS, RATINGS_DEFAULT.map(String), RATINGS.map(String)).map(Number));
    this.memo = new Map();  // (db, position, filters) → a promise of the explorer's answer
    this.study = study;    // the Book tab's studies and Wikibooks page (analysestudy.js)
    this.last = null;       // { key, res }: the last answer shown (kept, dimmed, while the next one comes)
    this.sans = new Map();   // (fen, uci) → SAN, for the games lists
    this.account = null;    // the Lichess account view (GET /api/lichess/account), once per view
    this.accountOff = null; // the socket's account handler
    this.accountLoading = false;
  }

  // the position on show changed (or the tab was opened): ask after a pause, so stepping fast asks only the one stopped on
  draw() {
    clearTimeout(this.t);
    this.t = setTimeout(() => this.now(), 120);
  }
  cancel() {
    clearTimeout(this.t);
  }
  async now() {
    const h = this.host;
    clearTimeout(this.t);
    if (h.dead || !h.b || h.tabName !== "book") return;
    const box = h.$("[data-book]");
    if (fairLocked()) {
      // the book is an aid: nothing is asked or shown of the openings while a Lichess game is in progress
      this.seq++;
      if (box) box.innerHTML = `<p class="an-bk-say">${esc(fairSentence())}</p>`;
      return;
    }
    const want = h.fen, seq = ++this.seq, db = this.db;
    this.opening(want);
    this.watchAccount();
    if (this.account === null) this.loadAccount();
    if (!box) return;
    const key = this.key(db, want);
    box.innerHTML = this.controlsHTML() + this.panelHTML(key);
    this.mountRatings();
    this.study.show(h.$("[data-book-study]"), want, () => seq === this.seq && want === h.fen && h.tabName === "book");
    if (db === "lichess" && !this.signedIn()) return;  // the sign-in line; nothing is asked
    let res, err;
    try { res = await this.fetch(db, want); } catch (e) { err = e; }
    // a slow answer for an old position (or filters, or a tab left meanwhile) never overwrites the current one
    if (h.dead || want !== h.fen || seq !== this.seq || h.tabName !== "book") return;
    const body = h.$("[data-bk-body]");
    if (!body) return;
    body.classList.remove("is-loading");
    if (err) { body.innerHTML = `<p class="an-bk-say faint">${esc(err.message)}</p>`; return; }
    this.last = { key, res };
    body.innerHTML = this.bodyHTML(res);
  }
  // the opening's name block, from the openings list (as before the explorer)
  async opening(want) {
    const h = this.host;
    const l = await h.lookup(want);
    if (h.dead || want !== h.fen) return;
    const box = h.$("[data-book-open]");
    if (!box) return;
    let x;
    if (!l) x = `<p class="faint">${th("analyse.book.offline")}</p>`;
    else if (isStart(want)) x = `<p class="an-bk-name">${th("analyse.startPos")}</p><p class="faint">${th("analyse.book.startNote")}</p>`;
    else if (l.name) x = `<p class="an-bk-name"><span class="num an-eco">${esc(l.eco)}</span> ${esc(l.name)}</p><p class="faint">${th("analyse.book.named")}</p>`;
    else if (l.book) x = `<p class="an-bk-name">${th("analyse.book.in")}</p><p class="faint">${th("analyse.book.inNote")}</p>`;
    else x = `<p class="an-bk-name">${th("analyse.book.out")}</p><p class="faint">${th("analyse.book.outNote")}</p>`;
    box.innerHTML = x;
  }
  // one key for a request: the database, the position (counters dropped: the explorer ignores them) and the filters
  key(db, fen) {
    return db + "|" + fenKey(fen) + "|" + (db === "lichess" ? [...this.speeds].sort().join(",") + "|" + [...this.ratings].sort((a, b) => a - b).join(",") : "");
  }
  // the explorer's answer for a request, asked once: a promise is kept per key, also while it's in flight
  fetch(db, fen) {
    const key = this.key(db, fen);
    if (this.memo.has(key)) return this.memo.get(key);
    const q = new URLSearchParams({ db, fen: fenKey(fen) });
    if (db === "lichess") {
      q.set("speeds", [...this.speeds].sort().join(","));
      q.set("ratings", [...this.ratings].sort((a, b) => a - b).join(","));
    }
    const p = api("/api/explorer?" + q.toString()).catch((err) => { this.memo.delete(key); throw err; });
    this.memo.set(key, p);
    return p;
  }
  // the database switch and (for Lichess) the filters
  controlsHTML() {
    const db = this.db;
    const chip = (attr, value, on, label) => `<button class="an-bk-chip" type="button" ${attr}="${esc(value)}" aria-pressed="${on}">${esc(label)}</button>`;
    let h = `<div class="an-bk-open" data-book-open aria-live="polite"></div>
      <div class="an-bk-study" data-book-study></div>
      <div class="an-bk-dbs" role="group" aria-label="${esc(t("analyse.book.database"))}">
      <button class="an-bk-db" type="button" data-db="masters" aria-pressed="${db === "masters"}">${th("analyse.book.masters")}</button>
      <button class="an-bk-db" type="button" data-db="lichess" aria-pressed="${db === "lichess"}">${th("analyse.book.lichess")}</button>
    </div>`;
    if (db === "lichess") h += `<div class="an-bk-filters">
      <p class="an-bk-frow"><span class="label faint">${th("analyse.book.speeds")}</span><span class="an-bk-chips">${SPEEDS.map((sp) => chip("data-speed", sp, this.speeds.includes(sp), speedWord(sp))).join("")}</span></p>
      <div class="an-bk-frow an-bk-rating"><span class="label faint">${th("analyse.book.ratings")}</span><span class="an-bk-range" data-bk-range></span></div>
    </div>`;
    return h;
  }
  // the rating bands as a range over Lichess's bands, mounted in the controls' place (drawn again with them, so a new
  // slider each time). Picking asks the explorer once, when the thumb is let go (change, not input).
  mountRatings() {
    const host = this.host.$("[data-bk-range]");
    if (!host) return;
    const top = RATINGS[RATINGS.length - 1];
    const sl = rangeSlider({ kind: "rating", min: RATINGS[0], max: top, stops: RATINGS, openEnds: true, typed: false, lo: Math.min(...this.ratings), hi: Math.max(...this.ratings),
      label: t("analyse.book.ratings"), format: (n) => (n === top ? n + "+" : String(n)) });
    sl.addEventListener("change", () => {
      const v = sl.value;
      this.ratings = ratingSpan(RATINGS.filter((n) => n >= (v.lo ?? RATINGS[0]) && n <= (v.hi ?? top)));
      stored.setText(BOOK_RATINGS, this.ratings.join(","));
      this.now();
    });
    host.appendChild(sl);
  }
  // the table (the last one, dimmed, while another comes) or the sign-in line
  panelHTML(key) {
    if (this.db === "lichess" && this.account === null) return `<div class="an-bk-body is-loading" data-bk-body><p class="faint" aria-live="polite">…</p></div>`;
    if (this.db === "lichess" && !this.signedIn()) return `<div class="an-bk-signin">
      <p class="faint">${th("analyse.book.signInLine")}</p>
      <p class="row"><a class="bk" href="#/settings/lichess">${th("analyse.book.signInGo")}</a></p></div>`;
    if (this.last) return `<div class="an-bk-body${this.last.key === key ? "" : " is-loading"}" data-bk-body>${this.bodyHTML(this.last.res)}</div>`;
    return `<div class="an-bk-body is-loading" data-bk-body><p class="faint" aria-live="polite">…</p></div>`;
  }
  bodyHTML(r) {
    const moves = r.moves || [], shown = moves.reduce((n, m) => n + m.white + m.draws + m.black, 0);
    const all = r.white + r.draws + r.black || shown;  // the shares are of the whole position, not only the moves shown
    const rows = moves.map((m) => {
      const n = m.white + m.draws + m.black, share = all ? Math.round(100 * n / all) : 0;
      return `<tr class="an-bk-row" tabindex="0" data-uci="${esc(m.uci)}">
        <th scope="row" class="an-bk-mv">${esc(m.san)}</th>
        <td class="an-bk-gn num">${num(n)} <span class="faint">${num(share)}%</span></td>
        <td class="an-bk-barcell">${barHTML(m.white, m.draws, m.black)}</td>
        <td class="an-bk-rt num faint">${m.averageRating ? m.averageRating : "–"}</td>
      </tr>`;
    }).join("");
    // the whole position: the explorer's totals, and the moves' ratings weighted by their games
    const played = moves.reduce((n, m) => n + (m.averageRating ? (m.white + m.draws + m.black) : 0), 0);
    const rated = moves.reduce((n, m) => n + (m.averageRating ? m.averageRating * (m.white + m.draws + m.black) : 0), 0);
    const table = moves.length ? `<table class="an-bk-table">
      <thead><tr><th scope="col">${th("analyse.book.move")}</th><th scope="col">${th("analyse.book.games")}</th><th scope="col"><span class="sr">${th("analyse.book.results")}</span></th><th scope="col">${th("analyse.book.rating")}</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr class="an-bk-total">
        <th scope="row">${th("analyse.book.total")}</th>
        <td class="an-bk-gn num">${num(r.white + r.draws + r.black)}</td>
        <td class="an-bk-barcell">${barHTML(r.white, r.draws, r.black)}</td>
        <td class="an-bk-rt num faint">${played ? Math.round(rated / played) : "–"}</td>
      </tr></tfoot></table>` : `<p class="an-bk-say faint">${th("analyse.book.noGames")}</p>`;
    return table + this.gamesHTML(r);
  }
  gamesHTML(r) {
    const group = (games, heading) => games.length ? `<h3 class="an-bk-gh label faint">${esc(heading)}</h3>
      <ol class="an-bk-games">${games.map((g) => this.gameHTML(g)).join("")}</ol>` : "";
    const top = this.db === "masters" ? (r.topGames || []).slice(0, 8) : (r.topGames || []);  // masters sends 15; 8 fit
    return group(top, t("analyse.book.top")) + (this.db === "lichess" ? group(r.recentGames || [], t("analyse.book.recent")) : "");
  }
  // one game: White (rating) – Black (rating), the result, the year or month and the move from here. It opens in
  // Other games, in top mode from this position, previewed.
  gameHTML(g) {
    const res = g.winner == null ? "1/2-1/2" : g.winner === "white" ? "1-0" : "0-1";
    const san = this.sanAt(g.uci);
    // masters names the year, Lichess's games their month
    const when = this.db === "lichess" ? g.month || (g.year ? String(g.year) : "") : g.year ? String(g.year) : g.month || "";
    const side = (p) => `<span class="an-bk-gp">${esc(p.name || "?")}${p.rating ? ` <span class="faint num">${p.rating}</span>` : ""}</span>`;
    const inner = `${side(g.white)}<span class="an-bk-gdash faint" aria-hidden="true">–</span>${side(g.black)}
      <span class="an-bk-gres num">${esc(resultText(res))}</span>
      ${when ? `<span class="an-bk-gwhen faint num">${esc(when)}</span>` : ""}
      ${san ? `<span class="an-bk-gsan">${esc(san)}</span>` : ""}`;
    const href = g.id ? `#/explorer/top/${this.db}/${encodeURIComponent(this.host.fen)}/${encodeURIComponent(g.id)}` : "";
    return `<li>${href
      ? `<a class="an-bk-game" href="${href}" data-tip="${esc(t("analyse.book.openTip"))}">${inner}</a>`
      : `<div class="an-bk-game">${inner}</div>`}</li>`;
  }
  // the SAN of a move at the cursor's position (the explorer sends UCI)
  sanAt(uci) {
    const fen = this.host.fen, key = fen + "|" + uci;
    if (this.sans.has(key)) return this.sans.get(key);
    let san = "";
    try {
      const p = uciParts(uci), pos = new Chess(fen), mv = pos.move({ from: p.from, to: p.to, promotion: p.promotion });
      san = mv ? mv.san : "";
    } catch { /* not a legal move here: no words */ }
    this.sans.set(key, san);
    return san;
  }
  switchDB(db = this.db === "masters" ? "lichess" : "masters") {
    if (db !== "masters" && db !== "lichess") return;
    this.db = db;
    stored.setText(BOOK_DB, db);
    this.now();
  }
  toggleSpeed(value) {
    const list = this.speeds;
    const i = list.indexOf(value);
    if (i < 0) list.push(value);
    else if (list.length > 1) list.splice(i, 1);  // at least one stays on
    else return;
    stored.setText(BOOK_SPEEDS, list.join(","));
    this.now();
  }
  // the sign-in, once per view over HTTP, then kept current by the socket
  async loadAccount() {
    const h = this.host;
    if (this.accountLoading) return;
    this.accountLoading = true;
    this.account = await lichess.loadAccount();
    this.accountLoading = false;
    if (!h.dead && h.tabName === "book") this.draw();
  }
  watchAccount() {
    const h = this.host;
    if (this.accountOff) return;
    this.accountOff = lichess.onAccount((m) => {
      this.account = m;
      if (!h.dead && h.tabName === "book") this.now();
    });
  }
  signedIn() { return lichess.signedIn(this.account); }
  // a row hovered or focused: its move as an arrow (the user's own colour, straight), then the cursor's arrows back.
  // A preview or a peek owns the board, so it's left alone.
  arrow(uci) {
    const h = this.host;
    if (!h.b || h.dead || h.pv || h.peeking) return;
    if (!uci) { h.arrowsHere(); return; }
    const p = uciParts(uci);
    h.b.arrows([{ from: p.from, to: p.to, colour: "ink" }]);
  }
  destroy() {
    clearTimeout(this.t);
    if (this.accountOff) { this.accountOff(); this.accountOff = null; }
  }
}

// the explorer's UCI move as the board's from / to / promotion. Castling may come as the king's move (e1g1) or to the
// rook's square (e1h1); played() wants the king's.
export function uciParts(uci) {
  const from = uci.slice(0, 2), to = uci.slice(2, 4), promotion = uci.slice(4, 5) || undefined;
  const castle = { e1h1: "g1", e1a1: "c1", e8h8: "g8", e8a8: "c8" };
  return { from, to: castle[from + to] || to, promotion };
}

// a White / draw / Black bar, in the three ink tones, with the share inside when a part has room
function barHTML(white, draws, black) {
  const n = white + draws + black;
  if (!n) return `<span class="an-bk-bar" aria-hidden="true"></span>`;
  const seg = (cls, v) => {
    const p = (100 * v) / n;
    return `<i class="an-bk-seg ${cls}" style="width:${p.toFixed(3)}%">${p >= 12 ? `<span>${num(Math.round(p))}%</span>` : ""}</i>`;
  };
  const label = t("analyse.book.bar", { white: Math.round((100 * white) / n), draws: Math.round((100 * draws) / n), black: Math.round((100 * black) / n) });
  return `<span class="an-bk-bar" role="img" aria-label="${esc(label)}">${seg("an-bk-w", white)}${seg("an-bk-d", draws)}${seg("an-bk-b", black)}</span>`;
}
