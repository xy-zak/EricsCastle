// Home: the title page, a view of its own (#/home, and an empty address: the app opens on it). It rests as the heavy,
// round title and the text under it. A click on the page plays the board over the title (openingboard.js): a
// chessboard plotted in from the click, coloured in, and on it the opening of a famous game, from White's side or
// Black's, picked at random (homegames.js), its pieces hopping from where they started to where the opening put them.
// So does a click on the name in the top bar, from any view: on Home it replays, from another view it goes to Home and
// plays once the view has swapped in (arriving any other way, by reload, a link or the address, shows the resting
// page). When the last piece lands, the title's letters thin and spring back in a ripple out from the board (the
// ripple here, thinTitle), and the top bar's name gains weight with it. The board stays as the resting picture, with
// a small info button beside it: its card (aboutCard) names the opening and the game it came from. A click while it
// plays starts it over from the new point, with another game; with motion off a click just shows the finished board.
//
// Under the title: what the app is, and the library in a line ("4,212 games · newest from 28 Nov 2026 · 3 accounts ·
// last sync 2 h ago"), the accounts' part a link to the Explorer; it follows the syncs as they end. Then the version.
import { api, esc, el, motion } from "../ui.js";
import { longDate, ago, resultText } from "../words.js";
import { socket } from "../socket.js";
import { onUpdate, versionName } from "../update.js";
import { S, app } from "../state.js";
import { ENDED } from "../accounts.js";
import { board, WAVE_SPEED } from "./openingboard.js";
import { pieceSVG } from "../board/board.js";
import { t, th, num } from "../i18n/i18n.js";

const TITLE = "Eric's Castle";
const SEP = t("app.listSep");  // between the parts of a line, as this language writes it
let home = null;  // the title page on screen: { play }
let playOnArrival = 0;  // a click on the name from another view: the timer that drops the flag (render takes it)

// the name in the top bar: on the title page already, it plays the board; from another view it's the link to Home, and
// Home plays when it has rendered (render, below). A modified click or a middle button keeps its ordinary meaning.
const dropArrival = () => { clearTimeout(playOnArrival); playOnArrival = 0; };
document.addEventListener("click", (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (!e.target.closest?.(".brand")) return;
  if (home) {
    e.preventDefault();
    home.play(innerWidth / 2);
    return;
  }
  dropArrival();
  playOnArrival = setTimeout(dropArrival, 1500);  // the navigation was refused: the flag must not linger
});
// the address changed to somewhere else than Home: a flag still up is stale
addEventListener("hashchange", () => { if (playOnArrival && !/^#\/home(\/|$)/.test(location.hash) && location.hash !== "") dropArrival(); });

export default {
  title: t("app.view.home"),
  render(root) {
    root.innerHTML = `
      <section class="hero">
        <div class="hm" aria-hidden="true"></div>
        <button class="hm-i" type="button" hidden aria-haspopup="dialog" aria-expanded="false" aria-label="${esc(t("app.home.about"))}" data-tip="${esc(t("app.home.about"))}">i</button>
        <div class="hero-main">
          <div class="hero-head"><h1 class="title" aria-label="${TITLE}"></h1></div>
          <p class="sub">${th("app.home.sub")}</p>
          <p class="intro" data-summary>&nbsp;</p>
          <p class="ver faint" data-version></p>
        </div>
      </section>`;
    const ac = new AbortController(), { signal } = ac;
    const title = thinTitle(root.querySelector(".title"), document.getElementById("brand"));
    const about = aboutCard(root.querySelector(".hm-i"), signal);
    const hm = board(root.querySelector(".hm"), {
      onHit: (x) => title.ripple(x),
      onReset: () => { title.calm(); about.hide(); },
      onShow: (o) => about.show(o),
    });
    const play = (x) => hm.play(x);
    // a click on the page, but not on a link or a control, not the end of a text selection, and not the click that
    // closed the info card
    root.addEventListener("click", (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.target.closest?.("a, button, input, select, textarea, [data-tip]")) return;
      if (getSelection()?.toString().trim() || about.dismissed()) return;
      play(e.clientX);
    }, { signal });
    let moved = 0;
    root.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch" || moved) return;
      const { clientX, clientY } = e;
      moved = requestAnimationFrame(() => { moved = 0; hm.hover(clientX, clientY); });
    }, { signal });
    root.addEventListener("pointerleave", () => hm.leave(), { signal });
    home = { play };
    summary(root.querySelector("[data-summary]"), signal);
    version(root.querySelector("[data-version]"), signal);
    if (playOnArrival) {  // the name was clicked elsewhere: play once the view's swap-in is over and the fonts are in
      dropArrival();
      const swap = { expressive: 350, calm: 250, off: 0 }[motion()];
      Promise.all([document.fonts?.ready, new Promise((r) => setTimeout(r, swap))]).then(() => {
        if (!signal.aborted) requestAnimationFrame(() => { if (!signal.aborted) play(innerWidth / 2); });
      });
    }
    return () => {
      cancelAnimationFrame(moved);
      ac.abort();
      about.stop();
      hm.stop();
      title.stop();
      home = null;
    };
  },
};

