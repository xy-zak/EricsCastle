# Eric's Castle: combined code review

Branch `progress-home` @ c521f87, 2026-12-04. Eight read-only reviewers (OpenCode SubQ Savant 1.4, `high`), each covering one area, with R8 covering what falls between the areas. No files were changed; `git status` was clean after every run.

They reported 253 findings: about 40 medium, roughly 110 low, and the rest nits. None were high. Below they are merged, with duplicates folded together. **Checked** means I read the code myself (and, for R1-05, ran it). **Rejected** and **Downgraded** are my calls after checking. Unmarked findings are as the reviewer reported them and haven't been checked.

**Status:** closed. The fixes landed on branch `code-improve` (2026-12-04 and 05); what was left over was taken up by the [2026-12-12 review](../2026-12-12/README.md).

Full reports, as each reviewer wrote them: [R1 data layer](R1-data-layer.md) · [R2 index & Progress](R2-index-progress.md) · [R3 engine & analysis](R3-engine-analysis.md) · [R4 server & network](R4-server-network.md) · [R5 UI shell, board, graph](R5-ui-shell-board-graph.md) · [R6 game-screen views](R6-game-views.md) · [R7 library & progress views](R7-library-progress-views.md) · [R8 cross-cutting](R8-cross-cutting.md).

---

## Do first

| # | What | Where | Status |
|---|---|---|---|
| 1 | Chess.com games with no increment (`TimeControl "600"`) get **no clock facts** in Progress (time spent, low clock, clock bins, time trouble). `baseInc` requires a `+`. TimeControl is parsed five different ways across Go and JS. | `internal/index/facts.go:343`, `row.go:382`, `web/words.js:52`, `web/views/analyse.js:614,964` (R2-02, R8-02) | Checked |
| 2 | A window that was just **replaced can take the live engine back** by itself: the 120 ms timer isn't cleared in `onStopped`, and `send()` resets "replaced". This breaks Rule 36. | `web/views/analyse.js:760,830` (R6-05) | Checked |
| 3 | `CheckFEN` misses a check given by a **pinned piece**, so an impossible position reaches Stockfish. This breaks Rule 34. Ran: `2r5/8/8/8/8/4k3/2N5/2K5 w - - 0 1` passes. | `internal/pgn/moves.go:120` (R1-05) | Checked (ran it) |
| 4 | Reinstalling Stockfish **replaces the engine folder after 30 s whether or not the work process was stopped**. Only the live search is cancelled, so a Deep pass keeps running on deleted files (Linux), or the replace fails (Windows). `Close` can also exit mid-replace. | `internal/engine/install.go:153`, `engine.go:656` (R3-01) | Checked |
| 5 | `UseCustom`/`ResetCustom` **don't refuse during an install**, so the documented 409 never happens (the server branch for it is dead). A reset can be undone by the install, or point `engine.json` at files the install then deletes. | `internal/engine/engine.go:327,370`, `internal/server/engine.go:110` (R3-02) | Checked |
| 6 | The year in review **hangs on "Loading…"** when no game in the year has an opening family: `Openings.Table` is nil, so the API sends `null`, and `table[0]` throws. | `internal/index/progress.go:1187`, `web/views/progressstory.js:26` (R7-04) | Checked |
| 7 | The router has **no error isolation**: a throwing `cleanup()` blocks every later navigation, and a throwing `render()` leaves `#view` empty and won't retry. | `web/app.js:104-133` (R5-01) | Checked |
| 8 | The index's read lock is **released without `defer`** in Query/Progress/stats/suggest/Scan, and the cache is trusted on load (lengths are never checked). One bad `cache/index.json` causes a panic that leaves the lock held, and then indexing and shutdown hang. | `internal/index/query.go:185`, `progress.go:559`, `stats.go:14,66`, `index.go:114,155` (R2-01, R2-07, R2-12) | Checked (structure) |
| 9 | **"Whose side is yours" has four implementations** that disagree on games played here: Go says both non-bot sides, the Library JS only a side whose name is yours or whose opponent is a bot. Accuracy bold, the label facet and the accuracy sort all disagree. | `internal/index/query.go:278-306,382`, `progress.go:523`, `stats.go:76`, `web/views/library.js:1026` (R7-03, R8-03, R2-03) | Checked |
| 10 | `[Result "*"]` **beats a decisive movetext result**, so a finished import is stored as unfinished and left out of Progress. | `internal/pgn/parse.go:173` (R1-02) | Checked |
| 11 | Async answers applied after the view moved on: Analyse's delete still runs `keep(null)` and goes to the Library after you've left (R6-02, checked); Other games' `load()` and `fetch()` interleave and silently skip rows (R7-01, checked); Library `again()` vs More (R7-08); `syncQueue` and `loadQueue` have no sequence number (R6-08, R7-21); playsetup `start()`/`resume` (R6-03). | `web/views/analyse.js:1339`, `search.js:438-502`, `library.js:217,760`, `playsetup.js:230` | Partly checked |
| 12 | The docs are a milestone or two behind: README says "M0–M3 are done", and the ARCHITECTURE intro stops at M4. Rules 49, 51 and 52 describe old behaviour. Rule 2 misses the 8 MiB id-list limit. Rule 40's 3 s is really about 13 s. | `README.md:9`, `docs/ARCHITECTURE.md:3` (R8-32/33, R4-01, R4-10, R6-04, R3-04/R4-12) | Checked (README, intro) |

