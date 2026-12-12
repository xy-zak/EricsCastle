# Updates from the app

How Eric's Castle updates itself. The code is `internal/update` (the check and the install), `internal/server/update.go`
(the routes) and `web/update.js` with `web/views/settingsupdate.js` (what the page shows). The rules are 83–85 in
[ARCHITECTURE-DETAILED.md](ARCHITECTURE-DETAILED.md#updates); how a release is made is in [RELEASE.md](RELEASE.md).

**In short:**
- The app **checks** GitHub's latest release once, a few seconds after it starts, and when *Check for updates* is pressed. Never on a timer.
- It **installs** only when the *Update to … and restart* button in Settings is pressed. Never by itself.
- It installs **only what the release key signed**: the signature over `SHA256SUMS`, then the program's SHA-256 against its line.
- The new file is **renamed into place** beside the old one, and the program **restarts** in the same window. The data folder is never touched.
- A program **installed from a Linux package** is told about the new version but never installs it: the new package does ([below](#packaged-builds)).

## Design decisions

- **Releases stay simple:** six single files and six Linux packages, built on the Pi with `scripts/build.sh`. No installers for Windows or the Mac, no `.app` bundle, no GitHub Actions.
- **No paid code signing** (Apple Developer ID, Windows Authenticode). A file the app downloads itself isn't marked as downloaded, so Gatekeeper and SmartScreen don't stop an update the way they stop the first download. Our own signature is what makes an update safe.
- **Standard library only:** `crypto/ed25519`, `crypto/sha256`, `net/http`. No update package.

## What a release carries

Fifteen files: the six programs, the six Linux packages (a `.deb`, an `.rpm` and an Arch `.pkg.tar.zst` for amd64 and
arm64, [below](#packaged-builds)), `THIRD_PARTY_LICENSES.txt`, and two that `scripts/build.sh` writes for updates
(`build.ps1` writes them for the six programs alone, as it makes no packages):

- `SHA256SUMS`: one line per program and package, `<sha256 hex>  <file name>`, as `sha256sum` writes it. The app looks
  up only its own program's line; the signature covers the packages' lines too.
- `SHA256SUMS.sig`: the base64 Ed25519 signature of `SHA256SUMS`, made by the release key.

The public half of the release key is compiled into the app (`update.PublicKey`):

```
+90wNYyWViWxnh6dIFNYr1toq/N2OXPBh8T4wV1153s=
```

Where the private half lives and how it signs is in [RELEASE.md](RELEASE.md#2-build). A build made without it has no
`.sig` and can't be released.

## Versions

A release version is a number and the day it was built, `1.0.1_2026.12.20`; the git tag adds a `v`. Versions are
compared by the number, part by part (`1.0.10` is newer than `1.0.9`), then by the date. The very first release was a
bare date (`2026.12.12`), which still reads, as 0.0.0. Anything else (`dev`, a hand-made build) is a development build
and is never offered an update: Settings says so and shows the latest release without the button.

## The check

`GET https://api.github.com/repos/xy-zak/EricsCastle/releases/latest`, with `Accept: application/vnd.github+json`, a
15 s timeout, and the app's User-Agent **without** the contact address (`useragent.String(version, "")`). Nothing else
is sent. GitHub never answers this with a draft or a pre-release, so only a published release is offered. Unsigned,
GitHub allows 60 requests an hour per address; one per start is far inside that.

From the answer the app takes `tag_name` (the version), `html_url` (the release page, linked from Settings) and the
assets. The asset for this computer is `ericscastle-<GOOS>-<GOARCH>` (`.exe` on Windows), never one of the packages. A release without it, or
without `SHA256SUMS` and its `.sig`, shows as "no update for this computer".

The result is kept in memory, not on disk. A failed check (offline, rate-limited, GitHub down) is quiet on Home and
said plainly in Settings, and keeps the last answer: an update already found stays offered.

*Check on start* (`checkUpdates` in `config.json`, on by default) turns off the automatic check. The button still works.

## What the user sees

**Home** shows a faint line under the library's: `Version 1.0.0 (12 Dec 2026)`, and when there is an update,
`· Update to 1.0.1`, linking to `#/settings/update`.

**Settings → Updates**, just above About:

| Row | What it shows |
|---|---|
| This version | `1.0.0 (12 Dec 2026)` and the platform, `windows · amd64` |
| Latest | "1.0.1 (20 Dec 2026) is out" with a link to its release page, "You have the latest version", or why the check failed; when it last checked; the **Check for updates** button |
| Update | **Update to 1.0.1 and restart** when there is one, then its progress: downloading, checking the file, putting it in place, restarting |
| Check on start | The checkbox for the automatic check |

The button asks first when something would be cut short: a running analysis (it stops; auto-analyse picks up after the
restart, games queued by hand need asking for again) or a sync (it carries on next time). During a Lichess game the
button is disabled and the server refuses it (409). When the program's folder can't be written to, the row says so and
links to the release page instead; so does a program installed from a package ([below](#packaged-builds)).

After the restart, every window that saw the install begin shows a toast, "Updated to 1.0.1". The open page isn't
reloaded; Home and Settings read the version from the update state, so they are right at once.

## Installing

`POST /api/update/install` starts it, `GET /api/update` is the state now, and the socket's `update` messages carry its
progress. The sentences in the state are already in the person's language.

1. **Download and verify.** `SHA256SUMS` and `SHA256SUMS.sig` first (at most 64 KB each), checking the signature with the
   compiled-in key, so a release signed by another key is refused before the program is fetched. Then the program (at most
   200 MB) to `<program's folder>/.ericscastle-update-<random>`, on the same disk as the program, with the same 60 s stall
   timeout as the Stockfish download, and its SHA-256 checked against its line. Any failure deletes the download and
   touches nothing else.
2. **Check the fair-play lock again**, since a download can take minutes and a Lichess game may have begun.
3. **Put it in place**, where `os.Executable()` (symlinks resolved) says the program is. Mark it executable (0755) on
   Linux and the Mac. Rename the running file to `<name>.old` (`name.old.exe` on Windows), then the new file to the
   program's name. Always renames, never writing over the file: the Mac kills a program whose file was overwritten. On
   Windows the renames are retried for a second or two, since an antivirus may hold a new file briefly. If the second
   rename fails, the first is undone.
4. **Restart** (through `main`). The server closes as Ctrl+C closes it, then starts the new file with the same arguments
   and `ERICSCASTLE_UPDATED=<old version>`: on Linux and the Mac with `syscall.Exec` (same process, same terminal), on
   Windows as a new process in the same console before the old one exits. The new program opens no browser and waits up
   to 5 s for the same port, so the open tab reconnects to it. If it can't be started, the old file is put back and
   started the same way.
5. **On the new program's start**, it deletes the `.old` file once it is serving and tells the open windows. Any other
   start deletes a leftover `.old` file or half-finished download.

A newer version must keep reading an older data folder.

## Packaged builds

The Linux packages (`packaging/linux/`, made by `scripts/build.sh` with nfpm, [RELEASE.md](RELEASE.md#2-build)) hold a
program built with `-X main.packaged=yes`. It lives in `/usr/bin`, where the person can't write and the package manager
owns every file, so it differs from the plain file in two ways:

- **Its data is in the person's own folder:** `$XDG_DATA_HOME/ericscastle`, else `~/.local/share/ericscastle`. `--data` still overrides it.
- **It never installs an update.** It checks as usual, so Home and Settings say that a new version is out, but the state carries `packaged: true`,
  Settings shows "Installed from a package: download the new package from the release page and install it the same way."
  with the link in place of the button, and `POST /api/update/install` answers 409 with that sentence.
  The new package is installed with the same command as the old one, and it replaces the program in `/usr/bin`;
  the data folder isn't part of any package, so it is never touched.

The plain `ericscastle-linux-*` files are built without the flag and update themselves as before.

## Testing

- **Go** (`internal/update`, `internal/server`): versions, picking the asset, `SHA256SUMS` parsing, signatures (good, bad, missing, wrong key), downloads that stall, are too big or have the wrong hash, the swap and its undo, the routes, the 409 during a Lichess game and for a packaged build, all against an `httptest` GitHub. `cmd/ericscastle` tests the data folder's choice (packaged or not, `XDG_DATA_HOME` set or not).
- **Browser** (the `update` suite): the Home line and every Settings state, and one real update on Linux: two builds of the app, the new one served from a fake release signed by a test key.
- **By hand:** RELEASE.md's checklist has a row for updating from the previous release on Windows, a Mac and Linux, and a row for installing each Linux package. The Windows restart and the Mac's handling of the replaced file have only been tested this way.

To try an update without GitHub, point the app at a fake with `ERICSCASTLE_UPDATE_API=http://127.0.0.1:<port>` and
`ERICSCASTLE_UPDATE_KEY=<base64 public key>` (the `update` suite's fake does this).
