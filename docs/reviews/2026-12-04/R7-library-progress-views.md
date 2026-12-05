# R7 review: Library & progress views

*Read-only review of `progress-home` @ c521f87, 2026-12-04, by OpenCode SubQ Savant 1.4 (high). Scope: web/views: library, search, players, sync, progress*. Kept as the reviewer wrote it; see [README.md](README.md) for the combined report, which marks what was checked, rejected or downgraded.*

---

# R7 review report

I read `docs/ARCHITECTURE.md` in full, then every file in my scope in full (`library.js`/`.css`, `search.js`, `players.js`, `sync.js`/`.css`, `progress.js`/`.css`, `progresskit.js`, `progresstime.js`, `progressgames.js`, `progressplay.js`, `progressstory.js`), plus the browser tests for intent and the Go side of the API (`internal/index/progress.go`, `query.go`, `stats.go`, `web/ui.js`, `words.js`, `state.js`, `socket.js`, `i18n.js`, `position.js`, `app.js`) wherever I needed to confirm a contract.

Most severe first.

---

## Findings

### R7-01 · lens 5 · medium
**`search.js:438-455` (`load()`) against `search.js:480-502` (`fetch()`)** · no rule number, but Rule 11's stale-answer principle.

`load()` replaces the whole result list, while `fetch()` is in flight with an offset captured from the old list:

```js
load():   this.results = res.results || [];            // back to page 0
fetch():  res = await api(`/api/search?offset=${this.results.length}`);   // offset read earlier
          this.results.push(...res.results);
```

**Failure scenario:** a search is running with 500 rows shown; a fetch for `offset=500` is on its way; the socket reconnects (or the view is re-entered) and `socket.on("open")` → `load()` sets results to the first page (100 rows); the old fetch then appends rows 500–599. Rows 100–499 are now missing, and the next fetch asks for `offset=600`, so they are never fetched again. The table silently skips games.

**Direction:** give `load()` and `fetch()` a shared sequence (or abort the in-flight fetch when `load()` resets), and drop an answer whose offset no longer matches the list.
**Confidence:** confirmed by reading; the interleaving needs a reconnect mid-search.

### R7-02 · lens 1/4 · medium
**`library.js:20`, `analyse.js:35`, `home.js:13`, `search.js:23`, `sync.js:8`** · dependency rule, `ARCHITECTURE.md:184-185`.

```js
library.js: import { ENDED, keyOf, syncedWords } from "./players.js";
analyse.js: import { syncedToast } from "./players.js";
home.js:    import { ENDED } from "./players.js";
search.js:  import { SITES, mmss } from "./players.js";
```

`players.js` is a view (the Live sync section of the Explorer), but it is also the Explorer's shared module for `SITES`, `ACTIVE`/`ENDED`, `keyOf`, `mmss` and `syncedWords`. Rule: "views never import … each other" and "A view's own helper module … is imported only by that view."

**Cost:** the sync tab's words and state names are a cross-view contract; a change for the Explorer changes the Library and Analyse; it invites import cycles and makes `players.js` do two jobs. `progresstime.js:10`, `progress.js:29` and `analyse.js:45` each define their own `SITES` too.

**Direction:** move the site/state/word helpers to a shared module under `web/` (or `words.js` for the words), and let all views import that.
**Confidence:** confirmed by reading.

### R7-03 · lens 5/1 · medium
**`library.js:1026-1040` (`yourSides`/`sidesOf`) against `internal/index/query.go:299-305` (`mySide`) and `:382-384` (`mine`)** · Rule 54 ("else your side (both in a game for two here)").

```js
// JS
const you = (name, isBot, otherBot) => !isBot && (names.has(String(name||"").toLowerCase()) || (r.source === "local" && otherBot));
// Go
func (m *matcher) mySide(r *Row) (white, black bool) {
    if r.Source == "local" { return !r.WhiteBot, !r.BlackBot }
    ...
}
func (m *matcher) mine(r *Row) bool {
    return r.Source == "local" || !r.WhiteBot && m.names[...r.White] || !r.BlackBot && m.names[...r.Black]
}
```

