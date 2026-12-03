# Eric's Castle architecture

How Eric's Castle is put together and the rules that keep it simple. What it will become, milestone by milestone, is in [PLAN.md](PLAN.md). This file describes what exists now (M0 the skeleton, M1 the board and local play, M2 the library and import, M3 the engine), and grows with the code.

---

## What it is, and the constraints that shape it

Eric's Castle is one program that runs on the user's own computer. It serves the app to the browser on that computer and keeps everything in a folder of plain files. It is built and shipped the way MotherGoose is.

1. **One binary, nothing to install.** Go with no cgo (`CGO_ENABLED=0`), so every target cross-compiles from any machine. The whole UI is embedded (`web/embed.go`). There is no database. Stockfish isn't shipped: the app downloads the pinned official release the first time it's needed, checks its SHA-256 and keeps it in the data folder.
2. **One user, on this computer.** The server listens on `127.0.0.1` only. There are no accounts. `guard` refuses requests that name another host, that come from another website, or that try to frame the app.
3. **No build step for the UI.** Plain HTML, CSS and JavaScript ES modules, served as they are on disk. There is no bundler, no framework and nothing to compile. The one library, chess.js, is vendored as a single file.
4. **A data folder people can read and edit by hand.** Settings are JSON. Games are standard `.pgn` files, one per game. Everything is safe to back up or copy.

---

## The parts

```
cmd/ericscastle/     flags, banner, browser launch, the library index's watcher, the engine manager, shutdown
internal/
  msg/               the sentences a person reads: a key and the English (msg.New), said in a language by the server
  pgn/               PGN read and write: its own tokenizer; the chess library only for legality, SAN, FEN and position keys
  openings/          the embedded Lichess openings list (CC0) → position key → {eco, name}, and "book"
  store/             the data folder: config.json, games/<id>.pgn, trash/, play/current.json, cache/; atomic writes;
                     broken files set aside; game ids. It names engine/ (EngineDir) but never opens it
  index/             the library in memory: one row per game (engines found and named once), its cache, the 2 s
                     watcher, query, sort, facets, your games (Query.Names), the Player and Opening suggestions
  lichess/           lichess.org: so far, a Lichess API game's rated, ending and tournament as the library's own tags
                     (Tags), for the sync (M5) to add to the PGN it saves (pgn.WithTags)
  chesscom/          Chess.com's public API: the client (monthly archives, one request at a time, 429 waited out, a
                     User-Agent naming the app and nothing personal) and a game as the library's PGN and tags
  engine/            Stockfish, knowing UCI only (nothing about games or PGN):
    engine.go          the API and the Manager: status, the live and work processes, Analyse / Hint / Search,
                       your own engine, threads and hash, idle stop, Close
    uci.go             one engine process: start and the uci/uciok handshake, options, isready, position/go, the info
                       parser, stop → bestmove, quit/kill
    install.go         download (progress, stall timeout) → SHA-256 → extract (tar.gz / zip) → check → stockfish-19/
    conf.go            engine.json, its atomic write, the broken-file rule, leftovers of an interrupted install
    manifest.go        the pinned sf_19 release: one asset and its SHA-256 per OS/architecture
    proc_windows.go    no console window (CREATE_NO_WINDOW); proc_other.go the rest
    enginetest/        the fake UCI engine for tests: the test binary runs itself as the engine
  server/            routes, guard (Host / cross-site / framing / CSP), the JSON API, the embedded UI;
                     engine.go (the engine's routes, the bot's move, hints), ws.go (the /ws hub)
web/                 the UI, embedded:
  index.html           the one page; the server writes data-theme, data-motion and lang into it
  i18n/                every word the UI shows, one folder per language (docs/TRANSLATING.md):
    i18n.js              t(), th(), num(), LANG: loads the language in <html lang> (top-level await), English under it
    en/, de/             app, board, library, analyse, play (the browser's) and server (the server's sentences;
                         en/server.js is made from the code by TestServerCatalog -update)
  tokens.css           palette, light/dark (light-dark()), the board's and pieces' colours, Allo, sizes, motion,
                       layers: no styles of its own
  theme.css            shared components: the five controls, checkboxes, top bar (its middle is the view's: #top-mid), menu, dialog, toast, tip,
                       tables, bars, the engine's install dialog
  app.css              the plain views' layout (the library's title page, Guide, Settings with its engine section)
  ui.js                shared helpers: esc/el, api(), motion(), toast, tips, keys, dialog, the menu, dropdown, menuButton
  state.js             the state object S, the app{} hooks, the settings' choices
  socket.js            the one WebSocket: socket.on(type, fn) → off, socket.send(msg) → bool; lazy; reconnects by itself
  engine.js            the engine for the views: engine.status, onEngine(fn) → off, ensureEngine(why) and the install
                       dialog
  position.js          START, FEN helpers, the king in check, checkPosition() (is this a start worth playing, and why not)
  words.js             a game's values in words: sides, dates (in the language's own form), results, time controls,
                       clocks
  app.js               entry: start-up, router (#/view/args), settings, app-wide keys
  board/               the chessboard
    board.js             Board: layers, set() and the position diff, input (drag, click-click, keys, right button),
                         promotion menu, flip, arrows, marks, badge; pieceSVG()
    anim.js              parseFen, diff (stay / move / morph / capture / arrive), the spring easing, motion presets
    arrows.js            the SVG arrow layer: piece outlines swept on, waves, graded opacity, gradient grow and shrink
    pieces.svg           our own flat piece set: 12 <symbol>s, wK … bP
    board.css            board, pieces, highlights, promotion menu, label marks, move list, eval bar
  analysis/
    labels.js            LABELS (glyph, word, colour, shape), labelMark()
    movelist.js          MoveList: two columns, numbers, label marks, the current move inked, one variation
    evalbar.js           EvalBar: White's chances as paper over ink beside the board, the number at the leading edge
    enginepanel.js       EnginePanel: the Engine tab's state line and top lines (score, SAN with move numbers); a
                         click on a move asks the view to preview it
  views/
    library.js           the title page, the games table (your games tinted), the tabs (all, yours, others'), the
                         filters in column order, the search in the top bar, paging, the row cursor
    import.js            importing for the Library: paste PGN, paste FEN, choose files, drop, the report
    analyse.js           the game viewer and the free board; exploring a variation; the live engine (toggle, eval
                         bar, lines, arrows, previewing a line); the Engine | Book tabs; delete
    play.js              Play: a game against a friend or the bot (its moves, hints, takebacks to your move), clocks,
                         the result card
    playsetup.js         Play's setup sheet: opponent, the bot's strength and your colour, names, time, start, options
    editor.js            the board editor (no tab)
    guide.js
    settings.js          appearance, board, data folder, the engine (state, threads, hash, your own engine, licence)
    library.css          Library, import dialogs, Analyse (with its Engine tab), the guide's keys
    play.css             Play (with the strength slider) and the editor
  vendor/chess.js      chess.js 1.4.0 (BSD-2-Clause, chess.js.LICENSE): legality and SAN in the browser
  fonts/               Allo (SIL OFL 1.1)
scripts/build.sh     all 6 targets into dist/ (build.ps1 on Windows)
test/e2e/            browser tests (Playwright): run.js, one <suite>.test.js per area, fixtures/; not part of the app
```

