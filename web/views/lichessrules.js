// Lichess's time-control rules, as the app offers them (M6 Step 5): a clock's speed, which clocks Lichess
// accepts, and what each way of starting a game takes. Pure: no imports, no DOM, so the setup sheet, the
// challenge cards and the tests all read one table.

// the days per move an open or named challenge may use for correspondence
export const DAYS = [1, 2, 3, 5, 7, 10, 14];

// est: Lichess's estimate of a game's length in seconds: the clock plus 40 s for every second of increment.
export const estimate = (limit, inc) => (limit || 0) + 40 * (inc || 0);

// The speed's key, as Lichess names it: a correspondence game is one whatever its clock says.
export function speedOf(limit, inc, days = 0) {
  if (days > 0) return "correspondence";
  const est = estimate(limit, inc);
  return est < 30 ? "ultraBullet" : est < 180 ? "bullet" : est < 480 ? "blitz" : est < 1500 ? "rapid" : "classical";
}

// A clock Lichess accepts, in seconds: 0, 15, 30, 45, 90, or a whole number of minutes up to three hours.
export const validLimit = (limit) =>
  limit === 0 || limit === 15 || limit === 30 || limit === 45 || limit === 90 ||
  (Number.isInteger(limit) && limit >= 60 && limit <= 10800 && limit % 60 === 0);

// What each route takes: the most increment, and the slowest game (est) it may offer. The lobby only seeks
// rapid and slower, while a challenge or the AI takes blitz and slower; correspondence is allowed everywhere.
const INC_MAX = { seek: 180, challenge: 60, ai: 60, open: 60 };
const EST_MIN = { seek: 480, challenge: 180, ai: 180, open: 180 };

// routeCheck(route, {limit, inc, days}): can that route start this time control? {ok: true, speed}, or
// {ok: false, why: <i18n key>, speed}. Bullet is its own answer ({ok: false, bullet: true}): the UI offers
// lichess.org for it instead of an error.
export function routeCheck(route, { limit, inc, days = 0 } = {}) {
  const speed = speedOf(limit, inc, days);
  if (speed === "bullet" || speed === "ultraBullet") return { ok: false, bullet: true, speed };
  if (days > 0) {
    if (!DAYS.includes(days)) return { ok: false, why: "play.lichess.badDays", speed };
    return { ok: true, speed };
  }
  if (!validLimit(limit)) return { ok: false, why: "play.lichess.badLimit", speed };
  if (!(inc >= 0 && inc <= (INC_MAX[route] ?? 60))) return { ok: false, why: "play.lichess.badInc", speed };
  if (estimate(limit, inc) < (EST_MIN[route] ?? 180)) return { ok: false, why: route === "seek" ? "play.lichess.needRapid" : "play.lichess.needBlitz", speed };
  return { ok: true, speed };
}

// The catalog key of a speed's lowercase name (play.setup.blitz, …), for the words the setup and the cards use.
export const speedKey = (speed) => "play.setup." + String(speed || "").toLowerCase();