**Failure scenario:** a game played here against a friend, with the friend's name not in Settings. The server says `row.mine = true` (the row is plain, counted in "Your games"), and `mySide` says both sides are yours; the UI's `yourSides` says neither side is you, so neither player gets `.you` and the Accuracy cell falls to `{white:true, black:true, bold:false}` – no bold side, where the doc says "both in a game for two here". (Same for a bot-vs-bot local file: Go `mine` true, `mySide` neither; JS neither, but `bold` differs.)

**Direction:** mirror the Go rule exactly (local → both sides no engine plays), or reuse the row's `mine` and one shared side helper.
**Confidence:** confirmed by reading both.

### R7-04 · lens 5 · medium
**`progressstory.js:26`** · no rule number.

```js
const top = p.openings.table[0];
```

`Openings.Table` is a nil slice when no game has an opening family (`internal/index/progress.go:1140-1188` appends only), so JSON has `"table": null`.

**Failure scenario:** open the year in review for a year whose games all have an empty opening family (all from a FEN, or unnamed positions). `yearCards` throws a TypeError after the dialog is already open, so the dialog stays on "Loading…" forever with a console error. `progress.js`'s panel is safe (`openingTable(rows)` guards `rows?.length`), only the YIR isn't.

**Direction:** guard every array read in `yearCards` (`(p.openings.table || [])[0]`), and generally treat API arrays as possibly null.
**Confidence:** confirmed by reading; reachable when `family(r.Opening) === ""` for the year's games.

### R7-05 · lens 5 · medium
**`library.js:661-672`** · no rule number (contrast `progress.js:136`).

```js
if (e.key === "Enter" && e.target.matches("[data-date]")) e.target.blur();   // change fires on blur
if (e.key === "Escape" && e.target.matches("[data-date]")) e.target.blur();
```

Blurring a modified input fires `change`, which calls `setDate` and applies the filter.

**Failure scenario:** type `2025-13-14` in From and press Escape → the invalid date is applied attempt and a "bad date" toast appears (or a valid half-typed date is committed and pushes history), instead of discarding. Progress's date field restores the old value on Escape before blurring.

**Direction:** on Escape set `input.value = this.f[name]` before blurring; keep the commit for Enter and real blurs.
**Confidence:** confirmed by reading.

### R7-06 · lens 1 · medium
**`library.js:588-603` and `progress.js:129-136, 197-204`** · Rule 12 ("Typing uses `replace`; picking pushes").

`setDate` → `setFilter(name, v)` with no `typing`, so `address(false)` → `pushState`; `progress.commit` → `this.set(name, v)` → `app.setArgs(..., { replace: false })`. Only the Library's `q` field passes `{ typing: true }` (`library.js:384`).

**Cost:** each typed date is a history entry; back/forward walks through field edits instead of the views. The rule explicitly says typing replaces.

**Direction:** pass `typing: true` / `{ replace: true }` for changes that come from typing in the field.
**Confidence:** confirmed by reading.

### R7-07 · lens 5/1 · low
**`progress.js:306-309` with `progress.js:431-441`** · Rule 11.

```js
for (const pn of this.panels.values()) this.ro.unobserve(pn.host);
this.panels.clear();          // pn.ac never aborted
```

`drawPanel` correctly aborts the previous controller of the *same* panel on a redraw, but `fill()` throws every panel away after each filter change without aborting them.

**Cost:** the listeners `follow()` puts on the rating SVG (pointermove/leave/keydown/blur), the scatter canvas's pointer handlers, and the sunburst/opening-table/milestone click handlers all stay attached to detached nodes until GC. Rule 11 asks for them to be removed in cleanup.

**Direction:** `pn.ac?.abort()` before `clear()`.
**Confidence:** confirmed by reading.

### R7-08 · lens 5/1 · low
**`library.js:217-246`** · Rule 55 ("again() … waits while a refresh, a reload or More is on its way, and its answer is dropped if one starts meanwhile").

```js
async again() {
  if (this.loading || this.loadingMore) return this.later("rows", () => this.again(), 300);
  const seq = this.seq, mine = ++this.againSeq;      // captures seq
  ...
  if (seq !== this.seq || mine !== this.againSeq || ...) return;
}
async more() { ... const seq = this.seq; ... }        // never bumps seq
```

**Failure scenario:** an analysis finishes → `later("rows", again, 500)`; before it answers the user presses More; More appends its page, then `again`'s answer replaces the rows with the older `want` count, dropping the More page (and the scroll position is kept, so the page appears to shrink).

