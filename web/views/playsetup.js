// Play's setup sheet: the players, the time, the start position and the options, with a preview board. It remembers
// the last choices. Start saves the new game on the server (ctx.begin) and the game screen takes over (play.js).
import { S, app } from "../state.js";
import { esc, el, toast, ask, dropdown, openDropdown, withKey } from "../ui.js";
import { Board } from "../board/board.js";
import { START, checkPosition } from "../position.js";
import { colourName } from "../words.js";

// ── the setup's choices ──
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

// What the setup remembers between visits (names, time, options). localStorage can be missing or refuse
// (private windows, blocked storage), so every access is guarded and the defaults stand in.
const SAVED = "ericscastle.play.setup";
const DEFAULTS = { white: "", black: "", time: "10+5", minutes: "10", inc: "5", takebacks: true, autoFlip: false };
function loadSetup() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SAVED) || "{}") };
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
  root.innerHTML = `
    <section class="pl">
      <div class="pl-main"><div class="pl-board"></div></div>
      <aside class="pl-side">
        <p class="label faint">Play</p>
        <h1 class="pl-h">A new game</h1>
        ${current ? `<p class="pl-note">A game is in progress: ${esc(current.white)} against ${esc(current.black)}, ${current.moves.length} ${current.moves.length === 1 ? "move" : "moves"}. <button class="bk" type="button" data-act="resume" data-tip="${esc(withKey("Continue that game", "c"))}">Resume</button></p>` : ""}
        <div class="pl-form">
          <div class="pl-row"><span class="label faint">Opponent</span><span class="pl-opp"><span>Friend, on this screen</span>
            <button class="bk" type="button" aria-disabled="true" data-soon="Playing the bot" data-tip="The bot needs the engine: coming soon">Bot</button></span></div>
          <div class="pl-row"><label class="label faint" for="pl-white">White</label><input class="field" id="pl-white" maxlength="100" placeholder="White" autocomplete="off" value="${esc(pref.white)}"></div>
          <div class="pl-row"><label class="label faint" for="pl-black">Black</label><input class="field" id="pl-black" maxlength="100" placeholder="Black" autocomplete="off" value="${esc(pref.black)}"></div>
          <div class="pl-row"><span class="label faint" id="pl-l-time">Time</span><span class="pl-cell"><span data-slot="time"></span>
            <span class="pl-custom" hidden><input class="field num" id="pl-min" inputmode="decimal" aria-label="Minutes each" value="${esc(pref.minutes)}"><span class="faint">min +</span>
            <input class="field num" id="pl-inc" inputmode="decimal" aria-label="Seconds added per move" value="${esc(pref.inc)}"><span class="faint">s a move</span></span></span></div>
          <div class="pl-row"><span class="label faint" id="pl-l-start">Start</span><span class="pl-cell"><span data-slot="start"></span></span></div>
          <div class="pl-row pl-row-wide pl-fen-row" hidden><label class="label faint" for="pl-fen">FEN</label><input class="field num" id="pl-fen" spellcheck="false" autocomplete="off" aria-describedby="pl-fen-check" placeholder="Paste a position"></div>
          <div class="pl-row"><span class="label faint">Options</span><span class="pl-opts">
            <label class="check"><input type="checkbox" id="pl-takebacks"${pref.takebacks ? " checked" : ""}> Takebacks</label>
            <label class="check"><input type="checkbox" id="pl-autoflip"${pref.autoFlip ? " checked" : ""}> Auto-flip</label></span></div>
        </div>
        <p class="pl-check-line" id="pl-fen-check" role="status" hidden></p>
        <p class="row"><button class="do" type="button" data-act="start" data-tip="${esc(withKey("Start the game", "s"))}">Start</button>
          <span class="faint pl-small">Clocks start after White's first move.</span></p>
      </aside>
    </section>`;

  const $ = (s) => root.querySelector(s);
  const timeDD = dropdown(TIMES, pref.time, { name: "Time" });
  const startDD = dropdown(STARTS, fen ? "fen" : "standard", { name: "Start" });
  timeDD.setAttribute("aria-labelledby", "pl-l-time");
  startDD.setAttribute("aria-labelledby", "pl-l-start");
  timeDD.dataset.tip = withKey("The time each player has", "k");
  startDD.dataset.tip = withKey("Where the game starts", "p");
  $('[data-slot="time"]').replaceWith(timeDD);
  $('[data-slot="start"]').replaceWith(startDD);
  const fenEl = $("#pl-fen"), fenCheck = $("#pl-fen-check");
  fenEl.value = fen;

  const board = new Board($(".pl-board"), { coords: S.settings.coords });
  let chosen = null;  // the checked start position, or null when the FEN can't be used

  // the start position: the preview board follows it, and a FEN that can't be played says why
  function showStart() {
    const useFen = startDD.value === "fen";
    $(".pl-fen-row").hidden = !useFen;
    fenCheck.hidden = !useFen;
    if (!useFen) {
      chosen = { fen: START, turn: "w" };
      board.set(START);
      return;
    }
    const c = fenEl.value.trim() ? checkPosition(fenEl.value) : { ok: false, error: "Paste a FEN to start from." };
    const bad = !c.ok || c.over;
    chosen = bad ? null : { fen: c.fen, turn: c.chess.turn() };
    fenCheck.classList.toggle("bad", bad);
    fenCheck.textContent = "";
    fenCheck.append(el("span", "pl-glyph", bad ? "×" : "✓"),
      document.createTextNode(!c.ok ? c.error : c.over ? `It's ${c.over} already: there's nothing to play.` : `A legal position, ${colourName(c.chess.turn())} to move.`));
    if (c.ok) board.set(c.fen);
    $(".pl-small").textContent = `Clocks start after ${colourName(chosen?.turn || "w")}'s first move.`;
  }
  const showTime = () => {
    $(".pl-custom").hidden = timeDD.value !== "custom";
    $(".pl-small").hidden = timeDD.value === "none";
  };

  function prefs() {
    return {
      white: $("#pl-white").value.trim(), black: $("#pl-black").value.trim(), time: timeDD.value,
      minutes: $("#pl-min").value.trim(), inc: $("#pl-inc").value.trim(),
      takebacks: $("#pl-takebacks").checked, autoFlip: $("#pl-autoflip").checked,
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

  async function start() {
    const p = prefs();
    saveSetup(p);
    const t = timeControl(p);
    if (t.error) return toast(t.error);
    if (!chosen) return toast(fenCheck.textContent.slice(1) || "That position can't be played.");
    if (current && !(await ask("Start a new game?", `The game in progress (${current.white} against ${current.black}) will be thrown away.`, "Start", "do del"))) return;
    const state = {
      white: p.white || "White", black: p.black || "Black", opponent: "friend",
      start: chosen.fen === START ? "" : chosen.fen, timeControl: t.tc,
      options: { takebacks: p.takebacks, autoFlip: p.autoFlip },
      moves: [], clocks: [], takebacks: 0, started: "",
    };
    await ctx.begin(state);
  }

  timeDD.addEventListener("change", showTime);
  startDD.addEventListener("change", () => {
    // the editor is a view of its own: go there, taking a usable FEN along
    if (startDD.value === "editor") return app.go("editor", ...(chosen && chosen.fen !== START ? [chosen.fen] : []));
    showStart();
  });
  fenEl.addEventListener("input", showStart);
  const onClick = (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "start") start();
    if (act === "resume") ctx.resume(current);
  };
  root.addEventListener("click", onClick);
  // names, time and options are remembered as soon as they change, not only on Start (the dropdown's change event
  // doesn't bubble, so it saves on its own)
  const onChange = () => saveSetup(prefs());
  root.addEventListener("change", onChange);
  timeDD.addEventListener("change", onChange);
  const onSettings = () => board.setOptions({ coords: S.settings.coords });
  document.addEventListener("settings", onSettings);

  showTime();
  showStart();
  return {
    screen: "setup", root, start,
    pick: (which) => openDropdown(which === "time" ? timeDD : startDD),
    resume: current && (() => ctx.resume(current)),
    destroy() {
      root.removeEventListener("click", onClick);
      root.removeEventListener("change", onChange);
      document.removeEventListener("settings", onSettings);
      board.destroy();
    },
  };
}

