# Eric's Castle architecture

How Eric's Castle is put together and the rules that keep it simple. What it will become, milestone by milestone, is in [PLAN.md](PLAN.md). This file describes what exists now (M0: the skeleton), and grows with the code.

---

## What it is, and the constraints that shape it

Eric's Castle is one program that runs on the user's own computer. It serves the app to the browser on that computer and keeps everything in a folder of plain files. It is built and shipped the way MotherGoose is.

1. **One binary, nothing to install.** Go with no cgo (`CGO_ENABLED=0`), so every target cross-compiles from any machine. The whole UI is embedded (`web/embed.go`). There is no database. Stockfish, from M3, is downloaded on first use rather than shipped.
2. **One user, on this computer.** The server listens on `127.0.0.1` only. There are no accounts. `guard` refuses requests that name another host, that come from another website, or that try to frame the app.
3. **No build step for the UI.** Plain HTML, CSS and JavaScript ES modules, served as they are on disk. There is no bundler, no framework and nothing to compile.
4. **A data folder people can read and edit by hand.** Settings are JSON. Games will be standard `.pgn` files. Everything is safe to back up or copy.

---

## The parts

```
cmd/ericscastle/     flags, banner, browser launch, shutdown
internal/store/      the data folder: config.json (settings); atomic writes; broken files set aside
internal/server/     routes, guard (Host / cross-site / framing / CSP), JSON API, the embedded UI
web/                 the UI, embedded:
  index.html           the one page; the server writes data-theme and data-motion into it
  tokens.css           palette, light/dark (light-dark()), Allo, sizes, motion, layers: no styles of its own
  theme.css            shared components: the five controls, top bar, finder, menu, dialog, toast, tip, tables, bars
  app.css              the views' layout
  ui.js                shared helpers: esc/el, api(), motion(), toast, tips, keys, dialog, the menu and dropdown
  state.js             the state object S, the app{} hooks, the settings' choices
  app.js               entry: start-up, router (#/view), settings, finder commands, app-wide keys
  finder.js            the finder (/)
  views/               library, play, analyse, guide, settings (+ stage.js, shared until the board exists)
  fonts/               Allo (SIL OFL 1.1)
scripts/build.sh     all 6 targets into dist/ (build.ps1 on Windows)
```

**Dependency rules.**
- `cmd → server → store`. Nothing goes the other way.
- The server never opens a file in the data folder itself: it asks the store. The only files it reads directly are from the embedded `web.FS`.
- The browser code depends on the server only through HTTP. It shares no code with Go, so the API below is the contract.
- In the UI, views never import `app.js`. They ask for things through the `app` object in `state.js` (`app.go`, `app.setSettings`, `app.cycle`, `app.revealData`, `app.find`), so there are no import cycles.

---

## Rules

### Server
1. **Every route goes through `guard` first.** `loopbackHost` accepts `localhost`, `*.localhost` and loopback IPs, which stops DNS rebinding. `http.CrossOriginProtection` refuses cross-site writes. The headers forbid framing and allow only our own scripts (CSP).
2. **JSON bodies need `Content-Type: application/json`** (`decodeBody`), which is a second guard against cross-site requests. Unknown fields are refused.
3. **Store errors wrap `ErrNotFound`, `ErrInvalid` or `ErrExists`,** with a sentence a person can read. `storeError` maps them to 404/400/409 and sends the sentence as `{"error": …}`, which the UI shows as it is.
4. **Every write in the data folder is atomic** (`writeAtomic`: a temporary file, fsync, rename, fsync the folder). A file that won't parse is renamed `<name>.broken-<time>` and the defaults are used, so start-up never fails on a bad file.

### UI
5. **Views are HTML strings or elements.** Every value from data goes through `esc()` or `textContent`.
6. **A view is `{ title, render(root) }`.** `render` may return a cleanup function, which runs when the view is left (listeners on `window` and `document` are removed there).
7. **One look per kind of control,** documented at the top of `theme.css`: quiet `[ brackets ]`, ruled action boxes (teal `+` adds, red `−` removes), inline actions, `VALUE ⌄` dropdowns (one shared menu), and in-place fields. Something not built yet is `aria-disabled="true"` with `data-soon="<what>"`. It shows dashed, and says it isn't built yet when pressed.
8. **Every action has a key,** registered with `key()` in `ui.js` and named in its tooltip (`withKey`). `?` lists them, grouped. A key can be limited to one view.
9. **The app's own surfaces, never the browser's:** tooltips (`data-tip`), toasts, dialogs (`dialog()` / `ask()`), the dropdown menu and the finder.
10. **Colour is rationed and never alone.** Use the palette tokens only. A state also has a glyph, a shape or a word (see the move labels in `views/stage.js`).
11. **Motion** is `data-motion` on `<html>`: `expressive` (springs), `calm` (`--spring` becomes `--ease`) or `off` (all durations become 0). The OS's reduce-motion setting forces off. JS asks `motion()`.
12. **Theme** is `data-theme` on `<html>`: `system`, `light` or `dark`. Every colour token is written once as `light-dark(light, dark)`, and `color-scheme` picks the side.
13. **Breakpoints:** `max-width: 900px` and `max-width: 560px`. No other widths.

---

## API (so far)

| Method | Route | Purpose |
|---|---|---|
| GET | `/` | the app, with the settings written into `<html>` |
| GET | `/static/…` | the embedded UI (fonts cached for a year, everything else revalidated) |
| GET | `/api/info` | `{version, data, os, arch}` |
| GET | `/api/settings` | `{theme, motion}` |
| PATCH | `/api/settings` | change some settings, e.g. `{"theme": "dark"}` → the settings as they now are |
| POST | `/api/data/reveal` | open the data folder in the file manager |

## Data folder (so far)

```
data/
  config.json      {"theme": "system|light|dark", "motion": "expressive|calm|off"}, written on the first change
```

---

## Testing

- `go test ./...` covers the store (defaults, saving, refusing unknown values, broken files set aside, no temp files left behind) and the server (the host check, refused cross-site writes, security headers, the settings API and its errors, settings in the first paint, static files, 404s).
- Use `go test -race ./...` on a machine that supports it. The Raspberry Pi's 39-bit address space can't run the race detector.
- There is no automated browser test in the repository yet. After UI changes, open every view in both themes, try the finder (`/`), the keys list (`?`), `T` and `M`, and a narrow window (390 px).
