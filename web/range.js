// A range: two thumbs over one hairline track, the span between them inked, with optional typed fields (or typed
// fields alone on a phone). It keeps native <input type="range"> thumbs, so the arrows, Home/End and Space work and
// screen readers hear a real slider; the app's own keys still run beside it (ui.js leaves range inputs to the app).
//
// rangeSlider({ kind, min, max, step, stops, lo, hi, label, typed, openEnds }) → an element with .value ({ lo, hi }),
// .set(lo, hi) and .setDomain(min, max), firing "input" while a thumb moves and "change" once per user commit (a
// thumb's release or a key step, a typed field's commit that changed something). kind: "rating" (whole numbers) or
// "date" (values are full days, 2025-03-01, and the typed fields take 2025 / 2025-03 / 2025-03-14; see below for what
// a thumb's place is). stops: allowed values the thumbs snap to, spaced evenly along the track whatever their values
// (Lichess's rating bands: 0, 1000 … 2500); min, max and step are then ignored. openEnds: a thumb at its domain's end
// means no limit (null, and an empty typed field). format(v): how a value is said in the words under the track
// (default: as it is).
//
// The domain (min … max) is what the data spans, not what is chosen: only .setDomain changes it, never a thumb or a
// typed value, and a value outside it is kept as it is (its thumb waits at the end). A date slider says its domain's
// first and last month (or day, see below) from the first render: in the typed fields' placeholders while an end is
// open, and under the track's ends where a limit is set. A date slider made without a domain (min and max null) is
// pending until .setDomain gives it one: the thumbs are disabled and no dates or scale are shown, rather than a wrong
// span. Only a thumb's move changes the value of the thumb moved (and of the other, when it's pushed along); a typed
// day stays as typed.
//
// A date's domain is given as a month (a number, year * 12 + month 0-11, as nowMonth() is; or "2025-03") or as a day
// ("2025-03-14", or dayISO(n) of a day number). A month as the first end is its first day; as the last end, its last
// day, or today where it is this month. So a domain made of months spans whole months, one with a day is exact.
//
// The domain's span chooses a scale along the track, and with it what a thumb's place is:
//   over 3 years     years   a tick at each 1 January, labelled with the year (every 2nd, 5th, 10th … when they'd crowd)
//   3 months – 3 yrs months  a small tick at each month start, labelled with the month's short name (every 2nd, 3rd,
//                            6th … when they'd crowd); each January a larger tick labelled with the year
//   under 3 months   days    a small tick a day, a medium one on Mondays (labelled with the day of the month, every 2nd
//                            or 4th when they'd crowd), a large one on each 1st, labelled "1 Dec"
// Years and months are one unit for the thumbs: a place is a month, and a thumb at a month means its first day for
// lo and its last for hi. Days are the other: a place is a day, and a thumb at a day means that day for both (so a
// short domain has a handful of places to move over, not two or three). The unit and the scale are chosen again by
// .setDomain, and a value keeps its own day through the change. The labels give way to the end labels (shown where a
// field isn't saying the end already) and to each other; markers don't take clicks and are hidden from screen readers
// (the thumbs' aria-valuetext says the day, "14 Dec 2026", or the month). The scale's height is reserved from the
// start, and it goes with the track where the track does (.narrow, a phone).
import { el } from "./ui.js";
import { t } from "./i18n/i18n.js";
import { MONTHS, typedDate } from "./words.js";

