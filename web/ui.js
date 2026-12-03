// Everything two views need: escaping and elements, the API helper, motion, toasts, tooltips, the shared menu and
// dropdown, the app's own dialog, and the key registry. Views import from here and keep no local copies.

// ── elements ──
export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// el("button", "do add", "+ Import"): text is set as text, never as HTML.
export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// ── the API: JSON in and out; a failed request throws an Error whose message is the server's sentence and whose
//    .status is the HTTP status. signal: an AbortSignal; an aborted request throws the AbortError itself. ──
export async function api(path, { method = "GET", body, signal } = {}) {
  const opt = { method, headers: {}, signal };
  if (body !== undefined) {
    opt.headers["Content-Type"] = "application/json";
    opt.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, opt);
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new Error("Eric's Castle isn't answering. Is it still running?");
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error((data && data.error) || res.statusText), { status: res.status });
  return data;
}

// ── motion: "expressive", "calm" or "off". The OS's reduced-motion setting always wins. ──
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
export function motion() {
  return reduced.matches ? "off" : document.documentElement.dataset.motion || "expressive";
}

// ── what just happened, for a few seconds at the bottom left ──
let toastEl, toastT;
export function toast(msg) {
  if (!toastEl) {
    toastEl = el("div", "toast");
    toastEl.setAttribute("role", "status");
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = msg;
  toastEl.classList.remove("on");
  void toastEl.offsetWidth;
  toastEl.classList.add("on");
  clearTimeout(toastT);
  toastT = setTimeout(() => toastEl.classList.remove("on"), 3200);
}

// ── tooltips: anything with data-tip shows it in the app's own type after a short pause, never the browser's ──
export function initTips() {
  const tip = el("div", "tip");
  tip.setAttribute("role", "tooltip");
  document.body.appendChild(tip);
  let timer, owner = null;
  function show(t) {
    owner = t;
    tip.textContent = t.dataset.tip;
    tip.classList.add("on");
    const r = t.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    let y = r.bottom + 6;
    if (y + h > innerHeight - 8) y = r.top - h - 6;
    tip.style.left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8)) + "px";
    tip.style.top = y + "px";
  }
  function hide() { clearTimeout(timer); owner = null; tip.classList.remove("on"); }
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
  addEventListener("scroll", hide, { passive: true, capture: true });
}

// ── not built yet: a control with data-soon="Importing PGN" says so when pressed ──
export function initSoon() {
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.("[data-soon]");
    if (!b) return;
    e.preventDefault();
    toast(b.dataset.soon + " isn't built yet. It's on the way.");
  });
}

// ── keys. Every action has a key, named in its tooltip; ? lists them all.
//    key({ keys: ["t"], label: "Switch theme", group: "Anywhere", run, view: null }): view limits it to one view. ──
const KEYS = [];
let currentView = () => null;
export function key(spec) { KEYS.push(spec); return spec; }

const KEY_NAMES = { " ": "Space", ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Escape: "Esc", Enter: "Enter" };
export function keyName(k) { return KEY_NAMES[k] || (k.length === 1 ? k.toUpperCase() : k); }
// "Settings · 5": a tooltip that names its key
export function withKey(label, k) { return label + " · " + keyName(k); }

// typing in a field, or picking from an open dropdown: the keys are theirs. A closed dropdown, a checkbox (Space
// ticks it, nothing else is typed) and a slider (the arrows, Page Up/Down, Home and End move it) leave the rest to the app.
function typing(t) {
  return t.closest?.("input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea, select, [contenteditable], [aria-haspopup='listbox'][aria-expanded='true']");
}

export function initKeys(viewNow) {
  currentView = viewNow;
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (typing(e.target) || document.querySelector("dialog[open]")) return;  // an open dialog has its own keys (Esc closes it)
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const spec = KEYS.find((s) => s.keys.includes(k) && (!s.view || s.view === currentView()) && (!s.when || s.when()));
    if (!spec) return;
    e.preventDefault();
    spec.run(e);
  });
}

