// The entry module: loads the info and settings, then runs the views (one at a time, by the address's #/view),
// the top bar, the finder and the app-wide keys.
import { S, app, THEMES, MOTIONS } from "./state.js";
import { api, toast, initTips, initSoon, initKeys, key, showKeys, withKey, motion } from "./ui.js";
import { openFinder } from "./finder.js";
import library from "./views/library.js";
import play from "./views/play.js";
import analyse from "./views/analyse.js";
import guide from "./views/guide.js";
import settings from "./views/settings.js";

const VIEWS = { library, play, analyse, guide, settings };
const ORDER = ["library", "play", "analyse", "guide", "settings"];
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

app.setSettings = async (patch) => {
  try {
    S.settings = await api("/api/settings", { method: "PATCH", body: patch });
  } catch (err) {
    toast(err.message);
    return S.settings;
  }
  apply(S.settings);
  document.dispatchEvent(new CustomEvent("settings"));
  return S.settings;
};

// the next value of a setting, round its list: T and M
app.cycle = (name) => {
  const list = name === "theme" ? THEMES : MOTIONS;
  const i = list.findIndex((o) => o.value === S.settings[name]);
  const next = list[(i + 1) % list.length];
  app.setSettings({ [name]: next.value }).then(() => toast((name === "theme" ? "Theme: " : "Motion: ") + next.text));
};

app.revealData = async () => {
  try {
    await api("/api/data/reveal", { method: "POST" });
  } catch (err) {
    toast(err.message);
  }
};

// ── views: #/library, #/play, #/analyse, #/guide, #/settings, each with optional arguments: #/analyse/<game id> ──
let cleanup = null, first = true, shown = null;

// app.go("analyse", id) opens #/analyse/<id>. Arguments are URL-encoded, so any string is safe.
app.go = (id, ...args) => {
  const h = "#/" + [id, ...args.map((a) => encodeURIComponent(a))].join("/");
  if (location.hash !== h) location.hash = h;
};

function wanted() {
  const m = location.hash.match(/^#\/([a-z]+)((?:\/[^/]*)*)$/);
  if (!m || !VIEWS[m[1]]) return { id: "library", args: [] };
  const args = m[2].split("/").slice(1).map((a) => { try { return decodeURIComponent(a); } catch { return a; } });
  return { id: m[1], args };
}

// render(root, args): a view gets the address's arguments, and is drawn again when they change
function show() {
  const { id, args } = wanted();
  const key = id + "/" + args.join("/");
  if (key === shown) return;
  const same = id === S.view;
  if (cleanup) cleanup();
  cleanup = null;
  shown = key;
  S.view = id;
  const v = VIEWS[id];
  main.replaceChildren();
  main.className = "view view-" + id;
  cleanup = v.render(main, args) || null;
  document.title = id === "library" ? "Eric's Castle" : v.title + " · Eric's Castle";
  document.querySelectorAll(".tab").forEach((t) => {
    if (t.dataset.view === id) t.setAttribute("aria-current", "page");
    else t.removeAttribute("aria-current");
  });
  if (!first && !same) {
    scrollTo({ top: 0, behavior: "instant" });
    main.classList.remove("swap");
    void main.offsetWidth;
    main.classList.add("swap");
    main.focus({ preventScroll: true });
  }
  first = false;
}

// only #/… addresses are views; anything else (#view from the skip link) is a place on the page
addEventListener("hashchange", () => {
  if (location.hash === "" || location.hash.startsWith("#/")) show();
});

// ── the finder ──
function commands() {
  const list = ORDER.map((id, i) => ({ label: VIEWS[id].title, hint: String(i + 1), words: "go view open " + id, run: () => app.go(id) }));
  THEMES.forEach((o) => list.push({ label: "Theme: " + o.text, hint: S.settings.theme === o.value ? "current" : "", words: "appearance dark light mode colour color", run: () => app.setSettings({ theme: o.value }) }));
  MOTIONS.forEach((o) => list.push({ label: "Motion: " + o.text, hint: S.settings.motion === o.value ? "current" : "", words: "animation animations movement reduce", run: () => app.setSettings({ motion: o.value }) }));
  list.push({ label: "Open the data folder", hint: "Settings", words: "files folder games pgn", run: app.revealData });
  list.push({ label: "Show the keys", hint: "?", words: "keyboard shortcuts help", run: showKeys });
  return list;
}
const findBtn = document.getElementById("find-open");
app.find = () => openFinder(commands(), findBtn);
findBtn.addEventListener("click", app.find);

// ── keys that work anywhere ──
ORDER.forEach((id, i) => key({ keys: [String(i + 1)], label: VIEWS[id].title, group: "Go to", run: () => app.go(id) }));
key({ keys: ["/"], label: "Search and commands", group: "Anywhere", run: app.find });
key({ keys: ["?"], label: "Show the keys", group: "Anywhere", run: showKeys });
key({ keys: ["t"], label: "Switch theme: system, light, dark", group: "Anywhere", run: () => app.cycle("theme") });
key({ keys: ["m"], label: "Switch motion: expressive, calm, off", group: "Anywhere", run: () => app.cycle("motion") });

// ── the top bar ──
function topHeight() { root.style.setProperty("--top-h", top.offsetHeight + "px"); }
addEventListener("resize", topHeight);

// ── start ──
async function start() {
  try {
    [S.info, S.settings] = await Promise.all([api("/api/info"), api("/api/settings")]);
  } catch (err) {
    main.innerHTML = "";
    const p = document.createElement("p");
    p.className = "pad lede";
    p.textContent = err.message;
    main.appendChild(p);
    return;
  }
  apply(S.settings);
  document.querySelectorAll(".tab").forEach((t) => (t.dataset.tip = withKey(VIEWS[t.dataset.view].title, String(ORDER.indexOf(t.dataset.view) + 1))));
  document.querySelector(".brand").dataset.tip = withKey("Library", "1");
  findBtn.dataset.tip = withKey("Search and commands", "/");
  document.getElementById("foot-l").textContent = "Eric's Castle " + S.info.version;
  document.getElementById("to-top").addEventListener("click", () => scrollTo({ top: 0, behavior: motion() === "off" ? "instant" : "smooth" }));
  initTips();
  initSoon();
  initKeys(() => S.view);
  topHeight();
  show();
}
start();
