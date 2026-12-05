// Other games (the Explorer's third section): a search of any player's games on Lichess or Chess.com, or the opening
// explorer's top games from a position, to pick some and add them to the library. Not a sync: nothing is kept in
// step, and only the games ticked are saved.
//
// The form has two modes (remembered): a player's games (the site, the username (needed), the dates, the speeds
// (chips; none = all), rated or casual, the opponent, the opening (the whole openings table suggested as you type,
// /api/openings/suggest) and both players' rating ranges), or top games from a position (the database, and for
// Lichess its speeds and rating bands, shared with the Book tab). Both have a position (a small board to play moves
// on from the start, or a pasted FEN, with its opening's name). Its last params are kept per browser. One search runs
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
import { MONTHS, longDate, movesOf, resultText, scoreBox, shortDate, speedName, tcText, typedDate } from "../words.js";
import { socket } from "../socket.js";
import { Board } from "../board/board.js";
import { MoveList } from "../analysis/movelist.js";
import { Chess } from "../vendor/chess.js";
import { START, checkPosition, checkSquare, pinned, startPly } from "../position.js";
import { SITES, mmss } from "../accounts.js";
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
const SPEEDS_DEFAULT = ["bullet", "blitz", "rapid", "classical"];
const RATINGS_DEFAULT = [1600, 1800, 2000, 2200, 2500];
const RUNNING = new Set(["running", "waiting"]);
const FINAL = new Set(["done", "error", "cancelled"]);
const FETCH_MS = 500;   // while a search runs, its results are fetched at most this often
const SUGGEST = 20;     // openings suggested as you type

