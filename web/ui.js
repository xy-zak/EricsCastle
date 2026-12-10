// Everything two views need: escaping and elements, the API helper, motion, toasts, tooltips, the shared menu and
// dropdown, the app's own dialog, and the key registry. Views import from here and keep no local copies.
import { t } from "./i18n/i18n.js";

// ── elements ──
export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// el("button", "do go", "+ Import"): text is set as text, never as HTML.
export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// a link that opens in a new tab: never lets the page it opens reach this one
export function extLink(href, cls, text) {
  const a = el("a", cls, text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

// ── the API: JSON in and out; a failed request throws an Error whose message is the server's sentence and whose
//    .status is the HTTP status. signal: an AbortSignal; an aborted request throws the AbortError itself. keepalive:
//    the request outlives the page (it is being closed), so nothing waits for its answer. ──
export async function api(path, { method = "GET", body, signal, keepalive = false } = {}) {
  const opt = { method, headers: {}, signal };
  if (keepalive) opt.keepalive = true;
  if (body !== undefined) {
    opt.headers["Content-Type"] = "application/json";
    opt.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, opt);
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new Error(t("app.offline"));
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error((data && data.error) || res.statusText), { status: res.status });
  return data;
}

// ── dropping .pgn files anywhere on the page: a dashed outline (the .drop-veil) while files are dragged over it.
//    onFiles(files) gets the .pgn files of a drop, or a toast says why there are none. signal: the view's AbortController's
//    (it takes the listeners and the veil away). ──
export function pgnDropZone({ title, note, onFiles, signal }) {
  const veil = el("div", "drop-veil");
  const p = el("p");
  p.append(el("span", "label", title), el("span", "faint", note));
  veil.appendChild(p);
  veil.setAttribute("aria-hidden", "true");
  document.body.appendChild(veil);
  let depth = 0;
  const files = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  const on = {
    dragenter: (e) => { if (!files(e)) return; e.preventDefault(); depth++; veil.classList.add("on"); },
    dragover: (e) => { if (!files(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; },
    dragleave: (e) => { if (!files(e)) return; depth = Math.max(0, depth - 1); if (!depth) veil.classList.remove("on"); },
    drop: (e) => {
      if (!files(e)) return;
      e.preventDefault();
      depth = 0;
      veil.classList.remove("on");
      const list = [...e.dataTransfer.files], pgn = list.filter((f) => /\.pgn$/i.test(f.name));
      if (pgn.length) onFiles(pgn);
      else toast(t(list.length ? "app.drop.onlyPGN" : "app.drop.nothingThere"));
    },
  };
  for (const [k, fn] of Object.entries(on)) addEventListener(k, fn, { signal });
  signal.addEventListener("abort", () => veil.remove());
}

// ── motion: "expressive", "calm" or "off". The OS's reduced-motion setting always wins. ──
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
export function motion() {
  return reduced.matches ? "off" : document.documentElement.dataset.motion || "expressive";
}

// ── what just happened, for a few seconds at the bottom left. action: [label, run], a quiet button after the words
//    (Open library); a toast with one stays longer, and while the pointer is on it ──
let toastEl, toastT;
export function toast(msg, { action = null } = {}) {
  if (!toastEl) {
    toastEl = el("div", "toast");
    toastEl.setAttribute("role", "status");
    document.body.appendChild(toastEl);
    toastEl.addEventListener("pointerenter", () => clearTimeout(toastT));
    toastEl.addEventListener("pointerleave", () => { if (toastEl.classList.contains("act")) hideLater(2500); });
  }
  const hideLater = (ms) => { clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove("on"), ms); };
  toastEl.replaceChildren(el("span", "toast-t", msg));
  toastEl.classList.toggle("act", !!action);
  if (action) {
    const b = button(action[0], () => { toastEl.classList.remove("on"); action[1](); }, "bk toast-a");
    toastEl.appendChild(b);
  }
  toastEl.classList.remove("on");
  void toastEl.offsetWidth;
  toastEl.classList.add("on");
  hideLater(action ? 7000 : 3200);
}

// handoff(kind): the user is going to lichess.org to play ("bullet" or "challenge"), so the aids are off until the
// game is found (or 15 minutes). Fire and forget: the link opens as it would; only a refused sign-in is said.
export function handoff(kind) {
  api("/api/lichess/handoff", { method: "POST", body: { kind } }).catch((err) => {
    if (err.status === 401 || err.status === 403) toast(err.message);
  });
}

// ── tooltips: anything with data-tip shows it in the app's own type after a short pause, never the browser's ──
export function initTips() {
  // A manual popover, so a tip is in the browser's top layer: above an open menu and above a modal dialog, which
  // z-index alone can't reach. It is shown again on every appearance, so it is always the top-most of them.
  const tip = el("div", "tip");
  tip.setAttribute("role", "tooltip");
  tip.setAttribute("popover", "manual");
  document.body.appendChild(tip);
  let timer, owner = null;
  function show(t) {
    owner = t;
    tip.textContent = t.dataset.tip;
    if (tip.matches(":popover-open")) tip.hidePopover();
    tip.showPopover();
    tip.classList.add("on");
    const r = t.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    const clampX = (x) => Math.max(8, Math.min(x, innerWidth - w - 8));
    const clampY = (y) => Math.max(8, Math.min(y, innerHeight - h - 8));
    const menu = t.closest(".menu");
    if (menu) {
      // an option in the open menu: beside the menu (right, or left when there's no room), level with the option,
      // so the tip never covers the other choices
      const m = menu.getBoundingClientRect();
      const x = m.right + 8 + w <= innerWidth - 8 ? m.right + 8 : m.left - w - 8;
      tip.style.left = clampX(x) + "px";
      tip.style.top = clampY(r.top + r.height / 2 - h / 2) + "px";
    } else {
      let y = r.bottom + 6;
      if (y + h > innerHeight - 8) y = r.top - h - 6;
      tip.style.left = clampX(r.left + r.width / 2 - w / 2) + "px";
      tip.style.top = clampY(y) + "px";
    }
  }
  function hide() {
    clearTimeout(timer);
    owner = null;
    tip.classList.remove("on");
    if (tip.matches(":popover-open")) tip.hidePopover();
  }
  function at(t, wait) {
    if (t === owner) return;
    hide();
    if (t && t.dataset.tip) { owner = t; timer = setTimeout(() => show(t), wait); }
  }
  document.addEventListener("pointerover", (e) => at(e.target.closest?.("[data-tip]") || null, 450));
  document.addEventListener("focusin", (e) => {
    const t = e.target.closest?.("[data-tip]");
    if (t && t.matches(":focus-visible")) at(t, 0);
  });
  document.addEventListener("focusout", hide);
  document.addEventListener("pointerdown", hide);
  // a scroll hides the tip, except the open menu's own scrollIntoView under a tip that points into that menu
  addEventListener("scroll", (e) => {
    if (owner && e.target instanceof Element && e.target.matches(".menu") && e.target.contains(owner)) return;
    hide();
  }, { passive: true, capture: true });
}

// ── not built yet: a control with data-soon="Importing PGN" says so when pressed ──
export function initSoon() {
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.("[data-soon]");
    if (!b) return;
    e.preventDefault();
    toast(t("app.soon", { what: b.dataset.soon }));
  });
}

