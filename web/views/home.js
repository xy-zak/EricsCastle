// Home: the title page, a view of its own (#/home, and an empty address: the app opens on it). It rests as the heavy,
// round title and the text under it. A click on the page plays the board over the title (castleboard.js): a chessboard
// plotted in from the click, coloured in, a king and a rook stepping and gliding to castle on it. So does a click on the
// name in the top bar, from any view: on Home it replays, from another view it goes to Home and plays once the view has
// swapped in (arriving any other way, by reload, a link or the address, shows the resting page). When the pair lands, the
// title's letters thin and spring back in a ripple out from it (the ripple here, thinTitle), and the top bar's name gains
// weight with it. The board stays as the resting picture. A click while it plays starts it over from the new point; with
// motion off a click just shows the finished board.
//
// Under the title: what the app is, and the library in a line ("4,212 games · newest from 28 Nov 2026 · 3 accounts ·
// last sync 2 h ago"), the accounts' part a link to the Explorer; it follows the syncs as they end. Then the version.
import { api, esc, motion } from "../ui.js";
import { longDate, ago } from "../words.js";
import { socket } from "../socket.js";
import { onUpdate, versionName } from "../update.js";
import { S } from "../state.js";
import { ENDED } from "../accounts.js";
import { board, WAVE_SPEED } from "./castleboard.js";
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
        <div class="hero-main">
          <div class="hero-head"><h1 class="title" aria-label="${TITLE}"></h1></div>
          <p class="sub">${th("app.home.sub")}</p>
          <p class="intro" data-summary>&nbsp;</p>
          <p class="ver faint" data-version></p>
        </div>
      </section>`;
    const ac = new AbortController(), { signal } = ac;
    const title = thinTitle(root.querySelector(".title"), document.getElementById("brand"));
    const hm = board(root.querySelector(".hm"), { onHit: (x) => title.ripple(x), onReset: () => title.calm() });
    const play = (x) => hm.play(x);
    // a click on the page, but not on a link or a control, and not the end of a text selection
    root.addEventListener("click", (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.target.closest?.("a, button, input, select, textarea, [data-tip]")) return;
      if (getSelection()?.toString().trim()) return;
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
      hm.stop();
      title.stop();
      home = null;
    };
  },
};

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
// the rook lands (ripple(x)), each letter dips to wght 180 (a little opened up) and springs back, one after another by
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
  const clamp = (x) => Math.max(0, Math.min(1, x));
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
    // the rook landed at clientX: ripple out from there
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
