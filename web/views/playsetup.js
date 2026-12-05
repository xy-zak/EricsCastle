// Play's setup sheet: the opponent (a friend on this screen, or the bot at a chosen strength), the players, the time,
// the start position and the options, with a preview board. It remembers the last choices. Start saves the new game
// on the server (ctx.begin) and the game screen takes over (play.js). Its keys are registered in play.js.
import { S, app, fairLocked, fairSentence, fairGame, fairTime } from "../state.js";
import { esc, el, toast, ask, dropdown, openDropdown, withKey, stored } from "../ui.js";
import { Board } from "../board/board.js";
import { ensureEngine } from "../engine.js";
import { START, checkPosition, legalWords, nothingToPlay } from "../position.js";
import { colourName } from "../words.js";
import { lichessRows, lichessSection, lichessNote } from "./playsetuplichess.js";
import { t, th } from "../i18n/i18n.js";

// ── the setup's choices ──
const OPPONENTS = [
  { value: "friend", text: t("play.setup.friend"), note: t("play.setup.friendNote") },
  { value: "bot", text: t("play.setup.bot"), note: "Stockfish" },
  { value: "lichess", text: "Lichess", note: lichessNote() },  // the note becomes the username once the account is in
];
const COLOURS = [
  { value: "white", text: t("app.white") },
  { value: "black", text: t("app.black") },
  { value: "random", text: t("play.setup.random"), note: t("play.setup.randomNote") },
];
const TIMES = [
  { value: "none", text: t("play.setup.none"), note: t("play.setup.noneNote") },
  { value: "3+2", text: "3+2", note: t("play.setup.blitz") },
  { value: "5+3", text: "5+3", note: t("play.setup.blitz") },
  { value: "10+5", text: "10+5", note: t("play.setup.rapid") },
  { value: "15+10", text: "15+10", note: t("play.setup.rapid") },
  { value: "30+0", text: "30+0", note: t("play.setup.classical") },
  { value: "custom", text: t("play.setup.custom"), note: t("play.setup.customNote") },
];
const STARTS = [
  { value: "standard", text: t("play.setup.standard") },
  { value: "fen", text: t("play.setup.fromFen") },
  { value: "editor", text: t("app.view.editor"), note: t("play.setup.editorNote") },
];
// The bot's strength range is the server's (/api/info: store.MinElo..MaxElo), so the slider can't offer a value the
// API refuses. The named stops are this screen's own.
const STEP = 10;
const botInfo = () => S.info.bot;  // app.js has S.info before any view draws
const STOPS = () => [
  [1400, t("play.setup.stop.club")], [1800, t("play.setup.stop.strongClub")], [2100, t("play.setup.stop.expert")],
  [2400, t("play.setup.stop.master")], [2750, t("play.setup.stop.superGM")], [botInfo().maxElo, t("play.setup.stop.max")],
];
const clampElo = (v) => { const b = botInfo(); return Math.min(b.maxElo, Math.max(b.minElo, Math.round(v / STEP) * STEP)); };
// the strength in words: a stop's name, or where it lies between two
function eloWords(v) {
  const stops = STOPS();
  const at = stops.find(([e]) => e === v);
  if (at) return at[1];
  const next = stops.findIndex(([e]) => e > v);
  if (next === 0) return t("play.setup.below", { stop: stops[0][1] });
  return t("play.setup.between", { low: stops[next - 1][1], high: stops[next][1] });
}
const frac = (v) => { const b = botInfo(); return (v - b.minElo) / (b.maxElo - b.minElo); };
const botName = (elo) => `Stockfish (${elo})`;

