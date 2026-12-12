# Eric's Castle – code review, 2026-12-12

Read-only review of main @ e2705e7, 2026-12-12, by OpenCode SubQ Savant 1.4 (high)

One reviewer read the whole codebase: every non-vendored Go file (backend and tests) and every JS/CSS/HTML file under
`web/` (around 32k Go lines and 28k web lines), plus `scripts/`, `test/e2e` and the docs. This was a read-only review:
nothing was edited, and no tests were run (the machine is a Raspberry Pi with other work on it); `go vet ./...`,
`gofmt -l .` and `go build ./...` were run and are clean.

## Executive summary

**Overall health: good.** The code has a consistent idiom across packages (errors as `msg` sentences wrapping
`store.Err*`, one `Store` interface per consumer, contexts and generations for background work, a lock per file in the
store), and its documentation is unusually strong: every Go package has a package comment that explains its rules,
every JS module opens with a comment saying what it is for and who imports it, and the hard algorithms (the PGN tree,
the analysis queue, the study shelf's three locks, the speed/ETA maths) are explained where the subtlety is. `go vet`,
`gofmt -l` and `go build` are clean; every exported JS name is used (checked by script) and no unused Go export stood out on reading; the tests share their helpers rather than
copying them.

The problems are not bugs but structure and drift. The eight themes:

1. **A handful of small chess rules are reimplemented in each package and each language.** The speed vocabulary (8 JS
   lists, 5 Go ones, the band rule 3 times), the win % curve and mate encoding (Go and JS, untested against each
   other), the FEN key (3 JS copies), move numbering (3 Go, 4 JS), the language-code grammar (4 copies that disagree
   on `pt-BR`), the Lichess name rule (4 copies), the NAG glyph map (2 copies), the start position. Each is small; together
   they are the largest recurring pattern in the codebase (X-01 … X-07).
2. **A few god files**: `internal/server/challenge.go` (1,129 lines, four jobs), `web/views/analyse.js` (1,327, with a
   whole Book tab inside), `web/views/library.js` (1,182, four layers), `web/views/search.js` (1,004, form + progress +
   results + preview), `internal/store/studies.go` (574, shelf + side file + trash).
3. **Shared UI state kept as duplicated literals in two views instead of a shared module** – the Book tab's storage keys,
   filter lists, defaults and `storedList` live in both `analyse.js` and `search.js` (F-05), and the board-settings
   expression is written 8 times in 5 views (F-08).
4. **Play's two game screens still duplicate their clock, strip and look-back machinery** (`play.js` / `playlive.js`,
   F-06), as do the two sync progress lines (F-07).
5. **The shared maths modules aren't used everywhere**: day/month conversions in both `range.js` and `progresskit.js`,
   the monotone curve in `progresskit.js` and `evalgeom.js`, the scroll-fade in both move lists, `clamp` in `home.js`.
6. **One breach of the module direction**: `web/challenges.js` (shared) imports `web/views/lichessrules.js` (F-12).
7. **Contract knowledge in the browser**: the study id prefixes (`st-wb-`, `st-li-`) and the explorer's speed/rating lists are parsed or copied in JS while the server owns them (F-13, X-01).
8. **Docs drift from the code they describe**: ARCHITECTURE's API and WebSocket tables miss 14 routes and 7 message types, it names `app.cycle`/`app.find`/`castle.js`/`keyList` that don't exist, its parts list misses three modules, and dozens of rules still name keyboard shortcuts removed on purpose (D-01 … D-05).

Nothing here is a security or correctness bug. The areas that are cleanest: `internal/pgn`, `internal/fetchcache`,
`internal/analysis`, the store's locking, `web/board`, and the e2e harness.

## Do first

