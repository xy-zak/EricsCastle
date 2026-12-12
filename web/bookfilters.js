// The Book tab's filters, shared by Analyse's Book tab and Other games' top search: Lichess's explorer speeds and
// rating bands, their defaults, the keys they are remembered under, and the two helpers that read them back.
// Imported by views/analyse.js and views/search.js.
import { stored } from "./ui.js";

// the storage keys: one remembered setting for both views
export const BOOK_SPEEDS = "ericscastle.analyse.book.speeds";
export const BOOK_RATINGS = "ericscastle.analyse.book.ratings";

// Lichess's explorer speeds, as its API names them (explorer.Speeds), fastest first; the library's own words are
// lower case (words.js SPEEDS)
export const SPEEDS = ["ultraBullet", "bullet", "blitz", "rapid", "classical", "correspondence"];
// the explorer's rating bands (explorer.Ratings)
export const RATINGS = [0, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500];
export const SPEEDS_DEFAULT = ["bullet", "blitz", "rapid", "classical"];
export const RATINGS_DEFAULT = [1600, 1800, 2000, 2200, 2500];

// the rating bands from the lowest to the highest of a list: the slider picks a run of bands, so a stored list with
// holes in it reads as the whole span
export const ratingSpan = (list) => RATINGS.filter((n) => n >= Math.min(...list) && n <= Math.max(...list));

// a remembered filter list (the Book tab's speeds, ratings): only the known values, and never empty
export function storedList(key, fallback, all) {
  const got = stored.text(key, fallback.join(",")).split(",").map((v) => v.trim()).filter((v) => all.includes(v));
  return got.length ? [...new Set(got)] : fallback.slice();
}
