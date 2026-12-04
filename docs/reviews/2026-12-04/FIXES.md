# Fixes and deferred findings

Fixes for this review landed on branch `code-improve` in two rounds (2026-12-04):

- **Round 1** (commit 2d6657d): every medium finding except the four listed under Deferred, all 12 "Do first" items, and the cheap safety fixes near them.
- **Round 2:** 19 small bugs that were still open, mostly low findings. See [Round 2](#round-2-small-bugs).

The other low findings and nits are left for later.

**Who did what:**
- Claude did the architectural changes and the docs.
- OpenCode SubQ Savant 1.4 (`high`) agents did the rest: seven groups in round 1 and two in round 2, with at most two running at once. Claude checked every change.

**Testing:**
- Round 1: `go vet ./...` was clean, `go test -p 1 ./...` passed, and all 13 e2e suites passed.
- Round 2: `go vet ./...` was clean, `go test -p 1 ./...` passed, and the affected e2e suites passed: library, progress, engine, search, sync, play and analysis.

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

## Deferred

**Larger refactors**
- R6-09: split `analyse.js` (live-engine module, review module, view).
- R2-05, R2-22: one pass over the games in Progress, and `progress.go` split by section.
- R5-18: geometry out of `evalgraph.js`.
- R3-15, R1-24: an `internal/fsutil` package for atomic writes and broken-file set-aside.
- R8-27 (rest), R8-30: replace the ~200 fixed e2e sleeps, give each suite its own port, and add a shared `test/e2e/lib.js`.

**Contracts between server and browser**
- R8-08: fields that are sent but never read.
- R8-12: Go bin constants vs JS labels.
- R8-13, R8-14: bot Elo range and timing.
- R8-20: `queued` is a number on the socket and an array over HTTP.

**Not changed yet**
- R1-01 was rejected (see README).
- R3-07: `analysis.Pass` relies on the server's `CheckFEN`.

**Low findings and nits**
- The shared-helper merges in README §3 (month and speed names, `shortDate`, `f1`/`clamp`, localStorage guard, presets, UCI replay and others).
- The dead code in §2.
- The Rule 13, 14 and 20 polish.
- The low items in §5 that neither round covered (for example R1-09, R1-10, R1-25, R3-18, R5-11, R5-12, R7-28, R8-23).
