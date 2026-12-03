// Eric's Castle in English: the Library (views/library.js): its title page, the Lichess players, the table of games
// with its filters, sorting and paging, and its keys; and importing (views/import.js): pasting PGN or FEN, reading
// files, and what an import found.
//
// English is the source every other language is translated from (docs/TRANSLATING.md). One entry per line:
// "key": "text", where the key starts with this file's name. {name} is filled in by the code; a key with .one and
// .other forms is picked by the count {n}, and {count} is that count as the language writes it ("1,234"). Tags
// (<code>) only where the code uses th().
export default {
  // ── the title page ──
  "library.sub": "A chess library and analysis room.",
  "library.players": "Lichess players",
  "library.playersNone": "None yet. Add any Lichess username and its games are synced into the library.",
  "library.addPlayer": "+ Player",
  "library.syncing": "Syncing from Lichess",
  // the summary under the title, its parts joined by " · ": "1,234 games · newest from 28 Nov 2026 · no Lichess players yet"
  "library.gameCount.one": "{count} game",
  "library.gameCount.other": "{count} games",
  "library.newest": "newest from {date}",
  "library.noPlayers": "no Lichess players yet",

  // ── the games' bar and the empty library ──
  "library.games": "Games",
  "library.importButton": "+ Import ⌄",
  "library.importTip": "Import games or a position",
  "library.empty": "The library is empty.",
  "library.emptyText": "Import games as PGN (paste them, choose files, or drop <code>.pgn</code> files anywhere on this page), play a game here, or sync from Lichess. Every game is listed by player, opening, result and date, with each player's accuracy once it's analysed.",
  "library.pasteButton": "+ Paste PGN",
  "library.pasteTip": "Paste PGN; the Import menu",
  "library.chooseTip": "Choose .pgn files; the Import menu",
  "library.playGame": "Play a game",
  "library.howItWorks": "How it works",

  // ── your games or the others' (the tabs above the filters), and who you are ──
  "library.owner.label": "Whose games",
  "library.owner.all": "All games",
  "library.owner.mine": "Your games",
  "library.owner.others": "Other games",
  "library.owner.allTip": "Every game in the library",
  "library.owner.mineTip": "Games played here, and games with one of your names",
  "library.owner.othersTip": "Everyone else's games: imported, or synced from other Lichess players",
  // beside the tabs: "You play as ericthered, Eric · Change"
  "library.names": "You play as {names}.",
  "library.namesChange": "Change",
  "library.namesNone": "Which imported games are yours?",
  "library.namesAdd": "+ Your names",
  "library.namesSet": "Your names in Settings",
  "library.none.mine": "None of your games yet.",
  "library.none.mineText": "Games you play here are yours, and so is any game with one of your names on either side. Add the names you play under in Settings: your Lichess username, the name on your imported games.",
  "library.none.others": "No one else's games yet.",
  "library.none.othersText": "Every game in the library has you in it. Import someone else's games, or sync another Lichess player.",

  // ── the Import menu, and dropping files ──
  "library.pastePGN": "Paste PGN",
  "library.pastePGNNote": "one game or many",
  "library.pasteFEN": "Paste FEN",
  "library.pasteFENNote": "a position to analyse",
  "library.choose": "Choose files",
  "library.drop": "Drop to import",
  "library.dropNote": ".pgn files, one game or many each",
  "library.onlyPGN": "Only .pgn files can be imported.",
  "library.nothingThere": "Nothing to import there.",

  // ── the table: its columns, and the sort tooltips ("Sort by date · S next column, R reverse") ──
  "library.col.date": "Date",
  "library.col.result": "Result",
  "library.col.opening": "Opening",
  "library.col.speed": "Speed",
  "library.col.moves": "Moves",
  "library.col.accuracy": "Accuracy",
  "library.col.rating": "Rating",
  "library.sortBy.date": "Sort by date",
  "library.sortBy.white": "Sort by white",
  "library.sortBy.black": "Sort by black",
  "library.sortBy.result": "Sort by result",
  "library.sortBy.opening": "Sort by opening",
  "library.sortBy.speed": "Sort by speed",
  "library.sortBy.moves": "Sort by moves",
  "library.sortBy.whiteElo": "Sort by White's rating",
  "library.sortBy.blackElo": "Sort by Black's rating",
  // {sort} is one of the library.sortBy words above
  "library.sortTip": "{sort} · S next column, R reverse",
  "library.sortTipOn": "{sort}, the other way · S next column, R reverse",
  // the speeds, as the table and the Speed filter name them
  "library.speed.ultrabullet": "Ultrabullet",
  "library.speed.bullet": "Bullet",
  "library.speed.blitz": "Blitz",
  "library.speed.rapid": "Rapid",
  "library.speed.classical": "Classical",
  "library.speed.correspondence": "Correspondence",
  "library.speed.untimed": "Untimed",
  // in the table: an engine's mark after its name, and its level as its rating when it has no Elo (Lichess AI)
  "library.bot": "Bot",
  "library.level": "Level {n}",

  // ── the filters ──
  "library.filter.player": "Player",
  "library.filter.colour": "Colour",
  "library.filter.result": "Result",
  "library.filter.speed": "Speed",
  "library.filter.opening": "Opening",
  "library.filter.source": "Source",
  "library.filters": "Filters",
  "library.filter.date": "Date",
  "library.any": "Any",
  "library.eitherColour": "Either",
  "library.colourTip": "The colour the player had: pick a player first",
  "library.playerPlaceholder": "Any player",
  "library.playerTip": "Type a name: the library's players are offered",
  "library.openingPlaceholder": "Any opening",
  "library.openingTip": "Type an opening, or an ECO code such as B90",
  // a note on a suggested player: you, or an engine
  "library.you": "you",
  "library.asWhite": "As White",
  "library.asBlack": "As Black",
  // the results: the player's (won, lost, drawn), or with no player chosen, White's and Black's
  "library.won": "Won",
  "library.lost": "Lost",
  "library.drawn": "Drawn",
  "library.whiteWon": "White won",
  "library.blackWon": "Black won",
  // the sources (the others are Lichess and Chess.com)
  "library.source.local": "Played here",
  "library.source.import": "Imported",
  "library.from": "From",
  "library.to": "To",
  "library.fromTip": "Games on or after this date: 2025, 2025-03 or 2025-03-14",
  "library.toTip": "Games on or before this date",
  "library.datePlaceholder": "yyyy-mm-dd",
  "library.badDate": "Dates look like 2026-12-03, 2026-12 or 2026.",
  "library.search": "Search the games…",
  "library.searchTip": "Search the games by any words: players, opening, event, site",

  // ── no games match, and paging ──
  "library.noMatch": "No games match.",
  "library.noMatchText": "Nothing in the library fits every filter at once. Loosen one, or clear them all.",
  "library.clear": "Clear filters",
  // games shown of all of them: "120 of 1,234"
  "library.countOf": "{shown} of {all}",
  "library.more": "More",
  "library.moreTip": "Show the next {page}",
  "library.allGames.one": "{count} game",
  "library.allGames.other": "All {count} games",

  // ── the Library's keys ──
  "library.key.next": "Next game in the table",
  "library.key.search": "Search the games",
  "library.key.player": "Filter by a player",
  "library.key.opening": "Filter by an opening",
  "library.key.owner": "All games, your games, other games",
  "library.key.prev": "Previous game in the table",
  "library.key.open": "Open the game under the cursor",
  "library.key.sort": "Sort by the next column",
  "library.key.reverse": "Reverse the order",
  "library.key.more": "Show the next {page} games",
  "library.key.import": "Import: paste PGN or FEN, choose files",

  // ── importing (import.js) ──
  "library.import.reading": "Reading {name}…",
  "library.import.readingFiles": "Reading {count} files…",
  "library.import.emptyFile": "There's nothing in this file.",
  // what an import found, its parts joined by " · ": "38 added · 2 duplicates"
  "library.import.added": "{count} added",
  "library.import.duplicates.one": "{count} duplicate",
  "library.import.duplicates.other": "{count} duplicates",
  "library.import.unread": "{count} couldn't be read",
  "library.import.none": "No games found",
  "library.import.one": "1 game added. Here it is.",
  // the list of games that couldn't be read
  "library.import.unreadTitle.one": "1 game couldn't be read",
  "library.import.unreadTitle.other": "{n} games couldn't be read",
  "library.import.leftOut.one": "This game was left out; the rest were imported.",
  "library.import.leftOut.other": "These games were left out; the rest were imported.",
  "library.import.file": "File",
  "library.import.game": "Game",
  "library.import.line": "Line",
  "library.import.problem": "Problem",
  // Paste PGN (its text area shows an example game, then library.paste.many)
  "library.paste.many": "One game or many.",
  "library.paste.hint": "Ctrl+Enter imports.",
  "library.paste.import": "+ Import",
  "library.paste.nothing": "Nothing to import.",
  // Paste FEN; {error} is chess.js's, in English
  "library.fen.text": "A position to analyse, as FEN.",
  "library.fen.analyse": "Analyse",
  "library.fen.bad": "That isn't a position: {error}.",
};
