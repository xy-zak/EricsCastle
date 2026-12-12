// Lichess's time-control rules, as the app offers them (M6 Step 5): a clock's speed, which clocks Lichess
// accepts, and what each way of starting a game takes. Pure: no imports, no DOM, so the setup sheet, the
// challenge cards and the tests all read one table.

// the days per move an open or named challenge may use for correspondence
export const DAYS = [1, 2, 3, 5, 7, 10, 14];

// est: Lichess's estimate of a game's length in seconds: the clock plus 40 s for every second of increment.
export const estimate = (limit, inc) => (limit || 0) + 40 * (inc || 0);

// The speed's key, as Lichess names it: a correspondence game is one whatever its clock says.
// The bands are Go's too (internal/speed), kept in step by testdata/contract/speeds.json.
export function speedOf(limit, inc, days = 0) {
  if (days > 0) return "correspondence";
  const est = estimate(limit, inc);
  return est < 30 ? "ultraBullet" : est < 180 ? "bullet" : est < 480 ? "blitz" : est < 1500 ? "rapid" : "classical";
}

// A clock Lichess accepts, in seconds: 0, 15, 30, 45, 90, or a whole number of minutes up to three hours.
export const validLimit = (limit) =>
  limit === 0 || limit === 15 || limit === 30 || limit === 45 || limit === 90 ||
  (Number.isInteger(limit) && limit >= 60 && limit <= 10800 && limit % 60 === 0);

// What each route takes: the most increment. The lobby only seeks rapid and slower, while a challenge or the AI
// takes blitz and slower, and nothing takes bullet; correspondence is allowed everywhere.
// (Lichess's own rule: lila's isBoardCompatible, and the Board API's docs, "Rapid, Classical and Correspondence
// only. For direct challenges, games vs AI, and bulk pairing, Blitz is also possible.")
const INC_MAX = { seek: 180, challenge: 60, ai: 60, open: 60 };

// routeCheck(route, {limit, inc, days}): can that route start this time control? {ok: true, speed}, or
// {ok: false, why: <i18n key>, speed}. A game Lichess won't let the app play at all (bullet anywhere, blitz in
// the lobby) is its own answer, {ok: false, web: true, why, speed}: the UI offers it on lichess.org instead, with
// why as its one-line reason.
export function routeCheck(route, { limit, inc, days = 0 } = {}) {
  const speed = speedOf(limit, inc, days);
  if (speed === "bullet" || speed === "ultraBullet") return { ok: false, web: true, why: "play.lichess.webBullet", speed };
  if (route === "seek" && speed === "blitz") return { ok: false, web: true, why: "play.lichess.webBlitzSeek", speed };
  if (days > 0) {
    if (!DAYS.includes(days)) return { ok: false, why: "play.lichess.badDays", speed };
    return { ok: true, speed };
  }
  if (!validLimit(limit)) return { ok: false, why: "play.lichess.badLimit", speed };
  if (!(inc >= 0 && inc <= (INC_MAX[route] ?? 60))) return { ok: false, why: "play.lichess.badInc", speed };
  return { ok: true, speed };
}

// The catalog key of a speed's lowercase name (play.setup.blitz, …), for the words the setup and the cards use.
export const speedKey = (speed) => "play.setup." + String(speed || "").toLowerCase();
