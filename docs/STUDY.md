# The Study tab: plan

> **Done (M8).** This was the plan, kept for history. The code as it is now is in [ARCHITECTURE.md](ARCHITECTURE.md) (rules 77–82, the API and the data folder); where the build differs from this plan is in [AS-BUILT.md](AS-BUILT.md#the-study-tab-studymd).

A new tab, **Study**, between Analyse and Play: a shelf of annotated studies (book studies of openings, endgames, middlegames and famous games, in chapters, with notes and side lines), and a reader for them, with Eric's own notes. The material comes from sources that already exist, never written by us: Lichess studies, Wikibooks' *Chess Opening Theory*, public-domain books, and Eric's own PGN files (purchased books among them).

This is the plan to follow, step by step, on the `study-tab` branch. What was actually built, and where it differs, goes into [AS-BUILT.md](AS-BUILT.md) as each step lands; the finished design moves into [ARCHITECTURE.md](ARCHITECTURE.md).

## Decisions (2026-12-08)

| Question | Decision |
|---|---|
| Where it lives | Its own tab, **Study**, left of Play: Explorer, Library, Analyse, **Study**, Play, Progress. Finding and reading studies both happen there. |
| Practice modes | None (2026-12-08): Guess the move and Drill (the old steps 7 and 8) are dropped. The reader is for reading, exploring a line on the board, the engine and the tablebase, and Eric's notes. |
| Fetched studies | Kept as local copies once fetched, so they work offline; refreshed on request. |
| Languages | German material too. Every study has a language, and the shelf filters by it. |
| Own books | Import: Eric's own PGN files (one file = one study, its games the chapters). |
| Analyse | Stays the game viewer. The reader hands a position to Analyse ("Analyse this position"); Analyse's Book tab later says which studies cover the position. |

## What we know about the sources

- **Lichess studies.** `GET /api/study/{id}.pgn` (all chapters), `GET /api/study/{id}/{chapter}.pgn`, `HEAD /api/study/{id}.pgn` (`Last-Modified`), `GET /api/study/by/{user}` (NDJSON `{id, name, createdAt, updatedAt, topics?}` in ms, `?topics=true`), `GET /api/study/by/{user}/export.pgn`. Public studies need no token; unlisted and private need a member's token with `study:read`. There is **no study search API**. A study has at most 64 chapters. *Checked* on 2026-12-08 with two real exports (`BJy6fEDf`, a Lichess Practice study; `WLw1qVDN`, Capablanca's *Chess Fundamentals* in algebraic notation):
  - each chapter is a game with `Event` ("<study>: <chapter>"), `StudyName`, `ChapterName`, `ChapterURL` (`https://lichess.org/study/<study>/<chapter>`), `Annotator` (the author's profile URL), `Orientation`, `ECO`/`Opening` ("?" when unknown), `UTCDate`, `UTCTime`, and `FEN`/`SetUp` for a set position;
  - notes are comments of several paragraphs (blank lines inside `{ }`), often before the first move;
  - square marks are `[%csl Gd6]` and arrows `[%cal Ge2e4,Rd1d8]` (colour letters G, R, Y, B) inside comments;
  - a chapter's `FEN` can carry castling rights its pieces can't have (`7k/8/8/8/8/8/8/R6K w Q - 0 1`): these must be dropped, not refused;
  - Practice chapters can be a bare position with no moves (the goal lives on lichess.org, not in the PGN).
  - Rights: the authors own their studies; Lichess's terms license the content to Lichess. We fetch a study when Eric asks for it, for his own use, and never ship one in the app.
- **Wikibooks, *Chess Opening Theory*** (CC BY-SA 4.0): about 2,670 pages, one per position, titled by the moves (`Chess Opening Theory/1. e4/1...e5/2. Nf3`). The MediaWiki API (`action=parse&prop=wikitext`) gives each page's text; templates: `{{Chess Opening Theory/Position …}}` (the header: ECO, responses), `{{Chess/board|moves=…|caption=…}}`, `{{Chess Opening Theory/Table}}` and a literal wikitable theory table. Ours to ship with attribution and the same licence on that content.
- **Lichess tablebase** (`https://tablebase.lichess.ovh/standard?fen=`): `category` (win, draw, loss, cursed-win, blessed-loss…), `dtz`, `dtm`, and `moves` best first (`uci`, `san`, `category`, `dtz`, `dtm`). Up to 7 pieces. No token.
- **Public-domain books** (Gutenberg, archive.org): descriptive notation and diagrams as images, so each needs converting by hand. Free in one country is not free in another (Edward Lasker, d. 1981: US only). Several already exist as Lichess studies made by volunteers, which the catalogue can point to.
- **Not usable:** Chessable, Chess.com lessons, Forward Chess (no export, no API).

## The shape of it

**A study** is a multi-game PGN, one game per chapter, with Lichess's chapter tags (`StudyName`, `ChapterName`, `Orientation`), so a Lichess export is already one. Its metadata sits beside it.

**The data folder:**

```
studies.json            {"studies": {"<id>": {title, author, language ("en", "de", … or ""), topics: [opening | middlegame |
                        endgame | tactics | games | other], eco: ["C60", …], source: {kind: "import" | "lichess" |
                        "wikibooks" | "catalogue", url?, study? (Lichess id), catalogue? (entry id), fetched?, modified?},
                        licence?, added, chapters (count)}}}: changed only through one read-change-write under a mutex,
                        as library.json is
studies/<id>.pgn        the chapters as fetched or imported, never rewritten by the reader
studies/<id>.json       Eric's side of it: {notes: {"<chapter>|<position key>|<uci or ''>": text}, place: {chapter,
                        path}, read: [chapter…],
                        orphans: {"<lichess chapter id>|<key>|<uci>": text}}
trash/studies/<stamp>-<id>[-n]/   a deleted study (its .pgn, .json and meta.json), as games go but in a folder of its own
cache/wikibooks/…       Wikibooks pages, 30 days; cache/tablebase/… tablebase answers, kept for good
```

Ids: `st-li-<lichess id>` (a Lichess study), `st-wb-<hash>` (a Wikibooks opening), `st-im-<hash of the text>` (an import; the same file twice is the same study).

Eric's notes are kept apart from the source PGN, keyed by chapter, position and move, so refreshing a study from Lichess doesn't lose them: a refresh moves the chapter numbers in the side file along with the chapters (by each chapter's Lichess id, so an inserted, deleted or reordered chapter keeps its notes), and the notes of a chapter Lichess dropped are kept in the side file's `orphans`, not deleted. Exporting a study merges the notes into its comments.

**The code:**

```
internal/pgn/tree.go        ParseTree: every game as a tree of moves (variations to any depth, comments before and
                            after, NAGs, [%csl]/[%cal] shapes, [%clk]/[%eval]), each node replayed (SAN, UCI, FEN, key)
internal/study/             the shelf in memory (the metadata, every chapter's positions by key), import, the sources
                            (Lichess, Wikibooks, the catalogue); knows the store through a
                            small interface, never HTTP
internal/study/catalogue.json  the curated shelf, embedded: pointers and metadata only
internal/lichess/study.go   StudyPGN, StudyModified (HEAD), UserStudies
internal/tablebase/         the tablebase client and its cache
internal/store/studies.go   studies.json, studies/, their trash
internal/server/study.go    the routes below
web/views/study.js          the tab: #/study (the shelf) and #/study/<id>/<chapter>[/<path>] (the reader)
web/views/studyshelf.js, studyreader.js, study.css   its own helpers (imported by study.js only)
web/analysis/movetree.js    MoveTree: a tree of moves with variations inline, comments, NAG glyphs, a cursor by path
web/liveengine.js           the live engine, moved out of analyse's own helper so Study can use it too
web/i18n/{en,de}/study.js   every word the tab shows
```

**The API** (all JSON, as the rest):

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/studies?q=&language=&topic=&source=` | the shelf: local studies, and catalogue entries not yet fetched (`local: false`) |
| GET | `/api/studies/{id}` | its metadata and chapters (name, orientation, start FEN, move count, ECO) |
| GET | `/api/studies/{id}/chapters/{n}` | one chapter's tree, with Eric's notes |
| POST | `/api/studies/import` | `{pgn, name?, title?, author?, language?, topics?}` → `{study, existing, errors: [{game, line, error}]}` (the new study, or the one it already is) |
| POST | `/api/studies/lichess` | `{url}` (a study or chapter link, or a bare id) → fetched and saved: `{study, existing, errors, chapter?}` |
| POST | `/api/studies/catalogue` | `{entry}`: fetch a catalogue entry |
| POST | `/api/studies/{id}/refresh` | fetch it again when its source changed (`HEAD` first for Lichess) |
| PATCH | `/api/studies/{id}` | `{title?, language?, topics?}` |
| DELETE | `/api/studies/{id}` | to the trash → `{key}` |
| POST | `/api/studies/restore` | `{key}` → the study, back from the trash (409 if its id is on the shelf again) |
| GET | `/api/studies/{id}/pgn` | the study as a file, Eric's notes merged in |
| PUT | `/api/studies/{id}/notes` | `{chapter, key, uci, text}` ("" removes it) |
| PUT | `/api/studies/{id}/place` | `{chapter, path}`: where the reader stands |
| GET | `/api/studies/at?fen=` | the studies and chapters reaching this position (for Analyse's Book tab) |
| GET | `/api/tablebase?fen=` | the tablebase's answer (≤ 7 pieces), cached |
| GET | `/api/wikibooks?fen=` | the Wikibooks page for this position, as plain paragraphs and its responses |

**Fair play.** Studies are reference material. While a Lichess game is in progress the Study tab shows the lock as Analyse does, and the server refuses these routes, with the same status (403) and sentence as the explorer: `GET /api/studies/{id}/chapters/{n}`, `GET /api/studies/at`, `GET /api/studies/{id}/pgn` and `GET /api/tablebase`, and later `GET /api/wikibooks`, `GET /api/studies/wikibooks/preview` and `POST /api/studies/wikibooks` (rule 69's lock, extended; the last two since the quality review, as each looks a position up by its moves). The shelf itself stays open: list, get, import, add from Lichess, patch, delete and restore are a library, not an aid. *Built in step 5's server half.*

## Steps

Each step ends with its tests passing (Go; the browser suite for steps touching `web/`, one heavy run at a time), a page-load check for any `web/` change, AS-BUILT updated, and a commit on `study-tab`. Shared files that other branches are editing heavily (`web/app.js`, `web/views/analyse.js`, `test/e2e/run.js`, `web/i18n/*/app.js`) are touched as little and as late as possible, since other branches are often editing them too. The branch is kept rebased on `main`.

### 1. The move tree (Go)
`internal/pgn/tree.go`, new, beside `Parse` and not changing it (M7's saved variations live in `parse.go` and `variations.go`). `ParseTree(text) ([]*Tree, []*Error)`: `Parse` splits and checks the games as now; each game's `Raw` is then lexed again into a tree. Every node: SAN, UCI, FEN, key, ply, NAGs, comment after, comment before (a variation's opening comment), shapes, clock, eval, children (the first the main continuation). Comments keep their paragraphs. An illegal move inside a variation ends that variation there, with a warning, instead of losing the chapter. A FEN tag's impossible castling rights are dropped. Tests: variations several deep, comments in every place, NAGs and `!?` marks, shapes, a set-up position, the two Lichess quirks above, the paths (`"0.1.0"`) and finding a node by path, and a game whose tree's mainline equals `Parse`'s.

### 2. Studies in the data folder, import and Lichess (Go)
The store's `studies.json`, `studies/`, trash. `internal/study`: the shelf in memory, import (one PGN = one study; a title from `StudyName`, `Event` or the file's name; language and topics given or left blank), the position index over every chapter. `internal/lichess/study.go` and `POST /api/studies/lichess` (study and chapter links, bare ids, the 64-chapter limit, 404, 429). The routes above for list, get, chapter, import, patch, delete, pgn. Go tests with an `httptest` Lichess.

### 3. The Study tab and its shelf
The tab between Analyse and Play (`ORDER`; the number keys are gone from the app, so there is nothing to renumber and no keys to add, here or in the Guide), `#/study` and a simple page per study, `#/study/<id>` (the details, the chapters as a list, Edit, Download PGN, Delete), ahead of the reader that replaces it in step 4. The shelf: a table of studies (title, author, language, topics, chapters, source, last read), search, filters for language, topic and source, Import (choose files, drop, or paste; title, language, topics) and Add from Lichess (a link), delete with undo. English and German words. The e2e suite `study.test.js`, with a fake Lichess study export in `fakesites.js`.

### 4. The reader *(done; see AS-BUILT, "Steps 4 and 5, the reader")*
`MoveTree` (shared, in `web/analysis/`), and the reader: the chapters in a side list (read ones marked), the board with the chapter's orientation and each node's arrows and marks, the notes in reading order under the board or beside it, NAG glyphs, ← → through the line, ↑ ↓ between variations, Home/End, the place kept per study. "Analyse this position" opens Analyse's free board with the line (`#/analyse/line/<FEN>/<uci,…>`, a small addition to Analyse's routes). The opening's name per position, from the openings list.

*What changed:* the chapters are not a side list: the reader has Previous, Next and a picker, and the study's page lists them (read ones ticked, and Continue reading). ↑ ↓ are not bound, as the brief for the reader said to add no keys beyond Analyse's small set (← → Home End f, and Esc to leave an explored line). "Analyse this position" opens the address Analyse already has, `#/analyse/fen/<FEN>`, so Analyse got no `#/analyse/line/…` route. A move made on the board that the chapter doesn't have starts an explored line (a strip under the tree, not saved). The opening's name per position is not shown yet.

### 5. Engine and tablebase in the reader *(done: the server half, then the browser half in the reader)*
The live engine moved to `web/liveengine.js` (Analyse keeps working exactly as before); in the reader it is off until switched on. `internal/tablebase` and `/api/tablebase`; a tablebase line for 7 pieces or fewer (win, draw or loss, and the best moves with their distance). The fair-play lock over the tab and its routes.

*What changed:* the reader's engine is off the first time and remembered under its own key (`ericscastle.study.engine`), so `LiveEngine` takes the key as an option; a locked reader shows the lock's sentence and a link to the game in place of the chapter, and loads it again when the lock lifts.

### 6. Eric's notes *(done; see AS-BUILT, "Step 6")*
A note on any position in any chapter, saved as he types (as the contact field is); shown with the study's own notes and marked as his; merged into the export; kept across a refresh (moved to the chapter's new number; those of a chapter Lichess dropped are kept as orphans).

*Steps 7 (Guess the move) and 8 (Drill) were dropped on 2026-12-08: not needed. The numbers of the steps after them are kept.*

### 9. Finding studies: catalogue, authors, your own *(done; see AS-BUILT, "Step 9")*
- **The catalogue:** a curated `catalogue.json` of good Lichess studies (Lichess Practice, book conversions such as *Chess Fundamentals*, well-known authors), each with its language, topics, ECO codes and level, every id checked to exist. Shown on the shelf as "not downloaded yet", one click to fetch.
- **Authors:** a Lichess name lists that player's public studies to pick from.
- **A quick start with a big shelf:** *done in step 5's server half* (`cache/studies.json`; see AS-BUILT). Loading the shelf parsed every study (about 1 s per MB on the Pi, step 2); now each study's chapter summaries and positions are kept in `cache/`, checked against its file's size and time as the library index is, and only what changed is parsed.
- **Your Lichess studies:** the signed-in account's studies, private ones included, once the sign-in has `study:read` (added to the scopes; an older sign-in is asked to sign in again).
- **Refresh:** a study from Lichess says when its source has changed (`Last-Modified`), and can be fetched again.

### 10. Wikibooks *(done; see AS-BUILT, "Step 10")*
The client (the MediaWiki API, cached 30 days, the User-Agent), wikitext to plain paragraphs and responses, and an index of every page by position key (made once by a script under `scripts/`, embedded), so transpositions find their page. Shown as a Wikibooks pane for the position in the reader, with attribution and the licence. "Add as a study": an opening's page and the pages under it, to a chosen depth, as chapters. German Wikibooks checked for what it has.

### 11. Analyse links *(done; see AS-BUILT, "Step 11a" and "Step 11b")*
Analyse's Book tab lists the studies and the Wikibooks page for the position (`/api/studies/at`), each opening the reader there. Analyse's move list shows an imported game's own variations and comments with `MoveTree` (the one-variation list stays for exploring). M7's saved variations are the top-level ones: a node's `RAV` is its `Variation.N`, so Remove still works on them from the tree.

### 12. Finish *(done: the docs, the whole Go and browser runs, the review and its fixes, the PR)*
The Guide's Study section (its tile's third point is now Eric's notes), README's table, ARCHITECTURE (parts, rules, API, data folder), PLAN (the milestone), TRANSLATING if the new word file needs a line; the whole Go and browser suites; a review of the branch; a PR into `main`.

### Later, if wanted
Public-domain classics converted by us into a separate content repository (descriptive notation to SAN, checked move by move), listed in the catalogue. Puzzles from the Lichess puzzle database (CC0) by a study's openings and themes.
