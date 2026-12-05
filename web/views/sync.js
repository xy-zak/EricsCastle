// The Explorer (the tab was called Sync): Lichess and Chess.com. Two sections, top to bottom:
//   1. Live sync: the accounts whose games are kept in step (players.js), and under them the contact email every
//      request to the sites carries (saved on leaving the field, refused in place, as Settings had it).
//   2. Other games: a search of any player's games, to pick from and add (search.js). Not a sync.
//
// The Lichess sign-in moved to Settings (#/settings/lichess): the Explorer no longer shows who is signed in. An old
// #/explorer/signin/<outcome> address is forwarded to Settings by app.js.
import { S, app } from "../state.js";
import { api, esc, key, toast, withKey } from "../ui.js";
import { Players } from "./players.js";
import { SITES } from "../accounts.js";
import { Search } from "./search.js";
import { checkPosition } from "../position.js";
import { t, th } from "../i18n/i18n.js";

let live = null;  // what's on screen while the Explorer is: { players, search, contact }, for the keys

export default {
  title: t("app.view.explorer"),
  render(root, args) {
    root.innerHTML = `
      <section class="page sy-page">
        <p class="label faint">${th("app.view.explorer")}</p>
        <h1 class="page-h">${th("sync.title")}</h1>
        <p class="lede">${th("sync.lede")}</p>
      </section>
      <h2 class="bar" id="sy-live-h">${th("sync.live.h")}</h2>
      <section class="pad sy-live" aria-labelledby="sy-live-h">
        <p class="lede sy-note">${th("sync.live.note")}</p>
        <div data-players></div>
        <div class="set-row sy-contact"><label class="label faint" for="sy-contact">${th("sync.contact")}</label><div class="set-contact">
          <input class="field" id="sy-contact" type="email" maxlength="254" spellcheck="false" autocomplete="off" autocapitalize="off" aria-describedby="sy-contact-bad"
            placeholder="${esc(t("sync.contactPlaceholder"))}" data-tip="${esc(withKey(t("sync.contactTip"), "e"))}"><p class="set-bad" id="sy-contact-bad" role="alert" hidden></p></div>
          <p class="faint">${th("sync.contactNote")}</p></div>
      </section>
      <h2 class="bar" id="sy-find-h">${th("sync.find.h")}</h2>
      <section class="pad sy-find" aria-labelledby="sy-find-h" data-search></section>`;

    const ac = new AbortController(), signal = ac.signal;
    const players = new Players(root.querySelector("[data-players]"), signal);
    const search = new Search(root.querySelector("[data-search]"), signal);

    // the contact email: saved on leaving the field (or Enter); the server checks it (it goes into a header), and a
    // refusal stays under the field, with what was typed, until it's fixed or Esc puts back the saved one
    const contactEl = root.querySelector("#sy-contact"), contactBad = root.querySelector("#sy-contact-bad");
    const contactSay = (text) => { contactBad.hidden = !text; contactBad.textContent = text; contactEl.setAttribute("aria-invalid", String(!!text)); };
    const shown = () => { if (document.activeElement !== contactEl && contactBad.hidden) contactEl.value = S.settings.contact || ""; };
    const saveContact = async () => {
      const v = contactEl.value.trim();
      if (v === (S.settings.contact || "")) { contactEl.value = v; return contactSay(""); }
      try {
        await app.setSettings({ contact: v }, { raise: true });
      } catch (err) {
        if (!signal.aborted) contactSay(err.message);
        return;
      }
      if (signal.aborted) return;
      contactSay("");
      shown();
      toast(t(v ? "sync.contactSaved" : "sync.contactCleared"));
    };
    contactEl.addEventListener("blur", saveContact, { signal });
    contactEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") contactEl.blur();
      if (e.key === "Escape") { contactEl.value = S.settings.contact || ""; contactSay(""); contactEl.blur(); }
    }, { signal });
    document.addEventListener("settings", shown, { signal });
    shown();

    live = { players, search, contact: contactEl };
    if (args[0] === "position") explore(root, search, args[1], args.slice(2).join("/"), signal);
    if (args[0] === "top") {
      const [db, fen, ref] = topParts(args);
      exploreTop(root, search, db, fen, ref, signal);
    }
    return () => {
      live = null;
      ac.abort();
    };
  },
};

// #/explorer/position/<site>/<FEN> (Analyse's Explore other games): Other games from that position at once. The site
// is lichess or chesscom, or "-" when the game's isn't known (played here, imported, the free board): then your first
// Live sync account's (Lichess with none). The player is your account there: the first with one of your names
// (Settings), else the first on that site; with none, the username field asks whose games, and nothing starts. The
// address becomes #/explorer at once, so a reload doesn't search again. The FEN may keep its slashes in the address.
async function explore(root, search, site, fen, signal) {
  app.setArgs([], { replace: true });
  let list = [];
  try {
    list = (await api("/api/players"))?.players || [];
  } catch {
    /* offline: no accounts to choose from, so the field asks */
  }
  if (signal.aborted) return;
  if (!SITES[site]) site = list[0]?.site || "lichess";
  const mine = (n) => (S.settings.names || []).some((m) => m.toLowerCase() === n.toLowerCase());
  const here = list.filter((p) => p.site === site), who = here.find((p) => mine(p.name)) || here[0];
  const fine = search.only(site, fen, who?.name || "");
  // after the view's entrance (view-in slides it up 0.625rem): scrolled during it, the heading ends under the top bar
  const head = root.querySelector("#sy-find-h");
  const enter = document.getAnimations().filter((a) => a.animationName === "view-in").map((a) => a.finished);
  Promise.allSettled(enter).then(() => { if (!signal.aborted) head.scrollIntoView({ block: "start", behavior: "instant" }); });
  if (!fine) return;
  if (who) return search.go();
  search.focusUser();
  search.say(t("sync.find.whose", { site: SITES[site] }), { bad: false });
}

