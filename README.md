# Eric's Castle

Eric's Castle is a personal chess library and analysis tool for Eric Bohlmann.

Made by Zak Silver-Lennard.

You play a friend on one screen or a bot at any strength. You pull your games from Lichess or import any PGN, then go through each one move by move with the Stockfish engine on your own computer: best lines, opening names, and every move labelled from Brilliant to Blunder.

> **Status:** M0–M2 are done. You can play a friend on one screen (clocks, takebacks, auto-flip, any start position from a FEN or the board editor), and every finished game goes into the library. You can import PGN (paste, choose or drop files; duplicates are skipped), search and filter the library, and step through any game with opening names and Book moves, exploring variations on the board. The engine (M3), game analysis (M4) and Lichess (M5) come next. See [docs/PLAN.md](docs/PLAN.md).

---

## Running it

Eric's Castle is one program with nothing to install. Download the file for your computer, or build it yourself (below):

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
  The first line makes the downloaded file runnable. The second tells macOS it's safe, since the app isn't signed. After that, double-click the file in Finder: it opens in a Terminal window. A new version needs these steps once again.
- **Linux:** `chmod +x ericscastle-linux-amd64 && ./ericscastle-linux-amd64`

The app opens in your browser, and a console window shows its address:

```
  ERIC'S CASTLE 2026.12.03

  Open           http://localhost:8484/
  Data folder    /Users/you/Documents/EricsCastle/data
```

Close the console window, or press Ctrl+C, to stop it. Everything is saved as you go, in the `data` folder next to the program. Eric's Castle only answers on this computer: nothing on your network can reach it.

### Options

```
ericscastle --port 9000        # use another port (default 8484; tries the next few if busy)
ericscastle --data D:\chess    # keep the library somewhere else (default: "data" next to the program)
ericscastle --no-browser       # don't open the browser on start
```

---

## Building from source

You need [Go](https://go.dev/dl/) 1.25 or newer.

```sh
go run ./cmd/ericscastle          # run while developing (data/ in the current folder)
go test ./...                     # tests
scripts/build.sh                  # all six platforms into dist/ (macOS/Linux)
scripts\build.ps1                 # the same, from Windows PowerShell
```

The UI is plain HTML, CSS and JavaScript with no build step, embedded in the binary. How it's put together is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), and where it's going is in [docs/PLAN.md](docs/PLAN.md).

---

## Licence

Eric's Castle is released under the [MIT License](LICENSE).

It includes:

- [Allo](https://joshpuckett.me) by Josh Puckett, a variable font under the SIL Open Font License 1.1 (`web/fonts/OFL.txt`);
- [chess.js](https://github.com/jhlywa/chess.js) 1.4.0 by Jeff Hlywa, under the BSD 2-Clause License (`web/vendor/chess.js.LICENSE`);
- the [Lichess openings list](https://github.com/lichess-org/chess-openings), dedicated to the public domain under CC0 1.0 (`internal/openings/data/README.md`);
- [corentings/chess](https://github.com/corentings/chess), a Go module under the MIT License, compiled into the program.

The chess pieces are our own. Stockfish, from a later version, is downloaded from its official release on first use and isn't part of this repository. It is GPL-3.0, with its source at [github.com/official-stockfish/Stockfish](https://github.com/official-stockfish/Stockfish).
