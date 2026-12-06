// Play's setup sheet, the Lichess part (M6 Step 5): the opponent Lichess, its route (a seek in the lobby, a
// challenge to a player, an open challenge's link, or the Lichess AI), the player, the level, the time with its
// speed, rated, colour and the seek's rating range, then Start and the waiting lines (the seek we hold, the open
// challenges, the challenges we sent). It remembers its choices with the rest of the setup. playsetup.js mounts it.
import { S } from "../state.js";
import { api, esc, el, toast, dropdown, openDropdown, withKey, handoff } from "../ui.js";
import { DAYS, routeCheck } from "./lichessrules.js";
import { colourWord, expectGame, speedWord } from "../challenges.js";
import { clockText, tcText } from "../words.js";
import { rangeSlider } from "../range.js";
import * as lichess from "../lichess.js";
import { t, th } from "../i18n/i18n.js";

// The account the sheet plays as, asked for once when the sheet opens (the token stays on the server).
let account = { signedIn: false, username: "" };
export const lichessNote = () => (account.signedIn ? account.username : t("play.lichess.signInFirst"));

const ROUTES = () => [
  { value: "seek", text: t("play.lichess.seek"), note: t("play.lichess.seekNote") },
  { value: "challenge", text: t("play.lichess.challenge"), note: t("play.lichess.challengeNote") },
  { value: "open", text: t("play.lichess.open"), note: t("play.lichess.openNote") },
  { value: "ai", text: t("play.lichess.ai"), note: t("play.lichess.aiNote") },
];

// the times Lichess plays, with the clock in seconds; "custom" reads the fields, and a days-per-move choice is
// correspondence whatever the clocks say
const TIMES = [
  { value: "1+0", limit: 60, inc: 0 },
  { value: "2+1", limit: 120, inc: 1 },
  { value: "3+0", limit: 180, inc: 0 },
  { value: "3+2", limit: 180, inc: 2 },
  { value: "5+0", limit: 300, inc: 0 },
  { value: "5+3", limit: 300, inc: 3 },
  { value: "8+0", limit: 480, inc: 0 },
  { value: "7+2", limit: 420, inc: 2 },
  { value: "10+0", limit: 600, inc: 0 },
  { value: "10+5", limit: 600, inc: 5 },
  { value: "15+10", limit: 900, inc: 10 },
  { value: "30+0", limit: 1800, inc: 0 },
  { value: "30+20", limit: 1800, inc: 20 },
  { value: "custom" },
  ...DAYS.map((d) => ({ value: "days-" + d, days: d })),
];
const TIME_VALUES = TIMES.map((o) => o.value);

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
const isName = (n) => /^[A-Za-z0-9_-]{2,30}$/.test(n);

