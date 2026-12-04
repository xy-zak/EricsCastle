# R8 review: Cross-cutting

*Read-only review of `progress-home` @ c521f87, 2026-12-04, by OpenCode SubQ Savant 1.4 (high). Scope: Go↔JS contract, duplication between areas, i18n, tests, build and docs. Kept as the reviewer wrote it; see [README.md](README.md) for the combined report, which marks what was checked, rejected or downgraded.*

---

# R8 review report: what falls between the areas

Read in full: `docs/ARCHITECTURE.md`, `docs/TRANSLATING.md`, `README.md`, `docs/PLAN.md`, every file in `internal/server/`, `internal/msg/`, `internal/engine/enginetest/`, `web/i18n.go`, `web/i18n_test.go`, `internal/server/i18n_test.go`, `web/i18n/i18n.js`, all catalog files, `web/app.js`, `web/ui.js`, `web/socket.js`, `web/state.js`, `web/words.js`, `web/position.js`, `web/engine.js`, `web/analysis/*`, `web/board/*` imports, `web/views/*` (grep + the relevant regions), `internal/index/{row,facts,query,stats,progress,suggest}.go`, `internal/openings/suggest.go`, `internal/pgn/write.go`, `internal/analysis/{maths,annotate,queue}.go`, `internal/store/{settings,library,play,ids}.go`, `scripts/build.*`, `go.mod`, `test/e2e/run.js`, `fakesites.js`, `package.json`. `go vet ./...` is clean. I did not run any test or the app.

---

## Findings

### R8-01 · B · medium · the browser's win % is the Go formula without its clamp
- `internal/analysis/maths.go:54-58` (`Win`, cp clamped to ±1000), `web/analysis/evalbar.js:14` (`winPct`, no clamp), `web/analysis/evalgraph.js:42` (`WIN_K`, third copy of the constant), `web/views/analyse.js:813` (uses `winPct` on a mate turned into cp).
- ARCHITECTURE rule 45 says "cp clamped to ±1000". The JS copies drop the clamp:
  ```js
  export const winPct = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
  ```
- Failure: for a big eval (cp 2000) the eval bar and the engine arrows say 99.8 % while the analysis (Go) saved 98.7 % for the same position. Any future change to the curve must be made in four places.
- Direction: `analyse`/`maths.go` owns the formula; the browser should have one `winPct` (in `evalbar.js`) that clamps exactly as `Win` does, and `evalgraph.js` should import it instead of copying `WIN_K`.
- Confidence: confirmed by reading.

### R8-02 · B · medium · a PGN TimeControl is parsed five different ways
- `internal/index/row.go:382-418` (`Speed`: first period, `40/7200:3600`, floats, a day = correspondence), `internal/index/facts.go:343-354` (`baseInc`: needs a `+`, rejects base ≥ a day), `web/words.js:52-58` (`tcText`: `^(\d+)\+(\d+)$` only), `web/views/analyse.js:614` (`clockAt`: `/^(\d+)/`), `web/views/analyse.js:964` (`times`: `^(\d+)(?:\+(\d+))?$`).
- The copies disagree on real input. Chess.com writes a no-increment control as `"600"`, not `"600+0"`: `times()` treats it as timed (inc 0), but `baseInc` returns `ok=false`:
  ```go
  b, i, found := strings.Cut(strings.TrimSpace(tc), "+")
  if !found { return 0, 0, false }
  ```
  So a Chess.com 10+0 game shows move times in Analyse's graph but has no clock facts in Progress (spent time, lowest clock, clock bins, time trouble) – silently. `clockAt` reads `"1/604800"` (a daily game) as a 1-second base, and `Speed` reads `"40/7200"` as 7200 s while `clockAt` reads 40 s.
- Direction: `index` (or `pgn`, which owns the tag text) should own one parser returning base, inc and "known", and the JS should get the numbers it needs from the server rather than re-parsing `headers.TimeControl`.
- Confidence: confirmed by reading; the clock-fact loss is a direct consequence.

