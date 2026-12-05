# Eric's Castle: plan

A personal chess library and analysis tool. You play locally, against a friend or a bot. You pull your games from Lichess or import any PGN. You then go through every game move by move with a local engine.

This plan has two parts: **Part 1, high level** (what it is, the decisions, the milestones) and **Part 2, technical** (the code, data, protocols and algorithms).

---

# Part 1: high level

## What it is

Eric's Castle is one program with nothing to install, and it runs the way MotherGoose runs: **one CGO-free Go binary per OS**. When started, it opens the app in the default browser, and a console window shows the address. Everything is kept in a data folder of plain files beside the binary. Closing the console stops it.

| Area | What the user can do |
|---|---|
| **Play** | Play a friend on one screen, or the bot at a strength from 1320 to 3190 Elo. Clocks, takebacks and hints are available. You can start from any position (FEN or a board editor), and the board can auto-flip in local play. Every finished game goes into the library. |
| **Library** | Every game in one searchable, filterable table, sorted by player, opening, result, speed, date and accuracy. Games are kept as standard `.pgn` files. |
| **Lichess** | Sign in once (OAuth, no password stored). Then sync the games of **any** username, e.g. Eric's own or an opponent's you want to study. A re-sync pulls only new games. |
| **Chess.com** | Link any Chess.com username through its public API (no sign-in): its games are synced alongside Lichess's, a month at a time. |
| **Import** | Paste PGN, drop `.pgn` files anywhere (multi-game files too), or paste a FEN. Duplicates are recognised. |
| **Analyse** | Step through a game with an animated board. You get an eval bar, the engine's top lines as arrows, opening names and book moves (offline), and the Lichess explorer's move statistics (online). Move labels run from **Brilliant** to **Blunder**, with an accuracy score per player and an eval graph. Analysis runs **on demand** (Analyse game / Analyse all). |

## Decisions (from the Q&A)

| Topic | Decision |
|---|---|
| App shell | MotherGoose model: one binary, embedded UI, opens the default browser, console window. Bound to `127.0.0.1` only, since it is single-user. |
| Audience | Public, open source on GitHub. Unsigned builds with MotherGoose's first-run instructions. |
| Licence | **MIT** for the repo. Stockfish (GPL-3) is downloaded at runtime from the official releases rather than shipped, and Settings shows its licence and source link. Allo is OFL, chess.js BSD-2, the openings list CC0, and our pieces are our own (MIT). |
| Engine | **Stockfish 19**, **downloaded on first run** from the official GitHub release for the OS/CPU, checked against a pinned SHA-256 and kept in the data folder. About 76 MB, once. |
| Bot | Stockfish's own strength limiter only (`UCI_LimitStrength` + `UCI_Elo`, **1320–3190**). |
| Storage | **PGN files + JSON**, with no database. An in-memory index is rebuilt from a cached index file at start. |
| Move labels | **Full set**: Brilliant, Great, Best, Excellent, Good, Book, Inaccuracy, Mistake, Miss, Blunder, plus accuracy %. Built on Lichess's open win-% and accuracy formulas, with our own documented Brilliant, Great and Miss rules. The thresholds are fixed constants. |
| Analysis | **On demand.** Per game (Analyse), across the library (Analyse all, queued) and live (the engine panel on any position). |
| Sources | Lichess with OAuth sign-in; a username list for any player. Chess.com through its public API, a username list too (changed from "no Chess.com": both can be linked, side by side). PGN, FEN and file import. |
| Book theory | Offline names and Book labels from Lichess's CC0 `chess-openings` list, **plus** the Lichess opening explorer (masters + Lichess games) when online and signed in. The explorer requires a token now. |
| Theme | Light **and** dark, following the OS, switchable in Settings. |
| Board | Ink & paper squares, with **our own flat SVG piece set** drawn to Allo's weight. The bright palette is used only for meaning (arrows, highlights, labels). |
| Motion | Selectable: **Expressive** (default), **Calm**, **Off**. Off is forced by `prefers-reduced-motion`. |
| Targets | The same 6 as MotherGoose: Windows amd64/arm64, macOS arm64/amd64, Linux amd64/arm64. Stockfish 19 publishes a "universal" build for each of these. |

## The look: carried over from VopusGameDesign

The Design Changelog page (`VopusGameDesign/Changelog/assets/changelog.css`) is the design source. These are its rules, applied here:

1. **Paper and ink.** White page, near-black ink `#171717`, `--ink-2` `#4d4d4d`, `--faint` `#8c8c8c`, hairlines `rgba(23,23,23,.09)`, and the warm paper fill `#f8f7f4` for the hero, the top bar and secondary surfaces. One long soft shadow. No rounded cards and no gradients.
2. **Colour is rationed.** One fixed palette of six flat colours (violet, green, pink, cyan, orange, blue), with teal `--add` and red `--del`. Colour always means something, and **state is never colour-only**: every label also has a glyph and a shape.
3. **Type: Allo**, the variable font (wght, ROND, opsz), copied with its OFL. **Roundness is the motion**: hovered or current things go from `ROND 30` to `100`, so the layout never shifts. Labels use uppercase 13px, weight 450 and +.02em tracking. Numbers use tabular figures. The library's big title rests heavy and round, and its letters thin one after another as you scroll.
4. **Five kinds of control, one look each.**
   - `[ Quiet ]` brackets for moving, showing and closing. The brackets spread apart on hover.
   - **Action** ruled boxes that fill on hover: teal `+` adds, red `−` deletes (always last and always asks first), ink for anything else.
   - **Inline** text actions.
   - **Dropdown** `VALUE ⌄`, with one shared menu that filters as you type.
   - **Field**: a hairline under it on hover, ink when focused, saved on blur.
5. **Surfaces.**
   - A sticky, blurred paper top bar with underline tabs (the line wipes in from the left).
   - Sheets that drop down under the bar over a blurred veil.
   - Framed popovers, dialogs and lightboxes (1px ink border plus the shadow).
   - Our own toasts (bottom left) and tooltips (after a pause), never the browser's.