**Dependency rules.**
- `cmd → server → {index, engine} → store → pgn`, and `openings → pgn`. The server also uses `pgn` and `openings` to build the game payload and to check positions for the engine. Nothing goes the other way: `pgn` imports neither, the store never imports the index or the engine, and `engine` imports no internal package but `msg` (`enginetest` imports only the chess library, and never `engine`). `msg` (the sentences a person reads, with their English) imports nothing of ours, so every package may use it, `pgn` and `engine` included; only the server knows the user's language (`web.Words`), and no package below it imports `web` or `server`. The store doesn't ask the engine anything: the server hands it the engine's name when a bot game is finished (`FinishPlayBy`).
- Only the store and the engine touch the data folder. The engine owns `engine/` and nothing else (cmd passes it `store.EngineDir()`, which only names the folder). The index reads game files and its cache through the store (`ListGames`, `ReadGame`, `StatGame`, `ReadCache`, `WriteCache`). The server never opens a data file itself; the only files it reads directly are from the embedded `web.FS`.
- One Go dependency besides the chess library: `github.com/coder/websocket` for `/ws`.
- The browser code depends on the server only through HTTP and the one WebSocket. It shares no code with Go, so the API below is the contract.
- In the UI, views never import `app.js` or each other. They ask for things through the `app` object in `state.js` (`app.go`, `app.setArgs`, `app.setSettings`, `app.cycle`, `app.revealData`, `app.find`), so there are no import cycles. A view's own helper module (`import.js`, `playsetup.js`) is imported only by that view.
- Shared code sits under the views: `ui.js`, `state.js`, `socket.js`, `engine.js`, `position.js`, `words.js`, `board/` and `analysis/`. `socket.js` imports nothing; `engine.js` imports `ui.js` and `socket.js`. `board/` and `analysis/` know nothing about games, the library, the server or the socket: EvalBar and EnginePanel take plain data (scores, live.info-shaped snapshots) and call back, and only the views talk to `socket.js` and `engine.js`.

---

## Rules

