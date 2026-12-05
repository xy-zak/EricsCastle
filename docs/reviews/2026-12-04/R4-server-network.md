# R4 review: Server & network

*Read-only review of `progress-home` @ c521f87, 2026-12-04, by OpenCode SubQ Savant 1.4 (high). Scope: internal/server, lichess, chesscom, syncer, search. Kept as the reviewer wrote it; see [README.md](README.md) for the combined report, which marks what was checked, rejected or downgraded.*

---

I've read the whole of `docs/ARCHITECTURE.md`, every non-test and test file in my scope, and cross-checked the callers outside it. `go vet` on all five packages is clean. Findings below, most severe first.

---

# R4 report — internal/server, lichess, chesscom, syncer, search

## Findings

### R4-01 · lens 1 (architecture/doc drift) · low
**`internal/server/games.go:226-229`, `internal/server/http.go:80-82` · Rule 2**
Rule 2 says *"A body may be 1 MiB; only import takes up to 32 MiB (decodeBodyLimit)."* The three id-list routes take 8 MiB through a third limit the rule and the API table never mention:
```go
// maxIDs is how many game ids one call of the routes that take many accepts; maxIDsBody is room for them.
maxIDs     = 100000
maxIDsBody = 8 << 20
```
`readIDs` (favourite, bulk delete, search add) calls `decodeBodyLimit(w, r, v, maxIDsBody)`, while `http.go`'s comment still says only import goes over `maxBody`.
**Cost:** anyone relying on Rule 2 (a test, a second client, a reviewer asking "is this the 1 MiB route?") is wrong for those routes; the 8 MiB ceiling is invisible in the docs.
**Direction:** say in Rule 2 and in the API's favourite/delete rows that id lists take up to 8 MiB (or reduce the limit and the id cap to fit 1 MiB).
**Confidence:** confirmed by reading.

### R4-02 · lens 1 + 3 · low
**`internal/server/analysis.go:303-347` · API `POST /api/analyse-all` ("400 for bad parameters")**
The body is decoded into `map[string]any` (so `DisallowUnknownFields` never applies), and the loop has no default case: unknown keys are silently dropped.
```go
for k, val := range body {
    if k == "ids" { … continue }
    switch x := val.(type) { case string: … case float64: … case nil: continue
    default: s.fail(… errAllParameter …) }
    if k == "preset" { preset = str; continue }
    v.Set(k, str)
}
```
**Failure:** a client sending `{"presett":"deep"}` (a typo) gets a 200 and a Standard-depth queue instead of the 400 every other JSON route gives for an unknown field. Every other body route refuses unknown fields; this one bypasses the helper.
**Direction:** validate the key against the library query's known names + `preset` + `ids`, like `ParseQuery` does for values, or decode into a typed struct with `IDs []string`.
**Confidence:** confirmed by reading.

