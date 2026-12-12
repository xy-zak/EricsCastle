# Backend findings (Go)

Read-only review of `main` @ e2705e7. `gofmt -l .`, `go vet ./...` and `go build ./...` are all clean (the output is in
the index README). Most severe / most valuable first.

---

**B-01 · lens 3 (boundaries) · medium · size M** · [internal/server/challenge.go:1](/srv/work/projects/EricsCastle/internal/server/challenge.go:1)
- What: 1,129 lines in one file, doing four unrelated jobs: the lobby's state machine (`challenges` and `heldSeek`/`heldChallenge`, lines 113–595: `resync`, `setFrom`, `added`, `gone`, `started`, `remove`, `addMade`, `waitChallenge`, `expire`, `waitSeek`, `cancelSeek`, `state`, `message`, `broadcast`, the sleep helpers), the HTTP routes (lines 734–1129), the Lichess form rules (lines 645–732: `timeProblem`, `challengeProblem`, `seekProblem`, `validColor`, `validName`, `validRange`, `declineReasons`, `speedWords`), and the wire views (lines 64–146).
- Why it matters: it is the biggest file in the backend and the hardest to hold in your head; a reader looking for "why did a held challenge expire" has to wade through routes, and a change to a route risks the lobby's locking rules (mu, gen, held streams).
- Direction: split without changing any signature:
  - `challengelobby.go`: the `challenges` type and everything that touches `mu`/`gen`/`set`/`seek`/`held` (lines 113–296, 351–595), plus `view`, `userView`, `openLink`.
  - `challengeroutes.go`: the `apiLichess*` handlers and `startSeek`/`startChallenge`/`startOpen` (lines 734–1129).
  - `lichessform.go`: `timeProblem`, `seekProblem`, `challengeProblem`, `speedWords`/`speedWord`, `validColor`, `validName`, `validRange`, `declineReasons` (lines 645–732).
  Callers: `server.go`'s route table (handler names unchanged), `live.go` (`challenges.resync`, `.started`, `.added`, `.gone`, `.stopAll`), `ws.go` (`challenges.message`). ARCHITECTURE rule 73 and the parts list would name the three files.
- Confidence: confirmed (read every line).

**B-02 · lens 3 (contract) · medium · size S** · [internal/server/analysis.go:330](/srv/work/projects/EricsCastle/internal/server/analysis.go:330)
- What: `analyseAllKeys` repeats the query-parameter names `index.ParseQuery` reads, with a comment that admits it:
  ```go
  // analyseAllKeys are the fields POST /api/analyse-all accepts: …
  // Keep them in step with index/query.go.
  var analyseAllKeys = map[string]bool{"q": true, "player": true, …}
  ```