### R8-03 · B · medium · "whose side is yours" is implemented four times, disagreeing on hotseat games
- `internal/index/query.go:278-306` (`sides`, `mySide`), `:382-384` (`mine`), `internal/index/stats.go:76-80`, `internal/index/progress.go:523-544` (`side`), `web/views/library.js:1026-1040` (`yourSides`, `sidesOf`).
- For a game played here between two people: Go `mySide` says **both** sides are yours (`return !r.WhiteBot, !r.BlackBot`), so the Label filter and the accuracy sort use both (the sort takes their mean), while `yourSides` marks only the sides that match one of your names. The row is plain in the table (`row.mine` is true for every local game) but the Accuracy column bolds only one side.
- Failure: in `#/library` a hotseat game's accuracy sort is ordered by the mean of both sides while its column shows your side bold; the Label facet counts the friend's blunders but the column shows only yours.
- Direction: one rule, server-side. `index` should own it (a `Row.Sides(names)` or fields in the row, like `mine`), and the library should render what the server says.
- Confidence: confirmed by reading.

### R8-04 · A · medium · `POST /api/search/add` is quadratic in the ids it accepts
- `internal/server/search.go:134-152`, with `readIDs`/`maxIDs = 100000` (`games.go:227-249`).
  ```go
  if (!ok || slices.Contains(in, id)) { continue }
  ```
  and later `s.search.MarkInLibrary(in)`.
- Cost: up to 100 000 ids, each scanned against a growing slice (plus a second scan in `MarkInLibrary`) – ~5·10⁹ string comparisons while holding the request. The other bulk routes (`delete`, `favourite`) use a map (`known`). The doc's "1 to 100000 ids" for `favourite`/`delete` is written for these; `search/add` shares the limit without the data structure.
- Direction: use a `map[string]bool` for `in`, as `apiDeleteGames` does.
- Confidence: confirmed by reading.

### R8-05 · C · medium · the catalog test never checks holes in singular forms (or in extra plural forms)
- `web/i18n_test.go:96`:
  ```go
  if a, b := sorted(holeRe.FindAllString(en, -1)), sorted(holeRe.FindAllString(s, -1)); !slices.Equal(a, b) && !strings.Contains(k, ".one") {
  ```
- Every `.one` key is exempt, and the loop only visits English's keys, so a German `.few`/`.many` form's holes are never compared. `{"n} game"` translated as `"Spiel"` (hole dropped) passes, and `t()` then leaves the raw `{n}` in the sentence.
- Missing checks the same test could make cheaply: `app.months`/`progress.weekdays` word counts (a catalog with 11 months renders "undefined" for December – `web/words.js:13` indexes `MONTHS[+m-1]` with no guard); no duplicate identical-to-English detection (by design, but no way to see untranslated-but-nonempty text).
- Direction: compare holes for every key including `.one`, compare each extra plural form against its `.other` English holes, and check space-joined lists' lengths.
- Confidence: confirmed by reading.

