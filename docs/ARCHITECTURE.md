# Eric's Castle architecture

The short tour of the code: where everything lives and what the rules are. [ARCHITECTURE-DETAILED.md](ARCHITECTURE-DETAILED.md) has the same sections in the same order, with every package, module, route, file and test. Read this first, then go there for the section you need. Why the code ended up this way is in [AS-BUILT.md](AS-BUILT.md).

**In short:**
- **One Go program** (no cgo) serves the app to a browser on the same computer and listens on `127.0.0.1` only.
- **The UI** is plain HTML, CSS and ES modules embedded in the binary. No build step, no framework.
- **The data folder** is plain files: one `.pgn` per game, JSON for settings, analysis and caches. It is `data/` next to the program, or `~/.local/share/ericscastle` for a Linux package.
- **Stockfish** is downloaded on first use, checked against a pinned SHA-256 and driven over UCI.
- **Lichess and Chess.com** are read through their public APIs. A Lichess sign-in adds the explorer and live play, and the server enforces the fair-play lock.
- **Studies** are PGN files in the data folder, with your own notes kept beside them (rules 77–82, [STUDY.md](STUDY.md)).
- **Updates** are only the button in Settings: a signed release file, checked, swapped in, then a restart (rules 83–85, [UPDATES.md](UPDATES.md)). A program installed from a Linux package only says a new one is out: the new package brings it.

