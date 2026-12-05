# R2 review: Index & Progress

*Read-only review of `progress-home` @ c521f87, 2026-12-04, by OpenCode SubQ Savant 1.4 (high). Scope: internal/index. Kept as the reviewer wrote it; see [README.md](README.md) for the combined report, which marks what was checked, rejected or downgraded.*

---

# Review report: `internal/index` (reviewer R2)

Scope read in full: `index.go`, `row.go`, `query.go`, `facts.go`, `progress.go` (all 1807 lines), `boards.go`, `stats.go`, `suggest.go`, `index_test.go`, `progress_test.go`, plus `docs/ARCHITECTURE.md` in full and the callers in `cmd/`, `internal/server/`, `internal/search/` and `internal/openings/` where they matter. `go vet ./internal/index` is clean; `gofmt -l` is empty.

---

## Findings, most severe first

### R2-01 · lens 5 · **medium**
**`internal/index/query.go:185-209` (also `index.go:117-128`, `index.go:155-194`, `stats.go:14-25`, `progress.go:559-580`, `stats.go:66-106`)**

Every read path takes `RLock` and releases it with a plain `RUnlock` at the end of the function instead of `defer`:

```go
x.mu.RLock()
m.fav = x.meta.favs
for _, e := range x.entries {
...
x.mu.RUnlock()
```

Any panic between the two (see R2-07 for a reachable one from disk data) leaves the index's `RWMutex` read-locked forever. `net/http` recovers the panic, but nothing releases the lock: from then on `Scan`, `Refresh`, `Forget`, `LoadMeta` and `MarkUnanalysable` block forever; the watcher goroutine stays stuck in `Scan`, so `Run` never returns, the cache is never saved again, and `cmd`'s shutdown waits on `<-idxDone` forever. Failure scenario: a hand-edited `cache/index.json` with one short `facts.white.spent` → the first `/api/stats/progress` panics → the app quietly stops indexing and never exits cleanly.
**Direction:** `defer x.mu.RUnlock()` in every one of these functions (the lock is never held across a return path that needs it released early), so a panic costs one request, not the index.
**Confidence:** confirmed by reading.

### R2-02 · lens 5 · **medium**
**`internal/index/facts.go:343-354`, with `internal/chesscom/chesscom.go:32`**

`baseInc` only accepts `base+inc`, but Chess.com writes a bare base for no-increment games:

```go
b, i, found := strings.Cut(strings.TrimSpace(tc), "+")
if !found { return 0, 0, false }
```

Chess.com's own fixture has `[TimeControl "600"]` with `[%clk]` on every move. So every Chess.com game without an increment gets no clock facts at all (`Spent`, `Low`, `ClockMoves/Errs`), `duration()` returns 0 (sessions split wrongly around them), and the Clock section, the clock axes, "short of time" and the style radar's clock axis silently ignore a whole site's games. `Speed` already treats `"600"` as a valid base, so the two disagree about the same tag.
**Direction:** accept a bare base as `base+0` (as `Speed` does), keeping `1/86400`-style daily controls out.
**Confidence:** confirmed by reading the fixture and `baseInc`.

### R2-03 · lens 5/2 · **medium**
**`internal/index/progress.go:638-689` vs `progress.go:523-544`**

The account tab's game counts and the games the tab actually shows use different predicates. `accountChoices` counts with `m.mine(r)` (and `r.Source == "local"`), while `side()` leaves a game out when the player is on both sides:

```go
if m.mine(r) { mine++; if r.Source == "local" { local++ } }      // the count
...
return w, w != b                                                // the answer: both sides → dropped
```

Scenario: you play a friend here (`me` vs `friend`, source local). The "All your games" tab shows 7 but `Progress.Games` is 6, and the same for the "played here" tab. `progress.js` prints `a.games` beside each tab (`num(a.games)`), so the number and the page disagree.
**Direction:** build the account counts with the same `side()` predicate the answer uses (one helper returning the side or `ok`).
**Confidence:** confirmed by reading; the test fixture has no two-player local game, so it isn't exercised.

