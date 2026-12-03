// Play's setup sheet: the opponent (a friend on this screen, or the bot at a chosen strength), the players, the time,
// the start position and the options, with a preview board. It remembers the last choices. Start saves the new game
// on the server (ctx.begin) and the game screen takes over (play.js). Its keys are registered in play.js.
import { S, app } from "../state.js";
import { esc, el, toast, ask, dropdown, openDropdown, withKey } from "../ui.js";
import { Board } from "../board/board.js";
import { ensureEngine } from "../engine.js";
import { START, checkPosition } from "../position.js";
import { colourName } from "../words.js";

// ── the setup's choices ──
const OPPONENTS = [
  { value: "friend", text: "Friend", note: "on this screen" },
  { value: "bot", text: "Bot", note: "Stockfish" },
];
const COLOURS = [
  { value: "white", text: "White" },
  { value: "black", text: "Black" },
  { value: "random", text: "Random", note: "decided at the start" },
];
const TIMES = [
  { value: "none", text: "None", note: "no clocks" },
  { value: "3+2", text: "3+2", note: "blitz" },
  { value: "5+3", text: "5+3", note: "blitz" },
  { value: "10+5", text: "10+5", note: "rapid" },
  { value: "15+10", text: "15+10", note: "rapid" },
  { value: "30+0", text: "30+0", note: "classical" },
  { value: "custom", text: "Custom", note: "minutes + seconds" },
];
const STARTS = [
  { value: "standard", text: "Standard" },
  { value: "fen", text: "From FEN" },
  { value: "editor", text: "Board editor", note: "set it up" },
];
// The bot's strength: Stockfish's UCI_Elo range, with named stops on the way
export const ELO = { min: 1320, max: 3190, step: 10 };
export const STOPS = [[1400, "Club"], [1800, "Strong club"], [2100, "Expert"], [2400, "Master"], [2750, "Super-GM"], [3190, "Max"]];
const clampElo = (v) => Math.min(ELO.max, Math.max(ELO.min, Math.round(v / ELO.step) * ELO.step));
// the strength in words: a stop's name, or where it lies between two
function eloWords(v) {
  const at = STOPS.find(([e]) => e === v);
  if (at) return at[1];
  const next = STOPS.findIndex(([e]) => e > v);
  if (next === 0) return `below ${STOPS[0][1]}`;
  return `between ${STOPS[next - 1][1]} and ${STOPS[next][1]}`;
}
const frac = (v) => (v - ELO.min) / (ELO.max - ELO.min);
export const botName = (elo) => `Stockfish (${elo})`;

// What the setup remembers between visits (opponent, names, strength, time, options). localStorage can be missing or
// refuse (private windows, blocked storage), so every access is guarded and the defaults stand in.
const SAVED = "ericscastle.play.setup";
const DEFAULTS = {
  opponent: "friend", white: "", black: "", you: "", elo: 1800, colour: "white",
  time: "10+5", minutes: "10", inc: "5", takebacks: true, autoFlip: false, hints: true,
};
function loadSetup() {
  try {
    const p = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SAVED) || "{}") };
    p.elo = clampElo(Number(p.elo) || DEFAULTS.elo);
    if (!OPPONENTS.some((o) => o.value === p.opponent)) p.opponent = "friend";
    if (!COLOURS.some((o) => o.value === p.colour)) p.colour = "white";
    return p;
  } catch {
    return { ...DEFAULTS };
  }
}
function saveSetup(s) {
  try { localStorage.setItem(SAVED, JSON.stringify(s)); } catch { /* not remembered; nothing else depends on it */ }
}

