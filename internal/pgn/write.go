package pgn

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/corentings/chess/v2"
)

// Local is a game played in Eric's Castle, ready to be written as PGN.
type Local struct {
	White, Black string
	Start        string    // FEN; "" for the standard start
	Moves        []string  // UCI, e.g. "e2e4", "e7e8q"
	Clocks       []int64   // ms left for the mover after each move; empty when untimed
	Timed        bool      // whether there was a clock
	Base, Inc    int64     // the time control in ms
	Result       string    // "1-0", "0-1", "1/2-1/2" or "*"
	Termination  string    // Lichess's Termination tag: "Normal", "Time forfeit", …
	Ending       string    // how it ended, for the EricsCastleEnding tag: "checkmate", "resignation", … ("" for none)
	Started      time.Time // when the game began
	Takebacks    int
	// A game against the bot: the bot side's Elo (0 for a person, who has none), the Bot tag ("Stockfish 19, Elo
	// 1800") and the hints used.
	WhiteElo, BlackElo int
	Bot                string
	Hints              int
}

// WriteLocal writes l as a PGN file, with the headers Eric's Castle gives
// every local game and the clocks as {[%clk 0:04:58]} comments.
func WriteLocal(l Local) ([]byte, error) {
	if !slices.Contains(Results, l.Result) {
		return nil, errResult.With("result", l.Result)
	}
	start := l.Started.UTC()
	tc := "-"
	if l.Timed {
		tc = strconv.FormatInt(l.Base/1000, 10) + "+" + strconv.FormatInt(l.Inc/1000, 10)
	}
	tags := Tags{
		{"Event", "Casual game"},
		{"Site", "Eric's Castle"},
		{"Date", start.Format("2006.01.02")},
		{"Round", "-"},
		{"White", l.White},
		{"Black", l.Black},
		{"Result", l.Result},
		{"UTCDate", start.Format("2006.01.02")},
		{"UTCTime", start.Format("15:04:05")},
	}
	if l.WhiteElo > 0 {
		tags = append(tags, Tag{"WhiteElo", strconv.Itoa(l.WhiteElo)})
	}
	if l.BlackElo > 0 {
		tags = append(tags, Tag{"BlackElo", strconv.Itoa(l.BlackElo)})
	}
	variant := "Standard"
	if l.Start != "" && l.Start != StartFEN {
		variant = "From Position" // as Lichess names it
	}
	tags = append(tags, Tags{
		{"Variant", variant},
		{"TimeControl", tc},
		{"Termination", l.Termination},
		{"EricsCastleSource", "local"},
	}...)
	if l.Ending != "" {
		tags = append(tags, Tag{"EricsCastleEnding", l.Ending})
	}
	if l.Start != "" && l.Start != StartFEN {
		tags = append(tags, Tag{"SetUp", "1"}, Tag{"FEN", l.Start})
	}
	if l.Bot != "" {
		tags = append(tags, Tag{"Bot", l.Bot})
	}
	if l.Hints > 0 {
		tags = append(tags, Tag{"Hints", strconv.Itoa(l.Hints)})
	}
	if l.Takebacks > 0 {
		tags = append(tags, Tag{"Takebacks", strconv.Itoa(l.Takebacks)})
	}
	return Write(tags, l.Start, l.Moves, l.Clocks, l.Result)
}

// Write writes a game as PGN: the tags, then the moves (given as UCI and
// written as SAN) wrapped at 80 columns, each followed by its clock when
// clocks are given, then the result.
func Write(tags Tags, start string, uci []string, clocks []int64, result string) ([]byte, error) {
	pos, err := Position(start)
	if err != nil {
		return nil, err
	}
	var b strings.Builder
	for _, t := range tags {
		fmt.Fprintf(&b, "[%s \"%s\"]\n", t.Name, EscapeTag(t.Value))
	}
	b.WriteByte('\n')

	var words []string
	needNumber := true
	for i, u := range uci {
		m, err := DecodeUCI(pos, u)
		if err != nil {
			return nil, errReplay.With("n", i+1, "move", u)
		}
		words = append(words, MoveNumber(pos, needNumber)...)
		words = append(words, SAN(pos, m))
		needNumber = false
		if i < len(clocks) {
			words = append(words, "{[%clk "+FormatClock(clocks[i])+"]}")
			needNumber = true
		}
		pos = pos.Update(m)
	}
	words = append(words, result)
	b.WriteString(Wrap(words, 80))
	b.WriteByte('\n')
	return []byte(b.String()), nil
}

