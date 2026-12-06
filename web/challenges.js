// The Lichess challenges and the seek (M6 Step 5): the incoming challenge cards, which show on every view until
// answered or gone, the expectation of the game a seek, a challenge or the AI is about to start (so it opens by
// itself), and the small registry of challenges a view already shows in place (the result card's rematch), which
// the global cards leave alone. app.js keeps S.challenges and S.seek from the socket and calls initChallenges once.
import { S, app } from "./state.js";
import { api, esc, el, toast, menuButton, withKey, key, handoff } from "./ui.js";
import { speedKey } from "./views/lichessrules.js";
import { tcText } from "./words.js";
import { t, th, has } from "./i18n/i18n.js";

// ── the game we expect ──
// id → performance.now() deadline. A seek accepted without a game id is the first lgame that wasn't there when the
// seek ended (10 s), so `before` remembers them.
const expects = new Map();
let seekExpect = null;

export function expectGame(id, ttl = 30000) {
  if (id) expects.set(String(id), performance.now() + ttl);
}
export function forgetGame(id) {
  expects.delete(String(id));
}
export function seekExpected(ttl = 10000) {
  seekExpect = { until: performance.now() + ttl, before: new Set(S.lgames.keys()) };
}

// arrived(id): the game that just arrived was expected: forget it and open it (called on the "lgame" event, before
// app.js decides whether it is news). True when it was.
function arrived(id) {
  id = String(id || "");
  const until = expects.get(id);
  if (until && performance.now() <= until) {
    expects.delete(id);
    app.go("play", "lichess", id);
    return true;
  }
  if (seekExpect && performance.now() <= seekExpect.until && !seekExpect.before.has(id)) {
    seekExpect = null;
    app.go("play", "lichess", id);
    return true;
  }
  return false;
}

// ── challenges shown in place ──
const local = new Set();  // ids a view draws itself (the rematch on the result card): hidden from the global stack
export function markLocal(id, on) {
  if (on) local.add(id);
  else local.delete(id);
  render();
}

// ── words ──
export const colourWord = (c) => (c === "white" ? t("app.white") : c === "black" ? t("app.black") : t("play.setup.random"));
export const speedWord = (s) => (s && has(speedKey(s)) ? t(speedKey(s)) : s || "");
export function timeWords(tc) {
  if (!tc) return "";
  if (tc.type === "correspondence") return t("play.live.daysPerTurn", { n: tc.daysPerTurn || 1 });
  const limit = tc.limit || 0;
  return limit ? tcText(limit, tc.increment || 0) : `0+${tc.increment || 0}`;
}
const nameOf = (u) => u?.name || "?";
// a variant other than standard chess (Chess960, Atomic…): the app plays standard chess only, so such a challenge
// is accepted on lichess.org, and declined with Lichess's "I don't play this variant".
const variantOf = (c) => (c?.variant && c.variant !== "standard" ? c.variant : "");
const variantWord = (v) => (has("analyse.variant." + v) ? t("analyse.variant." + v) : v);

// ── the cards ──
let stack = null;
const answered = new Set();  // ids we've posted an answer for: their card goes at once, before "challenge.gone"

const incoming = () =>
  [...S.challenges.values()].filter((c) => c.direction === "in" && !answered.has(c.id) && !local.has(c.id))
    .sort((a, b) => (a.since || 0) - (b.since || 0));
const newest = () => incoming().at(-1) || null;

const REASONS = (c) => [
  ...(variantOf(c) ? [{ value: "variant", text: t("play.lichess.reason.variant") }] : []),
  { value: "later", text: t("play.lichess.reason.later") },
  { value: "tooFast", text: t("play.lichess.reason.tooFast") },
  { value: "tooSlow", text: t("play.lichess.reason.tooSlow") },
  { value: "casual", text: t("play.lichess.reason.casual") },
  { value: "rated", text: t("play.lichess.reason.rated") },
];

async function answer(c, act, reason) {
  if (!c || answered.has(c.id)) return;
  answered.add(c.id);
  render();
  try {
    if (act === "accept") {
      await api(`/api/lichess/challenges/${encodeURIComponent(c.id)}/accept`, { method: "POST" });
      expectGame(c.id);
    } else {
      const why = reason || (variantOf(c) ? "variant" : "generic");
      await api(`/api/lichess/challenges/${encodeURIComponent(c.id)}/decline`, { method: "POST", body: { reason: why } });
    }
  } catch (err) {
    answered.delete(c.id);
    toast(err.message);
  }
  render();
}