### R8-06 · B · medium · the speed list and the endings list are kept in step by hand, in many places
- Speeds: `internal/index/row.go:122` (the list, Go's owner), `internal/lichess/client.go:82`, `internal/search/search.go:489` (perfType spelling), `web/views/library.js:27`, `web/views/progress.js:28`, `web/views/search.js:28-29`, `web/views/players.js:22` (rating keys, `ultraBullet`/`daily` spelled differently).
- Endings: `internal/index/row.go:132-133`, `internal/store/play.go:64` (a prefix of it, by convention only), `web/i18n/en/analyse.js:147-161` (`analyse.ending.*`, read unguarded at `web/views/analyse.js:316`), `web/i18n/en/progress.js:291-304` (`progress.ending.*`, guarded with `has`).
- Failure: add one ending to `index.Endings` and Analyse shows the literal `analyse.ending.newThing` plus a console error (which the e2e suites fail on) the first time such a game is opened; a new speed silently shows as `untimed`-style fallback words in one view and a raw word in another.
- Direction: `index` owns both lists; add a test that every `Endings`/`Speeds` word has its catalog keys in every language, and let the JS render from the server's word.

### R8-07 · B · medium · a mate written as centipawns is encoded/decoded in four places, three ways
- `internal/analysis/maths.go:30,35-50` (`MateCP = 10000`, `mate n → 10000 − 10n`), `internal/analysis/annotate.go:134` (same constant reused), `web/analysis/evalgraph.js:40,78-79` (`MATE_CP = 9000`, `9999`, `10000 − 10n`), `web/views/analyse.js:1460-1467` (`9999`, `9000`, `10000 − 10n`) and `:813` (arrows: `100000 − 100n`, a fourth scale).
- Failure: any change to the mate encoding in `maths.go` (the one place the doc defines, rule 45) makes the graph's mate labels and the arrow strengths wrong without a test noticing; the two scales already disagree on how a mate ranks against a real cp.
- Direction: `analysis/maths.go` owns the encoding; expose the decode next to it and give it to the browser through the payload (a mate is already `{mate: n}` – the browser should not need to decode cp at all; the `10000−10n` fallback is only for old files).

### R8-08 · A · low · many fields are sent and never read
- `GET /api/games/{id}`: `Game.tags` (`games.go:64,134`), `Game.source` (`:127`), `plies[].eval` (`:84,147-149`), `Row.event`, `Row.site`, `Row.termination` (`row.go:33,39-40`) – the view uses `headers.Event/Site/Termination` instead.
- `GET /api/engine`: `Status.threads` and `Status.hashMB` (`engine.go:62-63`; Settings reads `/api/settings`), `asset.name` and `asset.sha256` (`:32-36`).
- `/ws` `live.info`: `seldepth`, `nodes`, `nps` (`ws.go:403-405`) and each line's `depth` (`:384`).
- `/ws` `sync`: `seen`, `skipped`, `finished`; `/ws` `search`: `started`, `finished`; `GET /api/players`: `added`, `cursor`, `month`; `Analysis.nodes`, `version`, `moves`.
- Cost: a wider payload and a "documented but dead" surface; a reader can't tell which fields are part of the contract. `Analysis.moves/version` are server-only by nature; the others are simply unused.
- Direction: either use them or stop sending them (the doc's shapes should shrink to what the UI reads, plus what the API promises to outsiders).
- Confidence: confirmed by grep across `web/`.

### R8-09 · B · low · an opening's family is split three times
- `internal/index/progress.go:516-519`, `internal/index/suggest.go:75`, `internal/openings/suggest.go:50` – all `strings.Cut(name, ":")`, one trimming, one not (`suggest.go` compares the untrimmed `fam` with `e.Row.Opening`).
- Direction: `openings` owns opening names, so `openings.Family(name)` should be the one and the other two should call it.

### R8-10 · B · low · the site → display name map is in five JS modules plus Go
- `internal/store/library.go:25-32` (`SiteName`), `web/views/players.js:19`, `web/views/progress.js:29`, `web/views/progresstime.js:10`, `web/views/library.js:28` (partial), `web/views/search.js` (through players'). The same for the `"site:name"` account encoding: `internal/index/progress.go:540`, `internal/server/games.go:205,316`, `web/views/analyse.js:1359`, `web/views/progress.js:291,475`.
- Direction: `store` owns the site words (they're proper names, so no translation needed) and the account key; the JS should get one `SITES` from a shared module (`words.js`, not a view) and one `accountKey`/`splitAccount`.

### R8-11 · B · low · month and weekday names live as one space-joined string, split in five modules
- `web/words.js:6`, `web/views/progresskit.js:12`, `web/views/search.js:42`, `web/views/progresstime.js:13`, `web/views/progressstory.js:35` all do `t("app.months" | "progress.weekdays…").split(" ")`.
- `web/views/players.js:46` names a month with `Intl.DateTimeFormat(LANG, …)` instead – a second way to say "March 2023" that disagrees with `search.js`'s catalog version when a translation is incomplete or an abbreviation differs.
- Failure: a language whose month abbreviation contains a space (or an incomplete catalog) shifts every month after it. No test checks the count (see R8-05).
- Direction: `words.js` owns the lists (and the indexing guard); everyone imports from there, and the Intl version should go.

### R8-12 · B · low · the ten-move and clock bins are Go constants with JS labels that must match
- `internal/index/facts.go:59-70` (`MoveBins = 7`, `Stretches = 5`, `ClockBins = {0.5,0.25,0.1,0.05}`) vs `web/views/progressplay.js:48` (`BINS = ["1–10", …, "61+"]`), `:87` (`CLOCKS = ["c0"…"c4"]`), `:127` (`[0,1,2,3,4]` hard-coded for the legend), and the `progress.spent.s0-s4`, `progress.clock.c0Long…` catalog keys.
- Failure: changing `MoveBins` or a `ClockBins` bound in Go silently mislabels the heat grid and the panic curve (`BINS[i]` becomes `undefined`), with no test to catch it.
- Direction: send the bin bounds/labels with the Progress payload (the server already sends the numbers), or at least a test that the counts' lengths match the JS arrays.

### R8-13 · B · low · the bot's timing rule is in Go and again in the browser
- `internal/server/engine.go:202-210` (`botMoveTime`, `botClockTime`, the 50th + ¾ increment with its caps) vs `web/views/play.js:20` (`BOT_WAIT = [600, 1200]`) and `:379-381` (`wait = min(wait, timeLeft/50)`).
- Failure: the browser's cosmetic floor re-derives one term of the server's movetime; if the server's share changes, the bot's move can be shown after the engine already answered (or the wait outlives a short clock).
- Direction: the server owns the thinking time; the browser should only enforce the doc's 600–1200 ms feel, from a value the server could report, not from a copied fraction.

### R8-14 · B · low · the bot's Elo range is in Go and in the browser
- `internal/store/play.go:43-46` (`MinElo = 1320`, `MaxElo = 3190`) vs `web/views/playsetup.js:37-40` (`ELO = {min: 1320, max: 3190, step: 10}` and the named stops).
- Failure: a range change in the store makes the slider offer values the API refuses (400 on the bot's move).
- Direction: the server owns the range; expose it (e.g. in `/api/info` or the engine Status) and let the setup build the slider from it. The named stops stay the UI's.

### R8-15 · B · low · small helpers copied across modules
- `clamp`: `web/board/anim.js:10` (exported), `web/analysis/evalgraph.js:61`, `web/views/progresskit.js:37`, `web/views/castle.js:38`.
- `f1`: `web/board/arrows.js:78`, `web/analysis/evalgraph.js:60`, `web/views/progresskit.js:35` (the last localizes with `num`, the others don't).
- `shortDate`: `web/views/library.js:1112` and `web/views/search.js:44` – byte-for-byte identical.
- `speedWord`/`speedName`: `web/views/analyse.js:1444`, `library.js:46`, `search.js:36`, `players.js:30`, `progresstime.js:11`.
- Go: `round1` in `internal/index/facts.go:358` and `internal/analysis/maths.go:135`; `ptr` in `index/facts.go:356` and `analysis/analysis.go:221`; `abs` in `index/progress.go:941` and `analysis/divider.go:113`; `now()` in `search/search.go:327` and `syncer/syncer.go:355` (already reported).
- Direction: JS shared helpers belong in `ui.js` (or one `web/format.js`) – `clamp`, `f1`, `shortDate`, `speedWord` (the last in `words.js`). The Go ones are three-liners in unrelated packages; a single `internal/num` would cost more than it saves, but `round1`/`ptr`/`abs` should at least be consistent (or one package each, deliberately).
- Confidence: confirmed for the JS copies (grep), Go copies confirmed by reading.

### R8-16 · B · low · megabyte formatting and install-progress words are written three and two times
- `web/engine.js:73-77` (`mb`, `progressWords`), `web/views/analyse.js:892-893` (`mb`, its own `analyse.eng.installing*` sentence), `web/views/settings.js:37` (`mbOf`).
- Direction: `engine.js` owns the install's words (`progressWords` is already exported); Settings and Analyse should both use it, with one `mb`.

### R8-17 · A · low · `engineStatus` re-declares `engine.Asset`
- `internal/server/engine.go:26-36` copies `engine.Asset`'s three fields into `engineAsset` just to add JSON tags, while embedding `engine.Status` (whose own `Asset` field is shadowed by the outer one).
- Failure: a new field on `engine.Asset` is silently dropped from the API; the shadowing is only understood by reading `encoding/json`'s rules.
- Direction: give `engine.Asset` its JSON tags and drop `engineAsset` (the shadowing disappears too).

### R8-18 · A · low · two documented shapes are narrower than what Go sends
- `POST /api/games/import`: the doc says "400 if there are no games at all", but when every game is broken the server answers 200 with the error list (`games.go:422-425`, tested in `games_test.go:91-95`).
- `GET /api/library` → `Row.date`: the doc says `"2026.12.03" | ""`, but `row.go:17` also sends `"2026.??.??"` (and the JS handles the `??` form in both `shortDate`s).
- Direction: fix the doc (the 200-with-errors answer is the better behaviour; the partial date is real).

### R8-19 · A · low · the hint's documented errors are incomplete
- `POST /api/play/hint` is documented as "Same 400/409 as bot-move", but it goes through the same `searchError` as bot-move (`engine.go:284-286,320-330`), so it can also answer 503 (the page stopped waiting) and 504 (the engine took too long) – both documented for bot-move only.

### R8-20 · A · low · `queued` means different things on the two channels of the same queue
- WS `queue`: `{"queued": len(st.Queued)}` (`analysis.go:164-166`, documented as `queued: n`); `GET /api/analysis/queue`: `Queued []string` (`queue.go:66`, documented as `queued: [id…]`).
- Both consumers must know which: `web/views/library.js:769` (`st.queued.length`) vs `:774` (`m.queued`), and `web/views/analyse.js:1022` (`q.queued` array).
- Also the "ask again when the shape changes" rule is written twice: `web/views/analyse.js:1043` (`running.id + " " + queued`) and `web/views/library.js:776` (`queued !== was.queued || running?.id !== …`).
- Direction: name them differently (`queuedCount` over the socket) or send the ids on the socket too, and keep one shape helper.

### R8-21 · C · low · a translated sentence is post-processed with a hard-coded separator
- `web/views/analyse.js:1167`:
  ```js
  return t("analyse.review.by", { engine, preset, date: … }).replace(/ · $/, "");
  ```
  The catalog value is `"{engine} · {preset} · {date}"`. With no date, the code strips a trailing `" · "` that a translation may not have (or may write differently), leaving a dangling separator or none.

### R8-22 · C · low · sentences joined from translated pieces
- `web/views/library.js:978` (`t("library.del.text") + " " + t("library.del.kept", …)`), `web/views/home.js:100` and `:103` (`… .join(" · ")`), `web/views/search.js:546-548`, `web/views/players.js:295`, `web/views/import.js:49`, `web/views/progressgames.js:188`.
- Rule 20 says a sentence is one key with holes. Lists joined with `" · "` are the common idiom here, but the separator is never the language's. The two-sentence concatenation (`del.text` + `del.kept`) is the clearest violation.
- Direction: one key for the whole sentence where the pieces are prose (`library.del.done`), and a `t("app.listSep")` or an `Intl.ListFormat` for real lists.

### R8-23 · C · low · numbers are localized in some modules and not others
- `web/views/progresskit.js:35` (`f1` uses `num`), but `web/analysis/evalgraph.js:60` (`f1` is plain rounding) and `web/analysis/enginepanel.js:19-24` (`scoreText`, `toFixed`) print `0.34` with a dot in German, where Progress prints `0,34`. `web/views/import.js:56,70` pass raw counts to plural keys while other callers pass `count: num(n)`.
- Direction: one formatting helper (`words.js`/`i18n.js`) for every number that reaches the page; scores may stay ASCII by an explicit decision, but then say so in the doc.

### R8-24 · C · low · dead catalog keys, and a plural suffix used as a literal key
- Dead in both languages: `sync.key.step` (`en/sync.js:212`), `sync.pos.start` (`:143`), `sync.res.h` (`:171`).
- `web/views/import.js:45` calls `t("library.import.one")` – a `.one` plural form used as a standalone key. It works today, but it bypasses plural selection and is exempt from the hole check (R8-05).
- Direction: delete the three keys; give the import's one-game sentence its own non-plural key.

### R8-25 · C · low · a language folder's name is used as a BCP-47 tag with no check
- `web/i18n/i18n.js:41,75` do `new Intl.PluralRules(LANG)` / `Intl.NumberFormat(LANG)`. The code is the folder's name (`web/i18n.go:127`). A folder named `en_GB` or `pt_BR` (underscore) passes every Go test and throws in the browser at module load, so the whole app fails before it draws.
- Direction: say in TRANSLATING.md that the folder must be a valid language tag (hyphen), and have `TestCatalogs` check the code against a simple `^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$` (the store already has `langCode`, `settings.go:72`).

### R8-26 · C · nit · the server's sentences have no plural forms
- `msg` (`internal/msg/msg.go`) fills `{holes}` but has no plural selection, so `server.store.clockCount` … "({moves} moves, {clocks} given)" can't be varied by a language; German must write around it. This is a design limit, not a bug, but it is the asymmetry with the browser's `t()` (which has `Intl.PluralRules`) that TRANSLATING.md doesn't mention.

### R8-27 · D · medium · the e2e suites lean on ~200 fixed sleeps, with no timeout and a shared port
- `test/e2e/*.test.js`: 199 `waitForTimeout`/`setTimeout` waits (e.g. `accuracy.test.js:315` waits 2600 ms for a socket message, `board.test.js:117,154` 1100 ms for the intro wipe). On the Pi (or a loaded machine) these are the flaky kind.
- `test/e2e/run.js:19,36` uses one port (8700) for every group in turn; `:68-73` spawns a suite with no timeout, so a hung suite hangs the whole run; `:83` silently prepends `library` when `tour` is asked for, so `node run.js tour` runs two suites (and `node tour.test.js <url>` alone fails against a fresh server – the doc says the tour looks at the library suite's games, but the command that works is not obvious).
- The fake sites (`fakesites.js:142`) stream with per-game timers and one 429 with `Retry-After: 60`; a test that doesn't stop the sync would wait a minute.
- Direction: replace the fixed waits with polling (`until`, which two suites already implement), give `run` a per-suite timeout, and document that a group's suites share one server and one data folder.

### R8-28 · D · low · the `lang` browser suite exists but isn't in the Testing section
- `test/e2e/run.js:13` runs `["lang"]`; `docs/ARCHITECTURE.md:469-483` lists board, graph, play, library, tour, search, sync, analysis, accuracy, progress, engine, bot – no lang. It is the suite that takes the German screenshots of every view.

### R8-29 · D · low · `library.test.js` doesn't fail on every failed request, as the doc says
- `docs/ARCHITECTURE.md:483`: "Every suite fails on any console error or failed request." `test/e2e/library.test.js:26` only records 404s:
  ```js
  page.on('response', (r) => { if (r.status() === 404 && !expected404.test(r.url())) errors.push(…); });
  ```
  A 400 or 500 in that suite passes. Every other suite checks `>= 400`.

### R8-30 · D · low · the e2e harness is copied into every suite
- `ok` is defined in 13 suites, `api` in 6–8, `shot` in 7, `wait` in 9, the `errors` array and its listeners in 13, `until` in `search.test.js:53` and `sync.test.js:61` (150 ms vs 200 ms poll). A shared `test/e2e/lib.js` would own the boilerplate and keep the suites about their area.

### R8-31 · D · low · a test helper leaks an environment variable into the whole test process
- `internal/engine/enginetest/enginetest.go:67`:
  ```go
  func Path() string { os.Setenv(EnvEngine, "1"); … }
  ```
  It is never restored (there is no `t` to set it back with). Every child process the test binary starts afterwards in that package is an engine. `LogTo` does it right with `t.Setenv`. A leak, not a failure today.
- Related: `internal/server/engine_test.go:19-22` sets `ERICSCASTLE_DOWNLOAD_BASE` for the whole package in `init()`, so a test that wants a real base must override it (only `ws_test.go:281` does) – correct today, but implicit.
- And `go test ./...` runs packages in parallel, each spawning real engine subprocesses; on the Pi, `-p 1` (or `-parallel`) is the safer default. No test does `t.Parallel`, so within a package it's serial.

### R8-32 · E · medium · ARCHITECTURE's own opening line is out of date
- `docs/ARCHITECTURE.md:3`: "This file describes what exists now (M0 …, M4 game analysis)". M5 (sync, search, the Explorer), Progress and Home are all described inside the same file (rules 57-64, the players/search routes) and `docs/PLAN.md:79-80` marks M4 and M5 done. The intro should say M0-M5 plus Progress.

### R8-33 · E · medium · README's status is a milestone behind (two)
- `README.md:9`: "M0–M3 are done … Game analysis with move labels (M4) and syncing from Lichess and Chess.com (M5) come next." Both are done (`docs/PLAN.md:79-80`), as are the Explorer search, Progress and Home. The same paragraph also promises "search and filter the library" as if that were the newest thing. This is the first thing a reader sees.

### R8-34 · E · low · the parts tree has files missing (and one file gone elsewhere)
- Missing from `docs/ARCHITECTURE.md:20-177`: `internal/index/stats.go` (the accuracy chart's points, a peer of the listed `progress.go`/`boards.go`), `internal/server/os.go` and `pages.go` (the server line is a summary, but these are unlisted), `internal/syncer/sites.go`, `web/img/icon.svg` (referenced by `index.html:7`), `test/e2e/fakesites.js` and `test/e2e/package.json`.
- Gone but still named: `docs/PLAN.md:161` lists `docs/NETWORK.md`, which doesn't exist; `docs/PLAN.md:140,150,157` name `internal/play/`, `web/library.js`, `game.js`, `analysis/graph.js`, `explorer.js` – the code has `store/play.go`, `views/library.js`, `views/analyse.js`, `analysis/evalgraph.js`.

### R8-35 · E · low · a documented `app` hook that doesn't exist
- `docs/ARCHITECTURE.md:184` lists `app.find` among the hooks views use. `web/state.js:31-33` and `web/app.js` define `go`, `setArgs`, `setSettings`, `setLanguage`, `cycle`, `revealData` – no `find`.

### R8-36 · E · nit · `state.js`'s own comments are stale
- `web/state.js:8` lists the views as "explorer, library, analyse, play, progress, guide, settings or editor" – `home` is missing (it is a view, `app.js:16`). `:7` lists the settings fields without `contact`.

### R8-37 · E · low · PLAN's layout and dependency rules describe a different repo
- `docs/PLAN.md:125-162` (layout) and `:170` (`cmd → server → {store, index, analysis, lichess, play} → {engine, pgn, openings}`) contradict both the code and ARCHITECTURE's `cmd → server → {index, engine} → store → analysis → {openings, pgn}`. The "As built" notes at `:84-111` correct a few of these (no `internal/play`, the dependency line at `:85,92`) but the layout block and the Part 2 rules still stand as written, and a reader who starts at Part 2 gets the old picture.

### R8-38 · E · nit · the download's size disagrees
- `docs/PLAN.md:31`: "About 76 MB, once." `README.md:47`: "about 80 MB". The manifest's assets are ~78–81 MB (`internal/engine/manifest.go:26-27`).

### R8-39 · E · nit · `build.ps1` leaves `CGO_ENABLED` set in the caller's environment
- `scripts/build.ps1:7` sets `$env:CGO_ENABLED = "0"` and `:17` restores only `GOOS`/`GOARCH`. `build.sh:13` scopes it per command. Otherwise the two agree: same six targets in the same order, same `-trimpath -ldflags "-s -w -X main.version=$VERSION"`, same default version (`date +%Y.%m.%d` / `yyyy.MM.dd`).

### R8-40 · E · low · dead exported code
- `web.Files` (`web/i18n.go:151-158`) is used nowhere (its only mentions elsewhere are comments).
- JS exports never imported anywhere and never used in their own file: `ARROW_COLOURS` (`web/board/arrows.js:71`), `monthStart` (`web/views/progresskit.js:26`), `resClass` (`:107`). `ARROW_COLOURS` is especially telling: `analyse.js` writes arrow colour strings by hand.
- Direction: delete them, or use `ARROW_COLOURS` in the view so the colour names have one owner.

---

## Table 1: the Go ↔ JS contract, rows with a mismatch

| Route / message | Go sends / accepts | JS reads / sends | Doc says | Mismatch |
|---|---|---|---|---|
| `GET /api/games/{id}` | `tags`, `source`, `plies[].eval`, `row.event/site/termination` | none of these (headers used instead) | all are in the Game/Row shapes | sent, never read (R8-08) |
| `GET /api/library` | `Row.date` can be `"2026.??.??"` | both `shortDate`s handle `??` | `"2026.12.03" \| ""` | doc narrower than Go (R8-18) |
| `GET /api/engine` | `threads`, `hashMB`, `asset.name`, `asset.sha256` | state/name/path/custom/progress/error/cores/licence/source/supported/asset.size/version | Status lists them all | sent, never read (R8-08) |
| `GET /api/players` | `Player.added`, `cursor`, `month` | name/title/url/ratings/games/synced/auto/sync | PlayerView = player + `sync` | sent, never read (R8-08) |
| `POST /api/games/import` | 200 + `errors` when every game is broken | reads `errors` | "400 if there are no games at all" | status differs (R8-18) |
| `POST /api/play/hint` | can answer 503, 504 | – | "Same 400/409 as bot-move" | doc omits 503/504 (R8-19) |
| `/ws` → `live.info` | `seldepth`, `nodes`, `nps`, `lines[].depth` | `fen`, `depth`, `lines[].{multipv,uci,san,cp,mate}` | documents seldepth/nodes/nps | sent, never read (R8-08) |
| `/ws` → `sync` | `seen`, `skipped`, `finished` | site/name/state/added/latest/month/months/waitUntil/paused/error/started | SyncState lists them | sent, never read (R8-08) |
| `/ws` → `search` | `started`, `finished` | id/params/state/scanned/matched/reached/months/capped/paused/waitUntil/error | SearchState lists them | sent, never read (R8-08) |
| `/ws` → `queue` vs `GET /api/analysis/queue` | `queued: n` vs `queued: [id…]` | `m.queued` vs `q.queued.length` | both documented as they are | same name, two types (R8-20) |
| `GET /api/games/{id}` → analysis | `nodes`, `version`, `moves` | not read | Analysis shape lists them | sent, never read (R8-08) |

No route or WS message exists in code and not in the doc, or the reverse: all 47 documented routes are registered in `internal/server/server.go:100-159`, and the socket's 8 message types match (client → server: only `live.start`, `live.stop`). No field the JS reads is missing from the Go side (see "Checked and fine").

## Table 2: rules with no automated test

| Rule | What it says | Test today |
|---|---|---|
| 9 | every data value escaped | none (e2e only catches console errors, not XSS) |
| 11 | every listener, timer, frame removed in cleanup | none dedicated (e2e navigation catches some) |
| 13 | one look per control | none (screenshots) |
| 14 | every action has a key, shown in its tooltip | e2e keys-list checks in some suites; **no test that two `key()` specs don't collide** |
| 15 | the app's own surfaces, never the browser's | e2e watches `dialog` in some suites only |
| 16 | colour rationed, never alone; label marks are dots | none (screenshots) |
| 18 | theme tokens, `light-dark` | screenshots in both schemes, no assertion |
| 19 | only 900 and 560 px breakpoints | none (the CSS conforms: no other media width exists) |
| 20 | a sentence is one key, never joined pieces | none (and the code breaks it, R8-22) |
| 22 | pieces only through `pieceSVG` | none |
| 23 | the board fills its host, nothing measured | none |
| 24 | animations set the final style first | e2e board partially |
| 37 | threads split live T/3, work T−live; hash H, live H/4 | **none** (`resources()` is untested) |
| 41 | the socket is lazy | e2e engine partially |
| 42 | one install dialog through `ensureEngine` | e2e partially |
| 62 | charts have no viewBox scaling | none (`progresskit.svg` does set a 1:1 viewBox) |

Everything else: rules 1-8, 10, 12, 17, 21, 25-36, 38-40, 43-61, 63-64 have Go tests and/or e2e coverage (verified by matching each to its test in part D).

---

## Checked and fine
- All 47 documented API routes are registered, and nothing routable is undocumented (`internal/server/server.go:100-159`).
- The WS message shapes match the doc (except the queue's `points`, already reported), and the client sends only `live.start`/`live.stop`.
- No field the browser reads is missing from a Go payload (checked Game, Row, Analysis, Status, PlayState, SyncState, SearchState, queue and analysis events, live.info/stopped).
- Package dependency rules hold as documented (`go list -f .Imports`): `analysis → {msg, openings, pgn}`, `engine → msg` only, `index → {analysis, msg, openings, pgn, store}`, `search → {chesscom, index, lichess, msg, pgn, store, syncer}`, no back edges.
- `go vet ./...` is clean.
- Every language has English's file set, and `de` has exactly English's key count in all 8 files, with no empty value and matching `{holes}` outside the `.one` exemption, and matching tags.
- Rule 19: no media query anywhere in the CSS but 900/560 px (plus reduced-motion/pointer queries).
- The data folder layout matches the doc (config, library, games, analysis, trash, play, cache, engine).
- No Go test touches the repository's `data/` folder; every test uses `t.TempDir()`.
- `build.sh` and `build.ps1` agree on the six targets, the build flags and the version stamping.
- `go.mod` has exactly the two dependencies the doc names, both used; `go.sum` has nothing extra.
- Imported PGN keeps only the first game's mainline for the index while the stored text keeps variations and comments (`internal/server/games.go:109-118`, `internal/pgn`).
- The index cache version is bumped deliberately (`cacheVersion = 6`, `internal/index/index.go:28`) and the cache shape matches the doc.
