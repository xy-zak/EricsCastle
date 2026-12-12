# Updates from the app

Eric's Castle is one file per computer, published on GitHub's Releases (see [RELEASE.md](RELEASE.md)). This plan adds
an update check when the app starts, a line on Home that shows the version (and the new one, when there is one), and an
**Update** section in Settings that downloads the right file, checks it, puts it in place of the running program and
restarts. Nothing installs by itself: only the button in Settings does.

## Decisions

- **The check is automatic, on start.** Once, a few seconds after the app starts, and again from the Settings button.
  Never on a timer. A Settings checkbox turns it off (it tells GitHub this computer's address); it's on by default.
- **Installing is only ever the Settings button.** Never on start, never by itself.
- **Releases stay as they are**: the six single files, built on the Pi with `scripts/build.sh`, a draft checked by
  hand and then published. No installers, no `.app` bundle, no GitHub Actions.
- **No paid signing** (Apple Developer ID, Windows Authenticode). A file the app downloads itself isn't marked as
  downloaded, so the Mac's Gatekeeper and Windows' SmartScreen don't stop an update the way they stop the first
  download. Our own signature (below) is what makes an update safe.
- **Only the standard library.** No update package: `crypto/ed25519`, `crypto/sha256`, `net/http`.

## The release gains two files

`scripts/build.sh` (and `build.ps1`) also write:

- `dist/SHA256SUMS`: one line per binary, `<sha256 hex>  <file name>`, as `sha256sum` writes it.
- `dist/SHA256SUMS.sig`: the Ed25519 signature of `SHA256SUMS`, base64, by the release key.

The release key's private half is the file `~/.config/ericscastle/release.ed25519` on the Pi (base64 of the 32-byte
seed; a copy in `/srv/work/keys/`), or the path in `ERICSCASTLE_SIGN_KEY`. A small Go program,
`scripts/relsign` (`go run ./scripts/relsign dist/SHA256SUMS`), signs. Without the key, `build.sh` says so and writes
no `.sig`: such a build can't be released (the app refuses an update with no valid signature). The public half is
compiled into the app (`internal/update`):

```
+90wNYyWViWxnh6dIFNYr1toq/N2OXPBh8T4wV1153s=
```

The release has nine files: six binaries, `SHA256SUMS`, `SHA256SUMS.sig` and `THIRD_PARTY_LICENSES.txt`. RELEASE.md's
steps and checklist say so.

## The check

`GET https://api.github.com/repos/xy-zak/EricsCastle/releases/latest` (GitHub never answers it with a draft or a
pre-release, so only what was published is offered), with `Accept: application/vnd.github+json`, the app's
User-Agent **without** the contact address (`useragent.String(version, "")`), a 15 s timeout, and nothing else.
Unsigned, GitHub allows 60 of these an hour per address: one per start is far inside it.

From the answer: `tag_name` (`v1.0.1_2026.12.20` → `1.0.1_2026.12.20`), `html_url` (the release page, linked from Settings), and the
assets' names and `browser_download_url`s. The release notes (`body`) aren't shown in the app; the link is.

**Versions** are a number and the build's day, `1.0.1_2026.12.20` (changed after the first release, which was a bare
date; see RELEASE.md, "The version"), compared by the number part by part, then the date. A version that isn't one (`dev`,
a hand-made build) is never offered an update: Settings says it's a development build and shows what the latest
release is, without the button.

**The file for this computer** is `ericscastle-<GOOS>-<GOARCH>` (`.exe` on Windows), as `build.sh` names them. A
release without it, or without `SHA256SUMS` and its `.sig`, is shown as "no update for this computer".

The result is kept in memory (not on disk): `{current, latest, url, available, checkedAt, error}`. A failed check
(offline, rate-limited, GitHub down) is quiet on Home and said plainly in Settings, with the button to try again.

## Home: a version line

Under the library's line on Home, small and faint:

- `Version 1.0.0 (12 Dec 2026)`
- with an update: `Version 1.0.0 (12 Dec 2026) · Update to 1.0.1`, where "Update to 1.0.1" is a link to
  `#/settings/update`, which scrolls Settings to its Update section (as `#/settings/lichess` does for the account).

It follows the check's result as it arrives (the check finishes a few seconds after start; the socket says so).

## Settings: the Update section

A section of its own just above About (bar heading "Updates", `id="set-update-h"`), rows as the others:

