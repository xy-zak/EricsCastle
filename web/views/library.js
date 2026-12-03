// The library: the title page, the Lichess players, and the games. Empty until importing (M2) and Lichess (M5).
import { motion, withKey } from "../ui.js";

const TITLE = "Eric's Castle";

export default {
  title: "Library",
  render(root) {
    root.innerHTML = `
      <section class="hero">
        <div class="hero-main">
          <h1 class="title" aria-label="${TITLE}"></h1>
          <p class="sub">A chess library and analysis room.</p>
          <p class="intro"><span class="num">0</span> games · no Lichess players yet</p>
        </div>
        <aside class="players" aria-labelledby="h-players">
          <h2 class="label faint" id="h-players">Lichess players</h2>
          <ol class="ruled">
            <li class="faint">None yet. Add any Lichess username and its games are synced into the library.</li>
          </ol>
          <p class="row"><button class="do add" type="button" aria-disabled="true" data-soon="Syncing from Lichess" data-tip="Coming soon">+ Player</button></p>
        </aside>
      </section>
      <h2 class="bar cur">Games <span class="faint num">0</span>
        <span class="bar-end"><button class="do add" type="button" aria-disabled="true" data-soon="Importing PGN" data-tip="Coming soon">+ Import ⌄</button></span>
      </h2>
      <section class="pad empty">
        <p class="empty-big">The library is empty.</p>
        <p class="lede">Every game you play here, import as PGN or sync from Lichess will be listed here, by player, opening, result and date, with each player's accuracy once the game is analysed.</p>
        <p class="row"><a class="bk" href="#/play" data-tip="${withKey("Play", "2")}">Play a game</a><a class="bk" href="#/guide" data-tip="${withKey("Guide", "4")}">How it works</a></p>
      </section>`;
    return thinTitle(root.querySelector(".title"), root.querySelector(".hero"), document.getElementById("brand"));
  },
};

// The title. Allo is variable in weight (wght 100–900) and roundness (ROND 0–100): the title rests heavy and round, and
// thins in a wave from left to right as the page scrolls. It moves only with the scroll. The top bar's name gains
// weight and rounds off as the title leaves (from the VOPUS Design Changelog).
function thinTitle(h, hero, brand) {
  const REST = 900, THIN = 100;
  const spacing = (w) => (-0.045 + (0.045 * (w - THIN)) / (REST - THIN)).toFixed(4) + "em";  // heavy letters get room; thin ones close up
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
  const still = () => motion() === "off";

  function frame(now) {
    const p = clamp(scrollY / (hero.offsetHeight * 0.55)), n = L.length;
    const f = still() ? 1 : 1 - Math.exp(-Math.min(100, last ? now - last : 16.7) / 90);  // follow by time, not by frame: the same glide at any frame rate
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
  const home = brand.parentNode;
  const on = () => { hot = true; kick(); }, off = () => { hot = false; kick(); };
  addEventListener("scroll", kick, { passive: true });
  home.addEventListener("pointerenter", on);
  home.addEventListener("pointerleave", off);
  kick();

  return () => {  // leaving the library: the top bar's name goes back to rest
    removeEventListener("scroll", kick);
    home.removeEventListener("pointerenter", on);
    home.removeEventListener("pointerleave", off);
    cancelAnimationFrame(raf);
    brand.style.fontVariationSettings = "";
  };
}
