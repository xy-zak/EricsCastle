# Eric's Castle

A chess library and analysis tool that runs on your own computer. Bring in your games from Lichess, Chess.com or any PGN file, go through each one with the Stockfish engine, read annotated studies, and play a friend, the bot or a game on Lichess. It is one program with nothing to install, and everything is kept as plain files.

Made by Zak Silver-Lennard for Eric Bohlmann. In English and German.

| Tab | What you can do |
|---|---|
| **Explorer** | Keep your Lichess and Chess.com games in sync, and search anyone's games by name or by position. |
| **Library** | Every game in one table: search, filter, sort, favourite, analyse or delete (with undo, and a trash kept 30 days). |
| **Analyse** | Step through a game with opening names, book moves, the engine's best lines and an eval bar. Analyse a whole game to label every move from Brilliant to Blunder, with accuracy and an eval graph. |
| **Study** | Read annotated studies chapter by chapter, with the engine, the endgame tablebase and Wikibooks alongside, and write your own notes. Add studies from a catalogue, Lichess, Wikibooks or your own PGN books. |
| **Play** | A friend on one screen, the bot (1320–3190 Elo), or a rated or casual game on Lichess, with clocks, takebacks and hints. Every finished game goes into the library. |
| **Progress** | How your play changes over time: ratings, openings, opponents, accuracy, the clock, and a year in review. |

The **Guide** tab in the app explains the rest. Sign in to Lichess under *Settings* for its opening explorer and live play.

---

## Getting started