export function showKeys() {
  const groups = new Map();
  for (const s of [{ keys: ["Escape"], label: "Close the top-most thing", group: "Anywhere" }, ...KEYS]) {
    if (s.view && s.view !== currentView()) continue;
    if (!groups.has(s.group)) groups.set(s.group, []);
    groups.get(s.group).push(s);
  }
  const body = el("div", "keys-cols");
  for (const [name, list] of groups) {
    const g = el("section", "keys-grp"), dl = el("dl");
    g.appendChild(el("h3", "label faint", name));
    for (const s of list) {
      const dt = el("dt");
      s.keys.forEach((k) => dt.appendChild(el("kbd", null, keyName(k))));
      dl.append(dt, el("dd", null, s.label));
    }
    g.appendChild(dl);
    body.appendChild(g);
  }
  return dialog({ title: "Keys", body, cls: "keys", closeLabel: "Close" });
}

// ── the app's own dialog (never the browser's). picks: [[label, class, value]] after Cancel; resolves the value
//    picked, else false. With a body and no picks it just shows something, with Close in its head. ──
export function dialog({ title, text, body, picks = [], cls = "", closeLabel }) {
  return new Promise((done) => {
    const d = el("dialog", "ask " + cls);
    let said = false;
    d.setAttribute("aria-label", title);
    const close = button(closeLabel || (picks.length ? "Cancel" : "Close"), () => d.close(), "bk");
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

// ── the shared menu: one list serves every dropdown. It opens under its owner, focus stays on the owner, and
//    ↑ ↓ Enter Esc work as in a <select>. A long list filters as you type. ──
const menuEl = el("div", "menu");
menuEl.id = "menu";
menuEl.setAttribute("role", "listbox");
menuEl.setAttribute("popover", "manual");
let menuFor = null, menuAll = [], menuItems = [], menuAt = -1, menuPick = null, menuQ = "", menuN = 0;

function menuOpen(owner, opts, pick) {  // opts: [{ value, text, note }]
  if (!menuEl.isConnected) document.body.appendChild(menuEl);
  if (menuFor && menuFor !== owner) menuClose();
  if (menuFor !== owner) menuQ = "";
  menuFor = owner; menuAll = opts; menuPick = pick;
  if (!menuEl.matches(":popover-open")) menuEl.showPopover();
  owner.setAttribute("aria-expanded", "true");
  owner.setAttribute("aria-controls", menuEl.id);
  menuRender();
}
const searchable = () => menuAll.length > 7;
function menuRender() {
  const owner = menuFor, q = menuQ.toLowerCase();
  const shown = menuAll.filter((o) => !q || o.text.toLowerCase().includes(q));
  menuEl.replaceChildren();
  if (searchable()) menuEl.appendChild(el("div", "m-q" + (q ? "" : " faint"), q ? menuQ : "Type to search"));
  if (!shown.length) menuEl.appendChild(el("div", "m-none faint", "Nothing matches"));
  menuItems = shown.map((o, i) => {
    const it = el("div", "mi");
    it.appendChild(el("span", null, o.text));
    if (o.note) it.appendChild(el("span", "mi-d", o.note));
    it.id = "mi-" + ++menuN;
    it.setAttribute("role", "option");
    it.setAttribute("aria-selected", String(o.value === owner.value));
    it.addEventListener("pointerdown", (e) => e.preventDefault());  // focus stays on the owner
    it.addEventListener("pointermove", () => menuMove(i));
    it.addEventListener("click", () => { menuClose(); menuPick(o.value); });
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
  menuMove(Math.max(0, shown.findIndex((o) => o.value === owner.value)));
}
function menuMove(i) {
  menuItems[menuAt]?.classList.remove("act");
  menuAt = i;
  const it = menuItems[i];
  if (!it) return;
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
  if ((k === "ArrowDown" || k === "ArrowUp") && n) { e.preventDefault(); menuMove((menuAt + (k === "ArrowDown" ? 1 : n - 1)) % n); return true; }
  if ((k === "Enter" || k === " ") && menuItems[menuAt]) { e.preventDefault(); menuItems[menuAt].click(); return true; }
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
  b.setAttribute("aria-haspopup", "listbox");
  b.setAttribute("aria-expanded", "false");
  b.addEventListener("click", () => (menuFor === b ? menuClose() : menuOpen(b, opts, pick)));
  b.addEventListener("keydown", (e) => {
    if (menuKey(e, b)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); menuOpen(b, opts, pick); }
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
    if (v === cur) return;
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
