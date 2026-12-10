// The player card of a live Lichess game: hover (after a moment), focus or tap a name in the strips and a small card
// opens with the player's country, ratings and, for the opponent, how your games against them went; and a link to
// their profile on lichess.org. Both names have one, yours too, the computer's don't (playlive.js binds the names).
//
// The card stays while the pointer is over the name or the card (so its link can be clicked) and closes a moment
// after the pointer leaves both, on Escape (the focus goes back to the name), on a click elsewhere, and when the
// screen is left (destroy). A click or tap pins it: it then stays until one of those. The data comes from the server
// (GET /api/lichess/players/<name> and its /record) the first time a card opens and is kept for the life of the
// screen; a failed question is asked again the next time the card opens.
//
// The card is a manual popover, so it sits in the top layer as the tips do (ui.js initTips), placed from its name's
// rectangle and clamped to the window.
import { api, el } from "../ui.js";
import { t, num } from "../i18n/i18n.js";
import { speedName, flagOf } from "../words.js";

const HOVER_MS = 300;   // the pointer rests on a name this long before the card opens
const LEAVE_MS = 200;   // and is off the name and the card this long before it closes
const MARGIN = 8;       // the card keeps this far from the window's edge
const GAP = 6;          // and this far from its name
const SPEEDS = ["bullet", "blitz", "rapid", "classical"];  // the card's rows; the game's own speed is added if it isn't one

let made = 0;

export class PlayerCards {
  // game: the Lichess game's id (the record is asked for once per game); speed: its speed ("blitz", "ultraBullet"…)
  constructor({ game, speed }) {
    this.game = game;
    this.speed = speed;
    this.info = new Map();  // lower-case name → { profile, record }, each { state: "loading" | "ok" | "error", data | message }
    this.open = null;       // { btn, pinned, entry } while a card is shown
    this.hovering = false;  // the pointer is over a name or the card
    this.refocusing = false;
    this.id = "pl-card-" + ++made;

    const card = (this.card = el("div", "pl-card"));
    card.id = this.id;
    card.tabIndex = -1;  // a click inside takes the focus here, not out of the card
    card.setAttribute("role", "dialog");
    card.setAttribute("popover", "manual");
    this.body = el("div", "pl-card-body");
    this.link = el("a", "pl-card-link", t("play.live.card.profile"));
    this.link.target = "_blank";
    this.link.rel = "noopener noreferrer";
    card.append(this.body, this.link);
    card.addEventListener("pointerenter", () => this.enter());
    card.addEventListener("pointerleave", () => this.leave());
    card.addEventListener("focusout", (e) => this.blurred(e));

    this.onDown = (e) => {
      if (this.open && !e.target.closest?.(".pl-card, [data-pcard]")) this.hide();
    };
    this.onKey = (e) => {
      if (e.key !== "Escape" || !this.open) return;
      e.preventDefault();
      e.stopPropagation();  // this closes the card, nothing under it
      this.hide(true);
    };
    this.onMove = () => this.place();
    document.addEventListener("pointerdown", this.onDown, true);
    document.addEventListener("keydown", this.onKey, true);
    addEventListener("scroll", this.onMove, { passive: true, capture: true });
    addEventListener("resize", this.onMove);
  }

  // button(): a name's button, which looks as the name did. bind() says whose it is.
  button() {
    const btn = el("button", "pl-name-btn");
    btn.type = "button";
    btn.dataset.pcard = "";
    btn.setAttribute("aria-haspopup", "dialog");
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", this.id);
    btn.addEventListener("pointerenter", (e) => {
      if (e.pointerType === "touch") return;  // a finger has no hover: its tap is the click
      this.enter();
      if (this.open?.btn === btn) return;
      clearTimeout(this.hoverTimer);
      this.hoverTimer = setTimeout(() => this.show(btn, false), HOVER_MS);
    });
    btn.addEventListener("pointerleave", () => {
      clearTimeout(this.hoverTimer);
      this.leave();
    });
    btn.addEventListener("focus", () => {
      if (!this.refocusing && btn.matches(":focus-visible")) this.show(btn, false);  // by key, not by a click's focus
    });
    btn.addEventListener("blur", (e) => this.blurred(e));
    btn.addEventListener("click", () => this.click(btn));
    return btn;
  }