// What the setup remembers between visits (opponent, names, strength, time, options). localStorage can be missing or
// refuse (private windows, blocked storage), so every access is guarded and the defaults stand in.
const SAVED = "ericscastle.play.setup";
const DEFAULTS = {
  opponent: "friend", white: "", black: "", you: "", elo: 1800, colour: "white",
  time: "10+5", minutes: "10", inc: "5", takebacks: true, autoFlip: false, hints: true,
  // the Lichess part of the sheet
  lichessRoute: "seek", lichessName: "", lichessLevel: 3, lichessTime: "10+5", lichessMinutes: "10", lichessInc: "5",
  lichessRated: false, lichessColour: "random", lichessRangeLow: "", lichessRangeHigh: "",
};
function loadSetup() {
  const p = { ...DEFAULTS, ...stored.get(SAVED, {}) };
  p.elo = clampElo(Number(p.elo) || DEFAULTS.elo);
  if (!OPPONENTS.some((o) => o.value === p.opponent)) p.opponent = "friend";
  if (!COLOURS.some((o) => o.value === p.colour)) p.colour = "white";
  if (!["seek", "challenge", "open", "ai"].includes(p.lichessRoute)) p.lichessRoute = "seek";
  if (!COLOURS.some((o) => o.value === p.lichessColour)) p.lichessColour = "random";
  p.lichessLevel = Math.min(8, Math.max(1, Number(p.lichessLevel) || 3));
  return p;
}
function saveSetup(s) {
  stored.set(SAVED, s);
}

