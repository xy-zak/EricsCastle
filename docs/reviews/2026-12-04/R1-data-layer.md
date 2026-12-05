# R1 review: Data layer

*Read-only review of `progress-home` @ c521f87, 2026-12-04, by OpenCode SubQ Savant 1.4 (high). Scope: internal/store, pgn, msg, openings, useragent, cmd/ericscastle. Kept as the reviewer wrote it; see [README.md](README.md) for the combined report, which marks what was checked, rejected or downgraded.*

---

# R1 review report

Scope: `internal/store`, `internal/pgn`, `internal/msg`, `internal/openings`, `internal/useragent`, `cmd/ericscastle` (all files, tests included), against `docs/ARCHITECTURE.md` Server Rules 3, 4, 5, 8, the Data folder section and Rule 40. Read-only: I read every file in full and ran only `go vet ./internal/store ./internal/pgn ./internal/msg ./internal/openings ./internal/useragent ./cmd/ericscastle` (clean).

Paths below are relative to `/srv/work/projects/EricsCastle`.

---

## Findings, most severe first

**R1-01 · lens 5 · medium** · [internal/store/play.go:258](/srv/work/projects/EricsCastle/internal/store/play.go:258)
- Rule: Rule 26 / `POST /api/play/finish` (PlayState includes `started`).
- What: `FinishPlayBy` computes `known := ps.Started != ""` *before* `ps.check()` fills in a missing start time. When `Started` is empty, `key` stays `""`, and the zero-value `lastFinish` also has `key == ""`, so the dedupe branch fires and returns an empty id without saving anything:
  ```go
  known := ps.Started != "" // a game the app began has a start time; check() makes one up otherwise
  ...
  key := ""
  if known { key = ...; if s.lastFinish.key == key { return s.lastFinish.id, nil } }
  ```
- Failure: a client finishes a game whose state omits `started` (allowed: `check()` explicitly makes one up) → server returns `{"id":""}`, `Refresh("")` fails silently, and the finished game is never written to `games/`. Worse, after one such finish, `lastFinish.id` holds that game's id while `lastFinish.key` stays `""`, so the *next* start-less finish returns the previous game's id and also saves nothing.
- Direction: only compare when the key is non-empty (or compute the key after `check()`); add a test for a finish with no `started`.
- Confidence: confirmed by reading (not covered by `TestFinishPlayOnce`, which always sets `Started`).

**R1-02 · lens 5 · medium** · [internal/pgn/parse.go:173](/srv/work/projects/EricsCastle/internal/pgn/parse.go:173)
- What: the `Result` tag wins over the movetext result even when the tag is `"*"`:
  ```go
  if r := g.Tags.Get("Result"); slices.Contains(Results, r) { g.Result = r }
  ```
- Failure: an imported PGN with `[Result "*"]` (a stale exporter tag) but movetext ending `1-0` is stored and indexed as unfinished (`Row.Result == "*"`), so it is skipped by Progress and shown as an ongoing game, despite a finished mainline.
- Direction: prefer the movetext result when it is decisive and the tag is `"*"` (or only use the tag when no result token was seen).
- Confidence: confirmed by reading.

**R1-03 · lens 5 · low** · [internal/store/settings.go:167](/srv/work/projects/EricsCastle/internal/store/settings.go:167)
- What: `Settings()` returns `s.settings` by value, but `Settings.Names` is a `[]string` sharing its backing array with the store's internal state:
  ```go
  func (s *Store) Settings() Settings { s.mu.Lock(); defer s.mu.Unlock(); return s.settings }
  ```
- Failure: any caller that sorts/dedupes/edits `Settings().Names` in place mutates the store's settings without the mutex, racing `UpdateSettings`/other readers. Current callers only read, so this is latent, not active.
- Direction: return `slices.Clone(s.settings.Names)` (or make Settings own its slice) and document that the value is safe to keep.
- Confidence: sharing confirmed; impact plausible only.

**R1-04 · lens 5 · low** · [internal/store/fsutil.go:76](/srv/work/projects/EricsCastle/internal/store/fsutil.go:76)
- What: the comment promises `v` is left untouched when a file is broken, but the "copy" is shallow:
  ```go
  // decode into a copy: Unmarshal fills fields before it meets a bad one
  tmp := reflect.New(reflect.TypeOf(v).Elem())
  tmp.Elem().Set(reflect.ValueOf(v).Elem())
  ```
  `encoding/json` reuses existing maps and slice capacity, so `tmp` and `v` share them and a failed decode can leave partial values in `v`'s map/slice.
