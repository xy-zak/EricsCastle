// LiveEngine: the live engine of a board view (Analyse's and the Study reader's). It owns the eval bar beside the
// board, the Engine tab's panel and its on/off box, and its own state machine over the socket: each position the
// cursor stops on is asked about (DEBOUNCE ms), the answers fill the bar, the panel and the green arrows, and a stop,
// a missing engine, an install or another window taking the engine are said in the panel. A window out of sight stops
// its analysis until it's back. On or off is remembered under a key each view gives (options.key; Analyse's is the
// default). Its words are the catalog's analyse.eng.* ones, which any view may look up.
//
// The view tells it where the cursor is (here()) and gives it what it can't know:
//   fen()         the cursor's position (not a previewed line's)
//   previewing()  a line is previewed on the board (the panel's moves, or a slip's better line)
//   endPreview()  leave that preview, drawing the cursor again (which calls here())
//   arrows(opts)  draw the board's program arrows again; { engine: false } leaves the engine's out
//   showTab()     show the Engine tab
import { t } from "./i18n/i18n.js";
import { fairLocked, fairSentence } from "./state.js";
import { stored } from "./ui.js";
import { Chess } from "./vendor/chess.js";
import { socket } from "./socket.js";
import { engine, onEngine, ensureEngine, mb } from "./engine.js";
import { EvalBar, winPct, evalScore } from "./analysis/evalbar.js";
import { EnginePanel } from "./analysis/enginepanel.js";

const DEBOUNCE = 120;  // ms on a position before the live engine is asked about it, so stepping fast asks once
const REPLACED = t("analyse.eng.replaced");

// on or off is remembered by this browser (off the very first time), under the view's own key
const ENGINE_ON = "ericscastle.analyse.engine";

export class LiveEngine {
  // els: { bar, panel, toggle, name } (the eval bar's host, the panel's host, the on/off checkbox, the engine's name)
  // options: orientation, onPreview(line, ply, …) (a move of a line was picked), key (where on or off is remembered)
  constructor(els, host, { orientation = "white", onPreview, key = ENGINE_ON } = {}) {
    this.host = host;
    this.els = els;
    this.key = key;
    this.dead = false;
    this.on = stored.text(key, "off") === "on";
    this.bar = new EvalBar(els.bar, { orientation });
    this.panel = new EnginePanel(els.panel, { onPreview });
    els.toggle.checked = this.on;
    // at = the position the panel describes, sent = the one the server is analysing for us (null: none), state = ""
    // (thinking or about to) | "wait" | "missing" | "installing" | "replaced" | "error" | "over"
    this.at = null;
    this.sent = null;
    this.state = "";
    this.info = null;
    this.offs = [];
    this.timer = 0;
    this.paused = false;
    this.asked = false;
    this.onChange = () => this.toggle(els.toggle.checked);
    els.toggle.addEventListener("change", this.onChange);
    // a window out of sight doesn't keep a core busy: its analysis stops, and starts again when it's back
    this.onVis = () => {
      if (!this.on) return;
      if (document.visibilityState === "hidden" && this.sent) {
        socket.send({ t: "live.stop" });
        this.sent = null;
        this.paused = true;
      } else if (document.visibilityState === "visible" && this.paused) {
        this.paused = false;
        this.send();
      }
    };
    document.addEventListener("visibilitychange", this.onVis);
  }
  // begin(): on as remembered, or the bar and the panel saying it's off (once the view around it is drawn); while a
  // Lichess game is in progress it says that instead, and starts nothing (fairplay() restarts it when the game ends)
  begin() {
    if (this.on) this.start();
    this.fairplay();
    if (fairLocked()) return;
    if (this.on) this.here();
    else this.off();
  }

  // On: listen to the socket and the engine's status, and analyse each position the cursor stops on. Off: stop it,
  // and the bar and the panel say so. Leaving the view stops it too (destroy). While a Lichess game is in progress
  // the engine can't be turned on (its box is disabled, and its tip says why).
  toggle(on = !this.on) {
    if (fairLocked()) { this.fairplay(); return; }
    if (on === this.on) return;
    this.on = on;
    stored.setText(this.key, on ? "on" : "off");
    this.els.toggle.checked = on;
    if (on) {
      this.host.showTab();
      this.start(true);
      if (this.host.previewing()) this.host.endPreview();
      else this.here();
    } else {
      this.stop();
      this.off();
    }
  }
  off() {
    this.panel.state(t("analyse.eng.off"), { idle: true });
    this.bar.set(null);
    this.host.arrows();
  }
  // fairplay(): the lock engaged or lifted (Analysis calls it on the fairplay event, and on arrival). Engaged:
  // nothing is asked, the panel says why, and the on/off box is disabled, keeping the choice as it was. Lifted: the
  // box works again, and an engine that was on starts again on the position shown.
  fairplay() {
    if (this.dead) return;
    const locked = fairLocked();
    this.els.toggle.disabled = locked;
    if (locked) {
      clearTimeout(this.timer);
      if (this.sent) socket.send({ t: "live.stop" });
      this.sent = null;
      this.state = "fairplay";
      this.panel.state(fairSentence());
      this.bar.set(null);
      this.host.arrows({ engine: false });
      return;
    }
    if (this.state !== "fairplay") return;
    this.state = "";
    this.at = null; // ask about the position again (it wasn't asked while locked)
    if (this.on) this.here();
    else this.off();
  }
  // ask: turned on just now, so a missing engine opens the install dialog (once); remembered on, it only offers it
  start(ask = false) {
    this.asked = !ask;
    this.state = "";
    this.at = null;
    this.offs = [
      socket.on("live.info", (m) => this.onInfo(m)),
      socket.on("live.stopped", (m) => this.onStopped(m)),
      socket.on("open", () => this.onOpen()),
      socket.on("close", () => this.onClose()),
      onEngine((st) => this.onStatus(st)),
    ];
  }
  stop() {
    clearTimeout(this.timer);
    if (this.sent) socket.send({ t: "live.stop" });
    this.sent = this.at = this.info = null;
    this.state = "";
    this.paused = false;
    for (const off of this.offs) off();
    this.offs = [];
  }

