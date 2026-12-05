# Fixes and deferred findings

Fixes for this review landed on branch `code-improve` in five rounds (2026-12-04 and 05):

- **Round 1** (commit 2d6657d): every medium finding except the four listed under Deferred, all 12 "Do first" items, and the cheap safety fixes near them.
- **Round 2** (commit 05a25d8): 19 small bugs that were still open, mostly low findings. See [Round 2](#round-2-small-bugs).
- **Round 3** (commits 8bd99d2 and the one after): Progress split and made faster, the e2e suites on a shared harness with their fixed sleeps replaced, and Go tests for rules that had none. See [Round 3](#round-3-tests-and-progress).
- **Round 4** (2026-12-05): `analyse.js` split, `internal/fsutil`, the dead code, the shared helpers, the server ↔ browser contracts, the eval graph's geometry, and the Rule 13, 14 and 20 polish. See [Round 4](#round-4-structure-and-cleanup).
- **Round 5** (2026-12-05): the low findings that were still open. See [Round 5](#round-5-the-last-low-findings).

The other low findings and nits are left for later.

**Who did what:**
- Claude did the architectural changes, the Progress work in round 3, the `analyse.js` split in round 4, and the docs.
- OpenCode SubQ Savant 1.4 (`high`) agents did the rest: seven groups in round 1, two in round 2, five in round 3, five in round 4 and three in round 5, with at most two running at once (and one browser-suite run at a time). Claude checked every change.

**Testing:**
- Round 1: `go vet ./...` was clean, `go test -p 1 ./...` passed, and all 13 e2e suites passed.
- Round 2: `go vet ./...` was clean, `go test -p 1 ./...` passed, and the affected e2e suites passed: library, progress, engine, search, sync, play and analysis.
- Round 3: `go vet ./...` was clean, `go test -p 1 ./...` passed, and all 13 e2e suites passed in one run (`node run.js`, 10 min 44 s, build included).
- Round 4: `go vet ./...` and `gofmt -l` were clean, `go test -p 1 ./...` passed, and all 13 e2e suites passed in one run (`node run.js`, 10 min 44 s, build included).
- Round 5: `go vet ./...` and `gofmt -l` were clean, `go test -p 1 ./...` passed, and in one run of all 13 e2e suites (10 min 46 s) 12 passed; analysis failed on one aborted `/api/openings` request (see below), and passed twice after the fix.

---

## Fixed in round 1

### Architecture (Claude)

| Findings | Change |
|---|---|
| R2-02, R8-02 (Do first #1) | `index.ClockOf` is the only parser for TimeControl. Rows carry `base` and `inc` in seconds, and `words.js` and Analyse read those numbers instead of the tag. Chess.com's `"600"` now gets clock facts. |
| R8-03, R7-03, R2-03 (Do first #9) | There is one rule for "your side", in `index` (`mySide`, `Mark`). It is sent as `row.you` (`white`/`black`/`both`/`""`), and the Library, Progress (including its account counts) and the accuracy column use it. |
| R6-06, R7-02 | `SITES`, `ACTIVE`, `ENDED`, `keyOf`, `syncedWords`/`syncedToast` and `mmss` moved from `views/players.js` to `web/accounts.js`. A view never imports another view, apart from `sync.js`. |
| R8-32, R8-33, R6-04, R4-10, R6-10, R4-01, R3-04, R4-12, R8-28, R2-25 (Do first #12) | ARCHITECTURE intro and Rules 2, 7, 28, 39, 40, 41, 49, 51 and 52; the Row shape, parts list, cache paragraph and Testing section; README status; TRANSLATING (folder names must be language tags). |

The index cache version rose to 7, so an existing cache is rebuilt once.

### Engine and PGN (G1)

| Findings | Change |
|---|---|
| R3-01 (Do first #4) | The install holds both slots and cancels both searches. If they don't stop within 30 s, the install fails and the old engine stays. `Close` waits while files are being swapped. |
| R3-02 (Do first #5) | `UseCustom` and `ResetCustom` return `ErrBusy` during an install, which the server answers with 409. |
| R3-06 | At start, `.old-*` is restored when it is the only engine left, instead of being deleted. |
| R3-08 | Tar extraction accepts only regular files (no hardlinks). |
| R3-09 | Cancellation wins over a buffered `bestmove`. |
| R3-10 | The engine's FEN check needs exactly six fields. |
| R1-05 (Do first #3) | `CheckFEN` uses a pseudo-legal attack test, so a pinned checker counts. |
| R1-02 (Do first #10) | A decisive movetext result beats `[Result "*"]`. |

### Index (G2)

| Findings | Change |
|---|---|
| R2-01, R2-12 (Do first #8) | Readers take a snapshot under `RLock` with `defer`, so a panic can't leave the lock held. |
| R2-07 | Each loaded cache entry is validated (`entry.valid()`); a bad one is re-read from its file. |
| R2-04 | Progress works on that snapshot outside the lock. |
| R2-06 | The cache is saved after 10 quiet seconds, not every 2 s. |
| R2-08 | Import, search-add and sync pass the parsed game to `RefreshGame`, so it isn't parsed a second time. |
| R2-09 | An error from `ListAnalyses` keeps the cached analyses. |
| R7-04, Go half (Do first #6) | `Openings.Table` starts as `[]`, never `null`. |
| — | Clock bins need both sides' slices. |

### Server and sync (G3)

| Findings | Change |
|---|---|
| R4-06 | Player lookup holds the sync (`lookupMu` + `Hold`), so only one request goes to Lichess at a time. |
| R4-07, R4-08 | Guards against stale state; the newest run wins. |
| R4-05 | `LoadMeta` errors are no longer discarded. |
| R4-09 | The socket is closed once, with 1001 at shutdown. |
| R4-02, R4-19 | `analyse-all` refuses unknown fields, and bodies refuse trailing data. |
| R4-22 | Security headers are set before the foreign-Host 403. |
| R8-04 | `search/add` checks ids against a set (the finding was downgraded to low). |

### UI shell, board and graph (G4)

| Findings | Change |
|---|---|
| R5-01 (Do first #7) | The router catches errors from `cleanup()` and `render()`, and shows `app.viewFailed`. |
| R5-03 | `cycle` checks that the save worked before it toasts. |
| R8-01, R5-16 | `evalbar.js` has one clamped `winPct`, which matches Go. |
| R8-07, R5-17, R6-19 | `evalScore` is the only place mate scores are decoded; evalgraph and Analyse use it. |
| R5-04 | A drag measures the board once. |
| R5-08 | `tryMove` carries a sequence number. |
| R5-06 | The phase bands start at the move's own position, not half a ply late. |
| R5-07 | `parseFen` is strict. |
| R5-34 | The engine licence link must be https. |
| R5-02 | The comment now says the stricter rule is deliberate. |

### Game views (G5)

| Findings | Change |
|---|---|
| R6-05 (Do first #2) | `send()` refuses while the window is replaced, and `onStopped` clears the 120 ms timer. |
| R6-02, R6-03, R6-08 (Do first #11) | Delete, playsetup start/resume and the sync queue drop answers that arrive after the view has moved on. |
| R6-01 | Play's `replay()` is guarded. |
| R6-07 | The free board and Paste FEN use `checkPosition`, which checks castling rights. |
| R6-14, R6-15, R6-16 | Waits that never ended, and untracked timers, are cleaned up. |
| R8-06, JS half | Analyse checks the ending with `has()`. |
| — | Settings handles the 409 during an install and disables its controls. |

### Library and Progress views (G6)

| Findings | Change |
|---|---|
| R7-01 (Do first #11) | Search results carry a sequence number (`resultsSeq`). |
| R7-08, R7-21 | Library `again()`/More and the queue carry sequence numbers. |
| R7-04, JS half | The year in review copes with an empty table. |
| R7-05 | Escape no longer commits a half-typed date. |
| R7-06 | Typed dates replace history entries instead of adding them. |
| R7-07 | Progress panels abort their old requests when filters change. |
| R7-19 | The compare busy state clears after an error. |
| R7-22 | A failed star is reverted. |
| R7-27 | Progress clears old data on an error (`failed()`). |

### Tests and i18n (G7)

| Findings | Change |
|---|---|
| R8-05 | The catalog test checks holes in singular and every plural form. |
| R8-06, test | A test checks that every ending and speed has its catalog words; month and weekday lists are counted. |
| R8-24 | Dead `sync` keys were removed, and `library.import.single` replaces the literal `.one` key. |
| R8-25 | Language folders must be valid tags (checked in the test). |
| R8-27, part | Each e2e suite has a timeout (`E2E_SUITE_TIMEOUT_MS`, 15 min by default). |
| R8-29 | `library.test.js` fails on any response of 400 or above. |

---

## Changed after review (round 1)

- **R4-11 was reverted.** G3 moved the throttle's broadcast out of its lock, which let a sync's "paused" message overtake a search's. The original send under the lock is back, with a comment that message order depends on it.
- **`TestSearchPausesSync` was fixed.** It had a race of its own, expecting one message order, and now accepts either.
- **Behaviour change:** reinstalling Stockfish during Analyse all ends the rest of the queue with an error (the existing "engine gone" path), instead of running on replaced files.

---

## Round 2: small bugs

### Go (G8)

| Findings | Change |
|---|---|
| R1-08 | Finishing a game remembers the last 32 finished games, not one. Finishing A, then B, then A again returns A's id instead of saving A twice. |
| R1-06 | `DeleteGame` moves the analysis first. If the game can't be moved, the analysis is put back, so a failure never leaves an orphaned analysis or a game missing from disk but still in the index. |
| R1-07 | A broken `play/current.json` is set aside under a unique name. A failed rename is returned instead of ignored. |
| R1-16 | Clearing the current game and deleting a game sync their folders. |
| R1-11 | Local ids use `crypto/rand.Text` (unbiased, never fails). The id comment now lists Chess.com ids. |
| R3-11 | A broken `engine.json` that can't be set aside is reported as an engine error, instead of silently counting as no engine. |
| R3-13 | The idle check waits for the slot instead of giving up, so a timer that fires during a search or install still stops the idle process afterwards. |
| R3-17 | `startProc` closes stdin when the stdout pipe fails. |
| R4-04 | `/api/search` results are marked with `index.Mark`, so `mine` and `you` are set. |
| R4-20 | Chess.com's Retry-After wait uses a timer that is stopped when the context ends. |
| R2-10 | The Progress date filter uses the browser-zone day the charts show, not the UTC tag date. The Library's date filter keeps the tag date, because that is the date its table shows. |
| R2-11 | An analysis counts only when it has one ply per mainline move. The win % loop uses the same check. |
| R2-28 | `matePiece` reads the promoted piece (`d8=Q#` counts as a queen mate) and a castling mate's rook. |

New and extended tests:
- store: `TestFinishPlayOnce` (A, B, A), `TestBrokenPlayFileIsSetAside` (two in one second).
- engine: `TestBrokenConfThatCantBeSetAside`, `TestIdleStopAfterBusyTimer`.
- index: `TestAnalysisPlyCountIsChecked`, `TestMatePiece`, and local-day date filters in `TestProgress`.
- server: `TestSearchRoutes` checks `mine` and `you`.

### Browser (G9)

| Findings | Change |
|---|---|
| R7-18 | The Progress calendar takes "today" from the server (`p.today`, the browser-zone day), not from a UTC day. |
| R5-33 | The install dialog starts polling again when the socket closes mid-install. |
| R5-36 | Empty trailing route parts are dropped, so `#/analyse/` is the free board, not game `""`. |
| R7-25 | "Then and now" in the Progress header is a button that scrolls to the section and opens its menu, as `n` does, instead of an `#anchor` that replaced the route. |
| R7-23 | Library filters from the address are checked: speed, source, result (against the words the current player filter offers) and dates (through `typedDate`). Bad values are dropped. |
| R7-20 | The shift-click anchor is reset whenever the rows are replaced (sort, reverse, reload). |

### Changed after review (round 2)

- **R1-06:** G8 moved the game first and returned an error if the analysis couldn't follow. That left the game in the trash but still in the index. Claude changed the order (analysis first, put back on failure).
- **R2-10:** Progress built each game's chart data before the cheap filters. Claude moved it after them.
- **R1-07:** the set-aside stamp uses local time, matching the other `.broken-<time>` names.
- **Docs:** ARCHITECTURE's analysis line now says an analysis with another number of plies than its game counts as none.
- **Explorer scroll (found by the e2e run):** the search suite's "Other games scrolled to" check failed after round 1, every time. Three causes overlapped:
  - Round 1 made `/api/players` answer sooner, so Explore other games scrolled before anything was drawn under the form, and the page was too short for the heading to reach the top.
  - The scroll ran during the view's entrance, which slides the page up 0.625rem, so the heading ended up 10 px under the bar. This bug was already in the code before round 1.
  - The test added an account to Live sync just before it navigated, and that sync's line changed height after the scroll.

  The fixes:
  - `.sy-find` is at least a screen tall, so its heading can always reach the top.
  - `explore()` scrolls after the entrance animation ends.
  - The test waits for the account's first sync to end before it navigates.

---

## Round 3: tests and Progress

### Progress (Claude)

Claude did this work in a separate worktree, so the agents' browser runs kept building a working app.

| Findings | Change |
|---|---|
| R2-22 | `progress.go` (1,828 lines) is split by section, as the tab's JS modules split them: `progress.go` keeps the query, the answer's types, the games and the main loop (820 lines); `progresstime.go` has ratings, eras, the calendar and sessions; `progressgames.go` has openings, opponents and how games were decided; `progressplay.go` has accuracy, the clock, style, habits, milestones and bots. One `Record` type counts wins, draws and losses for opening rows, rivals and bots, instead of three copies of the same switch. |
| R2-05, in part | A new benchmark (`BenchmarkProgress`, 50,000 made-up games) and its profile led to these fixes: the game sort no longer compares two strings on every step (`cmp.Or` evaluates all its arguments); upsets keep a top 5 instead of sorting every win and loss; games point at their entry's row (published entries are never changed) and are allocated in blocks of 1,024; style no longer allocates a map per game; ratings, milestones and rivals no longer build a string per game. Per answer: 200,500 allocations down to 2,155, 44 MB down to 22 MB, and about 25–35 % faster (timed on a busy Pi). |
| R2-18 | `milestones`' unused parameter is removed. |

`TestDumpProgress` (`PROGRESS_DUMP=<file>`) writes the answers to six queries on two libraries as JSON. The answers are identical to round 2's (commit 05a25d8), apart from one random game id.

**Not done:** fusing the sections into one pass over the games. The profile now shows the time spread over about 15 section loops, each re-reading every game's row and facts. Fusing them would rewrite about 1,400 lines and might save another third.

### e2e harness and sleeps (E1–E4)

| Findings | Change |
|---|---|
| R8-30 | `test/e2e/lib.js` holds what every suite copied: `ok`/`done`, `launch`, `watch` (the errors a suite fails on, with its expected refusals), `api`/`request`, `shot`, `wait`, and one each of `until`, `frames` and `still` (every finite animation ended; endless ones, like a waiting bar, are ignored). All 13 suites use it. |
| R8-27 | `run.js` gives each group its own port, and `node run.js tour` says that it runs library too. Each fixed sleep was replaced by a wait for what the next check needs: the DOM state, the page's request, the server's state, or the end of an animation. |

| Suite | Fixed sleeps before → after | Wall time before → after |
|---|---|---|
| board | 25 → 0 (two step-rate timers kept) | 51 s → 50 s |
| graph | 15 → 1 (a negative check) | — |
| play | 53 → 0 | 107 s → 108 s |
| bot | 52 → 1 (a negative check) | 76 s → 56 s |
| library + tour | 126 → 2 (step rates) | 159 s → 91 s |
| lang | 10 → 0 | 35 s → 37 s |
| sync | 14 → 0 | 31 s → 28 s |
| search | 21 → 2 (negative checks) | 38 s → 28 s |
| progress | 22 → 0 | 23 s → 19 s |
| engine | 46 → 8 (a key-repeat burst, two polls, five negative checks) | 54 s → 49 s |
| analysis | 64 → 0 | 78 s → 72 s |
| accuracy | 40 → 1 (a delayed response the test makes on purpose) | 86 s → 104 s |

A sleep is kept only where the time is what's checked: a step rate, or nothing happening within it. Every suite has as many `ok` lines as before.

Moving the suites onto `lib.js` left four slips: a name not taken from `launch()` (library), local variables shadowing `done()` (accuracy, analysis), and an array named `frames` (engine). The agents who ran those suites fixed them.

Two timing effects the new waits had to handle, neither an app bug:
- A `live.info` already sent can arrive just after `live.stop`, so the engine suite waits for the lines to go quiet before a negative check.
- The accuracy setting's checkbox redraws just after `/api/settings` already reports the new value.

### Go tests for rules that had none (G10)

| Rule | Test |
|---|---|
| 37 | `TestResources`: the thread and hash split as a table (the machine default, 1 to 12 threads, hash 0 to 1,024, negative values, the floors). |
| 33 | `TestStopTimeoutKills`: an engine that ignores `stop` is killed after `stopTimeout`. |
| 39 | `TestInstallHoldTimeoutWhenSearchWontStop`: if a search won't stop, the install fails with `errReplaceOld` and the working engine stays. |
| 2 | `TestIDListBodyLimit`: an id-list body just under 8 MiB is accepted, and one just over gets 413. |
| 34 | `TestIllegalEngineMoveIs500`: an engine answering an illegal move gets 500 on bot-move and on hint. |

Use/Reset during an install was already covered (`TestUseResetBusyDuringInstall`, round 1). The new engine tests use the test binary itself as an engine that ignores `stop`, and the existing `stopTimeout`/`holdTimeout` variables; no seam was added to app code. Each test was checked to fail when its behaviour is broken.

---

## Round 4: structure and cleanup

### `analyse.js` split (Claude)

| Findings | Change |
|---|---|
| R6-09 | `views/analyse.js` (1,545 lines) is the view: the board and the cursor, the variation, previewing a line, the players' strips, the opening and the Book tab, star, delete and the keys (about 880 lines). The live engine is `views/analyselive.js` (`LiveEngine`: the eval bar, the Engine tab's panel and its on/off box, its own state machine over the socket, the engine's arrows). Game analysis is `views/analysereview.js` (`Review`: the depth switch, the job on the queue, the graph's data and move times, the summary, the slip and its better line, n / p, the export). Both are drawn into the view's page and read its cursor; `LiveEngine` gets a few callbacks, `Review` reads the view directly. No behaviour changed. |

The review suggested `analysis/live.js` and `analysis/review.js`, but ARCHITECTURE says `analysis/` knows nothing about the server or the socket, so the two modules sit beside `analyse.js` instead, as Progress's do beside `progress.js`.

### Go (S1, S5)

| Findings | Change |
|---|---|
| R3-15, R1-24 | `internal/fsutil`: one atomic write and one broken-file set-aside (`.broken-<time>`, `-2`, `-3` … when taken), used by the store and the engine. |
| R2-21 | `/api/stats/accuracy` and `index.AccuracyPoints` are gone (nothing called them). |
| R3-16, R1-19, R4-13, R3-12, R5-10 | Unused exports, decoded-but-unread fields and dead branches removed (`analysis.LabelNames`, `engine.Asset.String`, `msg.Key`, `openings.Lookup/Book`, the Lichess and Chess.com fields, `web.Files`, …). Kept, because something uses them: `GamesOptions.Max` (R4-27), `pgn.Write`, `openings.Err`, `store.Sites/Opponents`. |
| R1-18 | Favourites that are already as asked don't rewrite `library.json`. |
| R2-36 | `readAll` starts no goroutines with nothing to read. |
| R3-14 | `pgn.MoveNumber`, `EscapeTag` and `Wrap` are exported, and `analysis`'s annotated PGN uses them (byte-identical output). |
| R1-13, R1-14, R4-17, R8-17 | One `listFiles` in the store; one `useragent.ContactOK` (which also refuses `"`); one game-file parser in the server; JSON tags on `engine.Asset` instead of a copy. |
| R2-13, R8-09 | `openings.Family`, `ECOLike` and `Match` are the one rule for an opening's family and word match (index, suggest, Progress). |
| R4-14, R4-15, R4-25 | `syncer.Now` and `syncer.WakeAfter` are shared by the sync and the search; the waiting state is set under the same lock that checks the run hasn't ended. |
| R4-16 | `chesscom.LibraryID` is the one Chess.com id and variant check. |
| R2-15 | One `eachHit` loop for `Query` and `Match`. |

### Browser (S2, S4)

| Findings | Change |
|---|---|
| R7-16, R5-27, R6-26, R7-17 | Dead exports, CSS and classes removed. (R8-24's keys were already gone.) |
| R7-10, R7-11, R8-11, R5-22, R7-12, R7-32 | `words.js` owns speed names, month and weekday names (`app.monthsLong` replaces Players' `Intl` months, so the language's words are used), `shortDate`, the score boxes and `movesOf` (a row without a count no longer shows `NaN`). Analyse keeps its lowercase speed words, which sit mid-line. |
| R7-13, R7-14, R8-15 | `web/format.js`: `clamp`, `round1`/`round2` and a monotone curve's tangents. |
| R7-15 | `wdlBar` and `moveHist` are in `progresskit.js`. |
| R6-17 | `ui.js` `stored` is the one localStorage guard. |
| R6-18 | Analyse's depth uses `state.js` `PRESETS`; the six `analyse.preset*` keys are gone (the depth tooltip's note now reads "fastest", as in Settings). |
| R6-20 | `position.js` `replayLine` replays UCI moves as far as they're legal (Play and Analyse). |
| R8-16 | `engine.js` `mb` is the one MB format. |
| R5-18 | `web/analysis/evalgeom.js` holds the eval graph's geometry (scales, paths, ticks, bands, crowding; no DOM); the graph suite's pixels are unchanged. |
| R7-31 | `.an-pbar` and its keyframes moved to `theme.css`. |
| R5-25 | Stale comments in `app.js`, `theme.css`, `socket.js`, `state.js`. `#top-mid` stays: the tight top bar still measures it, and two suites check it. |

### Server ↔ browser contracts (S3)

| Findings | Change |
|---|---|
| R8-20 | The socket's `queue` message says `queuedCount` (HTTP keeps the ids in `queued`); `web/queue.js` `queueShape` is the one "ask again when the shape changes" rule for the Library and Analyse. |
| R8-13, R8-14 | `/api/info` sends `bot: {minElo, maxElo, waitMin, waitMax, clockShare}` from the server's constants; Play's slider and the bot's wait are built from it. |
| R8-12 | Progress's charts take the bin counts from the data, and the catalog test ties the bin words to `index.Stretches` and `ClockBins`. |
| R8-08, part | `live.info` no longer sends `seldepth`, `nodes`, `nps` or each line's `depth`. Kept, because the docs promise them or tests check them: `Game.tags/source`, `plies[].eval`, `Row.event/site/termination`, the engine Status's `threads/hashMB/asset`, the players' `added/cursor/month`, the sync and search counts, and the analysis file's fields. |
| — | `TestProgressTwoPlayerLocalGame`: a game for two here is yours on both sides, and Progress leaves it out of "you" and the local tab. |

### Rules 13, 14 and 20 (S3, S4)

| Findings | Change |
|---|---|
| R7-24, Library | The star's tooltip names `f`; the page checkbox is `b`, Unfavourite `u`, the Favourites filter `v`; the sort tips use `withKey`. |
| R6-22 | Play's failed-finish `[ Try again ]` is `w`. |
| R6-24 | Analyse's depth switch steps with ← → ↑ ↓ Home End while it has focus (the moves' keys don't fire); a click on it gives the keys back to the moves. `theme.css` documents it as the segmented look. |
| R7-26 | The Explorer's speed chips are documented in `theme.css` as the multi-select look. |
| R8-21 | `analyse.review.byNoDate` replaces stripping a translated `" · "`. |
| R8-22, R5-23 | Library's delete sentence is one key; Progress's lists use `Intl.ListFormat`; Home, the Explorer, Players and Import join parts with `app.listSep`; the eval graph's marks sentence is its own hidden element with an `Intl.ListFormat` list. |
| R5-13, R5-24 | The board's `aria-roledescription` is translated; `index.html` has no English before app.js fills it. |

### Changed after review (round 4)

- S3 left fallbacks for the bot's numbers in `play.js` and `playsetup.js`, a second copy of the server's values. Claude removed them: `app.js` has `S.info` before any view draws.
- S3 added `library.import.sep` and S4 `app.listSep`, both `" · "`. Import uses `app.listSep` now.
- Claude moved the two Analyse modules from `analysis/` to `views/` (see above).

---

## Round 5: the last low findings

### Go (F1)

| Findings | Change |
|---|---|
| R1-09 | The Variant tag is trimmed before it's read, so `[Variant "Standard "]` isn't refused. |
| R1-10 | A chunk with no tags and no moves isn't a game, even with a result: `1-0\n1-0` imports nothing. |
| R1-25 | `fsutil.WriteAtomic` keeps an existing file's mode (a new one is 0644), and fsyncs the parent of a folder it had to make. |
| R3-07 | `analysis.Pass` checks the start with `pgn.CheckFEN` itself (a test's stalemate fixture turned out to be an impossible position and was replaced). |
| R3-18 | The static-exchange check sees en passant. A king capturing onto a defended square can't happen: the chess library offers only legal moves, which a probe over 300 random games confirmed. |

### Browser (F2, F3)

| Findings | Change |
|---|---|
| R5-11 | `menuButton`'s menu is `role="menu"` with `menuitem`s; dropdowns stay listboxes. |
| R5-12 | The move list's mainline is one tab stop (the current move; Analyse's ← → move it) and each variation move can be reached with Tab. Arrow keys inside the list were tried and dropped: they took ← → from a preview. |
| R5-14 | The board caches its box (a resize or a scroll clears it, a drag's start reads it again); interrupted animations use that size. |
| R8-23 | Scores in the engine panel, the eval bar and the graph, and Import's counts, are written in the language's own numbers (`+0,34` in German). SVG numbers stay as they were. |
| R6-21 | `dialog()` has an `enter` option for its default action; Import uses it instead of clicking the dialog's button. |
| R6-25 | The guide lists the keys from the registry (`keyList`), grouped as `?` groups them; the copied table and its catalog keys are gone. |
| R6-23 | At phone width the label counts' column names are hidden visually only, so screen readers still have them. |
| R7-24, rest | Keys for the Explorer's speed chips (`f`), Select all (`*`), None (`n`), Add (`p`), Take back and Clear (Backspace, Delete), and in Progress for the openings' rows (`p`), the rivals (`v`), the sunburst (`u`, its arcs now focusable, Enter or Space opens one) and the milestones' All (`k`). |
| R7-28 | Six Progress panels that could draw empty now say why (`progress.quiet.*`). |
| R7-30 | Progress's `fill()` is about 25 lines and one builder per section; the page's markup is the same. |

**The analysis suite's aborted request.** The full run failed once on `/api/openings … net::ERR_ABORTED` (S4 had seen it once in round 4). The Book tab's lookup was still on its way when the suite reloaded the page, so the browser aborted it. The app takes a failed lookup as no answer, so it was never an app bug; the suite's waits are faster since round 3, which makes the race likelier. The suite now expects that one abort.

F3 also reported the Library's Ctrl+A as unreachable through `key()`. It isn't: `library.js` handles it with its own listener, and the `key()` entry is there so `?` lists it. Nothing was changed.

---

## Deferred

**Larger refactors**
- R2-05, rest: one pass over the games in Progress (see round 3).

**Not changed yet**
- R1-01 was rejected (see README).
- The live engine has no confirmation of `live.stop`, so a `live.info` already on its way can arrive just after it (the e2e suite waits for the lines to go quiet). Harmless today: the view drops info for a position it no longer asked about.
- R8-08, rest: the fields listed above as kept.

**Tests still missing (R8)**
- The server's 409 for Use/Reset during an install. The engine level is tested; the server level would need a download seam in `server.New`.

**Low findings and nits**
- Nits no round took up (the README's §5 nits and the reviewers' remaining nit-level notes), and the lows the README marked as rejected or downgraded.
