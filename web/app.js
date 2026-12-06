// The entry module: loads the info and settings, then runs the views (one at a time, by the address's #/view),
// the top bar and the app-wide keys. The middle of the top bar (#top-mid) is empty: no view writes it now.
import { S, app, THEMES, MOTIONS, fairGame, fairTime } from "./state.js";
import { t } from "./i18n/i18n.js";
import { api, toast, initTips, initSoon, initKeys, key, showKeys, withKey, motion, esc, el } from "./ui.js";
import { socket } from "./socket.js";
import { initChallenges } from "./challenges.js";
import home from "./views/home.js";
import library from "./views/library.js";
import play from "./views/play.js";
import analyse from "./views/analyse.js";
import explorer from "./views/sync.js";
import progress from "./views/progress.js";
import guide from "./views/guide.js";
import settings from "./views/settings.js";
import editor from "./views/editor.js";

const VIEWS = { home, explorer, library, analyse, play, progress, guide, settings, editor };  // home, editor: no tab (not in ORDER)
// the tabs' order, and so their keys, 1–7. The app opens on the title page (an empty address is #/home), which the
// name in the top bar opens, and 0 (home.js)
const ORDER = ["explorer", "library", "analyse", "play", "progress", "guide", "settings"];
const root = document.documentElement;
const main = document.getElementById("view");
const top = document.getElementById("top");

// ── settings ──
function apply(set) {
  const change = () => {
    root.dataset.theme = set.theme;
    root.dataset.motion = set.motion;
  };
  // a theme change crossfades the whole page, where the browser can
  if (root.dataset.theme !== set.theme && document.startViewTransition && motion() !== "off") document.startViewTransition(change);
  else change();
}

// raise: a refusal is thrown (the caller says it in place, as Settings does under the contact email), not toasted
app.setSettings = async (patch, { raise = false } = {}) => {
  try {
    S.settings = await api("/api/settings", { method: "PATCH", body: patch });
  } catch (err) {
    if (raise) throw err;
    toast(err.message);
    return S.settings;
  }
  apply(S.settings);
  document.dispatchEvent(new CustomEvent("settings"));
  return S.settings;
};

// the next value of a setting, round its list: T and M. setSettings returns the settings it has (the old ones on a
// failed save, after its error toast), so only the new value means it saved.
app.cycle = (name) => {
  const list = name === "theme" ? THEMES : MOTIONS;
  const i = list.findIndex((o) => o.value === S.settings[name]);
  const next = list[(i + 1) % list.length];
  app.setSettings({ [name]: next.value }).then((set) => {
    if (set[name] === next.value) toast(t(name === "theme" ? "app.themeIs" : "app.motionIs", { value: next.text }));
  });
};

// A new language reloads the page: every module looks its words up as it loads (i18n.js), and the server writes
// the language into <html lang> before any of them runs. The address, and so the view, stay as they are.
app.setLanguage = async (code) => {
  if (code === S.settings.lang) return;
  const set = await app.setSettings({ lang: code });
  if (set.lang === code) location.reload();
};

app.revealData = async () => {
  try {
    await api("/api/data/reveal", { method: "POST" });
  } catch (err) {
    toast(err.message);
  }
};

// ── views: #/home, #/explorer, #/library, #/analyse, #/play, #/progress, #/guide, #/settings, each with optional arguments:
//    #/analyse/<game id> ──
let cleanup = null, first = true, shown = null;
// Each history entry gets a number in history.state (__nav) the first time it is shown, and every new entry the app
// pushes gets one too. So a show that finds one already there is the browser walking its history (back/forward), not a
// fresh pick: views like the Library then follow the address rather than where they were left.
let navSeq = 0;
const tagEntry = () => {
  if (history.state?.__nav != null) return;
  history.replaceState({ ...(history.state || {}), __nav: ++navSeq }, "");
};
const entryNav = () => history.state?.__nav != null;

// app.go("analyse", id) opens #/analyse/<id>. Arguments are URL-encoded, so any string is safe; = & + , : stay as
// they are (they are fine in an address and keep a query string like the library's filters readable).
const hashOf = (id, args) =>
  "#/" + [id, ...args.map((a) => encodeURIComponent(a).replace(/%(3D|26|2B|2C|3A)/g, (m) => decodeURIComponent(m)))].join("/");
app.go = (id, ...args) => {
  const h = hashOf(id, args);
  if (location.hash !== h) location.hash = h;
};