// setupScreen(ctx, { fen, current }): draws the sheet into ctx.root. fen: a start position to offer (#/play/fen/…);
// current: the game in progress, if any (offered to resume; Start asks before throwing it away). Returns the screen.
export function setupScreen(ctx, { fen = "", current = null } = {}) {
  const pref = loadSetup();
  const root = ctx.root;
  const stopsList = STOPS();
  const ticks = stopsList.map(([e]) => `<i style="--f: ${frac(e).toFixed(4)}"></i>`).join("");
  const stops = stopsList.map(([e, name]) => `<button class="inl pl-stop" type="button" data-elo="${e}">${esc(name)} <span class="num">${e}</span></button>`).join("");
  root.innerHTML = `
    <section class="pl">
      <div class="pl-main"><div class="pl-board"></div></div>
      <aside class="pl-side">
        <p class="label faint">${th("app.view.play")}</p>
        <h1 class="pl-h">${th("play.setup.title")}</h1>
        ${current ? `<p class="pl-note">${th("play.setup.inProgress", { white: current.white, black: current.black, n: current.moves.length })} <button class="do go" type="button" data-act="resume" data-tip="${esc(withKey(t("play.setup.resumeTip"), "c"))}">${th("play.setup.resume")}</button></p>` : ""}
        <p class="pl-fair-line" id="pl-fair" hidden></p>
        <div class="pl-form">
          <div class="pl-row"><span class="label faint" id="pl-l-opp">${th("play.setup.opponent")}</span><span class="pl-cell"><span data-slot="opp"></span></span></div>
          <div class="pl-row" data-for="friend"><label class="label faint" for="pl-white">${th("app.white")}</label><input class="field" id="pl-white" maxlength="100" placeholder="${esc(t("app.white"))}" autocomplete="off" value="${esc(pref.white)}"></div>
          <div class="pl-row" data-for="friend"><label class="label faint" for="pl-black">${th("app.black")}</label><input class="field" id="pl-black" maxlength="100" placeholder="${esc(t("app.black"))}" autocomplete="off" value="${esc(pref.black)}"></div>
          <div class="pl-row" data-for="bot"><label class="label faint" for="pl-elo">${th("play.setup.strength")}</label>
            <div class="pl-elo">
              <p class="pl-elo-v"><output class="num" for="pl-elo" id="pl-elo-n"></output><span class="pl-elo-w"></span></p>
              <div class="pl-range"><input type="range" id="pl-elo" min="${botInfo().minElo}" max="${botInfo().maxElo}" step="${STEP}" value="${pref.elo}" data-tip="${esc(withKey(t("play.setup.eloTip"), "e"))}"><span class="pl-ticks" aria-hidden="true">${ticks}</span></div>
              <p class="pl-stops" role="group" aria-label="${esc(t("play.setup.stops"))}">${stops}</p>
            </div></div>
          <div class="pl-row" data-for="bot"><span class="label faint" id="pl-l-colour">${th("play.setup.youPlay")}</span><span class="pl-cell"><span data-slot="colour"></span></span></div>
          <div class="pl-row" data-for="bot"><label class="label faint" for="pl-you">${th("play.setup.yourName")}</label><input class="field" id="pl-you" maxlength="100" placeholder="${esc(t("play.setup.you"))}" autocomplete="off" value="${esc(pref.you)}"></div>
          ${lichessRows()}
          <div class="pl-row" data-for-not="lichess"><span class="label faint" id="pl-l-time">${th("play.setup.time")}</span><span class="pl-cell"><span data-slot="time"></span>
            <span class="pl-custom" hidden><input class="field num" id="pl-min" inputmode="decimal" aria-label="${esc(t("play.setup.minutes"))}" value="${esc(pref.minutes)}"><span class="faint">${th("play.setup.minPlus")}</span>
            <input class="field num" id="pl-inc" inputmode="decimal" aria-label="${esc(t("play.setup.seconds"))}" value="${esc(pref.inc)}"><span class="faint">${th("play.setup.perMove")}</span></span></span></div>
          <!-- the Lichess rows bring their own .pl-custom and .pl-small: the friend/bot ones are named so they stay apart -->
          <div class="pl-row" data-for-not="lichess"><span class="label faint" id="pl-l-start">${th("play.setup.start")}</span><span class="pl-cell"><span data-slot="start"></span></span></div>
          <div class="pl-row pl-row-wide pl-fen-row" data-for-not="lichess" hidden><label class="label faint" for="pl-fen">FEN</label><input class="field num" id="pl-fen" spellcheck="false" autocomplete="off" aria-describedby="pl-fen-check" placeholder="${esc(t("play.setup.fenPlaceholder"))}"></div>
          <div class="pl-row" data-for-not="lichess"><span class="label faint">${th("play.setup.options")}</span><span class="pl-opts">
            <label class="check" data-tip="${esc(withKey(t("play.setup.takebacksTip"), "u"))}"><input type="checkbox" id="pl-takebacks"${pref.takebacks ? " checked" : ""}> ${th("play.setup.takebacks")}</label>
            <label class="check" data-for="bot" data-tip="${esc(withKey(t("play.setup.hintsTip"), "h"))}"><input type="checkbox" id="pl-hints"${pref.hints ? " checked" : ""}> ${th("play.setup.hints")}</label>
            <label class="check" data-for="friend" data-tip="${esc(withKey(t("play.setup.autoFlipTip"), "f"))}"><input type="checkbox" id="pl-autoflip"${pref.autoFlip ? " checked" : ""}> ${th("play.setup.autoFlip")}</label></span></div>
        </div>
        <p class="pl-check-line" id="pl-fen-check" role="status" hidden></p>
        <p class="row" data-for-not="lichess"><button class="do go" type="button" data-act="start" data-tip="${esc(withKey(t("play.setup.goTip"), "s"))}">${th("play.setup.go")}</button>
          <span class="faint pl-small" id="pl-clocks">${th("play.setup.clocks", { colour: colourName("w") })}</span></p>
      </aside>
    </section>`;

  const $ = (s) => root.querySelector(s);
  const mk = (opts, value, name, label, tip, k) => {
    const dd = dropdown(opts, value, { name });
    dd.setAttribute("aria-labelledby", label);
    dd.dataset.tip = withKey(tip, k);
    return dd;
  };
  const oppDD = mk(OPPONENTS, pref.opponent, t("play.setup.opponent"), "pl-l-opp", t("play.setup.opponentTip"), "o");
  const colourDD = mk(COLOURS, pref.colour, t("play.setup.youPlay"), "pl-l-colour", t("play.setup.colourTip"), "y");
  const timeDD = mk(TIMES, pref.time, t("play.setup.time"), "pl-l-time", t("play.setup.timeTip"), "k");
  const startDD = mk(STARTS, fen ? "fen" : "standard", t("play.setup.start"), "pl-l-start", t("play.setup.startTip"), "p");
  oppDD.id = "pl-opp"; colourDD.id = "pl-colour"; timeDD.id = "pl-time"; startDD.id = "pl-start";
  $('[data-slot="opp"]').replaceWith(oppDD);
  $('[data-slot="colour"]').replaceWith(colourDD);
  $('[data-slot="time"]').replaceWith(timeDD);
  $('[data-slot="start"]').replaceWith(startDD);
  const fenEl = $("#pl-fen"), fenCheck = $("#pl-fen-check"), eloEl = $("#pl-elo");
  fenEl.value = fen;

  const board = new Board($(".pl-board"), { coords: S.settings.coords });
  let chosen = null;  // the checked start position, or null when the FEN can't be used
  let dead = false;
  const li = lichessSection({
    root, pref, colours: COLOURS,
    save: () => saveSetup(prefs()),
    noteChanged: (note) => { OPPONENTS.find((o) => o.value === "lichess").note = note; },
  });

  // the start position: the preview board follows it, and a FEN that can't be played says why
  function showStart() {
    const useFen = startDD.value === "fen";
    $(".pl-fen-row").hidden = !useFen;
    fenCheck.hidden = !useFen;
    if (!useFen) {
      chosen = { fen: START, turn: "w" };
      board.set(START);
    } else {
      const c = fenEl.value.trim() ? checkPosition(fenEl.value) : { ok: false, error: t("play.setup.pasteFen") };
      const bad = !c.ok || c.over;
      chosen = bad ? null : { fen: c.fen, turn: c.chess.turn() };
      fenCheck.classList.toggle("bad", bad);
      fenCheck.textContent = "";
      fenCheck.append(el("span", "pl-glyph", bad ? "×" : "✓"),
        document.createTextNode(!c.ok ? c.error : c.over ? nothingToPlay(c.over) : legalWords(c.chess.turn())));
      if (c.ok) board.set(c.fen);
    }
    $("#pl-clocks").textContent = t("play.setup.clocks", { colour: colourName(chosen?.turn || "w") });
  }
  const showTime = () => {
    $("#pl-min").closest(".pl-custom").hidden = timeDD.value !== "custom";
    $("#pl-clocks").hidden = timeDD.value === "none";
  };
  // the rows that belong to one opponent; the preview board turns to your side against the bot or Lichess
  function showOpponent() {
    const opp = oppDD.value;
    for (const r of root.querySelectorAll("[data-for]")) r.hidden = r.dataset.for !== opp;
    for (const r of root.querySelectorAll("[data-for-not]")) r.hidden = r.dataset.forNot === opp;
    const colour = opp === "lichess" ? li.colour() : colourDD.value;
    board.flip((opp === "bot" || opp === "lichess") && colour === "black" ? "black" : "white");
    if (opp !== "lichess") showStart();
    li.show();
  }
  function showElo() {
    const v = Number(eloEl.value), words = eloWords(v);
    $("#pl-elo-n").textContent = String(v);
    $(".pl-elo-w").textContent = words;
    eloEl.setAttribute("aria-valuetext", `${v}, ${words}`);
    $(".pl-range").style.setProperty("--f", frac(v).toFixed(4));
    for (const b of root.querySelectorAll(".pl-stop")) b.classList.toggle("on", Number(b.dataset.elo) === v);
  }
  function setElo(v) {
    eloEl.value = String(clampElo(v));
    showElo();
    saveSetup(prefs());
  }
  // [ and ]: the next named stop down or up from where the slider is
  function stepStop(d) {
    const v = Number(eloEl.value);
    const list = STOPS().map(([e]) => e);
    const to = d > 0 ? list.find((e) => e > v) ?? botInfo().maxElo : [...list].reverse().find((e) => e < v) ?? botInfo().minElo;
    setElo(to);
  }

  function prefs() {
    return {
      opponent: oppDD.value, white: $("#pl-white").value.trim(), black: $("#pl-black").value.trim(), you: $("#pl-you").value.trim(),
      elo: Number(eloEl.value), colour: colourDD.value, time: timeDD.value,
      minutes: $("#pl-min").value.trim(), inc: $("#pl-inc").value.trim(),
      takebacks: $("#pl-takebacks").checked, autoFlip: $("#pl-autoflip").checked, hints: $("#pl-hints").checked,
      ...li.prefs(),
    };
  }

  // the time control, or a sentence saying what's wrong with the custom one
  function timeControl(p) {
    if (p.time === "none") return { tc: null };
    if (p.time !== "custom") {
      const [m, i] = p.time.split("+").map(Number);
      return { tc: { base: m * 60000, inc: i * 1000 } };
    }
    // in whole seconds, as the PGN's TimeControl tag keeps them
    const base = Math.round(Number(p.minutes.replace(",", ".")) * 60), inc = Math.round(Number(p.inc.replace(",", ".") || "0"));
    if (!(base >= 1 && base <= 36000)) return { error: t("play.setup.badMinutes") };
    if (!(inc >= 0 && inc <= 180)) return { error: t("play.setup.badSeconds") };
    return { tc: { base: base * 1000, inc: inc * 1000 } };
  }

  // choosing the bot needs the engine: ensureEngine offers to install it, and closing that keeps a friend
  let asking = false;
  async function pickOpponent() {
    if (oppDD.value === "bot" && fairLocked()) {
      // the bot is an engine: not while a Lichess game is in progress
      oppDD.value = "friend";
      showOpponent();
      saveSetup(prefs());
      toast(fairSentence());
      return;
    }
    if (oppDD.value === "bot" && !asking) {
      asking = true;
      oppDD.value = "friend";  // until the engine is there
      const ok = await ensureEngine("bot");
      asking = false;
      if (dead) return;
      oppDD.value = ok ? "bot" : "friend";
    }
    showOpponent();
    saveSetup(prefs());
  }
  // the opponent's tip says why the bot can't be chosen while a Lichess game is in progress
  function fairTip() {
    oppDD.dataset.tip = fairLocked() ? fairSentence() : withKey(t("play.setup.opponentTip"), "o");
  }

  let starting = false;
  async function start() {
    if (starting) return;
    const p = prefs();
    saveSetup(p);
    if (p.opponent === "lichess") return li.start();  // Lichess starts its own game (a seek, a challenge, the AI)
    if (p.opponent === "bot" && fairLocked()) return toast(fairSentence()); // the bot waits for the Lichess game
    const time = timeControl(p);
    if (time.error) return toast(time.error);
    if (!chosen) return toast(fenCheck.textContent.slice(1) || t("play.setup.cantPlay"));
    starting = true;
    try {
      if (p.opponent === "bot" && !(await ensureEngine("bot"))) return;
      if (dead) return;
      if (current && !(await ask(t("play.setup.newTitle"), t("play.setup.newText", { white: current.white, black: current.black }), t("play.setup.go"), "do stop"))) return;
      if (dead) return;  // left while the question was open
      // the names left empty are the ones the fields show (in the app's language); they're saved with the game
      const state = {
        white: p.white || t("app.white"), black: p.black || t("app.black"), opponent: "friend", bot: null,
        start: chosen.fen === START ? "" : chosen.fen, timeControl: time.tc,
        options: { takebacks: p.takebacks, autoFlip: p.autoFlip, hints: false },
        moves: [], clocks: [], takebacks: 0, hints: 0, started: "",
      };
      if (p.opponent === "bot") {
        const you = p.colour === "random" ? (Math.random() < 0.5 ? "white" : "black") : p.colour;
        const name = p.you || t("play.setup.you"), bot = botName(p.elo);
        Object.assign(state, {
          white: you === "white" ? name : bot, black: you === "white" ? bot : name, opponent: "bot",
          bot: { elo: p.elo, side: you === "white" ? "black" : "white" },
          options: { takebacks: p.takebacks, autoFlip: false, hints: p.hints },
        });
      }
      await ctx.begin(state);
    } finally {
      starting = false;
    }
  }

  timeDD.addEventListener("change", showTime);
  startDD.addEventListener("change", () => {
    // the editor is a view of its own: go there, taking a usable FEN along
    if (startDD.value === "editor") return app.go("editor", ...(chosen && chosen.fen !== START ? [chosen.fen] : []));
    showStart();
  });
  oppDD.addEventListener("change", pickOpponent);
  colourDD.addEventListener("change", showOpponent);
  fenEl.addEventListener("input", showStart);
  eloEl.addEventListener("input", showElo);
  const onClick = (e) => {
    const b = e.target.closest("[data-act], [data-elo]");
    if (!b) return;
    if (b.dataset.elo) return setElo(Number(b.dataset.elo));
    if (b.dataset.act === "start") start();
    if (b.dataset.act === "resume") ctx.resume(current);
  };
  root.addEventListener("click", onClick);
  // everything is remembered as soon as it changes, not only on Start (the dropdowns' change event doesn't bubble,
  // so they save on their own)
  const onChange = () => saveSetup(prefs());
  root.addEventListener("change", onChange);
  for (const dd of [timeDD, colourDD]) dd.addEventListener("change", onChange);
  const onSettings = () => board.setOptions({ coords: S.settings.coords });
  document.addEventListener("settings", onSettings);

  // the quiet line at the top while a Lichess game is going on elsewhere (the website or a bullet handoff): where it
  // is played, its time and opponent, and a link to lichess.org. Nothing else on the sheet changes.
  function drawFairLine() {
    const line = $("#pl-fair");
    const g = fairGame();
    const web = !!g && !S.lgames.has(g.id);
    if (!web && !S.fairplay?.handoff) {
      line.hidden = true;
      line.replaceChildren();
      return;
    }
    const a = el("a", "inl add", t("app.fair.open"));
    a.href = web ? g.url : "https://lichess.org";
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    const words = web ? t("app.fair.web", { time: fairTime(g), opponent: g.opponent || "?" }) : t("app.fair.webWaiting");
    line.hidden = false;
    line.replaceChildren(document.createTextNode(words + " · "), a);
  }

  showTime();
  showStart();
  showElo();
  showOpponent();
  fairTip();
  drawFairLine();
  const onFairplay = () => { if (!dead) { fairTip(); drawFairLine(); } };
  document.addEventListener("fairplay", onFairplay);
  // a box's key: tick or untick it, as a click would (so the change is remembered)
  const toggle = (id) => {
    const box = $(id);
    if (!box.closest("[hidden]")) box.click();
  };
  return {
    screen: "setup", root, start,
    bot: () => oppDD.value === "bot",
    lichess: () => oppDD.value === "lichess",
    lichessAi: () => oppDD.value === "lichess" && li.route() === "ai",
    link: () => li.link(),
    copyLink: () => li.copyLink(),
    pick: (which) => {
      // the Lichess rows have their own dropdowns for the things the friend/bot rows hide
      if (which === "route" || which === "level") return li.pick(which);
      if ((which === "time" || which === "colour") && oppDD.value === "lichess") return li.pick(which);
      return openDropdown({ time: timeDD, start: startDD, opponent: oppDD, colour: colourDD }[which]);
    },
    focusElo: () => eloEl.focus(),
    stepStop,
    toggle,
    resume: current && (() => ctx.resume(current)),
    destroy() {
      dead = true;
      li.destroy();
      root.removeEventListener("click", onClick);
      root.removeEventListener("change", onChange);
      document.removeEventListener("settings", onSettings);
      document.removeEventListener("fairplay", onFairplay);
      board.destroy();
    },
  };
}
