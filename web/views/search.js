// Other games (the Explorer's third section): a search of any player's games on Lichess or Chess.com, or the opening
// explorer's top games from a position, to pick some and add them to the library. Not a sync: nothing is kept in
// step, and only the games ticked are saved.
//
// The form has two tabs (remembered): Search by name (the site, the username (needed), the dates (a range slider), the
// speeds (chips; none = all), rated or casual, the opponent, the opening (the whole openings table suggested as you
// type, /api/openings/suggest) and both players' rating ranges (range sliders)) and Search by position (a board to
// play moves on from the start, or a pasted FEN, with its opening's name, and a source: Masters, Lichess (its speeds
// and rating bands, shared with the Book tab), or A player's games (site, username, dates, speeds)). Its last params
// are kept per browser. One search runs
// at a time for the whole app (POST /api/search); the socket's {t:"search"} messages say how far it's got, and the
// results are fetched in steps (GET /api/search?offset=n, at most every 500 ms while it runs, and once at the end).
// The results come from the server, so they're there on arrival.
//
// The results: a table like the library's, a checkbox on each row (a game in the library already says so and can't
// be ticked), Select all / None, and + Add 12 games to the library (POST /api/search/add). Clicking a row previews
// the game beside the table (below it when narrow): a board stepping through the moves (← →), its move list, the
// players and result, and + Add this game.
import { S, app } from "../state.js";
import { api, el, esc, toast, dropdown, combobox, withKey, stored } from "../ui.js";
import { MONTHS, longDate, movesOf, resultText, scoreBox, shortDate, speedName, tcText } from "../words.js";
import { rangeSlider, nowMonth } from "../range.js";
import { socket } from "../socket.js";
import { Board } from "../board/board.js";
import { MoveList } from "../analysis/movelist.js";
import { Chess } from "../vendor/chess.js";
import { START, checkPosition, checkSquare, pinned, startPly } from "../position.js";
import { SITES, mmss } from "../accounts.js";
import * as lichess from "../lichess.js";
import { t, th, num } from "../i18n/i18n.js";

const KEEP = "ericscastle.search";  // the form's last params, per browser
const SEP = t("app.listSep");  // between the parts of a progress line, as this language writes it
const SPEEDS = {
  lichess: ["ultrabullet", "bullet", "blitz", "rapid", "classical", "correspondence"],
  chesscom: ["bullet", "blitz", "rapid", "correspondence"],  // Chess.com's daily is the speed word correspondence
};
// top games share the Book tab's Lichess filters, remembered under its keys
const BOOK_SPEEDS = "ericscastle.analyse.book.speeds";
const BOOK_RATINGS = "ericscastle.analyse.book.ratings";
const RATINGS = [0, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500];
// the month each site's games start: Lichess June 2010, Chess.com January 2007 (as months since 1970)
const LAUNCH = { lichess: 2010 * 12 + 5, chesscom: 2007 * 12 };
const SOURCES = ["masters", "lichess", "player"];
const SPEEDS_DEFAULT = ["bullet", "blitz", "rapid", "classical"];
const RATINGS_DEFAULT = [1600, 1800, 2000, 2200, 2500];
const RUNNING = new Set(["running", "waiting"]);
const FINAL = new Set(["done", "error", "cancelled"]);
const FETCH_MS = 500;   // while a search runs, its results are fetched at most this often
const SUGGEST = 20;     // openings suggested as you type

const speedWord = (s, site) => speedName(s, site) || s;
// a FEN without its halfmove and fullmove counters (the explorer ignores them)
const fenKey = (fen) => String(fen || "").trim().split(/\s+/).slice(0, 4).join(" ");
// "Mar 2023": the oldest game's month the search has looked at
const monthYear = (iso) => {
  const d = new Date(iso || "");
  if (!isFinite(d)) return "";
  return t("app.date.my", { month: MONTHS[d.getUTCMonth()], y: d.getUTCFullYear() });
};

function loadKept() {
  const p = stored.get(KEEP, null);
  return p && typeof p === "object" ? p : {};
}

// a remembered filter list (the Book tab's speeds, ratings): only the known values, and never empty
function storedList(key, fallback, all) {
  const got = stored.text(key, fallback.join(",")).split(",").map((v) => v.trim()).filter((v) => all.includes(v));
  return got.length ? got : fallback.slice();
}

export class Search {
  constructor(box, signal) {
    this.box = box;
    this.signal = signal;
    this.state = null;        // the search's newest State (null: none since the app started)
    this.results = [];        // its results so far, newest first
    this.resultsSeq = 0;      // the results list's generation: an older fetch's answer is dropped
    this.ticked = new Set();  // ids ticked to add
    this.pre = null;          // the game previewed: { id, game, ply }
    this.timers = {};
    this.fetching = false;
    this.lastFetch = 0;
    this.account = null;      // the Lichess account (null: not read yet)
    this.wantRef = "";        // the explorer game id to preview as soon as it arrives (a #/explorer/top/… address)
    const kept = loadKept();
    // the tab and source: the new fields, or an old kept form (kind "top" was the position tab, "" the name tab)
    const tab = kept.tab === "position" || kept.tab === "name" ? kept.tab : kept.kind === "top" ? "position" : "name";
    const source = SOURCES.includes(kept.source) ? kept.source : kept.kind === "top" ? (kept.db === "lichess" ? "lichess" : "masters") : "masters";
    this.p = {
      tab, source,
      site: SITES[kept.site] ? kept.site : "lichess", user: kept.user || "", from: kept.from || "", to: kept.to || "",
      speeds: Array.isArray(kept.speeds) ? kept.speeds : [], rated: ["", "rated", "casual"].includes(kept.rated) ? kept.rated : "",
      opponent: kept.opponent || "", opening: kept.opening || "",
      rating: { min: kept.rating?.min || 0, max: kept.rating?.max || 0 }, oppRating: { min: kept.oppRating?.min || 0, max: kept.oppRating?.max || 0 },
    };
    this.topSpeeds = storedList(BOOK_SPEEDS, SPEEDS_DEFAULT, SPEEDS.lichess);
    this.topRatings = storedList(BOOK_RATINGS, RATINGS_DEFAULT.map(String), RATINGS.map(String)).map(Number);
    // the position: a start (the start position, or a pasted FEN) and the moves played on from it
    this.pos = { base: START, moves: [], names: [] };
    if (kept.pos?.base) {
      const c = checkPosition(kept.pos.base);
      if (c.ok) this.pos.base = c.fen;
    }
    this.chess = new Chess(this.pos.base);
    for (const m of Array.isArray(kept.pos?.moves) ? kept.pos.moves : []) {
      try { this.chess.move(m); this.pos.moves.push(m); } catch { break; }
    }
    this.draw();
    this.bind();
    this.listen();
    this.watchAccount();
    this.load();
    this.accountP = this.loadAccount();
    signal.addEventListener("abort", () => {
      for (const k in this.timers) { clearTimeout(this.timers[k]); clearInterval(this.timers[k]); }
      this.board?.destroy();
      this.preBoard?.destroy();
      this.ml?.destroy();
    });
  }