// app.setArgs(args, { replace }): the view shown keeps some of its state in the address (the library's filters), so
// reload, back and forward keep it. It changes the address without drawing the view again; back and forward still
// draw it with the arguments they come back to. replace: no new history entry (typing in a field).
app.setArgs = (args, { replace = false } = {}) => {
  const h = hashOf(S.view, args);
  if (location.hash === h) return;
  history[replace ? "replaceState" : "pushState"](null, "", h);
  tagEntry();
  shown = S.view + "/" + args.join("/");
};

function wanted() {
  const m = location.hash.match(/^#\/([a-z]+)((?:\/[^/]*)*)$/);
  if (!m || !VIEWS[m[1]]) return { id: "home", args: [] };
  const args = m[2].split("/").slice(1).map((a) => { try { return decodeURIComponent(a); } catch { return a; } });
  while (args.length && args[args.length - 1] === "") args.pop();  // #/analyse/ is #/analyse, not game ""
  return { id: m[1], args };
}

// render(root, args): a view gets the address's arguments, and is drawn again when they change
function show() {
  // the Explorer was the Sync tab: an old address (a bookmark, the history) goes on to it, in place
  if (/^#\/sync(\/|$)/.test(location.hash)) history.replaceState(null, "", "#/explorer" + location.hash.slice("#/sync".length));
  // the Lichess sign-in's return moved from the Explorer to Settings: an old address goes on to it, in place
  if (/^#\/explorer\/signin(\/|$)/.test(location.hash)) history.replaceState(null, "", "#/settings/signin" + location.hash.slice("#/explorer/signin".length));
  const { id, args } = wanted();
  const key = id + "/" + args.join("/");
  const walking = entryNav();
  tagEntry();
  if (key === shown) return;
  const same = id === S.view;
  if (cleanup) {
    try { cleanup(); } catch (err) { console.error(err); }  // a half-destroyed view must not block the next one
  }
  cleanup = null;
  shown = key;
  S.view = id;
  const v = VIEWS[id];
  main.replaceChildren();
  main.className = "view view-" + id;
  try {
    cleanup = v.render(main, args, { history: walking }) || null;
  } catch (err) {
    console.error(err);
    shown = null;  // the same address can try again
    const p = document.createElement("p");
    p.className = "pad lede";
    p.textContent = t("app.viewFailed", { error: String(err?.message || err) });
    main.replaceChildren(p);
  }
  document.title = id === "home" ? "Eric's Castle" : v.title + " · Eric's Castle";  // the name isn't translated
  document.querySelectorAll(".tab").forEach((t) => {
    if (t.dataset.view === id) t.setAttribute("aria-current", "page");
    else t.removeAttribute("aria-current");
  });
  tabIntoView(first);
  if (!first && !same) {
    scrollTo({ top: 0, behavior: "instant" });
    main.classList.remove("swap");
    void main.offsetWidth;
    main.classList.add("swap");
    main.focus({ preventScroll: true });
  }
  first = false;
}

// only #/… addresses are views; anything else (#view from the skip link) is a place on the page. Before the info and
// settings are in, start() draws whichever address it finds once they are.
addEventListener("hashchange", () => {
  if (S.settings && (location.hash === "" || location.hash.startsWith("#/"))) show();
});

// ── the server gone: the program was closed (or the computer slept). After 3 s without the socket, a bar under the
//    top bar says so; the socket keeps trying, and when it's back the bar goes and a toast offers to reload the view
//    (what it shows may be out of date). ──
function watchServer() {
  let bar = null, timer = 0;
  socket.on("close", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (socket.connected || bar) return;
      bar = el("div", "offline-bar", t("app.offlineBar"));
      bar.setAttribute("role", "alert");
      document.body.appendChild(bar);
    }, 3000);
  });
  socket.on("open", () => {
    clearTimeout(timer);
    if (!bar) return;
    bar.remove();
    bar = null;
    toast(t("app.backAgain"), { action: [t("app.reload"), () => location.reload()] });
  });
}

// ── keys that work anywhere ──
const ANY = t("app.keys.anywhere");
ORDER.forEach((id, i) => key({ keys: [String(i + 1)], label: VIEWS[id].title, group: t("app.keys.goTo"), run: () => app.go(id) }));
key({ keys: ["?"], label: t("app.keys.show"), group: ANY, run: showKeys });
key({ keys: ["t"], label: t("app.keys.theme"), group: ANY, run: () => app.cycle("theme") });
key({ keys: ["m"], label: t("app.keys.motion"), group: ANY, run: () => app.cycle("motion") });