  // here(): the cursor is on a position (maybe the same one again, after a preview or a redraw)
  here() {
    if (!this.on) return;
    if (fairLocked()) { this.fairplay(); return; }
    const fen = this.host.fen();
    if (this.at === fen) { this.host.arrows(); return; }
    this.at = fen;
    this.info = null;
    this.panel.clear();
    this.host.arrows();
    clearTimeout(this.timer);
    // a game that's over has nothing to analyse
    const pos = new Chess(fen);
    const over = pos.isCheckmate() ? "mate" : pos.isStalemate() ? "stalemate" : "";
    if (over) {
      if (this.sent) socket.send({ t: "live.stop" });
      this.sent = null;
      if (["", "wait", "error", "over"].includes(this.state)) this.state = "over";
      if (this.state === "over") {
        const loser = pos.turn();
        this.panel.state(over === "mate" ? t(loser === "w" ? "analyse.eng.mateBlack" : "analyse.eng.mateWhite") : t("analyse.eng.stalemate"));
        this.bar.set(over === "mate" ? { mate: 0 } : { cp: 0 }, loser);
        return;
      }
    }
    if (this.state === "over" || this.state === "error") this.state = "";
    const st = engine.status;
    if (st && st.state !== "ready") return this.onStatus(st);
    if (this.state === "replaced") return this.showReplaced(false);
    if (this.state === "missing" || this.state === "installing") return;
    this.panel.state(null);  // thinking…
    this.timer = setTimeout(() => this.send(), DEBOUNCE);
  }

  // send(): ask the server to analyse the position the cursor is on (it replaces anything this window asked before)
  send() {
    clearTimeout(this.timer);
    if (fairLocked()) return; // a Lichess game in progress: the server would refuse it
    // only [ Use it here ] (takeBack) clears "replaced": a replaced window never takes the engine back by itself
    if (!this.on || this.dead || this.at !== this.host.fen() || this.state === "over" || this.state === "replaced") return;
    if (document.visibilityState === "hidden") { this.paused = true; return; }  // asked again when the window is back
    this.state = "";
    if (socket.send({ t: "live.start", fen: this.at, multipv: 3 })) this.sent = this.at;
    else { this.sent = null; this.state = "wait"; }  // not connected yet: sent on "open"
  }

  onOpen() {
    if (this.state === "wait") {
      this.state = "";
      if (this.info) this.panel.state(null);
      this.send();
    }
  }
  onClose() {
    if (!this.sent && this.state !== "wait") return;
    this.sent = null;
    this.state = "wait";
    this.panel.state(t("analyse.eng.lost"), { stale: true });
  }

  onInfo(m) {
    if (this.dead || !m || m.fen !== this.sent || m.fen !== this.at) return;
    this.info = m;
    if (this.panel.mode !== null) this.panel.state(null);
    this.panel.set(m);
    const best = [...(m.lines || [])].sort((a, b) => a.multipv - b.multipv)[0];
    if (best) this.bar.set(best.mate != null ? { mate: best.mate } : { cp: best.cp || 0 }, m.fen.split(" ")[1]);
    if (!this.host.previewing()) this.host.arrows();
  }

