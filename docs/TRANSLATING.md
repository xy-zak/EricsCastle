# Translating Eric's Castle

Every word Eric's Castle shows is in `web/i18n/`, one folder per language:

```
web/i18n/
  i18n.js          t(), th(), num(), LANG: loads the language's words in the browser
  en/              English, the source every other language is translated from
    app.js           the frame (top bar, dialogs), shared words (views, sides, dates), the engine's
                     install dialog, Guide and Settings
    board.js         the chessboard: pieces, squares, the promotion menu, the glyphs' words in a move tree
    library.js       the library and importing
    analyse.js       Analyse, the move list, the engine panel, the eval bar, move labels
    study.js         the Study tab: the shelf, importing and adding studies, a study's page, the reader (its engine,
                     tablebase and Wikibooks tabs, your notes), and the Study keys in the Guide
    play.js          Play, its setup, the board editor, start positions
    sync.js          the Explorer: Live sync, Other games
    progress.js      Progress: the charts, the year in review, then and now
    server.js        the server's sentences (errors, the engine's state, its pages); made from the Go code
  de/              German: the same files and keys
```

The language is a setting (`lang` in `config.json`, chosen in Settings → Appearance). The server
writes it into `<html lang>`, so the page knows it before any script runs; changing it reloads the page.

## Adding a language

1. Copy `web/i18n/en/` to `web/i18n/<code>/` (`fr`, `nl`, `pt-BR`…). The folder's name is the language tag browsers get, with a hyphen (`pt-BR`, not `pt_BR`); the catalog test checks it.
2. Translate every value. Keep the keys, every `{name}`, and every tag (`<b>`, `<kbd>`, `<code>`) as they are.
   `app.language` is the language's name in itself (`Français`), as Settings lists it.
3. `go test ./web` lists every key that is missing, extra, or has different `{holes}` or tags than English.

That's all: the server finds the language by its folder, and Settings offers it. While a translation
is under way, an entry left as `""` is shown in English (the test still lists it).

## The catalog files

Each file is a JavaScript module in a strict form that Go can read too (`web.ParseCatalog`):

```js
// comments and blank lines are free
export default {
  "library.games.one": "{n} game",
  "library.games.other": "{n} games",
};
```

- One entry per line, the value a JSON string (double quotes; `\"` inside).
- A key starts with its file's name: everything in `library.js` is `library.…`.
- `{name}` is filled in by the code. A key with `.one` and `.other` forms is chosen by the count `{n}`
  (`Intl.PluralRules`); a language that needs more forms adds `.zero`, `.two`, `.few` or `.many`.
- Tags only where the English has them: those strings are put into the page as HTML (`th()`), and the test checks
  every language keeps the same tags.

## In the code

- **Browser:** `import { t, th } from "../i18n/i18n.js"`. `t(key, args)` is text (for `textContent`, `el()`,
  `toast()`, `aria-label`, `data-tip`, dropdown options); `th(key, args)` is HTML for `innerHTML` templates: the
  catalog's tags stay and every value is escaped (pass `{ html: "…" }` for markup you built and escaped yourself).
  `num(n, digits)` writes a number with this language's decimal mark. `LANG` is the language's code.
  Never join translated pieces into a sentence (`name + " wins"`): give the whole sentence one key with holes
  (`"{name} wins"`), since word order differs between languages. Words a module needs as it loads (key labels, lists
  of choices) can be looked up then, since a change of language reloads the page.
- **Server:** a sentence a person reads is a `msg.Msg` defined at package level, with its English inline:
  `var errGone = msg.New("server.games.gone", "There's no game {id} in the library.")`, then
  `return errGone.With("id", id)` (or `.Wrap(store.ErrNotFound, "id", id)` to keep a sentinel for `errors.Is`). The
  server says it in the user's language (`s.say(err)`, `s.fail(w, status, err)`). After adding or changing one, run
  `go test ./internal/server -run TestServerCatalog -update` to rewrite `en/server.js`, then translate the new key in
  every other language's `server.js`.
- **Not translated:** the app's name, PGN files (tags, results and SAN stay standard), opening names (the Lichess
  list is English), the console window and command-line flags, and keys (`f` flips the board in every language).

## German (de)

Informal and friendly, as the English is: **du** (lower case), never Sie. Short sentences. German quotation marks
„…“. A space before `…`, as Duden writes an unfinished sentence: „Wird geladen …“.

| English | Deutsch |
|---|---|
| game | Partie (a chess game); Spiel only in "playing" |
| move · to move · side to move | Zug · ziehen · am Zug |
| position · start position · from the start | Stellung · Startstellung · aus der Grundstellung |
| White · Black · colour | Weiß · Schwarz · Farbe |
| king, queen, rook, bishop, knight, pawn | König, Dame, Turm, Läufer, Springer, Bauer |
| check · checkmate · stalemate | Schach · Schachmatt (Matt) · Patt |
| draw · draw offer · resign | Remis · Remisangebot · aufgeben |
| takeback | Zugrücknahme (take back: zurücknehmen) |
| hint | Hinweis |
| clock · time control · flag falls | Uhr · Bedenkzeit · die Zeit ist abgelaufen |
| promotion · promote | Umwandlung · umwandeln |
| castling · short · long · en passant | Rochade · kurz · lang · en passant |
| rank · file · square | Reihe · Linie · Feld |
| opening · book move | Eröffnung · Buchzug |
| variation · line (the engine's) | Variante · Variante |
| eval · eval bar · depth | Bewertung · Bewertungsbalken · Tiefe |
| engine | die Engine |
| library · import · duplicate | Bibliothek · importieren · Duplikat |
| player · result · speed · source | Spieler · Ergebnis · Tempo · Quelle |
| board · flip the board · board editor | Brett · Brett drehen · Brett-Editor |
| study · chapter · catalogue | Studie · Kapitel · Katalog |
| tablebase · note (your own) | Endspieltabelle · Notiz |
| friend (the opponent on this screen) | jemand an diesem Bildschirm; Freund only when short is needed |
| bot · strength | Bot · Spielstärke |
| arrow | Pfeil |
| data folder · settings | Datenordner · Einstellungen |
| key (on the keyboard) | Taste |
| Brilliant, Great, Best, Excellent, Good, Book, Inaccuracy, Mistake, Miss, Blunder | Brillant, Stark, Bester Zug, Exzellent, Gut, Buch, Ungenauigkeit, Fehler, Verpasst, Patzer |
| ultrabullet, bullet, blitz, rapid, classical, correspondence | Ultrabullet, Bullet, Blitz, Schnellschach, Klassisch, Fernschach |

The views are Bibliothek, Spielen, Analyse, Studien, Anleitung, Einstellungen and Brett-Editor. The buttons keep their
English signs (`+`, `−`, `↓`): `+ Importieren`.