**Direction:** have `more()` bump a counter that `again()` checks, or set a `loadingMore`-style flag before the fetch.
**Confidence:** confirmed by reading.

### R7-09 · lens 5/1 · nit
**`library.js:94`** · Rule 11.

```js
if (kept?.y) requestAnimationFrame(() => scrollTo({ top: kept.y, behavior: "instant" }));
```

The frame id is not kept, so leaving the Library within that frame scrolls the next view. **Direction:** keep the id and `cancelAnimationFrame` in the cleanup. **Confidence:** confirmed by reading.

### R7-10 · lens 3 · low
**Speed names, five implementations with different fallbacks:** `library.js:46`, `progresstime.js:11`, `players.js:30`, `search.js:36`, `analyse.js:1444`.

```js
library:  has("library.speed."+s) ? t(...) : cap(s)
progress: has(...) ? t(...) : s || ""
players:  s === "daily" ? t("sync.pl.daily") : t("library.speed."+s.toLowerCase())   // no has(): t logs "No words"
search:   site === "chesscom" && s === "correspondence" ? t("sync.find.daily") : has(...) ? ...
analyse:  has("analyse.speed."+sp) ? ...                                            // another catalog for the same values
```

**Cost:** an unknown speed shows differently per view, and in the Explorer it logs a console error. **Direction:** one `speedName` in `words.js` with the site special case as a parameter. **Confidence:** confirmed by reading.

### R7-11 · lens 3/i18n · low
**Month names, three mechanisms:** `words.js:6`, `progresskit.js:12`, `search.js:42` all do `t("app.months").split(" ")`; `players.js:46-50` formats with `Intl.DateTimeFormat(LANG)`; `progresskit.monthText` uses `t("app.date.my")`.

**Cost:** a language whose month name contains a space breaks the split (and therefore every date in the app); "March 2023" is said three ways. **Direction:** export `MONTHS`/`monthText` from `words.js` and use them everywhere. **Confidence:** confirmed by reading.

### R7-12 · lens 3 · low
**The score-box map and `shortDate` are copied:** `library.js:1049` and `search.js:572` are the identical `{"1-0":[["1","win"],["0","loss"]], "0-1":..., "1/2-1/2":...}`; `library.js:1112-1115` and `search.js:44` are the identical `shortDate`.

**Direction:** move both next to `resultText` in `words.js`. **Confidence:** confirmed by reading.

### R7-13 · lens 3 · low
**`f1` (and `p2`) re-implemented:** `progresskit.js:35`, `evalgraph.js:60`, `arrows.js:78` each define `Math.round(n*10)/10` (with different formatting); `p2` is in `progresskit.js:38` and `evalgraph.js:118`.

**Direction:** one number-rounding helper. **Confidence:** confirmed by reading.

### R7-14 · lens 3 · low
**The Fritsch–Carlson curve is implemented twice:** `progresskit.js:58-79` and `evalgraph.js:104-125` (the tangent loop is line-for-line the same).

**Cost:** a fix in one (e.g. for duplicate x values) doesn't reach the other. **Direction:** one small math module both can import without breaking the dependency rules (`analysis/` must stay game-agnostic, `views/` may import from `web/`). **Confidence:** confirmed by reading.

### R7-15 · lens 4 · low
**Generic chart pieces live in a sibling chart module:** `wdlBar` is in `progresstime.js` but used by `progressgames.js` and `progressstory.js`; `moveHist` is in `progressgames.js` but used by `progressplay.js`. The chain is `progressplay → progressgames → progresstime`.

**Cost:** the family's dependency graph depends on which chart happened to be written where first; a module can't be read alone. **Direction:** move both to `progresskit.js`. **Confidence:** confirmed by reading.

### R7-16 · lens 2 · nit
**`progresskit.js` dead exports:** `monthStart` (26), `smooth` (91-103), `RES` (106), `resClass` (107). Nothing under `web/` imports them (`smooth` matches only unrelated local functions in `castle.js` and `arrows.js`). **Direction:** delete. **Confidence:** confirmed by grep.