### R4-03 · lens 1 · low
**`internal/server/analysis.go:164-166`, `internal/analysis` (out of scope) · WS `queue` message**
The WS table says `{t:"queue", running: {id, ply, plies, preset} | null, queued: n, auto}`, but `queueEvent` sends `st.Running` whole, and `Running` carries `Points []Point` (the HTTP row does document `points`; the WS row doesn't). The queue emits this on every progress tick, cloning the full points slice each time.
**Cost:** every window receives the growing points array 4×/s per running game (O(plies²) bytes over a game), re-marshalled once per message under the queue lock; the documented WS shape and the actual one differ.
**Direction:** send a trimmed running object over the WS (`id, ply, plies, preset`) and leave points to `GET /api/analysis/queue` and to the `analysis` running events (which already carry them).
**Confidence:** confirmed by reading.

### R4-04 · lens 5 · low
**`internal/search/search.go:404-426`, `internal/server/search.go:98` · API `Row.mine`**
`Row.Mine` is documented as *"set per query"*, and the search preview gets it right only because `gamePayload` sets it (`internal/server/games.go:124`). The rows in `GET /api/search` are built by `index.BuildRow` in `run.looked` and never go through the matcher, so they always say `"mine": false`, even for the user's own games.
**Failure:** a client that greys/filters other people's games on `mine` (as the library does) would treat every search result as someone else's; today's UI doesn't read it, so it's latent.
**Direction:** set `found.Mine = index.IsMine(row, names)` when the search builds a result (the search already has the store for `StatGame`; it would need the settings' names passed in).
**Confidence:** confirmed by reading.

### R4-05 · lens 5 · low
**`internal/server/games.go:178, 308, 354`; `internal/server/sync.go:151, 185`**
`Index.LoadMeta()` returns an error, and every call site throws it away:
```go
s.index.LoadMeta()
w.WriteHeader(http.StatusNoContent)
```
`internal/server/games.go:314` also does `players, _ := s.store.Players()` in `apiDeleteGames`.
**Failure:** if `library.json` can't be read at that moment, the request still answers 204/200 while the index keeps the old favourites and account list: a deleted synced game still looks undeletable, or a removed player's games still refuse deletion until a restart. The error is invisible in the log too.
**Direction:** handle or at least log the error (a 500 would be honest), or make LoadMeta infallible by keeping the last good meta.
**Confidence:** confirmed by reading (the failure needs a store error, hence low).

### R4-06 · lens 5 · low
**`internal/syncer/syncer.go:539` and `internal/lichess/client.go:26-27`**
Every `Lookup` (`POST /api/players`) makes its own client, and the Lichess client deliberately doesn't serialise:
```go
// Lichess asks for one request at a time; the sync keeps to that (one
// stream for the whole app), so a Client doesn't lock: adding a player
// mustn't wait for a 10-minute stream.
```
**Failure:** adding a Lichess player while a sync stream runs sends two Lichess requests at once, which the parts list ("Lichess asks for one request at a time") and Lichess's own rule say not to do; a 429 on either now poisons both. Chess.com's client serialises only per instance, so the same applies to its lookups.
**Direction:** route lookups through the one site-wide client/lock (or through the syncer's single worker) rather than a new client, if politeness matters more than a few ms of latency.
**Confidence:** confirmed by reading (whether it's accepted by design is the open question).

### R4-07 · lens 5 · low
**`internal/syncer/syncer.go:187, 297, 335`**
Three places dereference `m.states[k]` without a nil check, relying on the invariant "a queued/running job always has a state":
```go
return *m.states[k], nil                 // Start
st := m.states[k]; st.State = StateCancelled …  // cancel
st := m.states[j.key]; st.State = StateRunning  // work
```
**Failure:** any future path that drops a state while a job survives (a Forget/Start interleaving, a hold-resume) turns into a nil-pointer panic in the syncer's worker goroutine, which takes the whole app down. Today I couldn't construct a reachable sequence, so this is a robustness issue, not an observed crash.
**Direction:** guard with `if st == nil { continue/return }`, or make the job own its state instead of looking it up by key.
**Confidence:** plausible, needs checking.

### R4-08 · lens 5 · low
**`internal/syncer/syncer.go:186-192` vs `422-458`**
`Start` treats a running-but-cancelled job as "on its way out" and immediately stores and emits a new `queued` state for the same key:
```go
if r := m.running; r != nil && r.key == k && (r.ctx.Err() == nil || r.paused) || … { return *m.states[k], nil }
…
st := &State{…, State: StateQueued}
m.states[k] = st
m.emit(st)
```
The old run's final block later emits its own `StateCancelled` from the *old* pointer (`m.emit(st)` at line 453 doesn't check that it is still `m.states[key]`), so it arrives after the new `queued`.
**Failure:** cancel a sync and press Sync again quickly: the Explorer's progress line can flip to "cancelled" for a player whose sync is queued, until the job starts and emits `running`.
**Direction:** only emit the final state if the run's state is still the current one for its key (the forget path already does this comparison).
**Confidence:** confirmed by reading the code; reachability is a tight race.

### R4-09 · lens 5 · low
**`internal/server/ws.go:179` vs `120` · Rule 40 (close 1001)**
The hub closes each socket from a goroutine, while the connection's own handler closes it again at the end:
```go
go c.ws.Close(websocket.StatusGoingAway, "Eric's Castle is shutting down.")   // hub.close
…
ws.Close(websocket.StatusNormalClosure, "")                                    // serveWS, after <-done
```
**Failure:** whichever close lands first is the code the browser sees; if the client-initiated path or a slow goroutine lets the handler's 1000 win, a window gets 1000 instead of the 1001 Rule 40 promises. The shutdown test passes today, but only because the 1001 normally wins the race.
**Direction:** close from one place only (the hub sets a flag / cancels the conn's context and lets the handler close with the going-away status), and have the handler close with 1001 when the hub is shutting down.
**Confidence:** plausible, needs checking (depends on coder/websocket's double-close semantics).

### R4-10 · lens 1 · low
**`internal/server/analysis.go:457-469` vs Rule 49**
Rule 49: *"at start-up, when the engine becomes ready, and when the setting is turned on, it queues every unanalysed game, newest first."* The code leaves synced games out:
```go
for _, r := range s.index.Match(index.Query{Analysed: "no", Sort: "-date"}) {
    if !synced(r.Source) { ids = append(ids, r.ID) }
}
```
The API's `autoAnalyse` row says *"every unanalysed game but synced ones"*, so the two halves of the document disagree; only the API matches the code.
**Direction:** add the synced exception to Rule 49 (it is a deliberate design, per the comment at 452-456).
**Confidence:** confirmed by reading.

### R4-11 · lens 5 · low
**`internal/server/sync.go:291-317`**
`throttle.put` calls `t.send(v)` while holding `t.mu`, and `send` runs the sentence lookup and `hub.broadcastJSON` (hub lock + every connection's lock). `put` is itself called from `syncer.Options.OnState`, which runs with the syncer's lock held.
**Cost:** one slow broadcast blocks all sync state for every player (one shared throttle lock) and stalls the sync worker; the flush timer can also queue behind it. It is bounded because broadcasts only append to per-connection buffers, so it's a latency smell rather than a hang.
**Direction:** swap the value under the lock and send outside it (as `hub` does with its snapshot pointers).
**Confidence:** confirmed by reading (impact small).

### R4-12 · lens 1 · nit
**`internal/server/server.go:90-98` vs Rule 40**
Rule 40 describes `srv.Close()` as at most 3 s, but only `hub.close` has that bound; `queue.Close()` waits for the running pass's stop → bestmove round trip (the engine kills after 5 s). **Direction:** either bound the queue's close or say in Rule 40 that the 3 s is the sockets'. **Confidence:** confirmed by reading.

### R4-13 · lens 2 · nit
**`internal/lichess/client.go:42, 51`; `internal/chesscom/chesscom.go:33, 42, 52-56`**
Fields that are parsed and never read anywhere outside their own definition: `lichess.Rating.Prov`, `lichess.Profile.Games` (set from `count.all`), `chesscom.Game.Accuracies` and the `chesscom.Scores` type it is the only user of, `chesscom.Game.TimeClass`. **Direction:** delete them (and the `count.all` read), or use them. **Confidence:** confirmed by grep.

### R4-14 · lens 2/3 · nit
**`internal/syncer/syncer.go:381-396` and `internal/search/search.go:386-401`**
The waiting-state timer is written twice, line for line (set `waiting` + `waitUntil`, stop the old timer, `AfterFunc` that goes back to `running` unless the state changed), differing only in the State type and the mutex. **Direction:** one small generic helper (or one of the packages owning it) would keep the two from drifting. **Confidence:** confirmed by reading.

### R4-15 · lens 2 · nit
**`internal/syncer/syncer.go:355` and `internal/search/search.go:327`**
`func now() time.Time { return time.Now().UTC().Truncate(time.Second) }` is defined identically in both packages. **Direction:** one shared helper. **Confidence:** confirmed.

### R4-16 · lens 3 · nit
**`internal/syncer/sites.go:119-148` and `internal/search/search.go:571-604`**
The Chess.com "is it a variant, what's its id, ask the event's name once, fall back to `Event`" block is duplicated:
```go
id := chesscom.ID(g)
switch chesscom.Variant(g) { case "", "Standard", "From Position": default: id = "" }
…
addr := g.Tournament + " " + g.Match
```
Also the two differ in the timestamp: the syncer uses `time.Unix(g.EndTime, 0).UTC()`, the search `time.Unix(g.EndTime, 0)`. **Direction:** one `chesscom.LibraryID(g)` (or a small shared helper in syncer) used by both. **Confidence:** confirmed by reading.

### R4-17 · lens 3 · nit
**`internal/server/games.go:107-119` and `internal/server/analysis.go:140-150`**
`parseGameFile` and `parseFirst` are the same "parse, take the first game, else say why" logic with two error styles; `parseGameFile` could be `g, err := parseFirst(b); if err != nil { s.fail(w, 422, err); return nil, false }`. **Direction:** collapse them. **Confidence:** confirmed.

### R4-18 · nit
**`internal/server/analysis.go:405-407`**
An `Annotate` failure is reported as `errUnreadable` ("This game's file can't be read: {why}."), though the file was read fine and the annotation failed. **Direction:** its own sentence. **Confidence:** confirmed.

### R4-19 · nit
**`internal/server/http.go:93-100`**
`json.Decoder.Decode` accepts only the first JSON value: `{"auto":false}{"auto":true}` is a valid 200 (and a valid small prefix followed by oversized junk is not a 413, since the decoder stops after the first value). **Direction:** decode once more and require `io.EOF`. **Confidence:** confirmed by Go semantics.

### R4-20 · nit
**`internal/chesscom/client.go:217-221`**
`time.After(d)` in the 429 retry leaves its timer alive when the context ends first. **Direction:** `time.NewTimer` with a `defer`/`Stop`. **Confidence:** confirmed.

### R4-21 · nit
**`internal/server/pages.go:40-43` · Rule 3**
A missing embedded `index.html` answers `http.Error(w, "missing page", 500)`, an English sentence not from `msg`; likewise `http.FileServerFS`'s own 404 text for a missing static file never reaches `statusPage`. **Direction:** go through `s.statusPage` for both. **Confidence:** confirmed (the index case can't happen with the embedded FS).

### R4-22 · nit
**`internal/server/guard.go:36-46` · Rule 1**
The security headers are set after the Host check, so the 403 page for a foreign Host is served without CSP or `X-Frame-Options` (the cross-site 403 gets them, since they're set before `inner.ServeHTTP`). **Direction:** set the headers before the Host check. **Confidence:** confirmed.

### R4-23 · nit
**`internal/server/engine.go:175-178` · API `POST /api/play/bot-move`/`hint`**
`len(moves) > 1000` is a 400 that the API table doesn't list (it names an illegal move, a bad start, a finished game, Elo, clocks). **Direction:** document it, or drop the arbitrary cap. **Confidence:** confirmed.

### R4-24 · nit
**`internal/server/analysis.go:382-409`**
The annotated PGN path reads the game once (`ReadGame`), then re-reads and re-parses it (`parseGame`) for the freshness check: a hand edit between the two reads makes the served text and the checked analysis different games. **Direction:** parse from the bytes already read. **Confidence:** confirmed, window is tiny.

### R4-25 · nit
**`internal/syncer/syncer.go:381-396`, `internal/search/search.go:386-401`**
`waiting` sets `wake` after an unlock/relock; if the run ends in between, the final block stops a nil timer and the `AfterFunc` set afterwards is never stopped (it fires later, sees `ended`, does nothing). **Direction:** set the timer under the same lock section that checks `ended`. **Confidence:** confirmed by reading.

### R4-26 · nit
**`internal/syncer/syncer.go:400-414`**
`run.run` reads `r.st.Site`/`r.st.Name` without the lock while a waiting-timer callback writes other fields of the same struct under the lock. Fields are distinct memory locations so it isn't a data race today, but it's one refactor away from one. **Direction:** read the site/name from `r.p`/the job. **Confidence:** plausible.

### R4-27 · nit
**`internal/lichess/client.go:56-64`**
`GamesOptions.Max` has no production caller (search caps itself at 1000, the sync streams all); only the client tests and the live test set it. **Direction:** keep if it's the client's contract; otherwise delete the resume arithmetic that exists only for it. **Confidence:** confirmed by grep.

### R4-28 · test gaps · nit
Not covered by any test I found: `bestMove`'s 500 when the engine answers an illegal move (`internal/server/engine.go:310-318`); the 8 MiB `maxIDsBody` limit; `search`'s Hold returning an error; and the doc's promise that no `live.info` follows a `live.stopped` for that position. **Direction:** one test each.

---

## Cross-scope notes
- `internal/analysis/queue.go:484-489`: the queue sends a full points clone on every throttled progress tick, which is what makes the WS `queue` message heavy (R4-03).
- `internal/engine/engine.go:35`: `ErrReplaced` says "Another analysis took over the engine.", while the WS "replaced" message uses "Another window is using the engine." (`internal/server/ws.go:45`) — two sentences for one event.
- `cmd/ericscastle/main.go:186-193`: `StartAutoSync`'s error is printed and the app serves on; `srv.AutoAnalyseAll()` is called before the engine is necessarily ready (a no-op then).
- `web/i18n.go:112-136`: `HasLanguage` → `Languages()` re-reads the embedded i18n directory on every request (`settings()` calls it), while the catalogs themselves are cached.
- `internal/store/library.go:40-56`: `Player.Ratings` and `Settings().Names` are handed out sharing their backing storage; a caller that mutated them in place would corrupt the store.
- `internal/index/index.go:195-197`: `Scan` calls `OnAdded` while holding `scanMu`, so the server's auto-analyse runs inside the watcher's critical section.
- `web/views/search.js`: the Other games view never reads `Row.mine` (which is why R4-04 hasn't bitten yet).

## Checked and fine
- **Rule 1, guard on every route:** `s.handler = s.guard(s.routes())` wraps the whole mux (server.go:57); Host check (loopback/`*.localhost`/loopback IPs + exact `AllowHosts`), `CrossOriginProtection`, `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `script-src 'self'`; `/ws` is a GET relying on the Host check plus coder/websocket's Origin check (403), both tested.
- **Route inventory:** all 60+ patterns in `routes()` match the API table one for one, in both directions (I listed them side by side).
- **Rule 2 on every body route:** `application/json` required (415 otherwise), `DisallowUnknownFields`, 1 MiB default, 32 MiB import, 413 with a sentence; the only exception is the 8 MiB id-list routes (R4-01).
- **Rule 3:** `storeError` maps ErrNotFound/Invalid/Exists to 404/400/409 and everything else to 500; every server sentence goes through `s.say`/`s.statusPage` (the two exceptions are R4-21); the engine's `Status.Err` is re-said per send.
- **Rule 6:** 204 for `GET /api/play/current` with no game, and for DELETE play/queue/analyse/sync/search/game.
- **Rule 7:** Refresh/Forget after every server write I found: import, search add, play finish, delete (single and bulk), favourite (via LoadMeta), analysis save, sync add; LoadMeta after player add/remove.
- **Rules 34-35:** `pgn.CheckFEN` + `pgn.Replay` in `playPosition` (mate/stalemate → 400), `pgn.FEN(pos)` sent to the engine, `CheckFEN` again in `live.start` and in the analysis load; `bestMove` rejects an illegal engine answer; `whiteView` flips cp and mate for Black; `sanLine` stops at the first illegal move.
- **Rule 36 / WS lifecycle:** one writer goroutine per socket, ordered `out` then newest status/queue/snapshot, 10 snapshots/s, 5 s write timeout, read loop ignores junk, per-socket analysis cancelled on stop/replace/close, "replaced" handover, close 1001 on shutdown with a 3 s cap.
- **Lichess client:** NDJSON stream, 429 → `OnWait` + 60 s (or Retry-After), resume from the last accepted game's millisecond in both sort directions with same-ms duplicate skipping, stall → cancel after idle → retry after 5 s, 5 fruitless tries → ErrBusy, 404 → ErrNoPlayer, User-Agent on every request and no username in headers.
- **Chess.com client:** one request at a time via one mutex held through the 429 waits, Retry-After or doubling wait, 404 → ErrNoPlayer, ErrBusy when exhausted.
- **Syncer:** one worker for the whole app; Hold pauses the running sync of a site (cursor saved), puts it back at the queue's front as Paused and waits; other site's syncs continue; release resumes from the cursor; cursor saved every 50 games and at every ending; Chess.com month saved per finished month; newest 20 auto-analysed, never on a first sync.
- **Search:** one at a time (`startMu`, old search stopped before the new), Hold on its site, all filters re-checked on the parsed game, 1000-result cap with `capped`, results in memory until the next search.
- **Rule 40 shutdown order:** search → sync → queue → hub (3 s) in `Server.Close`, then `httpSrv.Shutdown`, then the index saves, then `eng.Close` (cmd's defer order).
- **No leak found** in the WS read/write loops, the throttle timers, or the syncer worker; `go vet` clean on all five packages.