  // bind(btn, { name, title, self }): btn is that player's. A card open on a button whose player has changed (the
  // board was flipped) closes.
  bind(btn, who) {
    const was = btn._who;
    btn._who = who;
    if (was && was.name !== who.name && this.open?.btn === btn) this.hide();
  }

  // ── opening and closing ──
  show(btn, pinned) {
    clearTimeout(this.hoverTimer);
    clearTimeout(this.leaveTimer);
    if (!btn._who) return;
    if (this.open?.btn === btn) {
      this.open.pinned ||= pinned;
      return;
    }
    this.hide();
    const entry = this.entryOf(btn._who);
    this.open = { btn, pinned, entry };
    btn.setAttribute("aria-expanded", "true");
    btn.closest(".pl-strip").append(this.card);  // next to its name, so Tab goes from the name into the card's link
    this.render();
    this.card.showPopover();
    this.place();
  }

  hide(refocus = false) {
    clearTimeout(this.hoverTimer);
    clearTimeout(this.leaveTimer);
    const o = this.open;
    if (!o) return;
    this.open = null;
    o.btn.setAttribute("aria-expanded", "false");
    if (this.card.matches(":popover-open")) this.card.hidePopover();
    if (refocus) {
      this.refocusing = true;  // the focus() below would open the card again
      o.btn.focus();
      this.refocusing = false;
    }
  }

  // a click or tap: opens the card and pins it; on an open card it pins it, and on a pinned one it closes it
  click(btn) {
    const o = this.open;
    if (o?.btn !== btn) this.show(btn, true);
    else if (o.pinned) this.hide();
    else o.pinned = true;
  }

  enter() {
    this.hovering = true;
    clearTimeout(this.leaveTimer);
  }

  leave() {
    this.hovering = false;
    this.closeSoon();
  }

  blurred(e) {
    const to = e.relatedTarget;
    if (to && (to === this.open?.btn || this.card.contains(to))) return;  // the name and the card are one place
    this.closeSoon();
  }

  // closeSoon(): closes a card that wasn't pinned unless the pointer or the keyboard is still on it
  closeSoon() {
    clearTimeout(this.leaveTimer);
    this.leaveTimer = setTimeout(() => {
      const o = this.open;
      if (!o || o.pinned || this.hovering) return;
      const at = document.activeElement;
      if (this.card.contains(at) || (at === o.btn && o.btn.matches(":focus-visible"))) return;
      this.hide();
    }, LEAVE_MS);
  }

  // place(): below the top strip's name, above the bottom strip's, level with its left edge, kept in the window. When
  // that side hasn't the room and the other has, it goes there.
  place() {
    const o = this.open;
    if (!o || !this.card.matches(":popover-open")) return;
    const r = o.btn.getBoundingClientRect(), w = this.card.offsetWidth, h = this.card.offsetHeight;
    const vw = document.documentElement.clientWidth, vh = innerHeight;
    const below = o.btn.closest(".pl-strip").dataset.pos === "top";
    const under = r.bottom + GAP, over = r.top - h - GAP;
    let y = below ? under : over;
    if (below && under + h > vh - MARGIN && over >= MARGIN) y = over;
    else if (!below && over < MARGIN && under + h <= vh - MARGIN) y = under;
    const clamp = (v, max) => Math.max(MARGIN, Math.min(v, max));
    this.card.style.left = clamp(r.left, vw - w - MARGIN) + "px";
    this.card.style.top = clamp(y, vh - h - MARGIN) + "px";
  }

  // ── the data ──
  // entryOf(who): what the card has of who, asking the server for what it hasn't (or couldn't get last time)
  entryOf(who) {
    const key = who.name.toLowerCase();
    let e = this.info.get(key);
    if (!e) this.info.set(key, (e = { profile: null, record: null }));
    const name = encodeURIComponent(who.name);
    if (e.profile?.state !== "ok" && e.profile?.state !== "loading") this.ask(e, "profile", `/api/lichess/players/${name}`);
    if (!who.self && e.record?.state !== "ok" && e.record?.state !== "loading") {
      this.ask(e, "record", `/api/lichess/players/${name}/record?game=${encodeURIComponent(this.game)}`);
    }
    return e;
  }