// ── the top bar ──
// The name, the view's middle (#top-mid) and the tabs share one row while they fit. When they don't (seven tabs in a
// window under a laptop's width, longer words as in German), the tabs go on a second row of their own, as on a phone
// (.top.tight in theme.css). Measured on the row's own terms, so it doesn't flip back and forth: the name and the
// middle as they are, the tabs from the first one's left to the last one's right.
const tabs = top.querySelector(".tabs"), brand = top.querySelector(".brand"), mid = document.getElementById("top-mid");
function topFit() {
  const all = tabs.querySelectorAll(".tab"), rem = parseFloat(getComputedStyle(root).fontSize);
  const row = all[all.length - 1].getBoundingClientRect().right - all[0].getBoundingClientRect().left;
  const pad = 2 * parseFloat(getComputedStyle(top).paddingLeft), gaps = 2 * rem, grow = 0.5 * rem;  // grow: the current tab's type
  top.classList.toggle("tight", brand.offsetWidth + mid.scrollWidth + row + gaps + pad + grow > top.clientWidth);
}
function topHeight() {
  topFit();
  root.style.setProperty("--top-h", top.offsetHeight + "px");
}

// The fair-play indicator (#top-mid): while a Lichess game is in progress, a quiet dot and words, hovered (or
// focused) to say which game and why the aids are off, with a link to it on lichess.org and, when the game is played
// here too, one to the app's board. A game played on the website (or a bullet handoff, before the game is known)
// says where it is played instead. topFit measures it with the rest of the row, so the tabs go to their own row
// when it no longer fits.
// untilText(v): the handoff's end in the user's own time format ("until 14:32"). The server gives unix ms; a date
// string is accepted too, so a shape change can't break the card.
function untilText(v) {
  const ms = typeof v === "number" ? (v > 1e11 ? v : v * 1000) : Date.parse(v);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleTimeString(S.settings?.lang || undefined, { hour: "2-digit", minute: "2-digit" });
}

function drawFairplay() {
  mid.replaceChildren();
  const fp = S.fairplay;
  if (!fp?.locked) return;
  const g = fairGame();
  if (!g && !fp.handoff) return;
  const wrap = el("span", "top-fair");
  const who = g?.opponent || "?";
  const here = !!g && S.lgames.has(g.id);
  if (!g) {
    // the handoff alone: the user went to lichess.org to play and no game is known yet. A button (not a link) so
    // the card, and its "I'm not playing", opens on touch too, not only on hover or focus
    const b = el("button", "top-fair-a");
    b.type = "button";
    b.setAttribute("aria-expanded", "false");
    b.innerHTML = `<span class="top-fair-dot" aria-hidden="true"></span><span class="top-fair-words">${esc(t("app.fair.webWaiting"))}</span>`;
    const card = el("span", "top-fair-card");
    card.setAttribute("role", "tooltip");
    const until = untilText(fp.handoff.until);
    card.innerHTML = `
      <span>${esc(t("app.fair.handoff"))}</span>
      ${until ? `<span class="top-fair-until">${esc(t("app.fair.handoffUntil", { time: until }))}</span>` : ""}
      <button class="top-fair-act" type="button" data-fair="stop">${esc(t("app.fair.notPlaying"))}</button>`;
    b.addEventListener("click", () => b.setAttribute("aria-expanded", String(wrap.classList.toggle("on"))));
    card.querySelector("[data-fair]").addEventListener("click", async () => {
      try {
        await api("/api/lichess/handoff", { method: "DELETE" });
        // say so at once; the server's fairplay message follows with the truth
        if (S.fairplay) S.fairplay = { ...S.fairplay, handoff: null, locked: !!S.fairplay.games?.length };
        drawFairplay();
      } catch (err) {
        toast(err.message);
      }
    });
    wrap.append(b, card);
    mid.append(wrap);
    return;
  }
  const time = fairTime(g);
  wrap.innerHTML = `
    <a class="top-fair-a" href="${esc(g.url)}" target="_blank" rel="noopener noreferrer">
      <span class="top-fair-dot" aria-hidden="true"></span><span class="top-fair-words">${esc(here ? t("app.fair.playing") : t("app.fair.web", { time, opponent: who }))}</span>
    </a>
    <span class="top-fair-card" role="tooltip">
      <span class="top-fair-who">${esc(t("app.fair.speed", { opponent: who, speed: time }))}</span>
      <span>${esc(t("app.fair.locked", { opponent: who }))}</span>
      ${here ? `<a class="top-fair-open" href="#/play/lichess/${esc(g.id)}">${esc(t("app.fair.playHere"))}</a>` : ""}
      <a class="top-fair-open" href="${esc(g.url)}" target="_blank" rel="noopener noreferrer">${esc(t("app.fair.open"))}</a>
    </span>`;
  mid.append(wrap);
}
addEventListener("resize", topHeight);
new MutationObserver(() => { topHeight(); tabIntoView(true); }).observe(mid, { childList: true, subtree: true, characterData: true });