  // the engine's arrows for fen: each line's first move as a wavy green arrow (the engine's arrows wiggle; only the
  // user's are straight), graded by how good it is for the side to move: the best opaque, the others more transparent
  // by how much they give away (in win chance) and never as strong as the one above. Weakest first, so the best is
  // drawn on top. None while off, or for another position.
  arrows(fen) {
    const info = this.info;
    if (!info || !this.on || info.fen !== fen) return [];
    const lines = [...(info.lines || [])].sort((a, b) => a.multipv - b.multipv).filter((l) => l.uci?.[0]);
    const pov = info.fen.split(" ")[1] === "b" ? -1 : 1;
    // a mate is a win or a loss however big the cp: winPct clamps at ±1000 cp, where a mate would tie a huge cp
    const win = (l) => {
      const s = evalScore(l), m = s?.mate;
      if (m != null) return m === 0 ? (pov > 0 ? 0 : 100) : (m > 0) === (pov > 0) ? 100 : 0;
      return winPct(pov * (s?.cp || 0));
    };
    const eng = [], seen = new Set();
    let top = null, strength = 1;
    for (const l of lines) {
      const mv = l.uci[0].slice(0, 4);
      if (seen.has(mv)) continue;
      seen.add(mv);
      const w = win(l);
      if (top == null) top = w;
      else strength = Math.max(0, Math.min(strength - 0.2, 0.7 * (1 - (top - w) / 25)));
      eng.push({ from: mv.slice(0, 2), to: mv.slice(2, 4), colour: "green", wave: true, strength });
    }
    return eng.reverse();
  }

  onStopped(m) {
    if (this.dead || !m || m.fen !== this.sent) return;
    clearTimeout(this.timer);  // a position asked about before this answer must not send after it
    this.sent = null;
    if (m.reason === "fairplay") {
      // a Lichess game in progress: the lock stops the engine, and it starts again when the game ends
      this.state = "fairplay";
      this.els.toggle.disabled = true;
      this.panel.state(m.error || fairSentence());
      this.bar.set(null);
      this.host.arrows({ engine: false });
      return;
    }
    if (m.reason === "replaced") {
      this.state = "replaced";
      this.showReplaced(true, m.error);
    } else if (m.reason === "missing") {
      this.state = "missing";
      this.panel.state(m.error || t("analyse.eng.missing"), { button: this.installButton() });
      this.bar.set(null);
      this.host.arrows({ engine: false });
    } else {
      this.state = "error";
      this.panel.state(m.error || t("analyse.eng.stopped"), { button: { label: t("analyse.eng.tryAgain"), tip: t("analyse.eng.tryAgainTip"), run: () => this.takeBack() } });
      this.bar.set(null);
      this.host.arrows({ engine: false });
    }
  }
  // another window (or a hint in Play) has the live engine: what this window last had stays on show, faint
  showReplaced(keep, text = REPLACED) {
    const button = { label: t("analyse.eng.useHere"), tip: t("analyse.eng.useHereTip"), run: () => this.takeBack() };
    this.panel.state(text || REPLACED, { button, stale: keep });
    if (!keep) this.bar.set(null);
  }
  // "Use it here" / "Try again": ask again for the position on the board
  takeBack() {
    if (!this.on || !["replaced", "error"].includes(this.state)) return;
    this.state = "";
    if (this.info) this.panel.state(null);
    else { this.at = null; return this.here(); }
    this.send();
  }

  installButton() {
    return { label: t("analyse.eng.install"), tip: t("analyse.eng.installTip"), run: () => this.install() };
  }
  async install() {
    await ensureEngine("analyse");  // a ready engine comes back through onStatus
  }

  onStatus(st) {
    if (this.dead || !this.on) return;
    if (fairLocked()) return; // the fair-play sentence is what the panel says
    this.els.name.textContent = st.name || "Stockfish";  // the panel's status then needs only the depth
    if (st.state === "ready") {
      if (this.state === "missing" || this.state === "installing") {
        this.state = "";
        this.at = null;
        if (!this.host.previewing()) this.here();
      } else if (this.panel.mode === null) this.panel.state(null);  // the name may have changed
      return;
    }
    if (this.state === "over") return;
    if (this.sent) socket.send({ t: "live.stop" });
    this.sent = null;
    clearTimeout(this.timer);
    this.bar.set(null);
    this.host.arrows({ engine: false });
    if (st.state === "installing") {
      this.state = "installing";
      const p = st.progress;
      const text = p?.stage === "download" && p.total > 0 ? t("analyse.eng.installingMb", { done: mb(p.done), total: mb(p.total) }) : t("analyse.eng.installing");
      this.panel.state(text, { button: { label: t("analyse.eng.showProgress"), tip: t("analyse.eng.showProgressTip"), run: () => this.install() } });
      return;
    }
    // missing or broken: offer the download (and open its dialog once, when the engine has just been turned on)
    this.state = "missing";
    const text = st.state === "broken" ? st.error || t("analyse.eng.broken") : st.asset ? t("analyse.eng.download", { mb: mb(st.asset.size) }) : t("analyse.eng.downloadFew");
    this.panel.state(text, { button: this.installButton() });
    if (!this.asked) {
      this.asked = true;
      this.install();
    }
  }

  // leaving the view: live.stop, and every socket and status handler off
  destroy() {
    this.stop();
    this.dead = true;
    this.els.toggle.removeEventListener("change", this.onChange);
    document.removeEventListener("visibilitychange", this.onVis);
    this.bar.destroy();
    this.panel.destroy();
  }
}
