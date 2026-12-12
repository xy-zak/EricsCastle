// The progress line under a running sync or search. The wait after a 429 is the same in both: its countdown,
// the bar draining over the wait it began with, and the bar's fill. The rest of each line's words differ on
// purpose (a sync counts games added, a search counts games scanned), so they stay in their views.
// Imported by views/players.js and views/search.js.
import { mmss } from "./accounts.js";
import { t } from "./i18n/i18n.js";

// waitProgress(was, until, site, now): a wait's line. `was` is { until, total } from the last tick (or undefined):
// total is the wait from when it was first seen, so the bar drains over the whole wait, never restarts. until is
// when it ends (ms; NaN when the server didn't say). Returns { wait, words, p01 }: keep `wait` for the next tick.
export function waitProgress(was, until, site, now = Date.now()) {
  const left = Number.isFinite(until) ? Math.max(0, until - now) : 0;
  if (!was || was.until !== until) was = { until, total: Math.max(1000, left) };
  return { wait: was, words: t("sync.run.slow", { site, time: mmss(left) }), p01: Math.max(0, Math.min(1, left / was.total)) };
}

// paintProgress(bar, p01): the bar's value and fill, or no value at all (p01 null: nothing to show yet)
export function paintProgress(bar, p01) {
  if (!bar) return;
  if (p01 == null) return void bar.removeAttribute("aria-valuenow");
  bar.setAttribute("aria-valuenow", String(Math.round(p01 * 100)));
  bar.querySelector("i")?.style.setProperty("--p", p01.toFixed(4));
}