const MIN_TRACK = 10;  // rem: a shorter track becomes the typed fields alone
const DAY = 86400000;
const pad = (n) => String(n).padStart(2, "0");
// days are numbers since 1970-01-01 (as Progress's span is), months year * 12 + 0-11; all in UTC, so no zone shifts one
const dayOf = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / DAY);  // (m is 1-12)
export const dayISO = (n) => { const d = new Date(n * DAY); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
const dayOfISO = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? "")); return m ? dayOf(+m[1], +m[2], +m[3]) : null; };
const monthStartDay = (mi) => dayOf(Math.floor(mi / 12), (mi % 12) + 1, 1);
const monthOfISO = (v) => {
  const m = /^(\d{4})(?:[-./](\d{1,2}))?/.exec(String(v ?? "").trim());
  return m ? +m[1] * 12 + (+(m[2] || 1) - 1) : null;
};
const monthText = (mi) => t("app.date.my", { month: MONTHS[((mi % 12) + 12) % 12], y: Math.floor(mi / 12) });
const dayText = (n) => { const d = new Date(n * DAY); return t("app.date.dmy", { d: d.getUTCDate(), month: MONTHS[d.getUTCMonth()], y: d.getUTCFullYear() }); };
const firstISO = (mi) => dayISO(monthStartDay(mi));
const lastISO = (mi) => dayISO(monthStartDay(mi + 1) - 1);
export const nowMonth = () => { const d = new Date(); return d.getFullYear() * 12 + d.getMonth(); };
export const nowDay = () => { const d = new Date(); return dayOf(d.getFullYear(), d.getMonth() + 1, d.getDate()); };  // (today where the user is)
export const monthOfDay = (day) => { const d = new Date(day * 86400000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
// a day's date n months later (the same day of the month, or the month's last)
const addMonths = (day, n) => {
  const d = new Date(day * DAY), mi = d.getUTCFullYear() * 12 + d.getUTCMonth() + n;
  return Math.min(monthStartDay(mi) + d.getUTCDate() - 1, monthStartDay(mi + 1) - 1);
};
// the scale for a domain from day a to day b: under 3 months days, over 3 years years, between them months
const scaleFor = (a, b) => (b + 1 < addMonths(a, 3) ? "day" : b + 1 > addMonths(a, 36) ? "year" : "month");
// how the labels thin out as they'd crowd: each stride keeps the labels whose number (year, month 0-11, Monday's week) divides by it
const STRIDES = { year: [1, 2, 5, 10, 20, 50, 100], month: [1, 2, 3, 4, 6, 12], day: [1, 2, 4] };

export function rangeSlider({
  kind = "rating", min = 0, max = 100, step = 1, stops = null, lo = null, hi = null, label = "",
  typed = false, openEnds = false, format = null,
} = {}) {
  const isDate = kind === "date";
  const root = el("div", "rng" + (typed ? " has-typed" : ""));
  root.dataset.kind = kind;

  // the domain: numbers for a rating; for a date its first and last day (dMin, dMax) and, from them, the scale, the
  // unit of a thumb's place (a month or a day) and the domain in that unit. Not known yet: pending
  let dMin = null, dMax = null, scale = "", unit = "month", known = true;
  let domMin = isDate ? nowMonth() : Number(min), domMax = isDate ? domMin : Number(max);
  if (domMax < domMin) domMax = domMin;
  // a date's end as a day: a number or "2025-03" is a month (first day, or last day / today), "2025-03-14" is a day
  const dayBound = (v, end) => {
    if (v == null || v === "") return null;
    let m = v;
    if (typeof v !== "number") {
      const x = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(v).trim());
      if (x) return dayOf(+x[1], +x[2], +x[3]);
      m = monthOfISO(v);
      if (m == null) return null;
    }
    return end ? Math.min(monthStartDay(m + 1) - 1, m === nowMonth() ? nowDay() : Infinity) : monthStartDay(m);
  };
  const shape = () => {
    if (!known) { unit = "month"; scale = ""; domMin = domMax = nowMonth(); }
    else {
      scale = scaleFor(dMin, dMax);
      unit = scale === "day" ? "day" : "month";
      domMin = unit === "day" ? dMin : monthOfDay(dMin);
      domMax = unit === "day" ? dMax : monthOfDay(dMax);
    }
    root.dataset.scale = scale; root.dataset.unit = unit;
  };
  const giveDays = (a, b) => {
    if (a != null) dMin = a;
    if (b != null) dMax = b;
    if (dMin != null && dMax != null) { known = true; dMax = Math.max(dMin, dMax); } else known = false;
  };
  if (isDate) { giveDays(dayBound(min, false), dayBound(max, true)); shape(); }
  // stops: the thumbs move over the stops' places (0 … n-1), and a place's value is its stop
  const S = !isDate && stops && stops.length ? [...stops].sort((a, b) => a - b) : null;
  if (S) { domMin = 0; domMax = S.length - 1; }
  const nearest = (n) => S.reduce((b, s, i) => (Math.abs(s - n) < Math.abs(S[b] - n) ? i : b), 0);

  let pLo = domMin, pHi = domMax;   // the thumbs' places (a value, a month index or a day number)
  const nul = (v) => (v === "" || v === undefined ? null : v);
  let vLo = nul(lo), vHi = nul(hi);  // the values handed out (null: no limit)
  let tLo = null, tHi = null;       // the typed fields
  let held = "";                    // the thumb that has focus ("lo", "hi" or none), the one kept on top

  const clamp = (p) => Math.max(domMin, Math.min(domMax, p));
  const frac = (p) => (domMax === domMin ? 0 : (p - domMin) / (domMax - domMin));
  const snap = (p) => clamp(S ? Math.round(p) : p);
  // a date value's day (its own: a typed 2025-03-14 stays that day), and the place of a day
  const dayOfValue = (v, side) => dayOfISO(typedDate(v, side === "hi"));
  const dayPlace = (d) => clamp(unit === "day" ? d : monthOfDay(d));
  // a thumb's value: at its domain's end with openEnds, "no limit"
  const posVal = (p, side) => {
    if (openEnds && ((side === "lo" && p <= domMin) || (side === "hi" && p >= domMax))) return null;
    if (isDate) return unit === "day" ? dayISO(p) : side === "lo" ? firstISO(p) : lastISO(p);
    return S ? S[p] : p;
  };
  const valPos = (v, side) => {
    const end = side === "lo" ? domMin : domMax;
    if (v === null || v === undefined || v === "") return end;
    if (isDate) { const d = dayOfValue(v, side); return d == null ? end : dayPlace(d); }
    const n = Number(v);
    if (!isFinite(n)) return end;
    return S ? nearest(n) : clamp(n);
  };
  const valText = (v, p, side) => {
    if (isDate) {
      const d = v == null ? null : dayOfValue(v, side);
      return unit === "day" ? dayText(d ?? p) : monthText(d != null ? monthOfDay(d) : p);
    }
    const x = v == null ? (S ? S[p] : p) : v;
    return format ? format(x) : String(x);
  };
  // the domain's end as words: its first or last day (a short domain) or month
  const endText = (side) => (unit === "day" ? dayText(side === "lo" ? dMin : dMax) : monthText(side === "lo" ? domMin : domMax));

  // the order of two values, as strings or numbers that compare: a full day for dates (a start's or an end's)
  const key = (v, side) => (v == null ? null : isDate ? typedDate(v, side === "hi") : Number(v));
  const inverted = () => {
    const a = key(vLo, "lo"), b = key(vHi, "hi");
    return a != null && b != null && a > b;
  };
  // the thumb or field of `side` was just set, and the other must not be left on the wrong side of it: it moves to
  // the same place (the month's own end for its side, else the value just set)
  const push = (side) => {
    if (!inverted()) return;
    if (side === "lo") { pHi = Math.max(pHi, pLo); vHi = posVal(pHi, "hi"); if (inverted()) vHi = vLo; }
    else { pLo = Math.min(pLo, pHi); vLo = posVal(pLo, "lo"); if (inverted()) vLo = vHi; }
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
  const marks = isDate ? el("div", "rng-marks") : null;  // a date's scale: its ticks (the labels are under the track)
  if (marks) { marks.setAttribute("aria-hidden", "true"); track.appendChild(marks); }
  const mk = (side) => {
    const s = el("input");
    s.type = "range";
    s.className = side === "lo" ? "rng-lo" : "rng-hi";
    s.min = String(domMin); s.max = String(domMax); s.step = String(isDate || S ? 1 : step);
    s.setAttribute("aria-label", label ? `${label} · ${t(side === "lo" ? "library.from" : "library.to")}` : t(side === "lo" ? "library.from" : "library.to"));
    // the inputs' own input and change events bubble: they're stopped here, and the slider's own (draw) are the ones heard
    s.addEventListener("input", (e) => {
      e.stopPropagation();
      // the moved thumb gets its value from its place; the other keeps its own, unless this one pushes it along
      const p = snap(Number(s.value));
      if (side === "lo") { pLo = p; vLo = posVal(p, "lo"); if (pLo > pHi) { pHi = pLo; vHi = posVal(pHi, "hi"); } else push("lo"); }
      else { pHi = p; vHi = posVal(p, "hi"); if (pHi < pLo) { pLo = pHi; vLo = posVal(pLo, "lo"); } else push("hi"); }
      draw("input");
    });
    s.addEventListener("change", (e) => { e.stopPropagation(); draw("change"); });
    s.addEventListener("focus", () => { held = side; syncZ(); });
    s.addEventListener("blur", () => { held = ""; syncZ(); });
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
    f.inputMode = "numeric";
    f.placeholder = isDate ? t("library.datePlaceholder") : "";
    f.setAttribute("aria-label", label ? `${label} · ${t(side === "lo" ? "library.from" : "library.to")}` : t(side === "lo" ? "library.from" : "library.to"));
    f.addEventListener("input", (e) => e.stopPropagation());  // (typing isn't a change of the value until it's committed)
    f.addEventListener("change", (e) => { e.stopPropagation(); commit(side); });
    f.addEventListener("keydown", (e) => {
      if (e.key === "Enter") f.blur();
      if (e.key === "Escape") { draw(); f.blur(); }
    });
    fields.appendChild(f);
    if (side === "lo") fields.appendChild(el("span", "faint", "–"));
    return f;
  };
  tLo = mkField("lo"); tHi = mkField("hi");
  // a date's scale under the track: the domain's two ends (an end whose field is open says it in the field's
  // placeholder instead) and the labels of the ticks, placed by fitScale
  const scaleRow = isDate ? el("div", "rng-scale") : null;
  const endLo = scaleRow && el("span", "rng-end num"), endHi = scaleRow && el("span", "rng-end num");
  let labels = [];   // the labels: { el, p, n, always }, left to right
  let endKey = "";   // which ends are shown (the labels give way to them)
  if (scaleRow) { scaleRow.setAttribute("aria-hidden", "true"); scaleRow.append(endLo, endHi); }
  root.append(...[track, scaleRow, read, fields].filter(Boolean));

  // the ticks and the candidate labels for the scale, drawn again when the domain changes (never a tick per day but
  // in the days' scale: under 3 months, about 90)
  function buildScale() {
    marks.replaceChildren();
    labels.forEach((l) => l.el.remove());
    labels = [];
    if (!known) return;
    const tick = (p, cls) => { const i = el("i", cls); i.style.setProperty("--f", frac(p).toFixed(4)); marks.appendChild(i); };
    const word = (p, text, o) => { const s = el("span", "rng-lab" + (o.major ? " maj" : ""), text); s.hidden = true; scaleRow.appendChild(s); labels.push({ el: s, p, ...o }); };
    if (scale === "year") {
      const y0 = Math.ceil(domMin / 12), y1 = Math.floor(domMax / 12), every = y1 - y0 > 120 ? 10 : 1;
      for (let y = y0; y <= y1; y++) if (y % every === 0) { tick(y * 12, "maj"); word(y * 12, String(y), { n: y, major: true }); }
    } else if (scale === "month") {
      for (let m = domMin; m <= domMax; m++) {
        const mo = m % 12;
        if (mo === 0) { tick(m, "maj"); word(m, String(m / 12), { n: 0, major: true }); }
        else { tick(m, "min"); word(m, MONTHS[mo], { n: mo }); }
      }
    } else {
      for (let d = domMin; d <= domMax; d++) {
        const dt = new Date(d * DAY), dom = dt.getUTCDate();
        if (dom === 1) { tick(d, "maj"); word(d, t("app.date.dm", { d: 1, month: MONTHS[dt.getUTCMonth()] }), { major: true, always: true }); }
        else if ((d + 3) % 7 === 0) { tick(d, "mid"); word(d, String(dom), { n: Math.floor((d + 3) / 7) }); }  // (1970-01-01 was a Thursday)
        else tick(d, "min");
      }
    }
  }
  // which labels show: those that fit. Measured as laid out (the track's width, the label's own text), so a narrow
  // column labels fewer; a stride (every 2nd year, every 3rd month …) is the first that leaves them room, and the
  // always-labelled (a month's 1st) and the shown ends win over the rest.
  function fitScale() {
    if (!isDate || !known) return;
    const W = scaleRow.clientWidth;
    if (!W) return;  // hidden (.narrow, a phone): keep what it was
    const cs = getComputedStyle(root);
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const thumb = (parseFloat(cs.getPropertyValue("--thumb")) || 1.125) * rem, gap = 0.5 * rem;
    for (const l of labels) l.el.hidden = false;
    for (const l of labels) {
      l.w = l.el.offsetWidth;
      const left = Math.max(0, Math.min(W - l.w, thumb / 2 + (W - thumb) * frac(l.p) - l.w / 2));
      l.box = [left, left + l.w];
    }
    const ends = [endLo, endHi].filter((e) => e.style.visibility !== "hidden").map((e) => [e.offsetLeft, e.offsetLeft + e.offsetWidth]);
    const clash = (a, b) => a[0] < b[1] + gap && b[0] < a[1] + gap;
    const clear = (l) => !ends.some((e) => clash(l.box, e));
    const fits = (set) => set.every((l, i) => !i || !clash(set[i - 1].box, l.box));
    let shown = null;
    for (const s of STRIDES[scale]) {
      let set = labels.filter((l) => (l.always || l.n % s === 0) && clear(l));
      set = set.filter((l) => l.always || !set.some((o) => o.always && clash(l.box, o.box)));
      if (fits(set)) { shown = set; break; }
    }
    if (!shown) {  // too narrow for any stride: whatever fits, the always-labelled first
      shown = [];
      for (const l of [...labels.filter((l) => l.always), ...labels.filter((l) => !l.always)]) {
        if (clear(l) && !shown.some((o) => clash(l.box, o.box))) shown.push(l);
      }
    }
    for (const l of labels) {
      l.el.hidden = !shown.includes(l);
      if (!l.el.hidden) l.el.style.left = `${l.box[0].toFixed(1)}px`;
    }
  }

  function syncZ() {
    // where the thumbs overlap, the one you grab is the one that can move: the lo thumb at the high end, else hi
    const high = held ? held === "lo" : pLo - domMin > (domMax - domMin) / 2;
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
    // an open end says where the domain ends: its first and last day or month (a date), or its lowest and highest value
    tLo.placeholder = !isDate ? String(S ? S[domMin] : domMin) : known ? endText("lo") : t("library.datePlaceholder");
    tHi.placeholder = !isDate ? String(S ? S[domMax] : domMax) : known ? endText("hi") : t("library.datePlaceholder");
    root.classList.toggle("pending", !known);
    sLo.disabled = sHi.disabled = !known;
    if (scaleRow) {
      endLo.textContent = known ? endText("lo") : "";
      endHi.textContent = known ? endText("hi") : "";
      // with typed fields, an open end already says it in its field
      const showLo = known && !(typed && vLo == null), showHi = known && !(typed && vHi == null);
      endLo.style.visibility = showLo ? "" : "hidden";
      endHi.style.visibility = showHi ? "" : "hidden";
      const k = `${+showLo}${+showHi}${endLo.textContent}|${endHi.textContent}`;
      if (k !== endKey) { endKey = k; fitScale(); }  // (the labels give way to a shown end)
    }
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
      p = dayPlace(dayOfISO(v));
    } else {
      const n = Number(raw);
      if (!isFinite(n)) { draw(); return; }
      p = S ? nearest(n) : clamp(Math.round(n));
      v = S ? S[p] : p;
    }
    const was = [vLo, vHi].join("|");
    if (side === "lo") { pLo = p; vLo = v; if (pLo > pHi) { pHi = pLo; vHi = posVal(pHi, "hi"); } push("lo"); }
    else { pHi = p; vHi = v; if (pHi < pLo) { pLo = pHi; vLo = posVal(pLo, "lo"); } push("hi"); }
    draw([vLo, vHi].join("|") === was ? undefined : "change");  // (nothing changed: nothing to tell)
  }

  // the thumbs go where the values are (a value past the domain's end waits at the end, and stays what it is); a
  // pair the wrong way round is swapped
  function place() {
    if (inverted()) [vLo, vHi] = [vHi, vLo];
    pLo = clamp(valPos(vLo, "lo"));
    pHi = clamp(valPos(vHi, "hi"));
  }
  if (isDate) buildScale();
  place();
  draw();

  // Too short a track can't be handled (a thumb's step would be a pixel or two): below MIN_TRACK it gives way to the
  // typed fields alone, as on a phone, wherever it is laid out (.narrow). Measured as it's laid out, so a slider in a
  // tight column or a narrow window changes over by itself; the observer lets go once the slider leaves the page.
  // The scale's labels are fitted to the track's width here too.
  const ro = new ResizeObserver(() => {
    if (!root.isConnected) { ro.disconnect(); return; }
    const w = root.clientWidth;
    if (!w) return;  // hidden: keep what it was
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const gap = 0.75 * rem;
    const fieldsW = typed ? tLo.offsetWidth + tHi.offsetWidth + 2 * gap : 0;
    root.classList.toggle("narrow", w - fieldsW < MIN_TRACK * rem);
    fitScale();
  });
  ro.observe(root);
  if (scaleRow) ro.observe(scaleRow);  // (the track's width also changes with the typed fields' widths)
  if (isDate) document.fonts?.ready.then(fitScale);  // (the labels' widths change once the font is in)

  Object.defineProperty(root, "value", { get: () => ({ lo: vLo, hi: vHi }) });
  root.set = (lo, hi) => { vLo = nul(lo); vHi = nul(hi); place(); draw(); };
  root.setDomain = (min, max) => {
    if (S) return;  // the stops are the domain
    if (isDate) {
      giveDays(dayBound(min, false), dayBound(max, true));
      shape();
      buildScale();
    } else {
      const a = Number(min), b = Number(max);
      if (min != null && isFinite(a)) domMin = a;
      if (max != null && isFinite(b)) domMax = Math.max(domMin, b);
    }
    sLo.min = sHi.min = String(domMin); sLo.max = sHi.max = String(domMax);
    place();
    draw();
    fitScale();
  };
  return root;
}
