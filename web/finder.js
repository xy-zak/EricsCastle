// The finder (/): one box under the top bar for every command, and later for games, players and openings too.
// Type to filter; ↑ ↓ pick; Enter runs; Esc closes.
import { el, esc } from "./ui.js";

let dlg = null;

// commands: [{ label, hint, words, run }]: hint is shown on the right (a key or a place); words are extra search terms.
export function openFinder(commands, opener) {
  if (dlg) return;
  dlg = el("dialog", "finder");
  dlg.setAttribute("aria-label", "Search and commands");
  const q = el("input", "field find-q");
  q.type = "search";
  q.placeholder = "Search for a view, a setting or an action";
  q.setAttribute("aria-label", "Search");
  q.setAttribute("autocomplete", "off");
  q.setAttribute("role", "combobox");
  q.setAttribute("aria-expanded", "true");
  q.setAttribute("aria-controls", "find-list");
  const list = el("ul", "find-list");
  list.id = "find-list";
  list.setAttribute("role", "listbox");
  dlg.append(q, list);

  let shown = [], at = 0;
  function render() {
    const words = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const inLabel = (c) => words.every((w) => c.label.toLowerCase().includes(w));
    shown = commands.filter((c) => {
      const hay = (c.label + " " + (c.words || "")).toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    shown.sort((a, b) => inLabel(b) - inLabel(a));  // what you typed in the name first, then by extra search terms (stable)
    at = Math.min(at, Math.max(0, shown.length - 1));
    list.replaceChildren();
    if (!shown.length) list.appendChild(el("li", "find-none faint", "Nothing matches."));
    shown.forEach((c, i) => {
      const li = el("li", "find-i" + (i === at ? " act" : ""));
      li.id = "fi-" + i;
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(i === at));
      li.innerHTML = `<span>${mark(c.label, words)}</span><span class="faint">${esc(c.hint || "")}</span>`;
      li.addEventListener("pointermove", () => move(i));
      li.addEventListener("click", () => run(i));
      list.appendChild(li);
    });
    if (shown.length) q.setAttribute("aria-activedescendant", "fi-" + at);
  }
  function move(i) {
    if (i === at || !shown.length) return;
    list.children[at]?.classList.remove("act");
    list.children[at]?.setAttribute("aria-selected", "false");
    at = i;
    const li = list.children[at];
    li.classList.add("act");
    li.setAttribute("aria-selected", "true");
    li.scrollIntoView({ block: "nearest" });
    q.setAttribute("aria-activedescendant", li.id);
  }
  function run(i) {
    const c = shown[i];
    if (!c) return;
    dlg.close();
    c.run();
  }
  q.addEventListener("input", () => { at = 0; render(); });
  q.addEventListener("keydown", (e) => {
    const n = shown.length;
    if (e.key === "ArrowDown" && n) { e.preventDefault(); move((at + 1) % n); }
    else if (e.key === "ArrowUp" && n) { e.preventDefault(); move((at + n - 1) % n); }
    else if (e.key === "Enter") { e.preventDefault(); run(at); }
  });
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener("close", () => {
    const d = dlg;
    dlg = null;
    opener?.setAttribute("aria-expanded", "false");
    setTimeout(() => d.remove(), 300);
  });
  document.body.appendChild(dlg);
  opener?.setAttribute("aria-expanded", "true");
  render();
  dlg.showModal();
  q.focus();
}

// the label, with the typed words in bold
function mark(label, words) {
  const on = new Array(label.length).fill(false), low = label.toLowerCase();
  for (const w of words) {
    const i = low.indexOf(w);
    if (i >= 0) on.fill(true, i, i + w.length);
  }
  let out = "", open = false;
  for (let i = 0; i < label.length; i++) {
    if (on[i] !== open) { out += on[i] ? "<mark>" : "</mark>"; open = on[i]; }
    out += esc(label[i]);
  }
  return out + (open ? "</mark>" : "");
}
