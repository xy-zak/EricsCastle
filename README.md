# Eric's Castle

Eric's Castle is a chess library and analysis tool for Eric Bohlmann, made by Zak Silver-Lennard. It runs on your own computer: bring in your games from Lichess, Chess.com or any PGN file, go through each one with the Stockfish engine, read annotated studies, and play a friend, the bot or a game on Lichess. One program, nothing to install, and everything kept as plain files.

**Status:** M0–M8 are done: every milestone in [the plan](docs/PLAN.md).

| Tab | What you can do |
|---|---|
| **Explorer** | Keep your Lichess and Chess.com accounts in sync: Lichess accounts with Auto-sync on are checked for new games every minute while the app runs, as well as when it starts. Search anyone's games, by name or by position, and add the good ones. (Sign in to Lichess under Settings.) |
| **Library** | Every game in one table: search, filter, sort, favourite, analyse or delete (with undo, and a trash kept 30 days). |
| **Analyse** | Step through a game with opening names, Book moves, the engine's best lines and an eval bar. Analyse the whole game to label every move from Brilliant to Blunder, with accuracy and an eval graph. Save the variations you explore. |
| **Study** | A shelf of annotated studies, read chapter by chapter with their side lines, the engine, the endgame tablebase and the Wikibooks page for the position. Add studies from a catalogue, a Lichess link or player, Wikibooks' *Chess Opening Theory*, or your own PGN books; they are kept on your computer. Write your own notes beside the book's. Analyse's Book tab shows which studies cover a position. |
| **Play** | A friend on one screen, the bot (1320–3190 Elo), or a rated or casual game on Lichess. Clocks, takebacks, hints and any start position. Every finished game goes into the library. |
| **Progress** | How your play changes over time: ratings, openings, opponents, accuracy, the clock, and a year in review. |

The **Guide** tab inside the app shows how it all fits together. Eric's Castle speaks English and German (*Settings → Appearance → Language*); [docs/TRANSLATING.md](docs/TRANSLATING.md) shows how to add another language.

---

## Running it