### R2-04 · lens 5 · **medium**
**`internal/index/progress.go:559-580` (and `query.go:185-209`)**

`Progress` holds the index's read lock while it builds a `pgame` for every game (allocating, parsing times, converting zones), and `Query`/`Match` hold it for the whole filter+facet scan. Writers (`Refresh`, `Forget`, `Scan`, `MarkUnanalysable`, `LoadMeta`) queue behind them. On a 50–100k-game library one Progress request keeps the lock for a large fraction of a second; during a sync (a `Refresh` per game) the HTTP handlers and the watcher contend for it on the Pi.
**Direction:** copy the `*entry` pointers (or the rows needed) under the lock into a local slice and do the conversion/counting outside it.
**Confidence:** confirmed by reading the lock extents.

### R2-05 · lens 5/2 · **medium**
**`internal/index/progress.go:547-600`**

One Progress request re-does everything from scratch: `count`, `ratings`, `calendar`, `sessions`, `openingsOf`, `opponents`, `decided`, `accuracy`, `clock`, `style`, `habits`, `milestones`, `bots`, `boards` – roughly twenty full passes over the same slice, plus one `*pgame` per game, plus `eras` (superlinear: it re-runs a recursive split for each bend tried, and then loops all games once per era), plus a JSON answer containing `Scatter` for every game. The UI re-requests it on every filter change. For a 100k-game account that is tens of MB of transient allocation and a multi-hundred-ms request on a Pi 5, repeated per keystroke-level change.
**Direction:** one pass accumulating all sections (or a shared per-game struct filled once), cache the answer per filtered query, and cap `Scatter` (it is drawn as a canvas).
**Confidence:** plausible, measured only by reading; the BenchmarkQuery exists for the library but there is none for Progress.

### R2-06 · lens 5 · **medium**
**`internal/index/index.go:366-388` and `390-415`**

`Save` marshals and atomically rewrites the whole cache whenever `gen` moved, and `Run` calls it on every 2 s tick. During a sync or a big import every `Refresh` bumps `gen`, so the app rewrites a multi-MB `index.json` (JSON encode + temp file + fsync + rename + fsync of the folder) every 2 s for the whole sync, on top of the per-tick `ListGames`/`ListAnalyses` (a stat per game).
**Direction:** save on a quiet period/debounce (e.g. only when nothing changed for a few seconds) or on shutdown, and keep the 2 s tick for scanning only.
**Confidence:** confirmed by reading; the cost depends on library size.

### R2-07 · lens 5 · **medium**
**`internal/index/index.go:114-135` (Load trusts the cache), with `progress.go:1357`, `1034-1038`, `1568-1602`, `facts.go:144-171`**

The cache is data on disk in a folder the project promises people can edit by hand, and `Load` validates only the id:

```go
if e != nil && store.ValidID(e.Row.ID) { ... x.entries[e.Row.ID] = e }
```

Nothing checks that `Row.Plies >= 0`, that `SideFacts.Spent` has `Stretches` entries, that `Moves/Errs` have `MoveBins`, or that the two sides' `Spent` are the same length. Indices are then used unchecked: `p.Lengths[min((g.r.Plies+1)/2/10, LengthBins-1)]` panics for a negative `plies`; `c.Spent[i] += g.me.Spent[i]` panics for a short slice; `for i := range g.me.Spent { used += g.me.Spent[i] + g.op.Spent[i] }` panics when the two sides differ. Combined with R2-01 that wedges the index.
**Direction:** treat the cache as untrusted input: validate/normalise an entry on load (lengths, ranges) and drop what doesn't fit, or clamp every index.
**Confidence:** confirmed for the panic paths; the exact trigger needs a hand-edited (or older/future) cache.

### R2-08 · lens 5 · **medium**
**`internal/index/index.go:283-304`, called per game at `internal/server/games.go:419`, `search.go:149`, `sync.go:56`**

