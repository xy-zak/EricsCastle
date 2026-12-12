# Frontend findings (web/, without web/vendor)

Read-only review of `main` @ e2705e7. No completely unused export was found (every exported name in `web/**.js` is
imported or used somewhere); the CSS check found three dead rules (F-17). Most severe / most valuable first.

---

**F-01 · lens 3 (boundaries) · medium · size L** · [web/views/analyse.js:1](/srv/work/projects/EricsCastle/web/views/analyse.js:1)
- What: 1,327 lines. After the 2026-12-04 split it still holds the view and cursor (135–580), the Book tab (fields 151–163; `book`, `bookNow`, `bookOpening`, `bookKey`, `fetchExplorer`, `bookControlsHTML`, `mountRatings`, `speedName`, `bookPanelHTML`, `bookBodyHTML`, `bookGamesHTML`, `bookGameHTML`, `sanAt`, `switchDB`, `toggleSpeed`, `loadAccount`, `watchAccount`, `signedIn`, `explorerArrow`, `lookup`, `tab`, 779–1010), the players' strips and material (717–747, 1300–1317), the headers panel (351–378), the saved-variation actions (582–640), and the key registry (1319–1327).
- Why it matters: the Book tab is a whole feature (chips, slider, memo, account, games table) inside a view that also owns the board, the cursor and the analysis section; every `this.book*` field is on the same object, so the file can't be read in parts.
- Direction: new `web/views/analysebook.js` with `class BookTab(host, io)` owning the book fields, the DOM under `data-book`, `destroy()`, and `refresh()`; `analyse.js` keeps `this.book = new BookTab(this, …)` and calls `book.show()/book.locked()`. Move the strips + material into `web/views/analysestrips.js` (`stripsHTML(host, fen, side)`, `material(...)`, `counts(...)`) and the headers into `analyseheaders.js`. Callers: `analyse.js` only. About 450 lines leave the view.
- Confidence: confirmed (read the whole file).

**F-02 · lens 3 (boundaries) · medium · size L** · [web/views/library.js:1](/srv/work/projects/EricsCastle/web/views/library.js:1)
- What: 1,182 lines, four layers: the view and its address/filters (60–108, 111–147, 601–669), the data/queue/selection logic (208–333, 741–1077), the table drawing (`headHTML`, `drawPager`, `rowHTML`, `accHTML`, `starHTML`, `sidesOf`, `yourSides`, 379–423, 1081–1172) and the module-level key registry (1177–1182).
- Why it matters: the accuracy cell alone (`accHTML`, 1136–1166) is a small subsystem with its own rule ("whose side does the column speak for"), and `rowHTML` is the library's contract with the server's Row; both are buried in the view's file and can't be tested or reused on their own.
- Direction: `librarytable.js` (`rowHTML`, `accHTML`, `starHTML`, `sidesOf`, `yourSides`, `headHTML`, `drawPager`), `libraryqueue.js` (the queue line and its progress, 790–902), `librarysel.js` (ticking, the selection bar, favourites, delete, 905–1069). `library.js` keeps the view, the filters and the address. Callers: `library.js` (and `import.js` gets `lib.refresh()` as it does).
- Confidence: confirmed (read the whole file).

**F-03 · lens 3 (boundaries) · medium · size M** · [web/views/search.js:1](/srv/work/projects/EricsCastle/web/views/search.js:1)
- What: 1,004 lines = the search form and its state (`draw`, `bind`, `read`, `keep`, `say`, `chips`, `topChips`, `topSignin`, `drawTabs`, `drawSource`, `pos*`, `suggest`, `params`, `go`, 124–693) + the search's progress (`listen`, `load`, `fresh`, `onState`, `fetch*`, `drawState`, 695–835) + the results table (`drawRows`, `rowHTML`, `drawBar`, `tickAll`, `add`, 837–919) + the game preview (`preview`, `drawPreview`, `jump`, `step`, `closePreview`, 921–1004).
- Why it matters: the preview is a self-contained board + move list (the only place in the app that mounts a `Board` inside a results aside) and the progress line repeats the sync tab's pattern (F-07); both would be easier to fix once if they were their own modules.
- Direction: `searchform.js` (the form class), `searchresults.js` (rows + bar + add), `searchpreview.js` (the preview). `search.js` keeps `Search` mounting the three, and `sync.js` keeps `new Search(...)`.
- Confidence: confirmed (read the whole file).