Download the file for your computer from [Releases](https://github.com/xy-zak/EricsCastle/releases), or build it yourself (below):

| Computer | File |
|---|---|
| Windows | `ericscastle-windows-amd64.exe` (`-arm64` for ARM laptops) |
| Mac (Apple silicon) | `ericscastle-darwin-arm64` |
| Mac (Intel) | `ericscastle-darwin-amd64` |
| Linux | `ericscastle-linux-amd64` (`-arm64` for a Raspberry Pi and similar) |

Put it in its own folder, for example `Documents/EricsCastle/`, and start it:

- **Windows:** double-click the `.exe`. If SmartScreen warns you, choose *More info → Run anyway*.
- **Mac:** the first time, open Terminal in that folder (right-click the folder in Finder → *New Terminal at Folder*) and run:
  ```sh
  chmod +x ericscastle-darwin-arm64
  xattr -d com.apple.quarantine ericscastle-darwin-arm64
  ./ericscastle-darwin-arm64
  ```
  The first line makes the downloaded file runnable. The second tells macOS it's safe, since the app isn't signed. After that, double-click the file in Finder: it opens in a Terminal window. These steps are needed for the first download only: a new version updates itself from Settings (below), and a file the app downloads itself isn't stopped by macOS.
- **Linux:** `chmod +x ericscastle-linux-amd64 && ./ericscastle-linux-amd64`

The app opens in your browser, and a console window shows its address:

```
  ERIC'S CASTLE 1.0.0_2026.12.12

  Open           http://localhost:8484/
  Data folder    /Users/you/Documents/EricsCastle/data
```

Close the console window, or press Ctrl+C, to stop it. Everything is saved as you go, in the `data` folder next to the program. Eric's Castle only answers on this computer: nothing on your network can reach it. The first time you turn the engine on or play the bot, it offers to download Stockfish (about 80 MB) from its official release.

### Updates

The app looks for a new version a few seconds after it starts, and says so on Home ("Version 1.0.0 (12 Dec 2026) · Update to 1.0.1") and in *Settings → Updates*. Nothing is installed by itself: *Update to … and restart* in Settings downloads the file for your computer from the latest [release](https://github.com/xy-zak/EricsCastle/releases), checks that it is signed by the release key and matches its SHA-256, puts it in place of the running program and restarts it, in the same window, with your data as it was. *Check for updates* asks again whenever you like; *Check on start* turns the automatic look off (it asks GitHub, and sends only the app's name and version). If the program's folder can't be written to (installed where only an administrator can change it), Settings says so and links to the release to download by hand, and a development build is never offered an update.

### Options

```
ericscastle --port 9000        # use another port (default 8484; tries the next few if busy)
ericscastle --data D:\chess    # keep the library somewhere else (default: "data" next to the program)
ericscastle --no-browser       # don't open the browser on start
ericscastle --allow-host NAME  # also answer to NAME, for a proxy on this computer (repeatable)
```

### Reaching it from another device

Eric's Castle still listens on this computer only, but a proxy running here can pass other devices through. It answers only to the names it is told to, so give the proxy's name with `--allow-host`. With [Tailscale](https://tailscale.com), for example, on the computer running it:

```sh
ericscastle --no-browser --allow-host my-pc.example.ts.net
tailscale serve --bg --https=8484 http://127.0.0.1:8484
```

Then open `https://my-pc.example.ts.net:8484/` on any device in your tailnet. Writes from other websites, framing and foreign scripts stay refused as before.

---

## Building from source

You need [Go](https://go.dev/dl/) 1.25 or newer.

```sh
go run ./cmd/ericscastle          # run while developing (data/ in the current folder)
go test ./...                     # Go tests (browser tests: test/e2e, see docs/ARCHITECTURE.md)
scripts/build.sh [version]        # all six platforms into dist/ (macOS/Linux; scripts\build.ps1 on Windows); a release: scripts/release.sh (docs/RELEASE.md)
scripts/smoke.sh                  # starts this computer's build and checks it works, on an empty data folder
```

The UI is plain HTML, CSS and JavaScript with no build step, embedded in the binary. A build you make yourself runs fine; it can only be *released* (and so offered as an update) when the release key signed its `SHA256SUMS` ([docs/RELEASE.md](docs/RELEASE.md)), and `build.sh` says so when it can't sign.

| Document | What's in it |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the code is put together, its rules, the API and the data folder |
| [docs/PLAN.md](docs/PLAN.md) | The plan: what Eric's Castle is for, the decisions and the milestones |
| [docs/AS-BUILT.md](docs/AS-BUILT.md) | Where the build differs from the plan, milestone by milestone |
| [docs/RELEASE.md](docs/RELEASE.md) | How to make a release (and sign it), and what to check by hand first |
| [docs/UPDATES.md](docs/UPDATES.md) | How the app updates itself from Settings |
| [docs/TRANSLATING.md](docs/TRANSLATING.md) | Adding a language |

---

## Licence

Eric's Castle is released under the [MIT License](LICENSE).

It includes:

- [Allo](https://joshpuckett.me) by Josh Puckett, a variable font under the SIL Open Font License 1.1 (`web/fonts/OFL.txt`);
- [chess.js](https://github.com/jhlywa/chess.js) 1.4.0 by Jeff Hlywa, under the BSD 2-Clause License (`web/vendor/chess.js.LICENSE`);
- the [Lichess openings list](https://github.com/lichess-org/chess-openings), dedicated to the public domain under CC0 1.0 (`internal/openings/data/README.md`);
- [corentings/chess](https://github.com/corentings/chess), a Go module under the MIT License, compiled into the program;
- [coder/websocket](https://github.com/coder/websocket), a Go module under the ISC License, compiled into the program.

The two Go modules' licence texts are in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt), which goes with every release.

The chess pieces are our own.

**Stockfish** isn't part of this repository or the program. The first time the engine is needed, Eric's Castle downloads Stockfish 19 unchanged from its [official release](https://github.com/official-stockfish/Stockfish/releases/tag/sf_19), checks it against a pinned SHA-256, and keeps it in the data folder (`engine/stockfish-19/`, with its licence text, `Copying.txt`). Stockfish is free software by the Stockfish developers under the GNU General Public License version 3; its source is at [github.com/official-stockfish/Stockfish](https://github.com/official-stockfish/Stockfish). Settings links to both, and can use any other UCI engine you have instead.

**Studies** you fetch are their authors' work, kept in your data folder (`studies/`) for your own use and never part of the program: a Lichess study is fetched from lichess.org when you ask for it, and the catalogue only points to studies there. Pages of [Wikibooks' *Chess Opening Theory*](https://en.wikibooks.org/wiki/Chess_Opening_Theory) are CC BY-SA 4.0 and fetched the same way, with their attribution kept in the text; only the list of page titles is built in.
