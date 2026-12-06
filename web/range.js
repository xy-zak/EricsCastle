// A range: two thumbs over one hairline track, the span between them inked, with optional typed fields (or typed
// fields alone on a phone). It keeps native <input type="range"> thumbs, so the arrows, Home/End and Space work and
// screen readers hear a real slider; the app's own keys still run beside it (ui.js leaves range inputs to the app).
//
// rangeSlider({ kind, min, max, step, stops, lo, hi, label, typed, openEnds }) → an element with .value ({ lo, hi }),
// .set(lo, hi) and .setDomain(min, max), firing "input" while a thumb moves and "change" on release or a typed commit.
// kind: "rating" (whole numbers) or "date" (whole months: a thumb at a month means its first day for lo, its last for
// hi; values are the strings the app's date fields take: 2025 / 2025-03 / 2025-03-14). stops: allowed values the
// thumbs snap to, spaced evenly along the track whatever their values (Lichess's rating bands: 0, 1000 … 2500);
// min, max and step are then ignored. openEnds: a thumb at its domain's end means no limit (null, and an empty typed
// field). format(v): how a value is said in the words under the track (default: as it is).
import { el } from "./ui.js";
import { t } from "./i18n/i18n.js";
import { MONTHS, typedDate } from "./words.js";

const MIN_TRACK = 10;  // rem: a shorter track becomes the typed fields alone
const pad = (n) => String(n).padStart(2, "0");
const monthOfISO = (v) => {
  const m = /^(\d{4})(?:[-./](\d{1,2}))?/.exec(String(v ?? "").trim());
  return m ? +m[1] * 12 + (+(m[2] || 1) - 1) : null;
};
const monthText = (mi) => t("app.date.my", { month: MONTHS[((mi % 12) + 12) % 12], y: Math.floor(mi / 12) });
const firstISO = (mi) => `${Math.floor(mi / 12)}-${pad((mi % 12) + 1)}-01`;
const lastISO = (mi) => {
  const y = Math.floor(mi / 12), m = (mi % 12) + 1, d = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${pad(m)}-${pad(d)}`;
};
export const nowMonth = () => { const d = new Date(); return d.getFullYear() * 12 + d.getMonth(); };
export const monthOfDay = (day) => { const d = new Date(day * 86400000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };

export function rangeSlider({
  kind = "rating", min = 0, max = 100, step = 1, stops = null, lo = null, hi = null, label = "",
  typed = false, openEnds = false, format = null,
} = {}) {
  const isDate = kind === "date";
  const root = el("div", "rng" + (typed ? " has-typed" : ""));
  root.dataset.kind = kind;

  const norm = (v) => (isDate ? (typeof v === "number" ? v : monthOfISO(v)) : Number(v));
  let domMin = norm(min), domMax = norm(max);
  if (domMin == null) domMin = isDate ? nowMonth() : 0;
  if (domMax == null || domMax < domMin) domMax = domMin;
  // stops: the thumbs move over the stops' places (0 … n-1), and a place's value is its stop
  const S = !isDate && stops && stops.length ? [...stops].sort((a, b) => a - b) : null;
  if (S) { domMin = 0; domMax = S.length - 1; }
  const nearest = (n) => S.reduce((b, s, i) => (Math.abs(s - n) < Math.abs(S[b] - n) ? i : b), 0);

  let pLo = domMin, pHi = domMax;   // the thumbs' positions (a value, or a month index)
  let vLo = lo ?? null, vHi = hi ?? null;  // the values handed out (null: no limit), from the options at first
  let tLo = null, tHi = null;       // the typed fields

  const clamp = (p) => Math.max(domMin, Math.min(domMax, p));
  const frac = (p) => (domMax === domMin ? 0 : (p - domMin) / (domMax - domMin));
  const snap = (p) => clamp(S ? Math.round(p) : p);
  // a thumb's value: at its domain's end with openEnds, "no limit"
  const posVal = (p, side) => {
    if (openEnds && ((side === "lo" && p <= domMin) || (side === "hi" && p >= domMax))) return null;
    return isDate ? (side === "lo" ? firstISO(p) : lastISO(p)) : S ? S[p] : p;
  };
  const valPos = (v, side) => {
    if (v === null || v === undefined || v === "") return side === "lo" ? domMin : domMax;
    if (isDate) { const m = monthOfISO(v); return clamp(m == null ? (side === "lo" ? domMin : domMax) : m); }
    const n = Number(v);
    if (!isFinite(n)) return side === "lo" ? domMin : domMax;
    return S ? nearest(n) : clamp(n);
  };
  const valText = (v, p, side) => {
    if (isDate) return monthText(v == null ? p : (monthOfISO(v) ?? p));
    const x = v == null ? (S ? S[p] : p) : v;
    return format ? format(x) : String(x);
  };

  // ── the parts: the track with its rail, fill and ticks, the two thumbs, the words, and the typed fields ──
  const track = el("div", "rng-track");
  const rail = el("div", "rng-rail");
  rail.appendChild(el("i", "rng-fill"));
  track.appendChild(rail);
  const ticks = S ? el("div", "rng-ticks") : null;
  const drawTicks = () => {
    ticks.replaceChildren();
    S.forEach((_, n) => {
      const i = el("i");
      i.style.setProperty("--f", frac(n).toFixed(4));
      ticks.appendChild(i);
    });
  };
  if (ticks) { drawTicks(); track.appendChild(ticks); }
  const mk = (side) => {
    const s = el("input");
    s.type = "range";
    s.className = side === "lo" ? "rng-lo" : "rng-hi";
    s.min = String(domMin); s.max = String(domMax); s.step = String(isDate || S ? 1 : step);
    s.setAttribute("aria-label", label ? `${label} · ${t(side === "lo" ? "library.from" : "library.to")}` : t(side === "lo" ? "library.from" : "library.to"));
    s.addEventListener("input", () => {
      const p = snap(Number(s.value));
      if (side === "lo") { pLo = p; if (pLo > pHi) pHi = pLo; }
      else { pHi = p; if (pHi < pLo) pLo = pHi; }
      vLo = posVal(pLo, "lo"); vHi = posVal(pHi, "hi");
      draw("input");
    });
    s.addEventListener("change", () => draw("change"));
    s.addEventListener("focus", () => { s.style.zIndex = "5"; });
    s.addEventListener("blur", () => syncZ());
    track.appendChild(s);
    return s;
  };
  const sLo = mk("lo"), sHi = mk("hi");
  const read = el("p", "rng-read");
  const fields = el("div", "rng-typed");
  const mkField = (side) => {
    const f = el("input", "field num");
    f.type = "text";
    f.autocomplete = "off";
    f.inputMode = isDate ? "numeric" : "numeric";
    f.placeholder = isDate ? t("library.datePlaceholder") : "";
    f.setAttribute("aria-label", label ? `${label} · ${t(side === "lo" ? "library.from" : "library.to")}` : t(side === "lo" ? "library.from" : "library.to"));
    f.addEventListener("change", () => commit(side));
    f.addEventListener("keydown", (e) => {
      if (e.key === "Enter") f.blur();
      if (e.key === "Escape") { draw(); f.blur(); }
    });
    fields.appendChild(f);
    if (side === "lo") fields.appendChild(el("span", "faint", "–"));
    return f;
  };
  tLo = mkField("lo"); tHi = mkField("hi");
  root.append(track, read, fields);

  function syncZ() {
    // where the thumbs overlap, the one you grab is the one that can move: the lo thumb at the high end, else hi
    const high = pLo - domMin > (domMax - domMin) / 2;
    sLo.style.zIndex = high ? "5" : "3";
    sHi.style.zIndex = high ? "3" : "5";
  }
  function draw(event) {
    root.style.setProperty("--lo", frac(pLo).toFixed(4));
    root.style.setProperty("--hi", frac(pHi).toFixed(4));
    sLo.value = String(pLo); sHi.value = String(pHi);
    sLo.setAttribute("aria-valuetext", valText(vLo, pLo, "lo"));
    sHi.setAttribute("aria-valuetext", valText(vHi, pHi, "hi"));
    tLo.value = vLo == null ? "" : String(vLo);
    tHi.value = vHi == null ? "" : String(vHi);
    tLo.placeholder = isDate ? t("library.datePlaceholder") : String(S ? S[domMin] : domMin);
    tHi.placeholder = isDate ? t("library.datePlaceholder") : String(S ? S[domMax] : domMax);
    read.textContent = `${valText(vLo, pLo, "lo")} – ${valText(vHi, pHi, "hi")}`;
    syncZ();
    if (event) root.dispatchEvent(new Event(event, { bubbles: true }));
  }
  function commit(side) {
    const f = side === "lo" ? tLo : tHi;
    const raw = f.value.trim();
    let v = null, p;
    if (!raw) {
      p = side === "lo" ? domMin : domMax;
    } else if (isDate) {
      v = typedDate(raw, side === "hi");
      if (v === null) { draw(); return; }  // not a date: put back what it was
      p = clamp(monthOfISO(v) ?? (side === "lo" ? domMin : domMax));
    } else {
      const n = Number(raw);
      if (!isFinite(n)) { draw(); return; }
      p = S ? nearest(n) : clamp(Math.round(n));
      v = S ? S[p] : p;
    }
    if (side === "lo") { pLo = p; vLo = v; if (pLo > pHi) { pHi = pLo; vHi = posVal(pHi, "hi"); } }
    else { pHi = p; vHi = v; if (pHi < pLo) { pLo = pHi; vLo = posVal(pLo, "lo"); } }
    draw("change");
  }

  function place() {
    pLo = clamp(valPos(vLo, "lo"));
    pHi = clamp(valPos(vHi, "hi"));
    if (pLo > pHi) { [pLo, pHi] = [pHi, pLo]; [vLo, vHi] = [vHi, vLo]; }
  }
  place();
  draw();

  // Too short a track can't be handled (a thumb's step would be a pixel or two): below MIN_TRACK it gives way to the
  // typed fields alone, as on a phone, wherever it is laid out (.narrow). Measured as it's laid out, so a slider in a
  // tight column or a narrow window changes over by itself; the observer lets go once the slider leaves the page.
  const ro = new ResizeObserver(() => {
    if (!root.isConnected) { ro.disconnect(); return; }
    const w = root.clientWidth;
    if (!w) return;  // hidden: keep what it was
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const gap = 0.75 * rem;
    const fieldsW = typed ? tLo.offsetWidth + tHi.offsetWidth + 2 * gap : 0;
    root.classList.toggle("narrow", w - fieldsW < MIN_TRACK * rem);
  });
  ro.observe(root);

  Object.defineProperty(root, "value", { get: () => ({ lo: vLo, hi: vHi }) });
  root.set = (lo, hi) => { vLo = lo ?? null; vHi = hi ?? null; place(); draw(); };
  root.setDomain = (min, max) => {
    if (S) return;  // the stops are the domain
    const a = norm(min), b = norm(max);
    if (a != null) domMin = a;
    if (b != null) domMax = Math.max(domMin, b);
    sLo.min = sHi.min = String(domMin); sLo.max = sHi.max = String(domMax);
    place();
    draw();
  };
  return root;
}
