// The app's one state object, and the app{} hooks views use to ask the entry module (app.js) for something
// without importing it, so there are no import cycles.
import { t, has } from "./i18n/i18n.js";

export const S = {
  info: null, // { version, data, os, arch, languages: [{ code, name }], bot: { minElo, maxElo, waitMin, waitMax, clockShare } } from /api/info
  settings: null, // { theme, motion, lang, coords, legalDots, autoQueen, engineThreads, engineHash, names, autoAnalyse, analysisPreset, contact, checkUpdates } from /api/settings
  fairplay: null, // { locked, games: [{id, url, speed, perf, rated, opponent, opponentRating, ai, color, board}], stream } from /api/fairplay, kept current by the socket
  lgames: new Map(), // game id → boardView: the live Lichess games, from /api/lichess/games and the socket's "lgame"
  lgameAt: new Map(), // game id → performance.now() when its boardView arrived, so its clocks can be aged by the view's "age"
  challenges: new Map(), // challenge id → challengeView (in and out), from /api/lichess/challenges and the socket's "challenge"/"challenge.gone"
  seek: null, // seekView: the seek the server holds open for us, from /api/lichess/challenges and the socket's "seek"
  view: null, // the view shown: "home", "explorer", "library", "analyse", "study", "play", "progress", "guide", "settings" or "editor"
};

// The fair-play lock: while the signed-in Lichess account has a game going on, the server refuses every engine and
// book aid. These read S.fairplay, which app.js keeps current (a "fairplay" event on document when it changes).
export const fairLocked = () => !!S.fairplay?.locked;
export const fairGame = () => S.fairplay?.games?.[0] || null;
// the game's time in words for the indicator: its clock ("1+0"), the days per move of a correspondence game, or
// the speed's word while neither is known (the clock may come a moment after the game)
export const fairTime = (g) => {
  if (!g) return "";
  if (g.days) return t("app.fair.daysPerMove", { n: g.days });
  if (g.clock) return g.clock;
  return g.speed && has("analyse.speed." + g.speed) ? t("analyse.speed." + g.speed) : g.speed || "";
};
// the reason the aids are off, in the app's own words (the server says its own in a 403): the game, or, when only
// the handoff holds the lock, that the user went to lichess.org to play
export const fairSentence = () => {
  if (!fairLocked()) return "";
  const g = fairGame();
  if (!g && S.fairplay?.handoff) return t("app.fair.handoff");
  return t("app.fair.locked", { opponent: g?.opponent || "?" });
};

// The first live game still going (created or started), for #/play to open on: a game in progress beats the local one.
export const liveGame = () => {
  for (const g of S.lgames.values()) if (g.status === "created" || g.status === "started") return g;
  return null;
};

// The board options every view's board starts with, from the settings: one object, so a new board setting is added
// here once instead of in each view's constructor and its "settings" listener.
export const boardPrefs = () => ({ coords: S.settings.coords, legalDots: S.settings.legalDots, promote: S.settings.autoQueen ? () => "q" : undefined });

// the settings' choices, as dropdown options
export const THEMES = [
  { value: "system", text: t("app.theme.system"), note: t("app.theme.systemNote") },
  { value: "light", text: t("app.theme.light") },
  { value: "dark", text: t("app.theme.dark") },
];
export const MOTIONS = [
  { value: "expressive", text: t("app.motion.expressive"), note: t("app.motion.expressiveNote") },
  { value: "calm", text: t("app.motion.calm"), note: t("app.motion.calmNote") },
  { value: "off", text: t("app.motion.off"), note: t("app.motion.offNote") },
];
// how deeply games are analysed (analysisPreset): the engine's nodes per position, 250k, 1M, 4M
export const PRESETS = [
  { value: "quick", text: t("app.preset.quick"), note: t("app.preset.quickNote") },
  { value: "standard", text: t("app.preset.standard"), note: t("app.preset.standardNote") },
  { value: "deep", text: t("app.preset.deep"), note: t("app.preset.deepNote") },
];
// the languages, each in its own words (S.info.languages, from the folders in i18n/), once the info is in
export const languages = () => (S.info?.languages || []).map((l) => ({ value: l.code, text: l.name }));

// filled in by app.js: go(view, ...args), href(view, ...args), setArgs(args, { replace }), args(), setSettings(patch),
// setLanguage(code), revealData(). A changed setting also fires a "settings" event on document, for views that draw with it (the board).
export const app = {};

// what Analyse has open: its place, kept in this tab's sessionStorage by views/analyse.js, which the Library reads to
// mark that game's row. The game's id, or null (the free board, or nothing yet).
export const ANALYSE_PLACE = "ericscastle.analyse.place";
export function analysing() {
  try {
    const k = JSON.parse(sessionStorage.getItem(ANALYSE_PLACE));
    return k?.kind === "game" ? k.id : null;
  } catch {
    return null;
  }
}