### R7-17 · lens 2 · nit
**`library.css` dead rules:** `.c-res` (81) – no row emits `c-res` (the score cell is `c-score`); `.lib-chart`, `.lib-chart-head`, `.lib-chart-head h3`, `.lib-chart-head .num`, `.lib-chart-empty` (155-160) – the accuracy chart was removed (`ARCHITECTURE.md:266`: "the Library has no chart"). Also two classes set in JS have no CSS anywhere: `mi-fam` (`library.js:504`, `search.js:351`) and `mi-you` (`library.js:500`). **Direction:** delete, or add the styles they were for. **Confidence:** confirmed by grep.

### R7-18 · lens 5 · low
**`progresstime.js:251`** – the calendar's "today" is UTC while every day number is a local day:

```js
const today = Math.round(Date.now() / 86400000);
...
} else if (d > today) cls = "pg-q-future";
```

Days come from the server in the browser's zone (`dayNum(q.Now.In(q.Loc))`), so near midnight the empty future shading is a day off (today's square drawn as future, or tomorrow's as normal). `Progress.Today` is already the right number but is not passed to `calendar`.

**Direction:** pass `p.today` into the chart. **Confidence:** confirmed by reading.

### R7-19 · lens 5 · low
**`progress.js:544-561` (`runCompare`)** – on an error the busy class is left on:

```js
box.classList.add("pg-busy-box");
try { res = await compare(...); } catch (err) {
  if (req.signal.aborted || this.signal.aborted) return;
  box.innerHTML = `<p>${esc(err.message)}</p>`;
  return;                        // pg-busy-box never removed
}
...
box.classList.remove("pg-busy-box");
```

After a failed request the compare box stays at opacity .45. **Direction:** remove the class in the catch/finally. **Confidence:** confirmed by reading.

### R7-20 · lens 5 · low
**`library.js:568-575` (`sortBy`, `reverse`) with `library.js:865-875` (`tick`)** – sorting keeps the selection (documented) but leaves `this.anchor` as an index into the old order. Shift-clicking after a sort ticks a range from the wrong starting row. **Direction:** reset `this.anchor` when the row order changes. **Confidence:** confirmed by reading.

### R7-21 · lens 5 · low
**`library.js:760-771` (`loadQueue`)** – no sequence number: `listen()` asks on arrival, `onQueue` asks 300 ms later, `analyseAll` asks after a POST. If two `GET /api/analysis/queue` answers come back out of order, the older overwrites `this.queue` (wrong running game / queued ids until the next message). **Direction:** the same sequence guard `again()` uses. **Confidence:** confirmed by reading; the ordering depends on the network.

### R7-22 · lens 5 · low
**`library.js:960-968` (`star`)** – the star is swapped to its optimistic value and a success toast shown before the server answers; `favourite()` toasts the error on failure but nothing puts the star back until the next redraw, and the replaced button loses focus. **Direction:** revert on failure (or redraw the row), and keep/restore focus. **Confidence:** confirmed by reading.

### R7-23 · lens 1 · low
**`library.js:104-114` (`parseFilters`)** – only owner, analysed, label, favourite and sort are validated. A stale `speed=hyper`, `source=foo`, `result=x` or a malformed date is sent to the server and its 400 replaces the table (`failed`), instead of being dropped as `colour=` is (Rule 56: "`colour=` in an old address is dropped"). `fillFilters` then also sets a dropdown to a value that isn't among its options (`dropdown` shows the raw value). **Direction:** validate from the same lists the UI offers, like `owner`. **Confidence:** confirmed by reading.

### R7-24 · lens 1 · low
**Rule 14 gaps (every action has a key, named in its tooltip):**
- the row star has key `f` but `starHTML` (`library.js:1105-1108`) doesn't name it;
- the header's page checkbox (`library.js:357`) has no key at all (`x` ticks the cursor row only);
- the selection bar's Unfavourite (`library.js:936`) has no key (Favourite has `f`);
- the Favourites filter checkbox (`library.js:485-487`) has no key;
- the sort tips name S/R in prose instead of `withKey` (`library.js:354-355`);
- Explorer: speed chips (`search.js:181`), Select all/None (`593-596`), `+ Add this game` (`662`), Take back/Clear (`135`) have no keys;
- Progress: opening-table rows, rival buttons, sun arcs and the milestones' All button are clickable with no key.

**Direction:** register keys (or `withKey` where a key exists) for each, or narrow the rule to the controls the app really offers. **Confidence:** confirmed by reading.

