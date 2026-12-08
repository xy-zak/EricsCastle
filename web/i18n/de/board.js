// Eric's Castle auf Deutsch: das Schachbrett (board/board.js), wie ein Screenreader es vorliest: das Brett selbst,
// der Cursor und die Züge darauf, und das Menü der Umwandlung. Übersetzt aus en/board.js (docs/TRANSLATING.md).
export default {
  // was für ein Ding das Brett ist, gesagt nach seiner Rolle (ein Schachbrett, in der Sprache des Lesers)
  "board.roledescription": "Schachbrett",

  // die Beschriftung des Bretts, nach der Seite unten; …Live, wenn man die Figuren ziehen kann
  "board.label.white": "Schachbrett, Weiß unten",
  "board.label.black": "Schachbrett, Schwarz unten",
  "board.label.whiteLive": "Schachbrett, Weiß unten. Die Pfeiltasten bewegen den Cursor, Enter nimmt eine Figur auf und setzt sie ab.",
  "board.label.blackLive": "Schachbrett, Schwarz unten. Die Pfeiltasten bewegen den Cursor, Enter nimmt eine Figur auf und setzt sie ab.",

  // eine Figur nur nach ihrer Art: die Knöpfe der Umwandlung, ein vorgelesener Zug, eine gefesselte Figur
  "board.name.k": "König",
  "board.name.q": "Dame",
  "board.name.r": "Turm",
  "board.name.b": "Läufer",
  "board.name.n": "Springer",
  "board.name.p": "Bauer",
  "board.aPiece": "Figur",
  // eine Figur mit ihrer Farbe: das Feld des Cursors, eine aufgenommene Figur
  "board.piece.wK": "weißer König",
  "board.piece.wQ": "weiße Dame",
  "board.piece.wR": "weißer Turm",
  "board.piece.wB": "weißer Läufer",
  "board.piece.wN": "weißer Springer",
  "board.piece.wP": "weißer Bauer",
  "board.piece.bK": "schwarzer König",
  "board.piece.bQ": "schwarze Dame",
  "board.piece.bR": "schwarzer Turm",
  "board.piece.bB": "schwarzer Läufer",
  "board.piece.bN": "schwarzer Springer",
  "board.piece.bP": "schwarzer Bauer",

  // was der Screenreader sagt, während das Brett benutzt wird; {piece} ist ein board.name oder board.piece von oben
  "board.cursorOn": "{square}, {piece}",
  "board.pickedUp": "Aufgenommen: {piece}",
  "board.pickedUpOn": "Aufgenommen: {piece} auf {square}",
  "board.putBack": "Zurückgestellt",
  "board.illegal": "Kein legaler Zug",
  "board.moved": "{piece} {from} nach {to}",
  "board.takes": "{piece} {from} nach {to}, schlägt {victim}",
  "board.pinned": "{piece} auf {square} ist an den König gefesselt",

  // das Menü, mit dem die Umwandlung eines Bauern fragt
  "board.promoteTo": "Umwandeln in",

  // die Figuren, die eine Seite geschlagen hat, gesagt vom Streifen über oder unter dem Brett: ein Satz mit der Anzahl jeder Art
  // ({n} wählt .one oder .other), dann der ganze Satz; {pieces} sind diese, mit Kommas verbunden, {n} die Punkte Vorsprung
  "board.captured.p.one": "{n} Bauer",
  "board.captured.p.other": "{n} Bauern",
  "board.captured.n.one": "{n} Springer",
  "board.captured.n.other": "{n} Springer",
  "board.captured.b.one": "{n} Läufer",
  "board.captured.b.other": "{n} Läufer",
  "board.captured.r.one": "{n} Turm",
  "board.captured.r.other": "{n} Türme",
  "board.captured.q.one": "{n} Dame",
  "board.captured.q.other": "{n} Damen",
  "board.captured.list": "Geschlagen: {pieces}",
  "board.captured.listLead": "Geschlagen: {pieces} · +{n}",
  "board.captured.lead": "Materialvorsprung: +{n}",

  // the move tree for reading studies (analysis/movetree.js): what a glyph after a move says, by its NAG number
  "board.tree.nag.1": "Guter Zug",
  "board.tree.nag.2": "Fehler",
  "board.tree.nag.3": "Glänzender Zug",
  "board.tree.nag.4": "Grober Fehler",
  "board.tree.nag.5": "Interessanter Zug",
  "board.tree.nag.6": "Zweifelhafter Zug",
  "board.tree.nag.10": "Ausgeglichene Stellung",
  "board.tree.nag.13": "Unklare Stellung",
  "board.tree.nag.14": "Weiß steht etwas besser",
  "board.tree.nag.15": "Schwarz steht etwas besser",
  "board.tree.nag.16": "Weiß steht besser",
  "board.tree.nag.17": "Schwarz steht besser",
  "board.tree.nag.18": "Weiß steht auf Gewinn",
  "board.tree.nag.19": "Schwarz steht auf Gewinn",
  "board.tree.nag.22": "Weiß ist im Zugzwang",
  "board.tree.nag.23": "Schwarz ist im Zugzwang",
  "board.tree.nag.32": "Weiß liegt in der Entwicklung vorn",
  "board.tree.nag.33": "Schwarz liegt in der Entwicklung vorn",
  "board.tree.nag.36": "Weiß hat die Initiative",
  "board.tree.nag.37": "Schwarz hat die Initiative",
  "board.tree.nag.40": "Weiß hat den Angriff",
  "board.tree.nag.41": "Schwarz hat den Angriff",
  "board.tree.nag.132": "Weiß hat Gegenspiel",
  "board.tree.nag.133": "Schwarz hat Gegenspiel",
  "board.tree.nag.138": "Weiß hat Zeitnot",
  "board.tree.nag.139": "Schwarz hat Zeitnot",
  "board.tree.nag.140": "Mit der Idee",
  "board.tree.nag.146": "Neuerung",
};