const speedWord = (s, site) => speedName(s, site) || s;
const num0 = (v) => { const n = parseInt(String(v || "").trim(), 10); return isFinite(n) && n > 0 ? n : 0; };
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
    this.p = {
      kind: kept.kind === "top" ? "top" : "", db: kept.db === "lichess" ? "lichess" : "masters",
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
    const range = (name, label, tip) => `<div class="lib-f sy-f sy-f-range" data-tip="${esc(t(tip))}"><span class="label faint lib-f-l">${th(label)}</span>
      <span class="lib-dates"><input class="field num" name="${name}Min" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="${esc(t("sync.find.min"))}" aria-label="${esc(t(label) + " · " + t("sync.find.min"))}">
      <span class="faint">–</span><input class="field num" name="${name}Max" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="${esc(t("sync.find.max"))}" aria-label="${esc(t(label) + " · " + t("sync.find.max"))}"></span></div>`;
    const top = this.p.kind === "top";
    this.box.innerHTML = `
      <p class="lede sy-note">${th("sync.find.note")}</p>
      <form class="sy-form" data-sform autocomplete="off" novalidate>
        <div class="sy-fields">
          <div class="sy-modes an-bk-dbs" role="group" aria-label="${esc(t("sync.find.mode"))}">
            <button class="an-bk-db" type="button" data-mode-btn="player" aria-pressed="${!top}">${th("sync.find.modePlayer")}</button>
            <button class="an-bk-db" type="button" data-mode-btn="top" aria-pressed="${top}">${th("sync.find.modeTop")}</button>
          </div>
          <div class="sy-mode-fields" data-mode-player ${top ? "hidden" : ""}>
            <div class="sy-row">
              <div class="lib-f sy-f"><span class="label faint lib-f-l" id="sy-l-site">${th("sync.find.site")}</span><span data-slot="site"></span></div>
              ${fld("user", "sync.find.user", "sync.find.userPlaceholder", "sync.find.userTip", "sy-f-user")}
              <div class="lib-f sy-f sy-f-date"><span class="label faint lib-f-l">${th("sync.find.dates")}</span><span class="lib-dates">
                <input class="field num" name="from" inputmode="numeric" autocomplete="off" placeholder="${esc(t("library.datePlaceholder"))}" aria-label="${esc(t("sync.find.from"))}" data-tip="${esc(t("sync.find.fromTip"))}">
                <span class="faint">–</span>
                <input class="field num" name="to" inputmode="numeric" autocomplete="off" placeholder="${esc(t("library.datePlaceholder"))}" aria-label="${esc(t("sync.find.to"))}" data-tip="${esc(t("sync.find.toTip"))}"></span></div>
            </div>
            <div class="lib-f sy-f sy-f-speeds"><span class="label faint lib-f-l" id="sy-l-speeds">${th("sync.find.speeds")}</span>
              <span class="sy-chips" role="group" aria-labelledby="sy-l-speeds" data-tip="${esc(withKey(t("sync.find.speedsTip"), "f"))}" data-chips></span></div>
            <div class="sy-row">
              <div class="lib-f sy-f"><span class="label faint lib-f-l" id="sy-l-rated">${th("sync.find.rated")}</span><span data-slot="rated"></span></div>
              ${fld("opponent", "sync.find.opponent", "sync.find.opponentPlaceholder", "sync.find.opponentTip")}
              ${fld("opening", "sync.find.opening", "sync.find.openingPlaceholder", "sync.find.openingTip", "sy-f-opening")}
            </div>
            <div class="sy-row">
              ${range("rating", "sync.find.rating", "sync.find.ratingTip")}
              ${range("oppRating", "sync.find.oppRating", "sync.find.oppRatingTip")}
            </div>
          </div>
          <div class="sy-mode-fields" data-mode-top ${top ? "" : "hidden"}>
            <div class="lib-f sy-f"><span class="label faint lib-f-l" id="sy-l-db">${th("sync.find.database")}</span>
              <span class="an-bk-dbs" role="group" aria-labelledby="sy-l-db">
                <button class="an-bk-db" type="button" data-db="masters" aria-pressed="${this.p.db === "masters"}">${th("analyse.book.masters")}</button>
                <button class="an-bk-db" type="button" data-db="lichess" aria-pressed="${this.p.db === "lichess"}">${th("analyse.book.lichess")}</button>
              </span></div>
            <div class="lib-f sy-f sy-f-speeds" data-top-filters><span class="label faint lib-f-l" id="sy-l-top-speeds">${th("analyse.book.speeds")}</span>
              <span class="sy-chips" role="group" aria-labelledby="sy-l-top-speeds" data-top-chips></span></div>
            <div class="lib-f sy-f sy-f-speeds" data-top-filters><span class="label faint lib-f-l" id="sy-l-top-ratings">${th("analyse.book.ratings")}</span>
              <span class="sy-chips" role="group" aria-labelledby="sy-l-top-ratings" data-top-ratings></span></div>
            <div data-top-signin hidden></div>
          </div>
          <p class="sy-go"><button class="do go" type="submit" data-sgo data-tip="${esc(withKey(t("sync.find.goTip"), "Enter"))}">${th("sync.find.go")}</button>
            <span class="faint sy-slow" data-slow></span></p>
          <p class="plr-bad sy-say" data-ssay role="alert" hidden></p>
        </div>
        <div class="sy-pos" role="group" aria-labelledby="sy-pos-h">
          <span class="label faint lib-f-l" id="sy-pos-h">${th("sync.pos.h")}</span>
          <div class="sy-pos-board" data-posboard></div>
          <p class="sy-pos-name" data-posname aria-live="polite"></p>
          <input class="field num sy-pos-fen" name="fen" spellcheck="false" autocomplete="off" placeholder="${esc(t("sync.pos.fenPlaceholder"))}" aria-label="${esc(t("sync.pos.fen"))}" data-tip="${esc(t("sync.pos.fenTip"))}">
          <p class="plr-bad sy-pos-bad" data-posbad role="alert" hidden></p>
          <p class="row sy-pos-acts"><button class="bk" type="button" data-posback data-tip="${esc(withKey(t("sync.pos.backTip"), "Backspace"))}">${th("sync.pos.back")}</button><button class="bk" type="button" data-posclear data-tip="${esc(withKey(t("sync.pos.clearTip"), "Delete"))}">${th("sync.pos.clear")}</button></p>
          <p class="faint sy-pos-note">${th("sync.pos.note")}</p>
        </div>
      </form>
      <div class="sy-prog" data-sprog hidden></div>
      <div class="sy-res" data-sres hidden>
        <div class="sy-res-main">
          <div class="sy-res-bar" data-sbar></div>
          <p class="faint sy-capped" data-scapped hidden></p>
          <div class="lib-scroll"><table class="sy-table"><thead><tr>
            <th class="c-pick"><span class="sr">${th("sync.res.pick")}</span></th><th>${th("library.col.date")}</th><th>${th("app.white")}</th><th class="c-elo">${th("library.col.rating")}</th>
            <th class="c-score">${th("library.col.result")}</th><th>${th("app.black")}</th><th class="c-elo">${th("library.col.rating")}</th>
            <th>${th("library.col.opening")}</th><th class="c-speed">${th("library.col.speed")}</th><th class="c-moves num">${th("library.col.moves")}</th>
          </tr></thead><tbody data-srows></tbody></table></div>
        </div>
        <aside class="sy-pre" data-spre hidden aria-labelledby="sy-pre-h"></aside>
      </div>`;
    const $ = (s) => this.box.querySelector(s);
    this.$ = $;
    this.form = $("[data-sform]");
    const f = this.form.elements;
    this.site = dropdown(Object.entries(SITES).map(([value, text]) => ({ value, text })), this.p.site, { name: t("sync.find.site"), cls: "lib-dd" });
    this.site.setAttribute("aria-labelledby", "sy-l-site");
    $('[data-slot="site"]').replaceWith(this.site);
    const rated = [{ value: "", text: t("sync.find.ratedAny") }, { value: "rated", text: t("sync.find.ratedYes") }, { value: "casual", text: t("sync.find.ratedNo") }];
    this.rated = dropdown(rated, this.p.rated, { name: t("sync.find.rated"), cls: "lib-dd" });
    this.rated.setAttribute("aria-labelledby", "sy-l-rated");
    $('[data-slot="rated"]').replaceWith(this.rated);
    f.user.value = this.p.user;
    f.from.value = this.p.from;
    f.to.value = this.p.to;
    f.opponent.value = this.p.opponent;
    f.opening.value = this.p.opening;
    for (const r of ["rating", "oppRating"]) {
      f[r + "Min"].value = this.p[r].min || "";
      f[r + "Max"].value = this.p[r].max || "";
    }
    this.opening = combobox(f.opening, { suggest: (q) => this.suggest(q), pick: (v) => { this.p.opening = v; this.keep(); } });
    this.chips();
    this.topChips();
    this.drawModes();
    this.drawPosBoard();
  }

  // the speed chips for the site: pressed or not (none pressed: every speed)
  chips() {
    const site = this.site.value, box = this.$("[data-chips]");
    this.p.speeds = this.p.speeds.filter((s) => SPEEDS[site].includes(s));
    box.innerHTML = SPEEDS[site].map((s) => `<button class="sy-chip" type="button" data-speed="${s}" aria-pressed="${this.p.speeds.includes(s)}">${esc(speedWord(s, site))}</button>`).join("");
    this.slowHint();
  }
  // the hint under Search: Lichess's pace without a sign-in. Signed in it no longer applies, so it goes (and a top
  // search asks only for a handful of games, so it says nothing there unless it is Lichess's own pace).
  slowHint() {
    const box = this.$("[data-slow]");
    if (!box) return;
    if (this.p.kind === "top") {
      box.hidden = this.p.db !== "lichess" || this.signedIn();
      box.textContent = t("sync.find.slow");
      return;
    }
    const site = this.site.value;
    box.hidden = site === "lichess" && this.signedIn();
    box.textContent = t(site === "lichess" ? "sync.find.slow" : "sync.find.slowChesscom");
  }

  // ── top games: the database, and Lichess's speed and rating chips (the Book tab's, kept under its keys) ──
  topChips() {
    const speeds = this.$("[data-top-chips]"), ratings = this.$("[data-top-ratings]");
    speeds.innerHTML = SPEEDS.lichess.map((s) => `<button class="sy-chip" type="button" data-top-speed="${s}" aria-pressed="${this.topSpeeds.includes(s)}">${esc(speedWord(s, "lichess"))}</button>`).join("");
    ratings.innerHTML = RATINGS.map((n) => `<button class="sy-chip" type="button" data-top-rating="${n}" aria-pressed="${this.topRatings.includes(n)}">${n}</button>`).join("");
    for (const box of this.box.querySelectorAll("[data-top-filters]")) box.hidden = this.p.db !== "lichess";
    for (const b of this.box.querySelectorAll("[data-db]")) b.setAttribute("aria-pressed", String(b.dataset.db === this.p.db));
  }
  // the sign-in line (and the Search button's state) for Lichess top games while signed out
  topSignin() {
    const box = this.$("[data-top-signin]");
    if (!box) return;
    const need = this.p.kind === "top" && this.p.db === "lichess" && this.account !== null && !this.signedIn();
    box.hidden = !need;
    box.innerHTML = need ? `<p class="faint">${th("analyse.book.signInLine")}</p>
      <p class="row"><button class="bk" type="button" data-signin-scroll>${th("analyse.book.signInGo")}</button></p>` : "";
    const go = this.$("[data-sgo]");
    if (go) go.disabled = this.p.kind === "top" && this.p.db === "lichess" && !this.signedIn();
  }
  signedIn() { return !!this.account?.signedIn && !this.account?.invalid; }
  async loadAccount() {
    try { this.account = (await api("/api/lichess/account", { signal: this.signal })) || { signedIn: false }; }
    catch { this.account = { signedIn: false }; }
    if (this.signal.aborted) return;
    this.slowHint();
    this.topSignin();
  }
  watchAccount() {
    const off = socket.on("account", (m) => {
      this.account = m;
      this.slowHint();
      this.topSignin();
    });
    this.signal.addEventListener("abort", off);
  }
  // the mode on show: a player's games, or top games from a position
  drawModes() {
    const top = this.p.kind === "top";
    for (const b of this.box.querySelectorAll("[data-mode-btn]")) b.setAttribute("aria-pressed", String((b.dataset.modeBtn === "top") === top));
    this.$("[data-mode-player]").hidden = top;
    this.$("[data-mode-top]").hidden = !top;
    this.topChips();
    this.topSignin();
    this.slowHint();
  }
  setMode(kind) {
    this.p.kind = kind === "top" ? "top" : "";
    this.wantRef = "";
    this.wantID = 0;
    this.keep();
    this.say("");
    this.drawModes();
  }
  setDB(db) {
    this.p.db = db === "lichess" ? "lichess" : "masters";
    this.wantRef = "";
    this.wantID = 0;
    this.keep();
    this.topChips();
    this.topSignin();
    this.slowHint();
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
      const n = e.target.name;
      if (n === "from" || n === "to") {
        const v = typedDate(e.target.value, n === "to");
        if (v == null) { toast(t("library.badDate")); e.target.value = this.p[n]; return; }
        e.target.value = v;
      }
      if (n === "fen") return this.posFen(f.fen.value);
      this.read();
      this.keep();
    }, { signal });
    this.form.addEventListener("input", () => this.say(""), { signal });
    this.site.addEventListener("change", () => { this.p.site = this.site.value; this.chips(); this.keep(); }, { signal });
    this.rated.addEventListener("change", () => { this.p.rated = this.rated.value; this.keep(); }, { signal });
    this.box.addEventListener("click", (e) => {
      const tg = e.target;
      const mode = tg.closest("[data-mode-btn]");
      if (mode) return this.setMode(mode.dataset.modeBtn);
      const dbBtn = tg.closest("[data-db]");
      if (dbBtn) return this.setDB(dbBtn.dataset.db);
      const topSpeed = tg.closest("[data-top-speed]");
      if (topSpeed) {
        const s = topSpeed.dataset.topSpeed, on = !this.topSpeeds.includes(s);
        if (!on && this.topSpeeds.length === 1) return;  // at least one stays on
        this.topSpeeds = on ? [...this.topSpeeds, s] : this.topSpeeds.filter((x) => x !== s);
        stored.setText(BOOK_SPEEDS, this.topSpeeds.join(","));
        topSpeed.setAttribute("aria-pressed", String(on));
        return;
      }
      const topRating = tg.closest("[data-top-rating]");
      if (topRating) {
        const n = +topRating.dataset.topRating, on = !this.topRatings.includes(n);
        if (!on && this.topRatings.length === 1) return;  // at least one stays on
        this.topRatings = on ? [...this.topRatings, n] : this.topRatings.filter((x) => x !== n);
        stored.setText(BOOK_RATINGS, this.topRatings.join(","));
        topRating.setAttribute("aria-pressed", String(on));
        return;
      }
      if (tg.closest("[data-signin-scroll]")) {
        document.querySelector("[data-signin]")?.scrollIntoView({ block: "center", behavior: "instant" });
        document.querySelector("[data-signin-go]")?.focus();
        return;
      }
      const chip = tg.closest("[data-speed]");
      if (chip) {
        const s = chip.dataset.speed, on = !this.p.speeds.includes(s);
        this.p.speeds = on ? [...this.p.speeds, s] : this.p.speeds.filter((x) => x !== s);
        chip.setAttribute("aria-pressed", String(on));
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
    const f = this.form.elements;
    this.p.user = f.user.value.trim();
    this.p.from = f.from.value.trim();
    this.p.to = f.to.value.trim();
    this.p.opponent = f.opponent.value.trim();
    for (const r of ["rating", "oppRating"]) this.p[r] = { min: num0(f[r + "Min"].value), max: num0(f[r + "Max"].value) };
  }
  keep() {
    stored.set(KEEP, { ...this.p, pos: { base: this.pos.base, moves: this.pos.moves } });
  }
  // the line under Search: what's wrong (bad: with its ×), or a plain word on what to do
  say(text, { bad = true } = {}) {
    const p = this.$("[data-ssay]");
    p.hidden = !text;
    p.textContent = text;
    p.classList.toggle("plr-bad", bad);
  }
  focusUser() {
    const u = this.form.elements.user;
    u.scrollIntoView({ block: "center", behavior: "instant" });
    u.focus();
    u.select();
  }
  focusSpeeds() {
    const c = this.$("[data-speed]");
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
    const f = this.form.elements;
    this.wantRef = "";
    this.wantID = 0;
    this.p = { kind: "", db: this.p.db, site, user, from: "", to: "", speeds: [], rated: "", opponent: "", opening: "", rating: { min: 0, max: 0 }, oppRating: { min: 0, max: 0 } };
    this.drawModes();
    this.site.value = site;
    this.rated.value = "";
    for (const n of ["user", "from", "to", "opponent"]) f[n].value = this.p[n];
    this.opening.set("");
    for (const r of ["rating", "oppRating"]) f[r + "Min"].value = f[r + "Max"].value = "";
    this.chips();
    this.say("");
    const c = checkPosition(fen);
    if (!c.ok) {
      this.posClear();
      f.fen.value = fen;
      this.posBad(c.error);
      return false;
    }
    this.posFen(c.fen);
    return true;
  }

  // top(db, fen, ref): the #/explorer/top/… address: top games from fen (the Book tab's Lichess filters), previewing
  // ref as soon as it arrives. A FEN that won't do is said under the board, and false returned.
  top(db, fen, ref) {
    this.p.kind = "top";
    this.p.db = db === "lichess" ? "lichess" : "masters";
    this.keep();
    this.drawModes();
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
    this.wantParams = { db: this.p.db, fen: fenKey(c.fen) };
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
    if (p.kind === "top") {
      return {
        kind: "top", db: p.db, fen: this.chess.fen(),  // the start position is a position too
        speeds: p.db === "lichess" ? [...this.topSpeeds] : [], ratings: p.db === "lichess" ? [...this.topRatings] : [],
      };
    }
    return {
      kind: "", site: p.site, user: p.user, from: p.from, to: p.to, speeds: p.speeds, rated: p.rated, opponent: p.opponent,
      opening: this.form.elements.opening.value.trim(), fen: this.posValue(), rating: { ...p.rating }, oppRating: { ...p.oppRating },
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
        return this.form.elements.user.focus();
      }
      for (const r of ["rating", "oppRating"]) {
        if (body[r].min && body[r].max && body[r].min > body[r].max) {
          this.say(t("sync.find.badRange"));
          return this.form.elements[r + "Min"].focus();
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
    return `<tr data-id="${esc(r.id)}" class="${r.inLibrary ? "r-in" : ""}${cur ? " cur" : ""}">` +
      `<td class="c-pick">${pick}</td><td class="num c-date">${esc(shortDate(r.date))}${list}</td>` +
      `<td class="c-player c-w"><span class="pn">${esc(r.white || "?")}</span></td><td class="c-elo c-welo num">${r.whiteElo || ""}</td>` +
      `<td class="c-score num" aria-label="${esc(resultText(r.result))}">${score}</td>` +
      `<td class="c-player c-b"><span class="pn">${esc(r.black || "?")}</span></td><td class="c-elo c-belo num">${r.blackElo || ""}</td>` +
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