**1. Download** the file for your computer from [Releases](https://github.com/xy-zak/EricsCastle/releases):

| Computer | File |
|---|---|
| Windows | `ericscastle-windows-amd64.exe` (`-arm64` for ARM laptops) |
| Mac (Apple silicon) | `ericscastle-darwin-arm64` |
| Mac (Intel) | `ericscastle-darwin-amd64` |
| Linux | `ericscastle-linux-amd64` (`-arm64` for a Raspberry Pi and similar), or a package for Debian, Fedora or Arch (below) |

**2. Put it in a folder of its own**, for example `Documents/EricsCastle/`. Your games will be kept next to it.

**3. Start it:**

- **Windows:** double-click the `.exe`. If SmartScreen warns you, choose *More info → Run anyway*.
- **Mac:** the first time only, open Terminal in that folder (right-click the folder in Finder → *New Terminal at Folder*) and run:
  ```sh
  chmod +x ericscastle-darwin-arm64                      # make it runnable
  xattr -d com.apple.quarantine ericscastle-darwin-arm64 # the app isn't signed by Apple: allow it
  ./ericscastle-darwin-arm64
  ```
  After that, double-click it in Finder. Updates made from inside the app don't need these steps again.
- **Linux:** `chmod +x ericscastle-linux-amd64 && ./ericscastle-linux-amd64`

The app opens in your browser. A console window shows its address and where your data is:

```
  ERIC'S CASTLE 1.0.0_2026.12.12

  Open           http://localhost:8484/
  Data folder    /Users/you/Documents/EricsCastle/data
```

To stop it, close the console window or press Ctrl+C.

**On Linux, you can install a package instead.** Download the package for your computer from [Releases](https://github.com/xy-zak/EricsCastle/releases) and install it. `amd64` is a normal PC, `arm64` a Raspberry Pi and similar (Fedora and Arch name them `x86_64` and `aarch64`). The file names carry the version: use the one you downloaded.

```sh
sudo apt install ./ericscastle_1.0.1-1_amd64.deb              # Debian, Ubuntu and friends
sudo dnf install ./ericscastle-1.0.1-1.x86_64.rpm             # Fedora
sudo pacman -U ericscastle-1.0.1-1-x86_64.pkg.tar.zst         # Arch Linux
```

Then start *Eric's Castle* from your app menu, or run `ericscastle` in a terminal. Your data is kept in `~/.local/share/ericscastle`, and a new version comes as a new package, installed the same way.

**Good to know**

- Everything is saved as you go, in the `data` folder next to the program (`~/.local/share/ericscastle` for a Linux package). To back up, copy that folder.
- Eric's Castle only answers on this computer: nothing else on your network can reach it.
- The first time you turn the engine on or play the bot, it offers to download Stockfish (about 80 MB) from its official release.

## Updating

Home and *Settings → Updates* say when a new version is out. *Update to … and restart* downloads it, checks that it is signed by the release key, puts it in place and restarts, with your data as it was. Nothing installs by itself.

The app looks for a new version once, a few seconds after it starts. That request goes to GitHub and carries only the app's name and version; untick *Check on start* to turn it off. If the program's folder can't be written to, or it was installed from a Linux package, Settings links to the release so you can download the new file or package by hand. How it works: [docs/UPDATES.md](docs/UPDATES.md).

## Options

```
ericscastle --port 9000        # another port (default 8484; tries the next few if it is busy)
ericscastle --data D:\chess    # keep the data somewhere else (default: "data" next to the program; ~/.local/share/ericscastle for a Linux package)
ericscastle --no-browser       # don't open the browser on start
ericscastle --allow-host NAME  # also answer to NAME, for a proxy on this computer (repeatable)
```

### Using it from another device

Eric's Castle listens on this computer only, but a proxy running on it can let other devices in. Give the proxy's name with `--allow-host`. With [Tailscale](https://tailscale.com), for example:

```sh
ericscastle --no-browser --allow-host my-pc.example.ts.net
tailscale serve --bg --https=8484 http://127.0.0.1:8484
```

Then open `https://my-pc.example.ts.net:8484/` on any device in your tailnet.

---

## Building from source

You need [Go](https://go.dev/dl/) 1.25 or newer. The UI is plain HTML, CSS and JavaScript with no build step, embedded in the program.

```sh
go run ./cmd/ericscastle     # run from source (data/ in the current folder)
go test ./...                # the Go tests
scripts/build.sh [version]   # every platform into dist/, and for a release version the Linux packages (scripts\build.ps1 on Windows: no packages)
scripts/smoke.sh             # check this computer's build on an empty data folder
```

The browser tests are in `test/e2e/` (see [Testing](docs/ARCHITECTURE-DETAILED.md#testing)). A build you make yourself runs fine, but only a release signed with the release key is offered as an update; `scripts/release.sh` makes one ([docs/RELEASE.md](docs/RELEASE.md)).

## Documentation

**Working on the code**

| Document | What's in it |
|---|---|
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the code is put together: the parts, the rules, the API, the data folder and the tests, in short |
| [ARCHITECTURE-DETAILED.md](docs/ARCHITECTURE-DETAILED.md) | The same sections in full, for deep work on the code |
| [TRANSLATING.md](docs/TRANSLATING.md) | Adding a language, and how text is handled in the code |
| [RELEASE.md](docs/RELEASE.md) | Making and signing a release, and what to check by hand first |
| [UPDATES.md](docs/UPDATES.md) | How the app updates itself |

**Plans and history**

| Document | What's in it |
|---|---|
| [PLAN.md](docs/PLAN.md) | The original plan: what Eric's Castle is for, the decisions, and milestones M0–M8 (all done) |
| [STUDY.md](docs/STUDY.md) | The plan for the Study tab (M8) |
| [PROGRESS.md](docs/PROGRESS.md) | The plan for regrouping the Progress tab |
| [AS-BUILT.md](docs/AS-BUILT.md) | Where the build differs from those plans, and why |
| [reviews/](docs/reviews/) | Whole-codebase reviews and their findings |

---

## Licence

Eric's Castle is released under the [MIT License](LICENSE). It includes:

- [Allo](https://joshpuckett.me) by Josh Puckett, a variable font under the SIL Open Font License 1.1 (`web/fonts/OFL.txt`);
- [chess.js](https://github.com/jhlywa/chess.js) 1.4.0 by Jeff Hlywa, under the BSD 2-Clause License (`web/vendor/chess.js.LICENSE`);
- the [Lichess openings list](https://github.com/lichess-org/chess-openings), dedicated to the public domain under CC0 1.0 (`internal/openings/data/README.md`);
- [corentings/chess](https://github.com/corentings/chess), a Go module under the MIT License, compiled into the program;
- [coder/websocket](https://github.com/coder/websocket), a Go module under the ISC License, compiled into the program.

The two Go modules' licence texts are in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt), which goes with every release. The chess pieces are our own.

**Stockfish** isn't part of this repository or the program. The first time the engine is needed, Eric's Castle downloads Stockfish 19 unchanged from its [official release](https://github.com/official-stockfish/Stockfish/releases/tag/sf_19), checks it against a pinned SHA-256, and keeps it in the data folder (`engine/stockfish-19/`, with its licence text, `Copying.txt`). Stockfish is free software by the Stockfish developers under the GNU General Public License version 3; its source is at [github.com/official-stockfish/Stockfish](https://github.com/official-stockfish/Stockfish). Settings links to both, and can use any other UCI engine you have instead.

**Studies** you fetch are their authors' work, kept in your data folder (`studies/`) for your own use and never part of the program. A Lichess study is fetched from lichess.org when you ask for it, and the catalogue only points to studies there. Pages of [Wikibooks' *Chess Opening Theory*](https://en.wikibooks.org/wiki/Chess_Opening_Theory) are CC BY-SA 4.0 and fetched the same way, with their attribution kept in the text; only the list of page titles is built in.
