// Lichess and Chess.com accounts, as more than one view needs them: the sites' names, a sync job's states, an
// account's key, the sentence for games that can't be deleted while their account is in Live sync, and a countdown.
// Views import these from here, never from views/players.js (a view imports no other view).
import { app } from "./state.js";
import { toast } from "./ui.js";
import { t } from "./i18n/i18n.js";

// proper names, the same in every language
export const SITES = { lichess: "Lichess", chesscom: "Chess.com" };
// a sync job's states: still going, and over
export const ACTIVE = new Set(["queued", "running", "waiting"]);
export const ENDED = new Set(["done", "error", "cancelled"]);
// one account, whatever the case of its name: "lichess/z_sl"
export const keyOf = (site, name) => site + "/" + String(name || "").toLowerCase();

// Games synced from an account in Live sync can't be deleted (the library and Analyse say so): "… Remove Z_sl and
// erik from Live sync on the Explorer tab first …". accounts: [{ site, name }]
export function syncedWords(accounts) {
  const names = [...new Set(accounts.map((a) => a.name).filter(Boolean))];
  const list = names.length > 1 ? t("library.del.and", { list: names.slice(0, -1).join(", "), last: names.at(-1) }) : names[0] || "";
  return t("library.del.synced", { names: list });
}
// that, as a toast with Open the Explorer
export function syncedToast(accounts) {
  toast(syncedWords(accounts), { action: [t("library.del.openSync"), () => app.go("explorer")] });
}

// seconds left as "0:42", "1:05"
export const mmss = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
};