// ── the info button beside the finished board's bottom rank, and its card: the opening (its ECO code, the side shown, its name,
//    the whole position and the moves to it), then the game it is from (the players, where and when, the result, a
//    line about it) and a link to analyse the position. The card is an auto popover (Escape and a click elsewhere close
//    it), placed over the button and clamped to the window; the click that closes it doesn't also replay the board ──
function aboutCard(btn, signal) {
  const card = el("div", "hm-card");
  card.id = "hm-card";
  card.tabIndex = -1;
  card.setAttribute("popover", "auto");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", t("app.home.about"));
  document.body.appendChild(card);
  btn.setAttribute("aria-controls", card.id);
  let cur = null;          // what the board shows: { game, side, fen, sans, slot }
  let openAtDown = false;  // the card was open when the pointer went down: that click closed it
  const isOpen = () => card.matches(":popover-open");

  const place = () => {
    if (!isOpen()) return;
    const r = btn.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight, M = 8;
    let y = r.top - h - M;
    if (y < M) y = Math.min(r.bottom + M, innerHeight - h - M);
    card.style.left = Math.max(M, Math.min(r.right - w, innerWidth - w - M)) + "px";
    card.style.top = Math.max(M, y) + "px";
  };
  const fill = () => {
    const { game, side, fen, sans } = cur;
    const [family, ...rest] = game.opening.split(":");
    const moves = [];
    for (let i = 0; i < sans.length; i += 2) moves.push(`<span>${i / 2 + 1}.${esc(sans[i])}${sans[i + 1] ? " " + esc(sans[i + 1]) : ""}</span>`);
    card.innerHTML = `
      <div class="hm-card-top">
        ${miniBoard(fen, side)}
        <div class="hm-card-op">
          <p class="hm-card-k">${esc(game.eco)} · ${esc(t(side === "w" ? "app.home.fromWhite" : "app.home.fromBlack"))}</p>
          <h2 class="hm-card-name">${esc(family.trim())}</h2>
          ${rest.length ? `<p class="hm-card-var">${esc(rest.join(":").trim())}</p>` : ""}
        </div>
      </div>
      <p class="hm-card-moves">${moves.join(" ")}</p>
      <div class="hm-card-game">
        <p class="hm-card-players">${esc(game.white)} <span class="faint">–</span> ${esc(game.black)}</p>
        <p class="hm-card-where">${esc(t(`app.home.game.${game.id}.where`))} · ${esc(resultText(game.result))}</p>
        <p class="hm-card-note">${esc(t(`app.home.game.${game.id}.note`))}</p>
      </div>
      <a class="hm-card-go" href="${esc(app.href("analyse", "fen", fen))}">${th("app.home.analyse")}</a>`;
  };
  const open = () => {
    if (!cur) return;
    fill();
    card.showPopover();
    btn.setAttribute("aria-expanded", "true");  // at once: the toggle event comes a task later
    place();
    card.focus({ preventScroll: true });
  };

  btn.addEventListener("pointerdown", () => { openAtDown = isOpen(); }, { signal });
  btn.addEventListener("click", () => {
    const was = openAtDown || isOpen();
    openAtDown = false;
    if (was) { if (isOpen()) card.hidePopover(); }
    else open();
  }, { signal });
  card.addEventListener("toggle", (e) => {
    const on = e.newState === "open";
    btn.setAttribute("aria-expanded", String(on));
    if (!on && card.contains(document.activeElement)) btn.focus({ preventScroll: true });
  }, { signal });
  card.addEventListener("click", (e) => { if (e.target.closest("a")) card.hidePopover(); }, { signal });
  document.addEventListener("pointerdown", (e) => { if (!btn.contains(e.target)) openAtDown = isOpen() && !card.contains(e.target); }, { capture: true, signal });
  addEventListener("resize", place, { signal });
  addEventListener("scroll", place, { passive: true, capture: true, signal });

  return {
    // the board is done (or laid out again): the button beside its bottom rank, centred in the room there
    show(o) {
      cur = o;
      const { left, top, width, height } = o.slot;
      const b = Math.round(Math.max(24, Math.min(34, height * 0.42, width - 8)));
      btn.style.setProperty("--b", b + "px");
      btn.style.left = Math.round(left + (width - b) / 2) + "px";
      btn.style.top = Math.round(top + (height - b) / 2) + "px";
      btn.hidden = false;
      if (isOpen()) { fill(); place(); }
    },
    // a new play: the button and its card go
    hide() {
      cur = null;
      btn.hidden = true;
      if (isOpen()) card.hidePopover();
    },
    // the click under way closed the card (so it isn't also a click on the page)
    dismissed() { const d = openAtDown; openAtDown = false; return d; },
    stop() { if (isOpen()) card.hidePopover(); card.remove(); },
  };
}