- Failure: a future caller (or `ReadCache`, if the caller kept the value on error) trusts the contract and uses half-decoded data from a broken file. Today every caller discards `v` on error, so no current impact.
- Direction: decode into a fresh zero value and merge defaults explicitly, or weaken the comment.
- Confidence: sharing is certain; the failure is plausible but not currently reachable.

**R1-05 · lens 5 · low** · [internal/pgn/moves.go:120](/srv/work/projects/EricsCastle/internal/pgn/moves.go:120)
- Rule: Rule 8 / Rule 34 (CheckFEN before the engine).
- What: `CheckFEN` detects "the side that isn't to move is in check" by looking for a *legal* king capture:
  ```go
  for _, m := range pos.ValidMovesUnsafe() {
      if pos.Board().Piece(m.S2()).Type() == chess.King { return nil, errInCheck.With() }
  }
  ```
  A checking piece pinned to its own king cannot legally capture the king, so the check is missed.
- Failure: `[FEN "2r5/8/8/8/8/4k3/2N5/2K5 w - - 0 1"]`-style positions (White king c1, knight c2 pinned by Rc8, Black king in check from the knight, White to move) pass `CheckFEN` and are sent to Stockfish, which is exactly what Rule 34 says must never happen.
- Direction: test attacks on the king square directly (or use the library's check/attack information) rather than searching legal king captures.
- Confidence: plausible, reasoned from `ValidMovesUnsafe` returning only legal moves.

**R1-06 · lens 5 · low** · [internal/store/games.go:128](/srv/work/projects/EricsCastle/internal/store/games.go:128)
- Rule: Rule 4 / Data folder (`trash/<stamp>-<id>/` holds the pgn and its analysis).
- What: the analysis rename is silently skipped on any error, and the trash *parent* folder is never synced:
  ```go
  if a := s.analysisPath(id); os.Rename(a, filepath.Join(dir, id+".json")) == nil {
      syncDir(filepath.Dir(a))
  }
  syncDir(dir)
  ```
- Failure: if the analysis file can't be renamed (permissions, a file where the target should be), the game is trashed but its analysis is orphaned in `analysis/` forever (there is no route to delete an analysis without its game). A crash after `syncDir(filepath.Dir(src))` but before the trash directory entry is durable can lose the trashed game.
- Direction: return/report the analysis move error (or fall back to deleting it), and sync the trash parent as well as the new folder.
- Confidence: confirmed by reading.

**R1-07 · lens 5 · low** · [internal/store/play.go:207](/srv/work/projects/EricsCastle/internal/store/play.go:207)
- Rule: Rule 4 (broken-file rule).
- What: the broken `play/current.json` is renamed aside, but the error is ignored and the folder isn't synced:
  ```go
  aside := fmt.Sprintf("%s.broken-%s", s.path(playFile), time.Now().Format("20060102-150405"))
  os.Rename(s.path(playFile), aside)
  return PlayState{}, errNoPlay
  ```
- Failure: a rename failure leaves the unplayable file in place (every `Play()` retries), and two broken files set aside in the same second collide (the second rename overwrites the first on Unix). After a crash the rename may not be durable.
- Direction: use `readJSON`-style handling with a checked error and a unique suffix, and `syncDir` after the rename.
- Confidence: confirmed by reading.

**R1-08 · lens 1 · low** · [internal/store/play.go:269](/srv/work/projects/EricsCastle/internal/store/play.go:269)
- Rule: Rule 26 / API (`Finishing the same game again ... returns the same id`).
- What: the dedupe remembers only the *last* finish (`lastFinish` is one struct, never cleared). Finishing A, then B, then A again saves A a second time under a new id.
- Failure: a user with two tabs (or a retry after another game was finished) gets a duplicate game file.
- Direction: derive the id deterministically from the key, or keep the finished keys (bounded) instead of only the last.
- Confidence: confirmed by reading.

**R1-09 · lens 5 · low** · [internal/pgn/parse.go:188](/srv/work/projects/EricsCastle/internal/pgn/parse.go:188)
- What: the Variant tag is lowercased but not trimmed: `switch v := strings.ToLower(g.Tags.Get("Variant")); v` with cases `"", "standard", "chess", "from position", "fromposition"`.
- Failure: `[Variant "Standard "]` or `[Variant "From Position "]` (trailing space, common in hand-written PGN) is refused as an unsupported variant, even though the parser is meant to be lenient.
- Direction: `strings.TrimSpace` before the switch.
- Confidence: confirmed by reading.

**R1-10 · lens 5 · low** · [internal/pgn/parse.go:119](/srv/work/projects/EricsCastle/internal/pgn/parse.go:119)
- What: a result token starts a game (`begin`), sets `g.Result`, and `finish()` only drops chunks with no tags, plies *and* result (`g.Result == ""` at [parse.go:159](/srv/work/projects/EricsCastle/internal/pgn/parse.go:159)). A stray result therefore becomes an empty game.
- Failure: text such as `1-0\n1-0` (or a duplicated final result) imports a zero-move game with a result, polluting the library.
- Direction: drop a game with no tags and no plies even when it has a result, or don't `begin` a game on a result token alone.
- Confidence: plausible, confirmed by the control flow.

**R1-11 · lens 5 · low** · [internal/store/ids.go:52](/srv/work/projects/EricsCastle/internal/store/ids.go:52)
- What: `rand.Read(b)`'s error is ignored, and `int(b[i]) % 36` is biased (256 mod 36 = 4, so `a`–`d` are more likely):
  ```go
  rand.Read(b)
  for i := range b { b[i] = idLetters[int(b[i])%len(idLetters)] }
  ```
- Failure: a failed entropy read yields `pl-<date>-aaaaaa`; the retry loop in `FinishPlay` survives collisions, but the id quality is worse than intended and the error is swallowed.
- Direction: handle the error (fall back or return one) and use `rand.Int`/`rand.Text` for an unbiased id.
- Confidence: confirmed by reading.

**R1-12 · lens 1 · low** · [internal/store/ids.go:12](/srv/work/projects/EricsCastle/internal/store/ids.go:12)
- Rule: Rule 5.
- What: the comment says "The app makes three kinds" and lists only `pl-`, `im-`, `li-`; Rule 5 and the Data folder also have `cc-live-<n>` / `cc-daily-<n>`.
- Direction: update the comment (and the package doc in `store.go`, which mentions players but not favourites).
- Confidence: confirmed.

**R1-13 · lens 3 · low** · [internal/store/games.go:33](/srv/work/projects/EricsCastle/internal/store/games.go:33) and [internal/store/analysis.go:76](/srv/work/projects/EricsCastle/internal/store/analysis.go:76)
- What: `ListGames` and `ListAnalyses` are the same directory scan with a different suffix/folder (ReadDir, filter regular files with `ValidID`, `e.Info`, skip errors).
- Direction: one helper `listFiles(dir, suffix string) ([]GameFile, error)`.
- Confidence: confirmed.

**R1-14 · lens 3 · low** · [internal/store/settings.go:79](/srv/work/projects/EricsCastle/internal/store/settings.go:79) vs [internal/useragent/useragent.go:27](/srv/work/projects/EricsCastle/internal/useragent/useragent.go:27)
- What: contact validation exists twice with different character sets. Settings rejects `( ) < > ; , \` but allows `"`; the User-Agent drops `( ) < > ; , \ "` but would allow a backtick.
- Failure: the user saves `a"b@c` (accepted, no error) and it silently never appears in the User-Agent; a future caller of `useragent.String` with a backtick gets a header Settings would have refused.
- Direction: one exported validator (e.g. `useragent.ContactOK`) used by both.
- Confidence: confirmed.

**R1-15 · lens 1 · low** · [internal/openings/suggest.go:85](/srv/work/projects/EricsCastle/internal/openings/suggest.go:85)
- What: the comment says "An empty q offers the families", but `Suggest("", limit)` returns families first and then variations; only the server's limit (20/100, against 149 families) makes the result families-only. `suggest_test.go` itself calls `Suggest("", 5000)` and expects variations.
- Direction: either filter to families when `q == ""`, or fix the comment and the API table (`/api/openings/suggest`: "an empty q lists the families").
- Confidence: confirmed.

**R1-16 · lens 5 · low** · [internal/store/play.go:240](/srv/work/projects/EricsCastle/internal/store/play.go:240)
- What: `clearPlay` removes `play/current.json` without syncing the folder; after a crash a cleared (or finished) game can reappear as in progress.
- Direction: `syncDir(filepath.Dir(...))` after the remove.
- Confidence: confirmed.

**R1-17 · lens 5 · nit** · [internal/store/cache.go:12](/srv/work/projects/EricsCastle/internal/store/cache.go:12)
- What: `cachePath(name)` joins an arbitrary `name`; `ReadCache`/`WriteCache` are exported and only the index passes `"index"` today.
- Failure: a future caller passing `"../config"` writes outside `cache/`.
- Direction: validate the name (letters/digits/`-`/`_` only) as game ids are.
- Confidence: plausible.

**R1-18 · lens 2 · nit** · [internal/store/library.go:238](/srv/work/projects/EricsCastle/internal/store/library.go:238)
- What: `SetFavourite` returns `nil` from its `updateLibrary` callback even when nothing changed, so it rewrites and fsyncs `library.json` on every call (unlike `GamesDeleted`, which returns `errUnchanged`).
- Direction: track whether any mark changed and return `errUnchanged` otherwise.
- Confidence: confirmed.

**R1-19 · lens 2 · nit** · several files
- What: exported surface that nothing outside tests uses: `msg.Msg.Key` and `msg.Error.Key` ([internal/msg/msg.go:49](/srv/work/projects/EricsCastle/internal/msg/msg.go:49), [:73](/srv/work/projects/EricsCastle/internal/msg/msg.go:73)), `pgn.Write` ([internal/pgn/write.go:90](/srv/work/projects/EricsCastle/internal/pgn/write.go:90), only called by `WriteLocal`), `openings.Lookup`, `openings.Book`, `openings.Err` ([internal/openings/openings.go:110](/srv/work/projects/EricsCastle/internal/openings/openings.go:110), [:128](/srv/work/projects/EricsCastle/internal/openings/openings.go:128), [:138](/srv/work/projects/EricsCastle/internal/openings/openings.go:138), tests only), `store.Sites` and `store.Opponents` (only used inside their packages).
- Direction: unexport or delete what isn't part of the package contract.
- Confidence: confirmed with grep.

**R1-20 · lens 5 · nit** · [cmd/ericscastle/main.go:98](/srv/work/projects/EricsCastle/cmd/ericscastle/main.go:98)
- What: with `-port 0`, `net.Listen("tcp", "127.0.0.1:0")` succeeds but the function returns `p == 0`, while the listener is on an ephemeral port.
- Failure: the banner/browser use `http://localhost:0/`.
- Direction: return the port from `ln.Addr()` when `port == 0` (or reject 0).
- Confidence: confirmed.

**R1-21 · lens 5 · nit** · [cmd/ericscastle/main.go:185](/srv/work/projects/EricsCastle/cmd/ericscastle/main.go:185)
- What: the browser-open goroutine sleeps 300 ms and opens the browser even if the app shut down meanwhile; it isn't tied to the signal context.
- Direction: `select` on `ctx.Done()` instead of a bare sleep.
- Confidence: confirmed.

**R1-22 · lens 1 · nit** · [cmd/ericscastle/main.go:194](/srv/work/projects/EricsCastle/cmd/ericscastle/main.go:194)
- Rule: Rule 40.
- What: on the `errc` path (Serve failed) the function returns without `srv.Close()`, so sockets/the analysis queue are not closed the way the Ctrl+C path does (the process exits, so the cost is mostly an abrupt close).
- Direction: `defer srv.Close()` (idempotent) or call it on both paths.
- Confidence: confirmed.

**R1-23 · lens 4 · nit** · [internal/store/library.go:254](/srv/work/projects/EricsCastle/internal/store/library.go:254)
- What: `DeleteGame` and `GamesDeleted` are separate calls; the server calls them one after the other, so a crash between leaves `library.json` metadata for a game that no longer exists.
- Direction: have the delete path clean the metadata in the same operation (or reconcile at start).
- Confidence: confirmed.

**R1-24 · lens 3 · low (outside scope, cited for duplication)** · [internal/engine/conf.go:71](/srv/work/projects/EricsCastle/internal/engine/conf.go:71)
- What: the engine has its own copy of `writeAtomic` (and of the broken-file rename at conf.go:55) identical in intent to [internal/store/fsutil.go:17](/srv/work/projects/EricsCastle/internal/store/fsutil.go:17).
- Note: ARCHITECTURE explicitly gives the engine its own atomic write, and the dependency rule forbids `engine → store`, so a shared helper would need a new leaf package (e.g. `internal/fsutil`) imported by both.
- Confidence: confirmed.

**R1-25 · lens 5 · nit** · [internal/store/fsutil.go:22](/srv/work/projects/EricsCastle/internal/store/fsutil.go:22)
- What: files written through `writeAtomic` are created by `os.CreateTemp` (0600) and replace any existing file's mode; also, when `MkdirAll` creates the folder, the new folder's entry in its parent isn't synced.
- Failure: a hand-edited 0644 data file becomes owner-only after a rewrite; a crash right after the first write into a new `games/`/`analysis/` folder can lose the folder entry.
- Direction: `Chmod` the temp file to 0644 (or preserve the old mode), and sync the parent after creating a folder.
- Confidence: confirmed for the mode; the parent-sync nuance is plausible on ext4.

**R1-26 · lens 5 · nit** · [internal/pgn/key.go:32](/srv/work/projects/EricsCastle/internal/pgn/key.go:32)
- What: `LichessID` treats any 8-character path segment as a game id except the hard-coded `lichessPages`; an 8-character profile/other page URL would become `li-<8>`.
- Direction: only accept a known game URL shape, or extend the page list.
- Confidence: plausible.

---

## Cross-scope notes

- `internal/server/play.go:64` hands the request's `State` straight to `FinishPlayBy` and returns whatever id comes back; nothing requires `started`, which is what makes R1-01 reachable from the API.
- `internal/server/play.go:69` ignores `s.index.Refresh(id)`'s error (relevant to R1-01's empty id).
- `internal/index/index.go:119` re-validates cached ids with `store.ValidID` before trusting them — good.
- `internal/engine/conf.go:55` repeats the `readJSON` broken-file rename; same duplication as R1-24.
- `web/position.js` re-implements position sanity checks in JS that Go also does (`pgn.CheckFEN`); they are separate layers by design, but a future divergence would be hard to notice.