### R7-25 · lens 1 · low
**`progress.js:76`** – an in-page anchor on a routed view:

```js
<a class="bk" href="#pg-cmp-h" ...>
```

Clicking it sets `location.hash` to `#pg-cmp-h`, so a reload now opens Home and the Progress filters are gone (the key `n` does the same jump with `scrollIntoView`, which keeps the route). **Direction:** a button that scrolls, or `preventDefault`. **Confidence:** confirmed by reading (`app.js:135-139` only treats `#/…` as views).

### R7-26 · lens 1 · low
**`search.js:178-183`, `sync.css:84-90`** – the speed chips are a sixth control look beside `theme.css`'s five (quiet, action box, inline, dropdown, field, check). Rule 13 says "One look per kind of control, documented at the top of `theme.css`". **Direction:** make them checks or quiet buttons, or document the chip as the multi-select look in `theme.css`. **Confidence:** confirmed by reading.

### R7-27 · lens 5 · low
**`progress.js:221-226`** – on a failed reload it writes the error into `[data-body]` but keeps `this.p` (the old numbers) and the old account tabs, coverage line and filters, so the keys and the year menu still act on data no longer shown. **Direction:** clear the stale sections (and `this.p`) on error. **Confidence:** confirmed by reading.

### R7-28 · lens 5/1 · low
**`progress.js:380-410`** – several panels can draw empty without the quiet sentence Rule 61 asks for: `R("tilt")` always returns a div, `R("rates")` always tiles, and `R("endings")`, `R("lengths")`, `R("accuracy")`, `R("milestones")` return `""` with no fallback, unlike their neighbours (`|| this.quiet(...)`). **Direction:** add the fallbacks. **Confidence:** confirmed by reading.

### R7-29 · lens 2 · nit
**`library.js`** – the running-percentage expression is written three times (`801`, `843`, `1075`), and `sidesOf(r, ctx)` is computed twice per row (`rowHTML` at 1064, `redrawCells` at 792). **Direction:** one helper, one computation. **Confidence:** confirmed by reading.

### R7-30 · lens 2 · low
**`progress.js:306-422` (`fill`)** – 117 lines mixing the entire page's markup, the section gating (`evals`, `analysed`, `p.clock.n`), the panel registry and the per-section control wiring. **Direction:** one builder per section returning its markup and registrations. **Confidence:** confirmed by reading.

### R7-31 · lens 2/3 · low
**`analyse.css:56-61`** defines `.an-pbar`, `.an-pbar i` and `@keyframes an-wait`, but they are used by `sync.css:43-47` (`players`, `search`) and `search.js:521`. Rule: shared components live in `theme.css`, not in one view's stylesheet. **Direction:** move them to `theme.css`. **Confidence:** confirmed by grep.

### R7-32 · lens 5 · nit
**`library.js:1063`** `Math.ceil(r.plies / 2)` vs `search.js:586` `Math.ceil((r.plies || 0) / 2)` – a row without `plies` renders `NaN` moves in the library. **Direction:** one helper that tolerates a missing count. **Confidence:** confirmed by reading.

### R7-33 · lens 5 · nit
**`library.js:1093`** `const perf = (v) => (v == null ? "–" : "≈" + v);` bypasses `num()`, so a four-digit performance estimate has no thousands separator (`≈2100`). **Direction:** `num(v)`. **Confidence:** confirmed by reading.

### R7-34 · lens 5 · nit
**`search.js:456-464` / `438-455`** – `fresh()` and `load()` don't close the preview when the results are replaced, so the preview can show a game no longer in the list (its head shows "?"), while Add this game still posts its id. **Direction:** close the preview when its id isn't in the new results. **Confidence:** confirmed by reading.

### R7-35 · lens 5 · nit
**No signal check after an await, UI still touched:** `library.js:726-731` (`analyseAll` retries after `ensureEngine` even if the view was left), `progress.js:297-300` (`analyseRest`), `library.js:735-743` (`cancelQueue` toast), `players.js:499-513` (`sync`/`stop` toasts), `search.js:415-421` (`stop` toast), `progress.js:293-302` (`analyseRest` toast). The other handlers all check. **Direction:** guard with the view's signal, as the rest do. **Confidence:** confirmed by reading.

---

## Cross-scope notes