// the whole position, small, from the side the board shows (a1, or h8, at the bottom left)
function miniBoard(fen, side) {
  const sq = [];
  fen.split(" ")[0].split("/").forEach((row, ri) => {
    let f = 0;
    for (const c of row) {
      if (/\d/.test(c)) for (let k = 0; k < +c; k++) sq.push({ f: f++, rank: 8 - ri, p: "" });
      else sq.push({ f: f++, rank: 8 - ri, p: (c === c.toUpperCase() ? "w" : "b") + c.toUpperCase() });
    }
  });
  if (side === "b") sq.reverse();
  return `<div class="hm-mini" aria-hidden="true">${sq.map((s) => `<i class="${(s.f + s.rank) % 2 ? "d" : "l"}">${s.p ? pieceSVG(s.p) : ""}</i>`).join("")}</div>`;
}

// ── the library in a line, kept up to date: the games' count and newest (GET /api/library?limit=1), the accounts in
//    Live sync (GET /api/players); again as a sync ends, and every 30 s for "last sync 2 h ago" ──
function summary(p, signal) {
  let all = null, accounts = null;
  const syncs = new Map();
  const draw = () => {
    if (!all || signal.aborted) return;
    const n = all.total, newest = all.rows[0]?.date;
    const parts = [esc(t("app.home.gameCount", { n, count: num(n) }))];
    if (newest) parts.push(esc(t("app.home.newest", { date: longDate(newest) })));
    if (accounts) {
      const k = accounts.length, last = accounts.map((a) => a.synced).filter(Boolean).sort().pop();
      const words = !k ? t("app.home.noAccounts") : [t("app.home.accountCount", { n: k, count: num(k) }), last ? t("app.home.lastSync", { when: ago(last) }) : ""].filter(Boolean).join(SEP);
      parts.push(`<a class="home-sync" href="#/explorer" data-tip="${esc(t("app.home.syncTip"))}">${esc(words)}</a>`);
    }
    const html = parts.join(SEP);
    if (p.dataset.html !== html) {
      p.innerHTML = html;
      p.dataset.html = html;
    }
  };
  const load = async () => {
    try {
      const [a, pl] = await Promise.all([api("/api/library?limit=1"), api("/api/players")]);
      all = a;
      accounts = pl.players || [];
    } catch {
      return;  // the socket's "open" asks again
    }
    draw();
  };
  const offs = [
    socket.on("sync", (m) => {
      const was = syncs.get(m.site + "/" + m.name);
      syncs.set(m.site + "/" + m.name, m);
      if (ENDED.has(m.state) && (!was || !ENDED.has(was.state) || was.started !== m.started)) load();
    }),
    socket.on("open", load),
  ];
  const tick = setInterval(() => { if (document.visibilityState === "visible") draw(); }, 30000);
  signal.addEventListener("abort", () => { offs.forEach((off) => off()); clearInterval(tick); });
  load();
}