---

## 1 · Architecture and doc drift

**Code breaks a rule**
- Rule 36: a replaced window takes the engine back. See Do first #2 (R6-05).
- Rule 34: `CheckFEN` misses a pinned checker (R1-05). The engine's own FEN check only needs ≥4 fields, so `... moves e2e4` gets through (R3-10). `analysis.Pass` relies on the server having run `CheckFEN` (R3-07).
- Rule 39: the old engine is replaced without both processes stopped (R3-01).
- Rule 12: typed dates in the Library and Progress push history instead of replacing it (R7-06).
- Rule 24: board animations use `fill: forwards/both` (R5-05). Rule 23: the board is measured outside a drag, and px/rem appear inside it (R5-14, R5-15).
- Rule 13: the speed chips (Explorer) and the depth radiogroup (Analyse) are extra control looks (R7-26, R6-24). `.an-pbar` lives in `analyse.css` but is shared (R7-31).
- Rule 14: actions without keys: Library page checkbox, Unfavourite, the Favourites filter, Explorer chips/Select all/Add, Progress clickables, Play's Try again (R7-24, R6-22).
- Rule 20: sentences joined from translated pieces (`library.js:978`, `home.js:100`, `evalgraph.js:319`, analyse's `.replace(/ · $/, "")`), English `aria-roledescription` and pre-JS `index.html` text (R8-21/22, R5-13, R5-23, R5-24).
- Rule 41: Home and the Library open the socket for sync and queue lines. Either the rule or the code should change (R6-10). The socket also never closes once opened (R5-32).
- Dependency rule: five views import `players.js`, which is a view (R6-06, R7-02). Move `SITES`, `ENDED`, `mmss`, `keyOf` and `syncedWords/Toast` to a shared module under `web/`.
- Rule 11, small leftovers: Progress panels' AbortControllers aren't aborted when filters change (R7-07); untracked timer/rAF in Analyse and the Library (R6-16, R7-09); Home's and Play's waits that never resolve (R6-14, R6-15); leaving arrows aren't removed when cancelled (R5-20).

**The doc says something the code no longer does**
- README status and ARCHITECTURE intro (R8-32/33). PLAN's layout and dependency block describes a different repo, and names `docs/NETWORK.md` and `internal/play/` (R8-34, R8-37). The download size is given as 76 vs 80 MB (R8-38).
- Rule 2: id-list routes take 8 MiB (R4-01). `analyse-all` silently drops unknown fields (R4-02).
- Rule 40: `srv.Close()` can take about 13 s (R3-04, R4-12).
- Rule 48 / WS table: a running bulk job sends `cancelled`, a queued one doesn't (R3-05). WS `queue` carries the full `points` array (R3-03, R4-03), and `queued` is a number on the socket but an array over HTTP (R8-20).
- Rule 49 omits synced games from auto-analyse (R4-10). Rules 51/52 describe the old `Analyse again ⌄` menu and separate sections, while the tests assert the new layout (R6-04).
- API table: import answers 200 with errors when every game is broken, not 400 (R8-18). `Row.date` can be `"2026.??.??"` (R2-24, R8-18). Hint can return 503/504 (R8-19). Bot-move's 1000-move cap isn't documented (R4-23).
- Parts list: missing `web/i18n.go`, `index/stats.go`, `server/os.go`, `pages.go`, `syncer/sites.go`, `web/img/icon.svg`, `fakesites.js`. The `ui.js` line is incomplete. `app.find` doesn't exist (R5-26, R8-34, R8-35). Rule 59's Facts list omits `At`/`Open` (R2-23). The Testing section omits `progress_test.go` and the `lang` e2e suite (R2-25, R8-28).
- Stale comments: `#top-mid` in `app.js` and `theme.css`, `socket.js`'s message list, `state.js` (no `home`, no `contact`), the `evalgraph` data shape, `store/ids.go` "three kinds" (R5-25, R8-36, R1-12). `openings.Suggest("")` isn't families-only (R1-15).

---

## 2 · Minimalism and dead code

- Unused routes and functions: `/api/stats/accuracy` + `AccuracyPoints` (no UI consumer since the Library chart went) (R2-21); `web.Files` (R5-10, R8-40); `GamesOptions.Max` (R4-27); `milestones(…, series)` parameter (R2-18).
- Unused exports: `analysis.LabelNames`, `engine.Asset.String` (R3-16); `msg.Key`, `pgn.Write`, `openings.Lookup/Book/Err`, `store.Sites/Opponents` (R1-19); `progresskit` `monthStart/smooth/RES/resClass` (R7-16); `ARROW_COLOURS`, `spring`, `strengthOpacity`, `barValue` (R5-27); playsetup `ELO/STOPS/botName` (R6-26).
- Parsed but never read: `lichess.Rating.Prov`, `Profile.Games`, `chesscom.Game.Accuracies/TimeClass` (R4-13). Sent but never read by the UI: many fields in Game, Engine status, live.info, sync, search, players and analysis (R8-08, table below).
- Dead CSS: `.c-res` and the `.lib-chart*` block; `mi-fam` and `mi-you` have no CSS (R7-17).
- Dead catalog keys: `sync.key.step`, `sync.pos.start`, `sync.res.h`. `library.import.one` is used as a plain key (R8-24).
- Small dead branches: `Weights` guard, `Build`'s `w := 1.0`, `installDir` var, `maxDownload` var (R3-12). `SetFavourite` rewrites `library.json` even when nothing changed (R1-18). `readAll` starts goroutines with nothing to do (R2-36).
- Large files: `analyse.js` 1.5k lines → live-engine module + review module + view (R6-09). `progress.go` 1.8k lines → one file per section plus a shared W/D/L tally (R2-22). `evalgraph.js` 757 lines → pure geometry module (R5-18). `progress.js fill()` 117 lines (R7-30).

---

## 3 · Shared helpers: one owner per rule

| Rule / helper | Copies | Suggested owner |
|---|---|---|
| TimeControl parsing | `index/row.go:382` (Speed), `index/facts.go:343` (baseInc), `words.js:52`, `analyse.js:614,964` | `index` (or `pgn`); the UI gets numbers from the server (R8-02) |
| Whose side is yours | `index/query.go` (sides, mySide, mine), `progress.go:523`, `stats.go:76`, `library.js:1026` | `index`; send it on the row (R8-03) |
| Win % curve | `analysis/maths.go:54` (clamped), `evalbar.js:14` (**no clamp**, checked: cp 2000 → 99.9 % vs 97.5 %), `evalgraph.js:42` | `maths.go`; one clamped JS `winPct` (R8-01, R5-16) |
| Mate as cp | `maths.go:30`, `annotate.go:134`, `evalgraph.js:40,78`, `analyse.js:1460` and `:813` (a fourth scale) | `maths.go`; send `{mate}` (R8-07, R6-19, R5-17) |
| Atomic write + broken-file set-aside | `store/fsutil.go`, `engine/conf.go` (already differ: the engine ignores the rename error) | a new leaf package, e.g. `internal/fsutil` (R3-15, R1-24, R3-11) |
| PGN wrap / tag escape / move numbers | `pgn/write.go`, `analysis/annotate.go` | export from `pgn` (R3-14) |
| Speeds, endings lists | `index/row.go:122,132`, `store/play.go:64`, lichess, search, 4 views, 2 catalog prefixes | `index`, plus a test that every word has catalog keys (R8-06, R2-14) |
| Speed display names | `library.js:46`, `progresstime.js:11`, `players.js:30` (no `has()`: logs an error), `search.js:36`, `analyse.js:1444` | `words.js` (R7-10) |
| Month/weekday names | `words.js:6`, `progresskit.js:12`, `search.js:42`, `progresstime.js:13`, `progressstory.js:35`; `players.js:46` uses Intl | `words.js`, with a count check in the catalog test (R7-11, R8-11, R5-22) |
| Site names / account key | `store/library.go:25`, 5 views; `site:name` encoded in 6 places | `store`; one JS module (R8-10) |
| Opening family / ECO regex / word match | `index/progress.go:516`, `index/suggest.go:75`, `openings/suggest.go:50`, `index/query.go:66` | `openings.Family` (R2-13, R8-09) |
| Waiting timer, `now()` | `syncer.go:355,381`, `search.go:327,386` | small shared helper (R4-14, R4-15, R4-25) |
| Chess.com variant + id | `syncer/sites.go:119`, `search.go:571` (also UTC vs local) | `chesscom` (R4-16) |
| localStorage guard | analyse, progress, playsetup, search, players | `ui.js` or `storage.js` (R6-17) |
| Presets | `analyse.js:44` + `analyse.preset.*` keys vs `state.js` + `app.preset.*` | `state.js` (R6-18) |
| UCI replay | `play.js:153` (unguarded), `analyse.js:1471` | `position.js` (R6-20) |
| Score box, `shortDate`, plies→moves | `library.js:1049,1112,1063`, `search.js:572,44,586` | `words.js` (R7-12, R7-32) |
| `f1`, `p2`, `clamp`, monotone curve | `progresskit`, `evalgraph`, `arrows`, `anim`, `castle` | one `web/format.js` / math module (R7-13, R7-14, R8-15) |
| `wdlBar`, `moveHist` | defined in sibling chart modules | `progresskit.js` (R7-15) |
| MB formatting, install progress words | `engine.js:73`, `analyse.js:892`, `settings.js:37` | `engine.js` (R8-16) |
| Bot Elo range, bot timing | `store/play.go:43` / `playsetup.js:37`; `server/engine.go:202` / `play.js:20,379` | server, exposed to the UI (R8-13, R8-14) |
| Go bin constants vs JS labels | `index/facts.go:59-70` vs `progressplay.js:48,87,127` | send with the payload, or a test (R8-12) |
| `engineAsset` copy of `engine.Asset` | `server/engine.go:26` | JSON tags on `engine.Asset` (R8-17) |
| `ListGames`/`ListAnalyses` | `store/games.go:33`, `analysis.go:76` | one `listFiles` (R1-13) |
| Contact validation | `store/settings.go:79`, `useragent.go:27` (different character sets) | `useragent.ContactOK` (R1-14) |
| index hit loop | `query.go:173`, `stats.go:11,59` | one `hits()` (R2-15) |
| `parseGameFile`/`parseFirst` | `server/games.go:107`, `analysis.go:140` | one (R4-17) |
| e2e harness (`ok`, `api`, `shot`, `wait`, `until`, error listeners) | 13 suites | `test/e2e/lib.js` (R8-30) |

---

## 4 · Responsibility split

- `players.js` is both a view and a shared module (R6-06, R7-02).
- The browser re-implements server rules: ownership (R8-03), TimeControl (R8-02), mate decoding (R8-07), the bot's Elo and timing (R8-13/14), and castling legality.
  - `position.js` refuses rights the server drops (R5-02). **Downgraded to low:** the stricter UI is deliberate; only its comment is wrong.
  - The free board and Paste FEN use only `validateFen`, so `4k3/8/8/8/8/8/8/4K2Q w K - 0 1` castles with the queen (R6-07).
- `labels.js` is shared by board, graph and move list but lives in `analysis/`, with its CSS in `board.css` (R5-19).
- `Refresh(id)` re-reads and re-parses a game the caller has just parsed (R2-08).
- `OnAdded` runs auto-analyse while holding `scanMu` (R2-20).
- `throttle.put` broadcasts while holding its lock, inside the syncer's lock (R4-11).
- `import.js` clicks `dialog()`'s internal button (R6-21).
- `guide.js` keeps a hand-copied key table that already disagrees with `?` (R6-25).

---

## 5 · Stability and safety

**Medium**
- Do first #2–#8 and #10, #11 above.
- Progress cost on big libraries: about 20 passes per request under the read lock (R2-04, R2-05). The cache is rewritten every 2 s during a sync (R2-06). Every game is parsed twice on import and sync (R2-08).
- `analyse-all` accepts unknown fields (R4-02). The catalog test skips hole checks for any key containing `.one` and for extra plural forms (R8-05, checked).
- e2e suites: about 200 fixed sleeps, one shared port, no per-suite timeout, and `tour` silently pulls in `library` (R8-27).
- Lookups during a sync send two Lichess requests at once (R4-06).
- `app.cycle` toasts success after a failed save (R5-03, checked).
- The board redoes `getComputedStyle` on every drag frame (R5-04). `tryMove` has no sequence token (R5-08).

**Low (selected)**
- Store:
  - Finishing A, then B, then A saves A twice (R1-08).
  - The analysis is orphaned if the trash move fails; deletes and removes aren't fsynced (R1-06, R1-07, R1-16).
  - A broken `play/current.json` is set aside with the error ignored (R1-07).
  - `Variant` isn't trimmed (R1-09). A stray result makes an empty game (R1-10).
  - Biased random ids, with `rand.Read`'s error ignored (R1-11).
  - Files written at 0600 (R1-25).
  - `Settings().Names` and `Row` pointers alias internal state (R1-03, R2-19).
  - Shallow copy in `readJSON` (R1-04). `cachePath` has no name check (R1-17).
- Engine:
  - `.old-*` is deleted at start even when it's the only engine left (R3-06).
  - A tar hardlink counts as a regular file (R3-08).
  - A buffered `bestmove` wins over cancellation (R3-09).
  - Idle timer race (R3-13). SEE lets the king recapture for free (R3-18). A leaked fd on an error path (R3-17).
- Server and sync:
  - `LoadMeta` and `Refresh` errors are discarded (R4-05).
  - Possible nil state in the syncer (R4-07). A stale "cancelled" after cancelling and syncing again quickly (R4-08).
  - The 1001 vs 1000 close race (R4-09).
  - Security headers are missing on the foreign-Host 403 (R4-22).
  - Trailing JSON is accepted (R4-19).
  - A `time.After` timer leak (R4-20).
  - `Row.mine` is always false in `/api/search` (R4-04).
- Index:
  - The `ListAnalyses` error is swallowed, so every analysed game is re-read every 2 s (R2-09).
  - The date filter uses the UTC tag while charts use local days (R2-10).
  - Analysis ply counts aren't checked (R2-11).
  - Promotion mates are counted as pawn mates (R2-28).
- UI:
  - Play's `replay()` is unguarded (R6-01). **Downgraded:** the store already sets aside a current game that can't be played.
  - Escape commits a half-typed Library date (R7-05).
  - The selection anchor is stale after sorting (R7-20).
  - The optimistic star isn't reverted on failure (R7-22).
  - Stale filters from the address go straight to the server (R7-23).
  - The `#pg-cmp-h` anchor breaks the route (R7-25).
  - Progress keeps old data after an error (R7-27). Empty panels have no quiet sentence (R7-28).
  - The calendar's "today" is UTC (R7-18).
  - The compare busy state stays on after an error (R7-19).
  - `parseFen` keeps partial rows (R5-07).
  - The phase bands are half a ply late (R5-06).
  - `menuButton` uses listbox roles (R5-11). The move list can't be reached by keyboard (R5-12).
  - `#/analyse/` opens game `""` (R5-36).
  - Engine install polling isn't restarted if the socket drops mid-install (R5-33). The licence URL scheme isn't checked (R5-34).
  - A language folder like `pt_BR` would throw at load (R8-25). Number formatting is inconsistent between modules (R8-23).

---

## Rejected or downgraded after checking

| Finding | Verdict | Why |
|---|---|---|
| R1-01: a finish without `started` saves nothing | **Rejected** | The duplicate check sits inside `if known`; an empty key never matches (`store/play.go:270`). |
| R7 cross-scope: a capitalised account is never "mine" | **Rejected** | Account keys are always lowercased (`index/row.go:162`, `index.go:92`). |
| R5-02: `position.js` vs server castling rules | Downgraded to low | The stricter UI is deliberate; the comment is what's wrong. |
| R6-01: Play hangs on an illegal saved move | Downgraded to low | The store replays and sets aside a current game that can't be played. |
| R8-04: `search/add` is quadratic | Downgraded to low | `in` only holds search results (≤1000). |

---

## Go ↔ JS contract mismatches (R8)

| Route / message | Mismatch |
|---|---|
| `GET /api/games/{id}` | `tags`, `source`, `plies[].eval`, `row.event/site/termination`, analysis `nodes/version/moves` are sent but never read |
| `GET /api/library` | `date` can be `"2026.??.??"`; the doc says `"YYYY.MM.DD" \| ""` |
| `GET /api/engine` | `threads`, `hashMB`, `asset.name/sha256` are never read |
| `GET /api/players` | `added`, `cursor`, `month` are never read |
| `POST /api/games/import` | answers 200 + errors when every game is broken; the doc says 400 |
| `POST /api/play/hint` | can answer 503/504; the doc says "same 400/409 as bot-move" |
| WS `live.info` | `seldepth`, `nodes`, `nps`, `lines[].depth` are never read |
| WS `sync` / `search` | `seen/skipped/finished`, `started/finished` are never read |
| WS `queue` vs HTTP queue | `queued` is a number on one and an array on the other; `running.points` is extra on WS |

All 47 routes and 8 WS message types match the doc. The JS doesn't read any field that the Go side fails to send.

## Rules with no automated test (R8)

9 (escaping), 11 (cleanup), 13, 14 (no collision check between `key()` specs), 15, 16, 18, 19, 20, 22, 23, 24 (partial), **37 (thread/hash split: `resources()` untested)**, 41 (partial), 42 (partial), 62. Also untested: the 5 s stop→kill path, `holdAll`'s timeout, Use/Reset during an install, the 8 MiB id limit, `bestMove`'s illegal-answer 500, and a two-player local game in Progress.

## What the reviewers checked and found sound (summary)

- Every route goes through `guard`. The body checks (Content-Type, unknown fields, size limits) hold on every route except `analyse-all`.
- `storeError` mapping and 204 for empty states are correct.
- Refresh/Forget are called after every server write.
- `ValidID` is checked on every path that takes an id, and every content write is atomic.
- The UCI lifecycle holds: every `go` gets a `bestmove`, stop/kill works, semaphore discipline is sound, and option handling is correct.
- The install path checks SHA-256 first and blocks zip-slip.
- The win %/accuracy/volatility maths and `Divider` match Lichess's published source.
- The analysis JSON and the index cache match the Data folder section.
- The package dependency rules hold, and `go vet ./...` is clean.
- Escaping (Rule 9) holds in every view audited, apart from the untested licence-URL scheme (R5-34).
- Colour tokens and the 900/560 breakpoints are used everywhere.
- `ensureEngine` is the only install path, and `ui.js` is the only implementation of tooltips, toasts, dialogs and menus.
- Both language catalogs have identical key sets.
- Both build scripts agree, and `go.mod` is minimal.
