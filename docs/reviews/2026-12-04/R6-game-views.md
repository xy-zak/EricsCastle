# R6 review: Game-screen views

*Read-only review of `progress-home` @ c521f87, 2026-12-04, by OpenCode SubQ Savant 1.4 (high). Scope: web/views: analyse, play, playsetup, editor, castle, home, guide, settings, import. Kept as the reviewer wrote it; see [README.md](README.md) for the combined report, which marks what was checked, rejected or downgraded.*

---

I've read ARCHITECTURE.md in full, every file in scope in full, plus the supporting modules they lean on (ui.js, state.js, socket.js, engine.js, position.js, words.js, board.js's API, movelist.js, evalgraph.js, enginepanel.js, evalbar.js, app.js, chess.js where behaviour mattered) and the browser suites for intent.

# R6 review: web/views (analyse, play, playsetup, editor, castle, home, guide, settings, import)

## Findings, most severe first

### R6-01 · Lens 5 · Medium
**play.js:146-159 (`replay()`), play.js:652-662 (the async IIFE)**
`replay()` replays the saved UCI moves with no guard:
```js
for (const uci of this.st.moves) {
  const m = this.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
```
`chess.move` throws on an illegal move. The constructor is created inside `ctx.show(() => new Game(ctx, state))` from an async IIFE with no `catch`, so the rejection is swallowed: the view stays on `<p class="faint pad">Loading…</p>` forever, with only a console error. `play/current.json` is a hand-editable file in the data folder (rule 4's spirit: the data folder is editable by hand), and a game saved by an older build could also fail to replay. `analyse.js` does exactly this replay in `lineMoves` (analyse.js:1471-1479) with `try { … } catch { break; }`; Play does not.
*Direction:* catch in `replay()` and show a sentence with a way out (the setup sheet), and give the render IIFE a `.catch` that reports.
*Confidence:* confirmed by reading.

### R6-02 · Lens 5 · Medium
**analyse.js:1339-1356 (`remove()`)**
After the DELETE resolves there is no check that this analysis is still the one on screen:
```js
await api("/api/games/" + encodeURIComponent(g.id), { method: "DELETE" });
…
toast(t("analyse.deleted"));
keep(null);
app.go("library");
```
`keep(null)` writes the shared module-level `kept` state (and sessionStorage). If the user leaves the view while the request is in flight (press `2`, or open another game from the Library), a newer `Analysis` may already have saved its own place; this stale continuation then wipes it and `app.go("library")` yanks the user out of whatever they opened, to the Library. The star path right above (line 1334) does check (`if (this.dead || this.game !== g) return;`); delete doesn't.
*Direction:* capture `g` and after each await return unless `!this.dead && this.game === g`, before touching `keep` or navigating.
*Confidence:* confirmed by reading.

### R6-03 · Lens 5 · Medium
**play.js:636-639 (`resume`), playsetup.js:230-263 (`start`)**
`start()` checks `dead` after `ensureEngine` but not after the "throw the game in progress away?" `ask`, and `begin`/`resume` don't check it at all:
```js
if (current && !(await ask(…))) return;
…
await ctx.begin(state);          // PUT /api/play/current
```
and
```js
resume(state) { if (location.hash === "#/play") ctx.game(state); else app.go("play"); }
```
Leaving the setup sheet while the PUT is in flight (or while the confirmation dialog is open and the address changes) still overwrites the server's current game and then `app.go("play")` navigates the new view to Play. `ctx.show` checks `ctx.dead`, but `resume`'s `app.go` branch doesn't.
*Direction:* re-check `dead` after each await in `start()`, and have `resume` do nothing when `ctx.dead`.
*Confidence:* confirmed by reading (the window is short).

### R6-04 · Lens 1 · Medium
**ARCHITECTURE.md:261-262 (Rules 51, 52) vs analyse.js:348-369, 1091-1115, 1202-1208; test/e2e/analysis.test.js:292, 320**
Two rules describe a layout and an interaction the code no longer has:
- Rule 51: "`[ Analyse game ]` (`a`) posts `{}` (the settings' preset) or, analysed, `Analyse again ⌄` (`a` opens it) a chosen preset". The code always posts a preset (`body: { preset }`, line 1208, from `shownDepth()`), and there is no `⌄` menu at all: the depth is a separate segmented control (lines 353-360). The browser test asserts the absence of the menu (`!(await page.$('[data-again]'))`, analysis.test.js:320).
- Rule 52: "The section under the tabs: per side the accuracy …" and "come three sections … the eval graph, Game analysis and Game information". The code draws one Game analysis section across the page containing the graph and the summary (analyse.js:351-369), with the summary not under the tabs; analysis.test.js:292 asserts there is no "Eval graph" heading, and :286 requires the summary to be inside `.an-review`.
*Direction:* rewrite Rules 51 and 52 to the current design (the depth switch beside the button; one Game analysis section holding the graph and the summary).
*Confidence:* confirmed by reading both.

### R6-05 · Lens 1/5 · Medium
**analyse.js:753, 756, 760-768, 830-836 · Rule 36**
A window that was just replaced can take the live engine back by itself, which Rule 36 forbids ("never takes the engine back by itself"). Sequence: cursor at A, engine analysing A (`e.sent = A`); step to B, which arms the 120 ms timer (`e.timer = setTimeout(() => this.send(), DEBOUNCE)`); before it fires another window sends `live.start`. The server sends `live.stopped {fen: A, reason: "replaced"}`; `onStopped` matches `e.sent` (still A), sets `e.state = "replaced"` and `e.sent = null` but does not clear `e.timer`. When the timer fires, `send()` checks only `engOn`, `dead`, `e.at === this.fen` and `state !== "over"` - so it sends `live.start` for B and steals the engine from the other window.
*Direction:* `clearTimeout(e.timer)` in `onStopped`, and have `send()` refuse while the state is "replaced" (only `takeBack` may clear it).
*Confidence:* confirmed by reading.

### R6-06 · Lens 1/4 · Medium
**home.js:13, analyse.js:35 (and outside scope: library.js:20, search.js:23, sync.js:8) · ARCHITECTURE.md:184**
"views never import `app.js` or each other … A view's own helper module … is imported only by that view." Yet five views import from `players.js`, which the parts list defines as the Live sync *view*. `home.js` takes `ENDED`, `analyse.js` takes `syncedToast`, `search.js` takes `SITES` and `mmss`, `sync.js` takes `Players`. This is view-to-view importing; the shared pieces are generic (a set of sync states, a site map, a duration formatter, a toast builder), not views.
*Direction:* move `SITES`, `ENDED`, `mmss`, `syncedWords/syncedToast` into a shared module (`words.js` or a small `sync-state.js` under `web/`) and keep only the `Players` class in the view.
*Confidence:* confirmed by reading.

### R6-07 · Lens 5 · Medium-low
**analyse.js:179-188 (`free()`), import.js:109-114 (`pasteFEN`) · Rule 28 in spirit**
The free board and Paste FEN check a position with `validateFen` only, not `checkPosition`:
```js
const ok = validateFen(f);
if (!ok.ok) return this.missing(…);
```
`validateFen` does not check that castling rights match the pieces. chess.js then generates castling from the rights alone (vendor/chess.js:2448-2469 checks only empty squares and attacks) and `_makeMove` moves whatever stands on the rook's square (vendor/chess.js:2601-2609). Concrete input: `4k3/8/8/8/8/8/8/4K2Q w K - 0 1` on `#/analyse/fen/…` → O-O is legal and teleports the white queen from h1 to f1. The server drops such rights when reading a FEN (Rule 8, `pgn.Position`), so the UI and the server disagree about the same position; Play's From FEN and the editor both give the same reason via `checkPosition`.
*Direction:* use `checkPosition` for the castling/en-passant sanity (keeping whatever extra leniency the free board needs for check), or at least strip rights the pieces don't allow as `pgn.Position` does.
*Confidence:* confirmed by reading the vendor code and the FEN checks.

### R6-08 · Lens 5 · Medium-low
**analyse.js:1013-1029 (`syncQueue`)**
`syncQueue` has no request sequence, unlike the Library's `again()` (which the docs praise for exactly this). Its GET's answer can land after newer information and be applied:
1. `syncQueue` GET sent while the job is running.
2. The job finishes: `analysis done` → `setJob(null, true)` → `reload()`; the server also broadcasts a `queue` message.
3. The client answers that queue message with a second GET (the game is no longer in it).
4. The first GET's response (running) arrives and `setJob({state:"running", …})` puts the progress line back.
5. If the second response arrived before the first, nothing clears it; the section shows a running job that has finished until the next queue change.
*Direction:* number the requests and drop an answer that isn't the latest, as `again()` does.
*Confidence:* plausible, by reading (needs a slow first response).

### R6-09 · Lens 4 · Medium
**analyse.js (whole file, 1531 lines)**
One `Analysis` class carries at least five separate jobs: game/free-board loading and the cursor/variation model, opening and book lookups, the live-engine state machine (~250 lines with its own states and timer), the game-analysis queue client and its review UI (~400 lines), and the export/delete/star actions - plus the module-level key registry. The engine half is exactly the kind of thing already factored out into `analysis/enginepanel.js`, and the review half has its own pure helpers that could live under `web/analysis/` beside `evalgraph.js` and `movelist.js`.
*Direction:* split into `analysis/live.js` (the engine state machine: start/stop/send/onInfo/onStopped/takeBack, with an `off`), `analysis/review.js` (the job, its rendering and the summary) and leave the cursor/board/opening in `analyse.js`.
*Confidence:* confirmed by reading.

### R6-10 · Lens 1 · Low
**home.js:12, 119-129 · Rule 41 (ARCHITECTURE.md:247)**
"only live analysis and game analysis need it … pages without the engine open no socket." Home registers `socket.on("sync", …)` and `socket.on("open", load)`, so visiting the title page opens the WebSocket (and keeps reconnecting), even though the section could just re-fetch `/api/players` on arrival. (The Library does the same for the queue.)
*Direction:* either say in Rule 41 that sync and queue lines use it too, or have Home re-fetch on visibility/arrival instead of subscribing.
*Confidence:* confirmed by reading.

### R6-11 · Lens 5 · Low
**analyse.js:987-999 (`renderSlip`)**
The redraw key is `s.ply + " " + s.best.uci.join(" ")`; it doesn't include the label. Re-analysing a game at another depth can keep the same best line while the label changes (e.g. Mistake → Blunder): the block keeps the old word and mark colour, while the move list and the arrows (which read the fresh analysis) show the new one.
*Direction:* include `s.label` (or the whole analysis id) in the key.
*Confidence:* plausible, by reading.

### R6-12 · Lens 2/5 · Low
**analyse.js:649-664 (`book()`), 626-646 (`opening()`)**
`book()` runs on every `draw()` - i.e. on every position the cursor stops on - with a 120 ms timer and a `/api/openings?fen=` lookup, even when the Book tab is hidden or the engine tab is showing. Each visited position costs a request (cached per FEN afterwards).
*Direction:* only look up while `this.tabName === "book"` (and re-run on the tab switch).
*Confidence:* confirmed by reading.

### R6-13 · Lens 5 · Low
**home.js:109-118**
If `/api/library` or `/api/players` fails, `load()` returns silently; the line stays blank, and the only retry is the socket's "open". On a page that just lost the network there is no message and nothing that tries again when it comes back (the socket does reconnect, so it eventually retries, but the failure is invisible).
*Direction:* show a faint sentence and retry on "online"/visibility.
*Confidence:* confirmed by reading.

### R6-14 · Lens 5 · Low
**play.js:375-388 (`askBot`)**
The 600-1200 ms delay is awaited as a bare `setTimeout` promise stored in `req.timer`. `cancelBot()` (takeback, resign, finish, destroy) clears the timer, so the promise never settles and that `askBot` invocation hangs forever at the `await` (its continuation never runs, no state is touched). Same shape in home.js's `wait()` (home.js:51), which isn't cancelled on leaving.
*Direction:* resolve the wait on cancel (store the `done` and call it from `cancelBot`), or race it against the abort signal.
*Confidence:* confirmed by reading.

### R6-15 · Lens 5 · Low
**home.js:53-75 (`tween`, `play`)**
`play()` cancels the pending animation frame at the start (`cancelAnimationFrame(raf)`), so an older `tween`'s promise never resolves - the earlier `play()` stays suspended forever. Each press of the brand/`0` leaks one promise and its `from`/`me` closure. Repressing is the documented behaviour, so this happens often.
*Direction:* settle the previous tween (keep its `done` and call it with false) before cancelling, or drive the tween from one loop with a generation check inside the frame only.
*Confidence:* confirmed by reading.

### R6-16 · Lens 5 · Low (Rule 11, letter)
**analyse.js:1412**
`this.onUp = () => setTimeout(() => { … document.activeElement.blur(); });` - a timer that is not tracked and not cleared in `destroy()`. It can only touch a detached `boardHost` afterwards, so the cost is small, but Rule 11 says every timer is removed in the cleanup.
*Direction:* store the id and clear it in `destroy()`.
*Confidence:* confirmed by reading.

### R6-17 · Lens 3 · Low
**analyse.js:50-51 vs progress.js:32-33, playsetup.js:61-74, search.js:48/334, players.js:182/356**
The guarded localStorage read/write pair is re-implemented five times (`remembered`/`remember`, `loadSetup`/`saveSetup`, search's `KEEP`, players' `SITE_KEY`), each with its own try/catch and its own idea of a default.
*Direction:* one small helper (`storage.get(key, fallback)`, `storage.set(key, value)`, JSON or string) in `ui.js` or a `storage.js`, used everywhere.
*Confidence:* confirmed by reading.

### R6-18 · Lens 3 · Low
**analyse.js:44 vs state.js:23-27; analyse.js:1452-1453 vs i18n/en/app.js:274-279**
The three presets are defined twice (a bare array and the dropdown options) and their words twice (`analyse.preset.*` / `analyse.presetNote.*` and `app.preset.*` / `app.presetNote.*`), with the same English text. A fourth preset, or a renamed word, has to be changed in four places.
*Direction:* derive `PRESETS` from `state.js` (`PRESETS.map((o) => o.value)`) and reuse `app.preset.*` for the words.
*Confidence:* confirmed by reading.

### R6-19 · Lens 3 · Low
**analyse.js:1458-1467 (`evalWords`) vs evalgraph.js:78-79 (`MATE_CP = 9000`)**
The same knowledge - "a mate is written as cp 10000 − 10 × n, the final mate as 10000" - is coded twice, with different thresholds (9000 here and in the graph, 9999 for "#", plus an ad-hoc 100000 scale in the arrow grading at analyse.js:813).
*Direction:* one exported helper (e.g. in `evalbar.js` beside `winPct`) that normalises a saved eval to `{cp}|{mate}`, used by the words, the graph and the arrows.
*Confidence:* confirmed by reading.

### R6-20 · Lens 3 · Low
**play.js:153-158 vs analyse.js:1471-1479**
Replaying a list of UCI moves on chess.js is written twice, and only one copy is defensive. A `replay(fen, ucis)` in `position.js` (returning the moves and the FENs after each) would serve Play's `replay`, Analyse's `lineMoves` and the variation restore in `place()`.
*Direction:* one helper, with the try/catch in it.
*Confidence:* confirmed by reading.

### R6-21 · Lens 4 · Low
**import.js:82, 103**
The dialogs' Enter/Ctrl+Enter shortcuts reach into `dialog()`'s internals:
```js
ta.closest("dialog").querySelector(".ask-row .do")?.click();
```
This depends on the markup `dialog()` happens to produce; an optional chain hides any change to it (the key would silently stop working). `dialog`/`ask` are the app's own surface (Rule 15), so the coupling is to a private detail of `ui.js`.
*Direction:* give `dialog()` a small option (e.g. `onSubmit`) or have the view keep its own "submit" function instead of clicking the button.
*Confidence:* confirmed by reading.

### R6-22 · Lens 1 · Low
**play.js:583 · Rule 14**
The failed-finish `[ Try again ]` button has a tooltip but no key, and no `key()` is registered for it (`b` is the bot-error retry). Rule 14: "Every action has a key, registered with `key()` … and named in its tooltip".

### R6-23 · Lens 5 · Low
**analyse.css:92 (`@media (max-width: 560px) { .an-sum-labs thead { display: none; } }`)**
`display: none` on the `thead` removes the column headers (`th scope="col"` with each side's name) from the accessibility tree, leaving a table of bare numbers for screen readers at phone width. The comment says the names are in the numbers' table above, but that table is a different table, so the association is lost.

### R6-24 · Lens 1/5 · Low
**analyse.js:353-360, 1188-1193; analyse.css:37-45 · Rule 13**
The analysis depth is a `role="radiogroup"` of `role="radio"` buttons with no arrow-key handling (the comment at 1190 admits it relies on Tab), which is not how a radiogroup is expected to work; and it is a new control look defined in a view's stylesheet rather than one of the five documented at the top of `theme.css` (Rule 13: "One look per kind of control, documented at the top of theme.css").

### R6-25 · Lens 2 · Low
**guide.js:8-46**
The key table is a hand-copied subset of the registry and is already incomplete (missing Analyse's `s` favourite, `r` Use it here, `i` install, `g` play from here, `Delete`, `Home`/`End`, `Esc`), so the guide quietly disagrees with `?`. Its own comment calls it "the keys worth knowing", so this is a drift risk rather than a bug; deriving it from `KEYS` (filtered) would remove the copy.

### R6-26 · Lens 2 · Nit
**playsetup.js:37-52**
`ELO`, `STOPS` and `botName` are exported but nothing outside `playsetup.js` imports them (the `botName` in progressplay.js is a different, local function). They can be plain `const`s.

### R6-27 · Lens 2 · Nit
**analyse.js:1390**
`const t = e.target.closest("[data-tab]");` shadows the imported `t()` from i18n inside `onClick`. It works today, but any `t("…")` added below it in the same function would break.

### R6-28 · Lens 2 · Nit
**play.js:66**
`result.replace("1/2", "½").replace("1/2", "½")` - the same call twice to replace both halves; `replaceAll` says it once.

### R6-29 · Lens 2/3 · Nit
**play.js:23-24**
`other(c)` and `side(c)` are one-line chess helpers; `other` exists inline in `position.js:126` and `side` is a board-orientation name. They belong with the other shared helpers (`position.js`/`words.js`), not in a view.

### R6-30 · Lens 5 · Nit
**analyse.js:213-217 (`missing()`)**
The view is left in `mode = "free"` with `start = START` and no address update, so the keys stay live on an error screen: `n` says "This game hasn't been analysed yet." for a game that doesn't exist, `o` opens the editor at the start, and a reload re-asks the same bad address. A sentence plus the Library link is there, which is the main thing.

## Cross-scope notes
- library.js:20, search.js:23, sync.js:8: the same view-imports-view pattern as R6-06 (players.js used as a shared module).
- progress.js:32-33: another copy of the guarded localStorage pair (R6-17).
- search.js:48/334: yet another localStorage guard.
- evalgraph.js:78-79: the mate-written-as-cp conversion duplicated with analyse.js (R6-19).
- i18n/en/app.js:274-279: `app.preset.*` duplicates `analyse.preset.*`.
- test/e2e/analysis.test.js:286, 292, 320: the browser tests assert the layout the architecture no longer describes (R6-04).
- web/position.js:104-132 vs internal/pgn: the browser keeps castling rights that don't match the pieces; the server drops them (R6-07).
- library.js's `again()` is the sequenced-request pattern that analyse.js's `syncQueue` lacks (R6-08).
- evalgraph.css:145-150 uses only the 900/560 breakpoints, as Rule 19 says.

## Checked and fine
- Rule 10: every view in scope exports `{ title, render(root, args) }`; each returns a cleanup where it has work to undo (analyse, play, home, settings, playsetup, editor); guide/import need none.
- Rule 11 (main listeners): analyse removes click/change/pointerup/settings/visibilitychange and all socket/status offs; play removes click/pointerdown/settings and cancels its frame; home aborts its controller; castle removes resize; settings removes its click and the settings listener and the engine subscription. Boards, move lists, eval graph, eval bar and engine panel are all destroyed (only R6-16 and R6-14/15's untracked timers are left).
- Rule 12: Analyse is the only view in scope keeping state in the address, and it uses `app.setArgs(…, { replace: true })` for what it draws, and `app.setArgs([])` (a push) for New analysis; the editor passes its FEN as an argument rather than keeping it in the address.
- Rules 9/20 (escaping and words): I audited every `innerHTML` in scope - all data goes through `esc()`/`th()`/`textContent` (headers, comments, tournament links, names, Elo, clocks, bot errors, import errors, engine status). A scripted key check found no static key missing from the English catalog (the apparent misses are plural variants, all present).
- Rules 16/19: analyse.css and play.css use tokens only and only the 900/560 breakpoints; no colour literals; the two-tone state cues (glyph + colour, inked clock + "TO MOVE" chip) are present.
- Rule 21: the board never decides chess here - `dests`/`pinned` come from chess.js in analyse, play and the editor, and `onMove` answers with `set()` or `false`.
- Rules 26/27: one `requestAnimationFrame` loop, `performance.now()`, only the side to move's clock, after the first move, increment on the mover, saves on a promise chain, finish awaits it, and a flag against a bare king is a draw.
- Rule 28: playsetup and editor both go through `checkPosition`, with the same words.
- Rule 29/30/31: bot and hint requests have AbortControllers cancelled by takeback, resign, finish, leaving and a new game; `played(m)` is the one path for both sides; a 409 retries once; hints are once per position, blue wavy arrow, status line, saved count.
- Rule 42: `ensureEngine` is the only install path in these views (analyse's toggle/`i`, picking the bot, bot move, hint, analyse game, Settings' download).
- Rule 58: Settings → Analysis has auto-analyse (`a`) and depth (`p`) saved with `PATCH /api/settings`, and the Analyse depth switch writes the same setting.
- Rule 36 (partial): `replaced` keeps the last lines faint with `[ Use it here ]`, and a hidden window stops and later resumes its analysis - except the race in R6-05.
