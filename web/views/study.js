// The Study tab: a shelf of annotated studies (book studies of openings, endgames, middlegames and famous games, in
// chapters), from Lichess and from the user's own PGN books. #/study is the shelf (its filters, if any, in the address:
// #/study/q=endgame&language=de), #/study/<id> a study's page. The shelf is studyshelf.js, adding studies
// studyimport.js, a study's page studypage.js, what they share studykit.js; their look is study.css.
import { t } from "../i18n/i18n.js";
import { renderShelf } from "./studyshelf.js";
import { renderStudy } from "./studypage.js";

export default {
  title: t("app.view.study"),
  // a first argument with "=" in it is the shelf's filters (a study's id never has one); any other is a study
  render(root, args) {
    const a = args[0] || "";
    return a && !a.includes("=") ? renderStudy(root, a) : renderShelf(root, a);
  },
};
