// The guide: how Eric's Castle works, at a glance. Top to bottom, each a section under a bar as in Settings: five
// steps to start (each a link to its tab), the tabs as tiles (what each is for, in two or three points), the move
// labels as they're drawn, three short notes (importing, Lichess and fair play, your data), and the few keys there are.
import { S, app } from "../state.js";
import { esc, keyName } from "../ui.js";
import { t, th, has } from "../i18n/i18n.js";
import { LABELS, labelMark } from "../analysis/labels.js";

// the steps to start: [catalog key, the views they link to]
const STEPS = [["bring", ["explorer", "library"]], ["review", ["analyse"]], ["study", ["study"]], ["play", ["play"]], ["progress", ["progress"]]];
// the tiles: every view but this one, in the tabs' order; the editor (no tab) after Play
const TILES = ["explorer", "library", "analyse", "study", "play", "editor", "progress", "settings"];
const POINTS = 3;  // each tile's points: app.guide.tile.<view>.1 … 3 (one the catalog hasn't got is left out)
const GOOD = ["brilliant", "great", "best", "excellent", "good", "book"], SLIPS = ["inaccuracy", "mistake", "miss", "blunder"];
// the keys there are, by where they work: [keys, catalog key of what they do]
const KEYS_ANYWHERE = [[["/"], "app.guide.k.search"]];
const KEYS_PLAY = [
  [["ArrowLeft", "ArrowRight"], "app.guide.k.step"], [["Home", "End"], "app.guide.k.ends"], [["f"], "app.guide.k.flip"],
];
const KEYS_ANALYSE = [
  [["ArrowLeft", "ArrowRight"], "app.guide.k.step"], [["Home", "End"], "app.guide.k.ends"], [["f"], "app.guide.k.flip"], [["Escape"], "app.guide.k.pv"],
];

// the Study reader's: Analyse's small set, and Esc to leave an explored line for the study
const KEYS_STUDY = [
  [["ArrowLeft", "ArrowRight"], "app.guide.k.step"], [["Home", "End"], "app.guide.k.ends"], [["f"], "app.guide.k.flip"], [["Escape"], "study.guide.k.back"],
];

// a link to a view: its name
const go = (v) => `<a class="guide-go" href="#/${v}">${th("app.view." + v)} <span aria-hidden="true">→</span></a>`;

function keyRows(list) {
  return list.map(([keys, label]) => `<div class="guide-k"><span>${keys.map((k) => `<kbd>${esc(keyName(k))}</kbd>`).join(" ")}</span><span>${th(label)}</span></div>`).join("");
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
            <span class="guide-tile-h"><b>${th("app.view." + v)}</b>${v === "editor" ? `<span class="label faint">${th("app.guide.noTab")}</span>` : ""}</span>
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
          <div><h3 class="label faint">${th("app.keys.anywhere")}</h3>${keyRows(KEYS_ANYWHERE)}</div>
          <div><h3 class="label faint">${th("app.view.play")}</h3>${keyRows(KEYS_PLAY)}</div>
          <div><h3 class="label faint">${th("app.view.analyse")}</h3>${keyRows(KEYS_ANALYSE)}</div>
          <div><h3 class="label faint">${th("app.view.study")}</h3>${keyRows(KEYS_STUDY)}</div>
        </div>
      </div>`;
    root.querySelector("[data-reveal]").addEventListener("click", () => app.revealData());
  },
};