`Refresh(id)` re-opens the file, re-parses it (`ParseHeaders`, plus `Parse` when it has an analysis or evals) and rebuilds its Facts, although the caller has just written and parsed that very game. For a 10k-game import or sync that is a second full parse of every game, serialised one at a time under `scanMu`, on the request's goroutine.
**Direction:** an entry point that takes the already parsed `*pgn.Game` (or the row) and only computes Facts/index fields, keeping `Refresh` for the "file changed on disk" case.
**Confidence:** confirmed by reading.

### R2-09 · lens 5 · **low** (should be checked)
**`internal/index/index.go:146-151`**

`ListAnalyses`' error is swallowed:

```go
analysed := map[string]store.GameFile{}
if afiles, err := x.st.ListAnalyses(); err == nil {
```

If `analysis/` can't be listed (permissions, a renamed folder, a transient error), `analysed` is empty, so every cached entry that had `ASize/AMTime` set fails `fresh()` and is re-read and re-parsed on every 2 s tick, forever, with no error logged. `ListGames`' error, by contrast, is returned.
**Direction:** return or log the error, and on error keep the cached analysis fingerprints instead of treating them as gone.
**Confidence:** confirmed by reading; the practical trigger is an I/O error.

### R2-10 · lens 5 · **low**
**`internal/index/progress.go:575` vs `627-632`**

The Progress date filter compares the PGN tag date, but days, months and buckets come from `Facts.At` converted to the browser's zone. For a game at 23:05 UTC on 1 March (2 March in Amsterdam) `from=2026-03-02` excludes it, though every chart of that game puts it on 2 March; `to=2026-03-01` includes it, though it appears as 2 March. `First`/`Last` in the summary can even fall outside the requested range.
**Direction:** filter on the same local day the rest of the answer uses (or say in the API which date the filter means).
**Confidence:** confirmed by reading.

### R2-11 · lens 5 · **low**
**`internal/index/index.go:264-274`**

A saved analysis is trusted on `a.Fresh(...)` alone; the number of plies isn't checked:

```go
if g := replay(); g != nil && a.Fresh(analysis.FromPGN(g)) {
    e.Row.WithAnalysis(a)
```

A truncated or hand-edited analysis that keeps the moves hash marks the row analysed with whatever accuracy/counts it has (rule 51 says an analysis is used only if it has one ply per mainline move, but that check lives in the Analyse view, not here). `buildFacts` then guards `len(a.Plies) == len(g.Plies)` for the labels, but the win-% loop does not (`if a != nil && i < len(a.Plies) { loss = a.Plies[i].Loss }`), so a short analysis can give the win % from Lichess's evals while taking the costliest move from the analysis's *other* moves.
**Direction:** reject an analysis whose ply count differs from the game's in `read` (and use `len(a.Plies) == n` in the Turn branch).
**Confidence:** confirmed by reading; needs a corrupt-but-hash-fresh file.

### R2-12 · lens 5 · **low**
**`internal/index/progress.go:1595-1601`**

The clock bins index the opponent's slices guarded only by the player's:

```go
if g.me.ClockMoves != nil {
    for i := range nb {
        c.Moves[i] += g.me.ClockMoves[i]
        ...
        c.OppMoves[i] += g.op.ClockMoves[i]
```

Today `buildFacts` always allocates both together, but any cached/injected `Facts` with one side nil (R2-07) panics here.
**Direction:** guard both, or check `len(...) == nb` before indexing.
**Confidence:** confirmed by reading.

### R2-13 · lens 3 · **low**
**`internal/index/progress.go:516-519`, `internal/index/suggest.go:75`, `internal/openings/suggest.go:50`; `internal/index/query.go:66` vs `internal/openings/suggest.go:31`**

"An opening's family is its name before the `:`" is written three times, the "every word of q is in the name" matcher three times, and the `ecoLike` regex twice verbatim (`^[A-Ea-e]\d{0,2}$`). They will drift (the openings one already differs in how it handles a family that has its own entry).
**Direction:** one small shared helper (e.g. in `openings` for the family/ECO-prefix notion, since both packages already depend on it).
**Confidence:** confirmed by reading.

### R2-14 · lens 3 · **low**
**`internal/index/row.go:128-133` vs `internal/store/play.go:64`**

