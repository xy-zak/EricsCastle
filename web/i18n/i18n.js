// The app's words in the user's language. Every word the UI shows comes from here:
//
//   t("app.tab.library")                  → "Library": text, for textContent, el(), toasts, aria-label, data-tip
//   t("library.games", { n: 3 })          → "3 games": {n} also picks the .one / .other key (Intl.PluralRules)
//   th("app.guide.lede", { path })        → HTML, for innerHTML templates: the catalog's own tags (<b>, <kbd>,
//                                           <code>) stay, and every value is escaped
//   num(1234.5, 1) · LANG
//
// The words are in i18n/<language>/<file>.js, one folder per language (docs/TRANSLATING.md). The server writes the
// language into <html lang> from the settings, so the page knows it before any module runs. English is the
// source: a word another language doesn't have yet is said in English. A change of language reloads the page, so a
// module may look its words up as it loads (a key's label, a list of choices).
//
// The server's sentences (errors, the engine's status) come already in the user's language: its words are in
// server.js, which only the server reads.

// the catalog files the browser loads, in each language's folder (the tests check every folder has them)
export const FILES = ["app", "board", "library", "analyse", "study", "play", "sync", "progress"];
const SOURCE = "en";

async function load(code) {
  const mods = await Promise.all(FILES.map((f) => import(`./${code}/${f}.js`)));
  return Object.assign({}, ...mods.map((m) => m.default));
}

const asked = document.documentElement.lang || SOURCE;
const english = await load(SOURCE);
let words = english, lang = SOURCE;
if (asked !== SOURCE) {
  try {
    words = { ...english, ...(await load(asked)) };
    lang = asked;
  } catch (err) {
    console.error(`The ${asked} words couldn't be loaded, so the app is in English.`, err);
  }
}
for (const k in words) if (words[k] === "") words[k] = english[k];  // an entry left empty isn't translated yet

// the language the app is in: "en", "de"…
export const LANG = lang;
const plural = new Intl.PluralRules(LANG);

const told = new Set();
function lookup(key, args) {
  let s = words[key];
  if (s === undefined && args && typeof args.n === "number") s = words[`${key}.${plural.select(args.n)}`] ?? words[`${key}.other`];
  if (s === undefined) {
    if (!told.has(key)) { told.add(key); console.error(`No words for "${key}".`); }
    return key;
  }
  return s;
}

const fill = (s, args, f) => (args ? s.replace(/\{(\w+)\}/g, (h, k) => (k in args ? f(args[k]) : h)) : s);
const escape = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// t(key, args): the words for key, with {name} filled from args (as text)
export function t(key, args) {
  return fill(lookup(key, args), args, (v) => String(v ?? ""));
}

// th(key, args): t() as HTML. The catalog's text is ours, so its tags stay; values are escaped, unless given as
// { html: "…" } (markup the caller built and escaped itself).
export function th(key, args) {
  return fill(lookup(key, args), args, (v) => (v && typeof v === "object" && "html" in v ? v.html : escape(v)));
}

// has(key): whether there are words for key (for keys made from data, such as a termination)
export const has = (key) => key in words;

// num(n, digits): a number as this language writes it ("1,234.5" · "1.234,5"); digits fixes the decimals
const nf = new Map();
export function num(n, digits) {
  const k = digits ?? -1;
  if (!nf.has(k)) nf.set(k, new Intl.NumberFormat(LANG, digits == null ? {} : { minimumFractionDigits: digits, maximumFractionDigits: digits }));
  return nf.get(k).format(n);
}