// setupScreen(ctx, { fen, current }): draws the sheet into ctx.root. fen: a start position to offer (#/play/fen/…);
// current: the game in progress, if any (offered to resume; Start asks before throwing it away). Returns the screen.
export function setupScreen(ctx, { fen = "", current = null } = {}) {
  const pref = loadSetup();
  const root = ctx.root;
  const ticks = STOPS.map(([e]) => `<i style="--f: ${frac(e).toFixed(4)}"></i>`).join("");
  const stops = STOPS.map(([e, name]) => `<button class="inl pl-stop" type="button" data-elo="${e}">${esc(name)} <span class="num">${e}</span></button>`).join("");
  root.innerHTML = `
    <section class="pl">
      <div class="pl-main"><div class="pl-board"></div></div>
      <aside class="pl-side">
        <p class="label faint">Play</p>
        <h1 class="pl-h">A new game</h1>
        ${current ? `<p class="pl-note">A game is in progress: ${esc(current.white)} against ${esc(current.black)}, ${current.moves.length} ${current.moves.length === 1 ? "move" : "moves"}. <button class="bk" type="button" data-act="resume" data-tip="${esc(withKey("Continue that game", "c"))}">Resume</button></p>` : ""}
        <div class="pl-form">
          <div class="pl-row"><span class="label faint" id="pl-l-opp">Opponent</span><span class="pl-cell"><span data-slot="opp"></span></span></div>
          <div class="pl-row" data-for="friend"><label class="label faint" for="pl-white">White</label><input class="field" id="pl-white" maxlength="100" placeholder="White" autocomplete="off" value="${esc(pref.white)}"></div>
          <div class="pl-row" data-for="friend"><label class="label faint" for="pl-black">Black</label><input class="field" id="pl-black" maxlength="100" placeholder="Black" autocomplete="off" value="${esc(pref.black)}"></div>
          <div class="pl-row" data-for="bot"><label class="label faint" for="pl-elo">Strength</label>
            <div class="pl-elo">
              <p class="pl-elo-v"><output class="num" for="pl-elo" id="pl-elo-n"></output><span class="pl-elo-w"></span></p>
              <div class="pl-range"><input type="range" id="pl-elo" min="${ELO.min}" max="${ELO.max}" step="${ELO.step}" value="${pref.elo}" data-tip="${esc(withKey("The bot's Elo: ← → by 10, Page Up/Down by 100; [ ] jump between the named stops", "e"))}"><span class="pl-ticks" aria-hidden="true">${ticks}</span></div>
              <p class="pl-stops" role="group" aria-label="Named strengths">${stops}</p>
            </div></div>
          <div class="pl-row" data-for="bot"><span class="label faint" id="pl-l-colour">You play</span><span class="pl-cell"><span data-slot="colour"></span></span></div>
          <div class="pl-row" data-for="bot"><label class="label faint" for="pl-you">Your name</label><input class="field" id="pl-you" maxlength="100" placeholder="You" autocomplete="off" value="${esc(pref.you)}"></div>
          <div class="pl-row"><span class="label faint" id="pl-l-time">Time</span><span class="pl-cell"><span data-slot="time"></span>
            <span class="pl-custom" hidden><input class="field num" id="pl-min" inputmode="decimal" aria-label="Minutes each" value="${esc(pref.minutes)}"><span class="faint">min +</span>
            <input class="field num" id="pl-inc" inputmode="decimal" aria-label="Seconds added per move" value="${esc(pref.inc)}"><span class="faint">s a move</span></span></span></div>
          <div class="pl-row"><span class="label faint" id="pl-l-start">Start</span><span class="pl-cell"><span data-slot="start"></span></span></div>
          <div class="pl-row pl-row-wide pl-fen-row" hidden><label class="label faint" for="pl-fen">FEN</label><input class="field num" id="pl-fen" spellcheck="false" autocomplete="off" aria-describedby="pl-fen-check" placeholder="Paste a position"></div>
          <div class="pl-row"><span class="label faint">Options</span><span class="pl-opts">
            <label class="check" data-tip="${esc(withKey("Allow taking moves back", "u"))}"><input type="checkbox" id="pl-takebacks"${pref.takebacks ? " checked" : ""}> Takebacks</label>
            <label class="check" data-for="bot" data-tip="${esc(withKey("Allow asking the engine for a hint", "h"))}"><input type="checkbox" id="pl-hints"${pref.hints ? " checked" : ""}> Hints</label>
            <label class="check" data-for="friend" data-tip="${esc(withKey("Turn the board to the side to move", "f"))}"><input type="checkbox" id="pl-autoflip"${pref.autoFlip ? " checked" : ""}> Auto-flip</label></span></div>
        </div>
        <p class="pl-check-line" id="pl-fen-check" role="status" hidden></p>
        <p class="row"><button class="do" type="button" data-act="start" data-tip="${esc(withKey("Start the game", "s"))}">Start</button>
          <span class="faint pl-small">Clocks start after White's first move.</span></p>
      </aside>
    </section>`;

  const $ = (s) => root.querySelector(s);
  const mk = (opts, value, name, label, tip, k) => {
    const dd = dropdown(opts, value, { name });
    dd.setAttribute("aria-labelledby", label);
    dd.dataset.tip = withKey(tip, k);
    return dd;
  };
  const oppDD = mk(OPPONENTS, pref.opponent, "Opponent", "pl-l-opp", "Who you play against", "o");
  const colourDD = mk(COLOURS, pref.colour, "You play", "pl-l-colour", "Your colour against the bot", "y");
  const timeDD = mk(TIMES, pref.time, "Time", "pl-l-time", "The time each player has", "k");
  const startDD = mk(STARTS, fen ? "fen" : "standard", "Start", "pl-l-start", "Where the game starts", "p");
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

  // the start position: the preview board follows it, and a FEN that can't be played says why
  function showStart() {
    const useFen = startDD.value === "fen";
    $(".pl-fen-row").hidden = !useFen;
    fenCheck.hidden = !useFen;
    if (!useFen) {
      chosen = { fen: START, turn: "w" };
      board.set(START);
    } else {
      const c = fenEl.value.trim() ? checkPosition(fenEl.value) : { ok: false, error: "Paste a FEN to start from." };
      const bad = !c.ok || c.over;
      chosen = bad ? null : { fen: c.fen, turn: c.chess.turn() };
      fenCheck.classList.toggle("bad", bad);
      fenCheck.textContent = "";
      fenCheck.append(el("span", "pl-glyph", bad ? "×" : "✓"),
        document.createTextNode(!c.ok ? c.error : c.over ? `It's ${c.over} already: there's nothing to play.` : `A legal position, ${colourName(c.chess.turn())} to move.`));
      if (c.ok) board.set(c.fen);
    }
    $(".pl-small").textContent = `Clocks start after ${colourName(chosen?.turn || "w")}'s first move.`;
  }
  const showTime = () => {
    $(".pl-custom").hidden = timeDD.value !== "custom";
    $(".pl-small").hidden = timeDD.value === "none";
  };
  // the rows that belong to one opponent; the preview board turns to your side against the bot
  function showOpponent() {
    const opp = oppDD.value;
    for (const r of root.querySelectorAll("[data-for]")) r.hidden = r.dataset.for !== opp;
    board.flip(opp === "bot" && colourDD.value === "black" ? "black" : "white");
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
    const list = STOPS.map(([e]) => e);
    const to = d > 0 ? list.find((e) => e > v) ?? ELO.max : [...list].reverse().find((e) => e < v) ?? ELO.min;
    setElo(to);
  }

  function prefs() {
    return {
      opponent: oppDD.value, white: $("#pl-white").value.trim(), black: $("#pl-black").value.trim(), you: $("#pl-you").value.trim(),
      elo: Number(eloEl.value), colour: colourDD.value, time: timeDD.value,
      minutes: $("#pl-min").value.trim(), inc: $("#pl-inc").value.trim(),
      takebacks: $("#pl-takebacks").checked, autoFlip: $("#pl-autoflip").checked, hints: $("#pl-hints").checked,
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
    if (!(base >= 1 && base <= 36000)) return { error: "Custom time: the minutes must be more than 0 and at most 600." };
    if (!(inc >= 0 && inc <= 180)) return { error: "Custom time: the seconds added per move must be between 0 and 180." };
    return { tc: { base: base * 1000, inc: inc * 1000 } };
  }

  // choosing the bot needs the engine: ensureEngine offers to install it, and closing that keeps a friend
  let asking = false;
  async function pickOpponent() {
    if (oppDD.value === "bot" && !asking) {
      asking = true;
      oppDD.value = "friend";  // until the engine is there
      const ok = await ensureEngine("to play the bot");
      asking = false;
      if (dead) return;
      oppDD.value = ok ? "bot" : "friend";
    }
    showOpponent();
    saveSetup(prefs());
  }

  let starting = false;
  async function start() {
    if (starting) return;
    const p = prefs();
    saveSetup(p);
    const t = timeControl(p);
    if (t.error) return toast(t.error);
    if (!chosen) return toast(fenCheck.textContent.slice(1) || "That position can't be played.");
    starting = true;
    try {
      if (p.opponent === "bot" && !(await ensureEngine("to play the bot"))) return;
      if (dead) return;
      if (current && !(await ask("Start a new game?", `The game in progress (${current.white} against ${current.black}) will be thrown away.`, "Start", "do del"))) return;
      const state = {
        white: p.white || "White", black: p.black || "Black", opponent: "friend", bot: null,
        start: chosen.fen === START ? "" : chosen.fen, timeControl: t.tc,
        options: { takebacks: p.takebacks, autoFlip: p.autoFlip, hints: false },
        moves: [], clocks: [], takebacks: 0, hints: 0, started: "",
      };
      if (p.opponent === "bot") {
        const you = p.colour === "random" ? (Math.random() < 0.5 ? "white" : "black") : p.colour;
        const name = p.you || "You", bot = botName(p.elo);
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

  showTime();
  showStart();
  showElo();
  showOpponent();
  // a box's key: tick or untick it, as a click would (so the change is remembered)
  const toggle = (id) => {
    const box = $(id);
    if (!box.closest("[hidden]")) box.click();
  };
  return {
    screen: "setup", root, start,
    bot: () => oppDD.value === "bot",
    pick: (which) => openDropdown({ time: timeDD, start: startDD, opponent: oppDD, colour: colourDD }[which]),
    focusElo: () => eloEl.focus(),
    stepStop,
    toggle,
    resume: current && (() => ctx.resume(current)),
    destroy() {
      dead = true;
      root.removeEventListener("click", onClick);
      root.removeEventListener("change", onChange);
      document.removeEventListener("settings", onSettings);
      board.destroy();
    },
  };
}
