# R3 review: Engine & analysis

*Read-only review of `progress-home` @ c521f87, 2026-12-04, by OpenCode SubQ Savant 1.4 (high). Scope: internal/engine (+enginetest), internal/analysis. Kept as the reviewer wrote it; see [README.md](README.md) for the combined report, which marks what was checked, rejected or downgraded.*

---

# R3 review: `internal/engine` and `internal/analysis`

Scope read in full: `internal/engine/{engine,uci,install,conf,manifest,proc_other,proc_windows}.go`, `internal/engine/enginetest/enginetest.go`, `internal/engine/{engine,install,stockfish}_test.go`, and `internal/analysis/{analysis,maths,divider,classify,perf,pass,annotate,queue}.go` with all their `_test.go` files. `docs/ARCHITECTURE.md` was read in full first. `go vet ./internal/engine/... ./internal/analysis/...` is clean. No tests were run (read-only review). The Lichess maths was re-checked against the current lila `AccuracyPercent.scala`, scalachess `eval.scala` and `Divider.scala`, and scalalib `Maths.scala`, and recomputed independently in Python.

---

## R3-01 · lens 1 (with a lens-5 consequence) · medium · Rule 39
**`internal/engine/install.go:153`, `internal/engine/engine.go:656-686`** (also `Close`, `engine.go:699`)

**What is wrong.** Rule 39 says the old `stockfish-19/` is replaced "with both processes stopped". `holdAll` only *waits* for each slot with a shared 30 s deadline and then quietly proceeds without it:

```go
// install.go
release := m.holdAll(30*time.Second, errReinstalled)
defer release()
...
// engine.go holdAll
for _, s := range []*slot{m.live, m.work} {
    select {
    case s.sem <- struct{}{}:
        held = append(held, s)
        ...
    case <-deadline.Done():
    }
}
```
The install renames `stockfish-19/` and `os.RemoveAll(old)` afterwards regardless.

**Failure scenario.** A Deep pass (4M nodes per position) holds the work slot for minutes. After 30 s the install replaces and deletes the engine's directory underneath the running Stockfish. On Linux the search keeps running from the deleted inode while `engine.json` now names the new binary (the running result is still used); on Windows `os.Rename(final, old)` fails with a sharing violation and the user gets "The old engine couldn't be replaced…" after an 80 MB download. Also `Close` can return while the install goroutine is still inside `holdAll` (it waits only 10 s for `installDone`), so the program may exit mid-replace, leaving `.old-*`/`.install-*` only.

**Direction.** Make the timeout a failure (restore the old dir, report it) or cancel the running work search the way the live one is cancelled, so the replace only happens with both slots held.

**Confidence.** Confirmed by reading; the Linux/Windows consequences are standard OS behaviour.

---

## R3-02 · lens 1 · medium · API table (`POST /api/engine/custom`, "409 while installing") and Rule 39
**`internal/engine/engine.go:327-367` (`UseCustom`), `370-398` (`ResetCustom`); `internal/server/engine.go:110`**

**What is wrong.** The documented 409 while installing is never produced: `UseCustom` checks `m.closed` but never `m.installing`, so the server's `errors.Is(err, engine.ErrBusy)` branch is unreachable. `ResetCustom` has no check at all, and the Settings UI only guards `install()` (`web/views/settings.js:295`), so Use and Reset are both reachable during a download.

```go
// apiEngineCustom: the 409 is documented, and handled…
st, err := s.engine.UseCustom(r.Context(), p)
if err != nil {
    if errors.Is(err, engine.ErrBusy) { s.engineError(w, err); return }
```
```go
// UseCustom: … no ErrBusy anywhere
m.mu.Lock()
if m.closed { … }
if err := writeConf(m.dir, c); err != nil { … }
m.conf, m.broken, m.installErr = c, nil, nil
```

