// Home: the title page, a view of its own (#/home, and an empty address: the app opens on it). The title rests heavy
// and round with a white king and rook apart over it; each time the page is shown, and each time the name in the top
// bar (or its key, 0) is pressed while it's shown, the castling plays: the title thins in a wave from left to right as
// the pieces castle over it (castle.js), and the top bar's name gains weight. Pressed again once it has played, it
// uncastles quickly and plays again. With motion off it's just there, castled.
//
// Under the title: what the app is, and the library in a line ("4,212 games · newest from 28 Nov 2026 · 3 accounts ·
// last sync 2 h ago"), the accounts' part a link to the Explorer; it follows the syncs as they end.
import { app } from "../state.js";
import { api, esc, motion, key, withKey } from "../ui.js";
import { longDate, ago } from "../words.js";
import { socket } from "../socket.js";
import { ENDED } from "../accounts.js";
import { castle } from "./castle.js";
import { t, th, num } from "../i18n/i18n.js";

const TITLE = "Eric's Castle";
const SEP = t("app.listSep");  // between the parts of a line, as this language writes it
const WAIT = 350;   // ms on arrival before the pieces move
const PLAY = 2600;  // ms the castling takes
const BACK = 700;   // ms to uncastle, from castled, before playing again

let home = null;  // the title page on screen: { play }

// the name in the top bar: on the title page already, the castling again (elsewhere it's a link here, and arriving plays it)
document.addEventListener("click", (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (!home || !e.target.closest?.(".brand")) return;
  e.preventDefault();
  home.play();
});
key({ keys: ["0"], label: t("app.view.home"), group: t("app.keys.goTo"), run: () => (home ? home.play() : app.go("home")) });

export default {
  title: t("app.view.home"),
  render(root) {
    root.innerHTML = `
      <section class="hero">
        <div class="hero-main">
          <div class="hero-head"><div class="castle" aria-hidden="true"></div><h1 class="title" aria-label="${TITLE}"></h1></div>
          <p class="sub">${th("app.home.sub")}</p>
          <p class="intro" data-summary>&nbsp;</p>
        </div>
      </section>`;
    const ac = new AbortController();
    let p = 0, raf = 0, run = 0;  // the castling's progress, 0–1; the frame; which play is the latest
    const at = () => p;
    const title = thinTitle(root.querySelector(".title"), document.getElementById("brand"), at);
    const pieces = castle(root.querySelector(".castle"), at);
    const follow = () => { title.kick(); pieces.kick(); };
    const ease = (x) => x * x * (3 - 2 * x);
    const wait = (ms, me) => new Promise((done) => setTimeout(() => done(me === run), ms));
    let settle = null;  // the pending tween's done, so a newer play (or leaving) resolves it
    // p to `to` over ms, eased; false if a newer play (or leaving) took over
    const tween = (to, ms, me) => new Promise((done) => {
      const finish = (ok) => { if (settle === finish) settle = null; done(ok); };
      settle = finish;
      const from = p, t0 = performance.now();
      const frame = (now) => {
        if (me !== run) return finish(false);
        const x = Math.min(1, (now - t0) / Math.max(1, ms));
        p = from + (to - from) * ease(x);
        follow();
        if (x < 1) raf = requestAnimationFrame(frame);
        else finish(true);
      };
      raf = requestAnimationFrame(frame);
    });
    async function play() {
      const me = ++run;
      if (settle) settle(false);
      cancelAnimationFrame(raf);
      if (motion() === "off") { p = 1; return follow(); }
      if (p > 0) {
        if (!(await tween(0, BACK * p, me)) || !(await wait(120, me))) return;
      } else if (!(await wait(WAIT, me))) return;
      await tween(1, PLAY, me);
    }
    home = { play };
    play();
    summary(root.querySelector("[data-summary]"), ac.signal);
    return () => {
      run++;
      if (settle) settle(false);
      cancelAnimationFrame(raf);
      ac.abort();
      title.stop();
      pieces.stop();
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
      parts.push(`<a class="home-sync" href="#/explorer" data-tip="${esc(withKey(t("app.home.syncTip"), "1"))}">${esc(words)}</a>`);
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

// The title. Allo is variable in weight (wght 100–900) and roundness (ROND 0–100): the title rests heavy and round, and
// thins (to wght 180, a little opened up) in a wave from left to right as the castling plays (at(), shared with the
// pieces, which thin with it). The top bar's name gains weight and rounds off as the title thins (from the VOPUS
// Design Changelog), and rounds off when pointed at.
function thinTitle(h, brand, at) {
  const REST = 900, THIN = 180;
  const spacing = (w) => (0.012 - (0.012 * (w - THIN)) / (REST - THIN)).toFixed(4) + "em";  // thin letters get a little air
  const set = (node, w, r, opsz) => (node.style.fontVariationSettings = `"wght" ${w.toFixed(1)}, "ROND" ${r.toFixed(1)}` + (opsz ? `, "opsz" ${opsz}` : ""));
  const L = Array.from(TITLE).map((ch) => {
    const s = document.createElement("span");
    s.className = "ch";
    s.setAttribute("aria-hidden", "true");
    s.textContent = ch;
    h.appendChild(s);
    return { el: s, w: REST };
  });
  const setL = (l) => { set(l.el, l.w, 100, 32); l.el.style.letterSpacing = spacing(l.w); };
  L.forEach(setL);
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ease = (x) => x * x * (3 - 2 * x);
  let raf = 0, last = 0, bw = 400, br = 30, hot = false;

  function frame(now) {
    const p = clamp(at()), n = L.length;
    const f = motion() === "off" ? 1 : 1 - Math.exp(-Math.min(100, last ? now - last : 16.7) / 90);  // follow by time, not by frame: the same glide at any frame rate
    last = now;
    let moving = false;
    L.forEach((l, i) => {
      const wave = ease(clamp((p - (0.4 * i) / Math.max(1, n - 1)) / 0.6));  // each letter a little after the one before
      const w = REST + (THIN - REST) * wave;
      l.w += (w - l.w) * f;  // follow, never jump
      if (Math.abs(w - l.w) > 0.5) moving = true;
      setL(l);
    });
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
    kick,
    stop() {  // leaving the title page: the top bar's name goes back to rest
      link.removeEventListener("pointerenter", on);
      link.removeEventListener("pointerleave", off);
      cancelAnimationFrame(raf);
      brand.style.fontVariationSettings = "";
    },
  };
}