| Row | What it shows |
|---|---|
| This version | `1.0.0 (12 Dec 2026)`, `windows · amd64` (moved here from About, which keeps the licence) |
| Latest | "1.0.1 (20 Dec 2026) is out" with a link to its release page; or "You have the latest version"; or why the check failed; "Checked 2 min ago". A **Check for updates** button, always there (also with the check on start turned off). |
| Update | **Update to 1.0.1 and restart**, when there is one. Then the download's progress (as the Stockfish download shows it), "Checking the file…", "Restarting…". |
| Check on start | A checkbox, on by default: "Look for a new version when the app starts". The note says it asks GitHub and sends nothing about you. |

The button asks first when something would be cut short: an analysis running or queued ("The analysis queue stops and
carries on after the restart"), a sync running. During a Lichess game it's disabled with the reason, and the server
refuses it too (409), as the fair-play lock refuses other things.

When the program's folder can't be written to (installed somewhere only an administrator can change), the row says so
and links to the release page to download it by hand.

## Installing

`POST /api/update/install` starts it; the socket's `update` messages carry its state and progress; `GET /api/update`
is the state now. In `internal/update`:

1. **Download** the binary to `<exe dir>/.ericscastle-update-<random>` (same folder, so the rename below stays on one
   disk), and `SHA256SUMS` and `SHA256SUMS.sig` into memory (each at most 64 KB; the binary at most 200 MB), with
   progress and the stall timeout the Stockfish download uses.
2. **Verify**: the signature over `SHA256SUMS` with the compiled-in key, then the binary's SHA-256 against its line.
   Any failure deletes the download and says why; nothing else is touched.
3. **Put it in place**, where `os.Executable()` (with symlinks resolved) says the running program is:
   - Mark it executable (0755) on Linux and the Mac.
   - Linux and Mac: rename the running file to `ericscastle.old` beside it (its name plus `.old`), then rename the new
     file to the program's name. Always a rename, never writing over the file: the Mac kills a program whose file was
     overwritten in place.
   - Windows: the same two renames (a running `.exe` can be renamed but not overwritten; `name.old.exe`), retried a
     few times over a second or two, since an antivirus may hold a new file briefly.
   - If the second rename fails, the first is undone.
4. **Restart**: the server closes as Ctrl+C closes it (syncs saved, the analysis queue and the sockets closed), then
   `main` starts the new file with the same arguments plus an environment variable `ERICSCASTLE_UPDATED=<old version>`:
   - Linux and Mac: `syscall.Exec`, so it's the same process in the same terminal window.
   - Windows: a new process in the same console (stdin, stdout, stderr passed on), then the old one exits.
   - The new process doesn't open a browser (the tab that's open reconnects), and it waits up to 5 s for its port to
     be free rather than moving to the next one, so that tab finds it again.
   - If starting the new file fails, the old file is put back and the old program starts again the same way.
5. **On the new program's start**: with `ERICSCASTLE_UPDATED` set, it deletes the `.old` file once it is serving, and
   the page, reconnected, says "Updated to 1.0.1" in a toast. The `.old` file of an update that never finished
   is deleted on the next normal start.

The data folder is never touched: it stays next to the program. A newer version must keep reading an older data
folder, as it does today.

## Testing

- **Go** (`internal/update`): version parsing and comparison; picking the asset; `SHA256SUMS` parsing; the signature
  (good, bad, missing, wrong key); a download that stalls, is too big or has the wrong hash; the swap and its undo in a
  temp folder (with a fake "running" file); all against an `httptest` GitHub. The API address and the public key are
  options of the updater; the app takes them from `ERICSCASTLE_UPDATE_API` and `ERICSCASTLE_UPDATE_KEY` when set (as
  the engine takes `ERICSCASTLE_DOWNLOAD_BASE`), which is how the browser suite points it at a fake.
- **Server**: the routes, the 409 during a Lichess game, the socket message.
- **Browser** (a new `update` suite): the Home line with and without an update, its link to the section, the Settings
  section's states (latest, available, failed, dev build), Check for updates, the checkbox. And one real update on Linux: the
  suite builds the app twice (an old and a new version, with `-X main.version`), serves the new one from a fake
  release signed by a test key, presses the button and checks that the page comes back on the new version and the
  `.old` file is gone.
- **By hand** (RELEASE.md's checklist gains a row): update from the previous release on Windows, a Mac and Linux.

## Docs

README (updates; the Mac steps are needed only for the first download), RELEASE.md (the key, the nine files, the new
check), ARCHITECTURE (`internal/update`, the routes, the restart), AS-BUILT (what differs from this plan), the Guide's
Settings line, and both languages' strings.