  ask(e, part, path) {
    e[part] = { state: "loading" };
    api(path).then(
      (data) => { e[part] = { state: "ok", data }; },
      (err) => { e[part] = { state: "error", message: err.message }; },
    ).then(() => {
      if (this.open?.entry === e) this.render();
    });
  }

  // ── the card ──
  render() {
    const o = this.open;
    if (!o) return;
    const who = o.btn._who, p = o.entry.profile;
    const data = p.state === "ok" ? p.data : null;
    const name = data?.name || who.name, title = data ? data.title : who.title;
    this.card.setAttribute("aria-label", t("play.live.card.aria", { name }));
    const head = el("div", "pl-card-head");
    if (title) head.append(el("span", "pl-card-badge", title));
    head.append(el("span", "pl-card-name", name));
    const parts = [head];
    const flag = data && flagOf(data.flag);
    if (flag) parts.push(flagLine(flag));
    if (p.state === "loading") parts.push(el("p", "pl-card-note faint", t("play.live.card.loading")));
    else if (p.state === "error") parts.push(el("p", "pl-card-note pl-card-bad", p.message));
    else parts.push(this.ratings(data.ratings || {}));
    if (!who.self) parts.push(recordPart(o.entry.record));
    this.body.replaceChildren(...parts);
    const url = data?.url;
    this.link.href = /^https?:\/\//.test(url || "") ? url : "https://lichess.org/@/" + encodeURIComponent(name);
    this.place();
  }

  // the four speeds' rows, and the game's own speed if it's another one; the game's row is marked
  ratings(ratings) {
    const rows = this.speed === "ultraBullet" ? ["ultraBullet", ...SPEEDS] : this.speed === "correspondence" ? [...SPEEDS, "correspondence"] : SPEEDS;
    const table = el("table", "pl-card-ratings");
    for (const speed of rows) {
      const r = ratings[speed], tr = el("tr");
      const th = el("th", null, speedName(speed) || speed);
      th.scope = "row";
      if (speed === this.speed) {
        tr.className = "on";
        tr.setAttribute("aria-current", "true");
      }
      tr.append(
        th,
        el("td", "num", r ? String(r.rating) + (r.prov ? "?" : "") : "–"),
        el("td", "pl-card-games num", r ? t("play.live.card.games", { n: r.games, count: num(r.games) }) : ""),
      );
      table.append(tr);
    }
    return table;
  }

  destroy() {
    this.hide();
    clearTimeout(this.hoverTimer);
    clearTimeout(this.leaveTimer);
    document.removeEventListener("pointerdown", this.onDown, true);
    document.removeEventListener("keydown", this.onKey, true);
    removeEventListener("scroll", this.onMove, { capture: true });
    removeEventListener("resize", this.onMove);
    this.card.remove();
  }
}

// the country: its flag (a picture made of text, so hidden from a screen reader) and its name
function flagLine(flag) {
  const line = el("p", "pl-card-flag");
  if (flag.emoji) {
    const e = el("span", "pl-card-emoji", flag.emoji);
    e.setAttribute("aria-hidden", "true");
    line.append(e);
  }
  line.append(el("span", null, flag.name));
  return line;
}

// your games against them: wins, draws and losses from your side; a first game; or the wait or the failure
function recordPart(r) {
  const sec = el("div", "pl-card-record");
  sec.append(el("p", "pl-card-label label faint", t("play.live.card.record")));
  if (!r || r.state === "loading") sec.append(el("p", "pl-card-note faint", t("play.live.card.recordLoading")));
  else if (r.state === "error") sec.append(el("p", "pl-card-note pl-card-bad", r.message));
  else if (!r.data.games) sec.append(el("p", "pl-card-note", t("play.live.card.first")));
  else {
    const score = el("p", "pl-card-score num");
    for (const k of ["win", "draw", "loss"]) score.append(el("span", k, t("play.live.card." + k, { n: r.data[k], count: num(r.data[k]) })));
    sec.append(score);
  }
  return sec;
}
