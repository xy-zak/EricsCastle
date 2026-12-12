// A game's values in words, shared by the views: sides, dates, results, time controls (a clock, a challenge's days
// per turn) and clocks, plus the small word helpers (cap).
import { t, num, has, LANG } from "./i18n/i18n.js";

export const colourName = (c) => t(c === "w" ? "app.white" : "app.black");  // "w" | "b"

// the language's date lists, split once: a language writes each as one space-joined sentence
export const MONTHS = t("app.months").split(" ");
export const MONTHS_LONG = t("app.monthsLong").split(" ");
export const WEEKDAYS = t("progress.weekdays").split(" ");
export const WEEKDAYS_LONG = t("progress.weekdaysLong").split(" ");

// a PGN date: "2026.11.28" → "28 Nov 2026" (in German "28. Nov. 2026"); "2026.??.??" → "2026"; nothing readable → ""
export function longDate(d) {
  const [y, m, day] = String(d || "").split(".");
  if (!/^\d{4}$/.test(y || "")) return "";
  if (!/^\d\d$/.test(m || "") || +m < 1 || +m > 12) return y;
  const month = MONTHS[+m - 1];
  return /^\d\d$/.test(day || "") ? t("app.date.dmy", { d: +day, month, y }) : t("app.date.my", { month, y });
}

// a typed day: 2025 / 2025-03 / 2025-03-14 (dots and slashes too) → "2025-03-14"; a start fills in the first day,
// an end (end = true) the last; a day past the month's end (31 Feb) is its last day. "" stays ""; anything else → null.
const leap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export function typedDate(v, end = false) {
  v = String(v || "").trim();
  if (!v) return "";
  const m = /^(\d{4})(?:[-./](\d{1,2}))?(?:[-./](\d{1,2}))?$/.exec(v);
  if (!m || (m[2] && (+m[2] < 1 || +m[2] > 12)) || (m[3] && (+m[3] < 1 || +m[3] > 31))) return null;
  const y = m[1];
  const mo = m[2] ? m[2].padStart(2, "0") : end ? "12" : "01";
  const last = new Date(Date.UTC(2001, +mo, 0)).getUTCDate() + (+mo === 2 && leap(+y) ? 1 : 0);  // (a year that isn't a leap year, then Feb 29 for one that is)
  const d = m[3] ? String(Math.min(+m[3], last)).padStart(2, "0") : end ? String(last) : "01";
  return `${y}-${mo}-${d}`;
}

// an ISO time's day as the library writes dates: "2023-03-04T…" → "4 Mar 2023"
export const isoDate = (iso) => longDate(String(iso || "").slice(0, 10).replace(/-/g, "."));

// a row's PGN date as a table shows it: "2026.11.28" → "2026-11-28"; "2026.??.??" loses the unknown parts; none → "—"
export const shortDate = (d) => (d ? d.replace(/\./g, "-").replace(/-\?\?/g, "") : "—");

// how long ago an ISO time was, in words: "just now", "5 min ago", "2 h ago", "yesterday", "3 days ago", "on 4 Mar 2023"
export function ago(iso) {
  const at = Date.parse(iso || "");
  if (!isFinite(at)) return "";
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 60) return t("app.ago.now");
  if (s < 3600) return t("app.ago.min", { n: Math.floor(s / 60) });
  if (s < 86400) return t("app.ago.h", { n: Math.floor(s / 3600) });
  const d = Math.floor(s / 86400);
  if (d < 30) return t("app.ago.d", { n: d, count: num(d) });
  return t("app.ago.on", { date: isoDate(iso) });
}

// a time still to come in words, rounded: under a minute → "under a minute"; under an hour → "about 25 min"; else
// minutes to the nearest 5, "about 1 h 15 min" ("about 2 h" on the hour). Each already says "about": a sentence
// puts it in a hole ("{time} left").
export function duration(seconds) {
  const s = Math.max(0, +seconds || 0), min = Math.round(s / 60);
  if (s < 60) return t("app.dur.under");
  if (min < 60) return t("app.dur.min", { n: min });
  const total = Math.round(s / 300) * 5, h = Math.floor(total / 60), m = total % 60;
  return m ? t("app.dur.hmin", { h, m }) : t("app.dur.h", { h });
}

// "1/2-1/2" → "½–½", with real dashes; anything unfinished → "*"
export function resultText(r) {
  return r === "1/2-1/2" ? "½–½" : r === "1-0" ? "1–0" : r === "0-1" ? "0–1" : "*";
}

// a result's two score boxes, White's then Black's, each [value, outcome]; undefined for an unfinished game
export const scoreBox = (r) =>
  ({ "1-0": [["1", "win"], ["0", "loss"]], "0-1": [["0", "loss"], ["1", "win"]], "1/2-1/2": [["½", "draw"], ["½", "draw"]] }[r]);