**Failure scenario.** Reset during an install: if `stockfish-19/` still holds the old exe, `ResetCustom` writes `engine.json` pointing at it, and the install then deletes it → broken engine after the install; if there is none yet, the reset removes `engine.json` and the install writes it back → the reset appears undone. A custom engine chosen mid-install silently discards the download (kept on disk but unused) and no 409 is shown.

**Direction.** Check `m.installing` under `m.mu` in both and return `ErrBusy` (and let the UI guard Use/Reset too).

**Confidence.** Confirmed by reading.

---

## R3-03 · lens 1 · low · WS table (`{t:"queue", running: {id, ply, plies, preset} | null, queued: n, auto}`)
**`internal/analysis/queue.go:55-61`, `internal/server/analysis.go:164-165`**

**What is wrong.** `Running.Points` has a JSON tag and the server sends `st.Running` straight into the queue message, so every `queue` broadcast carries the whole points array, although the WS table says the running object is only `{id, ply, plies, preset}` and the `analysis` running message already carries the points.

```go
type Running struct {
    ID string `json:"id"`; …; Preset string `json:"preset"`
    Points []Point `json:"points"` // the positions searched so far, from the start
}
…
s.hub.broadcastQueue(map[string]any{"t": "queue", "running": st.Running, …})
```

**Cost.** For a 200-ply game every queue message (up to 4/s, to every window) repeats up to 200 points that were already sent in `analysis` messages; `web/views/analyse.js` `onQueue` only reads `running.id` and the count, and `syncQueue` reads points from the HTTP route. The HTTP API's queue does document points, so `State()` should keep them; the WS message should send a stripped shape.

**Direction.** Build the WS running object without points (or split `Running` into the API shape and a WS shape).

**Confidence.** Confirmed by reading.

---

## R3-04 · lens 1 · low · Rule 40
**`internal/server/server.go:93-98`, `internal/analysis/queue.go:304-318`, `internal/engine/uci.go:24`, `481-484`**

**What is wrong.** Rule 40 says `srv.Close()` takes at most 3 s. `Queue.Close` waits for the worker with no deadline, and the worker can be inside a search that, after `stop`, waits `stopTimeout` (5 s) for `bestmove` and then `kill()` waits up to 5 s more. `hub.close` adds its own 3 s. So the real bound is ~13 s, not 3.

**Failure scenario.** A hung or very slow engine at shutdown → the app takes 10+ s to exit, longer than the documented promise.

**Direction.** Give `Queue.Close` a deadline (or let it return while the worker drains), and document the real bound.

**Confidence.** Confirmed by reading the timeouts.

---

## R3-05 · lens 1 · low · Rule 48 and the WS table
**`internal/analysis/queue.go:383-394`, `415-420`**

**What is wrong.** The WS table says games queued in bulk (Analyse all, auto) get no `cancelled` event of their own. `end()` has no `notify` check, so a *running* bulk job that is cancelled (`CancelAll`, `DropAuto`, its game deleted) does send one, while a queued bulk job (through `cancelLocked`, which checks `j.notify`) does not - the two paths disagree.

**Cost.** An extra `analysis … cancelled` message for auto jobs, contrary to the documented contract; harmless to the UI (`onAnalysis` clears the job), but the behaviour is inconsistent depending on whether the job had started.

