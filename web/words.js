// A game's values in words, shared by the views: sides, dates, results, time controls and clocks.
import { t } from "./i18n/i18n.js";

export const colourName = (c) => t(c === "w" ? "app.white" : "app.black");  // "w" | "b"

const MONTHS = t("app.months").split(" ");

// a PGN date: "2026.11.28" → "28 Nov 2026" (in German "28. Nov. 2026"); "2026.??.??" → "2026"; nothing readable → ""
export function longDate(d) {
  const [y, m, day] = String(d || "").split(".");
  if (!/^\d{4}$/.test(y || "")) return "";
  if (!/^\d\d$/.test(m || "") || +m < 1 || +m > 12) return y;
  const month = MONTHS[+m - 1];
  return /^\d\d$/.test(day || "") ? t("app.date.dmy", { d: +day, month, y }) : t("app.date.my", { month, y });
}

// "1/2-1/2" → "½–½", with real dashes; anything unfinished → "*"
export function resultText(r) {
  return r === "1/2-1/2" ? "½–½" : r === "1-0" ? "1–0" : r === "0-1" ? "0–1" : "*";
}

// a PGN TimeControl: "300+3" → "5+3" (minutes + seconds), as players say it; "-" or anything else → ""
export function tcText(tc) {
  const m = /^(\d+)\+(\d+)$/.exec(tc || "");
  if (!m) return "";
  const base = +m[1];
  const min = { 15: "¼", 30: "½", 45: "¾" }[base] || (base % 60 ? (base / 60).toFixed(1) : String(base / 60));
  return `${min}+${m[2]}`;
}

// a clock in ms: 298000 → "4:58"; under 10 s with tenths: "0:09.4"; an hour or more: "1:02:03"
export function clockText(ms) {
  const t = Math.max(0, ms), s = Math.floor(t / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const mmss = (h ? h + ":" + String(m).padStart(2, "0") : String(m)) + ":" + String(x).padStart(2, "0");
  return t < 10000 ? mmss + "." + Math.floor((t % 1000) / 100) : mmss;
}