`index.Endings` repeats the first eight values of `store.Terminations` by hand. `details()` drops any `EricsCastleEnding` not in the list, so if the store ever gains a termination the row's ending silently becomes `""` and Progress falls back to guessing from the moves.
**Direction:** build `Endings` from `store.Terminations` plus the extra site-only ones (or a test asserting the prefix).
**Confidence:** confirmed by reading.

### R2-15 · lens 3 · **low**
**`internal/index/query.go:173-222`, `internal/index/stats.go:11-41`, `stats.go:59-115`**

The same "walk `x.entries` under RLock, skip broken, run the matcher, build a `hit`" loop is written three times, with the facet bookkeeping only in `Query` and `matchAll` only in the other two. `Query` also re-implements `matchAll` inline to collect the failed dimensions.
**Direction:** one `hits(m *matcher) []hit` (optionally with the failed-dimension bitmask) that all three use.
**Confidence:** confirmed by reading.

### R2-16 · lens 2 · **low**
**`internal/index/query.go:185-209`**

The facet loop is the library's hot path and allocates per row:

```go
var failed []int                    // one allocation per entry
for d := range dims { ... failed = append(failed, d) }
for name, ign := range ignore {     // 10 map iterations per entry
    if allIn(failed, ign) { countFacet(...) }
```

`allIn` then does `slices.Contains` per failed dimension. That is O(entries × 10 × dims) with a heap allocation per entry; the dimensions are 11, so a `uint16` bitmask for `failed` and a precomputed slice of `(name, mask)` pairs makes it O(entries × 10) with no allocation.
**Direction:** represent the failed dimensions as a bitmask and hoist `ignore` into an ordered slice outside the loop.
**Confidence:** confirmed by reading; the benchmark at `index_test.go:398` shows the shape but no number was run.

### R2-17 · lens 2 · **low**
**`internal/index/query.go:474-486`, `525-541`, `539-541`**

Two comparators pre-apply `desc` (`cmpRating`, the accuracy branch) because `sortHits` negates `c` again at the end. It works, but it is invisible: a new comparator copied from either would sort backwards in one direction.
**Direction:** let each comparator return ascending order only and let `sortHits` apply `desc` once (or pass `desc` only to the ones that need it, consistently).
**Confidence:** confirmed by reading; the behaviour is tested.

### R2-18 · lens 2 · **low**
**`internal/index/progress.go:1704`**

`milestones(games, series)` never uses `series` (the body uses its own `peaks`/`played` maps). Dead parameter, and `Progress` passes `p.Ratings` to it.
**Direction:** drop the parameter.
**Confidence:** confirmed (grepped the function body).

### R2-19 · lens 2 · **low**
**`internal/index/row.go:42-45`, `query.go:198`, `stats.go:20`, `index.go:350`**

`Row` carries pointers (`Accuracy *analysis.Sides[float64]`, `Perf`, `Counts`) that are shared with the cached `entry`; every `Get`/`Query`/`Match` result aliases the index's own state. Nothing mutates them today, but any caller (a future handler, a test, a JSON "fix-up") that writes through one corrupts the in-memory index and, because `Save` copies shallowly, the cache on disk.
**Direction:** document the contract or deep-copy the pointer fields when handing a row out (or store them as values).
**Confidence:** confirmed by reading; no current mutation.

### R2-20 · lens 2 · **low**
**`internal/index/index.go:139-199`**

`OnAdded` is invoked from `Scan` while `scanMu` is still held (the `defer` at line 141). The server's callback queues auto-analysis and broadcasts over the websocket hub; today that is fast, but any future I/O in the callback blocks every `Refresh`/`Forget` (and so the HTTP handlers) for its duration.
**Direction:** collect the ids, release `scanMu`, then call the callback (or document that it must not block).
**Confidence:** confirmed by reading.

### R2-21 · lens 2 · **low**
**`internal/server/server.go:124`, `internal/server/analysis.go:416-425`, `internal/index/stats.go:43-115`**