- Why it matters: two hand-kept lists of the same contract. A new library filter added to `query.go` is silently refused by `/api/analyse-all` (`errAllParameter`) until someone remembers this map; a removed one lingers.
- Direction: let the parser own its key set. Either
  - add `index.QueryKeys() []string` (built from the same source `ParseQuery` uses, or a `ParseQueryStrict(v url.Values)` that rejects unknown keys with `errUnknown`), and have `apiAnalyseAll` call it; or
  - decode the JSON body into a `struct{ index.Query; Preset string; IDs []string }` with `DisallowUnknownFields` (Query would need JSON tags, which it doesn't have today).
  The first is smaller: `apiAnalyseAll` builds `url.Values` already, so a strict `ParseQuery` variant fits it exactly. Affected: `analysis.go:341-419`, `index/query.go:86-145`.
- Confidence: confirmed (both lists read; every key in `analyseAllKeys` is in `ParseQuery` today).

**B-03 · lens 3 (boundaries) · medium · size M** · [internal/store/studies.go:1](/srv/work/projects/EricsCastle/internal/store/studies.go:1)
- What: 574 lines holding three things: the shelf's metadata and its validation (`StudyMeta`, `CheckStudyMeta`, `AddStudy`, `UpdateStudyMeta`, `ReplaceStudy`), Eric's side file (`StudySide`, `UpdateStudySide`), and the study trash (`DeleteStudy`, `newStudyTrash`, `studyTrashEntry`, `RestoreStudy`, `PurgeStudyTrash`). `newStudyTrash` (lines 430–448) is also a copy of the trash-folder loop in `DeleteGame` ([games.go:132](/srv/work/projects/EricsCastle/internal/store/games.go:132)):
  ```go
  stamp := time.Now().UTC().Format("20060102-150405")
  dir := filepath.Join(trashDir, stamp+"-"+id)
  for n := 2; ; n++ { … dir = … fmt.Sprintf("%s-%s-%d", stamp, id, n) }
  ```
- Why it matters: the trash-folder naming rule (`<stamp>-<id>[-n]`) is now implemented twice, and `trashStamp`/`numbered` in trash.go decode it: a change to the format in one place breaks restoring in the other. The file itself is three cohesive units glued together.
- Direction: extract `newTrashDir(parent string, id string) (string, error)` (the stamp, the `-n` loop, `MkdirAll`, the fsync) into `trash.go` and call it from `DeleteGame` and `newStudyTrash`. Split the file into `studies.go` (metadata and validation), `studyside.go` (`StudySide`, `UpdateStudySide`) and `studytrash.go` (delete, restore, purge, `studyTrashEntry`).
- Confidence: confirmed (both loops read; the duplication is exact apart from the parent folder).

**B-04 · lens 1 (duplication) · low · size S** · [internal/server/engine.go:342](/srv/work/projects/EricsCastle/internal/server/engine.go:342)
- What: `sanLine` is character-for-character `analysis.SANLine` ([internal/analysis/pass.go:317](/srv/work/projects/EricsCastle/internal/analysis/pass.go:317)), which is exported and whose package the server already imports:
  ```go
  func sanLine(pos *chess.Position, uci []string) []string { … pgn.DecodeUCI … pgn.SAN … }
  ```
  The same file's `whiteView` ([ws.go:470](/srv/work/projects/EricsCastle/internal/server/ws.go:470)) is `analysis`'s unexported `flip` ([pass.go:283](/srv/work/projects/EricsCastle/internal/analysis/pass.go:283)).
- Why it matters: the "a line stops at the first illegal move" rule exists twice; a fix in one (say, stopping on a null move) misses the other.
- Direction: delete `sanLine`, call `analysis.SANLine` in `apiHint` (engine.go:312); export `analysis.Flip(v int, black bool) int` (or move `flip` into `pgn`/a shared place) and use it in `whiteView`. Affected: `internal/server/engine.go`, `internal/server/ws.go`.
- Confidence: confirmed (both bodies compared).

**B-05 · lens 1 (naming) · low · size S** · [internal/index/progress.go:216](/srv/work/projects/EricsCastle/internal/index/progress.go:216)
- What: `Era.Speedup float64 \`json:"perWeek"\`` – the Go field and its JSON name disagree, and the browser reads `e.perWeek` ([web/views/progresstime.js:97](/srv/work/projects/EricsCastle/web/views/progresstime.js:97)).
- Why it matters: a reader of the Go type (or a search for `perWeek`) finds nothing; `Speedup` sounds like a speed factor.
- Direction: rename the field to `PerWeek` (the JSON tag stays). Affected: `progress.go:216`, `progresstime.go:163`.
- Confidence: confirmed.

**B-06 · lens 2 (minimalism) · low · size S** · [internal/store/ids.go:40](/srv/work/projects/EricsCastle/internal/store/ids.go:40)
- What: three pairs of one-line wrappers: `CheckID` → `checkID` (ids.go:40, 42), `CheckStudyID` → `checkStudyID` ([studies.go:101](/srv/work/projects/EricsCastle/internal/store/studies.go:101)) and `NoStudy` → `notFoundStudy` ([studies.go:106](/srv/work/projects/EricsCastle/internal/store/studies.go:106)).
- Why it matters: two names for one function in three places; a reader has to check whether the exported one checks more (it doesn't).
- Direction: export the implementation (`func CheckID(id string) error`), keep the unexported name out, and call the exported one inside the package; or keep the unexported ones and drop the exported aliases if no caller needs them (`CheckID` and `CheckStudyID` are called from the server, so export them and delete the lowercase twin). `NoStudy` can be `NotFound` style: rename `notFoundStudy` to `NoStudy` and use it everywhere.
- Confidence: confirmed (the bodies are one call each).

**B-07 · lens 2 (abstraction) · low · size S** · [internal/server/playercard.go:54](/srv/work/projects/EricsCastle/internal/server/playercard.go:54)
- What: `cardCache` with its generic `get`/`put` (lines 54–97) is a small TTL cache with a size cap – the same thing `fetchcache.Cache` is, memory-only (`Store` nil, `MaxAge` set, LRU of `MaxEntries`), which `explorer`, `tablebase` and `wikibooks` already use.
- Why it matters: a fourth caching implementation with its own eviction policy ("drop the one expiring soonest", a linear scan on every insert) instead of the reviewed one.
- Direction (opinion): two `fetchcache.Cache[cardProfile]` / `[lichess.Record]` with `MaxAge` and `MaxEntries: cardCacheLimit`, and a `Get` whose `Fetch` returns the site error (a small `memOnly` wrapper could hide the required `Fetch`). If you prefer to keep it, say in its comment why (it caches by hand, never fetches inside).
- Confidence: confirmed that the two are the same shape; whether replacing it is worth it is an opinion.

**B-08 · lens 1 (magic numbers) · low · size S** · [internal/engine/engine.go:592](/srv/work/projects/EricsCastle/internal/engine/engine.go:592)
- What: `option{"UCI_Elo", strconv.Itoa(min(max(req.Elo, 1320), 3190))}` – the bot's range as literals, while `store.MinElo`/`MaxElo` own it (and engine can't import store).
- Why it matters: the range is in store (constants), engine (literals), server (`/api/info`) and the JS slider (now from `/api/info`). Changing it in store leaves the engine's clamp behind.
- Direction: move the range to a package both can import (`internal/msg`? no – a tiny `internal/bot` or put it in `pgn`? neither fits). The cleanest is `engine.MinElo/MaxElo` (the UCI engine's own limit) and `store` referring to `engine`'s? The store's dependency rules don't allow store → engine (store is below). So declare it once in a neutral leaf package (e.g. `internal/limits`) or accept the duplication and add a test that `store.MinElo == engine` clamp bounds. A test is the cheapest honest fix.
- Confidence: confirmed (both values compared).

**B-09 · lens 1 (duplication) · low · size S** · [internal/analysis/annotate.go:166](/srv/work/projects/EricsCastle/internal/analysis/annotate.go:166)
- What: the "a comment's text can't hold braces or a `[%…]` command" rule is written twice: `commentParts` (annotate.go:166–183) does `strings.NewReplacer("{", "(", "}", ")")`, and `pgn`'s tree writer does the same plus `[%` in `noteReplacer`/`noteText`/`commentWord` ([internal/pgn/treewrite.go:133](/srv/work/projects/EricsCastle/internal/pgn/treewrite.go:133)).
- Why it matters: PGN comment escaping is a format rule; two versions in two packages will differ (the analysis one doesn't escape `[%`, so a comment holding `[%eval]` is read back as a command).
- Direction: `pgn` exports `CommentSafe(text string) string` (and `NoteText` for the added-comment case), and `annotate.go` uses it. Affected: `internal/pgn/treewrite.go`, `internal/analysis/annotate.go`.
- Confidence: confirmed (the rule differs: `[%` is only escaped in pgn's).

**B-10 · lens 1 (behaviour) · low · size S** · [internal/fetchcache/cache.go:167](/srv/work/projects/EricsCastle/internal/fetchcache/cache.go:167)
- What: in `Get`, a caller waiting on another request's flight returns `v, ctx.Err()` when its context ends (line 183), losing the expired old copy that `orStale` would have allowed:
  ```go
  case <-waiting.done:
      return c.orStale(waiting.v, waiting.err, old)
  case <-ctx.Done():
      return v, ctx.Err()
  ```
- Why it matters: a Wikibooks reader whose request was cancelled gets nothing, though an old page exists and `UseStale` allows it. Small, but the two paths differ for no stated reason.
- Direction: `return c.orStale(v, ctx.Err(), old)` in the cancel branch (or document why a cancelled caller gets no stale copy). Affected: `fetchcache/cache.go:183`.
- Confidence: likely (the behaviour is clear; whether it is intended is not documented).

**B-11 · lens 1 (duplication) · low · size S** · [internal/pgn/parse.go:389](/srv/work/projects/EricsCastle/internal/pgn/parse.go:389)
- What: `(*parser).moveLabel` builds "12." / "12..." from the FEN fields, and `moveLabel(pos *chess.Position)` in [tree.go:248](/srv/work/projects/EricsCastle/internal/pgn/tree.go:248) does exactly the same; `moveCount` (tree.go:241) and `write.go`'s `MoveNumber` (write.go:127) read the same two FEN fields again.
- Why it matters: four readers of "the fullmove number and the side to move" in one package.
- Direction: the parser calls `moveLabel(p.pos)`; `moveCount`/`MoveNumber` share one `fenParts(pos)` helper (number, black, full FEN fields) in `moves.go`.
- Confidence: confirmed.

**B-12 · lens 3 (responsibility) · low · size S** · [internal/server/games.go:1](/srv/work/projects/EricsCastle/internal/server/games.go:1)
- What: 552 lines covering the library list and its suggestions (33–57), the game payload (59–223), delete/selection/favourites (225–443), ids (445–464), import (466–522) and the openings routes (524–552).
- Why it matters: it is the file named after the central noun, so everything lands in it; the payload type (`game`, `ply`, `variation`, `gameTree`) alone is 140 lines.
- Direction: `gameload.go` (the payload types and `answerGame`/`gamePayload`/`makePly`), `library.go` (`apiLibrary`, `apiSuggest`, `apiLibraryIDs`, `known`), `import.go` (`apiImport`), `openings.go` (`apiOpenings`, `apiOpeningsSuggest`). The delete/favourite routes can stay in `games.go` with the trash helpers they call.
- Confidence: confirmed (file read; the split is a judgement).

**B-13 · lens 1 (consistency) · nit · size S** · [internal/index/facts.go:47](/srv/work/projects/EricsCastle/internal/index/facts.go:47)
- What: `Facts`/`SideFacts` mixes long camelCase JSON names with abbreviations the rest of the API never uses: `bookw`, `cmoves`, `cerrs`, plus `BookW` for "win % as the book was left".
- Why it matters: this is cached internal JSON (not the API), so it is only a readability cost – but it is the file Progress reads.
- Direction: `bookWin`, `clockMoves`, `clockErrs`, `bookW` → `bookWin`. Bump `index.cacheVersion` (7) since old entries would decode into the new names as zero.
- Confidence: confirmed.

---

## Backend areas that are clean

- `internal/pgn` (parser, lexer, tree, tree writer): one responsibility per file, real doc comments, the tricky rules (classify, Annotated) explained where they live.
- `internal/fetchcache`: a small generic with a clear contract; the Gate is singular and documented.
- `internal/store`'s locking (one mutex per file, `updateLibrary`/`updateStudies` read-change-write) is consistent and documented.
- `internal/analysis`'s queue: the state machine is hard, but its `current`/`job`/`State` split and the comments on bumping and saving are the best-documented hard code in the repo.
- The engine's two-slot design, and its install's swap, match ARCHITECTURE's rules.
