# Making a release

**In short:** on the Pi (where the release key is), on `main`, with everything committed and pushed:

```sh
scripts/release.sh --dry-run             # say which version it would make
scripts/release.sh                       # the next patch, 1.0.0 → 1.0.1, as a draft
scripts/release.sh minor --notes notes.md   # or major, or a number (1.2.0); notes from a file
```

The script picks the version, builds and signs the six programs and the six Linux packages, smoke-tests this computer's
program, tags the commit, pushes the tag and creates a **draft** GitHub release with 15 files. Then:

1. Check the draft by hand on Windows, a Mac and Linux (and each kind of Linux package), with the [checklist](#4-by-hand-on-each-computer).
2. Read the notes over. They open with a table of which file is for which computer (`scripts/downloads.sh`), then your notes or, without `--notes`, GitHub's, made from the pull requests since the last release.
3. Publish: `gh release edit <tag> --draft=false --latest`. Only then is it offered to people in Settings ([UPDATES.md](UPDATES.md)).

`--publish` skips the draft. The sections below are what the script does, step by step, for when you need to do one by hand.

---

## 1. The version

A version is a number and the day the release is built, joined by `_`: `1.0.1_2026.12.20`. The git tag is `v` plus the
version (`v1.0.1_2026.12.20`) and the release title is "Eric's Castle 1.0.1". The number is `major.minor.patch`:

- **patch** (`1.0.0` → `1.0.1`), the default: fixes and small changes;
- **minor** (`1.0.1` → `1.1.0`): something new;
- **major** (`1.1.0` → `2.0.0`): a big change, or one that changes how the data folder is kept.

`scripts/release.sh` counts up from the newest tag of that form, or takes the number you give, which must be newer. The
version shows in the console's banner, on Home, in *Settings → Updates* and in the User-Agent sent to other sites. How
the app compares versions is in [UPDATES.md](UPDATES.md#versions).

## 2. Build

```sh
scripts/build.sh 1.0.1_2026.12.20   # scripts\build.ps1 1.0.1_2026.12.20 on Windows
```

This writes `dist/ericscastle-<os>-<arch>[.exe]` for Windows, macOS and Linux, on amd64 and arm64. It needs only Go, so
any one computer (the Pi too) builds every target. `scripts\build.ps1` does the same for the six programs, but makes no
packages: they come from `build.sh` only.

For a release version (`1.0.1_2026.12.20`, not `dev`) `build.sh` then makes the Linux packages with
[nfpm](https://nfpm.goreleaser.com), from [`packaging/linux/`](../packaging/linux/): a `.deb`, an `.rpm` and an Arch
`.pkg.tar.zst`, each for amd64 and arm64. It builds nfpm into a temporary folder (its version is `NFPM_VERSION` at the top
of `build.sh`; pick one at least two weeks old), so nothing is installed and `go.mod` doesn't change. The program inside a
package is built again, with `-X main.packaged=yes`, into a temporary folder: it keeps its data in
`~/.local/share/ericscastle` and never updates itself ([UPDATES.md](UPDATES.md#packaged-builds)). The package's version is
the number alone, release 1, so `1.0.1_2026.12.20` makes:

```
ericscastle_1.0.1-1_amd64.deb            ericscastle_1.0.1-1_arm64.deb
ericscastle-1.0.1-1.x86_64.rpm           ericscastle-1.0.1-1.aarch64.rpm
ericscastle-1.0.1-1-x86_64.pkg.tar.zst   ericscastle-1.0.1-1-aarch64.pkg.tar.zst
```

Packages left in `dist/` by an earlier build are deleted first. Then `build.sh` writes:

- `dist/SHA256SUMS`: one line per program and package, `<sha256>  <name>`, as `sha256sum` writes it;
- `dist/SHA256SUMS.sig`: the base64 Ed25519 signature of `SHA256SUMS`, made with `go run ./scripts/relsign dist/SHA256SUMS`,
  so it covers the packages too.

### The release key

The app installs an update only if that signature is valid under the public key compiled into it (`update.PublicKey`).

- **Where it is:** `~/.config/ericscastle/release.ed25519` on the Pi (base64 of the 32-byte seed; a copy is in
  `/srv/work/keys/`), or the file named by `ERICSCASTLE_SIGN_KEY`.
- **Never commit it, paste it anywhere or print it.**
- **Without it,** `build.sh` says so and writes no `.sig`. Such a build is for testing only.
- **A wrong key is refused:** `relsign` signs only with the key the app knows, so no release can be made that every copy
  of the app would reject.
- **If it is lost,** the copies already out can't update from the app. The next release has to be downloaded by hand,
  and carries a new public key.

## 3. Smoke test

```sh
scripts/smoke.sh "" 1.0.1_2026.12.20   # "" = this computer's file in dist/; or give a path
```

It starts the program on a spare port with an empty data folder and checks that it starts and prints its banner, serves
the page and reports the version, imports, lists, opens and deletes a game, refuses a foreign host and a cross-site
write, and stops cleanly. It uses only `curl` (Linux, macOS, or Git Bash on Windows), downloads nothing and never touches
your own data folder.

## 4. By hand, on each computer

The smoke test can't open a browser or download Stockfish. On **Windows**, a **Mac (Apple silicon)** and **Linux**, run
that computer's program from a new, empty folder and check the table below. Then install each kind of Linux package
(the last three rows).

| Check | What to look for |
|---|---|
| First start | The browser opens on the app; the console shows the address and the data folder. Windows: SmartScreen's *More info → Run anyway* works. Mac: the README's `chmod` / `xattr` steps work. |
| Stockfish download | Turn the engine on in Analyse: it offers the download, shows progress, then gives best lines. **Mac:** no Gatekeeper warning (if one appears, see [the macOS risk](PLAN.md#risks-to-settle-early)). **Windows:** no console window flashes up when the engine starts. |
| A bot game | Play the bot at 1500 to the end. The game appears in the Library. |
| A full analysis | Analyse that game. Every move gets a label; accuracy and the eval graph appear. |
| A Lichess sync | Add a Lichess username in the Explorer and sync it. Games come in with a progress line. |
| Delete and undo | Delete a game, then press Undo in the toast. It comes back with its analysis. |
| Closing | Close the console window: the page says Eric's Castle has stopped. Start it again: the page reconnects. |
| Update from the previous release | Once the release is published (GitHub's "latest" ignores drafts): run the **previous** release from a folder with some games, open *Settings → Updates* and press *Check for updates*. *Update to … and restart* brings the same console window and open page back on the new version, with "Updated to …". The games are still there and no `.old` file is left. **Mac:** no Gatekeeper warning, and it still runs after the restart. **Windows:** no SmartScreen or antivirus complaint; the console stays open and shows the restart. |

| Install the `.deb` | On Debian or Ubuntu: `sudo apt install ./ericscastle_<version>-1_<arch>.deb` installs it (`xdg-utils` comes with it as a recommended package). *Eric's Castle* is in the app menu, with its icon, and opens in a terminal; `ericscastle` works in a terminal. The browser opens, the console says the data folder is `~/.local/share/ericscastle`, and a game imported there is still there after a restart. *Settings → Updates* shows no install button and says the app was installed from a package. `sudo apt remove ericscastle` takes it away and leaves the data folder. |
| Install the `.rpm` | The same on Fedora: `sudo dnf install ./ericscastle-<version>-1.<arch>.rpm`, and `sudo dnf remove ericscastle`. |
| Install the Arch package | The same on Arch Linux: `sudo pacman -U ericscastle-<version>-1-<arch>.pkg.tar.zst`; `pacman -Qi ericscastle` lists `xdg-utils` as an optional dependency, and `sudo pacman -R ericscastle` removes it. |

Write down anything odd in the release notes or an issue before publishing.

## 5. The GitHub release

```sh
git tag -a v1.0.1_2026.12.20 -m "Eric's Castle 1.0.1_2026.12.20" && git push origin v1.0.1_2026.12.20
gh release create v1.0.1_2026.12.20 dist/ericscastle-windows-* dist/ericscastle-darwin-* dist/ericscastle-linux-* \
  dist/*.deb dist/*.rpm dist/*.pkg.tar.zst dist/SHA256SUMS dist/SHA256SUMS.sig THIRD_PARTY_LICENSES.txt \
  --draft --title "Eric's Castle 1.0.1" --notes-file body.md
```

`body.md` is the download table, then the notes: `{ scripts/downloads.sh v1.0.1_2026.12.20; printf '\n---\n\n'; cat notes.md; } > body.md`.
The table names each computer's file and links straight to it, since a release has 17 files with GitHub's source
archives; `scripts/downloads.sh <tag>` also fixes an older release's notes (`gh release edit <tag> --notes-file …`).
The notes say, in a few lines, what's new, anything to know when upgrading, and which computers were checked by hand.
Before publishing, check the draft has its 15 files: six programs, six packages, `SHA256SUMS`, `SHA256SUMS.sig` and
`THIRD_PARTY_LICENSES.txt`. The `ericscastle-*` names of the rpm and Arch packages would match a plain `dist/ericscastle-*`
twice, so the programs are named by platform. Upload from the same `dist/` that `build.sh` just wrote: `SHA256SUMS` must match these very
files.
