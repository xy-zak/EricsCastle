// The guide: how Eric's Castle works, in short: the views, importing, the keys for each view, and the data folder.
import { S } from "../state.js";
import { esc, keyName, showKeys, withKey } from "../ui.js";
import { t, th } from "../i18n/i18n.js";

// [keys, what they do (app.guide.key.<name>)]: the keys worth knowing per view, in the tabs' order (? lists every
// one, for the view you're in)
const KEYS = {
  explorer: [
    [["+"], "syncAdd"],
    [["u"], "syncAll"],
    [["/"], "syncUser"],
    [["a"], "syncAddTicked"],
  ],
  library: [
    [["j", "k"], "libraryCursor"],
    [["Enter"], "libraryOpen"],
    [["/"], "librarySearch"],
    [["p", "o"], "libraryFields"],
    [["y"], "libraryOwner"],
    [["s", "r"], "librarySort"],
    [["n"], "libraryMore"],
    [["i"], "libraryImport"],
    [["x", "*"], "libraryTick"],
    [["f"], "libraryFav"],
  ],
  analyse: [
    [["←", "→"], "analyseStep"],
    [["↑", "↓"], "analyseEnds"],
    [["f"], "analyseFlip"],
    [["e"], "analyseEngine"],
    [["l"], "analyseLine"],
    [["b"], "analyseBook"],
    [["x"], "analyseArrows"],
    [["⌫"], "analyseBack"],
    [["a"], "analyseAnalyse"],
    [["q"], "analyseDepth"],
    [["n", "p"], "analyseSlips"],
    [["h"], "analyseBest"],
    [["v"], "analyseAxis"],
    [["d", "c"], "analyseExport"],
    [["w"], "analyseExplore"],
    [["o"], "analyseEditor"],
    [["z"], "analyseNew"],
  ],
};

// a view in the list of views: its name, and what it's for (the tabs' order; the editor, which has no tab, after Play)
const VIEWS = ["explorer", "library", "analyse", "play", "editor", "progress", "settings"];

export default {
  title: t("app.view.guide"),
  render(root) {
    root.innerHTML = `
      <section class="page">
        <p class="label faint">${th("app.view.guide")}</p>
        <h1 class="page-h">${th("app.guide.title")}</h1>
        <p class="lede">${th("app.guide.lede")}</p>
        <div class="guide-cols">
          <section class="guide-card">
            <h2>${th("app.guide.views")}</h2>
            <dl class="ruled-dl">
              ${VIEWS.map((v) => `<dt>${th("app.view." + v)}</dt><dd>${th("app.guide." + v)}</dd>`).join("")}
            </dl>
          </section>
          <section class="guide-card">
            <h2>${th("app.guide.importing")}</h2>
            <p>${th("app.guide.import")}</p>
            <p class="faint">${th("app.guide.importNote")}</p>
          </section>
          <section class="guide-card">
            <h2>${th("app.guide.data")}</h2>
            <p>${th("app.guide.dataText")}</p>
            <p><code>${esc(S.info.data)}</code></p>
            <p class="faint">${th("app.guide.dataNote")}</p>
          </section>
          <section class="guide-card">
            <h2>${th("app.guide.keys")}</h2>
            <p>${th("app.guide.keysText")}</p>
            ${Object.entries(KEYS).map(([view, list]) => `
              <h3 class="label faint guide-keys-h">${th("app.view." + view)}</h3>
              <dl class="ruled-dl guide-keys">${list.map(([ks, what]) => `<dt>${ks.map((k) => `<kbd>${esc(keyName(k))}</kbd>`).join(" ")}</dt><dd>${th("app.guide.key." + what)}</dd>`).join("")}</dl>`).join("")}
            <p class="row"><button class="bk" type="button" data-keys data-tip="${esc(withKey(t("app.keys.show"), "?"))}">${th("app.keys.show")}</button></p>
          </section>
        </div>
      </section>`;
    root.querySelector("[data-keys]").addEventListener("click", showKeys);
  },
};