## Checked and fine

- **Rule 5 / ids:** every id-taking store path checks first (`ReadGame`, `StatGame`, `AddGame`, `DeleteGame`, `ReadAnalysis`, `WriteAnalysis`, `StatAnalysis`); `ListGames`/`ListAnalyses` filter names through `ValidID`; `..`, `/`, `\`, dots, spaces and Windows device names are rejected; `gamesMu` serialises add/delete/analysis.
- **Rule 4 / atomic writes:** every file *content* write in the data folder (config, library, games, analysis, play, cache) goes through `writeAtomic`/`writeJSON`; temp file, fsync, rename, folder fsync. The non-atomic operations are renames/removes (noted above).
- **Broken-file rule:** `readJSON` sets aside bad config, library, cache, analysis and play files and the defaults are used; `Play()` sets aside a hand-edited unplayable state; `analysis.Version` mismatch is left alone and counts as none.
- **library.json concurrency:** all reads and writes of `library.json` (`Players`, `Player`, `Favourites`, `updateLibrary`, `CheckNewPlayer`) go through `libMu`; `updateLibrary` is read-modify-write under one lock and skips the write on `errUnchanged`.
- **Trash/cache/play:** trash uses a UTC `yyyymmdd-hhmmss` stamp with collision suffixes and moves the analysis too; cache is rebuildable and its broken file is set aside; `play/current.json` is validated/normalised (`PlayState.check`: names, opponent/bot, FEN via `CheckFEN`+`FEN`, UCI moves replayed, clocks, started) and `FinishPlay` checks the ending.
- **Rule 8:** `pgn.Position` drops castling rights whose king/rook aren't home and en-passant squares no pawn could have passed; `CheckFEN` and `store.check` use it, and `store.check` keeps the start in one form (`pgn.FEN`).
- **PGN tokenizer:** BOM/CRLF/CR, `%` escape lines, nested variations, NAGs, `;`/`{}` comments, loose SAN (`0-0`, `e2e4`, `Ng1-f3`, `exd6 e.p.`), black-first starts from a FEN, missing results (tag after movetext starts the next game), broken tags, unclosed comments/variations and stray `)` are all handled and covered by tests; errors carry game and line.
- **PGN writer:** tag escaping (`\`, `"`, whitespace collapse), clocks `[%clk]`, 80-column wrap, `FormatClock`/`parseClock` round trip, and `WithTags` replacing/adding tags are correct for the tested cases.
- **openings:** the embedded TSV list loads once, keys are EPD keys (transpositions and en passant handled), book positions without names work, `Suggest` puts families first and is alphabetical; `MaxPly`/`ForMoves` stop at the list's depth.
- **msg:** keys are unique across the repo (checked: no duplicate key with different text), holes are filled from `With` pairs, nested errors are translated in the surrounding language, missing translations fall back to English, and `All` returns a clone.
- **useragent:** the header contains only the app, version, repo URL and the optional contact; contacts with spaces, controls or the comment's delimiters are dropped whole (tests cover CRLF injection).
- **cmd / Rule 40:** flags (`-port`, `-data`, `-no-browser`, repeatable/comma-separated `-allow-host`) work; the server binds `127.0.0.1` only; the browser launch, 2 s index watcher, engine manager wiring, `StartAutoSync` and `AutoAnalyseAll` at start are all present; shutdown is `srv.Close()` → `httpSrv.Shutdown(3 s)` → index stop/save → `eng.Close()` (1 s inside), exactly Rule 40's order.