  // ── the page ──
  draw() {
    const fld = (name, label, ph, tip, cls = "") => `<label class="lib-f sy-f ${cls}"><span class="label faint lib-f-l">${th(label)}</span>
      <input class="field lib-in" name="${name}" type="search" spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="${esc(t(ph))}" data-tip="${esc(t(tip))}"></label>`;
    const rangeHost = (name, label, tip) => `<div class="lib-f sy-f sy-f-range" data-tip="${esc(t(tip))}"><span class="label faint lib-f-l">${th(label)}</span><span data-range="${name}"></span></div>`;
    const pos = this.p.tab === "position";
    this.box.innerHTML = `
      <p class="lede sy-note">${th("sync.find.note")}</p>
      <form class="sy-form" data-sform autocomplete="off" novalidate>
        <div class="sy-tabs an-tabs" role="tablist" aria-label="${esc(t("sync.find.tabs"))}">
          <button class="an-tab" type="button" role="tab" id="sy-tab-name" aria-controls="sy-panel-name" data-tab-btn="name" aria-selected="${!pos}" data-tip="${esc(withKey(t("sync.find.tabName"), "Shift+N"))}">${th("sync.find.tabName")}</button>
          <button class="an-tab" type="button" role="tab" id="sy-tab-position" aria-controls="sy-panel-position" data-tab-btn="position" aria-selected="${pos}" data-tip="${esc(withKey(t("sync.find.tabPosition"), "Shift+P"))}">${th("sync.find.tabPosition")}</button>
        </div>

        <div class="sy-panel sy-panel-name" id="sy-panel-name" role="tabpanel" aria-labelledby="sy-tab-name" data-panel-name ${pos ? "hidden" : ""}>
          <div class="sy-row">
            <div class="lib-f sy-f"><span class="label faint lib-f-l" id="sy-l-site">${th("sync.find.site")}</span><span data-slot="site"></span></div>
            ${fld("user", "sync.find.user", "sync.find.userPlaceholder", "sync.find.userTip", "sy-f-user")}
          </div>
          ${rangeHost("nameDate", "sync.find.dates", "sync.find.fromTip")}
          <div class="lib-f sy-f sy-f-speeds"><span class="label faint lib-f-l" id="sy-l-speeds">${th("sync.find.speeds")}</span>
            <span class="sy-chips" role="group" aria-labelledby="sy-l-speeds" data-tip="${esc(withKey(t("sync.find.speedsTip"), "f"))}" data-chips></span></div>
          <div class="sy-row">
            <div class="lib-f sy-f"><span class="label faint lib-f-l" id="sy-l-rated">${th("sync.find.rated")}</span><span data-slot="rated"></span></div>
            ${fld("opponent", "sync.find.opponent", "sync.find.opponentPlaceholder", "sync.find.opponentTip")}
            ${fld("opening", "sync.find.opening", "sync.find.openingPlaceholder", "sync.find.openingTip", "sy-f-opening")}
          </div>
          <div class="sy-row">
            ${rangeHost("nameRating", "sync.find.rating", "sync.find.ratingTip")}
            ${rangeHost("nameOppRating", "sync.find.oppRating", "sync.find.oppRatingTip")}
          </div>
          <p class="sy-go"><button class="do go" type="submit" data-sgo data-tip="${esc(withKey(t("sync.find.goTip"), "Enter"))}">${th("sync.find.go")}</button>
            <span class="faint sy-slow" data-slow></span></p>
          <p class="plr-bad sy-say" data-ssay role="alert" hidden></p>
        </div>

        <div class="sy-panel sy-panel-position" id="sy-panel-position" role="tabpanel" aria-labelledby="sy-tab-position" data-panel-position ${pos ? "" : "hidden"}>
          <div class="sy-pos-grid">
            <div class="sy-pos-board-col">
              <div class="sy-pos-board" data-posboard role="group" aria-labelledby="sy-pos-h"></div>
            </div>
            <div class="sy-pos-ctl">
              <div class="lib-f sy-f"><span class="label faint lib-f-l" id="sy-pos-h">${th("sync.find.source")}</span>
                <span class="an-bk-dbs sy-src" role="group" aria-labelledby="sy-pos-h">
                  <button class="an-bk-db" type="button" data-src="masters" aria-pressed="${this.p.source === "masters"}">${th("analyse.book.masters")}</button>
                  <button class="an-bk-db" type="button" data-src="lichess" aria-pressed="${this.p.source === "lichess"}">${th("analyse.book.lichess")}</button>
                  <button class="an-bk-db" type="button" data-src="player" aria-pressed="${this.p.source === "player"}">${th("sync.find.playersGames")}</button>
                </span></div>
              <div class="sy-src-filters" data-src-filters="lichess" ${this.p.source === "lichess" ? "" : "hidden"}>
                <div class="lib-f sy-f sy-f-speeds"><span class="label faint lib-f-l" id="sy-l-top-speeds">${th("analyse.book.speeds")}</span>
                  <span class="sy-chips" role="group" aria-labelledby="sy-l-top-speeds" data-top-chips></span></div>
                <div class="lib-f sy-f sy-f-range"><span class="label faint lib-f-l" id="sy-l-top-ratings">${th("analyse.book.ratings")}</span><span data-range="topRatings"></span></div>
                <div data-top-signin hidden></div>
              </div>
              <div class="sy-src-filters" data-src-filters="player" ${this.p.source === "player" ? "" : "hidden"}>
                <div class="sy-row">
                  <div class="lib-f sy-f"><span class="label faint lib-f-l" id="sy-l-psite">${th("sync.find.site")}</span><span data-slot="psite"></span></div>
                  <label class="lib-f sy-f sy-f-user"><span class="label faint lib-f-l">${th("sync.find.user")}</span>
                    <input class="field lib-in" name="puser" type="search" spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="${esc(t("sync.find.userPlaceholder"))}" data-tip="${esc(t("sync.find.userTip"))}"></label>
                </div>
                ${rangeHost("posDate", "sync.find.dates", "sync.find.fromTip")}
                <div class="lib-f sy-f sy-f-speeds"><span class="label faint lib-f-l" id="sy-l-pspeeds">${th("sync.find.speeds")}</span>
                  <span class="sy-chips" role="group" aria-labelledby="sy-l-pspeeds" data-chips-pos></span></div>
              </div>
              <p class="sy-pos-name" data-posname aria-live="polite"></p>
              <input class="field num sy-pos-fen" name="fen" spellcheck="false" autocomplete="off" placeholder="${esc(t("sync.pos.fenPlaceholder"))}" aria-label="${esc(t("sync.pos.fen"))}" data-tip="${esc(t("sync.pos.fenTip"))}">
              <p class="plr-bad sy-pos-bad" data-posbad role="alert" hidden></p>
              <p class="row sy-pos-acts"><button class="bk" type="button" data-posback data-tip="${esc(withKey(t("sync.pos.backTip"), "Backspace"))}">${th("sync.pos.back")}</button><button class="bk" type="button" data-posclear data-tip="${esc(withKey(t("sync.pos.clearTip"), "Delete"))}">${th("sync.pos.clear")}</button></p>
              <p class="faint sy-pos-note">${th("sync.pos.note")}</p>
              <p class="sy-go"><button class="do go" type="submit" data-sgo-pos data-tip="${esc(withKey(t("sync.find.goTip"), "Enter"))}">${th("sync.find.go")}</button>
                <span class="faint sy-slow" data-slow-pos></span></p>
              <p class="plr-bad sy-say" data-ssay-pos role="alert" hidden></p>
            </div>
          </div>
        </div>
      </form>
      <div class="sy-prog" data-sprog hidden></div>
      <div class="sy-res" data-sres hidden>
        <div class="sy-res-main">
          <div class="sy-res-bar" data-sbar></div>
          <p class="faint sy-capped" data-scapped hidden></p>
          <div class="lib-scroll"><table class="sy-table"><thead><tr>
            <th class="c-pick"><span class="sr">${th("sync.res.pick")}</span></th><th>${th("library.col.date")}</th><th class="c-w">${th("app.white")}</th>
            <th class="c-score">${th("library.col.result")}</th><th class="c-b">${th("app.black")}</th>
            <th>${th("library.col.opening")}</th><th class="c-speed">${th("library.col.speed")}</th><th class="c-moves num">${th("library.col.moves")}</th>
          </tr></thead><tbody data-srows></tbody></table></div>
        </div>
        <aside class="sy-pre" data-spre hidden aria-labelledby="sy-pre-h"></aside>
      </div>`;
    const $ = (s) => this.box.querySelector(s);
    this.$ = $;
    this.form = $("[data-sform]");
    const signal = this.signal;
    this.site = dropdown(Object.entries(SITES).map(([value, text]) => ({ value, text })), this.p.site, { name: t("sync.find.site"), cls: "lib-dd" });
    this.site.setAttribute("aria-labelledby", "sy-l-site");
    $('[data-slot="site"]').replaceWith(this.site);
    this.pSite = dropdown(Object.entries(SITES).map(([value, text]) => ({ value, text })), this.p.site, { name: t("sync.find.site"), cls: "lib-dd" });
    this.pSite.setAttribute("aria-labelledby", "sy-l-psite");
    $('[data-slot="psite"]').replaceWith(this.pSite);
    const rated = [{ value: "", text: t("sync.find.ratedAny") }, { value: "rated", text: t("sync.find.ratedYes") }, { value: "casual", text: t("sync.find.ratedNo") }];
    this.rated = dropdown(rated, this.p.rated, { name: t("sync.find.rated"), cls: "lib-dd" });
    this.rated.setAttribute("aria-labelledby", "sy-l-rated");
    $('[data-slot="rated"]').replaceWith(this.rated);
    this.inUser = this.form.elements.user;
    this.inPUser = this.form.elements.puser;
    this.inOpponent = this.form.elements.opponent;
    this.openingInput = this.form.elements.opening;
    this.inUser.value = this.inPUser.value = this.p.user;
    this.inOpponent.value = this.p.opponent;
    this.openingInput.value = this.p.opening;
    this.openingBox = combobox(this.openingInput, { suggest: (q) => this.suggest(q), pick: (v) => { this.p.opening = v; this.keep(); } });
    // the ranges: dates (both tabs, one state), the name tab's two ratings, and Lichess's rating bands (the Book tab's)
    this.nameDate = rangeSlider({ kind: "date", min: LAUNCH[this.p.site], max: nowMonth(), openEnds: true, typed: true, lo: this.p.from || null, hi: this.p.to || null, label: t("sync.find.dates") });
    this.posDate = rangeSlider({ kind: "date", min: LAUNCH[this.p.site], max: nowMonth(), openEnds: true, typed: true, lo: this.p.from || null, hi: this.p.to || null, label: t("sync.find.dates") });
    $('[data-range="nameDate"]').appendChild(this.nameDate);
    $('[data-range="posDate"]').appendChild(this.posDate);
    for (const [slider, other] of [[this.nameDate, this.posDate], [this.posDate, this.nameDate]]) {
      slider.addEventListener("change", () => {
        const v = slider.value;
        this.p.from = v.lo || ""; this.p.to = v.hi || "";
        other.set(this.p.from || null, this.p.to || null);
        this.keep();
      }, { signal });
    }
    this.nameRating = rangeSlider({ kind: "rating", min: 400, max: 3000, step: 50, openEnds: true, typed: true, lo: this.p.rating.min || null, hi: this.p.rating.max || null, label: t("sync.find.rating") });
    this.nameOppRating = rangeSlider({ kind: "rating", min: 400, max: 3000, step: 50, openEnds: true, typed: true, lo: this.p.oppRating.min || null, hi: this.p.oppRating.max || null, label: t("sync.find.oppRating") });
    $('[data-range="nameRating"]').appendChild(this.nameRating);
    $('[data-range="nameOppRating"]').appendChild(this.nameOppRating);
    this.nameRating.addEventListener("change", () => { const v = this.nameRating.value; this.p.rating = { min: v.lo || 0, max: v.hi || 0 }; this.keep(); }, { signal });
    this.nameOppRating.addEventListener("change", () => { const v = this.nameOppRating.value; this.p.oppRating = { min: v.lo || 0, max: v.hi || 0 }; this.keep(); }, { signal });
    const bandLo = Math.min(...this.topRatings), bandHi = Math.max(...this.topRatings);
    this.topRating = rangeSlider({ kind: "rating", min: RATINGS[0], max: RATINGS[RATINGS.length - 1], stops: RATINGS, openEnds: true, typed: false, lo: bandLo, hi: bandHi, label: t("analyse.book.ratings"), format: (n) => (n === RATINGS[RATINGS.length - 1] ? n + "+" : String(n)) });
    $('[data-range="topRatings"]').appendChild(this.topRating);
    this.topRating.addEventListener("change", () => {
      const v = this.topRating.value, low = v.lo ?? RATINGS[0], high = v.hi ?? RATINGS[RATINGS.length - 1];
      this.topRatings = RATINGS.filter((n) => n >= low && n <= high);
      stored.setText(BOOK_RATINGS, this.topRatings.join(","));
      this.slowHint();
    }, { signal });
    this.chips();
    this.topChips();
    this.drawTabs();
    this.drawSource();
    this.drawPosBoard();
  }