**Direction.** Decide one rule: either filter by `notify` in `end()` too, or update the table (the running job's stop is arguably worth sending).

**Confidence.** Confirmed by reading.

---

## R3-06 · lens 5 · low
**`internal/engine/conf.go:124-131`**

**What is wrong.** `cleanTemp` removes `.download-*`, `.install-*` **and `.old-*`** unconditionally at start-up. If the app died between `os.Rename(final, old)` and `os.Rename(tmp, final)` (`install.go:159-164`), `stockfish-19/` no longer exists and the only good engine is in `.old-*` (the new one in `.install-*`).

**Cost.** The next start deletes the last working engine and the user sees "Stockfish's program is missing from the data folder; download it again" and must re-download ~80 MB, for a crash window of milliseconds. The data-folder doc does say leftovers are removed, so this is the documented behaviour, but it is the wrong trade-off.

**Direction.** At start, if `stockfish-19/` is missing and an `.old-*` exists, restore it instead of deleting it.

**Confidence.** Confirmed by reading.

---

## R3-07 · lens 1 · low · Rule 44
**`internal/analysis/pass.go:66-112`, `115-129`**

**What is wrong.** Rule 44 says positions are checked before the engine "(a game's start with `pgn.CheckFEN`, its moves already replayed by `pgn.Parse`)". `Pass.Run`/`replay` use `pgn.Position`, which only tidies castling/en-passant rights; `CheckKings`-style checks (one king each, no pawn on the back rank, side not to move in check) are done only by `internal/server`'s `loadForAnalysis`. `record_test.go` is a caller that has no such check.

**Cost.** Any caller other than the server can send a position Stockfish might choke on (no king, kings adjacent, side not to move in check), which is exactly what Rule 34 exists to prevent. The app path is safe today; the guarantee lives in the wrong layer relative to the doc.

**Direction.** Call `pgn.CheckFEN` on the start in `replay` (or `Pass.Run`), or amend the rule to say the server checks it.

**Confidence.** Confirmed by reading.

---

## R3-08 · lens 5 · low · Rule 39 ("only regular files are extracted")
**`internal/engine/install.go:334-357`**

**What is wrong.** `hdr.FileInfo().Mode().IsRegular()` is true for a tar `TypeLink` (hardlink) entry, since `archive/tar` only maps `TypeDir`/`TypeSymlink` to their modes. A hardlink entry named `stockfish/stockfish-x` is therefore treated as the executable and written as an empty file (hardlinks carry no data).

**Failure scenario.** An archive whose only `stockfish/stockfish-*` entry is a hardlink → an empty executable is installed → `checkEngine` fails → "The downloaded Stockfish didn't start." (A hardlink *after* a real exe is harmless: size 0 is smaller.) No traversal, since only the base name is written.

**Direction.** Switch on `hdr.Typeflag == tar.TypeReg` explicitly.

**Confidence.** Confirmed by reading the stdlib behaviour.

---

## R3-09 · lens 5 · low · Rule 33
**`internal/engine/uci.go:298-325`**

**What is wrong.** When the context is cancelled and `bestmove` is already buffered, both `case l, ok := <-p.lines` and `case <-done` are ready, and Go picks at random. If `bestmove` wins, `stopWait` is still nil and the function returns `res, nil` - a cancelled search reported as successful, with no `stop` sent.

```go
case l, ok := <-p.lines:
    ...
    if best, ponder, ok := parseBestMove(l); ok {
        res := Result{…}
        if stopWait != nil { return res, ctx.Err() }
        return res, nil      // even though ctx may already be done
```

**Cost.** `Manager.Search` can hand the bot a move for a request the page already aborted, and `Pass.Run` sees a success for a cancelled position; both callers re-check `ctx.Err()` soon after, so nothing wrong is saved, but the documented "returns ctx.Err()" isn't guaranteed.

**Direction.** Check `ctx.Err()` before returning the bestmove result.

**Confidence.** Confirmed by reading the select.

---

## R3-10 · lens 5 · low · Rule 34
**`internal/engine/engine.go:709-724`**

**What is wrong.** The FEN check allows all letters and requires only ≥ 4 fields:

```go
if req.FEN != "" && len(strings.Fields(req.FEN)) < 4 { return errBadPosition }
```

So `"8/8/8/8/8/8/8/8 w - - 0 1 moves e2e4"` passes, and `uci.go:282-288` sends `position fen … moves e2e4` plus another `moves` clause. No newline can get through (that is the important part of the rule), and the server only sends `pgn.FEN(pos)` after `CheckFEN`, so it is not reachable today.

**Cost.** An internal caller can smuggle a `moves` clause (and any word) into the `position` command; the "only a FEN's characters and UCI moves" guarantee is weaker than the rule states.

**Direction.** Require exactly 4 or 6 fields and reject the token `moves` (or build the position from a parsed `pgn.Position`).

**Confidence.** Confirmed by reading.

---

## R3-11 · lens 5 · low · Rule 39 / data-folder rule for `engine.json`
**`internal/engine/conf.go:52-57`**

**What is wrong.** The rename that sets a broken `engine.json` aside ignores its error, so on failure the broken file stays and the engine is silently missing with no error at all:

```go
if err := json.Unmarshal(b, &c); err != nil || c.Path == "" {
    aside := fmt.Sprintf("%s.broken-%s", path, …)
    os.Rename(path, aside)   // error dropped
    return nil, nil
}
```
The store's equivalent (`internal/store/fsutil.go:68-89`) reports the rename failure. Also, `readConf` treats *any* unmarshal error as "broken", but an unreadable file (permission) is returned as an error that surfaces only as `installErr` while the state is "missing".

**Cost.** A read-only `engine/` folder: the engine is "missing" with no explanation and the same broken file is retried on every start.

**Direction.** Return a sentence (like the store does) when the rename fails.

**Confidence.** Confirmed by reading.

---

## R3-12 · lens 2 · nit
**`internal/analysis/maths.go:91`, `internal/analysis/pass.go:219`, `internal/engine/conf.go:23`, `internal/engine/install.go:30`**

**What is wrong.** Dead code:
- `if i < len(windows)` in `Weights`: the number of windows is always exactly `len(wins)-1 == moves` (by construction), so the guard never fails.
- `w := 1.0` in `Build` is always overwritten by `weights[k-1]` (`len(weights) == n` and `k-1 < n`).
- `var installDir = "stockfish-" + strings.TrimPrefix(Release, "sf_")` could be a `const`.
- `maxDownload` is a `var` "so tests can shorten it" but no test ever changes it (the comment only claims that for the timeout vars).

**Direction.** Delete the guards and the fallback; make `installDir` a const.

**Confidence.** Confirmed by reading.

---

## R3-13 · lens 5 · nit · Rule 32
**`internal/engine/engine.go:602-629`**

**What is wrong.** `release` arms the idle timer while the holder still owns the slot; if the timer fires while *another* holder has the slot (a new search, `retireIdle`'s brief hold, or a test's manual hold), `idleCheck` gives up with `return` and nothing re-arms it. The next `release` re-arms, so production recovers on the next search, but a process that stays idle after that never times out. The same race makes `TestIdleStop` (`engine_test.go:483-507`, which manually takes `m.work.sem`) theoretically flaky.

**Direction.** When `idleCheck` can't get the slot, leave the timer to be re-armed by `release` (already true) or re-check on release; the test could use a shorter, deterministic hook.

**Confidence.** Confirmed by reading; the production impact is very rare.

---

## R3-14 · lens 3 · low
**`internal/pgn/write.go:151-175` vs `internal/analysis/annotate.go:196-221`**

**What is wrong.** `escapeTag` and `wrap` are byte-for-byte copies in the two packages, and `annotate.moveNumber` re-derives the same move-number logic as `pgn.Write`. `analysis` already imports `pgn`, so there is no cycle to avoid here.

**Cost.** A fix to the 80-column wrapping or tag escaping (e.g. column counting for multibyte text) has to be made twice and will drift.

**Direction.** Export `pgn.Wrap`/`pgn.EscapeTag` (or move them into a small shared text helper) and use them from `annotate.go`.

**Confidence.** Confirmed by reading.

---

## R3-15 · lens 3 · low
**`internal/engine/conf.go:71-106` and `43-59` vs `internal/store/fsutil.go:17-53` and `68-89`**

**What is wrong.** `writeAtomic`, `syncDir` and the "<name>.broken-<time>" set-aside are duplicated almost verbatim between the engine and the store. The dependency rules do forbid `engine → store`, so the duplication is forced, but a tiny leaf package (e.g. `internal/fileutil`) would satisfy both and is imported by neither rule breakage. The two copies already differ (the store reports a failed rename, the engine ignores it - see R3-11).

**Direction.** Move the three helpers into a leaf package both can import.

**Confidence.** Confirmed by reading.

---

## R3-16 · lens 2 · nit
**`internal/analysis/analysis.go:51`, `internal/engine/manifest.go:41`**

**What is wrong.** `LabelNames` (the ordered list of every label) and `Asset.String()` are exported and never used anywhere in the repo (Go, JS or tests). `LabelNames` is also a mutable package-level slice that the web's `labels.js` mirrors by hand.

**Direction.** Delete them, or use `LabelNames` where the label order is needed.

**Confidence.** Confirmed by grep over the whole repo.

---

## R3-17 · lens 5 · nit
**`internal/engine/uci.go:75-82`**

**What is wrong.** If `cmd.StdoutPipe()` fails after `cmd.StdinPipe()` succeeded, the parent's stdin pipe end is never closed (only `cmd.Start`'s own error path closes the descriptors exec created).