// On a narrow screen the tabs scroll sideways (longer words, as in German, need it): an edge with more tabs beyond it
// fades out (more-start, more-end in theme.css), and the current tab is brought into view.
function tabFade() {
  const more = tabs.scrollWidth - tabs.clientWidth;
  tabs.classList.toggle("more-start", more > 1 && tabs.scrollLeft > 1);
  tabs.classList.toggle("more-end", more > 1 && tabs.scrollLeft < more - 1);
}
function tabIntoView(now) {
  const cur = tabs.querySelector('[aria-current="page"]');
  if (cur && tabs.scrollWidth > tabs.clientWidth) {
    const t = tabs.getBoundingClientRect(), c = cur.getBoundingClientRect(), room = 40;  // past the fade
    const by = c.left < t.left + room ? c.left - t.left - room : c.right > t.right - room ? c.right - t.right + room : 0;
    if (by) tabs.scrollBy({ left: by, behavior: now || motion() === "off" ? "instant" : "smooth" });
  }
  tabFade();
}
tabs.addEventListener("scroll", tabFade, { passive: true });
// the current tab's type grows as it's chosen (--rond in theme.css): measure again once it has
tabs.addEventListener("transitionend", (e) => { if (e.target.matches?.('.tab[aria-current="page"]')) tabIntoView(true); });
addEventListener("resize", () => tabIntoView(true));
document.fonts?.ready.then(() => { topHeight(); tabIntoView(true); });

// ── the page's own words (index.html): data-t is an element's text, data-t-label its aria-label ──
document.querySelectorAll("[data-t]").forEach((e) => (e.textContent = t(e.dataset.t)));
document.querySelectorAll("[data-t-label]").forEach((e) => e.setAttribute("aria-label", t(e.dataset.tLabel)));

// ── start ──
// The live games' toasts: a game id seen once in this window never toasts again, and the games a new socket
// connection sends at once (at load, after a reconnect) are not news.
const seenGames = new Set();
const seenSaves = new Set();  // game ids whose save was toasted: once per game id in this window
let socketOpenedAt = -1e9;