1. Give the speed vocabulary and its bands one owner in Go, and send the list and bands to the browser (X-01).
2. Delete the two local `fenKey` copies and import `position.js`'s (F-04).
3. Delete server `sanLine` and `whiteView` and use `analysis`'s (B-04).
4. Bring ARCHITECTURE's API and WebSocket tables up to date (D-01).
5. Fix ARCHITECTURE's and `state.js`'s stale module claims: `app.cycle`, `app.find`, `castle.js`, `keyList` (D-02, D-03).
6. Move the Book tab's remembered filters and storage keys into one shared module (F-05).
7. Add one `boardPrefs()` helper and use it in the five views (F-08).
8. Drop `analyseAllKeys` by making the library query parser strict (B-02).
9. Decide one language-code rule (region subtags or not) and use it in all four places (X-03).
10. Pin the browser's win % and mate decoding to Go's, with the constants in `/api/info` and a test (X-02).
11. Share the sync progress line between the Explorer and Other games (F-07).
12. Split `server/challenge.go` into the lobby, the routes and the Lichess form checks (B-01).
13. Split `analyse.js`'s Book tab and strips out (F-01).
14. Split `library.js` into the view, the table, the queue and the selection (F-02).
15. Split `store/studies.go` and add the one trash-folder helper (B-03).

## Index of findings

Severity: high (a real bug or a significant structural problem), medium (worth fixing soon), low, nit, opinion. Size:
S/M/L, the rough size of the fix.

