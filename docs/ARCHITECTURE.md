# Eric's Castle architecture

How Eric's Castle is put together and the rules that keep it simple. What it will become, milestone by milestone, is in [PLAN.md](PLAN.md). This file describes what exists now (M0 the skeleton, M1 the board and local play, M2 the library and import), and grows with the code.

---

## What it is, and the constraints that shape it

Eric's Castle is one program that runs on the user's own computer. It serves the app to the browser on that computer and keeps everything in a folder of plain files. It is built and shipped the way MotherGoose is.

1. **One binary, nothing to install.** Go with no cgo (`CGO_ENABLED=0`), so every target cross-compiles from any machine. The whole UI is embedded (`web/embed.go`). There is no database. Stockfish, from M3, is downloaded on first use rather than shipped.
2. **One user, on this computer.** The server listens on `127.0.0.1` only. There are no accounts. `guard` refuses requests that name another host, that come from another website, or that try to frame the app.
3. **No build step for the UI.** Plain HTML, CSS and JavaScript ES modules, served as they are on disk. There is no bundler, no framework and nothing to compile. The one library, chess.js, is vendored as a single file.
4. **A data folder people can read and edit by hand.** Settings are JSON. Games are standard `.pgn` files, one per game. Everything is safe to back up or copy.

---

## The parts

```
cmd/ericscastle/     flags, banner, browser launch, the library index's watcher, shutdown
internal/
  pgn/               PGN read and write: its own tokenizer; the chess library only for legality, SAN, FEN and position keys
  openings/          the embedded Lichess openings list (CC0) → position key → {eco, name}, and "book"
  store/             the data folder: config.json, games/<id>.pgn, trash/, play/current.json, cache/; atomic writes;
                     broken files set aside; game ids
  index/             the library in memory: one row per game, its cache, the 2 s watcher, query, sort, facets
  server/            routes, guard (Host / cross-site / framing / CSP), the JSON API, the embedded UI
web/                 the UI, embedded:
  index.html           the one page; the server writes data-theme and data-motion into it
  tokens.css           palette, light/dark (light-dark()), the board's and pieces' colours, Allo, sizes, motion,
                       layers: no styles of its own
  theme.css            shared components: the five controls, checkboxes, top bar, finder, menu, dialog, toast, tip,
                       tables, bars
  app.css              the plain views' layout (the library's title page, Guide, Settings)
  ui.js                shared helpers: esc/el, api(), motion(), toast, tips, keys, dialog, the menu, dropdown, menuButton
  state.js             the state object S, the app{} hooks, the settings' choices
  position.js          START, FEN helpers, the king in check, checkPosition() (is this a start worth playing, and why not)
  words.js             a game's values in words: sides, dates, results, time controls, clocks
  app.js               entry: start-up, router (#/view/args), settings, finder commands, app-wide keys
  finder.js            the finder (/)
  board/               the chessboard
    board.js             Board: layers, set() and the position diff, input (drag, click-click, keys, right button),
                         promotion menu, flip, arrows, marks, badge; pieceSVG()
    anim.js              parseFen, diff (stay / move / morph / capture / arrive), the spring easing, motion presets
    arrows.js            the SVG arrow layer: draw-in, reshape, fade
    pieces.svg           our own flat piece set: 12 <symbol>s, wK … bP
    board.css            board, pieces, highlights, promotion menu, label marks, move list
  analysis/
    labels.js            LABELS (glyph, word, colour, shape), labelMark()
    movelist.js          MoveList: two columns, numbers, label marks, the current move inked, one variation
  views/
    library.js           the title page, the games table, filters, paging, the row cursor
    import.js            importing for the Library: paste PGN, paste FEN, choose files, drop, the report
    analyse.js           the game viewer and the free board; exploring a variation; the Book tab; delete
    play.js              Play: the game (board, clocks, move list, controls) and the result card
    playsetup.js         Play's setup sheet
    editor.js            the board editor (no tab)
    guide.js, settings.js
    library.css          Library, import dialogs, Analyse, the guide's keys
    play.css             Play and the editor
  vendor/chess.js      chess.js 1.4.0 (BSD-2-Clause, chess.js.LICENSE): legality and SAN in the browser
  fonts/               Allo (SIL OFL 1.1)
scripts/build.sh     all 6 targets into dist/ (build.ps1 on Windows)
test/e2e/            browser tests (Playwright): run.js, one <suite>.test.js per area, fixtures/; not part of the app
```