### Server
1. **Every route goes through `guard` first.** `loopbackHost` accepts `localhost`, `*.localhost` and loopback IPs, which stops DNS rebinding; names given with `--allow-host` (`Server.AllowHosts`, matched exactly, port ignored) are accepted too, for a proxy on this computer such as Tailscale serve. The server still listens on 127.0.0.1 only. `http.CrossOriginProtection` refuses cross-site writes. The headers forbid framing and allow only our own scripts (CSP: `script-src 'self'`, so no inline scripts). `/ws` is a GET, so it relies on the Host check and on coder/websocket's own check that the Origin is this host (403 otherwise).
2. **JSON bodies need `Content-Type: application/json`** (`decodeBody`), which is a second guard against cross-site requests. Unknown fields are refused. A body may be 1 MiB; only import takes up to 32 MiB (`decodeBodyLimit`). Over the limit is 413 with a sentence. This matters most for `POST /api/engine/custom`, which starts a program the user names: only the app's own page can reach it (loopback Host, same origin, a JSON body no plain form can send), and the server tests check each refusal.
3. **Store errors wrap `ErrNotFound`, `ErrInvalid` or `ErrExists`,** with a sentence a person can read (a `msg`). `storeError` maps them to 404/400/409 and sends the sentence, capitalised, as `{"error": …}`, which the UI shows as it is. Every sentence the server sends (JSON errors, the import report's messages, the engine's `Status.error`, the WebSocket's, the status pages) is a `msg` said in the user's language as it goes out (`s.say`, `s.fail`, `s.statusPage`; docs/TRANSLATING.md). The engine keeps its error as `Status.Err` (an error, not sent) beside the English `Status.Error`, and `statusJSON` says it in the language of the moment it's sent.
4. **Every write in the data folder is atomic** (`writeAtomic`: a temporary file, fsync, rename, fsync the folder). A file that won't parse, or doesn't fit, is renamed `<name>.broken-<time>` and the defaults are used (none of its values), so start-up never fails on a bad file.
5. **Every game id is checked before the disk is touched.** `ValidID` is `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`, minus Windows device names (CON, NUL, COM1…). No dot, slash or backslash gets through. The app writes four forms: `pl-<yyyymmdd>-<6 lowercase alnum>` (played here), `im-<12 hex>` (imported), `li-<8>` (a Lichess game) and `cc-live-<n>` / `cc-daily-<n>` (a Chess.com game). A PGN dropped into `games/` by hand with any valid name shows up too.
6. **"Nothing there" that is the usual state is not an error.** `GET /api/play/current` answers 204 when no game is in progress, so the browser logs no failed request; `api()` returns `null` for a 204.
7. **After its own writes, the server tells the index** (`Refresh(id)`, `Forget(id)`), so a change shows at once. Changes made by hand are found by the watcher within 2 s.
8. **A position to play from is held to what can really happen.** Castling rights that the king and rook don't allow, and an en passant square no pawn could have passed, are dropped when a FEN is read (`pgn.Position`), so neither side can castle a missing king or take onto an empty square. A game in progress is kept with its start in one form (`pgn.FEN`), and finishing it checks the ending: a mate or stalemate on the board is the ending, the result must fit it, and only a timed game can be lost on time.

### UI
9. **Views are HTML strings or elements.** Every value from data goes through `esc()` or `textContent`.
10. **A view is `{ title, render(root, args) }`.** `args` are the address's arguments (`#/analyse/<id>` → `[id]`); a change of arguments draws the view again. `render` may return a cleanup function, which runs when the view is left.
11. **The view's root (`#view`) outlives the view.** Every listener a view adds to `root`, `window` or `document`, every timer and every animation frame, is removed in its cleanup (an `AbortController` is the easy way). Boards and move lists are destroyed there (`b.destroy()`, `ml.destroy()`). Anything loaded asynchronously checks that its view is still on screen before it touches the DOM.
12. **A view that keeps state in the address uses `app.setArgs(args, { replace })`:** the address changes without the view being drawn again, and back and forward still draw it from the address. Typing uses `replace`; picking pushes a history entry.
13. **One look per kind of control,** documented at the top of `theme.css`: quiet `[ brackets ]`, ruled action boxes (teal `+` adds, red `−` removes), inline actions, `VALUE ⌄` dropdowns (one shared menu; `menuButton` for an action that opens it), in-place fields, and checkboxes with their words (`<label class="check">`). Something not built yet is `aria-disabled="true"` with `data-soon="<what>"`. It shows dashed, and says it isn't built yet when pressed.
14. **Every action has a key,** registered with `key()` in `ui.js` and named in its tooltip (`withKey`). `?` lists them, grouped. A key can be limited to one view, and to a state (`when`). A key for a dropdown opens it (`openDropdown`). Keys are left alone while typing in a field or picking from an open menu, but not on a checkbox or a slider, so after Space ticks one (or the arrows move the bot's strength) the app's keys still work. `openDropdown` brings a dropdown out of view into view at once, without the page's smooth scroll (a scroll closes the menu), and opens it on the next frame.
15. **The app's own surfaces, never the browser's:** tooltips (`data-tip`), toasts, dialogs (`dialog()` / `ask()`), the dropdown menu (also under a field that suggests as you type: `combobox()`). Dates are typed fields, not the browser's date picker.
16. **Colour is rationed and never alone.** Use the tokens only, in every stylesheet. A state also has a glyph, a shape or a word: move labels have a glyph and a shape, the side to move has an inked clock and a "TO MOVE" chip, a filter in use is bold, a check's verdict has ✓ or ×, your side of a game in the library is bold and an engine says Bot.
17. **Motion** is `data-motion` on `<html>`: `expressive` (springs), `calm` (`--spring` becomes `--ease`) or `off` (all durations become 0). The OS's reduce-motion setting forces off. JS asks `motion()` for every animation it starts; off means no Web Animations at all.
18. **Theme** is `data-theme` on `<html>`: `system`, `light` or `dark`. Every colour token is written once as `light-dark(light, dark)`, and `color-scheme` picks the side.
19. **Breakpoints:** `max-width: 900px` and `max-width: 560px`. No other widths.
20. **Every word comes from `i18n/`** (docs/TRANSLATING.md): `t(key, args)` for text, `th(key, args)` in HTML
    templates (the catalog's tags stay, values are escaped). A sentence is one key with `{holes}`, never joined from
    translated pieces. The language is `<html lang>`, written by the server from the settings; a change reloads the
    page, so modules may look words up as they load. A word another language lacks is said in English. Keys, PGN,
    SAN, scores, opening names and the app's name aren't translated. `go test ./web` holds every language to
    English's keys, holes and tags, and every key the code names to the catalog.

### The board
21. **The board never decides chess.** The caller computes legal destinations (`dests`, with chess.js) and answers `onMove` with `set()`. A position only gets onto the board through `set()`. A move made on the board shows at once; the caller confirms it with `set()` or refuses it by returning `false`, which animates back to the last `set()`.
22. **Pieces are drawn only with `pieceSVG(code)`** (or the Board). `pieces.svg` is an external sprite, so page CSS can't reach inside it; only inherited properties do. Each symbol paints its body with the inherited `fill`, its outline with `stroke` and its inner lines with `currentColor`. `.pc-w` / `.pc-b` set those three from the `--pc-*` tokens.
23. **The board fills its host's width** (aspect-ratio 1). The host decides the size. Everything inside is in `%` or `cqw` (the board is a size container), so nothing is measured in JS except during a drag.
24. **Animations set the final style first** and animate without `fill: forwards` (only `backwards` for delays), so cancelling one always leaves the right final state. Every new `set()` starts each piece from where it is right now.
25. **An interactive board is focusable and owns its keys while focused:** the arrow keys, Enter, Space and Esc. A click focuses it without the focus ring. After a pointer move, a view that steps with ← → blurs the board so the keys are the view's again (a board reached with Tab keeps them).

### Play
26. **The game in progress is the server's.** Play saves the whole PlayState after every move and takeback (PUT, one at a time on a promise chain, so a finish never races an older save), and draws itself from what the server returns. A reload or crash resumes it; a position already over when resumed is finished again. A failed finish keeps the game in progress and offers `[ Try again ]`.
27. **Clocks** run on `performance.now()` with one animation frame loop, for timed games only. Only the side to move's clock runs, and only after the first move. Time used plus the increment is stored as the mover's clock after each move. A flag wins for the other side unless it has only its king (a draw).
28. **A position to start from is checked once, by `checkPosition(fen)` in `position.js`,** with reasons as sentences ("Black's king is in check, but it's White's move."). Play's "From FEN" and the editor both use it.
29. **Against the bot, its move goes through the same path as yours** (`played(m)`): the clocks, the move list, the save on the promise chain, then the ending. It is asked after your move, and whenever a game is drawn on its move (a resume, a rematch, a takeback, a failed resignation). Its clock runs while it thinks. Its move shows no sooner than 600–1200 ms after the request (with clocks, never longer than a 50th of its time left, which is what the server lets it think when it's short of time). Every bot and hint request has an `AbortController`, aborted by a takeback, a resignation or finish, a flag, leaving the view and a new game; an answer is used only if its request is still the current one. A 409 opens `ensureEngine` and asks again once; any other failure says why in the status line with `[ Retry ]` (`b`), so a game is never stuck.
30. **Only your pieces move against the bot, and only on your move.** The board faces your side and auto-flip is off. A takeback (`u`) goes back to your move: your move and the bot's reply, or only yours while it thinks, counted as one takeback. The bot declines draw offers (draws on the board still end the game), and resigning is always yours, whoever's move it is. Rematch keeps the bot and its Elo and swaps the colours. The bot's name in the game and the PGN is `Stockfish (<elo>)`.
31. **Hints** (`h`, when the game allows them, on your move, once per position): the engine's move as a wavy blue arrow on the live position only (gone while looking back, after the next move and after a takeback), "HINT Nf3" in the status line, and `hints` + 1 saved with the state.

### Engine
32. **Two processes, one holder each.** The Manager keeps a *live* process (Analyse's panel and hints, at full strength) and a *work* process (the bot; game analysis in M4). Each sits in a slot with a one-place semaphore, and whoever holds it owns the process, so there is no lock around the protocol. Processes start on first use, quit after 5 minutes unused, and restart after a crash: that call says "The engine stopped unexpectedly." and the state stays ready. An engine that won't start at all (no file, not executable, no `uciok` within 10 s) makes the state broken, with a sentence; a later good start clears it.
33. **Every `go` is answered by `bestmove` before anything else is sent.** Cancelling sends `stop` and still reads up to `bestmove`; the process is killed if it hasn't come in 5 s. Changed options and `ucinewgame` are followed by `isready`/`readyok`. Options are sent only when their value changes and only if the engine declares them, and spin values are clamped to the declared range. A reader goroutine hands lines over a channel and drains the output once nobody listens, so it never blocks.
34. **Nothing reaches the engine unchecked.** The engine package lets through only a FEN's characters and UCI moves, so no newline can add a command. Before that, the server checks every position with `pgn.CheckFEN` and `pgn.Replay` and sends `pgn.FEN(pos)` (impossible castling and en passant rights dropped), so Stockfish never gets a position it might crash on; a finished one is 400 "The game is already over.". The answer is checked too: a bestmove that isn't legal is 500 with a sentence, never a move in a game.
35. **Scores reach the browser from White's point of view.** The engine package keeps UCI's (the side to move's); the server flips them when Black is to move. SAN is made by the server with `pgn`, for the bot's move, hints and live lines (a line stops at the first move that doesn't parse).
36. **One live engine, shared by every window.** The newest `live.start` from any window, or a hint, takes it. The window that had it gets `live.stopped` "replaced", keeps its last lines faint with `[ Use it here ]` (`r`), and never takes the engine back by itself. A hint can't be replaced: a later analysis waits for it. An analysis stopped before it began (a window's older `live.start`, overtaken by its newer one) replaces nothing. A window's analysis stops when it sends `live.stop`, turns the engine off, leaves Analyse, is hidden (it resumes when visible again) or closes its socket, so a forgotten tab doesn't keep a core busy.
37. **Resources.** Threads T (0 = all cores but one) are split: live max(1, T/3), work max(1, T − live). The work hash is H MB (default 256), the live hash max(16, H/4). A change in Settings applies before each process's next search, without a restart.
38. **The bot** plays on the work process with `UCI_LimitStrength` and `UCI_Elo` (1320–3190; at 3190 Stockfish is still limited and can miss a mate). Its thinking time is sent as `movetime` only, because UCI's movetime overrides wtime/btime: untimed, 1 s at 1320 rising to 2 s at 3190; with clocks, a 50th of its time left plus ¾ of its increment, at most a quarter of what's left and at most three times its untimed time (3–6 s), so a long time control doesn't make a weak bot slow. Its first move of a game (with no moves, or one, before it) begins with `ucinewgame`. The search stops when the page aborts the request, and 30 s without an answer is 504. **A hint** is the live process at full strength for 1.5 s: its move and the line after it, up to six moves.
39. **Install** runs in the background and reports through `OnStatus` (at most 4 times a second, and on every change of stage: download → verify → extract → check). The download has no overall timeout but fails after 60 s without data. The SHA-256 must match the manifest. An archive with any `..` or absolute entry name is refused whole; only regular files are extracted, and only the executable (the largest `stockfish/stockfish-*` that isn't a document) and `Copying.txt` (the GPL) are kept. On macOS, a program that won't start gets an ad-hoc `codesign` and one more try. The old `stockfish-19/` is replaced only after the new one passes the check, with both processes stopped (Windows can't replace a running program). A failed re-download keeps the working engine: `error` is set while the state stays ready. `ERICSCASTLE_DOWNLOAD_BASE` points downloads elsewhere (development and tests; no test downloads from GitHub).
40. **Shutdown order** (cmd): Ctrl+C → `srv.Close()` (every socket gets close 1001 "going away" and its analysis stops; at most 3 s) → `httpSrv.Shutdown` (3 s) → the index saves → `eng.Close()` (cancels searches and a download, sends `quit`, kills after 1 s).

### The engine in the UI
41. **The socket is lazy, and only live analysis needs it.** Nothing connects until a view uses `socket.js` or `engine.js`, so pages without the engine open no socket. It reconnects by itself (0.5 s doubling to 5 s, and at once when the window is visible again or back online) and logs nothing on a normal disconnect. Every `socket.on` and `onEngine` returns its off function, which the view calls in its cleanup (rule 11). A view sends `live.start` again on the socket's "open", since a reconnect loses the server's per-window state. Everything else works over HTTP; without the socket, the install dialog asks `/api/engine` every second.
42. **The engine is installed only through `ensureEngine(why)`,** the one install dialog: Analyse's toggle and `i`, choosing the bot, a bot move or hint answered 409, and Settings' Download. It resolves true once the engine is ready and false if closed first; Cancel closes it and the download carries on (Settings shows how far it's got).
43. **Analyse's live engine follows the cursor.** It is off the first time and remembered per browser (localStorage). It asks once the cursor has rested 120 ms, so stepping fast asks once, and uses a snapshot only when its `fen` is the one sent for the position on screen. A finished position is never sent: the panel says the result and the bar shows it. The engine's arrows go on the board's program layer: each line's first move as a wavy green arrow, more transparent the more win chance it gives up (the user's arrows are the straight ones); `x` hides only the user's. Previewing a line (click a move, or `l`) shows it on the board without moving the cursor; ← → walk it, Esc or any cursor move comes back, and a move made from a preview explores from there.

---

## API

All JSON. Errors are `{"error": "<a sentence>"}`.

| Method | Route | Purpose |
|---|---|---|
| GET | `/` | the app, with the settings written into `<html>` |
| GET | `/static/…` | the embedded UI (fonts cached for a year, everything else revalidated) |
| GET | `/api/info` | `{version, data, os, arch, languages: [{code, name}]}`: languages are web/i18n's folders, each named in itself, by name |
| GET | `/api/settings` | `{theme, motion, lang, coords, legalDots, autoQueen, engineThreads, engineHash, names}`; a `lang` with no folder in web/i18n shows as `en` |
| PATCH | `/api/settings` | change some settings, e.g. `{"autoQueen": true}` → the settings as they now are. `engineThreads` is 0 (automatic) or 1 to the number of cores, `engineHash` 16 to 2048 (MB); changing either tells the engine, and every window gets the new status. `lang` must be a folder of web/i18n (400 otherwise). `names` (the names you play under) is trimmed, with blanks and repeats (any case) dropped: at most 20, each up to 100 characters. |
| POST | `/api/data/reveal` | open the data folder in the file manager |
| GET | `/api/library?q=&owner=&player=&colour=&result=&opening=&speed=&eco=&source=&from=&to=&sort=&offset=&limit=` | `{rows, total, facets}`. Default sort `-date`, limit 100 (max 1000); `sort` is one of date, white, whiteElo, black, blackElo, result, opening, speed, plies (unknown ratings last either way). `q` matches players, opening, ECO, event and site (all words). `owner` is `mine` or `others`: a game is yours (`row.mine`) when it was played here or one of the settings' `names` plays a side no engine plays. `colour` and `result=win\|loss` are relative to `player` (an exact name, any case; ignored without one). `opening` is an ECO prefix (`B9`) or words in the opening's name; `eco` is a prefix. Each facet (player, result, speed, eco, source, owner) counts the games that match every filter except its own; win and loss belong to the player filter, so the player facet ignores them too. Player and eco are cut to the top 50. Bad parameters give 400. |
| GET | `/api/library/suggest?field=player\|opening&q=` | up to 12 `[{value, count, bot?, mine?, family?}]`, those starting with q first, then the most games. Players contain q (yours and engines marked). Openings match every word of q: the families (the name before its ":") first, then the variations; with no q, the families alone. 400 for another field. |
| GET | `/api/games/{id}` | the Game (mainline, with book and opening per ply). 400 for an invalid id, 404 for a missing one, 422 if the file can't be parsed. |
| POST | `/api/games/import` | `{"pgn": "<one or many games>"}` (up to 32 MiB) → `{added: [id], duplicates: [id], errors: [{game, line, message}]}`, errors in game order. 400 if there are no games at all. Each game is saved as soon as it is read (`pgn.Each`), so a big file holds one game's plies at a time. |
| DELETE | `/api/games/{id}` | 204; the file moves to `trash/<stamp>-<id>/` |
| GET | `/api/openings?fen=` | `{eco, name, book: true}` (name and eco empty for a book position without a name of its own) or `{book: false}`. 400 if fen is missing or invalid. |
| GET | `/api/play/current` | the PlayState, or 204 when no game is in progress |
| PUT | `/api/play/current` | PlayState → the PlayState as saved (validated and normalised; 400 with a sentence) |
| DELETE | `/api/play/current` | 204 (also when there's no game) |
| POST | `/api/play/finish` | `{state, result: "1-0"\|"0-1"\|"1/2-1/2", termination}` → `{id}`; writes `games/pl-….pgn` and clears the game in progress. Finishing the same game again (same `started`, start and moves) returns the same id instead of saving it twice. termination: `checkmate`, `resignation`, `time`, `stalemate`, `repetition`, `insufficient`, `fifty` or `agreement`. A bot game also gets the bot side's `WhiteElo`/`BlackElo`, `[Bot "Stockfish 19, Elo 1800"]` (the engine's own name) and `[Hints "n"]` when n > 0. |
| POST | `/api/play/bot-move` | `{start: "" \| FEN, moves: [uci], elo: 1320..3190, wtime, btime, winc, binc}` (ms; all 0 or absent when untimed) → `{uci, san}`, from the work process (rule 38). 400 with a sentence for an illegal move ("Move 2 (e2e5) isn't legal in that position."), a bad start, a finished game, an Elo out of range or negative clocks; 409 when the engine can't be used (missing, installing or broken; the UI then offers it); 503 when the page stopped waiting; 504 after 30 s without an answer. |
| POST | `/api/play/hint` | `{start, moves}` → `{uci, san, pv: [san…]}` (pv starts with the move, up to 6), from the live process at full strength for 1.5 s; it takes the live engine from any analysis. Same 400/409 as bot-move. |
| GET | `/api/engine` | the engine's Status (below) |
| POST | `/api/engine/install` | start the download (the body is ignored) → 202 Status (installing). 409 "The engine is being installed." if it already is; 400 with a sentence when this computer has no download. Progress comes over `/ws` (and GET). |
| POST | `/api/engine/custom` | `{"path": "/full/path"}` → 200 Status (ready, custom), after starting the program once to see that it speaks UCI. 400 with a sentence: empty, not a full path, no such file, a folder, not executable, not a UCI engine. Quotes around the path (Windows' "Copy as path") are taken off. 409 while installing. Same-origin JSON only (rule 2). |
| DELETE | `/api/engine/custom` | → 200 Status: back to the downloaded engine, or missing if there is none |
| GET | `/ws` | the WebSocket (below) |

```
Row       {id, date: "2026.12.03" | "", white, black, whiteElo, blackElo, result: "1-0" | "0-1" | "1/2-1/2" | "*",
           speed: ultrabullet | bullet | blitz | rapid | classical | correspondence | untimed, timeControl: "300+3" | "-",
           eco, opening, source: local | import | lichess | chesscom, plies, termination, event, site, analysed: false, accuracy: null,
           whiteBot, blackBot (an engine plays it, named once: "Stockfish", "Lichess AI", or a Lichess BOT account's
           own name), whiteLevel, blackLevel (a bot's level instead of an Elo, Lichess AI), mine (set per query),
           rated: true | false | null, variant: standard | fromPosition | … | "", ending: checkmate | resignation | time
           | stalemate | repetition | insufficient | fifty | agreement | draw | abandoned | aborted | noStart | cheat
           | variantEnd | timeVsInsufficient | "", tournament (these four: played here or synced only)}
Game      {id, headers: {Tag: value}, tags: [[k, v], …] (file order), start: FEN, result, source, comment (before the
           first move), opening: {eco, name} | null (the deepest named position), row: Row,
           plies: [{ply, san, uci, fen, clock: ms | null, comment, eval: "0.32" | "#-3" | null, book, opening}]}
PlayState {white, black, opponent: "friend" | "bot", bot: null | {elo: 1320..3190, side: "white" | "black"} (set exactly
           when opponent is "bot"), start: "" | FEN, timeControl: null | {base, inc} (ms, whole seconds),
           options: {takebacks, autoFlip, hints}, moves: ["e2e4", …] (UCI), clocks: [ms after each move] (empty when
           untimed), takebacks, hints (used; a negative number is saved as 0), started: RFC 3339}
Status    {state: "missing" | "installing" | "ready" | "broken", name?, path?, custom, asset?: {name, sha256, size},
           progress?: {stage: "download" | "verify" | "extract" | "check", done, total}, error?, threads, hashMB, cores,
           licence, source, supported, version: "Stockfish 19"}
```

Status: `name` is what the engine calls itself (`id name`), `path` is absolute, `threads` and `hashMB` are the totals in use (after resolving 0), `supported` says whether the release has a download for this computer, and `version` is the release the app downloads, so the UI can name it before there is an engine to ask. `error` is why the engine is broken, or why the last install failed; it can be set while the state is ready (a failed re-download keeps the working engine).

**The WebSocket, `/ws`.** JSON text messages, the type in `t`.

| Direction | Message | |
|---|---|---|
| → server | `{t:"live.start", fen, multipv}` | start or replace this window's live analysis; multipv 1..5 (0 or absent → 3, more → 5) |
| → server | `{t:"live.stop"}` | stop it (no reply) |
| → client | `{t:"hello", engine: Status}` | on connect |
| → client | `{t:"engine", engine: Status}` | whenever the status changes (install progress at most 4 a second; custom engine, reset, threads and hash); a window that's behind gets only the newest |
| → client | `{t:"live.info", fen, depth, seldepth, nodes, nps, lines: [{multipv, depth, uci: […], san: […], cp?, mate?}]}` | `fen` exactly as sent; scores from White's point of view; `uci` cut to the moves that have SAN. At most 10 a second per window, always the newest snapshot (SAN is made only for the one sent). The first snapshots may have fewer lines than multipv. |
| → client | `{t:"live.stopped", fen, reason, error}` | `"replaced"` ("Another window is using the engine.": another window's live.start or a hint took it), `"missing"` (not installed, or installing), `"error"` (a position that can't be analysed, or the engine failed); never for the window's own live.stop, newer live.start or close; no live.info for that position follows it |

Anything else a client sends (bad JSON, other types) is ignored and the socket stays open. Each connection has one writer goroutine that sends, in order, queued messages (hello, live.stopped), then the newest status, then the newest snapshot when the throttle allows, so a slow window holds at most one of each. On shutdown every socket is closed with 1001.

**Where values come from.**
- Speed is Lichess's estimate: base + 40 × increment, in seconds. Under 30 is ultrabullet, under 180 bullet, under 480 blitz, under 1500 rapid, otherwise classical; a base of a day or more is correspondence. `-` is correspondence for a Lichess game (by source or by Site) and untimed otherwise.
- A row's opening is the `ECO`/`Opening` tags when `Opening` is present, else the deepest named position found by the openings list, else the `ECO` tag alone. Openings are looked up by position, so transpositions are found. A position is book when it lies on any line of the list.
- Source is `local`, `lichess…` or `chesscom…` from the `EricsCastleSource` tag, else `import`. A pasted Lichess or Chess.com game is `import` (with an `li-` or `cc-` id); `lichess` and `chesscom` are for synced games (M5).
- Rated, variant, ending and tournament are read for `local`, `lichess` and `chesscom` games only; an import leaves them blank (null and ""), whatever its file says. Variant is the `Variant` tag as Lichess's API names it (`standard`, `fromPosition`…; a game played here before the tag: from its start). Ending is `EricsCastleEnding`, one of `index.Endings` (a game played here before the tag: `checkmate` from a final `#`, `time` from Termination "Time forfeit"). Rated (`EricsCastleRated`) and the tournament (`EricsCastleTournament`) come from the Lichess or Chess.com API, via `lichess.Tags` or `chesscom.Tags`: the arena's or tournament's name, a team match's name or page, or the tournament's address. A game played here is in the tournament "Eric's Castle" (`index.AppName`), shown as "This app".
- Ids: `im-` + the first 12 hex digits of sha256(the library's own SAN movetext + `|` + White + `|` + Black + `|` + Date), so formatting doesn't change the id and a second import is a duplicate. A Site of `https://lichess.org/<8 characters>` (not a page such as `/analysis`) gives `li-<8>`, so a later sync dedupes.
- PGN is read leniently: a BOM, CRLF or CR, `{}` and `;` comments, NAGs and `!?`, nested variations, `%` escape lines, a missing result (a tag after movetext starts the next game), loose SAN (`0-0`, `e2e4`, `Ng1-f3`, `exd6 e.p.`) and `[%clk]` / `[%eval]` commands. Variants other than standard are refused. An unreadable game is reported with its number and line and skipped; the games around it still come in. Only the mainline is replayed; variations and comments stay in the stored file.

## Data folder

```
data/
  config.json             {"theme", "motion", "lang", "coords", "legalDots", "autoQueen", "engineThreads", "engineHash", "names"},
                          written on the first change; engine values out of range by hand (or threads from a computer
                          with more cores) fall back to the defaults
  games/<id>.pgn          one game per file. Imports keep their own text (variations and comments); local games are
                          written by pgn.WriteLocal (Seven Tag Roster, UTCDate/UTCTime, the bot side's WhiteElo/BlackElo,
                          Variant ("Standard" or "From Position"), TimeControl, Termination, EricsCastleSource "local",
                          EricsCastleEnding (store.Terminations), SetUp/FEN, Bot, Hints, Takebacks; clocks
                          as {[%clk 0:04:58]})
  trash/<stamp>-<id>/     deleted games (<id>.pgn), stamp yyyymmdd-hhmmss UTC; restoring them is M6
  play/current.json       the local game in progress (PlayState)
  cache/index.json        the library index: {version, entries: [{row, time, size, mtime, broken}]}; safe to delete
  engine/                 the engine package's, and nobody else's:
    engine.json           the engine in use: {"name": "Stockfish 19", "path": "stockfish-19/stockfish-linux-arm64-universal",
                          "custom": false, "asset": "<asset name>", "sha256": "<hex>"}. path is relative to engine/ for
                          the download and absolute for your own engine (custom: true, no asset or sha256). Written
                          atomically; one that won't parse, or has no path, is renamed engine.json.broken-<time> and
                          the engine is missing. A path that no longer exists makes it broken, with a sentence.
    stockfish-19/         the downloaded executable (chmod 0755) and Copying.txt (the GPL text from the archive)
    .download-*.part, .install-*/, .old-*/   only during an install; removed at the next start if left behind
```

The index loads `cache/index.json` and re-reads only the files whose size or modification time changed. A file that won't parse is remembered as broken (not re-read every 2 s) and isn't listed. A hand-made file with several games shows its first. The cache is saved after changes and once more at shutdown, after the HTTP server has stopped.

---

## Testing

- `go test ./...` covers:
  - **pgn**: Lichess exports with clocks and evals, BOM/CRLF/escape lines, nested variations, NAGs, `;` comments, loose SAN, black-first starts, game boundaries without results, comments and broken tags between games, the write/parse round trip (tag order, clocks, 80 columns), import ids that ignore formatting, `Each` matching `Parse`, Lichess ids, impossible castling and en passant rights, and a table of malformed inputs, each checked for its message and line. Fixtures are in `internal/pgn/testdata/` and are reused by the index and server tests.
  - **openings**: the list loads, named positions, transpositions, book positions without a name, en passant variants of one FEN.
  - **store**: ids (including path traversal and Windows names), add, duplicate, read, list, delete to trash (also when `trash` isn't a folder), the cache, play validation, a broken play file set aside, finish (the PGN, checks on the ending, one game saved once when finished from several requests at once), settings defaults and broken config files.
  - **chesscom**: four real archive games (daily, rapid, a team match, Titled Tuesday) saved as synced (id, speed, rated, ending, tournament, ratings, clocks, no evals) and as an import (the same `cc-` id, the fields blank); result codes as endings, rules as variants, ToFetch; the client against a fake server: the User-Agent, one request at a time, 429 waited out or given up on, 404, an event's name asked once and never from another host.
  - **lichess**: a real API game (testdata/L07dBpjM, the JSON and its PGN export) as tags, saved as synced (every field filled) and as an import (blank); Lichess's statuses as endings; `pgn.WithTags`.
  - **index**: rows, rated/variant/ending/tournament for games played here (also from before the tags) and blank for imports, engines found and named once (the Bot tag, BOT titles, Lichess AI, Stockfish by name), every filter (your games and the others', the Opening words), sort and paging (ratings), the suggestions, facets that ignore their own filter (and the player facet ignoring win/loss), query errors, the cache trusted or invalidated, files added, removed or broken by hand, Refresh/Forget, saving when the watcher stops.
  - **engine** (with the fake engine): the info parser (MultiPV, bounds skipped), `go` commands, option parsing, search and its endings (`bestmove (none)`), requests refused before they reach the engine, Elo options, analysis snapshots, an analysis replaced by another and by a hint, one stopped before it began, `ucinewgame` for a new game, cancel → `stop` → `bestmove`, a crash then a restart, idle stop, Close, your own engine (and its sentences), broken `engine.json`; install against an `httptest` server (tar.gz and zip, a bad checksum, a zip-slip entry, no executable, a stalled download, busy and unsupported, a custom engine kept, `ERICSCASTLE_DOWNLOAD_BASE`). `TestRealStockfish` runs the real engine when `ERICSCASTLE_STOCKFISH=<path>` is set.
  - **server**: the host check, refused cross-site writes, security headers, settings (and the engine's), import (multi-game, errors with game and line, duplicates), the 32 MiB limit on import only, library, the game payload, refusal of path-traversal ids, delete, openings, the play routes, finish (and a bot game's headers), static files, 404s; with the fake engine: the engine's status, 409 without one, bad bot-move input, your own engine (its sentences, reset, refused cross-site or without a JSON body), install against nothing, the bot's move (untimed, timed, from a FEN, mate in one, `ucinewgame` on its first move), its thinking time, hints; the WebSocket: hello, a foreign Origin or Host (403), live analysis without an engine and on a bad position, junk ignored, live.info (White's view with either side to move, SAN, the mate's sign, multipv clamped, the throttle, live.stop), replaced by another window and by a hint, status broadcasts (custom, settings, install progress and failure), and close 1001 on shutdown.
  - Tests that need an engine use **enginetest**: `TestMain` runs the test binary as a fake UCI engine when `enginetest.IsEngine()`, `enginetest.Install(t, dir)` makes it the data folder's engine, `enginetest.LogTo(t)` returns the commands it received. It plays legal moves (mates first, then captures), makes up MultiPV scores, sends one bound line and an `info string`, and can be told to crash, stall or not speak UCI. The server tests set `ERICSCASTLE_DOWNLOAD_BASE` to a port nothing listens on, so nothing is downloaded.
- Use `go test -race ./...` on a machine that supports it. The Raspberry Pi's 39-bit address space can't run the race detector.
- **Browser tests** live in `test/e2e/` (Playwright, Chromium). `cd test/e2e && npm install && npm test` (or `node run.js`) builds the app, starts it on a fresh data folder in a temp directory (port 8700, or the next free one) for each group of suites, runs them one at a time and removes the folder. `node run.js play` runs one suite; `ONLY=…` narrows some suites further. Each suite is a plain script, `node <suite>.test.js <baseURL>`, that prints `ok` / `FAIL` lines and exits 1 on a failure. Screenshots go to `test/e2e/shots/` (not committed); look at them after a UI change. Import fixtures are in `test/e2e/fixtures/`.
  - **board**: imports `/static/board/board.js` into the page and checks the DOM against chess.js after a short game, long jumps both ways, fast stepping (interruption), flip, arrows, marks, the badge, mouse and keyboard moves, the promotion menu, each motion mode and the move list. `ONLY=game,jump,…` runs a subset.
  - **play**: a timed game to mate by drag and by click (clocks, increment, autosave, the result card, the game in the library), rematch, resume after reload, takebacks, draw, resign, a flag, auto-flip, From FEN, promotion, the board editor, the keys for the setup's dropdowns and the editor's castling and en passant, leaving the editor mid-drag, the Settings checkboxes.
  - **library**: paste, file and drop import with the error list, paging, every filter and sort, the Player and Opening suggestions, your games and the others' (tints, tabs, `y`), engines as one player with their strength as the rating, the top bar's search (library only), filters in the address, the row cursor, the game viewer (clocks, book marks, stepping against the FEN, flip, exploring a variation), Paste FEN to a free board, delete.
  - **tour** (on the library suite's server): screenshots of Analyse, Play and the library in both themes, and checks of review fixes (a capture with motion off, `x` hiding only your own arrows, 204 with no game in progress).
  - **engine** and **bot** need a real engine: run.js gives their server the dev Stockfish as its own engine (`ERICSCASTLE_STOCKFISH`, default `~/.cache/ericscastle-dev/stockfish/stockfish-linux-arm64-universal`) with 1 thread and 32 MB, and each suite does the same itself when run directly. Neither downloads anything.
  - **engine**: Analyse's live engine: off the first time with no socket; `e` → three lines with scores and depth, the bar's number, one green and at most one faint arrow; move numbers for either side; the newest live.start follows the cursor and fast stepping sends one; remembered after a reload; `x` keeps the engine's arrows; previewing (click, ← →, Esc, the current move, `l`) and a move from a preview; a variation; mate in one (+M1) and a mate on the board (not sent); White's view with Black to move; the bar flipped with `f`; the free board; hidden and visible; two windows (replaced, `r`, `[ Use it here ]`); off and leaving send live.stop; the engine removed (the install offer, the dialog by button, `i` and toggling, nothing downloaded) and back; motion off. `ONLY=…` narrows it.
  - **bot**: the setup (Friend and Bot rows, the slider, its keys and words, colour, hints, remembered); a game as White (the wait, the bot's pieces can't move, a hint counted once per position and gone after the next move or a takeback, takebacks on your move and while it thinks, an aborted answer never lands, a draw declined, resignation and the PGN's Bot, BlackElo, Hints and Takebacks); a rematch as Black (the bot moves first) and a reload on its move; a timed game (its clock runs and is charged); the engine removed mid-game (409 → the dialog → `[ Retry ]` → back → `b`); Settings (name and path, threads and hash with their keys, your own engine's sentences, Reset, Use, the links); choosing Bot without an engine. `ONLY=setup,white,black,timed,errors,settings,missing,looks`.
  - Every suite fails on any console error or failed request, and takes screenshots in both themes and at 390 px.
- After UI changes, also open every view in both themes, the library's search (`/`), the keys list (`?`), `T` and `M`, and a narrow window (390 px).
- To try the real install flow without GitHub, serve a folder holding the release's archive under its asset name (e.g. `python3 -m http.server 8699 --bind 127.0.0.1`) and start the app with `ERICSCASTLE_DOWNLOAD_BASE=http://127.0.0.1:8699/`. To give a data folder an engine quickly, `POST /api/engine/custom` with a Stockfish's path.