// The Lichess rows, inside the setup's form: the whole block is hidden unless Lichess is the opponent.
export function lichessRows() {
  return `
    <div data-for="lichess" class="pl-li">
      <div class="pl-row"><span class="label faint" id="pl-l-li-route">${th("play.lichess.route")}</span><span class="pl-cell"><span data-li-slot="route"></span></span></div>
      <div class="pl-row" data-li="challenge"><label class="label faint" for="pl-li-name">${th("play.lichess.player")}</label>
        <span class="pl-cell"><input class="field" id="pl-li-name" maxlength="30" spellcheck="false" autocomplete="off" aria-describedby="pl-li-name-bad"><span class="pl-check-line" id="pl-li-name-bad" role="status" hidden></span></span></div>
      <div class="pl-row" data-li="ai"><span class="label faint" id="pl-l-li-level">${th("play.lichess.level")}</span><span class="pl-cell"><span data-li-slot="level"></span></span></div>
      <div class="pl-row"><span class="label faint" id="pl-l-li-time">${th("play.setup.time")}</span><span class="pl-cell"><span data-li-slot="time"></span>
        <span class="pl-custom" data-li-custom hidden><input class="field num" id="pl-li-min" inputmode="decimal" aria-label="${esc(t("play.setup.minutes"))}"><span class="faint">${th("play.setup.minPlus")}</span>
        <input class="field num" id="pl-li-inc" inputmode="decimal" aria-label="${esc(t("play.setup.seconds"))}"><span class="faint">${th("play.setup.perMove")}</span></span></span></div>
      <p class="pl-li-what" id="pl-li-what" role="status"></p>
      <div class="pl-row" data-li="seek challenge open"><span class="label faint">${th("play.lichess.rated")}</span><span class="pl-cell"><label class="check"><input type="checkbox" id="pl-li-rated"> ${th("play.lichess.ratedBox")}</label></span></div>
      <div class="pl-row" data-li="ai"><span class="label faint">${th("play.lichess.rated")}</span><span class="pl-cell faint">${th("play.lichess.aiNeverRated")}</span></div>
      <div class="pl-row"><span class="label faint" id="pl-l-li-colour">${th("play.setup.youPlay")}</span><span class="pl-cell"><span data-li-slot="colour"></span><span class="faint pl-small" data-li="seek">${th("play.lichess.randomBest")}</span></span></div>
      <div class="pl-row" data-li="seek"><span class="label faint">${th("play.lichess.rating")}</span><span class="pl-cell pl-li-range" data-li-range></span></div>
      <p class="pl-li-signin" hidden>${th("play.lichess.signInLine")} <button class="do go" type="button" data-li-signin>${th("sync.in.button")}</button></p>
      <div class="pl-row"><span class="label faint">${th("play.lichess.start")}</span><span class="pl-cell">
        <button class="do go" type="button" data-li-start data-tip="${esc(withKey(t("play.lichess.startTip"), "s"))}">${th("play.lichess.seek")}</button>
        <a class="do go" data-li-web data-li-handoff="bullet" target="_blank" rel="noopener noreferrer" hidden>${th("play.lichess.playWeb")}</a>
      </span></div>
      <div class="pl-li-wait" role="status" aria-live="polite"></div>
    </div>`;
}

