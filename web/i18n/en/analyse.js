// Eric's Castle in English: Analyse (views/analyse.js): the page, the controls, the game's headers, the Book tab,
// the live engine's states and the keys; and the analysis widgets: the move list, the engine panel and the move
// labels (analysis/*.js).
//
// English is the source every other language is translated from (docs/TRANSLATING.md). One entry per line:
// "key": "text", where the key starts with this file's name. {name} is filled in by the code. Tags only where the
// code uses th(). Moves (e4, 12… Nf6), scores, opening names, ECO codes and players' names are never translated.
export default {
  // ── arriving ──
  "analyse.opening": "Opening…",
  // {error} is chess.js's own words, in English
  "analyse.badFen": "That position can't be set up: {error}.",
  "analyse.freeBoard": "Free board",
  "analyse.freeTip": "Analyse from the start position",
  // in the top bar: start again, forgetting the game or the moves on show
  "analyse.new": "New analysis",
  "analyse.newTip": "A new analysis: the free board at the start position",

  // ── the board's controls ──
  "analyse.evalTip": "The eval bar: White's chances, by the engine",
  "analyse.start": "Start",
  "analyse.prev": "Previous move",
  "analyse.next": "Next move",
  "analyse.end": "End",
  "analyse.flip": "Flip",
  "analyse.flipTip": "Flip the board",
  "analyse.arrows": "Arrows",
  "analyse.arrowsTip": "Your arrows on or off (right-drag, or right-click two squares, draws one)",
  "analyse.arrowsOn": "Your arrows on",
  "analyse.arrowsOff": "Your arrows off",

  // ── the players' strips above and below the board ──
  "analyse.captured": "Captured: {pieces}",
  "analyse.capturedNone": "Captured: nothing",
  "analyse.toMove": "to move",

  // ── the move list, variations and previews ──
  "analyse.noMoves": "No moves yet.",
  "analyse.variation": "Variation",
  "analyse.exploring": "Exploring a variation. It isn't saved.",
  "analyse.backToGame": "Back to game",
  "analyse.backToGameTip": "Back to the game",
  "analyse.backToMain": "Back to main line",
  "analyse.backToMainTip": "Back to the main line",
  // {move} is the move with its number: "12. e4", "12… e5"
  "analyse.previewing": "Previewing line {line}, after {move}. Move a piece to explore from here.",
  "analyse.pvBack": "Back",
  "analyse.pvBackTip": "Back to the position",
  // the opening's name over the move list, when there's none
  "analyse.startPos": "The starting position",
  "analyse.setUp": "A set-up position",

  // ── the tabs ──
  // the section headings: the move list (the tabs, Game analysis and the eval graph have their own words)
  "analyse.moves": "Moves",
  "analyse.tabs": "Analysis",
  "analyse.tab.engine": "Engine",
  "analyse.tab.engineTip": "Engine: the best lines (Book again)",
  "analyse.tab.book": "Book",
  "analyse.tab.bookTip": "Book: the opening",
  "analyse.analyseGame": "Analyse game",
  "analyse.gameAnalysis": "Game analysis",

  // ── the Book tab ──
  "analyse.book.offline": "The openings list can't be reached right now.",
  "analyse.book.startNote": "Every opening in the list starts from here.",
  "analyse.book.named": "This position is in the openings list.",
  "analyse.book.in": "In book",
  "analyse.book.inNote": "This position lies on a line of the openings list, without a name of its own.",
  "analyse.book.out": "Out of book",
  "analyse.book.outNote": "This position isn't in the openings list.",
  "analyse.book.database": "Database",
  "analyse.book.masters": "Masters",
  "analyse.book.lichess": "Lichess",
  "analyse.book.speeds": "Speeds",
  "analyse.book.ratings": "Ratings",
  "analyse.book.signInLine": "Sign in to Lichess to see the statistics of its games.",
  "analyse.book.signInGo": "Sign in to Lichess",
  "analyse.book.move": "Move",
  "analyse.book.games": "Games",
  "analyse.book.results": "Results",
  "analyse.book.rating": "Rating",
  "analyse.book.total": "Total",
  "analyse.book.noGames": "No games from this position.",
  "analyse.book.top": "Top games",
  "analyse.book.recent": "Recent games",
  "analyse.book.openTip": "Open in Other games",
  "analyse.book.bar": "White {white}%, draws {draws}%, Black {black}%",

  // ── the Engine tab: the live engine's states ──
  "analyse.eng.toggle": "The engine on or off",
  "analyse.eng.lines": "The engine's best lines",
  "analyse.eng.depth": "depth {depth}",
  "analyse.eng.thinking": "thinking…",
  "analyse.eng.off": "Off. Turn it on for Stockfish's best lines, the eval bar and the best move as an arrow.",
  "analyse.eng.mateWhite": "Checkmate. White wins.",
  "analyse.eng.mateBlack": "Checkmate. Black wins.",
  "analyse.eng.stalemate": "Stalemate: a draw.",
  "analyse.eng.lost": "Lost touch with the app. Trying again…",
  "analyse.eng.replaced": "Another window is using the engine.",
  "analyse.eng.useHere": "Use it here",
  "analyse.eng.useHereTip": "Take the engine back for this window",
  "analyse.eng.stopped": "The engine stopped.",
  "analyse.eng.tryAgain": "Try again",
  "analyse.eng.tryAgainTip": "Ask the engine again",
  "analyse.eng.missing": "The engine isn't installed yet.",
  "analyse.eng.broken": "The engine can't be started.",
  "analyse.eng.download": "Stockfish isn't installed yet. It's a free download of {mb} MB.",
  "analyse.eng.downloadFew": "Stockfish isn't installed yet. It's a free download of a few MB.",
  "analyse.eng.install": "Install Stockfish",
  "analyse.eng.installTip": "Download and install Stockfish",
  "analyse.eng.installing": "Stockfish is being installed.",
  "analyse.eng.installingMb": "Stockfish is being installed: {done} of {total} MB.",
  "analyse.eng.showProgress": "Show progress",
  "analyse.eng.showProgressTip": "Show the download",

  // ── about the game: its headers ──
  "analyse.about": "Game information",
  "analyse.head.event": "Event",
  "analyse.head.round": "round {round}",
  "analyse.head.site": "Site",
  "analyse.head.date": "Date",
  "analyse.head.result": "Result",
  "analyse.head.timeControl": "Time control",
  "analyse.head.opening": "Opening",
  "analyse.head.rated": "Rated",
  "analyse.head.variant": "Variant",
  "analyse.head.tournament": "Tournament",
  // rated or casual (Lichess games); the tournament of a game played here
  "analyse.rated": "Rated",
  "analyse.casual": "Casual",
  "analyse.thisApp": "This app",
  // the variants, as Lichess names them (the library reads standard chess and games from a position so far)
  "analyse.variant.standard": "Standard",
  "analyse.variant.fromPosition": "From a position",
  "analyse.variant.chess960": "Chess960",
  "analyse.variant.crazyhouse": "Crazyhouse",
  "analyse.variant.kingOfTheHill": "King of the Hill",
  "analyse.variant.threeCheck": "Three-check",
  "analyse.variant.antichess": "Antichess",
  "analyse.variant.atomic": "Atomic",
  "analyse.variant.horde": "Horde",
  "analyse.variant.racingKings": "Racing Kings",
  // the game's speed, after its time control
  "analyse.speed.ultrabullet": "ultrabullet",
  "analyse.speed.bullet": "bullet",
  "analyse.speed.blitz": "blitz",
  "analyse.speed.rapid": "rapid",
  "analyse.speed.classical": "classical",
  "analyse.speed.correspondence": "correspondence",
  "analyse.speed.untimed": "untimed",
  // how the game ended, after its result: the PGN's standard Termination values (any other is shown as it is)
  "analyse.termination.normal": "normal",
  "analyse.termination.timeForfeit": "time forfeit",
  "analyse.termination.abandoned": "abandoned",
  "analyse.termination.adjudication": "adjudication",
  "analyse.termination.rulesInfraction": "rules infraction",
  "analyse.termination.unterminated": "unterminated",
  "analyse.termination.death": "death",
  "analyse.termination.emergency": "emergency",
  // how the game ended, after its result, for a game played here or synced from Lichess (index.Endings)
  "analyse.ending.checkmate": "checkmate",
  "analyse.ending.resignation": "resignation",
  "analyse.ending.time": "on time",
  "analyse.ending.stalemate": "stalemate",
  "analyse.ending.repetition": "threefold repetition",
  "analyse.ending.insufficient": "insufficient material",
  "analyse.ending.fifty": "fifty-move rule",
  "analyse.ending.agreement": "draw agreed",
  "analyse.ending.draw": "draw",
  "analyse.ending.abandoned": "abandoned",
  "analyse.ending.aborted": "aborted",
  "analyse.ending.noStart": "never started",
  "analyse.ending.cheat": "cheat detected",
  "analyse.ending.variantEnd": "the variant's own ending",
  "analyse.ending.timeVsInsufficient": "on time, against too little material to mate",

  // ── the page's other actions ──
  "analyse.freeHint": "A free board: make moves for both sides. To step through a game, open it from the library.",
  "analyse.play": "Play from here",
  "analyse.playTip": "Play from this position",
  "analyse.edit": "Edit position",
  "analyse.editTip": "Set this position up in the board editor",
  // beside the export (and on the free board): the Explorer's Other games, searched from the position on the board
  "analyse.explore": "Explore other games from this position",
  "analyse.exploreTip": "Search the Explorer's other games for this position",
  "analyse.delete": "− Delete",
  "analyse.deleteTip": "Delete this game",
  "analyse.deleteTitle": "Delete this game?",
  "analyse.deleteText": "{white} – {black}, {date}. Its file moves to the trash folder in the data folder.",
  "analyse.deleteTextNoDate": "{white} – {black}, no date. Its file moves to the trash folder in the data folder.",
  "analyse.deleted": "Game deleted. Its file is in the data folder's trash.",

  // ── the keys (as ? lists them) ──
  "analyse.key.prev": "Previous move (in a previewed line too)",
  "analyse.key.next": "Next move (in a previewed line too)",
  "analyse.key.arrows": "Your arrows on or off",
  "analyse.key.line": "Preview the engine's best line (← → walk it)",
  "analyse.key.pvBack": "Back from a previewed line",
  "analyse.key.takeBack": "Take the engine back from another window, or try again",
  "analyse.key.tab": "Book or Engine: the other tab",
  "analyse.key.db": "The other database in the Book tab: Masters or Lichess",
  "analyse.key.back": "Back to the game from a variation",
  "analyse.key.edit": "Edit this position in the board editor",
  "analyse.key.fav": "Make this game a favourite, or not",
  "analyse.key.play": "Play from this position (free board)",
  "analyse.key.new": "New analysis: the free board at the start position",
  "analyse.key.explore": "Explore other games from this position",

  // ── the move labels (analysis/labels.js): the word, and what it means ──
  "analyse.label.brilliant": "Brilliant",
  "analyse.label.great": "Great",
  "analyse.label.best": "Best",
  "analyse.label.excellent": "Excellent",
  "analyse.label.good": "Good",
  "analyse.label.book": "Book",
  "analyse.label.inaccuracy": "Inaccuracy",
  "analyse.label.mistake": "Mistake",
  "analyse.label.miss": "Miss",
  "analyse.label.blunder": "Blunder",
  "analyse.labelNote.brilliant": "a sound, unforced sacrifice",
  "analyse.labelNote.great": "the only move that holds",
  "analyse.labelNote.best": "the engine's first choice",
  "analyse.labelNote.excellent": "almost as good as best",
  "analyse.labelNote.good": "a small loss",
  "analyse.labelNote.book": "opening theory",
  "analyse.labelNote.inaccuracy": "a slip",
  "analyse.labelNote.mistake": "a real loss",
  "analyse.labelNote.miss": "an opponent's error, not punished",
  "analyse.labelNote.blunder": "a game-changing loss",

  // ── the eval graph (analysis/evalgraph.js) ──
  "analyse.graph.name": "Eval graph",
  // the chart as a screen reader hears it; {n} half-moves, {white} and {black} accuracies
  "analyse.graph.summary.one": "White's chances over {n} half-move. Accuracy: White {white}, Black {black}.",
  "analyse.graph.summary.other": "White's chances over {n} half-moves. Accuracy: White {white}, Black {black}.",
  // {list}: the marks and how many of each, such as "Blunder 2, Mistake 1"
  "analyse.graph.summaryLabels": "Marked: {list}.",
  "analyse.graph.count": "{label} {n}",
  "analyse.graph.empty": "No analysis yet",
  // a live analysis, as a screen reader hears the growing line: {n} of the game's {total} half-moves so far
  "analyse.graph.live": "White's chances so far: {n} of {total} half-moves analysed.",
  "analyse.graph.legend": "The marks on the graph",
  // the y axis: a dropdown with these two choices
  "analyse.graph.axis": "Axis",
  "analyse.graph.win": "Win %",
  "analyse.graph.eval": "Eval",
  "analyse.graph.modeTip": "White's chances as win % or as the engine's eval",
  // the game's phases, over their bands, each with both sides' accuracy in it
  "analyse.graph.opening": "Opening",
  "analyse.graph.middlegame": "Middlegame",
  "analyse.graph.endgame": "Endgame",
  "analyse.graph.phaseAcc": "{phase}: White {white}, Black {black}",
  "analyse.graph.noAcc": "no moves",
  // the small graph under it: the time each move took, with its gridlines' times ("10s", "1m")
  "analyse.graph.time": "Move time",
  "analyse.graph.tickS": "{n}s",
  "analyse.graph.tickM": "{n}m",
  // the card for a hovered move
  "analyse.graph.start": "Start position",
  // {n}: the win chance the move lost, in percent ("8.3")
  "analyse.graph.lost": "{n}% win chance lost",
  // {move}: the engine's best move instead; {eval}: its score ("+0.31")
  "analyse.graph.bestWas": "Best was {move} ({eval})",
  "analyse.graph.acc": "Accuracy {n}",
  // {time}: "4.2 s", "1:05"
  "analyse.graph.took": "Took {time}",
  "analyse.graph.seconds": "{n} s",

  // ── game analysis (M4): the section under the board, its depth, its progress, the summary per side, the export ──
  "analyse.review.none": "Not analysed yet. Stockfish looks at every position for the move labels, the accuracy and the eval graph.",
  "analyse.review.stale": "The moves have changed since this game was analysed, so its analysis is out of date.",
  "analyse.review.fairplayWait": "Waiting until your Lichess game ends.",
  "analyse.review.analyseTip": "Analyse every move with Stockfish",
  "analyse.review.again": "Analyse again",
  "analyse.review.againTip": "Analyse the game again, at the depth beside it",
  "analyse.review.starting": "Starting…",
  "analyse.review.queued.one": "Waiting for {n} other game to be analysed first.",
  "analyse.review.queued.other": "Waiting for {n} other games to be analysed first.",
  // {ply} of {plies}: how many moves are analysed so far; {preset}: its depth
  "analyse.review.running": "Analysing… {ply} of {plies} moves · {preset}",
  // while this game waits behind others: start it now; the game being analysed goes back to the queue
  "analyse.review.now": "Analyse now",
  "analyse.review.nowTip": "Analyse this game now: the game being analysed goes back to the queue, next in line, and starts over later",
  "analyse.review.stop": "Stop",
  "analyse.review.stopTip": "Stop analysing this game",
  "analyse.review.stopped": "Analysis stopped.",
  "analyse.review.ready": "The analysis is ready.",
  "analyse.review.tryAgain": "Try again",
  "analyse.review.tryAgainTip": "Analyse the game again",
  // under the summary: {engine} as it names itself, {preset} the depth, {date} when (byNoDate when it has no date)
  "analyse.review.by": "{engine} · {preset} · {date}",
  "analyse.review.byNoDate": "{engine} · {preset}",
  "analyse.review.accuracy": "Accuracy",
  "analyse.review.accuracyTip": "How close the moves came to the engine's best, from 0 to 100 (Lichess's method)",
  "analyse.review.perf": "Performance",
  "analyse.review.perfTip": "An estimate of the rating these moves played like, from their accuracy: not a real rating",
  // {n}: an estimated rating, "1850"
  "analyse.review.perfValue": "≈{n}",
  "analyse.review.phaseTip": "The accuracy in the {phase}",
  // a label's count: {name} a player, {label} the label's word
  "analyse.review.jumpTip": "{name}'s next move labelled {label}",
  "analyse.review.download": "Download PGN",
  "analyse.review.downloadTip": "Download the game as annotated PGN: the labels, the evals and the better moves",
  "analyse.review.copy": "Copy PGN",
  "analyse.review.copyTip": "Copy the annotated PGN",
  "analyse.review.copied": "The annotated PGN is copied.",
  "analyse.review.cantCopy": "The browser didn't allow copying.",
  // {file}: "li-abcdEFGH.pgn"
  "analyse.review.downloaded": "Downloading {file}.",
  // the depth switch in the section's head: it is the Settings' analysis depth, so Analyse all selected and auto-analyse use it
  "analyse.depth": "Analysis depth",
  // {preset}: Quick, Standard or Extensive; {note}: its app.preset.*Note ("fastest")
  "analyse.depthTip": "{preset}: {note}. The depth for every analysis, in Settings too",
  "analyse.depthIs": "Analysis depth: {preset}",

  // ── a slip (an inaccuracy, mistake, miss or blunder): the better move under the move list ──
  // {move}: the engine's move instead ("Nf3"); {eval}: its score from White's side ("+1.20")
  "analyse.slip.noMore": "No more slips after this move.",
  "analyse.slip.noEarlier": "No slips before this move.",
  "analyse.slip.noneAtAll": "No slips in this game.",
  "analyse.slip.notYet": "This game hasn't been analysed yet.",
  // {move} is the move with its number: "12. Nf3", "12… Nf6"
  "analyse.previewingBest": "Previewing the better line, after {move}. Move a piece to explore from here.",

  // ── the keys for game analysis ──
  "analyse.key.analyse": "Analyse the game (again) at the depth chosen, or stop analysing",
  "analyse.key.depth": "The analysis depth: Quick, Standard or Extensive",
  "analyse.key.nextSlip": "Next slip: an inaccuracy, mistake, miss or blunder",
  "analyse.key.prevSlip": "Previous slip",
  "analyse.key.bestLine": "Preview the better line on a slip (← → walk it)",
  "analyse.key.axis": "The eval graph: Win % or Eval",
  "analyse.key.download": "Download the annotated PGN",
  "analyse.key.copy": "Copy the annotated PGN",
};