**Cost.** One leaked file descriptor in a practically unreachable error path.

**Direction.** Close `stdin` before returning the error.

**Confidence.** Confirmed by reading.

---

## R3-18 · lens 5 · nit
**`internal/analysis/classify.go:211-236`**

**What is wrong.** In the static-exchange recursion the king is allowed as an attacker. After a king capture the next level cannot "capture" the king (no legal move), so `see` returns 0 and the king's recapture is valued as free even on a defended square; en passant is also never seen as an attack on the target square in the recursion (`mv.S2()` is the empty square behind the pawn). This only feeds the Brilliancy heuristic's `enPrise`, so it can only make a sacrifice look larger.

**Direction.** Stop the exchange when the attacker is a king, and handle en passant explicitly, or document the approximation.

**Confidence.** Confirmed by reading; the effect on labels is bounded by the fixtures.

---

## R3-19 · lens 5 · nit
**`internal/engine/enginetest/enginetest.go:66-67`, `93-103`**

**What is wrong.** `Path()` calls `os.Setenv(EnvEngine, "1")` with no cleanup, so the mark leaks into every later test in the binary (it happens to be harmless because only the test binary's `TestMain` reads it), and `LogTo`'s reader returns `[""]` for an empty log (`strings.Split("", "\n")`) instead of an empty list.

**Direction.** Take a `testing.TB` and use `t.Setenv`, and special-case the empty log.

**Confidence.** Confirmed by reading.

---

## Cross-scope notes
- `internal/server/engine.go:110`: the `ErrBusy` branch in `apiEngineCustom` is dead until R3-02 is fixed.
- `internal/server/engine.go` `botClockTime`: `max(t, 50ms)` can exceed `left/4` when the clock is nearly flagged (the "never more than a quarter" promise only holds before the floor).
- `cmd/ericscastle/main.go:203`: `srv.Close()` runs while `httpSrv` still accepts requests, so a new `/api/analyse` can reach the closed queue (it returns `queued:false` silently) or a new sync can start.
- `internal/server/analysis.go` `gate.enter()` stops *every* registered analysis search; harmless today because the queue is serial, but the map makes it look like several can run.
- `web/views/analyse.js:1023` reads `queue.running.points` from the HTTP route only - which is why removing points from the WS queue message (R3-03) is safe.

## Checked and fine
- UCI handshake: `uci` → `uciok` within 10 s; a non-UCI or silent program becomes a `startError` and a broken state, and a later good start clears it (Rule 32).
- Process lifecycle: every `go` is answered by `bestmove`; `stop` is followed by reading to `bestmove` and a kill after 5 s; `quit` is followed by a kill after 1 s; the reader goroutine drains after `gone` and closes the channel, so it never blocks (Rule 33).
- Options: only declared options, only when the value changed per process, spin values clamped to the declared range, `isready` after any `setoption` and after `ucinewgame`.
- Semaphore discipline: every access to `slot.p`, `lastUsed` and `timer` happens while holding that slot's one-place semaphore (`use`/`release`/`idleCheck`/`retireIdle`/`holdAll`); `go vet` clean; no lock-order inversion found between `Manager.mu`, `notifyMu`, and the hub.
- Live-engine ownership: the newest `Analyse`/`Hint` takes the live process, a replaced analysis returns `ErrReplaced`, one stopped before it began replaces nothing, a hint is never replaced, and the `liveGen` bookkeeping clears `liveCancel` correctly in every ordering I traced.
- Idle stop after 5 minutes and `Close` cancelling searches, the download and both processes.
- Rule 34: no newline can reach the engine (`validate` + `strings.Fields`), moves are strictly UCI (`isUCIMove`), and the server-side `CheckFEN`/`Replay` checks are present.
- Rule 35: the engine package keeps the side-to-move's score; the flip to White's view happens only in `analysis` (`flip`, `whiteEval`, `score`).
- Install: no overall timeout but a 60 s no-data stall (reset on every read), SHA-256 checked before extraction, tar.gz and zip both handled, every entry's name checked for `..`/absolute (including entries that are later ignored), only regular files written, only the largest `stockfish/stockfish-*` non-document plus `Copying.txt`, `chmod 0755` after umask, and the old directory replaced only after the new engine passes the UCI check.
- Interrupted-install leftovers are removed at the next start (with the R3-06 caveat).
- `engine.json`: atomic write (temp, fsync, rename, fsync dir), broken/empty-path file set aside, missing path → broken with a sentence, a custom engine kept across a reinstall.
- Maths: win % (`50+50·(2/(1+e^{−0.00368208·cp})−1)`, ±1000 clamp), move accuracy (`103.1668…·e^{−0.04354…·loss}−3.1669…+1`, 0..100, 100 when nothing is lost), the volatility windows (`clamp(moves/10,2,8)`, population stddev, weight clamp 0.5..12) and the weighted+harmonic mean all match lila/scalachess/scalalib, recomputed independently for the test vectors (89.0551 / 97.6393 and the 12 weights reproduce exactly).
- Phases: `Divider` matches scalachess board for board (majors/minors, sparse back rank, mixedness table, endgame only after a middlegame, a middlegame at or after the endgame dropped), and `PhaseOf` assigns a move to the phase of the position it was played from.
- The pass: `ucinewgame` only at the first position, the start FEN sent in one form, one `go nodes` per position with MultiPV 2, the final mate/stalemate not searched and scored as the result, and a progress point per searched position that equals the saved eval/win.
- The queue: front for a single game, back for Analyse all and auto, no duplicates, a preset change restarts a running job, cancel one/all/drop-auto/delete/engine-gone/Close all end cleanly, changed games are retried at most 4 times and then error with nothing saved, a pass whose context ended saves nothing, and bulk `Analyse all` claims auto jobs.
- The analysis JSON matches the Data folder section field for field (`version, engine, preset, nodes, created, moves, accuracy, phases, phaseAccuracy, perf, counts, start, plies` with `ply, eval, win, label, loss, acc, depth, best, second`).
- The annotated PGN: NAGs, `[%eval]` (none for the final mate), clocks, the slip's comment and variation, translated words, tags escaped, 80 columns, and it reads back through `pgn.Parse` to the same mainline.
- Dependency rules: `engine` imports only `msg` (and `enginetest` only the chess library); `analysis` imports `pgn`, `openings` and `msg`, and only `record_test.go` imports `engine`.
- Test coverage against the Testing section: every engine and analysis item listed there exists (info parser and bounds, endings, Elo options, replaced analyses, stopped-before, crash/restart, idle stop, Close, custom engine, broken conf, install tar.gz/zip/checksum/zip-slip/no-exe/stall/busy/unsupported/custom-kept/env-base; win %, accuracy, weights, Divider on five games, Build on made-up and recorded games, the pass with a fake engine, the label rules and fixtures, annotated PGN, and the queue's order/cancel/preset/change/engine-gone/auto/Close/throttle). Not covered by any test: the 5 s stop→kill path, `holdAll`'s timeout, and Use/Reset during an install (R3-01, R3-02).