| Section | What's in it |
|---|---|
| [What it is](#what-it-is-and-the-constraints-that-shape-it) | The four constraints everything follows |
| [The parts](#the-parts) | Each Go package, web module and script in a line, and the dependency rules |
| [Rules](#rules) | The 85 numbered rules, one line each |
| [API](#api) | The routes by area, the main payloads, the socket's messages |
| [Data folder](#data-folder) | What the app writes, and where |
| [Testing](#testing) | The Go tests, the browser suites, and what to run when |

---

## What it is, and the constraints that shape it

Eric's Castle is one program that runs on the user's own computer. It serves the app to the browser on that computer and keeps everything in a folder of plain files.

1. **One binary, nothing to install.** Go with no cgo, so every target cross-compiles from any machine. The UI is embedded and there is no database. Stockfish isn't shipped: the app downloads the pinned release the first time it's needed.
2. **One user, on this computer.** The server listens on `127.0.0.1` only and has no accounts. `guard` refuses requests that name another host, come from another website or try to frame the app.
3. **No build step for the UI.** Plain HTML, CSS and JavaScript modules, served as they are. The one library, chess.js, is vendored as a single file.
4. **A data folder people can read and edit by hand.** Settings are JSON, games are standard `.pgn` files, one per game. Everything is safe to back up or copy.

---

## The parts

### The Go program

| Package | What it does |
|---|---|
| `cmd/ericscastle` | Flags, banner, browser launch, the index watcher, the engine manager, shutdown, the restart after an update; the `packaged` build flag and the default data folder. |
| `internal/msg` | The sentences a person reads: a key and the English, said in a language by the server. |
| `internal/pgn` | PGN read and write with its own tokenizer, move trees for studies, FEN and position keys; the chess library only checks legality and SAN. |
| `internal/openings` | The embedded Lichess openings list: position key to ECO and name, "book" moves, suggestions. |
| `internal/fetchcache` | The memory and disk cache and the polite request gate that the explorer, tablebase and Wikibooks share. |
| `internal/explorer` | Lichess's opening explorer: the client and its cache. |
| `internal/tablebase` | Lichess's Syzygy tablebase for 7 pieces or fewer: the client and its cache. |
| `internal/wikibooks` | Wikibooks' *Chess Opening Theory*: the embedded title index, the page client, the cache, and building a study from a page. |
| `internal/store` | The data folder: settings, library file, sign-in, games, analysis, studies, trash, caches. |
| `internal/fsutil` | The atomic write and "set a broken file aside", shared by the store and the engine. |
| `internal/index` | The library in memory: one row per game, the watcher, queries, facets and the Progress numbers. |
| `internal/speed` | Speed bands from a clock (bullet, blitz, rapid…) and their names. |
| `internal/useragent` | The one User-Agent for every outside request, with the contact email only if you set one. |
| `internal/update` | Updates: the version rules, the GitHub check, the signature check, the install and the restart. |
| `internal/lichess` | The Lichess client: profiles, game streams, the event stream, board actions, challenges, studies. |
| `internal/chesscom` | The Chess.com client: profiles and monthly archives, and a game as a library id and PGN. |
| `internal/syncer` | The sync: one at a time, a queue of players, incremental and resumable. |
| `internal/search` | The "Other games" search: a player's games on one site, or the explorer's top games from a position. |
| `internal/study` | The Study tab's shelf: studies, chapters, the position index, notes, the catalogue and refresh. |
| `internal/engine` | Stockfish over UCI only: the manager, the process, the install, the pinned manifest, and `enginetest`, a fake engine for tests. |
| `internal/analysis` | Game analysis: the pass, Lichess's maths, phases, labels, performance, annotated PGN and the queue. |
| `internal/server` | Routes, `guard`, the JSON API, the `/ws` hub, the live Lichess games, the Study and update routes, the embedded UI. |

### The UI: shell and shared modules

| Module | What it does |
|---|---|
| `web/index.html` | The one page; the server writes the theme, motion and language into it. |
| `web/i18n/` | Every word the UI shows, one folder per language (`en`, `de`) with `t()`, `th()` and `num()`; see [TRANSLATING.md](TRANSLATING.md). |
| `tokens.css`, `theme.css`, `app.css`, `boardpage.css` | Palette and sizes; shared components; the plain views' layout; the board page's layout. |
| `ui.js` | Shared helpers: `esc`, `api()`, toasts, tips, keys, dialogs, menus, `stored`, `extLink`, the PGN drop zone. |
| `state.js`, `app.js` | The state object and the `app{}` hooks; the entry point with start-up, the router and settings. |
| `socket.js`, `queue.js` | The one WebSocket (lazy, reconnecting); the analysis queue's shape. |
| `engine.js`, `liveengine.js` | The engine for the views and its install dialog; the live engine of a board view. |
| `update.js`, `wikibooks.js` | Update state for the views; Wikibooks lookups and the attribution line. |
| `position.js`, `words.js`, `format.js` | FEN and start-position checks; a game's values in words; drawing maths. |
| `range.js`, `days.js` | The two-thumb range slider; days and months as numbers. |
| `accounts.js`, `syncprogress.js`, `bookfilters.js` | Accounts and sync states; the shared progress line; the Book tab's filters. |
| `lichess.js`, `lichessrules.js`, `challenges.js` | The sign-in for every view; Lichess's speed and time rules; challenge cards and the game we expect. |
| `vendor/chess.js`, `fonts/` | chess.js 1.4.0 for legality and SAN in the browser; the Allo font. |

### The UI: board and analysis

| Module | What it does |
|---|---|
| `board/board.js` | The `Board`: layers, `set()`, drag, click and key input, promotion menu, flip, arrows, marks. |
| `board/anim.js`, `intro.js`, `arrows.js` | The position diff and springs; the board's first appearance; the SVG arrow layer. |
| `board/pieces.svg`, `keysback.js`, `board.css` | Our own piece set; handing the arrow keys back to the view; the board's look. |
| `analysis/labels.js` | The move labels (glyph, word, colour, shape). |
| `analysis/scrollbox.js`, `movelist.js` | The move lists' scroll box; the two-column move list. |
| `analysis/movetree.js`, `movetree.css` | A study chapter's whole tree as book-like text, with variations, comments and glyphs. |
| `analysis/evalbar.js`, `enginepanel.js` | White's chances beside the board; the Engine tab's top lines. |
| `analysis/evalgraph.js`, `evalgeom.js`, `evalgraph.css` | The eval graph under an analysed game, its geometry, and its look. |

### The UI: views

| View | What it does |
|---|---|
| `home.js`, `openingboard.js`, `homegames.js` | Home, the title page, its board of a famous game's opening, and the games it picks from. |
| `library.js`, `librarytable.js`, `libraryqueue.js`, `librarysel.js` | The games table, its filters, the analysis queue's line and the selection bar. |
| `import.js` | Importing for the Library: paste PGN or FEN, choose or drop files, the report. |
| `analyse.js`, `analyse*.js` | The game viewer and free board; its review, Book tab, move tree, headers and player strips. |
| `study.js`, `studyshelf.js`, `studypage.js` | The Study tab's router, the shelf of studies, and a study's page. |
| `studyreader.js`, `studynotes.js`, `studypane.js`, `studywiki.js` | The chapter reader, your notes, the tablebase and Wikibooks panes. |
| `studyimport.js`, `studykit.js`, `study.css` | Import and Add from Lichess; what the Study views share; their styles. |
| `play.js`, `playsetup.js`, `playsetuplichess.js` | Play against a friend or the bot, and the setup sheet. |
| `playlive.js`, `playkit.js`, `playercard.js` | A live Lichess game, what both game screens share, and the player cards. |
| `editor.js`, `guide.js` | The board editor (no tab); the guide. |
| `sync.js`, `players.js`, `search.js`, `searchresults.js`, `searchpreview.js` | The Explorer tab: Live sync accounts and the Other games search. |
| `progress.js`, `progresskit.js` | The Progress tab and its drawing kit. |
| `progresstime.js`, `progressgames.js`, `progressplay.js`, `progressstory.js` | Progress's sections: time, games and openings, play and accuracy, year in review. |
| `settings.js`, `settingsengine.js`, `settingsupdate.js` | Settings, with the engine and updates sections. |
| `library.css`, `analyse.css`, `play.css`, `sync.css`, `progress.css` | The views' own styles. |

### Scripts and tests

| Path | What it does |
|---|---|
| `scripts/release.sh`, `build.sh` | Make a release: the next version, all six targets and (for a release version) the six Linux packages, the signed `SHA256SUMS`, the tag ([RELEASE.md](RELEASE.md)). |
| `packaging/linux/` | The Linux packages: `nfpm.yaml` and the `.desktop` file, built into `.deb`, `.rpm` and Arch packages by `build.sh`. |
| `scripts/relsign/` | Signs a file with the release key, writing `<file>.sig`. |
| `scripts/downloads.sh` | The table of which download is for which computer, at the top of every release's notes. |
| `scripts/gotest` | `go test` queued behind every other heavy run. |
| `scripts/wikibooks-index/` | Rebuilds the embedded Wikibooks title index; run by hand, not part of the build. |
| `test/e2e/` | The browser tests (Playwright). Not part of the app. |
| `testdata/contract/` | The few rules Go and the browser both apply, as data both test against. |

### Dependency rules

- The main chain is `cmd → server → index → store → analysis → openings → pgn`. The engine sits beside it: `server → engine → {msg, fsutil}`. Nothing goes the other way.
- The sync and the search sit beside the index: `server → search → {syncer, index, lichess, chesscom, explorer}`. The studies, Wikibooks, tablebase and explorer packages hang off the server; the server fetches and hands `study` finished text, so the shelf never asks a site.
- The clients (`lichess`, `chesscom`, `explorer`, `tablebase`, `wikibooks`) know no store, only a small `Store` interface the store satisfies.
- `msg`, `fsutil`, `speed` and `fetchcache` import only the standard library, so every package may use them. Only the server knows the user's language.
- `analysis` imports no `store`, `index`, `server` or `engine`: it reaches the engine through its own `Engine` interface.
- `engine` imports no internal package but `msg` and `fsutil`. The store never asks the engine anything.
- Only the store and the engine touch the data folder. The engine owns `engine/` alone, and the server never opens a data file itself.
- The one Go dependency besides the chess library is `github.com/coder/websocket`.
- The browser depends on the server only through HTTP and the one WebSocket, so the API below is the contract. `testdata/contract/` pins the few rules both sides compute.
- In the UI, views never import `app.js` or each other: they ask through the `app` object in `state.js`. Shared code sits under the views.

---

## Rules

### Server

1. **Every route goes through `guard` first.** It checks the Host, refuses cross-site writes and framing, and allows only our own scripts.
2. **JSON bodies need `Content-Type: application/json`.** Unknown fields are refused, bodies are capped, and over the limit is 413.
3. **Store errors wrap `ErrNotFound`, `ErrInvalid` or `ErrExists`,** with a sentence a person can read, sent as `{"error": …}` with 404, 400 or 409.
4. **Every write in the data folder is atomic.** A file that won't parse is set aside as `<name>.broken-<time>` and the defaults are used.
5. **Every game id is checked before the disk is touched.** No dot, slash or Windows device name gets through.
6. **"Nothing there" that is the usual state is not an error.** `GET /api/play/current` answers 204 when no game is in progress.
7. **After its own writes, the server tells the index,** so a change shows at once. Changes made by hand are found by the watcher within 2 s.
8. **A position to play from is held to what can really happen.** Impossible castling rights and en passant squares are dropped when a FEN is read.

### UI

9. **Views are HTML strings or elements.** Every value from data goes through `esc()` or `textContent`.
10. **A view is `{ title, render(root, args) }`.** `render` may return a cleanup function, which runs when the view is left.
11. **The view's root outlives the view.** Every listener, timer and animation frame a view adds is removed in its cleanup.
12. **A view that keeps state in the address uses `app.setArgs(args, { replace })`.** Typing replaces the history entry; picking pushes one.
13. **One look per kind of control,** documented at the top of `theme.css`: quiet brackets, green `.go` and red `.stop` boxes, plain ink for the rest.
14. **Almost everything is a button; there are only a few keys,** registered with `key()` in `ui.js`: `/` for search, and arrows and `f` on boards.
15. **The app's own surfaces, never the browser's:** tooltips, toasts, dialogs and menus. Dates are typed fields.
16. **Colour is rationed and never alone.** Tokens only, and a state also has a glyph, a shape or a word.
17. **Motion** is `data-motion` on `<html>`: `expressive`, `calm` or `off`. The OS's reduce-motion setting forces off.
18. **Theme** is `data-theme` on `<html>`: `system`, `light` or `dark`. Each colour token is one `light-dark()` pair.
19. **Breakpoints:** `max-width: 900px` and `max-width: 560px`. No other widths.
20. **Every word comes from `i18n/`:** `t(key, args)` for text, `th(key, args)` in HTML.

### The board

21. **The board never decides chess.** The caller computes legal destinations and answers `onMove` with `set()`.
22. **Pieces are drawn only with `pieceSVG(code)`** (or the Board), from the one sprite.
23. **The board fills its host's width.** The host decides the size; everything inside is in `%` or `cqw`.
24. **Animations set the final style first** and don't use `fill: forwards`, so cancelling one leaves the right state.
25. **An interactive board is focusable and owns its keys while focused.** `boardKeysBack(host)` hands the arrows back to the view.

### Play

26. **The game in progress is the server's.** Play saves the whole PlayState after every move, so a reload or crash resumes it.
27. **Clocks** run on `performance.now()`, for timed games only. A flag wins for the other side unless it has only its king.
28. **A position to start from is checked once, by `checkPosition(fen)`,** with reasons as sentences.
29. **Against the bot, its move goes through the same path as yours** (`played(m)`): clocks, move list, save, then the ending.
30. **Only your pieces move against the bot; on its move, as a premove.** One at a time, the same `Premove` as a Lichess game.
31. **Hints** come on your move, once per position: the engine's move as a wavy blue arrow, counted in the saved state.

### Engine

32. **Two processes, one holder each.** A *live* process (Analyse and hints) and a *work* process (the bot and game analysis).
33. **Every `go` is answered by `bestmove` before anything else is sent.** Cancelling sends `stop`; a silent process is killed after 5 s.
34. **Nothing reaches the engine unchecked.** Only a FEN's characters and UCI moves get through, and the server checks every position first.
35. **Scores reach the browser from White's point of view.** The server flips UCI's scores and makes the SAN.
36. **One live engine, shared by every window.** The newest `live.start` or a hint takes it; the other window is told `replaced`.
37. **Resources.** Threads are split between live and work, with a work hash of 256 MB by default; Settings changes apply before the next search.
38. **The bot** plays on the work process with `UCI_LimitStrength` and `UCI_Elo`, 1320–3190.
39. **Install** runs in the background: download, SHA-256, extract, check. A download silent for 60 s fails.
40. **Shutdown order:** Ctrl+C, `srv.Close()`, the HTTP server, the index saved, then `eng.Close()`.

### The engine in the UI

41. **The socket is lazy,** but `app.js` opens it at start for the fair-play state, so in practice every page keeps one. It reconnects by itself.
42. **The engine is installed only through `ensureEngine(why)`,** the one install dialog.
43. **Analyse's live engine follows the cursor.** Off the first time, remembered per browser, and it asks once the cursor has rested 120 ms.

### Game analysis (Go)

44. **The pass** (`analysis.Pass`) searches every position of the game in turn, with a node budget set by the preset (quick, standard, deep).
45. **Lichess's numbers.** Win %, move accuracy and game accuracy use Lichess's own formulas.
46. **Labels** (`classify.go`) follow [PLAN.md](PLAN.md)'s table, as named constants tuned on famous games recorded from Stockfish 19.
47. **An analysis belongs to one mainline.** `moves` is a hash of the start and the moves; another mainline makes the analysis stale.
48. **One queue on the work engine** (`analysis.Queue`). A game asked for on its own goes first; bulk and auto jobs go to the back.
49. **Auto-analyse** (on by default) queues games added or finished that have no analysis, once the engine is ready. It never installs one.
50. **A game that can't be analysed is left alone** (`row.unanalysable`), and counts as neither analysed nor not.

### Game analysis in the UI

51. **Game analysis in Analyse** (a game only). `[ Analyse game ]` posts the chosen preset; a 409 offers the engine install first.
52. **What an analysis shows.** A label on every mainline move, then the game analysis section with the eval graph and the summary.
53. **The better move on a slip** shows as a wavy arrow on the board, and nothing is added under the move list.
54. **Analysis in the Library.** The Accuracy column shows both sides' accuracy, your side in bold, then that side's notable labels.
55. **The queue in the Library** is a line under the filters; **Analyse all selected** queues the ticked games, 100 at a time at most.
56. **The Library's head, controls and games** are three parts, told apart by paper and rules.
57. **Home is the title page, a view of its own** (`#/home`), and the app starts there. The castling plays when you press the name.
58. **Settings → Analysis**: Auto-analyse and the depth (Quick, Standard, Deep), both saved with `PATCH /api/settings`.

### Progress

59. **One answer, worked out from the index.** `GET /api/stats/progress` counts one player's games from the rows and their **Facts**.
60. **Whose games.** You, one account, or only the games played here. Ratings are never mixed across sites and speeds.
61. **What each number rests on is said.** The coverage line says how many games are analysed or have Lichess's evaluations.
62. **Charts in the app's look.** Each chart is a function of plain data and a width, returning SVG; colour is never the only signal.
63. **Eras** (`index.eras`): a rating's daily line split where it bends, each piece a climb, a slump or a plateau.
64. **Two stories.** The year in review, a card at a time, and then and now, which compares two stretches.

### Lichess account

65. **Signing in to Lichess** is OAuth 2.0 with PKCE, as a public client. The redirect address comes from the browser's own origin.
66. **The opening explorer** is Lichess's, proxied and cached. `/masters` needs no token; `/lichess` needs the sign-in's.
67. **The Book tab** shows the offline opening's name and, under it, the explorer (Masters or Lichess, with speed and rating filters).
68. **The event stream is the only source of what's in progress.** The server holds one stream and keeps the set of live games.
69. **The fair-play lock.** While a Lichess game is in progress, every engine and book aid is refused by the server, not just hidden.
70. **Live games.** Each game with the Board API gets one game stream, up to eight at once, reconnecting with back-off.
71. **Saving a finished game** happens once per game id, when its stream ends or it leaves the set, and it is exported from Lichess.
72. **The live board in Play** (`playlive.js`, `#/play/lichess/<id>`) draws from the streamed state, with optimistic moves and premoves.
73. **The challenge lobby.** The server keeps the account's challenges and at most one seek, and the browser follows them over the socket.
74. **Starting a Lichess game in Play** has four routes: seek, challenge a player, open challenge, and Lichess AI.
75. **Games played on lichess.org** are in the same set, so the lock holds and their finish is saved; bullet is handed off to the website.
76. **Wikibooks text** is fetched when asked for and cached, never shipped, and always carries its CC BY-SA 4.0 attribution.

### The Study tab

77. **A study's file is the source's, and Eric's side is kept apart.** Notes, place and chapters read live in `studies/<id>.json`.
78. **Studies are fetched when asked for, kept as local copies, and never shipped.** The app contains only pointers.
79. **One tree, one set of paths.** A chapter is a `pgn.Node` tree, with the same paths in Go and in `movetree.js`; positions are found by key.
80. **A study's chapters, title and positions.** Chapters are numbered from 1 among the games that can be read; each name and orientation comes from the tags, with set fallbacks.
81. **The shelf's cache and its locks.** `cache/studies.json` is only a quick start; bump `cacheVersion` when what it holds changes.
82. **Analyse shows a game's own tree only for a game that needs one,** never for a game synced from Lichess or Chess.com.

### Updates

83. **An update is only ever the button in Settings.** The check runs once at start and on request, never on a timer. A program built with `-X main.packaged=yes` (the one in the Linux packages) is told about a new version but never installs it: the state says `packaged` and the install route answers 409.
84. **Nothing is installed that the release key hasn't signed.** The signature, then the SHA-256, then a swap by renaming.
85. **The restart goes through `main`.** `run` closes everything as Ctrl+C does and returns the function that starts the new file.

---

## API

### HTTP routes

- Everything is JSON, and errors are `{"error": "<a sentence>"}`.
- Every route goes through `guard`, and a body needs `Content-Type: application/json` (rules 1 and 2).
- This is the families, not every route. The full table, with every parameter and status, is [in detail](ARCHITECTURE-DETAILED.md#http-routes); `TestRoutesDocumented` holds it to the server's routes.

| Area | Routes | What they do |
|---|---|---|
| Settings and info | `/`, `/static/…`, `/api/info`, `/api/settings`, `/api/data/reveal` | The page, the embedded UI, version and languages, settings, open the data folder. |
| Updates | `/api/update`, `/api/update/check`, `/api/update/install` | The update state, check GitHub, start the install. |
| Library and games | `/api/library`, `/api/library/suggest`, `/api/library/ids`, `/api/games/{id}…`, `/api/games/import` | List and filter, suggestions, one game, PGN download, variations, import, favourite, delete. |
| Trash | `/api/trash`, `/api/trash/restore`, `/api/trash/{key}` | List, restore, or remove deleted games. |
| Analysis | `/api/games/{id}/analyse`, `/api/analyse-all`, `/api/analysis/queue` | Queue and cancel game analysis, and read the queue. |
| Progress | `/api/stats/progress` | The Progress tab's numbers. |
| Openings and explorer | `/api/openings`, `/api/openings/suggest`, `/api/explorer` | Opening names, suggestions, Lichess's explorer. |
| Studies | `/api/studies…` | The shelf, chapters, import, Lichess and catalogue adds, refresh, edit, delete, place, notes, positions. |
| Tablebase and Wikibooks | `/api/tablebase`, `/api/wikibooks`, `/api/studies/wikibooks…` | Tablebase answers, Wikibooks pages, and adding an opening as a study. |
| Lichess sign-in | `/api/lichess/login`, `/auth/lichess/callback`, `/api/lichess/account` | Sign in with OAuth, read the sign-in, sign out. |
| Account and live play | `/api/lichess/games…`, `/api/lichess/seek`, `/api/lichess/challenge…`, `/api/lichess/handoff…`, `/api/lichess/players/{name}…`, `/api/fairplay` | Live games and their actions, the challenge lobby, handoff to lichess.org, player cards, the fair-play state. |
| Play and engine | `/api/play/…`, `/api/engine…` | The game in progress, finishing, bot moves, hints, engine status, install and your own engine. |
| Sync | `/api/players…`, `/api/sync` | Live sync accounts and their syncs. |
| Search | `/api/search…` | Start, read and stop the Other games search, preview a game, add results. |
| The socket | `/ws` | The WebSocket, below. |

### Payload shapes

| Shape | What it is |
|---|---|
| `Row` | One game in the library: players, ratings, result, speed, opening, source, analysis summary and flags. |
| `Game` | One game for Analyse: tags, the mainline per ply, variations, its `Row`, its analysis, and a `tree` when it needs one. |
| `Analysis` | The saved analysis of a mainline: accuracy, phases, performance, label counts and every ply's eval and label. |
| `PlayState` | The local game in progress: players, opponent, start, time control, options, moves and clocks. |
| `SyncState` | One player's sync: its state, counts, progress and any wait or error. |
| `SearchParams`, `SearchState`, `SearchResult` | The Other games search: what was asked, how it is going, and a result row. |
| `AccountView` | The Lichess sign-in as the browser sees it, never the token. |
| `Status` | The engine's state: missing, installing, ready or broken, with its progress, threads and hash. |

[In detail](ARCHITECTURE-DETAILED.md#payload-shapes), with every field.

### The WebSocket

`/ws` is the one socket. It carries JSON text messages typed by `t`, and the server pushes most of them. [In detail](ARCHITECTURE-DETAILED.md#the-websocket).

| Purpose | Messages |
|---|---|
| Connect and engine | `hello` and `engine` (the engine's `Status`). |
| Live analysis | `live.start` and `live.stop` from the browser; `live.info` and `live.stopped` back. |
| Game analysis | `analysis` (one game's progress) and `queue` (the queue's shape). |
| Sync and search | `sync` (a player's sync) and `search` (the search's state). |
| Account and updates | `account` (the sign-in changed) and `update` (the check or install moved). |
| Fair play and live games | `fairplay`, `lgame`, `lgame.gone` and `lgame.saved`. |
| Challenge lobby | `challenges`, `challenge`, `challenge.gone` and `seek`. |

---

## Data folder

`data/` next to the program; in a Linux package (`main.packaged`), `$XDG_DATA_HOME/ericscastle`, else `~/.local/share/ericscastle`; `--data` overrides both.

```
data/
  config.json           settings, written on the first change
  library.json          synced players and favourites
  auth.json             the Lichess sign-in, mode 0600
  games/<id>.pgn        one game per file
  analysis/<id>.json    a game's analysis
  studies.json          the Study shelf's metadata
  studies/<id>.pgn      a study as fetched or imported, never rewritten
  studies/<id>.json     Eric's side of a study: notes, place, chapters read
  trash/                deleted games (and trash/studies/), kept 30 days
  play/current.json     the local game in progress
  cache/                caches: the library index, the study shelf, and the explorer's, tablebase's and Wikibooks' answers
  engine/               the downloaded Stockfish and engine.json; the engine package's alone
```

- Every write is atomic, and a file that won't parse is set aside as `<name>.broken-<time>`.
- It is safe to edit by hand or to back up by copying the folder. The index finds changes within 2 s.
- Only the store and the engine touch it.
- [In detail](ARCHITECTURE-DETAILED.md#data-folder), with every file's shape.

---

## Testing

### Go tests

- `go test ./...` runs them all. For a long run use `scripts/gotest ./...`, which queues behind other heavy runs; for one package, `go test ./internal/<pkg>/`.
- They cover: PGN reading and writing, the store and its safety rules, the index and filters, the clients against fake sites, the sync and search, the study shelf, the engine and the analysis maths, the server's routes, guard and fair-play lock, updates (a packaged build never installs), the default data folder, and the language catalogues.
- `enginetest` is a fake UCI engine: the test binary runs itself as the engine.
- `go test -race ./...` where the machine supports it. The Raspberry Pi can't run the race detector.

### Browser tests

- Run them with `cd test/e2e && npm install && node run.js` (or `npm test`). It builds the app, starts it on a fresh data folder, runs the suites one at a time and cleans up.
- **One heavy run at a time.** A run takes a lock on `/tmp/ericscastle-heavy.lock` and waits if another holds it; `scripts/gotest` takes the same lock.
- **Selecting.** `node run.js play bot` runs those suites. `node run.js --changed` runs the ones your changes can affect, and `--list` shows the selection without running it.
- Every suite fails on any console error or failed request.

| Suite | Covers |
|---|---|
| `board`, `graph`, `movetree` | The board, the eval graph and the move tree, driven as modules. |
| `play`, `bot` | Playing a game, takebacks, clocks, the editor; the bot setup and games against it. |
| `library`, `tour`, `accuracy` | The Library's import, filters, sort and table; screenshots of views; the Accuracy column. |
| `search`, `book`, `topgames` | Other games, the Book tab's explorer, and the explorer's top games. |
| `sync`, `autosync`, `signin` | Live sync, sync at start, the Lichess sign-in in Settings. |
| `fairplay`, `livegame`, `livestart` | The fair-play lock, a live Lichess game, and starting one. |
| `engine`, `analysis` | Analyse's live engine; game analysis against the real engine. |
| `progress` | The Progress tab. |
| `study`, `studyfind`, `studyreader`, `studynotes`, `studywiki` | The shelf, finding and adding studies, the reader, notes, and Wikibooks. |
| `analysestudy`, `analysetree` | Analyse's Book tab studies; an imported game's own tree. |
| `update` | The update flow against a fake, signed GitHub. |
| `lang` | English and German on every view. |

### What to run

- **While working:** `node run.js --changed` (with `--list` first to see what it picks), and `go test ./internal/<pkg>/` for each Go package you touched.
- **Before a commit:** `node run.js --changed` and `scripts/gotest ./...`.
- **Before a PR or a merge:** the full `node run.js`, once.
- **After UI changes:** also open every view in both themes, the Library's search (`/`), and a narrow window (390 px).