**F-04 · lens 1 (duplication) · medium · size S** · [web/views/analyse.js:1278](/srv/work/projects/EricsCastle/web/views/analyse.js:1278)
- What: the "a position without its counters" helper exists three times:
  ```js
  // web/position.js:21  (exported, used by wikibooks.js, analysestudy.js, studyreader.js)
  export const fenKey = (fen) => String(fen || "").trim().split(/\s+/).slice(0, 4).join(" ");
  // web/views/analyse.js:1278  (the Book tab's memo and request key)
  const fenKey = (fen) => fen.split(" ").slice(0, 4).join(" ");
  // web/views/search.js:53
  const fenKey = (fen) => String(fen || "").trim().split(/\s+/).slice(0, 4).join(" ");
  ```
- Why it matters: the copies already differ (analyse's doesn't trim or default, and would throw on `null`); the same key decides cache hits on both sides of `GET /api/explorer`, so a difference is a silent cache miss or, worse, two different requests under one key.
- Direction: import `fenKey` from `web/position.js` in both views (both already import other names from it), delete the two local copies.
- Confidence: confirmed.

**F-05 · lens 1 (duplication) · medium · size S** · [web/views/analyse.js:58](/srv/work/projects/EricsCastle/web/views/analyse.js:58)
- What: the Book tab's remembered filters are copied between the two views that share them (Analyse's Book tab and Other games' top search):
  - the storage keys as string literals: `BOOK_SPEEDS`/`BOOK_RATINGS` at analyse.js:58–59 and search.js:39–40 (plus `BOOK_DB` only in analyse);
  - `storedList` twice (analyse.js:1272–1275, search.js:66–70);
  - `RATINGS`, `RATINGS_DEFAULT`, `SPEEDS_DEFAULT` twice (analyse.js:61–63, search.js:41,45–46);
  - `SPEEDS` (Lichess's) here and `SPEEDS.lichess` there.
- Why it matters: ARCHITECTURE's own rule says "what several views need lives in a shared module" – these are one remembered setting shared by two views, kept in two places. A change to a band or a default silently halves the filter.
- Direction: `web/bookfilters.js` exporting `BOOK_KEYS`, `SPEEDS`, `RATINGS`, `DEFAULTS`, `storedList`, `ratingSpan`; both views import it. (This also makes it the natural home for the server's band list, see X-01.)
- Confidence: confirmed.

**F-06 · lens 1 (duplication) · medium · size M** · [web/views/play.js:119](/srv/work/projects/EricsCastle/web/views/play.js:119)
- What: `play.js` (708 lines) and `playlive.js` (749) are two copies of one game screen, beyond what `playkit.js` shares: `boardPrefs` (play:119, live:161), `resetClocks`/`running`/`timeLeft`/`tick`/`paintClocks` (play:198–228, live:244–289), the strip painting in `render` (play:242–255, live:363–393), `look`/`step`/`flip` (play:517–527, live:711–727), `move`/premoving/dests (play:314–335, live:623–634).
- Why it matters: the clocks are the most bug-prone part of Play (aging Lichess's times locally, the increment, the low-time mark) and they exist twice with tiny differences (`st.timeControl` vs `v.clock`, `this.over` vs `v.status`). The 2026-12-04 review had to fix clock bugs in both paths.
- Direction: extend `playkit.js` with a `Clocks` helper (`reset(state)`, `left(side)`, `text(side)`, `paint(strips, over)`), a `LookBack` helper (`look/step/flip`), and `boardPrefs()`. Keep the two classes' differences (saving, posting, the bot, the result card) where they are. Affected: `play.js`, `playlive.js`, `playkit.js`.
- Confidence: confirmed for the listed members (compared side by side); the size of the win depends on how much stays different.

**F-07 · lens 1 (duplication) · medium · size S** · [web/views/players.js:276](/srv/work/projects/EricsCastle/web/views/players.js:276)
- What: the sync progress line is written twice: `Players.fillLine` (players.js:276–322) and `Search.drawState` (search.js:777–835). Both pick a `kind` (queued/paused/waiting/months/stream/error/end), keep a `waits` map of `{until, total}` for a 429 countdown, start a 1 s interval while waiting, fill `.an-pbar` with `--p` and `aria-valuenow`, and word the state from the same `sync.*` keys.
- Why it matters: the countdown/draining-bar logic is subtle (the wait's total from when it was first seen) and a fix in one won't reach the other; the two already differ in small ways (players keeps the bar's element, search rebuilds by `data-kind`).
- Direction: `web/syncprogress.js` with `progressOf(state, waits, now)` → `{kind, words, p01}` and `paintProgress(el, {kind, words, p01})`; both views use it. `mmss` is already in `accounts.js`.
- Confidence: confirmed (both functions read).

**F-08 · lens 1 (duplication) · low · size S** · [web/views/play.js:120](/srv/work/projects/EricsCastle/web/views/play.js:120)
- What: the same board-settings expression is written eight times in five views:
  ```js
  { coords: S.settings.coords, legalDots: S.settings.legalDots, promote: S.settings.autoQueen ? () => "q" : undefined }
  ```
  play.js:120, playlive.js:162, analyse.js:311/317 and 1208, search.js:367/373, studyreader.js:238/244 and 609.
- Why it matters: adding a board setting means finding every copy (the "settings" event handler is separate from the constructor in each view, so each view has it twice).
- Direction: `export const boardPrefs = () => ({ coords: S.settings.coords, legalDots: S.settings.legalDots, promote: S.settings.autoQueen ? () => "q" : undefined })` in `state.js` (or `board/board.js` as a static), used in all eight places.
- Confidence: confirmed (grep of `legalDots: S.settings`).

**F-09 · lens 1 (duplication) · low · size S** · [web/analysis/movelist.js:21](/srv/work/projects/EricsCastle/web/analysis/movelist.js:21)
- What: `MoveList` and `MoveTree` repeat the same "edge fade + keep the current move in view, inside the box only" code: `FADE = 2.5` twice (movelist.js:21, movetree.js:334), the fade function (47–51 / 360–368), the ResizeObserver wiring, and the scroll-into-view block (154–157 / 418–422).
- Why it matters: the two scroll boxes are the app's two long lists; the padding/fade arithmetic is duplicated and the constants must agree or the two lists scroll differently.
- Direction: `web/analysis/scrollbox.js` exporting `edgeFade(root)` and `keepInView(root, el, behavior, padRem)`; both classes call it.
- Confidence: confirmed.

**F-10 · lens 1 (duplication) · low · size S** · [web/views/progresskit.js:36](/srv/work/projects/EricsCastle/web/views/progresskit.js:36)
- What: `p2` and the monotone-cubic `curve` exist twice, in `progresskit.js` (36, 58–69) and `evalgeom.js` (42, 43–50); both call `format.js`'s `tangents`, with the same Fritsch–Carlson formula written out again.
- Why it matters: `format.js` is documented as "shared maths for drawing" and already owns `tangents`; the path-building half stayed duplicated.
- Direction: move `curve`/`p2` into `format.js` (`monotonePath(xs, ys)`, `p2`), have both modules import them.
- Confidence: confirmed (bodies compared).

**F-11 · lens 1 (duplication) · low · size S** · [web/range.js:45](/srv/work/projects/EricsCastle/web/range.js:45)
- What: day/month number conversions are implemented twice: `range.js` (`pad`, `dayOf`, `dayISO`, `monthOfISO`, `monthStartDay`, `monthOfDay`, `nowMonth`, `nowDay`) and `progresskit.js` (`pad`, `dayDate`, `dayPGN`, `dayISO`, `dayOf`, `monthOfDay`, `monthText`).
- Why it matters: both speak "days since 1970 in UTC" (and Progress's server side does too, `index.dayNum`), and they must agree or a date filter and a chart point disagree by a day.
- Direction: `web/days.js` with `dayOf`, `dayISO`, `dayDate`, `monthOfDay`, `monthOf`, `nowMonth`, `nowDay`; `range.js` and `progresskit.js` import it.
- Confidence: confirmed.

**F-12 · lens 3 (boundaries) · low · size S** · [web/challenges.js:7](/srv/work/projects/EricsCastle/web/challenges.js:7)
- What: `web/challenges.js` – a shared, top-level module – imports from the views' folder: `import { speedKey } from "./views/lichessrules.js";`. `lichessrules.js` is pure (no imports, no DOM) and is also used by `views/playsetuplichess.js` and `views/playlive.js`.
- Why it matters: the dependency direction the rules describe ("shared code sits under the views") is reversed for one module; a views file can no longer be changed without considering the shell.
- Direction: move `web/views/lichessrules.js` to `web/lichessrules.js`, update its three importers and `test/e2e/suites.js`'s `web` list.
- Confidence: confirmed (grep of importers).

**F-13 · lens 3 (contract) · low · size S** · [web/views/analysestudy.js:113](/srv/work/projects/EricsCastle/web/views/analysestudy.js:113)
- What: the browser parses the server's study ids by prefix: `hits.find((h) => h.id.startsWith("st-wb-"))` here, and `have("st-li-" + s.study)` in [studyimport.js:261](/srv/work/projects/EricsCastle/web/views/studyimport.js:261).
- Why it matters: `st-wb-`/`st-li-` are made by `study.WikibooksID`/`study.LichessID`; a change there breaks a JS feature with no compile error. `Hit` already carries the study's title and chapter but not its source, and the by-user answer carries `study` (the Lichess id) but not the shelf id.
- Direction: send what the browser needs: `Hit.source` (the source kind) or match by the Wikibooks title, and `id` in the by-user answer (`byUserStudy`), or have the shelf decide. Affected: `internal/study/shelf.go` (`Hit`), `internal/server/studylichess.go`, the two JS files.
- Confidence: confirmed.

**F-14 · lens 1 (duplication) · low · size S** · [web/views/studypage.js:15](/srv/work/projects/EricsCastle/web/views/studypage.js:15)
- What: `const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR"` – the placement of the start position – while `position.js` exports the full `START` (and `anim.js`/`board.js` own the placement parsing).
- Why it matters: one more copy of the start position (see X-06); a set-up detection (`c.start.startsWith(START)`) that silently says "from the start" for any position whose placement begins with those 32 characters.
- Direction: `import { START } from "../position.js"` and compare the first field (`START.split(" ")[0]`), or use `startPly`/a `isStart(fen)` helper in `position.js`.
- Confidence: confirmed.

**F-15 · lens 2/3 · low · size S** · [web/views/settings.js:1](/srv/work/projects/EricsCastle/web/views/settings.js:1)
- What: 581 lines with five independent sections (appearance/board/library/analysis, the Lichess account 136–182, the trash 209–269, the engine 270–553, updates 339–444), and the install progress bar built three times in nearly the same words ([engine.js:84](/srv/work/projects/EricsCastle/web/engine.js:84), settings.js:379–384 and 462–467):
  ```js
  bar.className = "eng-bar set-bar"; bar.setAttribute("role", "progressbar"); … fill.style.width = (frac * 100).toFixed(1) + "%";
  ```
- Why it matters: the engine and update sections are the ones that change; each rebuild of the bar can forget `aria-valuenow` or the stage fraction.
- Direction: export `progressBar(host)` (returns `{ set(frac, words) }`) from `engine.js` and use it in all three; split `settingsengine.js` and `settingsupdate.js` out of the view.
- Confidence: confirmed (the three blocks compared).

**F-16 · lens 1 (duplication) · low · size S** · [web/challenges.js:56](/srv/work/projects/EricsCastle/web/challenges.js:56)
- What: small helpers written more than once: `timeWords` (challenges.js:56–61 and playsetuplichess.js:271–276, identical), `cap` (library.js:1175 and playsetuplichess.js:46), and in `analyse.js` both a method `speedName` (881–884) and a module-level `speedWord` (1254) for the same catalog lookup.
- Why it matters: the same word function drifting apart is how a chip and its table end up saying different things.
- Direction: `timeWords` next to `tcText` in `words.js`; one `cap` in `words.js`/`format.js`; `analyse.js` keeps one speed function.
- Confidence: confirmed.

**F-17 · lens 2 (dead code) · low · size S** · [web/views/sync.css:168](/srv/work/projects/EricsCastle/web/views/sync.css:168)
- What: CSS rules no code produces (checked by extracting every `.class` from `web/**.css` and grepping all `web/**.js`/`index.html`, then checking dynamic class builders by hand):
  - `.sy-f-date` (sync.css:168) – the date field's class is `sy-f-drange`;
  - `.pg-axis` (progress.css:141) – the charts emit `pg-ax`;
  - `.pg-bar`, `.pg-bar.pg-win/.pg-loss/.pg-draw`, `.pg-bar:hover` (progress.css:163–166) – no `pg-bar` is built (the W/D/L bar is `pg-wdl`).
- Why it matters: dead CSS is read as intent ("there is a bar") and makes the next rename look safe.
- Direction: delete the four rules. Every other "unused" class from the script is built dynamically (`c-${colour}`, `mt-${colour}`, `plr-${kind}`, `pg-era-${kind}`, `pg-res-${c}`, `lib-f-${name}`), so it stays.
- Confidence: confirmed for these four.

**F-18 · lens 1 (rule 16: tokens only) · nit · size S** · [web/app.css:32](/srv/work/projects/EricsCastle/web/app.css:32)
- What: raw colours outside `tokens.css`: `--hm-black: light-dark(#171717, #0b0b0a); --hm-white: light-dark(#ffffff, #ecebe7)` (app.css:32, Home's board squares) and `color: #fff` on the offline bar ([theme.css:287](/srv/work/projects/EricsCastle/web/theme.css:287)).
- Why it matters: ARCHITECTURE rule 16 says the tokens only, in every stylesheet; a theme change won't reach these two.
- Direction: two tokens in `tokens.css` (`--hm-black`, `--hm-white`, and `--on-del` for the white on the red bar) and use them. The `#000` inside `mask-image` gradients is a mask alpha, not a colour, and stays.
- Confidence: confirmed (grep of hex colours in every CSS but tokens.css).

**F-19 · lens 3 (drift) · nit · size S** · [web/views/guide.js:16](/srv/work/projects/EricsCastle/web/views/guide.js:16)
- What: the Guide's key tables are hand-written (`KEYS_ANYWHERE`, `KEYS_PLAY`, `KEYS_ANALYSE`, `KEYS_STUDY`, lines 16–25) while the real bindings are the `key({...})` calls in `ui.js`'s registry. ARCHITECTURE:416 still says the registry groups them (`keyList`).
- Why it matters: today they agree, but a new `key()` in a view will be invisible in the Guide (and a removed one stays listed). See D-03 for the doc side.
- Direction: export `keyList()` from `ui.js` (the `KEYS` array already has `view`/`keys`) and group it by view in `guide.js`; the catalog keys for what each does would need to be part of `key()`'s spec (a `label` field).
- Confidence: confirmed.

**F-20 · lens 1 · nit · size S** · [web/views/home.js:173](/srv/work/projects/EricsCastle/web/views/home.js:173)
- What: local re-implementations of shared maths: `home.js` defines `clamp`, `ease` (173–175) though `format.js` exports `clamp`; `castleboard.js` defines its own `easeOut`, `smooth`, `quart`, `back`, `lerp` (lines ~60–70) and `arrows.js` its own `smooth`, `f1`.
- Why it matters: three copies of `clamp`/`smooth` in one folder; a change to `clamp`'s defaults misses them.
- Direction: import `clamp` from `format.js` where it is the same function; leave the bespoke easing curves but move the repeated `smooth`/`lerp` to `format.js` if they are identical.
- Confidence: confirmed for `clamp`/`smooth`; opinion on the rest.

**F-21 · lens 2 (minimalism) · opinion · size S** · [web/ui.js:1](/srv/work/projects/EricsCastle/web/ui.js:1)
- What: `ui.js` (530 lines) is the shared home of ten unrelated things: escaping/elements, `api`, the drop zone, motion, toast, the handoff POST, tooltips, `initSoon`, the key registry, the dialog, the shared menu/dropdown/combobox and `stored`.
- Why it matters: every view imports it, so every view pays the module's parse, and the menu state (a dozen module-level variables) is mixed with the dialog and the API helper.
- Direction (opinion): split the menu/dropdown/combobox (`menu.js`, ~250 lines) and the dialog (`dialog.js`) out; `ui.js` re-exports them for compatibility, or the views import the new modules. No behaviour change.

Confidence on the file split: the code is cohesive within each class; only the module boundary is arbitrary.