  // the speed chips for the site: pressed or not (none pressed: every speed), in both tabs' sets
  chips() {
    const site = this.p.site;
    this.p.speeds = this.p.speeds.filter((s) => SPEEDS[site].includes(s));
    const chip = (s, attr) => `<button class="sy-chip" type="button" ${attr}="${s}" aria-pressed="${this.p.speeds.includes(s)}">${esc(speedWord(s, site))}</button>`;
    const name = this.$("[data-chips]"), player = this.$("[data-chips-pos]");
    if (name) name.innerHTML = SPEEDS[site].map((s) => chip(s, "data-speed")).join("");
    if (player) player.innerHTML = SPEEDS[site].map((s) => chip(s, "data-speed-pos")).join("");
    this.slowHint();
  }
  // the hint under Search: Lichess's pace without a sign-in. Signed in it no longer applies, so it goes (and a top
  // search asks only for a handful of games, so it says nothing there unless it is Lichess's own pace).
  slowHint() {
    const name = this.$("[data-slow]"), pos = this.$("[data-slow-pos]");
    if (name) {
      name.hidden = this.p.site === "lichess" && this.signedIn();
      name.textContent = t(this.p.site === "lichess" ? "sync.find.slow" : "sync.find.slowChesscom");
    }
    if (!pos) return;
    if (this.p.source === "masters") { pos.hidden = true; return; }
    if (this.p.source === "lichess") {
      pos.hidden = this.signedIn();
      pos.textContent = t("sync.find.slow");
      return;
    }
    pos.hidden = this.p.site === "lichess" && this.signedIn();
    pos.textContent = t(this.p.site === "lichess" ? "sync.find.slow" : "sync.find.slowChesscom");
  }