// ── keys. Almost everything is a button; the few keys are search (/) and, on a game's board, stepping through its
//    moves (← → Home End), flipping it (f) and leaving a previewed line (Esc). The ones tied to a control (Esc closing
//    a dialog, ↑ ↓ in a menu, a slider's arrows, Enter in a field) belong to that control, not to this registry.
//    key({ keys: ["f"], run, view: "play", when }): view limits it to one view; when, to a state of it. ──
const KEYS = [];
export function key(spec) { KEYS.push(spec); return spec; }

const KEY_NAMES = {
  ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Escape: t("app.key.escape"), Home: t("app.key.home"), End: t("app.key.end"),
};
// the key as it is printed on a keycap: ←, Esc, F, /
export function keyName(k) {
  return KEY_NAMES[k] || (k.length === 1 ? k.toUpperCase() : k);
}
// "Flip the board · F": a tooltip that names its key
export function withKey(label, k) { return label + " · " + keyName(k); }

// typing in a field, or picking from an open dropdown or menu: the keys are theirs. A closed dropdown, a checkbox
// (Space ticks it, nothing else is typed) and a slider (the arrows, Page Up/Down, Home and End move it) leave the rest
// to the app.
function typing(t) {
  return t.closest?.("input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea, select, [contenteditable], [aria-haspopup][aria-expanded='true']");
}