- `internal/index/progress.go:643, 662` – `Mine: m.names[name]` uses the account name as spelled ("Zak"), while `matcher.names` is keyed lowercased and trimmed (`query.go:374-375`). A capitalised account name is therefore never "mine", and `progress.js:252` shows "these are X's games" for your own account. The e2e uses `lichess:zak` in lowercase, so it wouldn't catch it. (confirmed by reading; worth a Go fix and a test with a capitalised name)
- `internal/index/progress.go` – several slice fields marshal as `null` when empty (e.g. `Openings.Table`, `Openings.Months`); the UI assumes arrays in places (R7-04). The API doc says `monks`… the contract should say which are always `[]`.
- `web/views/analyse.js:35` and `home.js:13` import `players.js` too (R7-02), and `analyse.js:1444` uses an `analyse.speed.*` vocabulary beside `library.speed.*`.
- `test/e2e/progress.test.js:75` sets `names: ['Zak']` but seeds the account as `lichess:zak`; a mixed-case account would exercise the Go `Mine` bug.
- `internal/index/stats.go:56-59` (`AccuracyPoints`) and `progress.go`'s account choices share the "whose side" idea; `library.js:1026` is a third copy of it in the UI.

## Checked and fine

- **API contract:** every field `progress*.js` reads from `/api/stats/progress` exists in `internal/index`'s `Progress` structs and their JSON tags – `accounts`, `today`, `games/wins/draws/losses`, `first/last`, `coverage`, `streaks`, `ratings` (+ `series`, `peak`, `drop`, `eras`, `ago90`), `days`, `punch`, `sessions`, `openings` (+ `Node`, `Family`, `OpeningRow`, `exits`), `expect`, `scatter`, `rivals`, `upsets`, `flow`, `autopsy`, `endings`, `lengths`, `accuracy`, `heat`, `labels`, `clock`, `style`, `habits`, `brilliant`, `mates`, `milestones`, `bots`. The `Row`/`SearchResult`/`PlayerView`/`SyncState`/`SearchState` fields the library, search and players views read are all in the API table too.
- **Escaping (Rules 9, 20):** every game, player, opening, sync-name and error value in `library.js`, `search.js`, `players.js` and the progress family goes through `esc()`, `th()` or `textContent`; the one `{html}` hole (`library.js:830`) is escaped inside; `card()`'s raw lines are only fed escaped/formatted values in every caller.
- **Breakpoints (Rule 19):** only `max-width: 900px` and `max-width: 560px` in `library.css`, `sync.css`, `progress.css`.
- **Colour tokens (Rules 16, 18):** no literal colour in those three stylesheets; the scatter canvas reads its colours from token classes and is redrawn on theme changes.
- **Rule 11 in the four views:** Library (`AbortController`, `qTimer`, `syncTimer`, `timers`), Players (intervals, timeout, socket offs), Search (timers, boards/move list destroyed), Progress (`ac`, `req`, `cmpReq`, `ResizeObserver`, `IntersectionObserver`, panel controllers, card) – exceptions are R7-07 and R7-09.
- **Rule 12:** the Library's `q` field types with `replace`, picks push, and the restore of a place uses `replace`; the Progress account auto-pick uses `replace` – the typed dates are the exception (R7-06).
- **Rule 41:** every `socket.on` has its off in the cleanup, and the views re-ask on `"open"` (Library's queue, Players' list, Search's results).
- **Stale answers:** Library's `seq`/`againSeq` for refresh, reload, again and More; Players' `seq` + `heard` marks; Search's search-id checks; Progress's request aborts – all correct except R7-01, R7-08 and R7-21.
- **Progress charts (Rule 62):** drawn at the panel's real pixel width with no viewBox scaling, redrawn by the ResizeObserver, the canvas colours re-read on a theme change; no width breakpoints outside 560/900 in the chart code.
- **Progress stories (Rule 64):** the year in review is the app's `dialog()` with ← → and dots, and then-and-now is asked only when its section is scrolled to, its choice remembered in localStorage.
- **Search:** one search at a time, results fetched from the server, ticks filtered to the current results, cancellation on leaving (timers cleared, boards and move list destroyed), opening-name lookups sequence-guarded.
- **The position board:** uses `checkPosition()` and `pinned()` from `position.js`; a bad FEN is said under the field and never sent; the FEN field and the board stay in step.