// plies to the move number a table shows ("1" for one or two plies); a row without a count is 0
export const movesOf = (plies) => Math.ceil((plies || 0) / 2);

// the library's speed vocabulary, fastest first (speed.All in Go; kept in step by testdata/contract/speeds.json)
export const SPEEDS = ["ultrabullet", "bullet", "blitz", "rapid", "classical", "correspondence", "untimed"];

// a speed's name from the catalog: "" when it has no word for it, so the caller can say the raw value.
// site: Chess.com calls correspondence "daily", as the live sync does
export const speedName = (s, site) =>
  s === "daily" || (site === "chesscom" && s === "correspondence") ? t(site === "chesscom" ? "sync.find.daily" : "sync.pl.daily")
  : s && has("library.speed." + s.toLowerCase()) ? t("library.speed." + s.toLowerCase()) : "";

// a game's clock as players say it, minutes + seconds: base 300, inc 3 → "5+3". base and inc are the row's (the
// server reads the TimeControl tag, index.ClockOf); no base (untimed, daily) → ""
export function tcText(base, inc) {
  if (!(base > 0)) return "";
  const min = { 15: "¼", 30: "½", 45: "¾" }[base] || (base % 60 ? (base / 60).toFixed(1) : String(base / 60));
  return `${min}+${inc || 0}`;
}

// a challenge's or a seek's time control in words: "5+3", "0+2", or a correspondence game's days per turn
export function timeWords(tc) {
  if (!tc) return "";
  if (tc.type === "correspondence") return t("play.live.daysPerTurn", { n: tc.daysPerTurn || 1 });
  const limit = tc.limit || 0;
  return limit ? tcText(limit, tc.increment || 0) : `0+${tc.increment || 0}`;
}

// a word or a speed's raw name with its first letter raised: "blitz" → "Blitz"
export const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");

// the number before a move at ply (0-based, from the game's start): "12." before White's move, "12…" before Black's
// (pgn.Numbered's rule in Go, for the engine's lines and Play's looking-back line; Go writes Black's as "12..." with
// three dots, this as one "…", as the app's text always has)
export const moveNumber = (ply) => `${Math.floor(ply / 2) + 1}${ply % 2 ? "…" : "."}`;

// a clock in ms: 298000 → "4:58"; under 10 s with tenths: "0:09.4"; an hour or more: "1:02:03"
export function clockText(ms) {
  const t = Math.max(0, ms), s = Math.floor(t / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const mmss = (h ? h + ":" + String(m).padStart(2, "0") : String(m)) + ":" + String(x).padStart(2, "0");
  return t < 10000 ? mmss + "." + Math.floor((t % 1000) / 100) : mmss;
}

// ── a player's country flag, from the code Lichess keeps in a profile ──
// Two letters ("DE", also "EU" and "XK") are a region: the flag is the two regional-indicator letters, the name the
// browser's own (Intl.DisplayNames, in the app's language). Lichess's other codes get their names from the catalog.
// Nothing is loaded from Lichess, only text.
const tagFlag = (sub) => "\u{1F3F4}" + [...sub].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("") + "\u{E007F}";
const SPECIAL = {
  "GB-ENG": [tagFlag("gbeng"), "england"],
  "GB-SCT": [tagFlag("gbsct"), "scotland"],
  "GB-WLS": [tagFlag("gbwls"), "wales"],
  "GB-NIR": ["", "northernIreland"],  // no flag emoji: the name alone
  "_earth": ["\u{1F30D}", "earth"],
  "_rainbow": ["\u{1F3F3}\uFE0F\u200D\u{1F308}", "rainbow"],
  "_pirate": ["\u{1F3F4}\u200D\u2620\uFE0F", "pirate"],
  "_transgender": ["\u{1F3F3}\uFE0F\u200D\u26A7\uFE0F", "transgender"],
  "_united-nations": ["\u{1F1FA}\u{1F1F3}", "unitedNations"],
};
let regions;

// flagOf("DE") → { emoji: "🇩🇪", name: "Germany" }; emoji is "" when the flag has none; a code it doesn't know → null
export function flagOf(code) {
  code = String(code || "").trim();
  if (/^[A-Za-z]{2}$/.test(code)) {
    code = code.toUpperCase();
    let name = code;
    try {
      regions ??= new Intl.DisplayNames([LANG], { type: "region" });
      name = regions.of(code) || code;
    } catch { /* a code the browser has no name for: the code stands in */ }
    return { emoji: String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)), name };
  }
  const known = SPECIAL[code.startsWith("_") ? code.toLowerCase() : code.toUpperCase()];
  return known ? { emoji: known[0], name: t("play.live.card.flag." + known[1]) } : null;
}
