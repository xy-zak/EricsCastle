// Package pgn reads and writes PGN, the plain-text format every chess
// program understands. It wraps github.com/corentings/chess/v2, using it
// only for what it is good at (legal moves, SAN, FEN), and does its own
// tokenizing so it can be lenient with pasted text and say exactly where a
// broken game went wrong:
//
//   - many games in one text, with a byte-order mark, CRLF or CR line endings
//     and any number of blank lines between them;
//   - {comments} and ;comments, NAGs ($1) and !? marks, (variations) to any
//     depth, %escape lines, and Lichess's [%clk] and [%eval] commands;
//   - errors that name the game (1-based) and the line.
//
// The mainline is replayed, and so is each top-level variation, into
// Game.Variations (one that doesn't replay is skipped, never an error; the
// variations inside it are left alone). Everything else stays in Game.Raw,
// the game's own text, which is what the store keeps on disk.
package pgn

import (
	"strings"

	"ericscastle/internal/msg"
)

// Tag is one PGN tag pair, e.g. [White "Magnus"].
type Tag struct {
	Name, Value string
}

// Tags are a game's tag pairs in file order.
type Tags []Tag

// Get returns the value of the first tag called name, or "".
func (t Tags) Get(name string) string {
	for _, tag := range t {
		if tag.Name == name {
			return tag.Value
		}
	}
	return ""
}

// Ply is one half-move of the mainline.
type Ply struct {
	SAN     string // as the library writes it, e.g. "Nxe5+"; the text as written when parsed with ParseHeaders
	UCI     string // e.g. "e7e8q"; empty with ParseHeaders
	FEN     string // the position after the move; empty with ParseHeaders
	Key     string // the position after the move as an EPD key (see Key); empty with ParseHeaders
	Clock   *int64 // milliseconds left for the mover, from [%clk]
	Eval    string // from [%eval]: "0.32", "-1.5", "#-3"; "" when absent
	Comment string // the comment after the move, without [%…] commands
}

// Game is one parsed game.
type Game struct {
	Number     int         // 1-based position in the text it came from
	Line       int         // the line it starts on
	Tags       Tags        // in file order
	Start      string      // the start position's FEN (StartFEN unless there is a FEN tag)
	Comment    string      // a comment before the first move
	Plies      []Ply       // the mainline
	Variations []Variation // the top-level variations that replay, in file order
	Result     string      // "1-0", "0-1", "1/2-1/2" or "*"
	Raw        string      // the game's own text with LF line endings: tags, movetext, variations, comments
}

// Variation is a line of the game's own, an alternative to mainline move At+1: the RAV ( … ) a PGN file keeps
// beside the mainline.
type Variation struct {
	At    int   // the mainline ply it leaves from: 0 is before the first move
	N     int   // its place among the game's top-level RAVs in the file, from 1 (one that didn't replay counts too)
	Plies []Ply // its moves, replayed from that position
}

// Error is a game that couldn't be read.
type Error struct {
	Game    int    // 1-based
	Line    int    // 1-based, in the text as given
	Message string // what's wrong, in English: a fragment, "4. Qxh7 isn't a legal move here"
	Err     error  // the same as a msg, for saying it in the user's language
}

var errAt = msg.New("server.pgn.at", "game {game}, line {line}: {why}")

func (e *Error) Error() string { return e.Unwrap().Error() }

// Unwrap is the whole error as a msg ("game 2, line 14: …"), so msg.Say says it in the user's language.
func (e *Error) Unwrap() error {
	var why any = e.Message
	if e.Err != nil {
		why = e.Err
	}
	return errAt.With("game", e.Game, "line", e.Line, "why", why)
}

// StartFEN is the standard starting position.
const StartFEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

// Results are the four PGN game results.
var Results = []string{"1-0", "0-1", "1/2-1/2", "*"}

// normalise removes byte-order marks (also the ones in the middle of files
// joined together) and turns CRLF and CR into LF.
func normalise(s string) string {
	s = strings.ReplaceAll(s, "\ufeff", "")
	if strings.ContainsRune(s, '\r') {
		s = strings.ReplaceAll(s, "\r\n", "\n")
		s = strings.ReplaceAll(s, "\r", "\n")
	}
	return s
}