  // ── top games: Lichess's speed chips (the Book tab's, kept under its keys) ──
  topChips() {
    const speeds = this.$("[data-top-chips]");
    if (!speeds) return;
    speeds.innerHTML = SPEEDS.lichess.map((s) => `<button class="sy-chip" type="button" data-top-speed="${s}" aria-pressed="${this.topSpeeds.includes(s)}">${esc(speedWord(s, "lichess"))}</button>`).join("");
  }
  // the sign-in line (and the Search button's state) for Lichess top games while signed out
  topSignin() {
    const box = this.$("[data-top-signin]");
    if (!box) return;
    const need = this.p.tab === "position" && this.p.source === "lichess" && this.account !== null && !this.signedIn();
    box.hidden = !need;
    box.innerHTML = need ? `<p class="faint">${th("analyse.book.signInLine")}</p>
      <p class="row"><a class="bk" href="#/settings/lichess">${th("analyse.book.signInGo")}</a></p>` : "";
    const go = this.$("[data-sgo-pos]");
    if (go) go.disabled = this.p.tab === "position" && this.p.source === "lichess" && !this.signedIn();
  }
  signedIn() { return lichess.signedIn(this.account); }
  async loadAccount() {
    this.account = await lichess.loadAccount(this.signal);
    if (this.signal.aborted) return;
    this.slowHint();
    this.topSignin();
  }
  watchAccount() {
    const off = lichess.onAccount((m) => {
      this.account = m;
      this.slowHint();
      this.topSignin();
    });
    this.signal.addEventListener("abort", off);
  }
  // the tab on show: Search by name, or Search by position
  drawTabs() {
    const pos = this.p.tab === "position";
    for (const b of this.box.querySelectorAll("[data-tab-btn]")) b.setAttribute("aria-selected", String((b.dataset.tabBtn === "position") === pos));
    this.$("[data-panel-name]").hidden = pos;
    this.$("[data-panel-position]").hidden = !pos;
    this.say("");
  }
  setTab(tab) {
    this.p.tab = tab === "position" ? "position" : "name";
    this.wantRef = "";
    this.wantID = 0;
    this.keep();
    this.drawTabs();
    if (this.p.tab === "position") this.posShow(false);
  }
  // the position tab's source: Masters, Lichess, or a player's games
  drawSource() {
    for (const b of this.box.querySelectorAll("[data-src]")) b.setAttribute("aria-pressed", String(b.dataset.src === this.p.source));
    for (const box of this.box.querySelectorAll("[data-src-filters]")) box.hidden = box.dataset.srcFilters !== this.p.source;
    this.topChips();
    this.topSignin();
    this.slowHint();
  }
  setSource(src) {
    this.p.source = SOURCES.includes(src) ? src : "masters";
    this.wantRef = "";
    this.wantID = 0;
    this.keep();
    this.say("");
    this.drawSource();
  }

  // ── the position: a small board (the app's), moves from the start or a pasted FEN, the opening's name ──
  drawPosBoard() {
    this.board = new Board(this.$("[data-posboard]"), {
      coords: false,
      legalDots: S.settings?.legalDots ?? true,
      interactive: true,
      movable: "both",
      dests: (sq) => this.chess.moves({ square: sq, verbose: true }).map((m) => m.to),
      pinned: (sq) => pinned(this.chess, sq),
      onMove: (from, to, promotion) => this.posMove(from, to, promotion),
      promote: S.settings?.autoQueen ? () => "q" : undefined,
      userArrows: false,
    });
    this.posShow(false);
  }
  posMove(from, to, promotion) {
    let mv;
    try {
      mv = this.chess.move({ from, to, promotion });
    } catch {
      return false;
    }
    this.pos.moves.push(mv.san);
    this.posBad("");
    this.posShow(true, [mv.from, mv.to]);
    this.keep();
  }
  posBack() {
    if (!this.pos.moves.length) return;
    this.pos.moves.pop();
    this.pos.names.length = Math.min(this.pos.names.length, this.pos.moves.length + 1);
    this.chess = new Chess(this.pos.base);
    for (const m of this.pos.moves) this.chess.move(m);
    const h = this.chess.history({ verbose: true }).pop();
    this.posShow(true, h ? [h.from, h.to] : null);
    this.keep();
  }
  posClear() {
    this.pos = { base: START, moves: [], names: [] };
    this.chess = new Chess();
    this.form.elements.fen.value = "";
    this.posBad("");
    this.posShow(true);
    this.keep();
  }
  posFen(raw) {
    if (!raw.trim()) return this.posClear();
    const c = checkPosition(raw);
    if (!c.ok) return this.posBad(c.error);
    this.posBad("");
    this.pos = { base: c.fen, moves: [], names: [] };
    this.chess = new Chess(c.fen);
    this.posShow(true);
    this.keep();
  }
  posBad(text) {
    const p = this.$("[data-posbad]");
    p.hidden = !text;
    p.textContent = text;
    this.form.elements.fen.setAttribute("aria-invalid", String(!!text));
  }
  // the search's FEN: "" for any position (the start with no moves)
  posValue() {
    return this.pos.base === START && !this.pos.moves.length ? "" : this.chess.fen();
  }
  posShow(animate, lastMove = null) {
    const fen = this.chess.fen(), any = !this.posValue();
    this.board.set(fen, { lastMove, check: checkSquare(this.chess), animate });
    const fenIn = this.form.elements.fen;
    if (document.activeElement !== fenIn) fenIn.value = any ? "" : fen;
    this.$("[data-posback]").disabled = !this.pos.moves.length;
    this.$("[data-posclear]").disabled = any;
    this.posName();
  }
  // the opening's name: the deepest named position on the way (the start position, or any position: says so)
  async posName() {
    const out = this.$("[data-posname]"), ply = this.pos.moves.length, fen = this.chess.fen();
    if (!this.posValue()) return void (out.textContent = t("sync.pos.any"));
    const seq = (this.nameSeq = (this.nameSeq || 0) + 1);
    let l = null;
    try { l = await api("/api/openings?fen=" + encodeURIComponent(fen)); } catch { /* offline: no name */ }
    if (seq !== this.nameSeq || this.signal.aborted) return;
    this.pos.names[ply] = l?.name ? `${l.eco} ${l.name}` : "";
    let name = "";
    for (let i = ply; i >= 0 && !name; i--) name = this.pos.names[i] || "";
    out.textContent = name || t("sync.pos.notNamed");
  }