**Dependency rules.**
- `cmd → server → index → store → pgn`, and `openings → pgn`. The server also uses `pgn` and `openings` to build the game payload. Nothing goes the other way: `pgn` imports neither, and the store never imports the index.
- Only the store touches the data folder. The index reads game files and its cache through the store (`ListGames`, `ReadGame`, `StatGame`, `ReadCache`, `WriteCache`). The server never opens a data file itself; the only files it reads directly are from the embedded `web.FS`.
- The browser code depends on the server only through HTTP. It shares no code with Go, so the API below is the contract.
- In the UI, views never import `app.js` or each other. They ask for things through the `app` object in `state.js` (`app.go`, `app.setArgs`, `app.setSettings`, `app.cycle`, `app.revealData`, `app.find`), so there are no import cycles. A view's own helper module (`import.js`, `playsetup.js`) is imported only by that view.
- Shared code sits under the views: `ui.js`, `state.js`, `position.js`, `words.js`, `board/` and `analysis/`. `board/` and `analysis/` know nothing about games, the library or the server.

---

## Rules

### Server
1. **Every route goes through `guard` first.** `loopbackHost` accepts `localhost`, `*.localhost` and loopback IPs, which stops DNS rebinding. `http.CrossOriginProtection` refuses cross-site writes. The headers forbid framing and allow only our own scripts (CSP: `script-src 'self'`, so no inline scripts).
2. **JSON bodies need `Content-Type: application/json`** (`decodeBody`), which is a second guard against cross-site requests. Unknown fields are refused. A body may be 1 MiB; only import takes up to 32 MiB (`decodeBodyLimit`). Over the limit is 413 with a sentence.
3. **Store errors wrap `ErrNotFound`, `ErrInvalid` or `ErrExists`,** with a sentence a person can read. `storeError` maps them to 404/400/409 and sends the sentence, capitalised, as `{"error": …}`, which the UI shows as it is.
4. **Every write in the data folder is atomic** (`writeAtomic`: a temporary file, fsync, rename, fsync the folder). A file that won't parse, or doesn't fit, is renamed `<name>.broken-<time>` and the defaults are used (none of its values), so start-up never fails on a bad file.
5. **Every game id is checked before the disk is touched.** `ValidID` is `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`, minus Windows device names (CON, NUL, COM1…). No dot, slash or backslash gets through. The app writes three forms: `pl-<yyyymmdd>-<6 lowercase alnum>` (played here), `im-<12 hex>` (imported) and `li-<8>` (a Lichess game). A PGN dropped into `games/` by hand with any valid name shows up too.
6. **"Nothing there" that is the usual state is not an error.** `GET /api/play/current` answers 204 when no game is in progress, so the browser logs no failed request; `api()` returns `null` for a 204.
7. **After its own writes, the server tells the index** (`Refresh(id)`, `Forget(id)`), so a change shows at once. Changes made by hand are found by the watcher within 2 s.
8. **A position to play from is held to what can really happen.** Castling rights that the king and rook don't allow, and an en passant square no pawn could have passed, are dropped when a FEN is read (`pgn.Position`), so neither side can castle a missing king or take onto an empty square. A game in progress is kept with its start in one form (`pgn.FEN`), and finishing it checks the ending: a mate or stalemate on the board is the ending, the result must fit it, and only a timed game can be lost on time.

