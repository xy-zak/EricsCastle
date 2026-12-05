// The Explorer (the tab was called Sync): Lichess and Chess.com. Three sections, top to bottom:
//   1. Lichess sign-in: who is signed in (or the card saying what signing in brings), and Sign out. The token never
//      reaches this page: the server keeps it.
//   2. Live sync: the accounts whose games are kept in step (players.js), and under them the contact email every
//      request to the sites carries (saved on leaving the field, refused in place, as Settings had it).
//   3. Other games: a search of any player's games, to pick from and add (search.js). Not a sync.
//
// #/explorer/signin/<outcome> (where Lichess's callback sends the browser): a toast saying how it went, then
// #/explorer at once, so a reload doesn't say it again.
import { S, app } from "../state.js";
import { api, esc, key, toast, withKey } from "../ui.js";
import { Players } from "./players.js";
import { SITES } from "../accounts.js";
import { Search } from "./search.js";
import { socket } from "../socket.js";
import { isoDate } from "../words.js";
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
      <h2 class="bar" id="sy-in-h">${th("sync.in.h")}</h2>
      <section class="pad sy-signin" aria-labelledby="sy-in-h"><div data-signin></div></section>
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

    // ── 1. Lichess sign-in: the card from the server's account (never the token), kept in step by the socket ──
    const signin = root.querySelector("[data-signin]");
    const drawSignin = (a) => {
      if (!a?.signedIn) {
        signin.innerHTML = `
          <div class="sy-card">
            <div class="sy-card-t">
              <p class="sy-card-what">${th("sync.in.what")}</p>
              <ul class="sy-gains"><li>${th("sync.in.faster")}</li><li>${th("sync.in.explorer")}</li><li>${th("sync.in.play")}</li></ul>
            </div>
            <div class="sy-card-go"><button class="do go" type="button" data-signin-go>${th("sync.in.button")}</button></div>
          </div>`;
        return;
      }
      if (a.invalid) {
        signin.innerHTML = `
          <div class="sy-card">
            <div class="sy-card-t"><p class="sy-card-what">${th("sync.in.invalid")}</p></div>
            <div class="sy-card-go"><button class="do go" type="button" data-signin-go>${th("sync.in.again")}</button></div>
          </div>`;
        return;
      }
      signin.innerHTML = `
        <div class="sy-card">
          <div class="sy-card-t">
            <p class="sy-card-what">${th("sync.in.as")} <a class="plr-name" href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">${a.title ? `<span class="plr-title">${esc(a.title)}</span>` : ""}${esc(a.username)}</a></p>
            ${a.expires ? `<p class="faint">${th("sync.in.validUntil", { date: isoDate(a.expires) })}</p>` : ""}
            <p class="faint">${th("sync.in.note")}</p>
          </div>
          <div class="sy-card-go"><button class="do stop" type="button" data-signin-out>${th("sync.in.signOut")}</button></div>
        </div>`;
    };
    const loadSignin = async () => {
      let a = { signedIn: false };
      try { a = (await api("/api/lichess/account", { signal })) || a; } catch { /* offline: show it signed out */ }
      if (!signal.aborted) drawSignin(a);
      return a;
    };
    signin.addEventListener("click", async (e) => {
      const go = e.target.closest("[data-signin-go]");
      if (go) {
        go.disabled = true;
        try {
          const r = await api("/api/lichess/login", { method: "POST", body: {}, signal });
          location.assign(r.url);
        } catch (err) {
          if (!signal.aborted) { go.disabled = false; toast(err.message); }
        }
        return;
      }
      const out = e.target.closest("[data-signin-out]");
      if (out) {
        out.disabled = true;
        try { await api("/api/lichess/account", { method: "DELETE", signal }); await loadSignin(); }
        catch (err) { if (!signal.aborted) { out.disabled = false; toast(err.message); } }
      }
    }, { signal });
    const offAccount = socket.on("account", (m) => { if (!signal.aborted) drawSignin(m); });
    signal.addEventListener("abort", offAccount);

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
    if (args[0] === "signin") {
      // back from Lichess: say how it went, then #/explorer at once, so a reload doesn't say it again
      app.setArgs([], { replace: true });
      loadSignin().then((a) => {
        if (signal.aborted) return;
        const outcome = args[1];
        toast(outcome === "ok" ? t("sync.in.ok", { name: a.username || "" })
          : outcome === "denied" ? t("sync.in.denied")
          : outcome === "expired" ? t("sync.in.expired") : t("sync.in.failed"));
      });
    } else {
      loadSignin();
    }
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
key({ ...G, keys: ["*"], label: t("sync.res.all"), when: () => !!live?.search.results.length, run: on((l) => l.search.tickAll(true)) });
key({ ...G, keys: ["n"], label: t("sync.res.none"), when: () => !!live?.search.ticked.size, run: on((l) => l.search.tickAll(false)) });
key({ ...G, keys: ["p"], label: t("sync.pre.addOne"), when: () => !!live?.search.pre && !live.search.results.find((r) => r.id === live.search.pre.id)?.inLibrary, run: on((l) => l.search.addPreview()) });
key({ ...G, keys: ["Backspace"], label: t("sync.pos.back"), when: () => !!live?.search.pos.moves.length, run: on((l) => l.search.posBack()) });
key({ ...G, keys: ["Delete"], label: t("sync.pos.clear"), when: () => !!live?.search.posValue(), run: on((l) => l.search.posClear()) });