  // ── the form ──
  bind() {
    const signal = this.signal, f = this.form.elements;
    this.form.addEventListener("submit", (e) => { e.preventDefault(); this.go(); }, { signal });
    // Enter in a field searches (the opening's own list takes its Enter first; the FEN field shows its position)
    this.form.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.defaultPrevented) return;
      if (e.target === f.fen) { e.preventDefault(); return this.posFen(f.fen.value); }
      if (e.target.matches("input")) { e.preventDefault(); this.go(); }
    }, { signal });
    this.form.addEventListener("change", (e) => {
      if (e.target.name === "fen") return this.posFen(f.fen.value);
      this.read();
      this.keep();
    }, { signal });
    this.form.addEventListener("input", () => this.say(""), { signal });
    // ← → move between the two tabs while one of them has focus (they are the view's own before the preview's)
    this.$(".sy-tabs").addEventListener("keydown", (e) => {
      if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || !e.target.closest("[data-tab-btn]")) return;
      e.preventDefault();
      const tab = e.key === "ArrowRight" ? "position" : "name";
      this.setTab(tab);
      this.$(`[data-tab-btn="${tab}"]`).focus();
    }, { signal });
    // the site (two dropdowns, one state) and the username (two fields, one state): each keeps the other in step
    const setSite = (site) => {
      this.p.site = site;
      this.site.value = site;
      this.pSite.value = site;
      this.nameDate.setDomain(LAUNCH[site], nowMonth());
      this.posDate.setDomain(LAUNCH[site], nowMonth());
      this.chips();
      this.keep();
    };
    this.site.addEventListener("change", () => setSite(this.site.value), { signal });
    this.pSite.addEventListener("change", () => setSite(this.pSite.value), { signal });
    const setUser = (v) => {
      this.p.user = v;
      if (this.inUser.value !== v) this.inUser.value = v;
      if (this.inPUser.value !== v) this.inPUser.value = v;
    };
    this.inUser.addEventListener("input", () => setUser(this.inUser.value), { signal });
    this.inPUser.addEventListener("input", () => setUser(this.inPUser.value), { signal });
    this.rated.addEventListener("change", () => { this.p.rated = this.rated.value; this.keep(); }, { signal });
    this.box.addEventListener("click", (e) => {
      const tg = e.target;
      const tab = tg.closest("[data-tab-btn]");
      if (tab) return this.setTab(tab.dataset.tabBtn);
      const src = tg.closest("[data-src]");
      if (src) return this.setSource(src.dataset.src);
      const topSpeed = tg.closest("[data-top-speed]");
      if (topSpeed) {
        const s = topSpeed.dataset.topSpeed, on = !this.topSpeeds.includes(s);
        if (!on && this.topSpeeds.length === 1) return;  // at least one stays on
        this.topSpeeds = on ? [...this.topSpeeds, s] : this.topSpeeds.filter((x) => x !== s);
        stored.setText(BOOK_SPEEDS, this.topSpeeds.join(","));
        topSpeed.setAttribute("aria-pressed", String(on));
        return;
      }
      const chip = tg.closest("[data-speed], [data-speed-pos]");
      if (chip) {
        const s = chip.dataset.speed || chip.dataset.speedPos, on = !this.p.speeds.includes(s);
        this.p.speeds = on ? [...this.p.speeds, s] : this.p.speeds.filter((x) => x !== s);
        this.chips();
        return this.keep();
      }
      if (tg.closest("[data-posback]")) return this.posBack();
      if (tg.closest("[data-posclear]")) return this.posClear();
      if (tg.closest("[data-sstop]")) return this.stop();
      if (tg.closest("[data-sall]")) return this.tickAll(true);
      if (tg.closest("[data-snone]")) return this.tickAll(false);
      if (tg.closest("[data-sadd]")) return this.addTicked();
      if (tg.closest("[data-pre-close]")) return this.closePreview();
      if (tg.closest("[data-pre-add]")) return this.add([this.pre.id]);
      if (tg.closest("[data-pre-step]")) return this.step(+tg.closest("[data-pre-step]").dataset.preStep);
      const tr = tg.closest("[data-srows] tr");
      if (tr && !tg.closest("input, label, a")) this.preview(tr.dataset.id);
    }, { signal });
    this.box.addEventListener("change", (e) => {
      if (!e.target.matches("[data-stick]")) return;
      const id = e.target.closest("tr").dataset.id;
      if (e.target.checked) this.ticked.add(id); else this.ticked.delete(id);
      this.drawBar();
    }, { signal });
  }
  read() {
    this.p.user = (this.inUser.value || "").trim();
    this.p.opponent = this.inOpponent.value.trim();
    this.p.opening = this.openingInput.value.trim();
  }
  keep() {
    stored.set(KEEP, { ...this.p, pos: { base: this.pos.base, moves: this.pos.moves } });
  }
  // the line under Search: what's wrong (bad: with its ×), or a plain word on what to do. The tab on show has it.
  say(text, { bad = true } = {}) {
    const p = this.$(`[data-ssay${this.p.tab === "position" ? "-pos" : ""}]`);
    if (!p) return;
    p.hidden = !text;
    p.textContent = text;
    p.classList.toggle("plr-bad", bad);
  }
  focusUser() {
    const u = this.p.tab === "position" ? this.inPUser : this.inUser;
    u.scrollIntoView({ block: "center", behavior: "instant" });
    u.focus();
    u.select();
  }
  focusSpeeds() {
    const c = this.$(`[data-speed${this.p.tab === "position" ? "-pos" : ""}]`);
    c?.scrollIntoView({ block: "center", behavior: "instant" });
    c?.focus();
  }
  // the preview's game, added (the key for its + Add this game)
  addPreview() {
    if (this.pre && !this.results.find((r) => r.id === this.pre.id)?.inLibrary) this.add([this.pre.id]);
  }
  async suggest(q) {
    const res = await api(`/api/openings/suggest?q=${encodeURIComponent(q)}&limit=${SUGGEST}`);
    return (res?.openings || []).map((o) => ({ value: o.name, text: o.name, note: o.eco }));
  }

  // only(site, fen, user): this position on this site, every other filter cleared (Analyse's Explore other games,
  // through the Explorer's address), and the player ("": none, for the field to ask). A FEN that won't do is said
  // under the board, and false returned.
  only(site, fen, user) {
    this.wantRef = "";
    this.wantID = 0;
    this.p = { ...this.p, tab: "position", source: "player", site, user, from: "", to: "", speeds: [], rated: "", opponent: "", opening: "", rating: { min: 0, max: 0 }, oppRating: { min: 0, max: 0 } };
    this.site.value = this.pSite.value = site;
    this.rated.value = "";
    this.inUser.value = this.inPUser.value = user;
    this.inOpponent.value = "";
    this.openingBox.set("");
    this.nameDate.set(null, null); this.posDate.set(null, null);
    this.nameRating.set(null, null); this.nameOppRating.set(null, null);
    this.drawTabs();
    this.drawSource();
    this.chips();
    this.say("");
    const c = checkPosition(fen);
    if (!c.ok) {
      this.posClear();
      this.form.elements.fen.value = fen;
      this.posBad(c.error);
      return false;
    }
    this.posFen(c.fen);
    return true;
  }

  // top(db, fen, ref): the #/explorer/top/… address: top games from fen (the Book tab's Lichess filters), previewing
  // ref as soon as it arrives. A FEN that won't do is said under the board, and false returned.
  top(db, fen, ref) {
    this.p.tab = "position";
    this.p.source = db === "lichess" ? "lichess" : "masters";
    this.keep();
    this.drawTabs();
    this.drawSource();
    this.say("");
    this.wantRef = "";
    this.wantID = 0;
    const c = checkPosition(fen);
    if (!c.ok) {
      this.posClear();
      this.form.elements.fen.value = fen;
      this.posBad(c.error);
      return false;
    }
    this.posFen(c.fen);
    // the ref waits for the search this address starts: the old search's results (and their refs) are let go now
    this.wantRef = ref || "";
    this.wantParams = { db: this.p.source, fen: fenKey(c.fen) };
    this.state = null;
    this.results = [];
    this.resultsSeq++;
    this.closePreview();
    this.drawState();
    this.drawRows(true);
    return true;
  }

  params() {
    this.read();
    const p = this.p;
    if (p.tab === "position" && p.source !== "player") {
      return {
        kind: "top", db: p.source, fen: this.chess.fen(),  // the start position is a position too
        speeds: p.source === "lichess" ? [...this.topSpeeds] : [], ratings: p.source === "lichess" ? [...this.topRatings] : [],
      };
    }
    if (p.tab === "position") {
      // a player's games from a position: the player search with a fen (no rating, opponent or opening filters)
      return {
        kind: "", site: p.site, user: p.user, from: p.from, to: p.to, speeds: p.speeds, rated: "", opponent: "", opening: "",
        fen: this.posValue(), rating: { min: 0, max: 0 }, oppRating: { min: 0, max: 0 },
      };
    }
    // by name: no position filter at all
    return {
      kind: "", site: p.site, user: p.user, from: p.from, to: p.to, speeds: p.speeds, rated: p.rated, opponent: p.opponent,
      opening: this.openingInput.value.trim(), fen: "", rating: { ...p.rating }, oppRating: { ...p.oppRating },
    };
  }
  async go() {
    const body = this.params();
    this.keep();
    if (body.kind === "top") {
      if (body.db === "lichess" && !this.signedIn()) {
        this.say(t("analyse.book.signInLine"));
        return;
      }
    } else {
      if (!body.user) {
        this.say(t("sync.find.needUser"));
        return this.focusUser();
      }
      for (const r of ["rating", "oppRating"]) {
        if (body[r].min && body[r].max && body[r].min > body[r].max) {
          this.say(t("sync.find.badRange"));
          return;
        }
      }
    }
    if (this.starting) return;
    this.starting = true;
    this.say("");
    let st;
    try {
      st = await api("/api/search", { method: "POST", body });
    } catch (err) {
      if (!this.signal.aborted) this.say(err.message);
      return;
    } finally {
      this.starting = false;
    }
    if (this.signal.aborted || !st) return;
    // the socket may have said more of this search already (a quick one can end before its answer is here)
    if (!this.state || st.id > this.state.id) this.fresh(st);
    // a top address's ref may be previewed now: its results may already be in, before this answer named the search
    if (this.wantRef) {
      this.wantID = st.id;
      this.checkWantRef();
    }
  }
  async stop() {
    try {
      await api("/api/search", { method: "DELETE" });
    } catch (err) {
      toast(err.message);
    }
  }
  running() {
    return !!this.state && RUNNING.has(this.state.state);
  }

  // ── following the search ──
  listen() {
    const offs = [
      socket.on("search", (m) => {
        const st = { ...m };
        delete st.t;
        this.onState(st);
      }),
      socket.on("open", () => this.load()),
    ];
    this.signal.addEventListener("abort", () => offs.forEach((off) => off()));
  }
  async load() {
    const seq = this.resultsSeq;
    let res;
    try {
      res = await api("/api/search?offset=0");
    } catch {
      return;
    }
    // a fresh search (or a top address) reset the list while this was asked: its answer is the old search's
    if (this.signal.aborted || !res?.search || seq !== this.resultsSeq) return;
    if (this.state && res.search.id < this.state.id) return;
    // the same search, which the socket has said ended since this was asked: its end stays
    const keep = this.state && res.search.id === this.state.id && FINAL.has(this.state.state) && !FINAL.has(res.search.state);
    if (!keep) this.state = res.search;
    this.resultsSeq++;
    this.results = res.results || [];
    this.ticked = new Set([...this.ticked].filter((id) => this.results.some((r) => r.id === id && !r.inLibrary)));
    this.drawState();
    this.drawRows(true);
    if ((this.state.matched || 0) > this.results.length) this.fetchSoon();
  }
  // a new search (this window's, or another's): its results start again
  fresh(st) {
    this.state = st;
    this.results = [];
    this.resultsSeq++;
    this.ticked.clear();
    this.closePreview();
    this.drawState();
    this.drawRows(true);
  }
  onState(st) {
    if (this.state && st.id < this.state.id) return;  // an older search's last word
    if (!this.state || st.id !== this.state.id) this.fresh(st);
    else this.state = st;
    this.drawState();
    if (FINAL.has(st.state)) {
      clearTimeout(this.timers.fetch);
      this.timers.fetch = 0;
      this.fetch();
    } else if ((st.matched || 0) > this.results.length) this.fetchSoon();
  }
  fetchSoon() {
    if (this.timers.fetch) return;
    this.timers.fetch = setTimeout(() => { this.timers.fetch = 0; this.fetch(); }, Math.max(0, this.lastFetch + FETCH_MS - Date.now()));
  }
  async fetch() {
    if (this.fetching) return void (this.fetchAgain = true);
    this.fetching = true;
    this.lastFetch = Date.now();
    const id = this.state?.id, seq = this.resultsSeq, off = this.results.length;
    let res;
    try {
      res = await api(`/api/search?offset=${off}`);
    } catch {
      res = null;
    } finally {
      this.fetching = false;
    }
    if (this.signal.aborted) return;
    // a load() or fresh() reset the list while this was in flight: its offset no longer matches
    if (seq === this.resultsSeq && off === this.results.length && res?.search && res.search.id === id && id === this.state?.id && res.results?.length) {
      this.results.push(...res.results);
      this.drawRows(false, res.results);
    }
    if (this.fetchAgain) {
      this.fetchAgain = false;
      this.fetchSoon();
    } else if (this.state && (this.state.matched || 0) > this.results.length && !FINAL.has(this.state.state)) this.fetchSoon();
  }

  // ── drawing the search's state: a progress line under the form ──
  drawState() {
    const st = this.state, box = this.$("[data-sprog]");
    clearInterval(this.timers.count);
    this.timers.count = 0;
    if (!st) return void (box.hidden = true);
    box.hidden = false;
    const top = st.params?.kind === "top";
    const site = top ? t(st.params?.db === "lichess" ? "analyse.book.lichess" : "analyse.book.masters")
      : SITES[st.params?.site] || st.params?.site || "";
    const months = !top && st.params?.site === "chesscom" && st.months && st.months[1];
    const kind = st.state === "error" ? "error" : st.state === "waiting" ? "waiting" : st.state === "running" ? (months ? "months" : "stream") : "end";
    if (box.dataset.kind !== kind || box.dataset.id !== String(st.id)) {
      box.dataset.kind = kind;
      box.dataset.id = String(st.id);
      box.className = "sy-prog sy-" + kind;
      box.innerHTML = kind === "error" ? `<p class="plr-bad" role="alert" data-sprog-t></p>`
        : kind === "end" ? `<p class="sy-prog-t num" role="status" data-sprog-t></p>`
        : `<div class="sy-prog-row"><p class="sy-prog-t num" data-sprog-t></p><button class="bk" type="button" data-sstop data-tip="${esc(withKey(t("sync.prog.stopTip"), "x"))}">${th("sync.prog.stop")}</button></div>` +
          `<div class="an-pbar" role="progressbar" aria-label="${esc(t("sync.prog.label", { name: st.params?.user || "" }))}" aria-valuemin="0" aria-valuemax="100"><i></i></div>`;
    }
    const text = box.querySelector("[data-sprog-t]"), bar = box.querySelector(".an-pbar"), fill = bar?.querySelector("i");
    const bits = [];
    const scanned = st.scanned || 0, matched = st.matched || 0;
    let words = "", p01 = null;
    if (kind === "error") words = st.error || t("sync.prog.failed");
    else if (kind === "waiting") {
      const until = Date.parse(st.waitUntil || ""), left = isFinite(until) ? until - Date.now() : 0;
      if (!this.waitFrom || this.waitFrom.until !== until) this.waitFrom = { until, total: Math.max(1000, left) };
      words = t("sync.run.slow", { site, time: mmss(left) });
      p01 = Math.max(0, Math.min(1, left / this.waitFrom.total));
      this.timers.count = setInterval(() => this.drawState(), 1000);
    } else {
      if (kind === "end" && st.state === "cancelled") bits.push(t("sync.prog.cancelled"));
      if (kind === "end" && st.state === "done") bits.push(matched ? t("sync.prog.done", { n: matched, count: num(matched) }) : t("sync.prog.none"));
      if (scanned || kind !== "end") bits.push(t("sync.prog.scanned", { n: scanned, count: num(scanned) }));
      if (kind !== "end" || st.state === "cancelled") bits.push(t("sync.prog.found", { n: matched, count: num(matched) }));
      if (st.reached && kind !== "end") bits.push(t("sync.prog.back", { date: monthYear(st.reached) }));
      if (months) {
        const [done, total] = st.months;
        bits.push(t("sync.prog.months", { done: num(done), n: total, count: num(total) }));
        p01 = total ? Math.min(1, done / total) : 0;
      }
      if (kind !== "end" && !scanned && !months) bits.splice(0, bits.length, t("sync.prog.start", { site }));
      words = bits.join(SEP);
    }
    if (st.paused && kind !== "end" && kind !== "error") words += SEP + t("sync.prog.paused", { name: st.paused });
    if (text.textContent !== words) text.textContent = words;
    if (bar) {
      if (p01 == null) bar.removeAttribute("aria-valuenow");
      else {
        bar.setAttribute("aria-valuenow", String(Math.round(p01 * 100)));
        fill.style.setProperty("--p", p01.toFixed(4));
      }
    }
    const capped = this.$("[data-scapped]");
    capped.hidden = !st.capped;
    if (st.capped) capped.textContent = t("sync.res.capped", { count: num(matched) });
  }

  // ── the results: the table (all of it again, or only the new rows), and the bar over it ──
  drawRows(all, added = this.results) {
    const res = this.$("[data-sres]"), body = this.$("[data-srows]");
    res.hidden = !this.results.length;
    const html = added.map((r) => this.rowHTML(r)).join("");
    if (all) body.innerHTML = html;
    else body.insertAdjacentHTML("beforeend", html);
    this.drawBar();
    this.checkWantRef();
  }
  // the game an address asked to preview, once the search it started has it (never an older search's result)
  checkWantRef() {
    if (!this.wantRef || !this.wantID || this.state?.id !== this.wantID) return;
    const p = this.state.params;
    if (p?.kind !== "top" || p.db !== this.wantParams?.db || fenKey(p.fen) !== this.wantParams?.fen) return;
    const r = this.results.find((x) => x.ref === this.wantRef);
    if (!r) return;
    this.wantRef = "";
    this.preview(r.id);
  }
  rowHTML(r) {
    const sc = scoreBox(r.result);
    const score = sc ? sc.map(([v, o]) => `<span class="sc sc-${o}" aria-hidden="true">${v}</span>`).join("") : `<span class="faint" aria-hidden="true">–</span>`;
    const tc = tcText(r.base, r.inc), on = this.ticked.has(r.id), cur = this.pre?.id === r.id;
    const pick = r.inLibrary
      ? `<span class="sy-in" data-tip="${esc(t("sync.res.inTip"))}">${th("sync.res.in")}</span>`
      : `<input type="checkbox" data-stick${on ? " checked" : ""} aria-label="${esc(t("sync.res.pickTip"))}">`;
    const site = this.state?.params?.site;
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
    const bar = this.$("[data-sbar]"), n = this.ticked.size, open = this.results.filter((r) => !r.inLibrary).length;
    const shape = `${n} ${open}`;
    if (bar.dataset.shape === shape) return;
    bar.dataset.shape = shape;
    bar.innerHTML = `<span class="sy-res-sel"><button class="inl" type="button" data-sall ${open ? "" : "disabled"} data-tip="${esc(withKey(t("sync.res.allTip"), "*"))}">${th("sync.res.all")}</button>` +
      `<button class="inl" type="button" data-snone ${n ? "" : "disabled"} data-tip="${esc(withKey(t("sync.res.noneTip"), "n"))}">${th("sync.res.none")}</button>` +
      `<span class="faint num">${th("sync.res.ticked", { n, count: num(n) })}</span></span>` +
      `<button class="do go" type="button" data-sadd ${n ? "" : "disabled"} data-tip="${esc(withKey(t("sync.res.addTip"), "a"))}">${n ? th("sync.res.add", { n, count: num(n) }) : th("sync.res.addNone")}</button>`;
  }
  tickAll(on) {
    this.ticked = new Set(on ? this.results.filter((r) => !r.inLibrary).map((r) => r.id) : []);
    this.box.querySelectorAll("[data-stick]").forEach((b) => (b.checked = this.ticked.has(b.closest("tr").dataset.id)));
    this.drawBar();
  }
  addTicked() {
    if (this.ticked.size) this.add([...this.ticked]);
  }
  async add(ids) {
    if (this.adding || !ids.length) return;
    this.adding = true;
    let res;
    try {
      res = await api("/api/search/add", { method: "POST", body: { ids } });
    } catch (err) {
      if (!this.signal.aborted) toast(err.message);
      return;
    } finally {
      this.adding = false;
    }
    if (this.signal.aborted) return;
    const set = new Set(ids);
    for (const r of this.results) if (set.has(r.id)) r.inLibrary = true;
    for (const id of ids) this.ticked.delete(id);
    this.drawRows(true);
    if (this.pre && set.has(this.pre.id)) this.drawPreview();
    const added = res?.added || 0, seen = res?.seen || 0;
    const words = [t("sync.res.added", { n: added, count: num(added) })];
    if (seen) words.push(t("sync.res.seen", { n: seen, count: num(seen) }));
    toast(words.join(" · "), { action: [t("sync.res.open"), () => app.go("library")] });
  }

  // ── the preview: the game beside the table, stepping through its moves ──
  async preview(id) {
    if (this.pre?.id === id) return;
    const r = this.results.find((x) => x.id === id);
    if (!r) return;
    this.pre = { id, game: null, ply: 0 };
    this.box.querySelectorAll("[data-srows] tr.cur").forEach((tr) => tr.classList.remove("cur"));
    this.box.querySelector(`[data-srows] tr[data-id="${CSS.escape(id)}"]`)?.classList.add("cur");
    const aside = this.$("[data-spre]");
    aside.hidden = false;
    this.$("[data-sres]").classList.add("has-pre");
    this.drawPreview();
    let g;
    try {
      g = await api(`/api/search/games/${encodeURIComponent(id)}`);
    } catch (err) {
      if (this.pre?.id === id && !this.signal.aborted) aside.querySelector("[data-pre-body]").replaceChildren(el("p", "plr-bad", err.message));
      return;
    }
    if (this.pre?.id !== id || this.signal.aborted) return;
    this.pre.game = g;
    this.pre.ply = g.plies.length;
    this.drawPreview();
    if (matchMedia("(max-width: 900px)").matches) aside.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
  drawPreview() {
    const aside = this.$("[data-spre]"), pr = this.pre;
    if (!pr) return;
    const r = this.results.find((x) => x.id === pr.id) || {}, g = pr.game;
    const side = (name, elo) => `<span class="sy-pre-pl"><span class="pn">${esc(name || "?")}</span>${elo ? ` <span class="faint num">${elo}</span>` : ""}</span>`;
    const act = r.inLibrary
      ? `<span class="faint">${th("sync.pre.inLibrary")}</span><a class="bk" href="#/analyse/${encodeURIComponent(pr.id)}" data-tip="${esc(t("sync.pre.openTip"))}">${th("sync.pre.open")}</a>`
      : `<button class="do go" type="button" data-pre-add data-tip="${esc(withKey(t("sync.pre.addOneTip"), "p"))}">${th("sync.pre.addOne")}</button>`;
    const head = `<div class="sy-pre-head"><h3 class="label" id="sy-pre-h">${th("sync.pre.h")}</h3><button class="bk" type="button" data-pre-close data-tip="${esc(withKey(t("sync.pre.closeTip"), "Escape"))}">${th("sync.pre.close")}</button></div>
      <p class="sy-pre-who">${side(r.white, r.whiteElo)}<span class="num sy-pre-res">${esc(resultText(r.result))}</span>${side(r.black, r.blackElo)}</p>
      <p class="faint sy-pre-meta">${esc([longDate(r.date), r.opening].filter(Boolean).join(" · "))}</p>`;
    if (aside.dataset.id !== pr.id || !aside.querySelector("[data-pre-body]")) {
      this.preBoard?.destroy();
      this.ml?.destroy();
      this.preBoard = this.ml = null;
      aside.dataset.id = pr.id;
      aside.innerHTML = `<div data-pre-head></div><div data-pre-body><p class="faint">${th("sync.pre.loading")}</p></div>`;
    }
    aside.querySelector("[data-pre-head]").innerHTML = head;
    if (!g) return;
    const body = aside.querySelector("[data-pre-body]");
    if (!this.preBoard) {
      body.innerHTML = `<div class="sy-pre-board" data-pre-board></div>
        <p class="row sy-pre-ctl"><button class="bk" type="button" data-pre-step="-1" aria-label="${esc(t("sync.pre.prev"))}" data-tip="${esc(withKey(t("sync.pre.prev"), "ArrowLeft"))}">←</button>
          <button class="bk" type="button" data-pre-step="1" aria-label="${esc(t("sync.pre.next"))}" data-tip="${esc(withKey(t("sync.pre.next"), "ArrowRight"))}">→</button></p>
        <div class="sy-pre-moves" data-pre-moves></div>
        <p class="row sy-pre-acts" data-pre-acts></p>`;
      this.preBoard = new Board(body.querySelector("[data-pre-board]"), { coords: S.settings?.coords ?? true, interactive: false, userArrows: false });
      this.ml = new MoveList(body.querySelector("[data-pre-moves]"), { onPick: (ply) => this.jump(ply) });
      this.ml.set(g.plies.map((p) => ({ san: p.san })), startPly(g.start || START));
      this.jump(pr.ply, false);
    }
    body.querySelector("[data-pre-acts]").innerHTML = act;
  }
  jump(ply, animate = true) {
    const pr = this.pre, g = pr?.game;
    if (!g || !this.preBoard) return;
    pr.ply = Math.max(0, Math.min(g.plies.length, ply));
    const p = g.plies[pr.ply - 1];
    this.preBoard.set(p ? p.fen : g.start || START, { lastMove: p ? [p.uci.slice(0, 2), p.uci.slice(2, 4)] : null, animate });
    this.ml.current(pr.ply);
  }
  step(d) {
    if (this.pre?.game) this.jump(this.pre.ply + d);
  }
  closePreview() {
    if (!this.pre) return;
    this.pre = null;
    this.preBoard?.destroy();
    this.ml?.destroy();
    this.preBoard = this.ml = null;
    const aside = this.$("[data-spre]");
    aside.hidden = true;
    aside.replaceChildren();
    delete aside.dataset.id;
    this.$("[data-sres]").classList.remove("has-pre");
    this.box.querySelectorAll("[data-srows] tr.cur").forEach((tr) => tr.classList.remove("cur"));
  }
}