// MoveNumber is the number before a move at pos: "12." for White's, or "12..." for Black's when need is set
// (after a comment, or at the start of a game Black moves first in).
func MoveNumber(pos *chess.Position, need bool) []string {
	fields, _, black := fenParts(pos)
	if !black {
		return []string{fields[5] + "."}
	}
	if need {
		return []string{fields[5] + "..."}
	}
	return nil
}

// Numbered writes SAN moves played from startPly (half-moves since the start) as text with move numbers, the
// form openings and Wikibooks show: from ply 0, "1. e4 e5 2. Nf3"; from ply 4, "3. Bb5 a6 4. Ba4"; from ply 5,
// "3...a6 4. Ba4". A move after a White one gets no number.
func Numbered(startPly int, sans []string) string {
	var b strings.Builder
	for i, s := range sans {
		p := startPly + i
		if i > 0 {
			b.WriteByte(' ')
		}
		switch {
		case p%2 == 0:
			b.WriteString(strconv.Itoa(p/2+1) + ". ")
		case i == 0:
			b.WriteString(strconv.Itoa(p/2+1) + "...")
		}
		b.WriteString(s)
	}
	return b.String()
}

// StartOrEmpty is a game's start as the app keeps it: "" for the standard start position (spaces around the FEN
// forgiven, the move counters not: a position with other counters is a set-up one), else start as it is. So a
// start is "" or a FEN: the same in the browser (position.js's isStart).
func StartOrEmpty(start string) string {
	if strings.TrimSpace(start) == StartFEN {
		return ""
	}
	return start
}

// FormatClock writes ms as h:mm:ss, adding tenths under ten seconds so a
// player on 0.4 s doesn't read as flagged. Under a tenth that isn't zero
// rounds up to 0.1 for the same reason.
func FormatClock(ms int64) string {
	if ms < 0 {
		ms = 0
	}
	if ms > 0 && ms < 100 {
		ms = 100
	}
	s := ms / 1000
	out := fmt.Sprintf("%d:%02d:%02d", s/3600, s/60%60, s%60)
	if tenths := ms % 1000 / 100; s < 10 && tenths > 0 {
		out += "." + strconv.FormatInt(tenths, 10)
	}
	return out
}

// EscapeTag writes a tag's value on one line, with its backslashes and quotes escaped.
func EscapeTag(v string) string {
	v = strings.Join(strings.Fields(v), " ") // a tag is one line
	v = strings.ReplaceAll(v, `\`, `\\`)
	return strings.ReplaceAll(v, `"`, `\"`)
}

// Wrap joins words with spaces into lines of at most width columns (a word longer than that has a line to
// itself).
func Wrap(words []string, width int) string {
	var b strings.Builder
	col := 0
	for _, w := range words {
		switch {
		case col == 0:
		case col+1+len(w) > width:
			b.WriteByte('\n')
			col = 0
		default:
			b.WriteByte(' ')
			col++
		}
		b.WriteString(w)
		col += len(w)
	}
	return b.String()
}

// WithTags is one game's PGN text with tags added after its own, or put in place of a tag of the same name.
func WithTags(game string, tags Tags) string {
	lines := strings.Split(strings.ReplaceAll(game, "\r\n", "\n"), "\n")
	end := 0 // the line after the last tag
	for end < len(lines) && strings.HasPrefix(strings.TrimSpace(lines[end]), "[") {
		end++
	}
	var add []string
	for _, t := range tags {
		line := fmt.Sprintf("[%s \"%s\"]", t.Name, EscapeTag(t.Value))
		at := slices.IndexFunc(lines[:end], func(l string) bool { return strings.HasPrefix(strings.TrimSpace(l), "["+t.Name+" ") })
		if at >= 0 {
			lines[at] = line
		} else {
			add = append(add, line)
		}
	}
	return strings.Join(slices.Concat(lines[:end], add, lines[end:]), "\n")
}
