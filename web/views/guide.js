// The guide: how Eric's Castle works, at a glance. Top to bottom, each a section under a bar as in Settings: four
// steps to start (each a link to its tab), the tabs as tiles (what each is for, in two or three points, and its key),
// the move labels as they're drawn, three short notes (importing, Lichess and fair play, your data), and the keys
// worth knowing, with every key for every view folded away under them (from the registry, so it can't drift from ?).
import { S, app } from "../state.js";
import { esc, keyList, keyName, showKeys, withKey } from "../ui.js";
import { t, th, has } from "../i18n/i18n.js";
import { LABELS, labelMark } from "../analysis/labels.js";

// the tabs' keys, as app.js gives them (ORDER: explorer 1 … settings 7)
const TAB_KEY = { explorer: "1", library: "2", analyse: "3", play: "4", progress: "5", guide: "6", settings: "7" };
// the steps to start: [catalog key, the views they link to]
const STEPS = [["bring", ["explorer", "library"]], ["review", ["analyse"]], ["play", ["play"]], ["progress", ["progress"]]];
// the tiles: every view but this one, in the tabs' order; the editor (no tab) after Play
const TILES = ["explorer", "library", "analyse", "play", "editor", "progress", "settings"];
const POINTS = 3;  // each tile's points: app.guide.tile.<view>.1 … 3 (one the catalog hasn't got is left out)
const GOOD = ["brilliant", "great", "best", "excellent", "good", "book"], SLIPS = ["inaccuracy", "mistake", "miss", "blunder"];
// the keys worth knowing: [keys, catalog key of what they do]
const ESSENTIAL = [
  [["1", "7"], "app.guide.k.tabs"], [["0"], "app.guide.k.home"], [["/"], "app.guide.k.search"], [["?"], "app.guide.k.all"],
  [["Escape"], "app.guide.k.close"], [["t"], "app.guide.k.theme"], [["m"], "app.guide.k.motion"],
];
const ANALYSE_KEYS = [
  [["ArrowLeft", "ArrowRight"], "app.guide.k.step"], [["f"], "app.guide.k.flip"], [["e"], "app.guide.k.engine"], [["a"], "app.guide.k.analyse"],
];

// a link to a view: its name and key
const go = (v) => `<a class="guide-go" href="#/${v}"${TAB_KEY[v] ? ` data-tip="${esc(withKey(t("app.view." + v), TAB_KEY[v]))}"` : ""}>${th("app.view." + v)} <span aria-hidden="true">→</span></a>`;
const kbds = (keys, range) => keys.map((k) => `<kbd>${esc(keyName(k))}</kbd>`).join(range ? "–" : " ");

// the keys, grouped as the registry groups them: Map(group → [{ keys, label, shift }])
function keyGroups() {
  const groups = new Map();
  for (const s of keyList()) {
    if (!groups.has(s.group)) groups.set(s.group, []);
    groups.get(s.group).push(s);
  }
  return groups;
}

function keyRows(list) {
  return list.map(([keys, label]) => `<div class="guide-k"><span>${kbds(keys, keys.length === 2 && keys[0] === "1")}</span><span>${th(label)}</span></div>`).join("");
}

function legend(ids) {
  const byId = new Map(LABELS.map((l) => [l.id, l]));
  return ids.map((id) => `<li data-tip="${esc(byId.get(id).note)}">${labelMark(id, "open")}<span>${esc(byId.get(id).word)}</span></li>`).join("");
}

