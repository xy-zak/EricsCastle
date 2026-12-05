# Making a release

**In short:**

1. Pick the version: today's date, `yyyy.mm.dd` (add `.2` for a second one that day).
2. Build all six binaries: `scripts/build.sh 2026.12.06`.
3. Smoke-test this computer's binary: `scripts/smoke.sh "" 2026.12.06`.
4. Check by hand on Windows, a Mac and Linux, using the [checklist](#4-by-hand-on-each-computer) below.
5. Make a **draft** release on GitHub with the six files and `THIRD_PARTY_LICENSES.txt`, read it over, then publish it.

---

## 1. The version

The version is the date the release is built, `yyyy.mm.dd`, as `scripts/build.sh` uses by default. It shows in the console's banner, in *Settings → About*, and in the User-Agent sent to Lichess and Chess.com. The git tag is `v` plus the version, for example `v2026.12.06`.

## 2. Build

```sh
scripts/build.sh 2026.12.06        # macOS/Linux; scripts\build.ps1 2026.12.06 on Windows
```

This writes `dist/ericscastle-<os>-<arch>[.exe]` for Windows, macOS and Linux, on amd64 and arm64. It needs only Go, so any one computer (the Pi too) builds every target.

## 3. Smoke test

```sh
scripts/smoke.sh "" 2026.12.06     # "" = this computer's file in dist/; or give a path
```

It starts the binary on a spare port with an empty data folder, then checks that:

- it starts, answers and prints its banner;
- it serves the page and its files, and reports the version;
- a game imports, lists, opens, is kept as a `.pgn` file and deletes to the trash;
- it refuses a foreign host and a cross-site write;
- it stops cleanly.

It uses only `curl`, so it runs on Linux and macOS (and in Git Bash on Windows). It downloads nothing and never touches your own data folder.

## 4. By hand, on each computer

The smoke test can't open a browser or download Stockfish. Before a release, on **Windows**, a **Mac (Apple silicon)** and **Linux**, run that computer's binary from a new, empty folder and check:

| Check | What to look for |
|---|---|
| First start | The browser opens on the app. The console shows the address and the data folder. Windows: SmartScreen's *More info → Run anyway* works. Mac: the `chmod` / `xattr` steps from the README work. |
| Stockfish download | Turn the engine on in Analyse. It offers the download, shows its progress, and then gives best lines. **Mac:** no Gatekeeper warning (if one appears, see [the macOS risk](PLAN.md#risks-to-settle-early)). **Windows:** no console window flashes up when the engine starts. |
| A bot game | Play the bot at 1500 to the end. The game appears in the Library. |
| A full analysis | Analyse that game. Every move gets a label, and accuracy and the eval graph appear. |
| A Lichess sync | Add a Lichess username in the Explorer and sync it. Games come in with a progress line. |
| Delete and undo | Delete a game, then press Undo in the toast. It comes back with its analysis. |
| Closing | Close the console window. The page says Eric's Castle has stopped. Start it again: the page reconnects. |

Write down anything odd in the release notes or an issue before publishing.

## 5. The GitHub release

Make it as a draft first, so nothing is public until it has been read over:

```sh
git tag v2026.12.06 && git push origin v2026.12.06
gh release create v2026.12.06 dist/* THIRD_PARTY_LICENSES.txt --draft --title "Eric's Castle 2026.12.06" --notes-file notes.md
```

The notes say, in a few lines: what's new, anything to know when upgrading, and which computers were checked by hand. Then open the draft on GitHub, check its seven files are attached (six binaries and the licences), and publish it.