// ── the version under it, small and faint: "Version 1.0.0 (12 Dec 2026)", and when the last check found a newer one,
//    "Version 1.0.0 (12 Dec 2026) · Update to 1.0.1" with that part a link to Settings' Updates section; the check ends
//    a few seconds after the start, and the socket says so ──
function version(p, signal) {
  const draw = (st) => {
    const parts = [esc(t("app.home.version", { version: versionName(st?.current || S.info?.version || "", true) }))];
    if (st?.available) parts.push(`<a class="home-update" href="#/settings/update" data-tip="${esc(t("app.home.updateTip"))}">${esc(t("app.home.updateTo", { version: versionName(st.latest) }))}</a>`);
    const html = parts.join(SEP);
    if (p.dataset.html !== html) {
      p.innerHTML = html;
      p.dataset.html = html;
    }
  };
  draw(null);
  const off = onUpdate(draw);
  signal.addEventListener("abort", off);
}

// The title. Allo is variable in weight (wght 100–900) and roundness (ROND 0–100): the title rests heavy and round. When
// the last piece lands (ripple(x)), each letter dips to wght 180 (a little opened up) and springs back, one after another by
// its distance from x (WAVE_SPEED px a ms), as the board's pulse passes. The top bar's name gains weight and rounds off with
// it (from the VOPUS Design Changelog), and rounds off when pointed at.
function thinTitle(h, brand) {
  const REST = 900, THIN = 180, DIP = 1000;  // DIP: ms a letter takes to thin and come back
  const spacing = (w) => (0.012 - (0.012 * (w - THIN)) / (REST - THIN)).toFixed(4) + "em";  // thin letters get a little air
  const set = (node, w, r, opsz) => (node.style.fontVariationSettings = `"wght" ${w.toFixed(1)}, "ROND" ${r.toFixed(1)}` + (opsz ? `, "opsz" ${opsz}` : ""));
  const L = Array.from(TITLE).map((ch) => {
    const s = document.createElement("span");
    s.className = "ch";
    s.setAttribute("aria-hidden", "true");
    s.textContent = ch;
    h.appendChild(s);
    return { el: s, w: REST, d: 0 };
  });
  const setL = (l) => { set(l.el, l.w, 100, 32); l.el.style.letterSpacing = spacing(l.w); };
  L.forEach(setL);
  const ease = (x) => x * x * (3 - 2 * x);
  const dip = (x) => (x <= 0 || x >= 1 ? 0 : x < 0.14 ? ease(x / 0.14) : 1 - ease((x - 0.14) / 0.86));  // 0 to 1 and back
  let raf = 0, last = 0, bw = 400, br = 30, hot = false;
  let rip = null;  // the ripple on its way: { t0, end }

  function frame(now) {
    const f = motion() === "off" ? 1 : 1 - Math.exp(-Math.min(100, last ? now - last : 16.7) / 70);  // follow by time, not by frame: the same glide at any frame rate
    last = now;
    let moving = !!rip && now < rip.end;
    if (rip && !moving) rip = null;
    L.forEach((l) => {
      const w = rip ? REST + (THIN - REST) * dip((now - rip.t0 - l.d / WAVE_SPEED) / DIP) : REST;
      l.w += (w - l.w) * f;  // follow, never jump
      if (Math.abs(w - l.w) > 0.5) moving = true;
      setL(l);
    });
    const p = rip ? dip((now - rip.t0) / (DIP * 1.4)) : 0;
    const tw = 400 + 250 * p, tr = hot ? 100 : 30 + 70 * p;
    bw += (tw - bw) * f;
    br += (tr - br) * f;
    if (Math.abs(tw - bw) > 0.5 || Math.abs(tr - br) > 0.3) moving = true;
    set(brand, bw, br);
    raf = moving ? requestAnimationFrame(frame) : 0;
    if (!raf) last = 0;
  }
  const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };
  const link = brand.parentNode;
  const on = () => { hot = true; kick(); }, off = () => { hot = false; kick(); };
  link.addEventListener("pointerenter", on);
  link.addEventListener("pointerleave", off);
  kick();
  return {
    // the last piece landed at clientX: ripple out from there
    ripple(x) {
      let far = 0;
      for (const l of L) {
        const r = l.el.getBoundingClientRect();
        l.d = Math.abs(r.left + r.width / 2 - x);
        far = Math.max(far, l.d);
      }
      const t0 = performance.now();
      rip = { t0, end: t0 + far / WAVE_SPEED + DIP * 1.4 };
      kick();
    },
    calm() { rip = null; kick(); },  // a new play: back to rest
    stop() {  // leaving the title page: the top bar's name goes back to rest
      link.removeEventListener("pointerenter", on);
      link.removeEventListener("pointerleave", off);
      cancelAnimationFrame(raf);
      brand.style.fontVariationSettings = "";
    },
  };
}
