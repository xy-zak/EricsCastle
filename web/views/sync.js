// The Sync tab: Lichess and Chess.com. Three sections, top to bottom:
//   1. Lichess sign-in: a quiet card saying what signing in will bring, its button not built yet (no calls).
//   2. Live sync: the accounts whose games are kept in step (players.js), and under them the contact email every
//      request to the sites carries (saved on leaving the field, refused in place, as Settings had it).
//   3. Other games: a search of any player's games, to pick from and add (search.js). Not a sync.
import { S, app } from "../state.js";
import { esc, key, toast, withKey } from "../ui.js";
import { Players } from "./players.js";
import { Search } from "./search.js";
import { t, th } from "../i18n/i18n.js";

let live = null;  // what's on screen while the Sync tab is: { players, search, contact }, for the keys

export default {
  title: t("app.view.sync"),
  render(root) {
    root.innerHTML = `
      <section class="page sy-page">
        <p class="label faint">${th("app.view.sync")}</p>
        <h1 class="page-h">${th("sync.title")}</h1>
        <p class="lede">${th("sync.lede")}</p>
      </section>
      <h2 class="bar" id="sy-in-h">${th("sync.in.h")}</h2>
      <section class="pad sy-signin" aria-labelledby="sy-in-h">
        <div class="sy-card">
          <div class="sy-card-t">
            <p class="sy-card-what">${th("sync.in.what")}</p>
            <ul class="sy-gains"><li>${th("sync.in.faster")}</li><li>${th("sync.in.explorer")}</li><li>${th("sync.in.play")}</li></ul>
          </div>
          <div class="sy-card-go">
            <button class="bk" type="button" aria-disabled="true" data-soon="${esc(t("sync.in.soon"))}" data-tip="${esc(t("app.comingSoon"))}">${th("sync.in.button")}</button>
            <p class="faint">${th("sync.in.later")}</p>
          </div>
        </div>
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
    return () => {
      live = null;
      ac.abort();
    };
  },
};

// ── the Sync tab's keys ──
const G = { group: t("app.view.sync"), view: "sync" };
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