const SLIDER_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"];
export function initKeys(viewNow) {
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (typing(e.target) || document.querySelector("dialog[open]")) return;  // an open dialog has its own keys (Esc closes it)
    // a slider with focus keeps the keys that move it, whatever a view binds them to
    if (e.target.matches?.("input[type=range]") && SLIDER_KEYS.includes(e.key)) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    // a view's own key wins over the same key that works anywhere (the Library's / searches it; elsewhere / goes there)
    const spec = KEYS.filter((s) => s.keys.includes(k) && (!s.view || s.view === viewNow()) && (!s.when || s.when()))
      .sort((a, b) => !!b.view - !!a.view)[0];
    if (!spec) return;
    e.preventDefault();
    spec.run(e);
  });
}

// ── the app's own dialog (never the browser's). picks: [[label, class, value]] after Cancel; resolves the value
//    picked, else false. With a body and no picks it just shows something, with Close in its head. enter: Enter in a
//    field (Ctrl/⌘+Enter in a text area) takes the first pick, so a view needs no knowledge of the buttons. ──
export function dialog({ title, text, body, picks = [], cls = "", closeLabel, enter = false }) {
  return new Promise((done) => {
    const d = el("dialog", "ask " + cls);
    let said = false;
    d.setAttribute("aria-label", title);
    const close = button(closeLabel || t(picks.length ? "app.cancel" : "app.close"), () => d.close(), "bk");
    if (body && !picks.length) {
      const head = el("div", "ask-head");
      head.append(el("h2", "label", title), close);
      d.appendChild(head);
      d.appendChild(body);
    } else {
      d.appendChild(el("h2", "label", title));
      if (text) d.appendChild(el("p", null, text));
      if (body) d.appendChild(body);
      const row = el("div", "ask-row");
      row.appendChild(close);
      picks.forEach(([label, c, value]) => row.appendChild(button(label, () => { said = value; d.close(); }, c || "do")));
      d.appendChild(row);
    }
    d.addEventListener("keydown", (e) => {
      if (enter && picks.length && e.target.matches?.("input, textarea") && e.key === "Enter" && (e.target.tagName !== "TEXTAREA" || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        said = picks[0][2];
        d.close();
      }
    });
    d.addEventListener("click", (e) => { if (e.target === d) d.close(); });  // a click on the veil around it
    d.addEventListener("close", () => { setTimeout(() => d.remove(), 300); done(said); });
    document.body.appendChild(d);
    d.showModal();
    close.focus();
  });
}
export function ask(title, text, yes, cls = "do") {
  return dialog({ title, text, picks: [[yes, cls, true]] });
}

export function button(label, onClick, cls = "bk") {
  const b = el("button", cls, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

// ── the shared menu: one list serves every dropdown and action menu. It opens under its owner, focus stays on the
//    owner, and ↑ ↓ Enter Esc work as in a <select>. A long list filters as you type. A dropdown (which picks a
//    value) is a listbox of options; an action menu is a menu of menu items. ──
const menuEl = el("div", "menu");
menuEl.id = "menu";
menuEl.setAttribute("role", "listbox");
menuEl.setAttribute("popover", "manual");
let menuFor = null, menuAll = [], menuItems = [], menuAt = -1, menuPick = null, menuQ = "", menuN = 0, menuTyped = false, menuStart = 0, menuRole = "listbox";

// opts: [{ value, text, note, cls }]. typed: the owner is a field, which keeps what's typed (no type-to-filter, Space
// is a space); start: the choice highlighted at first (-1 none), when none is the owner's value; role: "menu" for an
// action menu ("listbox", the default, for one that picks a value)
function menuOpen(owner, opts, pick, { typed = false, start = 0, role = "listbox" } = {}) {
  // the list lives in the owner's modal dialog when it has one: a modal dialog makes everything outside it inert,
  // the top layer included, so a list on the body would show over the dialog and take no click
  const host = owner.closest("dialog[open]") || document.body;
  if (menuEl.parentNode !== host) {
    if (menuEl.matches(":popover-open")) menuEl.hidePopover();
    host.appendChild(menuEl);
  }
  if (menuFor && menuFor !== owner) menuClose();
  if (menuFor !== owner) menuQ = "";
  menuFor = owner; menuAll = opts; menuPick = pick; menuTyped = typed; menuStart = start; menuRole = role;
  menuEl.setAttribute("role", role);
  if (!menuEl.matches(":popover-open")) menuEl.showPopover();
  owner.setAttribute("aria-expanded", "true");
  owner.setAttribute("aria-controls", menuEl.id);
  menuRender();
}
const searchable = () => !menuTyped && menuAll.length > 7;
function menuRender() {
  const owner = menuFor, q = menuQ.toLowerCase();
  const shown = menuAll.filter((o) => !q || o.text.toLowerCase().includes(q));
  menuEl.replaceChildren();
  if (searchable()) menuEl.appendChild(el("div", "m-q" + (q ? "" : " faint"), q ? menuQ : t("app.menu.search")));
  if (!shown.length) menuEl.appendChild(el("div", "m-none faint", t("app.menu.none")));
  menuItems = shown.map((o, i) => {
    const it = el("div", "mi" + (o.cls ? " " + o.cls : "") + (o.disabled ? " off" : ""));
    it.appendChild(el("span", null, o.text));
    if (o.note) it.appendChild(el("span", "mi-d", o.note));
    it.id = "mi-" + ++menuN;
    it.setAttribute("role", menuRole === "menu" ? "menuitem" : "option");
    if (menuRole !== "menu") it.setAttribute("aria-selected", String(o.value === owner.value));
    // an option this state can't take stays listed, with its reason as a tip, and does nothing; any other option
    // may have a tip too (a Lichess time played on lichess.org, and why)
    if (o.disabled) it.setAttribute("aria-disabled", "true");
    if (o.tip) it.dataset.tip = o.tip;
    it.addEventListener("pointerdown", (e) => e.preventDefault());  // focus stays on the owner
    it.addEventListener("pointermove", () => menuMove(i));
    it.addEventListener("click", () => { if (o.disabled) return; menuClose(); menuPick(o.value); });
    menuEl.appendChild(it);
    return it;
  });
  const r = owner.getBoundingClientRect(), below = innerHeight - r.bottom - 12;
  menuEl.style.maxHeight = "";
  menuEl.style.minWidth = Math.max(r.width, 120) + "px";
  menuEl.style.left = Math.max(8, Math.min(r.left, innerWidth - menuEl.offsetWidth - 8)) + "px";
  const up = below < Math.min(menuEl.offsetHeight, 240) && r.top > below;  // flip above when there's no room under it
  menuEl.style.maxHeight = Math.max(120, (up ? r.top : innerHeight - r.bottom) - 16) + "px";
  menuEl.style.top = (up ? r.top - 4 - menuEl.offsetHeight : r.bottom + 4) + "px";
  menuAt = -1;
  const cur = shown.findIndex((o) => o.value === owner.value);
  // the owner's value if it can be picked; else the start choice, or the first one that can be from it (-1: none)
  menuMove(cur >= 0 && menuOn(cur) ? cur : menuStart < 0 ? -1 : menuStep(menuStart - 1, 1));
}
const menuOn = (i) => !!menuItems[i] && menuItems[i].getAttribute("aria-disabled") !== "true";
// the next selectable item from i in direction d, wrapping; -1 when every item is disabled
function menuStep(i, d) {
  for (let k = 1; k <= menuItems.length; k++) {
    const j = ((i + d * k) % menuItems.length + menuItems.length) % menuItems.length;
    if (menuOn(j)) return j;
  }
  return -1;
}
function menuMove(i) {
  menuItems[menuAt]?.classList.remove("act");
  menuAt = i;
  const it = menuItems[i];
  if (!it) {
    menuFor.removeAttribute("aria-activedescendant");
    return;
  }
  it.classList.add("act");
  it.scrollIntoView({ block: "nearest" });
  menuFor.setAttribute("aria-activedescendant", it.id);
}
function menuClose() {
  if (!menuFor) return;
  if (menuEl.matches(":popover-open")) menuEl.hidePopover();
  menuFor.setAttribute("aria-expanded", "false");
  menuFor.removeAttribute("aria-activedescendant");
  menuFor = null; menuItems = []; menuAt = -1;
}
function menuKey(e, owner) {  // the open list's keys; true if the key was its
  if (menuFor !== owner) return false;
  const k = e.key, n = menuItems.length;
  if ((k === "ArrowDown" || k === "ArrowUp") && n) {
    e.preventDefault();
    const d = k === "ArrowDown" ? 1 : -1;
    menuMove(menuStep(menuAt < 0 ? (d > 0 ? -1 : 0) : menuAt, d));
    return true;
  }
  if ((k === "Enter" || (k === " " && !menuTyped)) && menuOn(menuAt)) { e.preventDefault(); menuItems[menuAt].click(); return true; }
  if (k === "Escape") { e.preventDefault(); e.stopPropagation(); menuClose(); return true; }  // closes the list, nothing under it
  if (k === "Tab") menuClose();
  if (searchable() && !e.ctrlKey && !e.metaKey && !e.altKey && (k.length === 1 || k === "Backspace")) {
    e.preventDefault();
    menuQ = k === "Backspace" ? menuQ.slice(0, -1) : menuQ + k;
    menuRender();
    return true;
  }
  return false;
}
document.addEventListener("pointerdown", (e) => { if (menuFor && !menuEl.contains(e.target) && !menuFor.contains(e.target)) menuClose(); });
addEventListener("resize", menuClose);
addEventListener("scroll", (e) => { if (e.target !== menuEl) menuClose(); }, { passive: true, capture: true });

// menuButton(button, opts, pick): an action button that opens the shared menu (+ Import ⌄). It has no value of its
// own: pick(value) runs the chosen action. The button's text stays as it is.
export function menuButton(b, opts, pick) {
  b.setAttribute("aria-haspopup", "menu");
  b.setAttribute("aria-expanded", "false");
  b.addEventListener("click", () => (menuFor === b ? menuClose() : menuOpen(b, opts, pick, { role: "menu" })));
  b.addEventListener("keydown", (e) => {
    if (menuKey(e, b)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); menuOpen(b, opts, pick, { role: "menu" }); }
  });
  b.addEventListener("blur", menuClose);
  return b;
}

// dropdown(opts, value, { name, cls }): stands in for a <select>. It has .value, and fires "change" when one is picked.
// openDropdown(dd): what a key does to a dropdown: focus it and open its menu, so the arrows and Enter pick
// (focus without the page's smooth scroll, which would close the menu as it moves; bring it into view at once instead)
export function openDropdown(dd) {
  if (dd.disabled) return false;
  dd.focus({ preventScroll: true });
  dd.scrollIntoView({ block: "nearest", behavior: "instant" });
  if (menuFor !== dd) requestAnimationFrame(() => { if (menuFor !== dd && document.activeElement === dd) dd.click(); });
  return true;
}

export function dropdown(opts, value, { name = "", cls = "" } = {}) {
  const b = el("button", ("dd " + cls).trim());
  const shown = el("span", "dd-v");
  let cur = value;
  b.type = "button";
  b.setAttribute("aria-haspopup", "listbox");
  b.setAttribute("aria-expanded", "false");
  b.append(shown, el("span", "dd-c", "⌄"));  // ⌄, Allo's own
  function show() {
    const o = opts.find((x) => x.value === cur);
    shown.textContent = o ? o.text : cur;
    if (name) b.setAttribute("aria-label", name + ": " + shown.textContent);
  }
  function pick(v) {
    if (v === cur || opts.find((x) => x.value === v)?.disabled) return;
    cur = v;
    show();
    b.dispatchEvent(new Event("change"));
  }
  Object.defineProperty(b, "value", { get: () => cur, set: (v) => { cur = v; show(); } });
  b.addEventListener("click", () => (menuFor === b ? menuClose() : menuOpen(b, opts, pick)));
  b.addEventListener("keydown", (e) => {
    if (menuKey(e, b)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); menuOpen(b, opts, pick); }
  });
  b.addEventListener("blur", menuClose);
  show();
  return b;
}

// combobox(input, { suggest, pick, first }): a field that offers choices as you type, in the shared menu.
// suggest(text) resolves to [{ value, text, note }] for what's typed so far (also "", when the field is entered).
// pick(value) gets a choice, or with Enter the text as typed; clearing the field and leaving it picks "". Leaving it
// otherwise puts back what was last picked; Esc does that too. first: the first choice is highlighted, so Enter
// takes it. It returns { set(value) }, to show a value picked elsewhere.
export function combobox(input, { suggest, pick, first = false }) {
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.autocomplete = "off";
  input.spellcheck = false;
  let timer = 0, seq = 0, picked = input.value;
  const commit = (v) => {
    input.value = v;
    if (v === picked) return;
    picked = v;
    pick(v);
  };
  async function load() {
    const n = ++seq;
    let opts;
    try {
      opts = await suggest(input.value.trim());
    } catch {
      return;
    }
    if (n !== seq || document.activeElement !== input) return;
    if (!opts.length) return menuFor === input && menuClose();
    menuOpen(input, opts, (v) => commit(v), { typed: true, start: first ? 0 : -1 });
  }
  input.addEventListener("focus", load);
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(load, 120);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (menuFor !== input || menuAt < 0)) {
      e.preventDefault();
      clearTimeout(timer);
      seq++;  // suggestions still on their way don't open the list again
      menuClose();
      commit(input.value.trim());
      return;
    }
    if (menuKey(e, input)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      load();
    } else if (e.key === "Escape") {
      input.value = picked;
      input.blur();
    }
  });
  input.addEventListener("blur", () => {
    clearTimeout(timer);
    seq++;
    menuClose();
    if (!input.value.trim()) commit("");
    else input.value = picked;
  });
  return {
    set(v) {
      picked = v;
      input.value = v;
    },
  };
}

// localStorage can be missing or refuse (private windows, blocked storage), so every access goes through here.
// get/set keep JSON; text/setText keep a plain string, as a site's name.
export const stored = {
  get(key, fallback = null) {
    try { const v = localStorage.getItem(key); return v == null ? fallback : (JSON.parse(v) ?? fallback); } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not kept; nothing depends on it */ }
  },
  text(key, fallback = "") {
    try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
  },
  setText(key, value) {
    try { localStorage.setItem(key, value); } catch { /* not kept */ }
  },
};