### UI
9. **Views are HTML strings or elements.** Every value from data goes through `esc()` or `textContent`.
10. **A view is `{ title, render(root, args) }`.** `args` are the address's arguments (`#/analyse/<id>` → `[id]`); a change of arguments draws the view again. `render` may return a cleanup function, which runs when the view is left.
11. **The view's root (`#view`) outlives the view.** Every listener a view adds to `root`, `window` or `document`, every timer and every animation frame, is removed in its cleanup (an `AbortController` is the easy way). Boards and move lists are destroyed there (`b.destroy()`, `ml.destroy()`). Anything loaded asynchronously checks that its view is still on screen before it touches the DOM.
12. **A view that keeps state in the address uses `app.setArgs(args, { replace })`:** the address changes without the view being drawn again, and back and forward still draw it from the address. Typing uses `replace`; picking pushes a history entry.
13. **One look per kind of control,** documented at the top of `theme.css`: quiet `[ brackets ]`, ruled action boxes (teal `+` adds, red `−` removes), inline actions, `VALUE ⌄` dropdowns (one shared menu; `menuButton` for an action that opens it), in-place fields, and checkboxes with their words (`<label class="check">`). Something not built yet is `aria-disabled="true"` with `data-soon="<what>"`. It shows dashed, and says it isn't built yet when pressed.
14. **Every action has a key,** registered with `key()` in `ui.js` and named in its tooltip (`withKey`). `?` lists them, grouped. A key can be limited to one view, and to a state (`when`). A key for a dropdown opens it (`openDropdown`). Keys are left alone while typing in a field or picking from an open menu, but not on a checkbox, so after Space ticks one the app's keys still work.
15. **The app's own surfaces, never the browser's:** tooltips (`data-tip`), toasts, dialogs (`dialog()` / `ask()`), the dropdown menu and the finder. Dates are typed fields, not the browser's date picker.
16. **Colour is rationed and never alone.** Use the tokens only, in every stylesheet. A state also has a glyph, a shape or a word: move labels have a glyph and a shape, the side to move has an inked clock and a "TO MOVE" chip, a filter in use is bold, a check's verdict has ✓ or ×.
17. **Motion** is `data-motion` on `<html>`: `expressive` (springs), `calm` (`--spring` becomes `--ease`) or `off` (all durations become 0). The OS's reduce-motion setting forces off. JS asks `motion()` for every animation it starts; off means no Web Animations at all.
18. **Theme** is `data-theme` on `<html>`: `system`, `light` or `dark`. Every colour token is written once as `light-dark(light, dark)`, and `color-scheme` picks the side.
19. **Breakpoints:** `max-width: 900px` and `max-width: 560px`. No other widths.

### The board
20. **The board never decides chess.** The caller computes legal destinations (`dests`, with chess.js) and answers `onMove` with `set()`. A position only gets onto the board through `set()`. A move made on the board shows at once; the caller confirms it with `set()` or refuses it by returning `false`, which animates back to the last `set()`.
21. **Pieces are drawn only with `pieceSVG(code)`** (or the Board). `pieces.svg` is an external sprite, so page CSS can't reach inside it; only inherited properties do. Each symbol paints its body with the inherited `fill`, its outline with `stroke` and its inner lines with `currentColor`. `.pc-w` / `.pc-b` set those three from the `--pc-*` tokens.
22. **The board fills its host's width** (aspect-ratio 1). The host decides the size. Everything inside is in `%` or `cqw` (the board is a size container), so nothing is measured in JS except during a drag.
23. **Animations set the final style first** and animate without `fill: forwards` (only `backwards` for delays), so cancelling one always leaves the right final state. Every new `set()` starts each piece from where it is right now.
24. **An interactive board is focusable and owns its keys while focused:** the arrow keys, Enter, Space and Esc. A click focuses it without the focus ring. After a pointer move, a view that steps with ← → blurs the board so the keys are the view's again (a board reached with Tab keeps them).

### Play
25. **The game in progress is the server's.** Play saves the whole PlayState after every move and takeback (PUT, one at a time on a promise chain, so a finish never races an older save), and draws itself from what the server returns. A reload or crash resumes it; a position already over when resumed is finished again. A failed finish keeps the game in progress and offers `[ Try again ]`.
26. **Clocks** run on `performance.now()` with one animation frame loop, for timed games only. Only the side to move's clock runs, and only after the first move. Time used plus the increment is stored as the mover's clock after each move. A flag wins for the other side unless it has only its king (a draw).
27. **A position to start from is checked once, by `checkPosition(fen)` in `position.js`,** with reasons as sentences ("Black's king is in check, but it's White's move."). Play's "From FEN" and the editor both use it.

---

## API

All JSON. Errors are `{"error": "<a sentence>"}`.