function card(c, isNewest) {
  const wrap = el("article", "ch-card");
  wrap.dataset.id = c.id;
  wrap.setAttribute("role", "alertdialog");
  wrap.setAttribute("aria-label", t("play.lichess.challengeAria", { name: nameOf(c.challenger) }));
  const u = c.challenger || {};
  const who = esc(u.name || "?") + (u.rating ? ` <span class="ch-rating num">(${esc(u.rating)})</span>` : "");
  const rematch = c.rematchOf && S.lgames.has(c.rematchOf);
  const variant = variantOf(c);
  const acceptTip = isNewest ? withKey(t("play.lichess.accept"), "Shift+A") : t("play.lichess.accept");
  const declineTip = isNewest ? withKey(t("play.lichess.decline"), "Shift+D") : t("play.lichess.decline");
  wrap.innerHTML = `
    <p class="ch-who"><b>${who}</b> ${th("play.lichess.challengesYou")}${rematch ? ` · ${th("play.lichess.rematchWanted")}` : ""}</p>
    <p class="ch-meta">${variant ? `<b class="ch-variant">${esc(variantWord(variant))}</b> · ` : ""}<span class="num">${esc(timeWords(c.timeControl))}</span> ${esc(speedWord(c.speed))} · ${esc(c.rated ? t("analyse.rated") : t("analyse.casual"))} · ${th("play.lichess.youPlay", { colour: esc(colourWord(c.finalColor || c.color)) })}</p>
    <p class="ch-acts">
      ${c.board
        ? `<button class="do go" type="button" data-ch="${esc(c.id)}" data-act="accept" data-tip="${esc(acceptTip)}">${th("play.lichess.accept")}</button>`
        : `<a class="do go" href="${esc(c.url)}" data-handoff="challenge" target="_blank" rel="noopener noreferrer">${th("play.lichess.acceptWeb")}</a>`}
      <button class="do stop" type="button" data-ch="${esc(c.id)}" data-act="decline" data-tip="${esc(declineTip)}">${th("play.lichess.decline")}</button>
      <span data-reason="${esc(c.id)}"></span>
    </p>
    ${c.board ? "" : `<p class="ch-why">${th("play.lichess.webWhy")}</p>`}`;
  const slot = wrap.querySelector("[data-reason]");
  if (slot) {
    const b = el("button", "inl ch-more", "⌄");
    b.type = "button";
    b.dataset.tip = t("play.lichess.reasonTip");
    b.setAttribute("aria-label", t("play.lichess.reason"));
    menuButton(b, REASONS(c), (v) => answer(c, "decline", v));
    slot.replaceWith(b);
  }
  return wrap;
}

function render() {
  if (!stack) return;
  const list = incoming();
  stack.replaceChildren(...list.map((c) => card(c, c === list.at(-1))));
  stack.hidden = !list.length;
}

// ── what the socket says ──
function onEvent(d) {
  if (d.gone) {
    const g = d.gone, c = g.challenge;
    answered.delete(g.id);
    if (g.why === "accepted") expectGame(g.id);
    else forgetGame(g.id);
    if (c?.direction === "out") {
      if (g.why === "declined") toast(t("play.lichess.declined", { name: nameOf(c.destUser), reason: g.reason || t("play.lichess.noReason") }));
      else if (g.why === "expired") toast(t("play.lichess.noAnswer", { name: nameOf(c.destUser) }));
    } else if (c?.direction === "in" && g.why === "canceled") {
      toast(t("play.lichess.withdrew", { name: nameOf(c.challenger) }));
    }
  }
  if (d.seek) {
    const s = d.seek;
    if (s.ended === "accepted") {
      if (s.gameId) expectGame(s.gameId, 10000);
      else seekExpected();
    } else if (s.ended === "expired") toast(t("play.lichess.seekExpired"));
    else if (s.ended === "failed" && s.error) toast(s.error);
  }
  render();
}

// initChallenges(): the stack once, the events, and the two keys the newest card answers to.
export function initChallenges() {
  if (stack) return;
  stack = el("div", "ch-stack");
  stack.hidden = true;
  document.body.appendChild(stack);
  stack.addEventListener("click", (e) => {
    const go = e.target.closest("[data-handoff]");
    if (go) handoff(go.dataset.handoff);  // accepting on lichess.org: the aids go off until the game is found
    const b = e.target.closest("[data-ch][data-act]");
    if (!b) return;
    answer(S.challenges.get(b.dataset.ch), b.dataset.act);
  });
  document.addEventListener("challenges", (e) => onEvent(e.detail || {}));
  document.addEventListener("lgame", (e) => arrived(e.detail?.id));
  const G = t("app.keys.anywhere");
  key({ keys: ["a"], shift: true, group: G, label: t("play.lichess.acceptKey"), when: () => !!newest(), run: () => answer(newest(), "accept") });
  key({ keys: ["d"], shift: true, group: G, label: t("play.lichess.declineKey"), when: () => !!newest(), run: () => answer(newest(), "decline") });
  render();
}

