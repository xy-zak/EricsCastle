# Cross-cutting findings: Go ↔ JS rules, contracts, tests, tooling and docs

Read-only review of `main` @ e2705e7. X-01… are boundaries and duplicated rules; D-01… are documentation.

---

## The same rule in two languages

**X-01 · lens 3 (boundaries) · medium · size L** · [internal/index/row.go:127](/srv/work/projects/EricsCastle/internal/index/row.go:127)
- What: the speed vocabulary is copied across both languages:
  - Go: `index.Speeds` (row.go:127, 7 words), `lichess.speeds` (client.go:85, Lichess's perf names), `search.topSpeeds` (search.go:167), `search.lichessPerfs` and `explorerSpeed` (search.go:161, 698), `explorer.Speeds` (explorer/client.go:39).
  - The band rule (`base + 40×inc`, `<30 <180 <480 <1500`) is written three times: `index.Speed` (row.go:408–444), `lichess.Speed`/`Estimate` (challenge.go:95–114) and `web/views/lichessrules.js` `speedOf` (line 12–16).
  - JS: `views/library.js:30`, `views/progress.js:32`, `views/search.js:34–37`, `views/analyse.js:60`, `views/players.js:178`.
- Why it matters: a new band or a renamed speed has to be changed in up to eight places, and the browser's chips, the server's filter validation (`index.ParseQuery` refuses a speed it doesn't know) and the explorer's own names are kept in step only by hand. ARCHITECTURE rule 73 explicitly promises "the browser has the same rules".
- Direction: one owner for the bands and the library's words, and send it to the browser:
  - `internal/speed/speed.go` (stdlib only): `Speeds []string`, `Band(base, inc int) string`, `Estimate(base, inc int) int`, `LichessName(string) string`. `index` and `lichess` import it (both are above a leaf); `explorer.Speeds` stays Lichess's API names for its query, mapped from the library's.
  - `/api/info` gains `speeds` and the band cut-offs (as `bot` already sends its numbers), and `views/words.js`'s `speedName` plus the chips read them; `speedOf` in `lichessrules.js` takes the table from `S.info`.
  Affected: `index/row.go`, `index/query.go`, `lichess/challenge.go`, `search/search.go`, `server/server.go` (`apiInfo`), `web/state.js`, `web/words.js`, `web/views/{analyse,search,library,progress,players,lichessrules,playlive}.js`.
- Confidence: confirmed (every list grepped).

**X-02 · lens 3 (contract) · medium · size M** · [web/analysis/evalbar.js:15](/srv/work/projects/EricsCastle/web/analysis/evalbar.js:15)
- What: Lichess's win % and the mate encoding are implemented in Go (`analysis.Win`, `analysis.CP`, `MateCP`, [maths.go:54](/srv/work/projects/EricsCastle/internal/analysis/maths.go:54)) and again in JS (`WIN_K`, `winPct`, `winCp`, `MATE_CP`, `evalScore`, evalbar.js:15–33), and nothing checks that the two agree. The comment says "as analysis.Win", but a comment isn't a test.
- Why it matters: the eval bar, the graph and the arrows are drawn from the JS curve while the labels, accuracy and Progress come from the Go one; if either changes (a clamp, the mate scale), the numbers on the board and the numbers under it disagree silently. The same is true of the label list (`analysis.Notable` vs `labels.js` `LABELS`) and the clock bins (the catalog test ties their *words* to the Go constants, not their values).
- Direction: send the numbers from the server and test them:
  - `/api/info` gains `eval: {winMultiplier, cpCeiling, mateCp}` and `evalbar.js` reads them from `S.info` (as `play.js` reads `S.info.bot`);
  - a Go test in `internal/analysis` pins a small table of `(cp, win)` and `(mate, cp)` pairs, and the graph e2e suite (which already imports `evalbar.js`) checks the JS against the same table copied into `test/e2e/graph.test.js` or served by the test server.
  Affected: `internal/server/server.go`, `web/analysis/evalbar.js`, `web/analysis/evalgeom.js`, `test/e2e/graph.test.js`.
- Confidence: confirmed that nothing ties them (grep for `winPct` in Go tests: none; the e2e graph suite feeds made-up analyses).

**X-03 · lens 3 (contract) · medium · size S** · [internal/store/settings.go:77](/srv/work/projects/EricsCastle/internal/store/settings.go:77)
- What: the language-code grammar has four implementations, and they disagree about region subtags:
  - `store/settings.go:77` `langCode = ^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$` (the app's language – accepts `pt-BR`);
  - `store/studies.go:86` `languagePattern = ^[a-z]{2,3}$` (a study's);
  - `study/catalogue.go:49` `langPattern = ^[a-z]{2,3}$` (the catalogue's);
  - `web/views/studykit.js:59` `CODE = /^[a-z]{2,3}$/i` (the picker's "Other" field).
  `docs/TRANSLATING.md:28` tells translators to use `pt-BR`, and `web/i18n` accepts it; a study can't be tagged with the same language.
- Why it matters: the same person can run the app in `pt-BR` but can't say a study is in it; the German study is `de` in one place and could be `de-DE` in another. The four regexes will drift.
- Direction: decide the grammar once. Recommended: allow the region everywhere (`^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$`), export it from `store` (it validates both the setting and studies) and use it in `study`/`catalogue` and `studykit.js` (which gets it from the shelf's answer or repeats it with a comment pointing at the Go one). If the region is unwanted for studies, say why in TRANSLATING.md and rule 80. Affected: the four files, `docs/ARCHITECTURE.md` rule 80 and the `/api/studies` row.
- Confidence: confirmed (all four read; TRANSLATING.md says `pt-BR`).

**X-04 · lens 3 (contract) · low · size S** · [internal/lichess/study.go:150](/srv/work/projects/EricsCastle/internal/lichess/study.go:150)
- What: "what a Lichess name is" is written four times: `lichess.userNamePattern` `^[A-Za-z0-9_-]{2,30}$` (study.go:150), `server/challenge.go` `nameRE` (the same), `store/library.go:134` `playerName` `^[A-Za-z0-9_-]{1,50}$` (looser), and `web/views/playsetuplichess.js:47` `isName` (the same as the first two).
- Why it matters: the store accepts names the Lichess API route then refuses (or the reverse after a change); the JS pre-check can disagree with the server's sentence.
- Direction: `lichess.ValidName(name string) bool` (it owns the site's rule), used by `challenge.go` and `store.CheckPlayerName` for the Lichess site (Chess.com names are the same shape); drop the JS check and show the server's 400 sentence in place (the sheet already has a place for it).
- Confidence: confirmed.

**X-05 · lens 1 (duplication) · low · size S** · [internal/pgn/write.go:127](/srv/work/projects/EricsCastle/internal/pgn/write.go:127)
- What: writing "number + SAN" is implemented in `pgn` (`MoveNumber`, write.go:127, and `Wrap`), in `openings` (`movesText`, suggest.go:22–34) and in `wikibooks` (`FormatLine`, page.go:512–528); in JS in `movelist.js` (render, 71–84), `movetree.js` (`Out.move`, 269–274), `enginepanel.js` (`numbered`, 27–37) and `playkit.js` (`lookingBack`, 71–77).
- Why it matters: the "12." / "12…" rules (a Black move that starts a line, after a comment) are subtly different in each, which is why the move tree and the engine panel can disagree.
- Direction: `pgn.Numbered(ply int, sans []string) string` for Go (openings and wikibooks use it), and `web/words.js` `numbered(ply, sans)` for JS, with the "need a number" rule as an argument. The move tree keeps its own flow logic (paragraphs), but its number text comes from the helper.
- Confidence: confirmed.

**X-06 · lens 1 (duplication) · low · size S** · [internal/pgn/classify.go:50](/srv/work/projects/EricsCastle/internal/pgn/classify.go:50)
- What: the annotation-mark → NAG table is written twice: `glyphNAG` in `pgn/classify.go:50–54` and `evalNAGs` in `wikibooks/study.go:263–266` (the same entries for `= ∞ += ⩲ =+ ⩱ ± ∓ +/− −/+ +− −+`).
- Why it matters: the Wikibooks theory table's evaluation marks become PGN NAGs in one copy while the reader of the same marks uses the other; a mark added to one is left out of the other.
- Direction: `pgn.GlyphNAG(mark string) (int, bool)` (exported from classify.go) and `wikibooks` calls it.
- Confidence: confirmed (the maps compared entry by entry).

**X-07 · lens 1 (duplication) · low · size S** · [web/position.js:9](/srv/work/projects/EricsCastle/web/position.js:9)
- What: the start position is written in `pgn.StartFen` (pgn.go:97), `web/position.js:9`, `web/views/studypage.js:15` (F-14), `web/views/import.js:93` (a placeholder, acceptable), and `engine`'s "startpos". The `if start == pgn.StartFEN { start = "" }` normalisation is also repeated (`analysis/pass.go:119`, `annotate.go:114` `startOf`, `store/play.go:142`, `index/facts.go:98`).
- Why it matters: small, but the "empty means standard start" convention is a contract between Go and JS (`start: "" | FEN`) and each side re-derives it.
- Direction: `pgn.StartFEN` is already the owner for Go; add `position.START`-based helpers in JS (`isStart(fen)`, `startOrEmpty(fen)`) and use them instead of string literals. `analysis` can use one `pgn.StartOrEmpty(start)`.
- Confidence: confirmed for the copies.

**X-08 · lens 3 (contract) · low · size S** · [web/views/studyreader.js:559](/srv/work/projects/EricsCastle/web/views/studyreader.js:559)
- What: "the tablebase covers ≤ 7 pieces and no castling" is checked in Go (`tablebase.Normalise`, [tablebase.go:105](/srv/work/projects/EricsCastle/internal/tablebase/tablebase.go:105): piece count, castling field) and again in JS (`tbWhy`, studyreader.js:559–566: a piece count over the placement and chess.js's castling rights).
- Why it matters: the browser's check exists so a hopeless request isn't made and the pane can say why; the server must check anyway. Both count pieces by scanning the placement, in different ways (Go counts non-digit characters, JS `/[a-z]/i`).
- Direction: keep both (the server must not trust the browser), but note the contract in one comment on each side, and have the JS say the same words as the server's 400 for a disagreement. No code move.
- Confidence: confirmed.

**X-09 · lens 1 (duplication) · low · size S** · [internal/server/clock.go:5](/srv/work/projects/EricsCastle/internal/server/clock.go:5)
- What: `clockName(limit, inc)` (server) and `minutes(seconds)` ([lichess/challenge.go:197](/srv/work/projects/EricsCastle/internal/lichess/challenge.go:197)) both format a clock in minutes ("10", "0.5"); `clockName` is `minutes(limit) + "+" + inc`.
- Why it matters: two spellings of a Lichess clock will differ for a half minute one day.
- Direction: `lichess.Minutes(seconds int) string` exported, and `clockName` uses it (or move `clockName` into `lichess`, where the clock's forms are already). Affected: `server/clock.go`, `lichess/challenge.go`, `playsetuplichess`'s view of it.
- Confidence: confirmed.

**X-10 · lens 1 · nit · size S** · [internal/index/facts.go:356](/srv/work/projects/EricsCastle/internal/index/facts.go:356)
- What: the same tiny helpers are redefined per package: `ptr` (index/facts.go:356, analysis/analysis.go:218, analysis/divider.go uses it too), `round1` (analysis/maths.go:133, index/facts.go:358), `abs` (index/progresstime.go:194, analysis/divider.go:113).
- Why it matters: Go can't share a generic method without a package, so this is the cost of the boundary rules – but three copies of `ptr` is where a reader looks twice.
- Direction (opinion): one `internal/num` (or add `Ptr` to an existing leaf such as `pgn`? no) with `Ptr[T]`, `Round1`, `Abs`; or leave it and accept that Go's generics make this the cheapest option. Not urgent.

---

## Tests and tooling

Checked, no findings:

- **Go tests** share real helpers instead of copying them: `internal/server/server_test.go`'s `newTestServer`/`newEngineServer`/`newServerAt`/`do` are used across the package's ~40 test files, `decode[T]`/`errorOf` across the engine tests, and `engine/enginetest` is the one fake UCI engine (`TestMain` runs the test binary as the engine). The wikibooks and study tests have their own `helpers_test.go`.
- **Browser tests** are one record per suite in `test/e2e/suites.js`, one shared harness in `lib.js` (no fixed sleeps but where time is the assertion), and the `--changed` selection is derived from the records, not from a second list.
- **Tooling**: `scripts/gotest` and the e2e runner take one flock so heavy runs queue; `scripts/build.sh` and `scripts/smoke.sh` are documented at the top and the smoke test exercises the binary end to end. `go vet`, `gofmt` and `go build` are clean.
- `staticcheck`/`deadcode` aren't installed on this machine, so no machine-checked dead-code pass was possible; a script over `web/**.js` found no unused JS export; no unused Go export stood out on reading.

---

## Documentation

**D-01 · lens 4 (documentation) · medium · size M** · [docs/ARCHITECTURE.md:598](/srv/work/projects/EricsCastle/docs/ARCHITECTURE.md:598)
- What: the API table is introduced as "Every route and socket message" (the section index at line 19 says "Every route and socket message"), but 14 routes that exist in `server.go` are missing, as are 7 socket message types:

  | Missing routes | Where it exists |
  |---|---|
  | `GET /api/lichess/challenges` | server.go:230 |
  | `POST /api/lichess/seek`, `DELETE /api/lichess/seek` | 231–232 |
  | `POST /api/lichess/challenge`, `/challenge/ai`, `/challenge/open` | 233–235 |
  | `POST /api/lichess/challenges/{id}/accept`, `/decline`, `/cancel` | 236–238 |
  | `POST /api/lichess/handoff`, `DELETE /api/lichess/handoff`, `POST /api/lichess/handoff/sync` | 220–222 |

  Missing from the `/ws` table: `lgame`, `lgame.gone`, `lgame.saved` (ws.go:33–35), `challenges`, `challenge`, `challenge.gone`, `seek` (36–39). They are described in rules 70 and 73 and in `ws.go`'s own comment, but not where a client author looks.
- Why it matters: the table is the app's only contract document for the browser; a route missing from it is one nobody can find (I checked by parsing the table and diffing it against the mux).
- Direction: add the rows (they can be short, pointing at rules 70, 73 and 75), or generate the table from `routes()` in a test (a `TestRoutesDocumented` that fails on an undocumented `m.HandleFunc`) so it can't drift again.
- Confidence: confirmed (a script diffed the table against `routes()`; the only other differences are formatting: `GET /` vs `GET /{$}`, the `?annotated=1` suffix and `/static/…`).

**D-02 · lens 4 (documentation) · medium · size S** · [docs/ARCHITECTURE.md:473](/srv/work/projects/EricsCastle/docs/ARCHITECTURE.md:473)
- What: the UI dependency rule names things that don't exist:
  > They ask for things through the `app` object in `state.js` (`app.go`, `app.setArgs`, `app.args`, `app.setSettings`, `app.cycle`, `app.revealData`, `app.find`) … A view's own helper module (`import.js`, `castle.js`, `playsetup.js`) …
  `app.cycle` and `app.find` are nowhere in the code (grep: none), `castle.js` is `castleboard.js`, and the same list is repeated in [web/state.js:63](/srv/work/projects/EricsCastle/web/state.js:63) (`// filled in by app.js: go(…), setArgs(…), setSettings(…), setLanguage(code), cycle(name), revealData()`), while `app.href` (which exists) isn't named.
- Why it matters: a reader (or a new view) looks for `app.find` and finds nothing; stale names in a rule are how a rule stops being trusted.
- Direction: list what `app.js` really sets: `go`, `href`, `setArgs`, `args`, `setSettings`, `setLanguage`, `revealData`; fix `castle.js` → `castleboard.js` in both places.
- Confidence: confirmed (grep).

**D-03 · lens 4 (documentation) · low · size S** · [docs/ARCHITECTURE.md:416](/srv/work/projects/EricsCastle/docs/ARCHITECTURE.md:416)
- What: the parts list says `guide.js` "the few keys there are registry groups them (`keyList`), so it says what ? says". `keyList` no longer exists in `ui.js` (it was removed with most shortcuts; `AS-BUILT.md:99` even records the removal), and `guide.js` now hard-codes its key tables (F-19).
- Why it matters: the doc describes a design that was deliberately dropped, and hides the maintenance risk that replaced it.
- Direction: say that the Guide's key section is written by hand for now (or restore `keyList`, F-19), and drop the "what ? says" claim (there is no `?` dialog: rule 14 says so).
- Confidence: confirmed (grep for `keyList`: only the docs).

**D-04 · lens 4 (documentation) · medium · size L** · [docs/ARCHITECTURE.md:496](/srv/work/projects/EricsCastle/docs/ARCHITECTURE.md:496)
- What: many rules still name keyboard shortcuts that no longer exist. The app registers exactly six keys (`/`, ←, →, Home, End, `f`, `Esc`; `ui.js`'s `KEYS`, 21 bindings), but the rules name dozens more: rule 51 "`[ Analyse game ]` (`a`)", rule 55 "`[ Cancel ]` (`x`)", rule 56 "`a` with games ticked … `f` … `b` … `u` … `v`", rule 58 "`a`", "`p`", rule 60 "`y`", rule 62's Progress keys, rule 64 "`w`", "`n`", rule 67, rule 72 "`f`", rule 74 "`r`", "`l`", "`x`", "`⇧A`", "`⇧D`", "`n`", rule 75. `AS-BUILT.md:99` records that they were deliberately removed ("nearly every shortcut is gone … a button does each thing").
- Why it matters: rule 14 is correct ("there are only a few keys"), and rules 51–76 contradict it; a reader can't tell which is the truth, and translators copy the letters into the catalogs.
- Direction: go through the rules and drop every parenthesised key that isn't one of the six (or write "the button" instead), keeping the ones the board owns (← → in a field, etc.). This is a large but mechanical docs edit; it can be one commit per area (Play, Analyse, Library, Progress, Lichess).
- Confidence: confirmed for the examples cited (grep of `key({` in `web` gives the six).

**D-05 · lens 4 (documentation) · low · size S** · [docs/ARCHITECTURE.md:217](/srv/work/projects/EricsCastle/docs/ARCHITECTURE.md:217)
- What: the parts list leaves out three modules that exist: `web/range.js` and `web/challenges.js` (both shared, both used by several views) and `web/views/playercard.js`. `range.js` is described in rules 13 and 67, `challenges.js` in rule 74, but neither is in the list the section is named for.
- Why it matters: the parts list is the map; a module missing from it is found only by grep.
- Direction: add three lines (range.js: the two-thumb slider; challenges.js: the challenge cards and the expected game; playercard.js: the live game's player cards), and keep the list checked by a test if you want it to stay exact.
- Confidence: confirmed (script: every `web/*.js` and `web/views/*.js` checked against the doc).
