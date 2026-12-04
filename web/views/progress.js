// Progress: how your play changes over time. Only its page for now: its name and what it will show (win rate, rating
// over time, accuracy trends, openings). Nothing is asked of the server yet.
import { t, th } from "../i18n/i18n.js";

export default {
  title: t("app.view.progress"),
  render(root) {
    root.innerHTML = `
      <section class="page">
        <p class="label faint">${th("app.view.progress")}</p>
        <h1 class="page-h">${th("app.progress.title")}</h1>
        <p class="lede">${th("app.progress.lede")}</p>
      </section>`;
  },
};
