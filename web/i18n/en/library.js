// Eric's Castle in English: the Library (views/library.js): the Lichess players, the table of games
// with its filters, sorting and paging; and importing (views/import.js): pasting PGN or FEN, reading
// files, and what an import found.
//
// English is the source every other language is translated from (docs/TRANSLATING.md). One entry per line:
// "key": "text", where the key starts with this file's name. {name} is filled in by the code; a key with .one and
// .other forms is picked by the count {n}, and {count} is that count as the language writes it ("1,234"). Tags
// (<code>) only where the code uses th().
export default {
  // ── the games' bar and the empty library ──
  "library.games": "Games",
  "library.importButton": "+ Import ⌄",
  "library.importTip": "Import games or a position",
  "library.empty": "The library is empty.",
  "library.emptyText": "Import games as PGN (paste them, choose files, or drop <code>.pgn</code> files anywhere on this page), play a game here, or sync from Lichess and Chess.com. Every game is listed by player, opening, result and date, with each player's accuracy once it's analysed.",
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
  "library.owner.othersTip": "Everyone else's games: imported, or synced from other players",
  // beside the tabs: "You play as ericthered, Eric · Change"
  "library.names": "You play as {names}.",
  "library.namesChange": "Change",
  "library.namesNone": "Which imported games are yours?",
  "library.namesAdd": "+ Your names",
  "library.namesSet": "Your names in Settings",
  "library.none.mine": "None of your games yet.",
  "library.none.mineText": "Games you play here are yours, and so is any game with one of your names on either side. Add the names you play under in Settings: your Lichess username, the name on your imported games.",
  "library.none.others": "No one else's games yet.",
  "library.none.othersText": "Every game in the library has you in it. Import someone else's games, or sync another player.",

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
  "library.sortTip": "{sort}",
  "library.sortTipOn": "{sort}, the other way",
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
  "library.filterGame": "The game",
  "library.filterLibrary": "In the library",
  "library.inAnalyse": "In Analyse",
  "library.inAnalyseTip": "The game open in Analyse",
  "library.filter.result": "Result",
  "library.filter.speed": "Speed",
  "library.filter.opening": "Opening",
  "library.filter.source": "Source",
  "library.filters": "Filters",
  "library.filter.date": "Date",
  "library.any": "Any",
  "library.playerPlaceholder": "Any player",
  "library.playerTip": "Type a name: the library's players are offered",
  "library.openingPlaceholder": "Any opening",
  "library.openingTip": "Type an opening, or an ECO code such as B90",
  // a note on a suggested player: you, or an engine
  "library.you": "you",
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
  // the pager: "‹ Prev 1 2 3 … 12 … 384 Next ›" and "1–100 of 38,201"
  "library.pages": "Pages",
  "library.page.prev": "Previous page",
  "library.page.next": "Next page",
  "library.page.prevShort": "Prev",
  "library.page.nextShort": "Next",
  "library.page.go": "Page {n}",
  "library.page.range": "{from}–{to} of {total}",

  // the search field's name
  "library.key.search": "Search the games",

  // ── analysis (M4): the Accuracy column, its filters and sort, Analyse all and the queue's line ──
  "library.sortBy.accuracy": "Sort by accuracy",
  "library.filter.analysed": "Analysed",
  "library.filter.label": "Label",
  "library.analysed.yes": "Analysed",
  "library.analysed.no": "Not analysed",
  "library.analysedTip": "Games with an analysis, or without one (games that can't be analysed are in neither)",
  "library.labelTip": "Games with at least one move given this label: the player's moves, else yours, else either side's",
  // the Accuracy cell: a dash, a queued game, the game being analysed ("34%"), and the tooltip of an analysed one:
  // "Accuracy: White 87.4, Black 72.1. Played like ≈2050 and ≈1610 (an estimate). White: Mistake 2, Blunder 1."
  "library.acc.cant": "This game can't be analysed: its moves can't be read, or it isn't standard chess",
  "library.acc.none": "Not analysed yet",
  "library.acc.queued": "Queued",
  "library.acc.queuedTip": "Waiting its turn to be analysed",
  "library.acc.pct": "{pct}%",
  "library.acc.runningTip": "Being analysed: {ply} of {plies} half-moves",
  "library.acc.tip": "Accuracy: White {white}, Black {black}. Played like {wperf} and {bperf} (an estimate).",
  "library.acc.tipLabels": "{side}: {list}.",
  "library.acc.count": "{label} {n}",
  // Analyse all, beside the queue's line
  "library.analyseAll": "Analyse all",
  "library.analyseAllTip": "Analyse every game here that isn't analysed yet",
  "library.analyseAllTipN.one": "Analyse the {count} game here that isn't analysed yet",
  "library.analyseAllTipN.other": "Analyse the {count} games here that aren't analysed yet",
  "library.analyseAllNone": "Every game here is analysed",
  // the queue's line: "Analysing Zak – Bob ▬ 12 of 80 half-moves · 14 more queued [ Cancel ]"; idle: "112 of 139 analysed"
  "library.queue.game": "{white} – {black}",
  "library.queue.aGame": "a game",
  "library.queue.running": "Analysing {game}",
  "library.queue.auto": "Auto-analysing {game}",
  "library.queue.progress": "{ply} of {plies} half-moves",
  "library.queue.more.one": "{count} more queued",
  "library.queue.more.other": "{count} more queued",
  "library.queue.waiting.one": "{count} game queued for analysis",
  "library.queue.waiting.other": "{count} games queued for analysis",
  "library.queue.idle.one": "{done} of {count} game here analysed",
  "library.queue.idle.other": "{done} of {count} games here analysed",
  "library.queue.autoOff": "Auto-analyse is off",
  "library.queue.cancel": "Cancel",
  "library.queue.cancelTip": "Stop analysing: the game running now and every queued one",
  "library.queue.cancelled": "Analysis cancelled.",
  "library.queue.queued.one": "{count} game queued for analysis.",
  "library.queue.queued.other": "{count} games queued for analysis.",
  "library.queue.nothing": "Nothing to analyse here: every game is analysed or queued.",

  // the card for a game: its date and result, the colour and the opponent, the numbers, how to open it
  // for a screen reader

  // ── importing (import.js) ──
  "library.import.reading": "Reading {name}…",
  "library.import.readingFiles": "Reading {count} files…",
  "library.import.emptyFile": "There's nothing in this file.",
  // what an import found, its parts joined by app.listSep: "38 added · 2 duplicates"
  "library.import.added": "{count} added",
  "library.import.duplicates.one": "{count} duplicate",
  "library.import.duplicates.other": "{count} duplicates",
  "library.import.unread": "{count} couldn't be read",
  "library.import.none": "No games found",
  "library.import.single": "1 game added. Here it is.",
  // the list of games that couldn't be read
  "library.import.unreadTitle.one": "1 game couldn't be read",
  "library.import.unreadTitle.other": "{count} games couldn't be read",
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

  // ── ticking games (the first column), the selection's bar, favourites and deleting ──
  "library.tick": "Tick",
  "library.sel.label": "Ticked games",
  "library.tickTip": "Tick this game · Shift-click ticks every game from the last one ticked",
  "library.tickPage": "Tick every game shown",
  // the bar over the table: "12 selected · Select all 4,212 matching · ★ Favourite · ☆ Unfavourite · Delete · Clear"
  "library.sel.count.one": "{count} selected",
  "library.sel.count.other": "{count} selected",
  "library.sel.all.one": "Select the {count} matching",
  "library.sel.all.other": "Select all {count} matching",
  "library.sel.allTip": "Every game the filters match, not only the ones shown",
  "library.sel.analyse": "Analyse selected",
  "library.sel.analyseTip": "Analyse the ticked games that aren't analysed yet, in the table's order",
  "library.sel.analyseNone": "Nothing to analyse: every ticked game is analysed or already waiting.",
  "library.sel.fav": "★ Favourite",
  "library.sel.favTip": "Make the ticked games favourites",
  "library.sel.unfav": "☆ Unfavourite",
  "library.sel.unfavTip": "The ticked games are no longer favourites",
  "library.sel.delete": "− Delete",
  "library.sel.deleteTip": "Delete the ticked games (asks first). Games synced from an account in Live sync stay.",
  "library.sel.clear": "Clear",
  "library.sel.clearTip": "Untick every game",
  "library.sel.faved.one": "{count} game is a favourite.",
  "library.sel.faved.other": "{count} games are favourites.",
  "library.sel.unfaved.one": "{count} game is no longer a favourite.",
  "library.sel.unfaved.other": "{count} games are no longer favourites.",
  // deleting: asks first; games of an account in Live sync stay (protected)
  "library.del.title.one": "Delete {count} game?",
  "library.del.title.other": "Delete {count} games?",
  "library.del.text": "Their files and analysis go. You can restore them from Settings → Data → Trash for 30 days.",
  "library.del.textKept.one": "Their files and analysis go. You can restore them from Settings → Data → Trash for 30 days. {count} synced game will stay.",
  "library.del.textKept.other": "Their files and analysis go. You can restore them from Settings → Data → Trash for 30 days. {count} synced games will stay.",
  "library.del.button": "− Delete",
  "library.del.done.one": "{count} game deleted.",
  "library.del.done.other": "{count} games deleted.",
  "library.del.undo": "Undo",
  "library.restore.one": "Restored {count} game.",
  "library.restore.other": "Restored {count} games.",
  // {names}: "Z_sl", "Z_sl and erik", "Z_sl, erik and Bob"
  "library.del.synced": "Synced games can't be deleted. Remove {names} from Live sync on the Explorer tab first: their games stay, and can then be deleted.",
  "library.del.and": "{list} and {last}",
  "library.del.openSync": "Open the Explorer",
  // the star: on each row, and in Analyse
  "library.fav.on": "A favourite: click to unfavourite it",
  "library.fav.off": "Make this game a favourite",
  "library.fav.added": "A favourite now.",
  "library.fav.removed": "No longer a favourite.",
  "library.filter.favourite": "Favourites",
  "library.favTip": "Only your favourite games",
};
