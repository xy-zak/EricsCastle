# R5 review: UI shell, board, graph

*Read-only review of `progress-home` @ c521f87, 2026-12-04, by OpenCode SubQ Savant 1.4 (high). Scope: web/*.js|css|go, web/board, web/analysis. Kept as the reviewer wrote it; see [README.md](README.md) for the combined report, which marks what was checked, rejected or downgraded.*

---

# Review R5: web/ top level, web/board, web/analysis

I read all of `docs/ARCHITECTURE.md` and every file in my scope in full, plus `test/e2e/board.test.js` and `graph.test.js` for intent. `go vet ./web` passes.

## Findings

**R5-01 · lens 5 · medium · `web/app.js:104-133` (Rule 10/11)**
`show()` runs a view's `render`/`cleanup` with no error isolation:
```js
if (cleanup) cleanup();
cleanup = null;
shown = key;
...
cleanup = v.render(main, args) || null;
```
A `cleanup()` that throws (a half-destroyed board, a listener already removed) aborts `show()` before `main.replaceChildren()`: the address is the new one but the old view and old `cleanup` stay, and every later navigation retries the same throwing cleanup, so the app never changes view again. If `render()` throws, `shown` is already the new key, so returning to that address won't retry and `#view` stays empty.
*Direction:* wrap cleanup and render in try/catch, log, and keep navigating. *Confidence:* confirmed by reading.

**R5-02 · lens 1 · medium · `web/position.js:114-119` (Rules 8, 28)**
The module's own contract says "Legal here means what the server will accept as a start", but `checkPosition` refuses castling and en passant rights that `internal/pgn` silently drops:
```js
if (!canCastle(pos, c)) return { ok: false, error: t("play.pos.castleNeeds", …) };
if (ep !== "-" && !epSquares(pos, turn).includes(ep)) return { ok: false, error: t("play.pos.noEp", …) };
```
Go's `tidyRights` (`internal/pgn/moves.go`) keeps only rights the pieces allow and drops an impossible ep square, so the server accepts e.g. `8/8/8/8/8/8/8/RK6 b kq - 0 1` and the UI refuses it with a sentence.
*Direction:* either drop the same way both sides (and say what was dropped), or make the server refuse; document which. *Confidence:* confirmed by reading both sides.

**R5-03 · lens 5 · medium · `web/app.js:50-55`**
`app.cycle` always announces success:
```js
app.setSettings({ [name]: next.value }).then(() => toast(t(…, { value: next.text })));
```
`setSettings` catches a failed PATCH, toasts the error and resolves with the unchanged `S.settings` (lines 36-43), so the error toast is immediately replaced by "Theme is Dark" even though nothing changed.
*Direction:* resolve/return whether it saved, and toast only on success. *Confidence:* confirmed by reading.

**R5-04 · lens 2/5 · medium · `web/board/board.js:826-839`**
The drag loop calls `preset(motion())` on every animation frame:
```js
const step = () => {
  const p = preset(motion());
  …
  this.raf = requestAnimationFrame(step);
};
```
`preset` reads CSS variables with `getComputedStyle` (`anim.js:110-118`: `cssVar("--ease")`, `springEasing()`), so a drag forces a style read per frame on the Pi's target hardware, for values that only change when the motion setting or theme changes.
*Direction:* cache the preset per mode (invalidate on the `settings` event) and compute it once per drag. *Confidence:* confirmed by reading.

**R5-05 · lens 1 · low · `web/board/board.js:208,211,223,337,366,454,698,700` (Rule 24)**
Several animations use `fill: "forwards"` or `"both"`:
```js
], { duration: 240, delay, easing: "ease-in", fill: "both" }));   // capture
{ … }, { duration: d * 0.9, easing: p.ease, fill: "forwards" }));  // last-move highlight out
```
Rule 24 allows `backwards` for delays only. All of these are on elements that are removed when the animation finishes (`gone()`), so the practical cost is low, but the rule is explicit and a cancelled animation leaves them at the held end state.
*Direction:* set the final style first (scale 0/opacity 0 or remove the element) and animate with no fill. *Confidence:* confirmed by reading.

**R5-06 · lens 1/5 · low · `web/analysis/evalgraph.js:482-485` vs `684` (Rule 52)**
The phase bands are drawn half a ply late:
```js
x0: b.s === 0 ? 0 : clamp(X(b.s + 0.5), 0, g.W), x1: b.e >= N ? g.W : clamp(X(b.e + 0.5), 0, g.W)
```
but the hover card assigns a move to a band by its from-position: `d.bands.find((b) => k - 1 >= b.s && k - 1 < b.e)`, and Go's `PhaseOf` does the same (`from := ply - 1`). With `xs[k]` being the position after move k, the boundary between opening and middlegame moves is `xs[mid]`, not `xs[mid + 0.5]`, so the first half of the first middlegame move sits in the opening band (and the card disagrees with the band).
*Direction:* use `X(b.s)` / `X(b.e)` (or the mid-segment convention consistently on both ends and in the card). *Confidence:* confirmed by reading; visual impact small.

**R5-07 · lens 5 · low · `web/board/anim.js:13-28`**
`parseFen`'s doc says "Anything unreadable gives an empty board", but an invalid row only abandons the rest of that row (the `return` is inside the `rows.forEach` callback), and a row is never checked for summing to 8:
```js
rows.forEach((row, i) => {
  for (const ch of row) {
    …
    if (!"KQRBNP".includes(t) || f > 7) return;
```
`parseFen("8/8/8/8/8/8/8/ppppppppp")` silently keeps eight pawns on rank 1; `"4K4"` (nine squares) is accepted. Bad data therefore draws a plausible-looking but wrong position instead of nothing.
*Direction:* validate each row (exactly 8 squares, legal pieces) and return an empty map on any error. *Confidence:* confirmed by reading.

**R5-08 · lens 5 · low · `web/board/board.js:461-495`**
`tryMove` has two awaits (the promotion menu, `onMove`) with no sequence token:
```js
ok = await this.o.onMove?.(from, to, piece);
if (ok === false && !this.dead) this.revert();
```
A slow save for move A and a second move B started meanwhile: if A is refused, `revert()` re-applies the last `set()`, wiping B's optimistic position (and if B is also refused, B reverts again). Play-style async `onMove` callbacks make this reachable.
*Direction:* number each attempt and ignore an answer that isn't the latest (as play.js does with its AbortController). *Confidence:* plausible, needs checking against the actual views' `onMove` latencies.

**R5-09 · lens 5/2 · low · `web/i18n.go:134-149`**
`Words` calls `HasLanguage`, which calls `Languages()`:
```go
func HasLanguage(code string) bool { return slices.ContainsFunc(Languages(), …) }
```
`Languages()` redoes `fs.ReadDir`, a catalog lookup per folder and a sort on every call; `s.words()` runs it for every sentence the server sends (`say`/`fail`). Nothing is cached but the catalogs.
*Direction:* `Languages` via `sync.OnceValue` (or cache `HasLanguage`'s set). *Confidence:* confirmed by reading.

**R5-10 · lens 2 · low · `web/i18n.go:151-158`**
`Files` has no caller anywhere in the repo, and its comment ("what i18n.js loads (all but server)") is wrong: it globs every `.js` in the folder, `server.js` included.
*Direction:* delete it (and the `path` import); i18n.js keeps its own FILES list, which the test checks. *Confidence:* confirmed (grep for `Files(` finds only the definition).

**R5-11 · lens 3 · low · `web/ui.js:298-308` (with 211-212, 239)**
`menuButton` uses the dropdown's listbox for an action menu:
```js
menuEl.setAttribute("role", "listbox");   // and every item role="option"
b.setAttribute("aria-haspopup", "listbox");
```
For an action menu ARIA wants `aria-haspopup="menu"`, `role="menu"` and `role="menuitem"`; screen readers announce "option" for actions like Import or Delete.
*Direction:* let the shared menu switch its roles for `menuButton`, or add a small action-menu variant. *Confidence:* confirmed by reading.

**R5-12 · lens 3 · low · `web/analysis/movelist.js:56,74`**
Every move button is `tabindex="-1"` in both the mainline and the variation, with no keydown handler, so the move list can't be reached or operated from the keyboard; picking a variation move from the list needs a pointer.
*Direction:* make the current move (or the list) one tab stop with arrow-key movement, or document that the view's keys are the only path. *Confidence:* confirmed by reading.

**R5-13 · lens 1 · low · `web/board/board.js:82` (Rule 20)**
`root.setAttribute("aria-roledescription", "chessboard")` is a literal English word read by screen readers, not from `i18n/`; every other board announcement uses `t()`. ARIA expects a roledescription in the user's language.
*Direction:* `t("board.roledescription")`. *Confidence:* confirmed by reading.

**R5-14 · lens 1 · low · `web/board/board.js:129-132, 786` and `web/board/anim.js:121-125` (Rule 23)**
The board is measured in JS outside a drag: `sqAt` calls `getBoundingClientRect()` on every hover pointermove (`move()` line 786), and `currentXY` reads `el.offsetWidth/offsetHeight` for every interrupted piece animation. Rule 23 allows measurement only during a drag, and the board is a size container precisely so this isn't needed.
*Direction:* hit-test with the event's offset coordinates, or cache the rect until resize; derive the piece size from the container width. *Confidence:* confirmed by reading; whether it counts as the rule's "measured" is a judgement.

**R5-15 · lens 1 · low · `web/board/board.css:21, 54, 60, 63-68, 77, 94, 98` (Rule 23)**
Inside the board there are rem and px lengths: `box-shadow: inset 0 0 0 0.0625rem` (21), `max(2px, .32cqw)` (54), `max(2px, .5cqw)` (60), `--b: max(2px, .3cqw)` (63-68), `font-size: max(0.5625rem, 2.2cqw)` (77), `border-radius: 1px` (94), `outline: max(1.5px, .3cqw)` (98). Rule 23 says everything inside is `%` or `cqw`.
*Direction:* express the hairlines and minimums in cqw (or document the px floors as an exception in the rule). *Confidence:* confirmed; the px values are deliberate legibility floors.

**R5-16 · lens 3 · low · `web/analysis/evalbar.js:14` vs `web/analysis/evalgraph.js:42, 68-71`**
The Lichess win % curve lives in `evalbar.js` (`winPct`), and evalgraph re-embeds the constant and the inverse:
```js
const WIN_K = 0.00368208;  // Lichess's win % curve (evalbar.js winPct)
cp = Math.log(p / (1 - p)) / WIN_K;
```
`views/analyse.js` imports `winPct` from evalbar, so the formula already has an owner; a change to one copy silently desynchronises the graph's no-eval fallback from the bar.
*Direction:* export the forward and inverse from one module (evalbar or a small scores helper) and import them. *Confidence:* confirmed by reading.

**R5-17 · lens 3 · low · `web/analysis/evalgraph.js:76-81` vs `web/views/analyse.js:1461-1466`**
`evalText` (graph) and `evalWords` (view) are the same function written twice: the `#` at ≥9999, the mate-as-cp conversion `Math.round((10000 - a) / 10)`, else `scoreText`.
*Direction:* one exported `evalWords` next to `scoreText` in enginepanel (or labels). *Confidence:* confirmed by reading. Also `evalText(e, w)` never uses `w` (nit).

**R5-18 · lens 4 · low · `web/analysis/evalgraph.js` (757 lines)**
One class does pure maths (`tangents`, `curve`, `easeTimeAt`, `timeCap`, `unitEval`, `timeY`), axis/band/legend/time-graph rendering, the hover card, pointer/touch/keyboard input and motion. Nothing but the Playwright suite can test the maths, and it is the hardest shared file to change.
*Direction:* split the pure geometry/scales into a small module (unit-testable in node) and, if it grows more, the time graph and the card from the class. *Confidence:* judgement from reading.

**R5-19 · lens 4 · nit · `web/analysis/labels.js` + `web/board/board.css:100-113`**
`labels.js` is a shared concept (the board imports it: `board.js:20` `import { label, labelMark } from "../analysis/labels.js";`) but lives under `analysis/`, and its `.lab-mark` CSS is owned by `board.css` while the graph and the move list use it too. Ownership is split three ways.
*Direction:* move it to the shared level (`web/labels.js` + its block out of board.css) or say in the architecture that analysis owns it. *Confidence:* confirmed by reading.

**R5-20 · lens 5 · nit · `web/board/arrows.js:299-312` (with 285-292)**
A leaving arrow is only removed when its animations finish:
```js
Promise.all(anims.map((a) => a.finished)).then(() => { if (this.going.get(k) === s) { … this.remove(s); } }, () => {});
```
`Animation.finished` rejects when the animation is cancelled (e.g. by `board.destroy()`'s `cancel()` or a later `wipeTo`), and the rejection handler does nothing, so `this.going` and the `<g>`/mask/smask stay. Triggers are rare (a flip or `clear()` removes them anyway), but the handler should remove on rejection too.
*Direction:* `finally`-style removal, guarded by identity. *Confidence:* confirmed logic, rare trigger.

**R5-21 · lens 5 · nit · `web/ui.js:189`**
`d.addEventListener("click", (e) => { if (e.target === d) d.close(); });` also closes on a click in the dialog's own padding (`.ask` has `padding: 1.125rem 1.375rem 1.25rem`, so the target is the dialog), not just the backdrop.
*Direction:* compare against the backdrop's box (e.g. `e.target === d && !d.contains(e.target)`, or offsetX/offsetY outside the padding box). *Confidence:* confirmed by reading.

**R5-22 · lens 3 · nit · `web/words.js:6`**
`const MONTHS = t("app.months").split(" ");` parses a translated sentence as data: a month abbreviation containing a space, a translator using another separator or dropping one month silently shifts every date (`28 undefined 2026`), and no test checks there are 12. `longDate` also accepts day 00 or 99.
*Direction:* twelve catalog keys, or `Intl.DateTimeFormat` (the app already uses `Intl` for plurals and numbers). *Confidence:* confirmed by reading.

**R5-23 · lens 1 · nit · `web/analysis/evalgraph.js:319` (Rule 20)**
`t("analyse.graph.summary", …) + " " + t("analyse.graph.summaryLabels", …)` joins two translated sentences with a hard-coded space, and `list.join(", ")` hard-codes the list separator; both can be wrong in another language.
*Direction:* one key with a `{labels}` hole, or keep them as separate aria-labelled elements. *Confidence:* confirmed by reading.

**R5-24 · lens 1 · nit · `web/index.html:22, 26, 39` (Rule 20)**
`Skip to content`, `aria-label="Views"` and `Top` are English literals in the HTML, replaced by `[data-t]`/`[data-t-label]` at startup. The pre-JS state is English in every language and a screen reader can read it before app.js runs.
*Direction:* leave them empty (or have the server fill them) instead of English defaults. *Confidence:* confirmed.

**R5-25 · lens 1 · nit · stale comments (doc drift)**
- `web/app.js:2` "The middle of the top bar is the view's own (#top-mid), empty for now" and `app.js:151` "Analyse's New analysis in the middle", plus `web/theme.css:126` "Analyse's New analysis (views/analyse.js)": nothing writes `#top-mid` any more (the last commit moved New analysis into the page), so `topFit`'s `mid.scrollWidth` is always 0.
- `web/socket.js:1-11` lists only hello/engine/live.*, while views also subscribe to "analysis", "queue", "search" and "sync".
- `web/state.js:7-8`: `S.settings` omits `contact` (in the API) and `S.view` omits `home`.
- `web/analysis/evalgraph.js:9-17`: the data shape omits `accuracy`, which `summary()` reads (line 318).
*Direction:* update the comments. *Confidence:* confirmed.

**R5-26 · lens 1 · nit · `docs/ARCHITECTURE.md:76-117`**
The parts list under `web/` has no `i18n.go` (the Go catalog reader in my scope), while `ui.js`'s list omits `combobox`, `button`, `keyName`, `showKeys`, `initKeys`, `initTips`, `initSoon` and `openDropdown`.
*Direction:* add `i18n.go` (and finish the ui.js line) so the parts list matches the folder. *Confidence:* confirmed.

**R5-27 · lens 2 · nit · unused exports and parameters**
- `web/board/anim.js:92` `spring` is exported but only used inside anim.js.
- `web/board/arrows.js:71` `ARROW_COLOURS` is exported and used nowhere; `:75` `strengthOpacity` is exported but only used in arrows.js.
- `web/analysis/evalbar.js:17` `barValue` is exported but only used in evalbar.js.
- `web/analysis/evalgraph.js:76` `evalText(e, w)`: `w` is never read; `:87` `timeText` passes `s: …` to a sentence with no `{s}` hole.
*Direction:* drop the exports/params, or use them. *Confidence:* confirmed by grep.

**R5-31 · lens 5 · nit · `web/analysis/enginepanel.js:76-79, 131-134`**
The depth is only drawn while `mode === null`, but the constructor sets `mode = ""`:
```js
set(info) { this.info = info; if (this.mode === null) this.drawDepth(); … }
```
A caller that does `new EnginePanel(el); p.set(info)` never sees the depth or "thinking"; it works only because Analyse happens to call `state(null)` first.
*Direction:* start with `mode = null`, or treat `""` as thinking. *Confidence:* confirmed.

**R5-32 · lens 5 · nit · `web/socket.js:42-55, 68-81` (Rule 41)**
The socket is lazy on first use but never released: when the last handler is removed (`off()`) `wanted` stays true and the socket stays connected and keeps reconnecting forever. Rule 41 only requires the first-use laziness, so this is a design note, not a breach.
*Direction:* close when the handler sets are empty (or document that one socket lives for the app). *Confidence:* confirmed.

**R5-33 · lens 5 · nit · `web/engine.js:126-128`**
Polling is started only from `draw()` when it sees `installing && !socket.connected`. If the socket drops while the dialog is open, no new `draw` runs, so progress freezes and the promised "asks /api/engine every second" doesn't start.
*Direction:* subscribe to the socket's "close" (or always poll while installing) instead of sampling `connected` in draw. *Confidence:* confirmed logic.

**R5-34 · lens 5 · nit · `web/engine.js:107`**
`offer.innerHTML = th(…, { licence: { html: `<a href="${esc(st.licence)}" …>` } })`: escaping is right for HTML but doesn't constrain the URL scheme, so a server-provided `javascript:` licence would run on click. The local server is trusted, so the risk is low.
*Direction:* only accept http(s) (or use a fixed URL from the manifest). *Confidence:* confirmed by reading.

**R5-35 · lens 2 · nit · `web/tokens.css:30-32`**
`--bar: light-dark(rgba(248, 247, 244, .92), rgba(27, 26, 24, .9))` repeats `--fill`'s values, and `--veil` repeats `--bg`'s; changing the paper colour would leave the bar and veil behind.
*Direction:* `color-mix(in srgb, var(--fill) 92%, transparent)` and the same for the veil. *Confidence:* confirmed.

**R5-36 · lens 5 · nit · `web/app.js:96-101`**
`"#/analyse/".match(...)` gives `args = [""]`, so a trailing slash opens game `""` (`GET /api/games/`) and shows an error instead of the plain view.
*Direction:* drop empty trailing arguments. *Confidence:* confirmed from the regex.

**R5-37 · lens 5 · nit · `web/board/board.js:91-94`**
`root.addEventListener("animationend", () => root.classList.remove("b-intro"), { once: true })` doesn't check `e.target`; today the only board CSS animation is the wipe pseudo-element, but any future child animation ending in the first second would remove the intro cover early.
*Direction:* check the event's target/pseudoElement. *Confidence:* confirmed logic, latent.

**R5-38 · lens 5 · nit · `web/analysis/evalgraph.js:404-415`**
When the chart has zero size (hidden tab, closed dialog) `layout()` returns before replacing `this.g`, so a `set()` arriving then keeps the old geometry while `this.d` is new; `grow`/`reveal` then run against `xs`/`markEls` of the previous data (usually a no-op, but it can animate the wrong marks). The ResizeObserver fixes it when shown again.
*Direction:* null `this.g` (or early-return from `set`) when there's no size. *Confidence:* plausible, needs a hidden-container check.

**R5-39 · lens 5 · nit · `web/board/arrows.js:34-62`**
`loadProfiles` caches its promise even on failure (`catch(() => { profiles = {}; })`), so a transient fetch/decode error leaves every arrow at the 30-unit fallback for the whole session with no retry.
*Direction:* reset `loading = null` on failure so the next board tries again. *Confidence:* confirmed.

## Cross-scope notes
- `views/play.js:93-94` registers ← → to step moves, but only `views/analyse.js:1412` blurs the board after a pointerup (Rule 25); in Play, after clicking a piece, ← → go to the board's cursor instead of the game.
- `views/analyse.js:44` keeps its own `PRESETS = ["quick", "standard", "deep"]` instead of deriving the ids from `state.js`'s `PRESETS`.
- `views/analyse.js:1461-1466` (`evalWords`) duplicates `evalgraph.js`'s `evalText` (R5-17).
- `internal/server/pages.go:46-48` patches `index.html` by exact string replacement; if index.html's default attributes change the replacement silently does nothing (server tests only catch some).
- `internal/pgn/moves.go` `tidyRights` drops castling/en passant rights where `position.js` refuses them (R5-02).
- `test/e2e/board.test.js` and `graph.test.js` are the only tests of the JS helpers (no node unit tests), which is what makes R5-18 worth doing.
- `web/vendor/chess.js` was not reviewed, per scope.

## Checked and fine
- Rule 9: every value interpolated into HTML in my scope goes through `esc()`/`textContent`/`labelMark`/`th()` (all `innerHTML` sites in board/, analysis/ and the top-level JS checked; the rest are fixed markup and numbers).
- Rules 10/12: the view contract (args, redraw on change, cleanup on leave) and `app.setArgs` (`replaceState`/`pushState`, no redraw, back/forward still redraws).
- Rules 13/15: `ui.js` is the only tooltip (`data-tip`), toast, `dialog()`/`ask()` and dropdown/menu implementation in my scope; grep finds no `alert`/`confirm`/`prompt` or native `<dialog>` elsewhere, and theme.css documents the five control looks. (The promotion menu is a separate menu; see R5-11 for the ARIA model.)
- Rule 16: every colour in tokens.css, theme.css, app.css, board.css and evalgraph.css is a token or `light-dark()`/`color-mix()` of tokens; the only literals are `#000`/`#fff` in alpha masks.
- Rule 17: every JS animation in my scope is gated by `motion()` or a preset derived from it; `data-motion="off"` zeroes all CSS durations (theme.css) and `calm` swaps `--spring`.
- Rule 18: `tokens.css` is the only file with `data-theme` selectors, and each colour is written once as `light-dark(light, dark)`.
- Rule 19: only `max-width: 900px` and `560px` appear in my scope's CSS; evalgraph's `NARROW` is 560.
- Rule 20: every UI word in my scope's JS goes through `t()`/`th()` except R5-13; `i18n_test.go` holds each language to English's keys, holes and tags and every code-named key to the catalog (and I checked the test's regex really covers `t`/`th`/`has`/`data-t`).
- Rules 21/22: the board only asks the caller (`dests`, `pinned`, `onMove`) and positions arrive only through `set()`; pieces are drawn only by `pieceSVG`/the Board, pieces.svg has exactly the 12 `wK…bP` symbols, and board.css only sets fill/stroke/currentColor on them.
- Rule 25 (except R5-14's key ownership in Play): the board is focusable when interactive, owns arrows/Enter/Space/Esc while focused and stops their propagation; clicks focus without a focus ring.
- Rule 41: the socket connects only on first use, backs off 0.5 s → 5 s, reconnects at once on visible/online, logs nothing on a normal close, and every `on()` returns its off.
- Rule 42: `ensureEngine` is the only install dialog (grep: the only engine dialog is created in engine.js), and every 409 path in views goes through it.
- Rule 11 cleanup: Board, MoveList, EvalGraph, EvalBar and EnginePanel release their listeners, timers, frames and ResizeObserver (EvalGraph via AbortController); the exceptions are R5-20 and R5-32.
- `i18n.go`: strict catalog parsing with clear errors, cached under a mutex, a path guard on the language code, and the language list read from the folders.
- `evalgraph`: marks, crowding, legend, time graph, card and summary all escape their data; `destroy()` is idempotent and stops the observer, frames and animations.
- `position.js`: `fullFen`, `startPly`, `pinned`, `epSquares` and `placement` checked against chess.js's API and Go's `tidyRights`/`CheckFEN`.
- `go vet ./web` reports nothing.