`/api/stats/accuracy` and `AccuracyPoints` have no consumer left in the UI: the Library's accuracy chart was removed (rule 56 says the Library has no chart), and no JS file references the route (the only matches outside the server are the docs and the tests). The `PhaseAcc` cache field is still justified by Progress, but the endpoint and its 70-line function are now speculative surface kept alive only by its own test.
**Direction:** keep it deliberately (then say why in the API table) or delete the route, the function and its test.
**Confidence:** confirmed by grep and `git show c521f87`.

### R2-22 · lens 2 · **low**
**`internal/index/progress.go` as a whole; `1227-1324` in particular**

`progress.go` is 1807 lines holding ~30 unrelated computations (parsing, ratings, eras, calendar, sessions, openings, opponents, decisions, accuracy, clock, style, habits, milestones, bots), and `opponents` alone computes five different charts (expected score, scatter, rivals, nemesis/favourite, upsets) in one 100-line function. The file is the whole Progress backend, which makes review and reuse hard and is why several loops (W/D/L tallies, "for each game, switch on res") are repeated ten times.
**Direction:** split by section into files (or types with their own method), and factor one `wdl(g)`/`tally` helper used by openings, rivals, habits, bots, decided and labelTally.
**Confidence:** confirmed by reading.

### Nits

- **R2-23 · lens 1 · nit · `docs/ARCHITECTURE.md:272` (rule 59):** the Facts list omits `At` and `Open`, both cached and used (sessions/hours; the openings' tree). The doc also doesn't say Facts are kept for games with no moves/evals.
- **R2-24 · lens 1 · nit · `docs/ARCHITECTURE.md:336` and `internal/index/row.go:17`:** `Row.date` is documented as `"2026.12.03" | ""`, but a partly-known date is kept verbatim (`"2026.??.??"`), and `query.go:462-468` compares dates as strings, so `to=2026-11-30` drops a March game whose month is unknown while `from=2026-12-01` keeps it.
- **R2-25 · lens 1 · nit · `docs/ARCHITECTURE.md:463`:** the Testing bullet for `index` lists everything except `progress_test.go` (Facts, the Progress numbers, eras, drop).
- **R2-26 · lens 1 · nit · `docs/ARCHITECTURE.md:180`:** "the store and the index import it only for the saved analysis's type" – the index also calls `analysis.FromPGN`, `PhasesOf`, `Win`, `CP`, `PhaseOf` and the label constants.
- **R2-27 · lens 1 · nit · `internal/index/progress.go:247-252` vs `1232-1233`:** `Scatter` is documented as "every game with both ratings", but `opponents` starts with `if g.oppBot { continue }`, so bot games are left out of Scatter (and Rivals/Expect/Upsets, which the doc doesn't say either).
- **R2-28 · lens 2 · nit · `internal/index/facts.go:120-125`:** the mating piece comes from `SAN[0]`, so a promotion mate (`d8=Q#`) is counted as `P` and a castling mate (`O-O#`) as `P`.
- **R2-29 · lens 2 · nit · `internal/index/row.go:285-290`:** `*sides[i].name` is overwritten with the engine's name *before* `eloIn(*sides[i].name)`, so the fallback can never read a strength from the original name (`"Stockfish (1800)"` → `"Stockfish"` → 0).
- **R2-30 · lens 2 · nit · `internal/index/progress.go:1783`:** the bot key is `Name + "\x00" + string(rune(Elo)) + "\x00" + string(rune(Level))`; it works but a struct key or `fmt.Sprintf` says what it means.
- **R2-31 · lens 2 · nit · `internal/index/progress.go:723-725` vs `1584-1587`:** `Coverage.Clocks` counts `me.Spent != nil` and `Clock.N` counts both sides; the same set counted twice with different rules.
- **R2-32 · lens 2 · nit · `internal/index/row.go:236-239`:** `words[i][:1]` slices a byte, so a non-ASCII first rune in a Variant tag becomes an invalid key fragment.
- **R2-33 · lens 2 · nit · `internal/index/progress.go:1638,1641,1645,1648`:** `map[bool]float64{true: 100}[cond]` three times; a `pct(ok bool)` helper would read better.
- **R2-34 · lens 2 · nit · `internal/index/row.go:46`:** `Mine` is documented "set by Query, not kept", yet it is marshalled into the cache (no `omitempty`) and always false there.
- **R2-35 · lens 2 · nit · `internal/index/progress.go:948`:** `topKey`'s comment says "the first in order on a tie" but map order is random; the code picks the smallest key.
- **R2-36 · lens 2 · nit · `internal/index/index.go:217-230`:** `readAll` spawns up to 4 goroutines and a WaitGroup even when `stale` is empty (every 2 s tick with nothing to do).

---

## Cross-scope notes
- `web/views/library.js:1027-1028` re-implements `mySide`/`mine` in JS (names, bot, `source === "local"`): a second copy of the ownership rule that can drift from `index.matcher`.
- `internal/server/games.go:178,308,354`, `sync.go:151,185`: `s.index.LoadMeta()`'s error is discarded everywhere.
- `internal/server/*`: `s.index.Refresh(id)`'s error is discarded (import, sync, finish, analysis save); a failed refresh leaves the library stale until the watcher.
- `internal/server/analysis.go:473-481`: `autoAnalyseFound` runs on the watcher goroutine with the index's `scanMu` held (see R2-20).
- `internal/server/games.go:198-208` duplicates `index.LoadMeta`'s `site:lower(name)` account key in `liveAccounts`.
- `/api/stats/accuracy` has no web consumer (R2-21) – the route table and the API docs still list it.
- `internal/openings/suggest.go:31` duplicates `index.query.go:66`'s `ecoLike`.

## Checked and fine
- Rule 7: every server write path is followed by `Refresh`/`Forget`/`LoadMeta` (play finish, import, search add, sync added, analysis save, delete single/bulk, favourite, player add/remove); the watcher interval is the 2 s passed at `cmd/ericscastle/main.go:160`.
- Rule 40: the index saves on shutdown after `httpSrv.Shutdown` and before `eng.Close` (deferred order in `cmd`), and `Run`'s tick save is per the Data folder section.
- Cache format matches the Data folder section exactly (`version, entries: [{row, time, size, mtime, broken, asize, amtime, phaseAcc, facts}]`), `text` isn't cached, an old version is discarded, invalid ids are skipped, the cache is safe to delete.
- `Scan`/`Refresh`/`Forget` are serialised by `scanMu`; `gen`/`saved` bookkeeping loses no update; entries are published only after being filled, so no data race was found (I found none that `-race` could catch).
- `Facts` per side, from the game's own point of view; `At` from UTCDate+UTCTime; black-first starts handled by `whiteMoves`/`moveNo`/`plyIsWhite`; no moves, missing clocks mid-game, missing last clock, and clock jumps all handled without a panic.
- Win % source order (our fresh analysis, else Lichess's `[%eval]` with `PhasesOf`, else none), `Win20` at ply 40, `End`, each side's Hi/Lo, the costliest move with its phase, and the mate on the last move.
- Engines named once in `bots` (Bot tag, BOT title, Lichess AI, Stockfish prefix, level vs Elo) and each keeps its own name where the doc says so.
- `Query.Names`/`IsMine`/`mySide`/`sides` agree with the API table (player side, your side, either), and the label/accuracy filters use the same side.
- Facets ignore their own filter, win/loss belongs to the player facet, player and ECO are cut to 50, `q`/dates apply to every facet.
- Sort ties (newest, then id), unknown ratings last both ways, unanalysed last both ways for accuracy, paging past the end returns a non-nil empty list.
- Suggestions: players deduped case-insensitively, bots and your names marked; openings families first, variations only with a query, limit shared.
- `Progress`'s filters (`account`, `speed`, `rated`, `colour`, `from`, `to`, `tz`) match the API table, every `Progress` field is filled, no division by zero or empty-set index found in progress.go, and the JS view's keys (`days`, `punch`, `sessions.after/fatigue`, `openings.stream/table/months/exits`, `ratings`, `accuracy`, `eras`, `drop`, `recovered`, `ago90`, `perWeek`) all exist in the Go types.
- `go vet ./internal/index` clean, gofmt clean.