// topParts splits #/explorer/top/<db>/<FEN>[/<ref>]: the FEN is one encoded argument (its slashes kept), but may be
// typed with its slashes, and the ref (an explorer id, no spaces) comes last.
function topParts(args) {
  const db = args[1] === "lichess" ? "lichess" : "masters";
  const rest = args.slice(2);
  let ref = "";
  if (rest.length > 1 && !rest[rest.length - 1].includes(" ")) {
    const noRef = rest.slice(0, -1).join("/");
    if (checkPosition(noRef).ok) {
      ref = rest.pop();
      rest.splice(0, rest.length, noRef);
    }
  }
  return [db, rest.join("/"), ref];
}

// #/explorer/top/<db>/<FEN>[/<ref>] (the Book tab's games): Other games in top mode from that database and position,
// with the Book tab's Lichess filters, searching at once and previewing ref when it arrives. The address becomes
// #/explorer at once, so a reload doesn't search again.
async function exploreTop(root, search, db, fen, ref, signal) {
  app.setArgs([], { replace: true });
  await search.accountP;
  if (signal.aborted) return;
  const fine = search.top(db, fen, ref);
  // after the view's entrance (view-in slides it up 0.625rem): scrolled during it, the heading ends under the top bar
  const head = root.querySelector("#sy-find-h");
  const enter = document.getAnimations().filter((a) => a.animationName === "view-in").map((a) => a.finished);
  Promise.allSettled(enter).then(() => { if (!signal.aborted) head.scrollIntoView({ block: "start", behavior: "instant" }); });
  if (!fine) return;
  if (db === "lichess" && !search.signedIn()) {
    search.say(t("analyse.book.signInLine"), { bad: false });
    return;
  }
  search.go();
}

// ── the Explorer's keys ──
const G = { group: t("app.view.explorer"), view: "explorer" };
const on = (fn) => () => live && fn(live);
key({ ...G, keys: ["+"], label: t("sync.key.add"), run: on((l) => l.players.open()) });
key({ ...G, keys: ["u"], label: t("sync.key.syncAll"), when: () => !!live?.players.list?.length, run: on((l) => l.players.syncAll()) });
key({ ...G, keys: ["e"], label: t("sync.key.contact"), run: on((l) => { l.contact.scrollIntoView({ block: "center", behavior: "instant" }); l.contact.focus(); l.contact.select(); }) });
key({ ...G, keys: ["/"], label: t("sync.key.user"), run: on((l) => l.search.focusUser()) });
key({ ...G, keys: ["a"], label: t("sync.key.addTicked"), when: () => !!live?.search.ticked.size, run: on((l) => l.search.addTicked()) });
key({ ...G, keys: ["x"], label: t("sync.key.stop"), when: () => !!live?.search.running(), run: on((l) => l.search.stop()) });
key({ ...G, keys: ["ArrowLeft"], label: t("sync.pre.prev"), when: () => !!live?.search.pre, run: on((l) => l.search.step(-1)) });
key({ ...G, keys: ["ArrowRight"], label: t("sync.pre.next"), when: () => !!live?.search.pre, run: on((l) => l.search.step(1)) });
key({ ...G, keys: ["Escape"], label: t("sync.key.close"), when: () => !!live?.search.pre, run: on((l) => l.search.closePreview()) });
key({ ...G, keys: ["f"], label: t("sync.find.speeds"), run: on((l) => l.search.focusSpeeds()) });
key({ ...G, keys: ["n"], shift: true, label: t("sync.find.tabName"), run: on((l) => l.search.setTab("name")) });
key({ ...G, keys: ["p"], shift: true, label: t("sync.find.tabPosition"), run: on((l) => l.search.setTab("position")) });
key({ ...G, keys: ["*"], label: t("sync.res.all"), when: () => !!live?.search.results.length, run: on((l) => l.search.tickAll(true)) });
key({ ...G, keys: ["n"], label: t("sync.res.none"), when: () => !!live?.search.ticked.size, run: on((l) => l.search.tickAll(false)) });
key({ ...G, keys: ["p"], label: t("sync.pre.addOne"), when: () => !!live?.search.pre && !live.search.results.find((r) => r.id === live.search.pre.id)?.inLibrary, run: on((l) => l.search.addPreview()) });
key({ ...G, keys: ["Backspace"], label: t("sync.pos.back"), when: () => !!live?.search.pos.moves.length, run: on((l) => l.search.posBack()) });
key({ ...G, keys: ["Delete"], label: t("sync.pos.clear"), when: () => !!live?.search.posValue(), run: on((l) => l.search.posClear()) });
