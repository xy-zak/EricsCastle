// The guide: how Eric's Castle works, in short: the views, importing, the keys for each view, and the data folder.
import { S } from "../state.js";
import { esc, keyList, keyName, showKeys, withKey } from "../ui.js";
import { t, th } from "../i18n/i18n.js";

// a view in the list of views: its name, and what it's for (the tabs' order; the editor, which has no tab, after Play)
const VIEWS = ["explorer", "library", "analyse", "play", "editor", "progress", "settings"];

// the keys, grouped as the registry groups them (so the guide can't drift from ?): Map(group → [{ keys, label }])
function keyGroups() {
  const groups = new Map();
  for (const s of keyList()) {
    if (!groups.has(s.group)) groups.set(s.group, []);
    groups.get(s.group).push(s);
  }
  return groups;
}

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
            <h2>${th("app.guide.lichess")}</h2>
            <p>${th("app.guide.lichessText")}</p>
            <p class="faint">${th("app.guide.lichessFair")}</p>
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
            ${[...keyGroups()].map(([group, list]) => `
              <h3 class="label faint guide-keys-h">${esc(group)}</h3>
              <dl class="ruled-dl guide-keys">${list.map((s) => `<dt>${s.keys.map((k) => `<kbd>${esc(keyName(k))}</kbd>`).join(" ")}</dt><dd>${esc(s.label)}</dd>`).join("")}</dl>`).join("")}
            <p class="row"><button class="bk" type="button" data-keys data-tip="${esc(withKey(t("app.keys.show"), "?"))}">${th("app.keys.show")}</button></p>
          </section>
        </div>
      </section>`;
    root.querySelector("[data-keys]").addEventListener("click", showKeys);
  },
};
