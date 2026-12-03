// The app's one state object, and the app{} hooks views use to ask the entry module (app.js) for something
// without importing it, so there are no import cycles.

export const S = {
  info: null, // { version, data, os, arch } from /api/info
  settings: null, // { theme, motion, coords, legalDots, autoQueen } from /api/settings
  view: null, // the view shown: "library", "play", "analyse", "guide", "settings" or "editor"
};

// the settings' choices, as dropdown options
export const THEMES = [
  { value: "system", text: "System", note: "follows the computer" },
  { value: "light", text: "Light" },
  { value: "dark", text: "Dark" },
];
export const MOTIONS = [
  { value: "expressive", text: "Expressive", note: "springs and flourishes" },
  { value: "calm", text: "Calm", note: "smooth, no overshoot" },
  { value: "off", text: "Off", note: "nothing moves" },
];

// filled in by app.js: go(view, ...args), setArgs(args, { replace }), setSettings(patch), cycle(name), revealData(),
// find(). A changed setting also fires a "settings" event on document, for views that draw with it (the board).
export const app = {};
