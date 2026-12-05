# Eric's Castle

Eric's Castle is a personal chess library and analysis tool for Eric Bohlmann.

Made by Zak Silver-Lennard.

You play a friend on one screen, a bot at any strength, or a rated or casual game on Lichess. You pull your games from Lichess or import any PGN, then go through each one move by move with the Stockfish engine on your own computer: best lines, opening names, and every move labelled from Brilliant to Blunder.

> **Status:** M0–M6 are done, plus Progress and Home. You can play a friend on one screen, or the bot (Stockfish at any strength from 1320 to 3190 Elo, with hints if you like), with clocks, takebacks and any start position from a FEN or the board editor; every finished game goes into the library. You can import PGN (paste, choose or drop files; duplicates are skipped), keep your Lichess and Chess.com games in step with Live sync, search other players' games on both sites by position, opening or rating in the Explorer, and search and filter the library. Step through any game with opening names and Book moves, exploring variations on the board; turn the engine on in Analyse for an eval bar, Stockfish's three best lines and the best move as an arrow; or analyse whole games, with every move labelled from Brilliant to Blunder, accuracy per side and phase, and an eval graph. Progress shows how your play changes over time. Stockfish downloads itself, with a progress bar, the first time it's needed, or you can point Settings at an engine of your own. M6 brings Lichess into the app: sign in from the Explorer, then play rated or casual Lichess games live, by seeking a game (rapid and slower, or correspondence), challenging a player (blitz and slower), making an open challenge whose link anyone can join, or playing the Lichess AI (levels 1–8). Incoming challenges can be answered from any view; bullet is played on lichess.org, with the app following the game; and every finished game is saved to the library and analysed. While any Lichess game is in progress, including a correspondence game until it ends (which can take days), the fair-play lock turns the engine, hints, the explorer and the Book off in every window, and the server refuses them too. See [docs/PLAN.md](docs/PLAN.md).

Eric's Castle speaks English and German: pick one in *Settings → Appearance → Language*. Adding another language is one folder of words; [docs/TRANSLATING.md](docs/TRANSLATING.md) shows how.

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

Close the console window, or press Ctrl+C, to stop it. Everything is saved as you go, in the `data` folder next to the program. Eric's Castle only answers on this computer: nothing on your network can reach it. The first time you turn the engine on or play the bot, it offers to download Stockfish (about 80 MB) from its official release.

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
- [corentings/chess](https://github.com/corentings/chess), a Go module under the MIT License, compiled into the program;
- [coder/websocket](https://github.com/coder/websocket), a Go module under the ISC License, compiled into the program.

The chess pieces are our own.

**Stockfish** isn't part of this repository or the program. The first time the engine is needed, Eric's Castle downloads Stockfish 19 unchanged from its [official release](https://github.com/official-stockfish/Stockfish/releases/tag/sf_19), checks it against a pinned SHA-256, and keeps it in the data folder (`engine/stockfish-19/`, with its licence text, `Copying.txt`). Stockfish is free software by the Stockfish developers under the GNU General Public License version 3; its source is at [github.com/official-stockfish/Stockfish](https://github.com/official-stockfish/Stockfish). Settings links to both, and can use any other UCI engine you have instead.