| Method | Route | Purpose |
|---|---|---|
| GET | `/` | the app, with the settings written into `<html>` |
| GET | `/static/…` | the embedded UI (fonts cached for a year, everything else revalidated) |
| GET | `/api/info` | `{version, data, os, arch}` |
| GET | `/api/settings` | `{theme, motion, coords, legalDots, autoQueen}` |
| PATCH | `/api/settings` | change some settings, e.g. `{"autoQueen": true}` → the settings as they now are |
| POST | `/api/data/reveal` | open the data folder in the file manager |
| GET | `/api/library?q=&player=&colour=&result=&speed=&eco=&source=&from=&to=&sort=&offset=&limit=` | `{rows, total, facets}`. Default sort `-date`, limit 100 (max 1000). `q` matches players, opening, ECO, event and site (all words). `colour` and `result=win\|loss` are relative to `player` (ignored without one). `eco` is a prefix. Each facet counts the games that match every filter except its own; win and loss belong to the player filter, so the player facet ignores them too. Player and eco are cut to the top 50. Bad parameters give 400. |
| GET | `/api/games/{id}` | the Game (mainline, with book and opening per ply). 400 for an invalid id, 404 for a missing one, 422 if the file can't be parsed. |
| POST | `/api/games/import` | `{"pgn": "<one or many games>"}` (up to 32 MiB) → `{added: [id], duplicates: [id], errors: [{game, line, message}]}`, errors in game order. 400 if there are no games at all. Each game is saved as soon as it is read (`pgn.Each`), so a big file holds one game's plies at a time. |
| DELETE | `/api/games/{id}` | 204; the file moves to `trash/<stamp>-<id>/` |
| GET | `/api/openings?fen=` | `{eco, name, book: true}` (name and eco empty for a book position without a name of its own) or `{book: false}`. 400 if fen is missing or invalid. |
| GET | `/api/play/current` | the PlayState, or 204 when no game is in progress |
| PUT | `/api/play/current` | PlayState → the PlayState as saved (validated and normalised; 400 with a sentence) |
| DELETE | `/api/play/current` | 204 (also when there's no game) |
| POST | `/api/play/finish` | `{state, result: "1-0"\|"0-1"\|"1/2-1/2", termination}` → `{id}`; writes `games/pl-….pgn` and clears the game in progress. Finishing the same game again (same `started`, start and moves) returns the same id instead of saving it twice. termination: `checkmate`, `resignation`, `time`, `stalemate`, `repetition`, `insufficient`, `fifty` or `agreement`. |

```
Row       {id, date: "2026.12.03" | "", white, black, whiteElo, blackElo, result: "1-0" | "0-1" | "1/2-1/2" | "*",
           speed: ultrabullet | bullet | blitz | rapid | classical | correspondence | untimed, timeControl: "300+3" | "-",
           eco, opening, source: local | import | lichess, plies, termination, event, site, analysed: false, accuracy: null}
Game      {id, headers: {Tag: value}, tags: [[k, v], …] (file order), start: FEN, result, source, comment (before the
           first move), opening: {eco, name} | null (the deepest named position), row: Row,
           plies: [{ply, san, uci, fen, clock: ms | null, comment, eval: "0.32" | "#-3" | null, book, opening}]}
PlayState {white, black, opponent: "friend" (or "bot", M3), start: "" | FEN, timeControl: null | {base, inc} (ms, whole
           seconds), options: {takebacks, autoFlip}, moves: ["e2e4", …] (UCI), clocks: [ms after each move] (empty when
           untimed), takebacks, started: RFC 3339}
```

**Where values come from.**
- Speed is Lichess's estimate: base + 40 × increment, in seconds. Under 30 is ultrabullet, under 180 bullet, under 480 blitz, under 1500 rapid, otherwise classical; a base of a day or more is correspondence. `-` is correspondence for a Lichess game (by source or by Site) and untimed otherwise.
- A row's opening is the `ECO`/`Opening` tags when `Opening` is present, else the deepest named position found by the openings list, else the `ECO` tag alone. Openings are looked up by position, so transpositions are found. A position is book when it lies on any line of the list.
- Source is `local` or `lichess…` from the `EricsCastleSource` tag, else `import`. A pasted Lichess game is `import` (with an `li-` id); `lichess` is for synced games (M5).
- Ids: `im-` + the first 12 hex digits of sha256(the library's own SAN movetext + `|` + White + `|` + Black + `|` + Date), so formatting doesn't change the id and a second import is a duplicate. A Site of `https://lichess.org/<8 characters>` (not a page such as `/analysis`) gives `li-<8>`, so a later sync dedupes.
- PGN is read leniently: a BOM, CRLF or CR, `{}` and `;` comments, NAGs and `!?`, nested variations, `%` escape lines, a missing result (a tag after movetext starts the next game), loose SAN (`0-0`, `e2e4`, `Ng1-f3`, `exd6 e.p.`) and `[%clk]` / `[%eval]` commands. Variants other than standard are refused. An unreadable game is reported with its number and line and skipped; the games around it still come in. Only the mainline is replayed; variations and comments stay in the stored file.

## Data folder

```
data/
  config.json             {"theme", "motion", "coords", "legalDots", "autoQueen"}, written on the first change
  games/<id>.pgn          one game per file. Imports keep their own text (variations and comments); local games are
                          written by pgn.WriteLocal (Seven Tag Roster, UTCDate/UTCTime, TimeControl, Termination,
                          EricsCastleSource "local", SetUp/FEN, Takebacks; clocks as {[%clk 0:04:58]})
  trash/<stamp>-<id>/     deleted games (<id>.pgn), stamp yyyymmdd-hhmmss UTC; restoring them is M6
  play/current.json       the local game in progress (PlayState)
  cache/index.json        the library index: {version, entries: [{row, time, size, mtime, broken}]}; safe to delete
```

The index loads `cache/index.json` and re-reads only the files whose size or modification time changed. A file that won't parse is remembered as broken (not re-read every 2 s) and isn't listed. A hand-made file with several games shows its first. The cache is saved after changes and once more at shutdown, after the HTTP server has stopped.

---

## Testing

- `go test ./...` covers:
  - **pgn**: Lichess exports with clocks and evals, BOM/CRLF/escape lines, nested variations, NAGs, `;` comments, loose SAN, black-first starts, game boundaries without results, comments and broken tags between games, the write/parse round trip (tag order, clocks, 80 columns), import ids that ignore formatting, `Each` matching `Parse`, Lichess ids, impossible castling and en passant rights, and a table of malformed inputs, each checked for its message and line. Fixtures are in `internal/pgn/testdata/` and are reused by the index and server tests.
  - **openings**: the list loads, named positions, transpositions, book positions without a name, en passant variants of one FEN.
  - **store**: ids (including path traversal and Windows names), add, duplicate, read, list, delete to trash (also when `trash` isn't a folder), the cache, play validation, a broken play file set aside, finish (the PGN, checks on the ending, one game saved once when finished from several requests at once), settings defaults and broken config files.
  - **index**: rows, every filter, sort and paging, facets that ignore their own filter (and the player facet ignoring win/loss), query errors, the cache trusted or invalidated, files added, removed or broken by hand, Refresh/Forget, saving when the watcher stops.
  - **server**: the host check, refused cross-site writes, security headers, settings, import (multi-game, errors with game and line, duplicates), the 32 MiB limit on import only, library, the game payload, refusal of path-traversal ids, delete, openings, the play routes, finish, static files, 404s.
- Use `go test -race ./...` on a machine that supports it. The Raspberry Pi's 39-bit address space can't run the race detector.
- **Browser tests** live in `test/e2e/` (Playwright, Chromium). `cd test/e2e && npm install && npm test` builds the app, starts it on a fresh data folder in a temp directory (port 8700, or the next free one) for each group of suites, runs them one at a time and removes the folder. `node run.js play` runs one suite; `ONLY=…` narrows some suites further. Each suite is a plain script, `node <suite>.test.js <baseURL>`, that prints `ok` / `FAIL` lines and exits 1 on a failure. Screenshots go to `test/e2e/shots/` (not committed); look at them after a UI change. Import fixtures are in `test/e2e/fixtures/`.
  - **board**: imports `/static/board/board.js` into the page and checks the DOM against chess.js after a short game, long jumps both ways, fast stepping (interruption), flip, arrows, marks, the badge, mouse and keyboard moves, the promotion menu, each motion mode and the move list. `ONLY=game,jump,…` runs a subset.
  - **play**: a timed game to mate by drag and by click (clocks, increment, autosave, the result card, the game in the library), rematch, resume after reload, takebacks, draw, resign, a flag, auto-flip, From FEN, promotion, the board editor, the keys for the setup's dropdowns and the editor's castling and en passant, leaving the editor mid-drag, the Settings checkboxes.
  - **library**: paste, file and drop import with the error list, paging, every filter and sort, filters in the address, the row cursor, the game viewer (clocks, book marks, stepping against the FEN, flip, exploring a variation), Paste FEN to a free board, delete.
  - **tour** (on the library suite's server): screenshots of Analyse, Play and the library in both themes, and checks of review fixes (a capture with motion off, `x` hiding only your own arrows, 204 with no game in progress).
  - Every suite fails on any console error or failed request, and takes screenshots in both themes and at 390 px.
- After UI changes, also open every view in both themes, try the finder (`/`), the keys list (`?`), `T` and `M`, and a narrow window (390 px).