// lichessSection({ root, pref, colours, save, noteChanged }): the rows' controls and their behaviour. save() keeps
// the setup; noteChanged(note) updates the opponent dropdown's Lichess note when the account arrives.
export function lichessSection({ root, pref, colours, save, noteChanged }) {
  const $ = (s) => root.querySelector(s);
  let dead = false, starting = false, loaded = false;
  let timeValue = TIME_VALUES.includes(pref.lichessTime) ? pref.lichessTime : "10+5";
  let timeDD = null, levelDD = null, colourDD = null;
  let postedSeek = "";  // a correspondence seek posted to the lobby: no API can cancel it
  const gone = new Map();  // challenge id → {challenge, why, reason, at}: a declined or expired one, kept 30 s
  let timer = 0;

  // ── the controls ──
  const routeDD = dropdown(ROUTES(), pref.lichessRoute, { name: t("play.lichess.route") });
  routeDD.id = "pl-li-route";
  routeDD.setAttribute("aria-labelledby", "pl-l-li-route");
  routeDD.dataset.tip = withKey(t("play.lichess.routeTip"), "r");
  $('[data-li-slot="route"]').replaceChildren(routeDD);

  levelDD = dropdown([1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ value: String(n), text: String(n) })), String(pref.lichessLevel || 3), { name: t("play.lichess.level") });
  levelDD.id = "pl-li-level";
  levelDD.setAttribute("aria-labelledby", "pl-l-li-level");
  levelDD.dataset.tip = withKey(t("play.lichess.levelTip"), "l");
  $('[data-li-slot="level"]').replaceChildren(levelDD);

  colourDD = dropdown(colours, pref.lichessColour || "random", { name: t("play.setup.youPlay") });
  colourDD.id = "pl-li-colour";
  colourDD.setAttribute("aria-labelledby", "pl-l-li-colour");
  colourDD.dataset.tip = withKey(t("play.lichess.colourTip"), "y");
  $('[data-li-slot="colour"]').replaceChildren(colourDD);

  $("#pl-li-name").value = pref.lichessName || "";
  $("#pl-li-min").value = pref.lichessMinutes || "10";
  $("#pl-li-inc").value = pref.lichessInc || "5";
  $("#pl-li-rated").checked = !!pref.lichessRated;

  // the seek's rating range: the slider, with its typed fields keeping the ids the sheet reads
  const rating = rangeSlider({
    kind: "rating", min: 400, max: 3000, step: 50, openEnds: true, typed: true,
    lo: pref.lichessRangeLow || null, hi: pref.lichessRangeHigh || null, label: t("play.lichess.rating"),
  });
  const [lowField, highField] = rating.querySelectorAll(".rng-typed input");
  lowField.id = "pl-li-low"; highField.id = "pl-li-high";
  lowField.maxLength = highField.maxLength = 4;
  $("[data-li-range]").appendChild(rating);

  // ── the time: one dropdown, rebuilt when the route changes which choices it can take ──
  const optionTC = (o) => {
    if (o.value === "custom") {
      const min = Number($("#pl-li-min").value.replace(",", ".")) || 0;
      const inc = Number($("#pl-li-inc").value.replace(",", ".")) || 0;
      return { limit: Math.round(min * 60), inc: Math.round(inc), days: 0 };
    }
    if (o.days) return { limit: 0, inc: 0, days: o.days };
    return { limit: o.limit, inc: o.inc, days: 0 };
  };
  const chosenTC = () => optionTC(TIMES.find((x) => x.value === timeValue) || TIMES[0]);
  const timeText = (tc) => {
    if (tc.days) return t("play.lichess.daysOption", { n: tc.days });
    const limit = tc.limit || 0;
    return limit ? tcText(limit, tc.inc || 0) : `0+${tc.inc || 0}`;
  };
  const timeOpts = () => TIMES.map((o) => {
    const check = routeCheck(routeDD.value, optionTC(o));
    const note = o.value === "custom" ? t("play.setup.customNote") : speedWord(check.speed);
    const opt = { value: o.value, text: o.value === "custom" ? t("play.setup.custom") : o.days ? t("play.lichess.daysOption", { n: o.days }) : o.value, note };
    // one Lichess won't let the app play stays a choice, played on lichess.org: the note says so, the tip says why
    if (check.web && o.value !== "custom") { opt.note = `${note} · ${t("play.lichess.onWeb")}`; opt.tip = t(check.why); }
    else if (!check.ok && !check.web) { opt.disabled = true; opt.tip = t(check.why); }
    return opt;
  });
  function buildTime(announce = false) {
    const opts = timeOpts();
    let o = opts.find((x) => x.value === timeValue);
    if (!o || o.disabled) {
      const fallback = routeDD.value === "seek" ? "10+5" : "5+3";
      o = opts.find((x) => x.value === fallback && !x.disabled) || opts.find((x) => !x.disabled);
      if (announce) toast(t("play.lichess.timeMoved", { time: o.text }));
    }
    timeValue = o.value;
    const dd = dropdown(opts, timeValue, { name: t("play.setup.time") });
    dd.id = "pl-li-time";
    dd.setAttribute("aria-labelledby", "pl-l-li-time");
    dd.dataset.tip = withKey(t("play.setup.timeTip"), "k");
    dd.addEventListener("change", () => { timeValue = dd.value; showTime(); save(); });
    $('[data-li-slot="time"]').replaceChildren(dd);
    timeDD = dd;
    showTime();
  }

  function webLink() {
    const route = routeDD.value;
    if (route === "seek") return "https://lichess.org/#hook";
    if (route === "ai") return "https://lichess.org/#ai";
    if (route === "open") return "https://lichess.org/#friend";
    return "https://lichess.org/?user=" + encodeURIComponent($("#pl-li-name").value.trim()) + "#friend";
  }

  function showTime() {
    const tc = chosenTC(), check = routeCheck(routeDD.value, tc);
    $("[data-li-custom]").hidden = timeValue !== "custom";
    const what = $("#pl-li-what");
    what.classList.toggle("bad", !check.ok && !check.web);
    what.replaceChildren();
    if (check.web) {
      what.append(t(check.why) + " ");
      const a = el("a", "inl add", t("play.lichess.playWeb"));
      a.href = webLink();
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.dataset.liHandoff = handoffKind(check);
      what.append(a);
    } else if (!check.ok) {
      what.append(el("span", "pl-glyph", "×"), t(check.why));
    } else {
      what.append(`${cap(speedWord(check.speed))} · ${timeText(tc)}`);
    }
    updateStart();
  }

  // the handoff's kind: bullet, or a blitz seek sent to the lobby
  const handoffKind = (check) => (check.speed === "blitz" ? "lobby" : "bullet");

  function updateStart() {
    const check = routeCheck(routeDD.value, chosenTC());
    const btn = $("[data-li-start]"), web = $("[data-li-web]");
    const route = routeDD.value;
    btn.textContent = route === "seek" ? t("play.lichess.seek")
      : route === "challenge" ? t("play.lichess.sendChallenge")
      : route === "open" ? t("play.lichess.createLink") : t("play.lichess.playAi");
    btn.hidden = !!check.web;
    web.hidden = !check.web;
    if (check.web) { web.href = webLink(); web.dataset.liHandoff = handoffKind(check); }
    btn.disabled = !account.signedIn || (route === "seek" && !!S.seek);
  }

  function show() {
    const route = routeDD.value;
    for (const e of root.querySelectorAll("[data-li]")) e.hidden = !e.dataset.li.split(" ").includes(route);
    $(".pl-li-signin").hidden = !!account.signedIn;
    showTime();
    drawWaiting();
  }

  // ── the waiting lines: the held seek, a posted one, our challenges, and the ones just gone ──
  function line(...nodes) {
    const p = el("p", "pl-li-line");
    p.append(...nodes);
    return p;
  }
  function action(label, act, id, tip = "", cls = "bk") {
    const b = el("button", cls, label);
    b.type = "button";
    b.dataset.liAct = act;
    if (id) b.dataset.id = id;
    if (tip) b.dataset.tip = tip;
    return b;
  }
  const openOnes = () => [...S.challenges.values()].filter((c) => c.direction === "out" && c.open);
  function drawWaiting() {
    const box = $(".pl-li-wait");
    if (!box) return;
    const rows = [];
    if (S.seek) {
      const s = S.seek, secs = Math.max(0, Math.floor((Date.now() - (s.since || Date.now())) / 1000));
      rows.push(line(
        t("play.lichess.seeking", { rated: s.rated ? t("analyse.rated") : t("analyse.casual"), time: timeText({ limit: s.limit, inc: s.increment }) }),
        " · ", el("span", "num", clockText(secs * 1000)), " ", action(t("play.lichess.cancel"), "cancel-seek", null, "", "do stop")));
    }
    if (postedSeek) {
      const a = el("a", "inl add", t("play.lichess.openLobby"));
      a.href = "https://lichess.org/#hook";
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      rows.push(line(t("play.lichess.posted"), " ", a));
    }
    for (const c of [...S.challenges.values()].filter((c) => c.direction === "out" && !c.open).sort((a, b) => (a.since || 0) - (b.since || 0))) {
      const secs = Math.max(0, Math.floor((Date.now() - (c.since || Date.now())) / 1000));
      rows.push(line(
        t("play.lichess.challengeTo", { name: c.destUser?.name || "?", rating: c.destUser?.rating ? ` (${c.destUser.rating})` : "", time: timeWords(c), mode: c.rated ? t("analyse.rated") : t("analyse.casual") }),
        " · ", el("span", "num", clockText(secs * 1000)), " ", action(t("play.lichess.cancel"), "cancel", c.id, "", "do stop")));
    }
    for (const c of openOnes()) {
      const link = el("span", "pl-li-link", c.link || "");
      link.dataset.link = c.id;
      rows.push(line(
        t("play.lichess.openLine", { time: timeWords(c), mode: c.rated ? t("analyse.rated") : t("analyse.casual"), colour: colourWord(c.finalColor || c.color) }),
        " · ", link, " ", action(t("play.lichess.copy"), "copy", c.id, withKey(t("play.lichess.copy"), "x")), " ",
        action(t("play.lichess.cancel"), "cancel", c.id, "", "do stop")));
    }
    for (const [id, g] of gone) {
      const name = g.challenge.destUser?.name || "?";
      rows.push(line(g.why === "expired" ? t("play.lichess.noAnswer", { name })
        : t("play.lichess.declined", { name, reason: g.reason || t("play.lichess.noReason") })));
    }
    box.replaceChildren(...rows);
    updateStart();  // a held seek disables another one
  }
  const timeWords = (c) => {
    const tc = c.timeControl || {};
    if (tc.type === "correspondence") return t("play.live.daysPerTurn", { n: tc.daysPerTurn || 1 });
    const limit = tc.limit || 0;
    return limit ? tcText(limit, tc.increment || 0) : `0+${tc.increment || 0}`;
  };
  const needsTick = () => !!S.seek || gone.size > 0 || [...S.challenges.values()].some((c) => c.direction === "out" && !c.open);
  const pruneGone = () => { const now = Date.now(); for (const [id, g] of gone) if (now - g.at > 30000) gone.delete(id); };

  // ── copying a link: the clipboard can be missing or refuse on http, so the text is selected instead ──
  async function copy(text, id) {
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        toast(t("play.lichess.copied"));
        return;
      }
    } catch { /* refused: select it */ }
    const span = root.querySelector(`[data-link="${id}"]`);
    if (span) {
      const r = document.createRange();
      r.selectNodeContents(span);
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
    }
    toast(t("play.lichess.copyManually"));
  }
  const linkOf = (id) => S.challenges.get(id)?.link || "";
  const newestOpen = () => openOnes().sort((a, b) => (b.since || 0) - (a.since || 0))[0] || null;

  // ── Start ──
  function sayName(text) {
    const p = $("#pl-li-name-bad");
    p.hidden = !text;
    p.textContent = text || "";
    $("#pl-li-name").setAttribute("aria-invalid", String(!!text));
  }
  // Lichess's seek takes "low-high": an end left open is the slider's own end (400 or 3000), and both empty is no range
  function range() {
    const lo = $("#pl-li-low").value.trim(), hi = $("#pl-li-high").value.trim();
    if (!lo && !hi) return { ok: true, value: "" };
    const low = lo || "400", high = hi || "3000";
    if (!/^\d{1,4}$/.test(low) || !/^\d{1,4}$/.test(high) || Number(low) > Number(high)) return { ok: false };
    return { ok: true, value: low + "-" + high };
  }
  async function start() {
    if (starting) return;
    if (!account.signedIn) return toast(t("play.lichess.signInFirst"));
    const route = routeDD.value, tc = chosenTC(), check = routeCheck(route, tc);
    if (check.web) { handoff(handoffKind(check)); return window.open(webLink(), "_blank", "noopener,noreferrer"); }
    if (!check.ok) return toast(t(check.why));
    const color = colourDD.value, rated = $("#pl-li-rated").checked;
    let url, body;
    if (route === "seek") {
      if (S.seek) return toast(t("play.lichess.oneSeek"));
      const r = range();
      if (!r.ok) return toast(t("play.lichess.badRange"));
      body = { limit: tc.limit, increment: tc.inc, days: tc.days, rated, color, ratingRange: r.value };
      url = "/api/lichess/seek";
    } else if (route === "challenge") {
      const name = $("#pl-li-name").value.trim();
      if (!isName(name)) { sayName(t("play.lichess.badName")); return $("#pl-li-name").focus(); }
      body = { username: name, limit: tc.limit, increment: tc.inc, days: tc.days, rated, color };
      url = "/api/lichess/challenge";
    } else if (route === "open") {
      body = { limit: tc.limit, increment: tc.inc, days: tc.days, rated, color };
      url = "/api/lichess/challenge/open";
    } else {
      body = { level: Number(levelDD.value), limit: tc.limit, increment: tc.inc, days: tc.days, color };
      url = "/api/lichess/challenge/ai";
    }
    starting = true;
    try {
      const res = await api(url, { method: "POST", body });
      if (dead) return;
      gone.clear();
      if (route === "seek") {
        postedSeek = res?.posted || "";
      } else if (route === "challenge") {
        // it opens whenever the opponent accepts, from any view: the expectation lasts until it's gone
        if (res?.challenge) expectGame(res.challenge.id, Infinity);
      } else if (route === "open") {
        if (res?.challenge) { expectGame(res.challenge.id, Infinity); copy(res.link || res.challenge.link, res.challenge.id); }
      } else if (res?.gameId) {
        expectGame(res.gameId);
      }
      drawWaiting();
    } catch (err) {
      toast(err.message);
    } finally {
      starting = false;
    }
  }

  // ── events ──
  routeDD.addEventListener("change", () => { buildTime(true); show(); save(); });
  levelDD.addEventListener("change", save);
  colourDD.addEventListener("change", () => { show(); save(); });
  $("#pl-li-rated").addEventListener("change", save);
  $("#pl-li-name").addEventListener("input", () => { sayName(""); save(); });
  for (const id of ["#pl-li-min", "#pl-li-inc"]) $(id).addEventListener("input", () => { showTime(); save(); });
  rating.addEventListener("input", save);
  rating.addEventListener("change", save);

  const onClick = async (e) => {
    const sign = e.target.closest("[data-li-signin]");
    if (sign) {
      sign.disabled = true;
      try {
        await lichess.startSignin();
      } catch (err) {
        sign.disabled = false;
        toast(err.message);
      }
      return;
    }
    if (e.target.closest("[data-li-start]")) return start();
    const go = e.target.closest("[data-li-handoff]");
    if (go) handoff(go.dataset.liHandoff);  // the link opens as it would; the aids go off meanwhile
    const b = e.target.closest("[data-li-act]");
    if (!b) return;
    try {
      if (b.dataset.liAct === "cancel-seek") { await api("/api/lichess/seek", { method: "DELETE" }); postedSeek = ""; }
      else if (b.dataset.liAct === "cancel") await api(`/api/lichess/challenges/${encodeURIComponent(b.dataset.id)}/cancel`, { method: "POST" });
      else if (b.dataset.liAct === "copy") await copy(linkOf(b.dataset.id), b.dataset.id);
    } catch (err) {
      toast(err.message);
    }
  };
  root.addEventListener("click", onClick);

  const onChallenges = (e) => {
    const d = e.detail || {};
    if (d.gone) {
      const g = d.gone;
      if (g.challenge?.direction === "out") gone.set(g.id, { challenge: g.challenge, why: g.why, reason: g.reason, at: Date.now() });
    }
    if (d.seek) postedSeek = "";
    pruneGone();
    drawWaiting();
  };
  document.addEventListener("challenges", onChallenges);

  // the account: asked for once when the sheet opens; the opponent's note and the sign-in line follow it
  if (!loaded) {
    loaded = true;
    (async () => {
      account = await lichess.loadAccount();
      if (dead) return;
      noteChanged(lichessNote());
      show();
    })();
  }

  timer = setInterval(() => { if (dead) return; pruneGone(); if (needsTick()) drawWaiting(); }, 1000);
  buildTime(false);

  return {
    show,
    prefs: () => ({
      lichessRoute: routeDD.value, lichessName: $("#pl-li-name").value.trim(), lichessLevel: Number(levelDD.value),
      lichessTime: timeValue, lichessMinutes: $("#pl-li-min").value.trim(), lichessInc: $("#pl-li-inc").value.trim(),
      lichessRated: $("#pl-li-rated").checked, lichessColour: colourDD.value,
      lichessRangeLow: $("#pl-li-low").value.trim(), lichessRangeHigh: $("#pl-li-high").value.trim(),
    }),
    start,
    route: () => routeDD.value,
    colour: () => colourDD.value,
    pick: (which) => openDropdown({ route: routeDD, level: levelDD, time: timeDD, colour: colourDD }[which]),
    link: () => newestOpen()?.link || "",
    copyLink: () => { const c = newestOpen(); if (c) copy(c.link, c.id); },
    destroy() {
      dead = true;
      clearInterval(timer);
      root.removeEventListener("click", onClick);
      document.removeEventListener("challenges", onChallenges);
    },
  };
}