6. **Motion.**
   - `--ease: cubic-bezier(.2,.8,.2,1)` and `--spring: cubic-bezier(.34,1.56,.64,1)`.
   - Panels fade in and lift 4–6px. Lines draw in left to right with staggered delays (Vopus's tree draws this way; our eval graph and arrows will too).
7. **Keyboard first.** Every action has a key, named in its tooltip. `?` lists them all, `/` searches, `Esc` closes the top-most thing, and `← →` step through moves.
8. **Scaling.** Root font size grows on big screens (Vopus's `html { font-size: max(16px, …) }`). Breakpoints are MotherGoose's 560 / 900 px plus `pointer: coarse`.

**Label marks are dots, everywhere** (the owner's rule, M4; it replaces the plan to use Vopus's point shapes on the eval graph). Every move-label mark (the eval graph's line and legend, the move list, the board, the library, charts, hover cards, counts) is a round dot in its label's colour; Inaccuracy is a ring. The active mark (the current move, the hovered ply) grows into a rounded square with the glyph centred on it, the same square everywhere (`labelMark`). One shape everywhere matters more than shape variety: the label is told by its colour and, when active, its glyph, and wherever it's named, its word.

## Milestones

Each milestone ends with something usable.

| # | Milestone | Done when |
|---|---|---|
| M0 ✓ | **Skeleton** (done) | `go run ./cmd/ericscastle` opens an empty, themed app (top bar, tabs, Allo, light/dark). Build scripts produce 6 binaries. |
| M1 ✓ | **Board + local play** (done) | Animated board with drag and click to move, the motion settings, arrows, hotseat play with clocks, takebacks, auto-flip and the position editor. Finished games are saved as PGN. |
| M2 ✓ | **Library + import** (done) | Paste/drop/file import, a dedupe-aware store, the library table with search and filters, a game viewer without engine, opening names and Book labels. |
| M3 ✓ | **Engine** (done) | First-run download with a progress bar, the UCI process manager, the live engine panel (eval bar, top 3 lines, arrows), the bot at any Elo, hints. |
| M4 ✓ | **Game analysis** (done) | Analyse game / Analyse all, move labels, accuracy, the eval graph, labels on the board and in the move list, saved analysis. |
| M5 ✓ | **Lichess + Chess.com sync** (done) | The Explorer tab (first named Sync): Live sync (the accounts kept in step, Lichess and Chess.com side by side, each optionally synced when the app starts) with incremental, resumable syncs and their progress; Other games, a search of any player's games (dates, speeds, rated, opponent, opening, a position, both ratings) to pick games from and add; favourites, ticking and bulk delete in the Library. No sign-in. |
| M6 ✓ | **Lichess account + live play** (done) | OAuth sign-in (the Explorer tab's first section), the explorer's top games as a second way to search Other games, playing rated and casual Lichess games live in the app through the Board API (seeks from 8+0, blitz by challenge or against the Lichess AI), bullet handed off to lichess.org, finished games saved and synced on their own, the explorer and the Book tab. See [Lichess account and live play](#lichess-account-and-live-play-m6). |
| M7 | **Polish + release** | Keys list, global search, the Guide tab, empty and error states, trash/undo, README and licences, a cross-platform smoke test, a GitHub release. |

**As built (M1–M6), where this plan and the code differ.** [ARCHITECTURE.md](ARCHITECTURE.md) describes what exists.
- Go: there is no `internal/play` package; the game in progress lives in `store` (`play/current.json`). The dependency direction is `cmd → server → index → store → pgn`, with `openings → pgn`.
- Web: the game viewer is `views/analyse.js` (not `game.js`), with `views/import.js` and `views/playsetup.js` as helper modules; shared chess and wording helpers are `web/position.js` and `web/words.js`. The move list carries one in-memory variation; saving it is still M7.
- Game ids may be any `[A-Za-z0-9][A-Za-z0-9_-]{0,63}` (minus Windows device names), so a PGN dropped into `games/` by hand under its own name shows up. The app still writes only `pl-`, `im-` and `li-` ids.
- A Lichess game pasted or dropped in gets its `li-` id but source `import`; `lichess` is for synced games (M5).
- `GET /api/play/current` answers 204 when no game is in progress. Settings are `GET`/`PATCH`. Import takes JSON (`{"pgn": …}`, up to 32 MiB), read in the browser from files; no multipart.
- The index has no `positions` set yet (for "games reaching this position", later), and `library.json` holds the synced players and favourites so far (tags and collections come later).
- The move spring is ζ 0.67, not 0.72: 0.72 overshoots only about 4%, and the ~6% overshoot was the point.
- M3, Go: the dependency direction is `cmd → server → {index, engine} → store → pgn`, and `engine` imports no internal package. The engine owns `engine/` in the data folder (the store only names it). The engine package has no exported UCI client (`Start`, `SetOption`, `Go`…): the `Manager` offers `Analyse` (live, until stopped), `Hint` (live) and `Search` (work), each taking a `Request {FEN, Moves, Limits, MultiPV, Elo, NewGame}`. Each process sits in a slot held by one caller at a time rather than behind one goroutine. The fake engine is `internal/engine/enginetest`.
- M3, the work queue: the work process is first come, first served. Nothing else uses it yet, so the bot never waits; letting a bot move jump ahead of game analysis is M4's (per-ply searches, so a bot search slips in between plies).
- M3, data: `engine/engine.json` is `{name, path, custom, asset, sha256}` (path relative to `engine/` for the download, absolute for your own engine), and `Copying.txt` is kept beside the executable in `stockfish-19/`. `config.json` gains `engineThreads` (0 = automatic) and `engineHash` (16 to 2048 MB; Settings offers 64 to 2048).
- M3, API: `GET /api/engine` is a Status `{state: missing | installing | ready | broken, name, path, custom, asset, progress, error, threads, hashMB, cores, licence, source, supported, version}`; your own engine is `POST`/`DELETE /api/engine/custom`. bot-move takes `{start, moves, elo, wtime, btime, winc, binc}` and hint `{start, moves}` → `{uci, san, pv}`. Install progress is the socket's `{t:"engine"}` message (the status), not `job`; the socket also has `hello` and `live.stopped` (replaced, missing, error), live.info carries no `wdl`, its scores are from White's point of view, and there is no `changed` message yet.
- M3, the bot: its thinking time is always `movetime` (UCI's movetime overrides wtime/btime): 1–2 s untimed, and with clocks a 50th of its time left plus ¾ of the increment, capped at a quarter of what's left and at three times its untimed time (3–6 s). Its first move of a game sends `ucinewgame`. It declines draw offers (draws on the board still end the game), resigning against it is always yours, a takeback goes back to your move and counts once, and a hint is allowed once per position. The Bot tag reads `[Bot "Stockfish 19, Elo 1800"]`, with the bot side's Elo tag.
- M3, Analyse: the engine is off the first time and remembered per browser. Keys: `e` the engine, `l` previews the best line (a click previews any move of a line; a move made from a preview explores from there), `b` switches Book and Engine, `r` takes the engine back from another window, `i` installs it; `a` and `n`/`p` wait for M4's labels. The live engine is one for every window: the newest window to ask has it.
- Chess.com (decided after M3): `internal/chesscom` reads the public API, which has no stream and no "games since". A sync lists a player's months (`Archives`), fetches the ones after the last month it finished plus that month again (`ToFetch`), and dedupes by id; answers are cached on Chess.com's side ("at most once every 24 hours", its docs say), so a new game can show up to a day late. Requests go one at a time (parallel ones get 429), a 429 is waited out (Retry-After, else 2 s doubling, 3 tries), and every request names the app (`UserAgent`: the app and its version). Chess.com doesn't require a contact in it (one only means it tries to get in touch before blocking an app), and for now no personal information leaves the app: no username, email or other contact in any request. Decided in M5 planning: Lichess asks every request for "a User-Agent header with your app URL or contact", so from M5 the User-Agent carries the app's repository URL, plus a contact email when the user sets one in Settings (optional, explained there, empty by default); the same header goes to Chess.com. The PGN has clocks, no evals. A game is mapped to the same tags as a Lichess one (`Variant`, `EricsCastleRated`, `EricsCastleEnding`, `EricsCastleTournament`: the tournament's name from its address, or a team match's, asked for once). Chess960 and other variants are refused, like every PGN.
- M4, analysis: `internal/analysis` (pass, Lichess win %/accuracy with its +1 uncertainty bonus, scalachess's Divider for the phases, labels, a performance estimate, annotated PGN, the queue). Accuracy is also given per phase (opening, middlegame, endgame) and a ≈ performance rating per side. Classify differs from the table below: Brilliant needs winBefore ≤ 90 (not 97) and counts a piece left en prise; Great needs a gap of 20 (not 10), winAfter ≤ 90, and is never a way out of check or an immediate recapture. A bot move stops the analysis search in flight (the position is searched again after), rather than waiting between plies. Auto-analyse is on by default. Games that can't be analysed (variants, broken files) are marked and left out of the counts.
- M4, UI: every label mark is a dot everywhere (no Vopus shapes), opening into the glyph square when active. The eval graph sits in the board column under its controls, with phase bands (and their accuracy), a move-time chart and a Win % / Eval axis (`v`); there is no per-move accuracy strip. Edit position moved from `p` to `o` (`n`/`p` are the slips). The library has your accuracy over time, spaced by game rather than by date.
- M5, routes: players are `/api/players[/{site}/{name}[/sync]]` and `POST /api/sync` (sync all), for both sites, rather than `/api/lichess/users`. Progress is the socket's `{t:"sync"}` message (a SyncState), not `job`. Syncs run when asked (Sync, Sync all, and a player's first when added), not at start-up.
- M5, Go: the sync is `internal/syncer` (one at a time for the whole app); the User-Agent is `internal/useragent`. The Lichess stream resumes by itself after a 429 or a dropped connection, from the last game's own millisecond (games passed over by id), so games created in the same millisecond aren't lost. Chess.com has no "waiting" state: its short 429s are waited out without telling the app.
- M5, analysis: synced games are left out of auto-analyse in bulk (start-up, the watcher, turning it on): an account can bring 10k+ games. A player's first sync queues none; later syncs queue their newest 20. Analyse all with the Source filter does the rest when asked.
- M5, UI: the Players aside is `web/views/players.js`: Lichess and Chess.com side by side, each row with title, name, three ratings (fixed order: bullet, blitz, rapid, …), games, "synced … ago", Sync/Stop and remove; the progress line under a row (Lichess has no total, so it moves rather than fills; Chess.com fills by month; a 429 drains to the minute). `+ Player` has "It's me" (adds the name to Your names). Keys `+` and `U`. The contact email is in Settings (`E`).
- M5, revised before merging (the Sync tab): the Library's Players aside became a **Sync** tab (Library, Play, Analyse, Sync, Guide, Settings; keys 1–6) with three sections: Lichess sign-in (a placeholder until M6), **Live sync** (the M5 players, each with "Sync when the app starts", `auto`, on by default; with none, two fields for your own usernames) and **Other games**. The contact email moved there from Settings.
- M5, Other games: not a sync but a search of one player's games on one site (Lichess and Chess.com only list games per player), newest first, at most 1000 results, kept in memory until the next search (`internal/search`). Lichess is asked for the dates, speeds, rated and opponent; the opening (ECO or name words, suggestions from the whole openings list), a position reached at any ply (set on a board or pasted as FEN; transpositions count) and both ratings are checked in the app. Results are ticked and added (to auto-analyse too); a row previews the game. A search pauses a running sync of its site, which resumes after (`syncer.Hold`). The explorer's top games by position come in M6, when there's a token.
- M5, the Library: rows can be ticked (shift for a range, all matching through `/api/library/ids`), then favourited, unfavourited or deleted; a star per row and in Analyse (`s`); Favourites is a filter. Favourites live in library.json's `games`. A game of an account in Live sync can't be deleted (an info toast says to remove the account from Live sync first; its games then can be). Keys moved: `x` ticks in the Library (cancelling the queue is `q`), `f` favourites (the search is `/`).
- After M5 (the user-flow changes): the tabs are **Explorer** (the Sync tab renamed), Library, Analyse, Play, **Progress** (a placeholder for statistics to come) | Guide, Settings, keys 1–7; the app still opens on the Library, and `#/sync` goes to `#/explorer`. When the tabs don't fit on one row beside the name and `#top-mid`, they move to a second, sideways-scrolling row (measured in app.js). Analyse keeps its place (the game and move, or the free board's moves and variation, and the board's side) while you're on other tabs and across a reload of the tab; **New analysis** (`z`, an outlined button at the top right of the side column, above Moves) resets it. The Library keeps its place too (rows loaded, cursor, scroll, filters), in memory. Analyse's eval graph and game summary are one **Game analysis** section under the board: Quick / Standard / Extensive (the `analysisPreset` setting, so auto-analyse follows; `deep` is shown as Extensive, `q` steps it) and the Analyse button above the graph, the summary and the export row below; **Explore other games from this position** (`w`) opens `#/explorer/position/<site>/<FEN>`, which searches your Live sync account on that site's games from the board's position (with no account there, it asks whose games).
- Home: the title page is its own view (`#/home`, the one the app opens on, `0` and the name in the top bar), no longer above the Library; the castling plays on arrival and again on the name. The Library's selection bar has **Analyse selected** (`a` with games ticked).
- After M5, **Progress** (the tab's placeholder made real; ARCHITECTURE.md rules 59–64): one answer from `GET /api/stats/progress`, counted from the index's rows and each game's cached Facts (no game file opened but the galleries' few positions); you, one account (tabs, `y`) or the games played here; filters for speed, side, rated and dates in the address. The career card (games, W/D/L, each rating with its 90-day change, sparkline and distance from its peak, streaks); the rating's journey (one line per site and speed, eras found as climbs, plateaus and slumps, new highs as flags, the peak and the deepest fall); a calendar year, the hours as a punchcard, the score by place in a session and the tilt meter; a sunburst of your moves, the openings over time as a stream, the openings' table (flagging ones you leave the book well in but lose), leaving the book; expected against actual score, the opponents' ratings (a canvas), rivals with a nemesis and a favourite, upsets; the flow from move 20 to the result, conversion and saves, what lost the losses (a waffle), how games end (a butterfly), how long they last; accuracy month by month per phase, where errors come (a heat grid), labels then and now; the clock (short of time, flags, where the time goes, the panic curve); a style radar, castling and the mating pieces; brilliant moves and mates as small boards, milestones, the engines' ladder; the year in review and then and now. Lichess's own evaluations stand in for our analysis wherever only win % is needed, which made the flow and the losses' causes real for z_sl's 1,830 games Lichess analysed (9 had ours). Analyse takes `#/analyse/<id>/<ply>`. The index cache is version 6.
- M5, tried for real: syncing z_sl (12,171 Lichess games) took about 8½ minutes anonymously: 12,169 added and 2 variants skipped; syncing again took no time and added nothing.
- M6, Step 1 (Lichess sign-in): signing in starts with a **POST** from the page (`/api/lichess/login`), not a link, because the redirect URI must be the browser's own address (the request's `Origin`) rather than the server's idea of its scheme: through Tailscale serve the outside is HTTPS and the inside plain HTTP. The pending PKCE verifiers and states live in memory (10 minutes, one use, 8 at most), the callback always answers 303 to `/#/explorer/signin/<outcome>`, and the token is `auth.json` (0600) in the data folder, never sent to the browser: `GET /api/lichess/account` gives an AccountView. Every Lichess client carries the token, and a 401 marks the sign-in invalid (saved), tells every window and makes later clients anonymous. Signing in adds the account to Live sync and Your names; signing out revokes it and removes the file, keeping both. The consent page is `<base>/oauth`, so the e2e fake serves it under its own `/lichess`.
- M6, Step 2a (the explorer and the Book tab): signed-out users get **Masters** statistics too (the plan had only the offline opening's name when signed out), since `/masters` needs no token; Lichess's own database is the second choice, refused with a sign-in line until signed in. The server proxies both (`/api/explorer`), caching answers for 30 days in `cache/explorer/`, sharing identical fetches, asking one at a time and waiting a minute after a 429. The Book tab's switch is `m` (remembered per browser), its Lichess speed and rating chips are remembered too, and a move's row plays it (hover draws it as an arrow). Top games link to lichess.org in 2a; opening them in the app is 2b, and the fair-play lock is Step 3.
- M6, Step 2b (top games in Other games): the search gained a second kind (`kind: top`): the explorer's games from a position, masters or Lichess (its speeds and rating bands), fetched as imports would be (a masters game's PGN by id through the explorer's cache; Lichess's in one export by id), in the explorer's order, top then recent with duplicates dropped. Each result carries the explorer's id (`ref`) and list (`list`), so a Book tab game opens `#/explorer/top/<db>/<FEN>/<ref>`, which searches once and previews it (the address is replaced, so a reload doesn't search again). The form's mode and database are remembered, and its Lichess filters are the Book tab's. A Lichess top search is refused with the Book tab's sign-in line until signed in. The Book tab's game rows are now links into the app for both databases (no more lichess.org link). The fair-play lock is still Step 3.
- M6, Step 3 (the event stream and the fair-play lock), as built: signed in, the server holds Lichess's one event stream and a set of the games in progress, resynchronised from `/api/account/playing` on every reconnect, kept while the stream is down, and cleared on sign-out or a refused token; every change is broadcast. While the set isn't empty the server refuses the explorer, hints, the bot's move and live analysis, stops a running live analysis, and holds the analysis queue's gate (its state says `paused: "fairplay"`); the top bar says why in every window, and Analyse, the Book tab and Play follow. The lock was built before live play, and already works for games played on lichess.org (the event stream sends them): the plan's fallback sync and its 15-minute lock aren't needed.
- M6, Step 4a (the live games' server half), as built: every `compat.board` game in the event stream's set gets one Board API game stream (at most 8, real-time before correspondence), its newest state kept and pushed to every window as `lgame`; a broken stream reconnects with back-off (30 s at most, a minute after a 429), a 401 marks the sign-in invalid, a 404 stops it, a game leaving the set keeps its stream for 15 s, and a finished game's state is kept 10 minutes. `GET /api/lichess/games` gives the views (`boardView`: the game, players, moves, clocks, offers, status, stream and saving), and `POST /api/lichess/games/{id}/{action}` proxies move (with an optional draw offer), resign, abort, draw, takeback, claim-victory and claim-draw: 204, 409 with Lichess's text, 401, 429, 404, 400 or 502. The browser half (the live board in Play) is a later step. Finished games are saved in the background as `li-<id>` with source `lichess:<account>`, triggered by the stream's finished status or by any game leaving the set (website and bullet games too), skipping aborted and noStart, retrying the export after 2, 5, 10 and 30 s, then refreshing the index and queueing auto-analysis; the result is `saved`/`saveError` in the view and an `lgame.saved` message for every window. Unlike the plan's `/game/export/{id}`, the export is the existing `POST /api/games/export/_ids` by id, which the app already used for top games, with the account as its source. The e2e fake Lichess now plays a scriptable live game (stream, actions, a state control, export) and `livegame.test.js` drives the API end to end.
- M6, Step 4b (the live board in Play), as built: the server's `boardView`s live in the browser as `S.lgames` (with each view's arrival time, so Lichess's clocks can be aged by `age`), kept by the socket's `lgame`, `lgame.gone` and `lgame.saved`; `#/play` opens a game in progress instead of the local one or the setup (the address becomes `#/play/lichess/<id>`), the setup sheet gives way when one starts, and a local game stays. A new game toasts with Play it here (not the ones a fresh connection sends, for 2 s after each open), and the fair-play card gets the same link. `views/playlive.js` draws the board with our colour at the bottom: our move is optimistic (pending until the stream has it, a 409 going back with a toast), a premove is held while it's the opponent's turn (`Board.premove`, a blue highlight) and sent when it is legal after their reply, the clocks count down from Lichess's times (only after two plies, never ending locally), draw and takeback offers show Accept/Decline, Abort/Resign/Draw/Takeback/Claim victory/Claim draw follow the state, and the end shows the result card with Saving… → Analyse, Open on lichess.org, New game and Library. No engine or book is offered (the fair-play lock is on). Deviations and choices: a premove promotes to a queen (there is no menu while it's the opponent's turn); Abort goes at once while Resign asks; there is no Rematch (the plan's later step); and `claimWinIn: 0` now survives the server as 0 (it was dropped as "none"), so Claim victory shows as soon as Lichess allows it.
- M6, Step 5 (starting games), as built: Play's setup has the opponent Lichess with four routes, Seek a game, Challenge a player, Open challenge and Lichess AI, each with Lichess's speed rules (the time list notes each choice's speed and disables what the route can't take, saying why; bullet becomes Play on lichess.org). The server holds a real-time seek's and a real-time challenge's streamed answers (closing them cancels them), resyncs the lobby from `GET /api/challenge` on each event stream connection, and follows the stream's challenge events; the browser shows waiting lines with Cancel, incoming challenges as cards on every view (Accept / Decline with reasons; Accept on lichess.org for bullet or a variant), opens the game it started by itself, and offers Rematch on a finished live game (a challenge to the same player, or a new AI game, with the other colour). Open challenges were checked on lichess.org (2026-12-05): `POST /api/challenge/open` makes one with no players, and the account takes its seat with `POST /api/challenge/{id}/accept?color=white|black`, after which it is the account's outgoing challenge (no destUser), lasting 24 h; the friend opens the other colour's link. Not checked: a friend joining (expected: the game id is the challenge id, as for any challenge), `keepAliveStream`'s first line (bare or wrapped: both are read), and whether outgoing challenges come on the event stream (our own answer puts them in the lobby either way). Choices: the correspondence seek can't be cancelled from the app (Lichess has no such call), so its line links to lichess.org; a held challenge is cancelled after 10 minutes unanswered; the AI level is a dropdown (`l`), as 1–7 are the tab keys.
- M6, Step 6 (games played on lichess.org), as built: the event stream already brought website games into the lock and the save (Steps 3 and 4a); this step adds what the user sees and the fallback. A website game's time control is asked for once (`GET /game/export/{id}`, as the event stream doesn't carry it), the top bar and Play's setup say "Playing on lichess.org · 1+0 vs …", and every saved game toasts "Game against … saved · Analysing" with Open (the server's `lgame.saved` now says whether auto-analysis queued it, and the opponent). The fallback is the handoff: following a link to play on lichess.org holds the lock until the stream reports the game, a sync finds it, 15 minutes pass, or the user says I'm not playing; meanwhile the server syncs the account every 2 minutes, and a window regaining focus asks for a sync. Unlike the plan, the server (not the browser) runs the 2-minute sync, so it goes on with no window open; and the lock is held from the click, not only once a sync finds the game.
- M6, Step 7 (tests and docs), as built: the README's status, the Guide's Playing on Lichess card (en/de) and this table were brought up to date; correspondence games keep the fair-play lock on until they end (decided, matching Lichess's rule). Tests: the plan's list was checked against what Steps 3–6 had already added (reconnects, refused moves in Go and in the browser, clocks, offers, a game ending during a gap, the seek held and cancelled, the speed rules per route, the website game, the lock, the setup and a scripted game); one test was added for a correspondence game holding the lock, app-played or website-played. Two fixes came out of it. The fake Lichess (`test/e2e/fakesites.js`) kept its games, seek and challenges in module state across groups, so a game livegame or livestart left in progress locked the next groups' servers: book and topgames (the Lichess explorer refused) and livestart (Play opened the old game) failed only in a full run; each `start()` now resets it. And a seek whose stream closed before its game's `gameStart` was read waited the full 2 s grace before ending, showing a stale Seeking line (and blocking another seek) meanwhile; the grace now ends when the game arrives (`TestSeekClosedBeforeGameStart`).

## Risks to settle early

- **macOS and the downloaded Stockfish.** Files fetched by our own HTTP client get no quarantine flag, so Gatekeeper shouldn't block them. An Apple-silicon binary needs at least an ad-hoc signature (the official build should have one). Fallback: run `codesign -s -` on it after download. M3 builds that fallback in, but was tested on Linux only: try the first-run download on a real Mac before the release.
- **Windows console flashes.** Start the engine with `CREATE_NO_WINDOW`, behind a build tag (done in M3, `proc_windows.go`; still to see on a real Windows machine).
- **Brilliant and Great tuning.** These are heuristics. Build a fixture set of known brilliancies and non-brilliancies in M4 and tune against it.
- **Lichess API details.** The rate limits and token scopes in Part 2 need checking against `lichess.org/api` when M5 starts (third-party docs disagree).
- **The Pi as a dev machine.** Go isn't installed yet: install the arm64 tarball to `/srv/work/opt/go`. Stockfish's `linux-arm64-universal` build runs on the Pi for development. The bot and analysis will be slower there than on Eric's computer.

---

# Part 2: technical plan

## Repository layout

Mirrors MotherGoose:

```
cmd/ericscastle/        main.go: flags, banner, open browser, shutdown; os_windows.go (console hold)
internal/
  store/                everything on disk: games (PGN), analysis (JSON), library.json, trash, atomic writes
  pgn/                  PGN read/write/normalise, multi-game split, dedupe key (wraps CorentinGS/chess)
  index/                in-memory library index, query/filter/sort, cached index file
  openings/             embedded CC0 openings list -> EPD map: name, ECO, is-book
  engine/               Stockfish install (manifest, download, verify, extract), UCI client, process pool
  analysis/             full-game pass, win%/accuracy, move classification, job queue
  lichess/              OAuth PKCE, user game stream (NDJSON), explorer proxy + cache, rate-limit backoff
  chesscom/             the public API: monthly archives, one request at a time, 429 backoff, the User-Agent
  play/                 current local game autosave, bot move, hint
  server/               routes, guard (Host/Origin/framing), JSON API, WebSocket hub, notifier
web/                    embedded UI, no build step (plain HTML/CSS/ES modules)
  index.html            the one shell; views switch by hash route
  tokens.css            palette + semantic tokens (light/dark), Allo @font-face, sizes, z-ladder
  theme.css             the Vopus controls and surfaces: .bk .do .inl .dd fields, sheets, menus, ask, toast, tip
  app.css               layout of the views
  ui.js                 api(), esc(), keys, toast, tip, menu, ask, sheet, listen() on the WebSocket
  app.js                entry: router, top bar, search, keys list; app{} hooks (no import cycles)
  state.js              the one state object S
  library.js  game.js  play.js  editor.js  settings.js  guide.js
  board/
    board.js            render + input (pointer, keyboard), API: set(position, {animate}), arrows, marks
    anim.js             piece matching (diff), spring easing (CSS linear()), interruptible animations
    arrows.js           SVG arrows and circles (engine, user, hint), draw-in
    pieces.svg          our sprite: 12 symbols
  analysis/
    evalbar.js  graph.js  movelist.js  enginepanel.js  explorer.js
  vendor/chess.js       BSD-2, client-side legality/SAN for play and the editor
  fonts/AlloVariable.woff2 + OFL.txt
scripts/build.sh  scripts/build.ps1
docs/ARCHITECTURE.md  docs/NETWORK.md  docs/PLAN.md
```

**Go dependencies.** Keep this list short, as MotherGoose does:
- `github.com/coder/websocket` (WebSocket)
- `github.com/CorentinGS/chess/v2` (MIT, the maintained fork of `notnil/chess`): PGN, SAN, FEN, legality
- the standard library for everything else (net/http, crypto/sha256, archive/tar+zip, compress/gzip, os/exec)

**Dependency rules** (written into ARCHITECTURE.md):
- `cmd → server → {store, index, analysis, lichess, play} → {engine, pgn, openings}`. Nothing points back up.
- The server never touches the data folder itself: only `store` does.
- `engine` knows UCI only: it knows nothing about games or labels.
- `analysis` turns engine output into labels and is pure apart from the engine interface, so its tests use a fake engine.

## Startup and flags

```
ericscastle                  # 127.0.0.1:8484 (tries the next 10 if busy), opens the browser
ericscastle --port 9000
ericscastle --data D:\chess  # default: "data" next to the binary (MotherGoose's defaultDataDir)
ericscastle --no-browser
```

The banner prints the address and the data folder. If Stockfish isn't installed yet, it says *"Engine: not installed — the app will offer to download it"*.

Shutdown on Ctrl+C or console close does three things:
- stops the engine processes (`quit`, then kill after 1 s);
- flushes pending writes;
- saves the index cache.

When double-clicked on Windows, the console is held open on a fatal error (as MotherGoose's `os_windows.go` does).

## Data folder

```
data/
  config.json                 settings: theme, motion, engine threads/hash, last view, board orientation pref
  auth.json                   Lichess token (0600 perms; never sent to the browser)
  library.json                user metadata: per game {starred, tags[], collections[]}, Lichess users + sync cursors
  games/<id>.pgn              one game per file, standard PGN (opens in any chess program)
  analysis/<id>.json          engine analysis + labels for that game
  play/current.json           the local game in progress (autosaved every move; survives a crash/refresh)
  engine/stockfish-19/        the extracted binary + engine.json {version, asset, sha256, path}
  cache/index.json            header index with file fingerprints (rebuilt if missing/stale)
  cache/explorer/<hash>.json  explorer responses (TTL 30 days)
  trash/<stamp>-<id>/         deleted games + their analysis, kept 30 days (MotherGoose rule)
```

**Game ids** come from the source, which makes dedupe automatic:
- `li-<lichessId>` for Lichess games (also when one is pasted, from its Site tag). If both players are synced, the game is stored once.
- `cc-live-<n>` and `cc-daily-<n>` for Chess.com games (also when one is pasted, from its Link tag), the same way.
- `pl-<yyyymmdd>-<6 random>` for games played locally.
- `im-<12 hex of sha256(normalised movetext + White + Black + Date)>` for imports. Importing the same PGN twice reports a duplicate.

**PGN headers** carry everything the index needs. Seven Roster tags, plus:
- `TimeControl`, `WhiteElo`/`BlackElo`, `ECO`/`Opening`, `Termination`, `Site`, `UTCDate`/`UTCTime`;
- our own headers, which other programs ignore: `[EricsCastleSource "lichess:<user>|local|import"]`, `[EricsCastleEnding "resignation"]` (local and synced), `[EricsCastleRated "true"]` and `[EricsCastleTournament "<arena>"]` (synced, from the API's JSON: `internal/lichess`), `[Variant]`, `[FEN]`/`[SetUp]` for custom starts, `[Bot "stockfish 19 elo 1800"]`, `[Hints "2"]`, `[Takebacks "1"]`.

Clocks are stored as `{[%clk 0:04:58]}` comments (the standard Lichess form). Lichess server evals (`[%eval 0.32]`) are kept when present.

**Writes** are atomic: temp file, fsync, rename, then fsync the folder (`writeAtomic` from MotherGoose). `library.json` changes all go through `updateLibrary` (read-modify-write under a mutex, with a broken file set aside rather than failing), the same as MotherGoose's `updateMeta`.

**The index.** At start, `cache/index.json` is loaded. Every `games/*.pgn` is then checked by (size, mtime), and only changed files are re-parsed, headers only. 20k games take well under a second. Each entry holds:
- id, white, black, Elos, result, date, speed (from TimeControl), ECO/opening, source, ply count, termination;
- whether the game has analysis, and the accuracy per side;
- a `positions` set: Zobrist hashes of the first 30 plies. This makes "games reaching this position" a cheap later feature.

A file dropped into `games/` by hand is picked up by a 2 s watcher (MotherGoose's `Watch`).

## Server and API

As in MotherGoose:
- Every route goes through `guard` first: Host header must be `localhost`/`127.0.0.1`, the Origin must match on any non-GET, and the page may not be framed.
- JSON errors are readable sentences: the store wraps `ErrNotFound`, `ErrInvalid` and `ErrExists`.
- A change to data broadcasts `changed`, gathered by a notifier within 150 ms.

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/library?q=&player=&colour=&result=&speed=&eco=&source=&analysed=&from=&to=&sort=&offset=&limit=` | page of index rows + total + facet counts |
| GET | `/api/games/{id}` | headers, plies `[{san, uci, fen, clock, comment}]`, opening per ply, analysis if any |
| POST | `/api/games/import` | body: PGN text (or multipart files) → `{added[], duplicates[], errors[{game, line, message}]}` |
| PATCH | `/api/games/{id}` | starred, tags, collections, comment edits |
| DELETE | `/api/games/{id}` | to trash; `POST /api/trash/{stamp}/restore` puts back |
| POST | `/api/games/{id}/analyse` | `{preset: quick/standard/deep}` → job id; progress over WS |
| POST | `/api/analyse-all` | queue every unanalysed game in the current filter |
| DELETE | `/api/jobs/{id}` | cancel |
| GET | `/api/openings?fen=` | name/ECO/book for a position (the game payload already includes them) |
| GET | `/api/explorer?db=masters\|lichess&fen=&speeds=&ratings=` | Lichess explorer proxy (token added server-side, cached) |
| GET/POST | `/api/engine` / `/api/engine/install` | status (installed, version, path, CPU) / start download; progress over WS |
| GET/PATCH | `/api/settings` | config.json |
| GET | `/auth/lichess/login` → `/auth/lichess/callback` | OAuth PKCE (below) |
| POST | `/api/lichess/logout` | revoke + delete token |
| GET/POST/DELETE | `/api/lichess/users[/{name}]` | the synced usernames |
| POST | `/api/lichess/users/{name}/sync` | start an incremental sync; progress over WS |
| GET/PUT/DELETE | `/api/play/current` | the game in progress |
| POST | `/api/play/bot-move` | `{fen, moves[], elo, wtime, btime, inc}` → `{uci, san}` |
| POST | `/api/play/hint` | `{fen}` → `{uci, pv}` |
| POST | `/api/play/finish` | writes the PGN into `games/`, returns its id |

**One WebSocket, `/ws`,** for everything live.

Client to server:
- `{t:"live.start", fen, multipv:3}`
- `{t:"live.stop"}`

Server to client:
- `{t:"live.info", fen, depth, nps, lines:[{uci[], san[], cp|mate, wdl?}]}`, throttled to 10/s;
- `{t:"job", id, kind:"analyse|sync|install", done, total, msg}`;
- `{t:"changed"}`.

The rest of the app works without the socket. It reconnects on wake, as `listenEvents` does in MotherGoose.

## Engine: install, UCI, pool

**Manifest.** `internal/engine/manifest.go` is pinned to the release. Each entry maps `GOOS/GOARCH` to an asset name and its sha256, taken from the release API's `digest` field at the time we pin:

| Target | Asset (sf_19) |
|---|---|
| windows/amd64 | `stockfish-windows-x86-64-universal.zip` |
| windows/arm64 | `stockfish-windows-arm64-universal.zip` |
| darwin/arm64, darwin/amd64 | `stockfish-macos-universal.tar.gz` |
| linux/amd64 | `stockfish-linux-x86-64-universal.tar.gz` |
| linux/arm64 | `stockfish-linux-arm64-universal.tar.gz` |

**Install** runs these steps:
1. Download into a temp file in `engine/`, streaming progress over WS.
2. Verify the sha256; on a mismatch, delete the file and show an error.
3. Extract only the executable, with zip-slip protection.
4. `chmod 0755`. On macOS, run `codesign -s - --force` if it won't start.
5. Run a smoke test: start the engine, send `uci`, expect `uciok` and `id name Stockfish 19`.
6. Write `engine.json`.

Settings also allows **"Use my own engine…"**: a path to any UCI engine, for people who are offline or have another build.

**UCI client** (`engine/uci.go`):
- `Start(path)` runs `exec.Cmd` with stdin/stdout pipes, a reader goroutine that parses lines into typed `Info` and `BestMove`, and a writer.
- `SetOption`, `NewGame`, `Position(fen, moves)`, `Go(ctx, limits) <-chan Info + BestMove`, `Stop`, `Quit`.
- Cancelling the context sends `stop` and waits for `bestmove`, because UCI requires every `go` to be answered before the next one.
- Every engine process is serialised through one goroutine. A dead process is restarted and reported.

**Pool**: two processes, started lazily and stopped after 5 minutes idle.
- **live**: the engine panel and hints. `MultiPV 3`, `go infinite`, restarted on each new position (debounced 120 ms while stepping fast).
- **work**: game analysis jobs (a serial queue) and the bot. The bot gets priority: a bot move pauses the analysis job (stop, play, resume at the same ply).
- Threads default to `NumCPU-1`, split live 1/3 and work 2/3 while both run. Hash is 256 MB by default (Settings: 64 to 2048 MB).
- On Windows: `SysProcAttr{HideWindow: true, CreationFlags: CREATE_NO_WINDOW}`.

**Bot**:
- Settings: `UCI_LimitStrength true`, `UCI_Elo N`.
- Thinking time with clocks: `wtime/btime/winc/binc`. Without: `movetime` 1–2 s.
- Every bot move waits at least 600–1200 ms (randomised), so it feels like an opponent rather than an instant reply.
- The Elo picker is a slider from 1320 to 3190 with named stops: Club 1400, Strong club 1800, Expert 2100, Master 2400, Super-GM 2750, Max 3190.

## Analysis: pass, win %, accuracy, labels

**Game pass** (the `work` engine):
- `ucinewgame`, then for each position from ply 0 to N: `position fen <start> moves …`, then `go nodes X` with `MultiPV 2`.
- Presets: Quick 250k nodes (about 0.3 s per position on a laptop), Standard 1M (the default), Deep 4M.
- Store per ply: best 2 lines (uci PV, cp|mate, depth).
- Mate scores are converted for maths as `cp = sign × (10000 − 10 × mateIn)` and shown as `M5`.
- Book plies still get evaluated (cheap), so the graph is complete.

**Win %** for the side to move, the Lichess formula:
`win(cp) = 50 + 50 × (2 / (1 + e^(−0.00368208 × cp)) − 1)`, with cp clamped to ±1000.
`loss = winBefore(mover) − winAfter(mover)`, where *after* is the next position's eval from the mover's side.

**Accuracy**, also Lichess's open method:
- per move: `acc = clamp(103.1668 × e^(−0.04354 × loss) − 3.1669, 0, 100)`;
- per game and player: the mean of the volatility-weighted mean and the harmonic mean of those moves.

**Labels**, decided in this order (the first match wins):

| Label | Glyph | Colour | Rule |
|---|---|---|---|
| Book | ▦ | violet | the position after the move is in the openings list (or the masters explorer has ≥ 5 games), and every earlier move was book |
| Brilliant | !! | cyan | see below |
| Great | ! | blue | played = engine best, **and** best − second-best ≥ 10 win %, **and** winAfter is between 10 and 97, **and** it isn't a plain recapture on the square just captured on |
| Miss | ✗ | pink | the opponent's last move lost ≥ 10 win %, **and** this move gives back ≥ 5 of it relative to the best move, **and** loss < 20 |
| Best | ★ | green | played = engine best (or loss < 0.5) |
| Excellent | ✓ | ink | loss < 2 |
| Good | · | faint | loss < 5 |
| Inaccuracy | ?! | orange | loss < 10 |
| Mistake | ? | orange (filled mark) | loss < 20 |
| Blunder | ?? | red (`--del`) | loss ≥ 20 |

**Brilliant** needs all of the following:
1. Loss ≤ 2: best or practically best.
2. **A real sacrifice.** After the move, the mover's material falls by ≥ 2 points relative to before the move. It is measured along the engine PV over the next 4 plies, and the deficit is still there at the end of that window. Either the moved piece hangs (static exchange < −1), or a piece is left en prise and the opponent's best reply takes it.
3. **Not forced.** The second-best move doesn't sacrifice similar material (otherwise every move loses material and this one isn't special).
4. winAfter ≥ 45 (the sacrifice is sound) and winBefore ≤ 97 (not already completely winning).
5. Not a promotion. Nothing in the first 8 plies of a game.

These thresholds are named constants in `analysis/classify.go`, with comments citing where each comes from. `classify_test.go` holds **fixture positions**: famous brilliancies (e.g. Byrne–Fischer 1956 …Be6, Kasparov–Topalov 1999 Rxd4), plain trades that must *not* be brilliant, only-moves, and misses. Tuning happens against those fixtures.

**Saved analysis** goes to `analysis/<id>.json`:
```json
{ "engine": "Stockfish 19", "preset": "standard", "nodes": 1000000, "created": "…",
  "accuracy": {"white": 87.4, "black": 72.1},
  "counts": {"white": {"brilliant":0,"great":1,"best":14,"…":0}, "black": {}},
  "plies": [ {"ply":1, "eval":{"cp":24}, "win":52.2, "best":["e2e4","e7e5","g1f3"],
              "second":{"uci":["d2d4"],"cp":18}, "label":"book", "loss":0.0} ] }
```
**Lichess server evals**, if present in a synced game, give an immediate graph and Inaccuracy/Mistake/Blunder before any local analysis. They are marked "Lichess analysis" until a local pass replaces them. Brilliant and Great need MultiPV 2, so they appear only after a local pass.

## Openings and the explorer

**Offline openings.** `internal/openings` embeds Lichess `chess-openings` (CC0, about 3.5k lines, TSV a–e). At start, each line's moves are replayed into a map `EPD → {eco, name}`. Every game ply is looked up by EPD, which catches transpositions. The deepest named position gives the game's opening. The game payload carries the name per ply, so the board header changes as the game goes on ("Sicilian Defence → Najdorf Variation").

**The explorer.** When signed in, `/api/explorer` proxies:
- `https://explorer.lichess.ovh/masters?fen=…`
- `…/lichess?fen=…&speeds=…&ratings=…`

with `Authorization: Bearer <token>`. Responses are cached on disk by (db, fen, filters) for 30 days, and requests are debounced while stepping.

The **Book panel** shows, for each move: games, White/draw/Black bars (three ink tones, no colours), average rating, and the top games. Clicking a move plays it on an analysis branch. When signed out, the panel shows the offline name and a quiet `[ Sign in to Lichess for move statistics ]`.

## Lichess sign-in and sync

**OAuth PKCE.** Lichess accepts unregistered public clients.
1. `/auth/lichess/login` creates a `code_verifier` (kept in memory for 10 minutes) and the S256 challenge.
2. It redirects to `https://lichess.org/oauth?response_type=code&client_id=ericscastle&redirect_uri=<origin>/auth/lichess/callback&code_challenge_method=S256&code_challenge=…&scope=…&state=…` (scopes in [Lichess account and live play](#lichess-account-and-live-play-m6)). `<origin>` is the address the browser is using (scheme and Host of the login request), not `localhost`: on the Pi the app is reached as `https://zak-pi.tail7fcff9.ts.net:8484`, where the browser's `localhost` is the laptop. The callback checks `state` and must send the same `redirect_uri` to the token exchange.
3. The callback exchanges the code at `POST https://lichess.org/api/token`.
4. The token is saved to `auth.json` (0600). Tokens last about a year and cannot be refreshed, so a 401 shows "Sign in again".
5. Logout calls `DELETE /api/token` and removes the file.

**Sync** for each username in `library.json`:
- `GET https://lichess.org/api/games/user/{name}?since=<cursor+1>&sort=dateAsc&pgnInJson=true&clocks=true&evals=true&opening=true`, with `Accept: application/x-ndjson` and the token if signed in.
- The response streams line by line. Each game is written to `games/li-<id>.pgn` as it arrives (skipped if it already exists), and the cursor (`createdAt`) is saved every 50 games. An interrupted sync therefore resumes where it stopped.
- Progress (`n games, latest date`) goes over WS. The library refreshes on `changed`, at most every 2 s during a sync.
- One stream at a time. On HTTP 429, wait 60 s and retry (Lichess's documented rule), and say so in the progress line.
- A first sync of a big account (10k+ games) takes a few minutes, which is shown as a progress line drawing in under the user's row.
- When the user is added, the app checks they exist (`GET /api/user/{name}`) and shows their ratings.

## Lichess account and live play (M6)

M5 syncs without signing in. M6 adds the account: sign-in, the explorer, and playing Lichess games live from the app. Facts below are from the Lichess OpenAPI spec (`lichess-org/api`, December 2026). The points it left open were checked against the live site with a real account (z_sl) on 2026-12-05 (Step 0); each says *Checked*.

**Sign-in.** OAuth PKCE as above, with scopes `board:play challenge:read challenge:write`. Lichess accepts unregistered clients ("choose any unique client id"), S256 only, tokens last about a year with no refresh, and `DELETE /api/token` revokes. *Checked:* an unregistered client `ericscastle` with an HTTPS, non-localhost redirect (the Tailscale address) is accepted, and the exchange returns `{token_type: Bearer, access_token, expires_in: 31536000}` (its `refresh_token` reads `invalid_…` and can't be used). The explorer: `/masters` answers with no token; `/lichess` gives 401 without one and 200 with ours, so the play scopes are enough and no extra scope is needed. `POST /api/token/test` lists a token's scopes and expiry. Signing in adds the account to the Lichess players and to Your names, and its syncs use the token (30 games/s, 60 for your own, against 20 anonymous).

**What the Board API allows.** "Time controls: Rapid, Classical and Correspondence only. For direct challenges, games vs AI, and bulk pairing, Blitz is also possible." No bullet at all. And: "Engine assistance, or any kind of outside help, is forbidden."

**Speeds.** Lichess names a game's speed from its estimated length, minutes × 60 + 40 × increment seconds: under 30 s ultraBullet, under 180 s bullet, under 480 s blitz, under 1500 s rapid, then classical (*Checked* with open challenges, created and cancelled: 2+1 = 160 s bullet, 1+3 and 3+0 = 180 s blitz, 7+0 blitz, 8+0 rapid, 24+0 rapid, 25+0 classical). So 8+0, 7+2 and 5+5 are rapid and can be sought in the lobby, though they play like blitz. The Play setup shows the speed Lichess will give the chosen time and greys out what a route can't take, saying why.

**Starting a game** (Play → opponent: Lichess). Three routes in the app, and one out of it:
- **Seek** (`POST /api/board/seek`), rapid and slower only: presets 8+0, 7+2, 10+0, 10+5, 15+10, 30+0, 30+20, or custom (refused under 480 s); rated or casual, a rating range, colour; correspondence 1–14 days. The seek is held open while waiting (closing it cancels), shown as a waiting line with Cancel.
- **Challenge a player** (`POST /api/challenge/{name}`), blitz and slower: presets 3+0, 3+2, 5+0, 5+3 beside the rapid ones, rated or casual, colour. A sent challenge waits as a line with Cancel; a decline shows its reason. Incoming challenges arrive on the event stream as a toast with Accept / Decline (a bullet one offers Accept on lichess.org instead). *Checked* in Lichess's source (`lila`, `Game.isBoardCompatible`): a game is Board-API-playable when it is rapid or slower, or blitz and its source is AI, Friend or API, and every game made from a challenge, open ones included, has source Friend (`ChallengeJoiner`). So an open challenge allows blitz: a fourth button, Copy link. But an open challenge has no challenger: its creator isn't seated, and both players join by its link (`urlWhite`, `urlBlack`). How the app's own account takes a seat (accepting it through the API, or `users=` naming both players) is to be tried when it's built.
- **The Lichess AI** (`POST /api/challenge/ai`), levels 1–8, blitz and slower.
- **Bullet: Play on lichess.org.** The Board API can't play bullet, so the setup's bullet presets (1+0, 2+1) become one button that opens lichess.org in the browser, and the game is played there. The app follows it from the event stream and takes the game in when it ends (below). No other way is offered: a BOT account or the site's own socket would break Lichess's rules.
- Games started elsewhere (lichess.org, the phone app) that the Board API may play show up in the app too, so a game can be picked up after a restart or moved from the site to the app.

**Games played on lichess.org.** The event stream sends `gameStart` and `gameFinish` for games of the account played on the website. *Checked:* a casual game against the computer started and finished on lichess.org arrived on the app's event stream as `gameStart` and then `gameFinish` (with `status`, `winner`, the opponent). A 2+1 bullet game against the computer on lichess.org arrived the same way, with `speed: bullet` and `compat: {board: false, bot: false}`: each event carries `compat`, so the app can tell a game it can play from one it can only follow (the bullet handoff). A bullet game against a person wasn't tried; it should arrive the same way.
- While one is in progress the fair-play lock below holds, as for a game in the app. The app shows a quiet line, "Playing on lichess.org · 1+0 vs …", and nothing else.
- On `gameFinish` the PGN is fetched and saved (as below), with a toast: "Game saved · Analysing" and Open.
- The fallback, kept only in case some website games turn out not to reach the event stream (a human bullet game, say), is a sync of the signed-in account when the app's window gets focus back after a handoff, and every 2 minutes while it doesn't (own games export at 60 games/s, so this is cheap). The lock then can't know a website game is running: the Play on lichess.org button turns the engine off until the next sync finds the game, or for 15 minutes.

**The server side** (`internal/lichess`, a `Live` part):
- One **event stream** per token (`GET /api/stream/event`; a second one closes the first), held by the Go server while signed in, reconnecting with backoff. Its `gameStart`, `gameFinish` and `challenge…` events go to every browser window over the WebSocket.
- One **game stream** per game in play (`GET /api/board/game/stream/{id}`): `gameFull` first, then `gameState` (moves, clocks, status, draw and takeback offers), `chatLine`, `opponentGone`.
- Actions go straight through: move, resign, abort, draw offer/accept/decline, takeback offer/accept/decline, claim victory (when the opponent is gone long enough), claim draw. Berserk (arena only) and chat are left out at first.
- Lichess's game is the truth: the board shows what the game stream says. A move made here is shown at once and taken back if Lichess refuses it.
- When a game ends, its PGN is fetched (`/game/export/{id}`) and saved as `li-<id>.pgn`, source `lichess`, so it's in the library at once and auto-analysis takes it like a synced game.

**The board in a live game** reuses the Play view: the clocks come from Lichess (`wtime`/`btime` with the time they were sent) and count down locally between updates, the low-time pulse as in M1, premoves held in the browser and sent when it's your turn, the opponent's name and rating on their strip, and Draw / Takeback / Resign (Abort in the first moves).

**Fair play, enforced by the app.** While a Lichess game is in progress (correspondence included), the engine, hints, the explorer and Book labels are off in every window, and the server refuses live analysis and explorer requests: not just hidden in the UI. Analysis of other games in the queue waits too. Everything comes back when the game ends. A correspondence game keeps the lock on until it ends, which can take days. This is Lichess's rule; breaking it can get the account closed.

**Risks.** The localhost redirect is settled: the redirect is built from the browser's own address (above). The User-Agent is settled too (M5: the repository URL, plus the optional contact email). Testing live play needs a real account: casual games against the Lichess AI are the safe way to test without touching anyone's rating.

**Tests.** An `httptest` fake Lichess for the event and game streams (reconnects, refused moves, clocks, draw and takeback offers, a game ending while disconnected), the seek held open and cancelled, the speed rules per route, a website game's start and finish (lock on, game saved), and the fair-play lock; e2e for the Play setup and a scripted game against the fake.

## Frontend: views

Plain ES modules and HTML-string views. Every data value goes through `esc()`. Each container has one delegated listener. There is one state object, as in MotherGoose.

**Top bar** (sticky, blurred paper):
- **Eric's Castle** on the left; it goes to Home, the title page (on Home already, it plays the castling again). The **Library** tab goes to the games.
- The middle is empty: the library's words search sits at the head of the games.
- Tabs on the right: **Library · Play · Analyse**, then a rule, then **Guide · Settings** (Vopus's set-apart tab).

**Library**:
- **Hero** (as first built; now Home, a view of its own that the app opens on, where the castling plays by itself on arrival and on the name, with no scrolling): the title page, which fills the window on a wide screen (the games fill the next one). The big Allo title (heavy and round, thinning on scroll to wght 180 with a little letter spacing), with a big king (left) and rook (right) over it, each on its own framed square, that castle as you scroll: the title page stays pinned under the top bar for 45% of a screen while the king is picked up and dragged to the rook, the rook hops over it (the two tilting as they pass, motion lines trailing a fast piece), and the pair is put down in the middle. The pieces weigh what the title does: heavy, black with a frame as thick as the title's stems; thin, white with a hairline frame. On a wide screen one turn of the wheel (or a scrolling key) goes all the way: down, the title thins and the pieces castle on the way to the games; up from the games' top, back to the heavy title page, uncastling on the way (the scrollbar and touch go on the way they were going; a scroll nobody made is left alone; a list under the pointer keeps its wheel, and a trackpad still pushing after a step is never held). The app opens on the title page; coming back to the Library otherwise opens the games. Then a one-line summary ("4,212 games · 3 players · last sync 2 h ago").
- **Players** list on the right, like Vopus's pillars: each Lichess user with ratings, `[ Sync ]` and the time of the last sync. A teal `+ Player` box adds a user and asks for sign-in if needed.
- **The head of the games**: `⌕ Search the games  / ` (players, opening, event, site) and `+ Import ⌄`. No "Games" heading: the page says it.
- **Tabs**: `All games · Your games · Other games`, with counts. Your games are the ones played here and any game with one of your names (Settings → Library → Your names) on a side no engine plays. Beside them: who you play as.
- **Filter row**, in the table's column order, each a small label over its control: `DATE` from–to · `PLAYER` (a field suggesting the library's players as you type) · `COLOUR ⌄` · `RESULT ⌄` · `OPENING` (a field suggesting openings; empty, the main families) · `SPEED ⌄` · `SOURCE ⌄` (`ANALYSED ⌄` with M4), and Clear filters.
- **Table** with Vopus's style (hairlines, uppercase faint headers, bold first column): Date · White · Rating · Result · Black · Rating · Opening (ECO) · Speed · Moves · Accuracy. The result sits between the players as each side's score, in solid boxes: green won (1), red lost (0), grey drew (½); the names have no boxes. Your games are plain; everyone else's are grey. No dates or names are bold; an engine's name is marked Bot. Every engine is one player (Stockfish, Lichess AI), its Elo or level in the rating.
  - Accuracy shows as two small numbers, plus label dots when analysed.
  - Paged by 100 with `[ More ]`.
  - Clicking a row opens the game in Analyse. Keys `j/k` move, `Enter` opens.
- **Import**: drop PGN files anywhere (a dashed teal outline, as in Vopus's `.step.drop`) or use `+ Import ⌄` (Paste PGN, Paste FEN, Choose files). A toast reports the result: "38 added · 2 duplicates". Errors open a list naming the game and line.

**Analyse** (the game view):
- **Left**: the board, as big as fits, square, with coordinates in faint Allo. The eval bar sits at its left edge. The player strips above and below show name, Elo, clock at that ply and captured material.
- **Right column**:
  - opening name;
  - the **move list**: two columns, the label glyph after each move, the current move rounded and inked, variations indented and faint;
  - a tab pair **Engine | Book**. Engine shows the top 3 lines with eval/depth, and clicking a line previews it. Book shows the explorer.
  - Below: the label counts per side and accuracy, with `[ Analyse game ]` (an action box) or a progress line while it runs.
- **Under the board and the side column**, across the page: the **eval graph**, then Game analysis, then Game information, each a titled section. While an analysis runs the graph grows left to right with an animated … at its tip, and its labels appear only when it's done. It is a win % area chart that draws in left to right. The notable labels sit on the line as dots in their colours; the hovered and current move's dot opens into the glyph square. The phases are quiet bands with each side's accuracy; under it, a small move-time graph shares its moves and hover. Hovering previews a position, and clicking jumps to it.
- **Keys**: `← →` step, `↑ ↓` or `Home`/`End` go to the start or end, `f` flips, `e` toggles the engine, `a` analyses, `b` opens Book, `n`/`p` jump to the next/previous labelled mistake, `x` turns arrows on/off.
- **Exploring.** Moves made on the board from any position create a variation in memory. `[ Save variation ]` writes it into the PGN as a RAV.

**Play**:
- A setup sheet:
  - opponent: Friend / Bot (with the Elo slider);
  - colour: White / Black / Random;
  - time: None, 3+2, 5+3, 10+5, 15+10, 30+0, or Custom;
  - start: Standard, From FEN, or Board editor;
  - options: takebacks, hints (vs the bot), auto-flip (vs a friend).
- **In game**: the board, clocks (big tabular Allo; under 20 s the clock turns `--del` and pulses once per second) and the move list. Quiet controls: `[ Takeback ] [ Hint ] [ Draw ] [ Resign ]`.
- **When it ends**: a framed result card (Vopus `.ask` style) with **Analyse** (an action box), `[ Rematch ]` and `[ Library ]`.
- The game is autosaved to `play/current.json` every move, so closing the tab or crashing resumes it.
- **Clocks** run in the browser (`performance.now()` plus `requestAnimationFrame`), and the time left is saved with each move.

**Board editor**:
- a piece palette (12 pieces plus an eraser);
- drag pieces on and off the board;
- side to move, castling rights and the en passant square;
- a live FEN field and a legality check via chess.js;
- `[ Play from here ]` and `[ Analyse ]`.

**Settings**:
- Theme: System / Light / Dark.
- Motion: Expressive / Calm / Off.
- Board: coordinates, legal-move dots, auto-queen.
- Engine: version, path, threads, hash, Re-download, Use my own engine, Stockfish licence and source links.
- Lichess: sign in or out.
- Data folder: the path, with Open folder.

## Frontend: the board and its animation

**Structure.** `board.js` builds one container (`aspect-ratio: 1`) with these layers:
1. the squares: one CSS conic/linear-gradient background, with no per-square DOM;
2. a highlight layer: from/to, selected, check, premove, and label badges;
3. pieces: absolutely positioned `<svg><use href="pieces.svg#wK"/></svg>` elements, placed with `transform: translate(x%, y%)`, so movement is GPU-only;
4. an SVG arrow layer;
5. a drag ghost layer.

Each piece element keeps a stable key across positions. This is what makes animated diffs possible.

**The position diff** (`anim.js`), for any jump from position A to B (one ply, or 40 plies with `End`):
1. Pieces on the same square with the same type stay.
2. Vanished pieces are matched to appeared pieces of the same colour and type by shortest distance (greedy). Each match **moves**.
3. Pawns that vanished on a promotion square and a queen/rook/bishop/knight that appeared there **morph** (the pawn glides, then crossfades and scales into the new piece).
4. Unmatched vanished pieces are **captured**. Unmatched appeared pieces **arrive** (navigating backwards brings captured pieces back).

Castling and en passant come out of this naturally.

**Motion presets.** These are CSS custom properties read by JS, and Web Animations API calls with `fill: forwards` that are committed on finish.

| | Expressive (default) | Calm | Off |
|---|---|---|---|
| Move | lift: scale 1.08 + shadow, then glide on a **spring** (CSS `linear()` easing generated from a damped spring, ζ≈0.67 for ~6% overshoot; 0.72 gives only 4%), 260 ms, settle | `--ease`, 200 ms, no lift | instant |
| Capture | captured piece pops (scale 1.15 → 0, opacity → 0, slight rotate) as the mover lands; a small 4-shard burst in faint ink | fade 150 ms | instant |
| From/to squares | the highlight **wipes** in along the move's direction (clip-path inset), the old pair wipes out | crossfade | instant |
| Check | the king's square fills with `--del` under the king, flooding out from the centre (a growing circle clip) | fill fades in | fill |
| Label marks | every labelled move is a small dot in its label's colour (move list, eval graph, everywhere; Inaccuracy a ring); the active move's dot (current, or hovered on the graph) grows into a rounded square with the glyph centred on it, in the move list, on the corner of its board square and on the graph's line, and closes back into a dot as you move on | fades | static |
| Arrows | drawn like a pen: the source piece's outline sweeps round behind a soft gradient front, from where the line leaves and back, then the line grows out to the head and the target ring pops; going, the ring goes, the line un-grows and the outline unwinds; a changed set takes the old arrows off first, then draws the new | shorter sweep, grow and shrink | static |
| Legal-move dots | pop up in a chain out from the picked-up piece (34 ms a square, on the spring) | fade in, 16 ms a square | static |
| Multi-ply jumps | all moves run together, staggered 25 ms by distance | together, no stagger | instant |
| Drag | piece follows the pointer with a slight lag and tilts in the direction of travel (±8°), the target square shows a hairline frame; dropped pieces settle on the spring; illegal drops fly home | no tilt | — |
| Selected piece | Allo-style "rounding": the piece's stroke-linejoin and radius soften and it scales 1.04 | scale only | outline |

**Interruptible, and paced when scrolling fast.** A new `set()` cancels running animations, reads each piece's *current* transform with `getComputedStyle`, and starts from there. Durations shorten when moves arrive a little faster than the animation (`duration = clamp(interval × 0.9, 90, 260)`). Holding `→` repeats every 30–50 ms, though, and restarting every glide that often made the pieces flicker and jitter. So a position that comes less than 150 ms after the last one is drawn in **paced steps** of 90 ms: a step in flight is never interrupted, the newest position waits for it and is then drawn as one diff from where the pieces are (several plies at once if need be), eased with no overshoot, with no lift, pops, shards or wipes, and the badge without its pop. The last position is on the board at most one step after the key is let go; pressing, a key on the board, a move or a flip puts a waiting position down at once.

**Input.**
- Pointer events: drag, or click-click. Legal destinations come from chess.js (faint dots, rings on captures).
- Right-drag draws user arrows. Or right-click a square (a faint ring marks it, and the arrow follows the pointer) and right-click another to place the arrow there; right-click the same square again to mark it. Esc or a left click puts a picked square down. They are in ink; Shift, Alt and Ctrl/⌘ give green, blue and violet.
- Keyboard: a focusable board, arrow keys to move a cursor, `Enter` to pick up and drop.
- Promotion opens a small framed menu on the square (queen first; auto-queen is a setting).

**Pieces.** A custom flat set of 12 SVG symbols in `pieces.svg`:
- white = paper fill with an ink stroke, black = ink fill with a paper inner stroke;
- the line weight matches Allo at 450, with round joins;
- the shapes are geometric and simple, so they read at 24 px (the move list) and at 120 px.

Drawing them is a design task inside M1: sketch, test at sizes, then iterate in both themes.

**Board colours** (tokens):

| Token | Light | Dark |
|---|---|---|
| Light squares | `#fbfaf7` | `#3d3b36` |
| Dark squares | `#d5cebe` | `#1c1b19` |
| Frame | 1px ink hairline | 1px ink hairline |

- Last move: an 8% ink tint plus a hairline. Selected: an ink outline.
- Arrows are thin (the board's 4-unit line weight) with an open chevron head. Each starts at the edge of its source piece, which gets an outline in the arrow's colour (an empty square gets a filled dot), and points at a ring on the target's centre. The user's own arrows are straight; every engine arrow (its lines, hints) is wavy: fixed wavelength and height, straight at both ends. The wave's phase is counted from the source square's centre, so arrows from one square in one direction lie exactly on one another.
- Check: the king's square filled red (`--del`), under the king.
- Engine: each of the top lines' first moves in the same green, graded from faint (mostly transparent) to opaque by win-chance lost; the best on top. Hint: a wavy blue arrow. User arrows and marks: straight, in ink by default (Shift green, Alt blue, Ctrl/⌘ violet), so they read as your own notes and never as a label's colour.

**Eval bar and graph.**
- The bar is ink vs paper. Its height follows win % on the spring, and the number sits at the leading edge in tabular Allo.
- The graph is SVG. The area is split at 50% in two ink tones. The current ply has a vertical hairline. Labelled moves sit on the line as dots in their label's colours (Inaccuracy a ring), and the hovered and current move's dot opens into the glyph square, as in the move list. Under it, a small graph of each side's time per move (square-root time axis) shares its x axis, hairlines and phase dividers.

## Tokens: dark theme

Same roles, inverted paper:

| Token | Dark value |
|---|---|
| `--bg` | `#121211` |
| `--ink` | `#ecebe7` |
| `--ink-2` | `#b3b1ab` |
| `--faint` | `#7c7a74` |
| `--line` | `rgba(236,235,231,.1)` |
| `--fill` | `#1b1a18` |
| Shadow | deeper, `rgba(0,0,0,.6)` |

- The six palette colours each get a lightened dark-mode variant (about +12% L in OKLCH), checked for 4.5:1 contrast on `--bg` as text and 3:1 as marks.
- The server writes `data-theme` and `data-motion` into `index.html` from `config.json`, so the first paint is right (no `prefs.js` needed).
- `tokens.css` uses `@media (prefers-color-scheme: dark)` for System, and attribute overrides for forced Light/Dark.

## Testing

- **Go**: `go test -race ./...` (on a dev machine; the Pi's 39-bit address space can't run the race detector, so there it's `go test ./...`).
  - **store**: atomic writes, broken files set aside, trash, dedupe ids.
  - **pgn**: round-trip, multi-game split, comments, RAVs, clocks and evals, malformed input with line numbers.
  - **index**: query, filter, sort; cache invalidation.
  - **openings**: transpositions.
  - **engine**: a **fake UCI engine** built as a test helper (`TestMain` re-execs the test binary as the engine) covering the protocol, cancellation, crash/restart and bot priority. One optional test runs real Stockfish when `ERICSCASTLE_STOCKFISH` is set.
  - **analysis**: the win %/accuracy formulas against Lichess's published values; label fixtures.
  - **lichess**: an `httptest` server for OAuth, the NDJSON stream with resume, 429 backoff and the explorer cache.
  - **server**: guard (Host/Origin/framing), routes, WS messages.
- **Browser**: Playwright scripts (the Pi has Playwright's Chromium), each against the app on a temp data folder. Since M3 there are six suites in `test/e2e/`, board, play, library, a screenshot tour, engine and bot (see ARCHITECTURE.md, "Testing"): importing PGN, opening and stepping through games, playing hotseat games to mate and finding them in the library, the board's moves and animations in each motion mode, Analyse's live engine and games against the bot. The engine and bot suites use a local Stockfish (`ERICSCASTLE_STOCKFISH`) as the app's own engine and download nothing. Board animation is also reviewed by hand.
- **Before each release**: run the binaries on Windows, macOS (Apple silicon) and Linux. Check the first-run download, a bot game, a full analysis and a Lichess sync.

## Build and release

- `scripts/build.sh` / `build.ps1` are copied from MotherGoose: `CGO_ENABLED=0`, `-trimpath -ldflags "-s -w -X main.version=$VERSION"`, 6 targets, output `dist/ericscastle-<os>-<arch>[.exe]`. They need nothing except Go, so the Pi can build every target.
- Releases go to GitHub Releases by hand, as with MotherGoose. A tag-triggered Actions workflow running the same script is optional.
- The README gets MotherGoose's "Running it" section: the table of files and the macOS `chmod`/`xattr` first run.
- Licences: `LICENSE` (MIT), `web/fonts/OFL.txt` (Allo), `web/vendor/chess.js.LICENSE` (chess.js, BSD-2), `internal/openings/data/README.md` (the Lichess openings list, CC0, with its source commit), and a THIRD-PARTY section naming Stockfish (GPL-3, downloaded from the official release, not redistributed). The README's Licence section names all of them.

## First steps (M0, concretely)

1. Install Go (arm64) on the Pi: `/srv/work/opt/go`, linked into `~/.local/bin`.
2. `go mod init ericscastle`; `cmd/ericscastle/main.go` with flags, listen, banner and browser open (MotherGoose's code); `internal/server` with guard, routes and the static embed.
3. `web/`: index.html, tokens.css (Vopus palette + dark), theme.css (the controls from Vopus's CSS, renamed into a shared stylesheet), Allo font + OFL, prefs.js, ui.js (toast, tip, menu, ask, keys), app.js (router + top bar + empty views).
4. `scripts/build.sh` → 6 binaries. Smoke-run the linux-arm64 one on the Pi.
5. `docs/ARCHITECTURE.md` stub with the dependency rules and the glossary (game, library, player, analysis, label, book, explorer, variation).