| ID | Area | Lens | Severity | Size | Summary | File |
|---|---|---|---|---|---|---|
| B-01 | server | boundaries | medium | M | `challenge.go` (1,129 lines) mixes the lobby, the routes, the form rules and the views | [challenge.go:1](/srv/work/projects/EricsCastle/internal/server/challenge.go:1) |
| B-02 | server | contract | medium | S | `analyseAllKeys` repeats the library query's parameter names, with a "keep in step" comment | [analysis.go:330](/srv/work/projects/EricsCastle/internal/server/analysis.go:330) |
| B-03 | store | boundaries | medium | M | `studies.go` (574 lines) holds metadata, side file and trash; the trash-folder loop is a second copy of `DeleteGame`'s | [studies.go:1](/srv/work/projects/EricsCastle/internal/store/studies.go:1) |
| B-04 | server | duplication | low | S | `sanLine` is `analysis.SANLine`; `whiteView` is `analysis`'s `flip` | [engine.go:342](/srv/work/projects/EricsCastle/internal/server/engine.go:342) |
| B-05 | index | naming | low | S | `Era.Speedup` is sent as `perWeek`, which the JS reads | [progress.go:216](/srv/work/projects/EricsCastle/internal/index/progress.go:216) |
| B-06 | store | minimalism | low | S | Three pairs of one-line wrapper functions (`CheckID`/`checkID`, …) | [ids.go:40](/srv/work/projects/EricsCastle/internal/store/ids.go:40) |
| B-07 | server | abstraction | low | S | `cardCache` reimplements the memory half of `fetchcache.Cache` | [playercard.go:54](/srv/work/projects/EricsCastle/internal/server/playercard.go:54) |
| B-08 | engine | magic numbers | low | S | The bot's Elo range as literals (`1320`, `3190`) in the engine's clamp | [engine.go:592](/srv/work/projects/EricsCastle/internal/engine/engine.go:592) |
| B-09 | analysis/pgn | duplication | low | S | PGN comment escaping written twice (and the two differ on `[%`) | [annotate.go:166](/srv/work/projects/EricsCastle/internal/analysis/annotate.go:166) |
| B-10 | fetchcache | behaviour | low | S | A cancelled waiter loses the stale copy the other path would return | [cache.go:167](/srv/work/projects/EricsCastle/internal/fetchcache/cache.go:167) |
| B-11 | pgn | duplication | low | S | `moveLabel` twice, and four readers of a FEN's move number | [parse.go:389](/srv/work/projects/EricsCastle/internal/pgn/parse.go:389) |
| B-12 | server | responsibility | low | S | `games.go` (552 lines) is library, payload, selection, import and openings | [games.go:1](/srv/work/projects/EricsCastle/internal/server/games.go:1) |
| B-13 | index | consistency | nit | S | `Facts`' abbreviated JSON keys (`bookw`, `cmoves`, `cerrs`) | [facts.go:45](/srv/work/projects/EricsCastle/internal/index/facts.go:45) |
| F-01 | views/analyse | boundaries | medium | L | `analyse.js` (1,327 lines) has the Book tab, the strips and the headers inside the view | [analyse.js:1](/srv/work/projects/EricsCastle/web/views/analyse.js:1) |
| F-02 | views/library | boundaries | medium | L | `library.js` (1,182 lines) is four layers: view, data/queue, table, selection | [library.js:1](/srv/work/projects/EricsCastle/web/views/library.js:1) |
| F-03 | views/search | boundaries | medium | M | `search.js` (1,004 lines) is the form, the progress, the results and the preview | [search.js:1](/srv/work/projects/EricsCastle/web/views/search.js:1) |
| F-04 | views | duplication | medium | S | `fenKey` exists three times (position.js, analyse.js, search.js), and the copies differ | [analyse.js:1278](/srv/work/projects/EricsCastle/web/views/analyse.js:1278) |
| F-05 | views | duplication | medium | S | The Book tab's keys, lists, defaults and `storedList` are copied between analyse.js and search.js | [analyse.js:58](/srv/work/projects/EricsCastle/web/views/analyse.js:58) |
| F-06 | views/play | duplication | medium | M | `play.js` and `playlive.js` duplicate the clocks, strips and look-back code | [play.js:119](/srv/work/projects/EricsCastle/web/views/play.js:119) |
| F-07 | views | duplication | medium | S | The sync progress line is written twice (players.js, search.js) | [players.js:425](/srv/work/projects/EricsCastle/web/views/players.js:425) |
| F-08 | views | duplication | low | S | The board-settings expression is written 8 times in 5 views | [play.js:120](/srv/work/projects/EricsCastle/web/views/play.js:120) |
| F-09 | analysis | duplication | low | S | `MoveList` and `MoveTree` duplicate the edge fade and keep-in-view scroll | [movelist.js:21](/srv/work/projects/EricsCastle/web/analysis/movelist.js:21) |
| F-10 | views/progress | duplication | low | S | The monotone curve and `p2` exist in progresskit.js and evalgeom.js | [progresskit.js:36](/srv/work/projects/EricsCastle/web/views/progresskit.js:36) |
| F-11 | views | duplication | low | S | Day/month conversions in range.js and progresskit.js | [range.js:45](/srv/work/projects/EricsCastle/web/range.js:45) |
| F-12 | web | boundaries | low | S | A shared module (challenges.js) imports a view module (lichessrules.js) | [challenges.js:7](/srv/work/projects/EricsCastle/web/challenges.js:7) |
| F-13 | views | contract | low | S | The browser matches studies by the server's id prefixes (`st-wb-`, `st-li-`) | [analysestudy.js:113](/srv/work/projects/EricsCastle/web/views/analysestudy.js:113) |
| F-14 | views/studypage | duplication | low | S | Its own start-position string instead of position.js's | [studypage.js:15](/srv/work/projects/EricsCastle/web/views/studypage.js:15) |
| F-15 | views/settings | boundaries | low | S | Five sections in one 581-line file; the install progress bar is built three times | [settings.js:1](/srv/work/projects/EricsCastle/web/views/settings.js:1) |
| F-16 | web | duplication | low | S | Small word helpers duplicated (`timeWords`, `cap`, `speedName`/`speedWord`) | [challenges.js:56](/srv/work/projects/EricsCastle/web/challenges.js:56) |
| F-17 | views | dead code | low | S | Dead CSS: `.sy-f-date`, `.pg-axis`, `.pg-bar` (with its variants) | [sync.css:168](/srv/work/projects/EricsCastle/web/views/sync.css:168) |
| F-18 | web | rule 16 | nit | S | Raw colours outside tokens.css (app.css's home-board squares, theme.css's `#fff`) | [app.css:32](/srv/work/projects/EricsCastle/web/app.css:32) |
| F-19 | views/guide | drift | nit | S | The Guide's key tables are hand-written, not from the key registry | [guide.js:125](/srv/work/projects/EricsCastle/web/views/guide.js:125) |
| F-20 | views | duplication | nit | S | Local `clamp`/`smooth`/easing helpers beside the shared ones | [home.js:173](/srv/work/projects/EricsCastle/web/views/home.js:173) |
| F-21 | web | minimalism | opinion | S | `ui.js` is ten unrelated helpers in one module | [ui.js:1](/srv/work/projects/EricsCastle/web/ui.js:1) |
| X-01 | Go ↔ JS | boundaries | medium | L | The speed vocabulary copied 8× in JS and 5× in Go; the band rule 3× | [index/row.go:127](/srv/work/projects/EricsCastle/internal/index/row.go:127) |
| X-02 | Go ↔ JS | contract | medium | M | The win % curve and mate encoding in both languages, with no test tying them | [evalbar.js:15](/srv/work/projects/EricsCastle/web/analysis/evalbar.js:15) |
| X-03 | Go ↔ JS | contract | medium | S | The language-code grammar in 4 places, disagreeing on region subtags (`pt-BR`) | [store/settings.go:77](/srv/work/projects/EricsCastle/internal/store/settings.go:77) |
| X-04 | Go ↔ JS | contract | low | S | The Lichess name rule in 4 places (two of them different) | [lichess/study.go:150](/srv/work/projects/EricsCastle/internal/lichess/study.go:150) |
| X-05 | Go ↔ JS | duplication | low | S | Move numbering implemented 3× in Go and 4× in JS | [pgn/write.go:127](/srv/work/projects/EricsCastle/internal/pgn/write.go:127) |
| X-06 | Go | duplication | low | S | The annotation-mark → NAG table in pgn and wikibooks | [pgn/classify.go:50](/srv/work/projects/EricsCastle/internal/pgn/classify.go:50) |
| X-07 | Go ↔ JS | duplication | low | S | The start position and "empty means start" convention re-derived per package | [position.js:9](/srv/work/projects/EricsCastle/web/position.js:9) |
| X-08 | Go ↔ JS | contract | low | S | The tablebase's 7-piece/no-castling rule checked in both | [studyreader.js:559](/srv/work/projects/EricsCastle/web/views/studyreader.js:559) |
| X-09 | Go | duplication | low | S | `clockName` is `minutes()` plus the increment | [clock.go:5](/srv/work/projects/EricsCastle/internal/server/clock.go:5) |
| X-10 | Go | duplication | nit | S | `ptr`, `round1`, `abs` redefined per package | [facts.go:356](/srv/work/projects/EricsCastle/internal/index/facts.go:356) |
| D-01 | docs | documentation | medium | M | The API table misses 14 routes; the socket table misses 7 messages | [ARCHITECTURE.md:598](/srv/work/projects/EricsCastle/docs/ARCHITECTURE.md:598) |
| D-02 | docs | documentation | medium | S | `app.cycle`, `app.find` and `castle.js` named in the UI rule (and state.js) but don't exist | [ARCHITECTURE.md:473](/srv/work/projects/EricsCastle/docs/ARCHITECTURE.md:473) |
| D-03 | docs | documentation | low | S | The Guide is said to list keys from the registry (`keyList`), which was removed | [ARCHITECTURE.md:416](/srv/work/projects/EricsCastle/docs/ARCHITECTURE.md:416) |
| D-04 | docs | documentation | medium | L | Dozens of rules name keyboard shortcuts that no longer exist | [ARCHITECTURE.md:496](/srv/work/projects/EricsCastle/docs/ARCHITECTURE.md:496) |
| D-05 | docs | documentation | low | S | The parts list leaves out web/range.js, web/challenges.js and views/playercard.js | [ARCHITECTURE.md:217](/srv/work/projects/EricsCastle/docs/ARCHITECTURE.md:217) |

Totals: 49 findings – 0 high, 16 medium, 27 low, 5 nit, 1 opinion.

## Where the code is clean

- **Go**: `internal/pgn` (parser, lexer, tree, tree writer), `internal/fetchcache`, `internal/analysis` (maths,
  divider, classify, queue), the store's per-file locking, `internal/msg`/`fsutil`/`useragent` as small leaves.
- **Web**: `web/board/` (the board never decides chess), `web/analysis/` (plain data in, plain data out), the
  Progress chart modules (each one function of data and width), and the e2e harness (`lib.js`, `suites.js`).
- **Contracts**: `row.you` (one rule for "your side", used by the Library, Progress and the accuracy column) and
  `queueShape` (one rule for "ask the queue again") are the model the rest should follow.

## What was run

```
$ gofmt -l .
(no output)
$ go vet ./...
(no output)
$ go build ./...
(no output)
```

`go test`, the e2e suites and the app itself were not run (see the header). `staticcheck` and `deadcode` are not
installed on this machine, so the dead-code checks are by reading and grep, as each finding says.