async function start() {
  try {
    const [info, settings, fairplay, games, challenges] = await Promise.all([
      api("/api/info"), api("/api/settings"), api("/api/fairplay"), api("/api/lichess/games"),
      // a server from before M6 Step 5 has no challenge routes: the app still starts, with none
      api("/api/lichess/challenges").catch((err) => (err.status === 404 ? { challenges: [], seek: null } : Promise.reject(err))),
    ]);
    S.info = info;
    S.settings = settings;
    S.fairplay = fairplay;
    for (const g of games.games || []) {
      S.lgames.set(g.id, g);
      S.lgameAt.set(g.id, performance.now());
      seenGames.add(g.id);
    }
    for (const c of challenges.challenges || []) S.challenges.set(c.id, c);
    S.seek = challenges.seek || null;
  } catch (err) {
    main.innerHTML = "";
    const p = document.createElement("p");
    p.className = "pad lede";
    p.textContent = err.message;
    main.appendChild(p);
    return;
  }
  apply(S.settings);
  drawFairplay();
  // the fair-play state changes in one window and must show in every one at once: the socket says it (a new
  // connection gets the state as it is)
  socket.on("fairplay", (m) => {
    S.fairplay = m;
    drawFairplay();
    document.dispatchEvent(new CustomEvent("fairplay"));
  });
  // the handoff's fallback sync: when the window comes back after the user played on lichess.org, ask the server to
  // read the account (at most once per 30 s from this window; the server throttles it as well)
  let lastSync = 0;
  const syncHandoff = () => {
    if (!S.fairplay?.handoff || performance.now() - lastSync < 30000) return;
    lastSync = performance.now();
    api("/api/lichess/handoff/sync", { method: "POST" }).catch(() => {});  // a failure waits for the next focus
  };
  addEventListener("focus", syncHandoff);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) syncHandoff(); });
  socket.on("open", () => { socketOpenedAt = performance.now(); });
  watchServer();
  // the live games: each change replaces the view and tells the views; a drop forgets it; a save fills in its id
  socket.on("lgame", (m) => {
    const g = m.game;
    if (!g) return;
    const fresh = !seenGames.has(g.id);
    seenGames.add(g.id);
    S.lgames.set(g.id, g);
    S.lgameAt.set(g.id, performance.now());
    drawFairplay();
    document.dispatchEvent(new CustomEvent("lgame", { detail: { id: g.id } }));
    const opponent = g.color === "white" ? g.black : g.white;
    const name = opponent?.name || t("play.live.opponent");
    if (fresh && (g.status === "started" || g.status === "created") && performance.now() - socketOpenedAt > 2000 &&
      !location.hash.startsWith(`#/play/lichess/${g.id}`)) {
      toast(t("app.live.started", { opponent: name }), { action: [t("app.fair.playHere"), () => app.go("play", "lichess", g.id)] });
    }
  });
  socket.on("lgame.gone", (m) => {
    S.lgames.delete(m.id);
    S.lgameAt.delete(m.id);
    drawFairplay();
    document.dispatchEvent(new CustomEvent("lgame", { detail: { id: m.id } }));
  });
  socket.on("lgame.saved", (m) => {
    const g = S.lgames.get(m.gameId);
    if (g) {
      if (m.id) g.saved = m.id;
      else if (m.error) g.saveError = m.error;
    }
    document.dispatchEvent(new CustomEvent("lgame", { detail: { id: m.gameId } }));
    // a finished Lichess game was saved: say so, with Open to its analysis, once per game in this window, unless its
    // own board is on show (its result card says it). The server sends this once, as it happens, never on a connect,
    // so the started toasts' 2 s rule doesn't apply: a game may well end just after the app opens.
    if (seenSaves.has(m.gameId)) return;
    seenSaves.add(m.gameId);
    if (location.hash.startsWith(`#/play/lichess/${m.gameId}`)) return;
    if (m.error) return toast(t("app.saved.error", { error: m.error }));
    const who = m.opponent || "";
    const words = m.analysing ? (who ? "app.saved.analysing" : "app.saved.anonAnalysing") : who ? "app.saved" : "app.saved.anon";
    toast(t(words, { opponent: who }), m.id ? { action: [t("app.saved.open"), () => app.go("analyse", m.id)] } : {});
  });
  // the Lichess challenges and the seek: the whole set at a connection or a reset, one at a time after that.
  // Every change is a "challenges" event on document, as "lgame" is for the games (views and challenges.js read it).
  socket.on("challenges", (m) => {
    S.challenges = new Map((m.challenges || []).map((c) => [c.id, c]));
    S.seek = m.seek || null;
    document.dispatchEvent(new CustomEvent("challenges", { detail: { all: true } }));
  });
  socket.on("challenge", (m) => {
    if (!m.challenge) return;
    S.challenges.set(m.challenge.id, m.challenge);
    document.dispatchEvent(new CustomEvent("challenges", { detail: { id: m.challenge.id } }));
  });
  socket.on("challenge.gone", (m) => {
    const challenge = S.challenges.get(m.id) || null;
    S.challenges.delete(m.id);
    document.dispatchEvent(new CustomEvent("challenges", { detail: { gone: { ...m, challenge } } }));
  });
  socket.on("seek", (m) => {
    S.seek = m.seek || null;
    document.dispatchEvent(new CustomEvent("challenges", { detail: { seek: m } }));
  });
  document.querySelectorAll(".tab").forEach((t) => (t.dataset.tip = withKey(VIEWS[t.dataset.view].title, String(ORDER.indexOf(t.dataset.view) + 1))));
  document.querySelector(".brand").dataset.tip = withKey(t("app.view.home"), "0");
  document.getElementById("foot-l").textContent = "Eric's Castle " + S.info.version;
  document.getElementById("to-top").addEventListener("click", () => scrollTo({ top: 0, behavior: motion() === "off" ? "instant" : "smooth" }));
  initTips();
  initSoon();
  initChallenges();
  initKeys(() => S.view);
  topHeight();
  show();
}
start();
