# Making a release

**In short**, on the Pi (where the release key is), on `main` with nothing uncommitted and pushed:

```sh
scripts/release.sh                      # the next patch: 1.0.0 → 1.0.1; or minor, major, or a number: scripts/release.sh 1.2.0
scripts/release.sh minor --notes notes.md --publish
scripts/release.sh --dry-run            # just say which version it would be
```

It picks the version, builds and signs the six programs (`scripts/build.sh`), smoke-tests this computer's one
(`scripts/smoke.sh`), tags the commit and pushes the tag, and creates the GitHub release with the nine files (the six
programs, `SHA256SUMS`, `SHA256SUMS.sig` and `THIRD_PARTY_LICENSES.txt`). Without `--publish` the release is a **draft**:
check it by hand on Windows, a Mac and Linux with the [checklist](#4-by-hand-on-each-computer) below, read it over, then
publish it (`gh release edit <tag> --draft=false --latest`). Without `--notes`, GitHub writes the notes from the pull
requests since the last release. People running an earlier release are offered it from Settings (see
[UPDATES.md](UPDATES.md)).

The steps below are what the script does, one by one.

---

## 1. The version

The version is a number and the day the release is built, joined by `_`: `1.0.1_2026.12.20`. The git tag is `v` plus the
version (`v1.0.1_2026.12.20`) and the release's title is "Eric's Castle 1.0.1". The number is `major.minor.patch`:

- **patch** (`1.0.0` → `1.0.1`), the default: fixes and small changes;
- **minor** (`1.0.1` → `1.1.0`): something new;
- **major** (`1.1.0` → `2.0.0`): a big change, or one that changes how the data folder is kept.

`scripts/release.sh` counts up from the newest tag of that form (with none yet, the first is `1.0.0`), or takes the
number you give, which must be newer. The app compares the number, part by part (so `1.0.10` is newer than `1.0.9`), and
only then the date. A version of another form (`dev`, what `scripts/build.sh` builds with no version) is never offered an
update. The very first release went out as a bare date, `2026.12.12`; the app still reads such a version, as number
0.0.0, so every numbered release is newer than it.

The version shows in the console's banner, on Home and in *Settings → Updates* (as "1.0.1 (20 Dec 2026)"), and in the
User-Agent sent to Lichess and Chess.com.

## 2. Build

```sh
scripts/build.sh 1.0.1_2026.12.20   # macOS/Linux; scripts\build.ps1 1.0.1_2026.12.20 on Windows
```

This writes `dist/ericscastle-<os>-<arch>[.exe]` for Windows, macOS and Linux, on amd64 and arm64. It needs only Go, so any one computer (the Pi too) builds every target.

It then writes two more files:

- `dist/SHA256SUMS`: one line per program, `<sha256>  <name>`, as `sha256sum` writes it.
- `dist/SHA256SUMS.sig`: the base64 Ed25519 signature of `SHA256SUMS`, made by the **release key** with `go run ./scripts/relsign dist/SHA256SUMS`.

The app installs an update only if this signature is valid under the public key compiled into it (`internal/update`, `PublicKey`) and the program's SHA-256 is the one in the signed list. The key's private half is the file `~/.config/ericscastle/release.ed25519` on the Pi (base64 of the 32-byte seed; a copy is in `/srv/work/keys/`), or the file named by `ERICSCASTLE_SIGN_KEY`. **Never commit it, paste it anywhere or print it.** Without it `build.sh` says so and writes no `.sig`: such a build is for testing only and can't be released. `relsign` refuses a key that isn't the one the app knows, so a wrong key can't make a release that every copy of the app would refuse. Losing the key means the apps already out can't be updated from the app again: the next release is then downloaded by hand, and carries a new public key. `scripts/build.ps1` does the same on Windows.

## 3. Smoke test

```sh
scripts/smoke.sh "" 1.0.1_2026.12.20   # "" = this computer's file in dist/; or give a path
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
| Update from the previous release | Run the **previous** release's file from a folder with some games in it, open *Settings → Updates*, press *Check for updates* (once the draft is published: GitHub's "latest" answers only for a published release). It says the new version is out; *Update to … and restart* downloads it, and the same console window and the open page come back on the new version, with "Updated to …". The games are still there and no `.old` file is left beside the program. **Mac:** no Gatekeeper warning for the new file, and the app still runs after the restart. **Windows:** no SmartScreen or antivirus complaint, the console stays open and shows the restart. |

Write down anything odd in the release notes or an issue before publishing.

## 5. The GitHub release

Make it as a draft first, so nothing is public until it has been read over:

```sh
git tag -a v1.0.1_2026.12.20 -m "Eric's Castle 1.0.1_2026.12.20" && git push origin v1.0.1_2026.12.20
gh release create v1.0.1_2026.12.20 dist/ericscastle-* dist/SHA256SUMS dist/SHA256SUMS.sig THIRD_PARTY_LICENSES.txt --draft --title "Eric's Castle 1.0.1" --notes-file notes.md
```

The notes say, in a few lines: what's new, anything to know when upgrading, and which computers were checked by hand. Then open the draft on GitHub, check its nine files are attached (six programs, `SHA256SUMS`, `SHA256SUMS.sig` and the licences), and publish it. The app asks GitHub for the *latest* release, which is never a draft or a pre-release, so nothing is offered to anyone until it is published; and `SHA256SUMS` must be the one `build.sh` just wrote for these very files (build once, upload from that `dist/`).
