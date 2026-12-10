// The Study tab: a shelf of annotated studies (book studies of openings, endgames, middlegames and famous games, in
// chapters), from Lichess and from the user's own PGN books. #/study is the shelf (its filters, if any, in the address:
// #/study/q=endgame&language=de), #/study/<id> a study's page, #/study/<id>/<chapter>[/<path>] the reader. The shelf is
// studyshelf.js, adding studies studyimport.js, a study's page studypage.js, the reader studyreader.js, what they share
// studykit.js; their look is study.css.
import { t } from "../i18n/i18n.js";
import { app } from "../state.js";
import { renderShelf } from "./studyshelf.js";
import { renderStudy } from "./studypage.js";
import { renderReader } from "./studyreader.js";

// where the tab was left (its address's arguments), for coming back to it from another view; [] is the shelf
let left = [];

export default {
  title: t("app.view.study"),
  // a first argument with "=" in it is the shelf's filters (a study's id never has one); any other is a study, and a
  // second one that is a number is a chapter of it, with a path in it as the third
  //
  // Coming back to the tab from another view (the bare #/study of the tab, not back/forward through the history), it
  // opens where it was left: the reader at the same move, a study's page, or the shelf with its filters.
  render(root, args, { history = false, from = "" } = {}) {
    if (!args.length && !history && from !== "study" && left.length) {
      args = left;
      app.setArgs(args, { replace: true });
    }
    const a = args[0] || "";
    let done;
    if (a && !a.includes("=") && /^\d+$/.test(args[1] || "")) done = renderReader(root, a, +args[1], args.slice(2).join("/"));
    else done = a && !a.includes("=") ? renderStudy(root, a) : renderShelf(root, a);
    return () => {
      left = app.args();  // the address as the view kept it (the reader's move, the shelf's filters)
      done?.();
    };
  },
};