export default {
  title: t("app.view.guide"),
  render(root) {
    root.innerHTML = `
      <section class="page">
        <p class="label faint">${th("app.view.guide")}</p>
        <h1 class="page-h">${th("app.guide.title")}</h1>
        <p class="lede">${th("app.guide.lede")}</p>
      </section>

      <h2 class="bar">${th("app.guide.start")}</h2>
      <ol class="pad guide-steps">
        ${STEPS.map(([k, views], i) => `
          <li class="guide-step">
            <span class="guide-n" aria-hidden="true">${i + 1}</span>
            <h3>${th(`app.guide.step.${k}`)}</h3>
            <p>${th(`app.guide.step.${k}Text`)}</p>
            <p class="guide-links">${views.map(go).join("")}</p>
          </li>`).join("")}
      </ol>

      <h2 class="bar">${th("app.guide.tabs")}</h2>
      <div class="pad guide-tiles">
        ${TILES.map((v) => `
          <a class="guide-tile" href="#/${v}">
            <span class="guide-tile-h"><b>${th("app.view." + v)}</b>${TAB_KEY[v] ? `<kbd>${TAB_KEY[v]}</kbd>` : `<span class="label faint">${th("app.guide.noTab")}</span>`}</span>
            <ul>${Array.from({ length: POINTS }, (_, i) => `app.guide.tile.${v}.${i + 1}`).filter(has).map((k) => `<li>${th(k)}</li>`).join("")}</ul>
          </a>`).join("")}
      </div>

      <h2 class="bar">${th("app.guide.labels")}</h2>
      <div class="pad guide-labels">
        <p class="faint">${th("app.guide.labelsText")}</p>
        <div class="guide-legend">
          <div><h3 class="label faint">${th("app.guide.labelsGood")}</h3><ul>${legend(GOOD)}</ul></div>
          <div><h3 class="label faint">${th("app.guide.labelsSlips")}</h3><ul>${legend(SLIPS)}</ul></div>
        </div>
      </div>

      <h2 class="bar">${th("app.guide.know")}</h2>
      <div class="pad guide-notes">
        <section class="guide-note">
          <h3>${th("app.guide.importing")}</h3>
          <ul>
            <li>${th("app.guide.import.1")}</li>
            <li>${th("app.guide.import.2")}</li>
            <li>${th("app.guide.import.3")}</li>
          </ul>
          <p class="guide-links">${go("library")}</p>
        </section>
        <section class="guide-note">
          <h3>${th("app.guide.lichess")}</h3>
          <ul>
            <li>${th("app.guide.lichess.1")}</li>
            <li>${th("app.guide.lichess.2")}</li>
            <li>${th("app.guide.lichess.3")}</li>
          </ul>
          <div class="guide-callout">
            <p class="label">${th("app.guide.fair")}</p>
            <p>${th("app.guide.fairText")}</p>
          </div>
          <p class="guide-links">${go("explorer")}${go("play")}</p>
        </section>
        <section class="guide-note">
          <h3>${th("app.guide.data")}</h3>
          <p><code class="guide-path">${esc(S.info.data)}</code></p>
          <ul>
            <li>${th("app.guide.data.1")}</li>
            <li>${th("app.guide.data.2")}</li>
            <li>${th("app.guide.data.3")}</li>
          </ul>
          <p class="guide-links"><button class="bk" type="button" data-reveal>${th("app.set.openFolder")}</button>${go("settings")}</p>
        </section>
      </div>

      <h2 class="bar">${th("app.guide.keys")}</h2>
      <div class="pad guide-keys">
        <p class="faint">${th("app.guide.keysText")}</p>
        <div class="guide-keycols">
          <div><h3 class="label faint">${th("app.keys.anywhere")}</h3>${keyRows(ESSENTIAL)}</div>
          <div><h3 class="label faint">${th("app.view.analyse")}</h3>${keyRows(ANALYSE_KEYS)}</div>
        </div>
        <p class="row guide-show"><button class="bk" type="button" data-keys data-tip="${esc(withKey(t("app.keys.show"), "?"))}">${th("app.keys.show")}</button></p>
        <details class="guide-all">
          <summary>${th("app.guide.allKeys")}</summary>
          <div class="guide-allcols">
            ${[...keyGroups()].map(([group, list]) => `
              <section>
                <h3 class="label faint">${esc(group)}</h3>
                <dl class="ruled-dl">${list.map((s) => `<dt>${s.keys.map((k) => `<kbd>${esc(keyName(s.shift && k.length === 1 ? "Shift+" + k : k))}</kbd>`).join(" ")}</dt><dd>${esc(s.label)}</dd>`).join("")}</dl>
              </section>`).join("")}
          </div>
        </details>
      </div>`;
    root.querySelector("[data-keys]").addEventListener("click", showKeys);
    root.querySelector("[data-reveal]").addEventListener("click", () => app.revealData());
  },
};
