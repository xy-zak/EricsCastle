package pgn

import (
	"fmt"
	"strconv"
	"strings"
)

// The other half of tree.go: a Tree written back as PGN text, with everything ParseTree reads in it (the tags, the
// comments with their paragraphs, the NAGs, shapes, clocks and evaluations, the variations to any depth, the result),
// so that ParseTree(t.PGN(nil)) is the same tree. The study export uses it to put Eric's notes into a chapter's
// comments; write.go's Write is the one for games played here.

// Extras are comments added to a tree as it is written, each as a comment of its own.
type Extras struct {
	Start string                       // after the comment before the first move; "" for none
	After func(key, uci string) string // after a move's own comment: key is the position the move is played from; "" for none
}

// PGN writes the game: its tags, a blank line, then the moves wrapped at 80 columns with every variation in
// parentheses, and the result, ending in a newline. extras may be nil.
func (t *Tree) PGN(extras *Extras) string {
	w := &treeWriter{x: extras}
	for _, tag := range t.Tags {
		fmt.Fprintf(&w.b, "[%s \"%s\"]\n", tag.Name, EscapeTag(tag.Value))
	}
	w.b.WriteByte('\n')
	if c := commentWord(t.Comment, t.Shapes, nil, "", true); c != "" {
		w.word(c)
	}
	startKey := ""
	if extras != nil {
		startKey, _ = KeyFromFEN(t.Start)
		if c := commentWord(noteText(extras.Start), nil, nil, "", false); c != "" {
			w.word(c)
		}
	}
	if len(t.Moves) > 0 {
		w.line(t.Moves, startKey, 0)
	}
	result := t.Result
	if result == "" {
		result = "*"
	}
	w.word(result)
	w.b.WriteByte('\n')
	return w.b.String()
}

// Normalised is text as Parse sees it: no byte-order marks, LF line endings. A Game's Raw is a piece of it.
func Normalised(text string) string { return normalise(text) }

type treeWriter struct {
	b   strings.Builder
	col int
	x   *Extras
}

// word adds one atom to the text: after a space, or on a new line when it wouldn't fit in 80 columns. An atom with
// line breaks in it (a comment of several paragraphs) is kept as it is, on lines of its own.
func (w *treeWriter) word(s string) {
	if strings.Contains(s, "\n") {
		if w.col > 0 {
			w.b.WriteByte('\n')
		}
		w.b.WriteString(s)
		w.b.WriteByte('\n')
		w.col = 0
		return
	}
	switch {
	case w.col == 0:
	case w.col+1+len(s) > 80:
		w.b.WriteByte('\n')
		w.col = 0
	default:
		w.b.WriteByte(' ')
		w.col++
	}
	w.b.WriteString(s)
	w.col += len(s)
}

// line writes sibs[i] and the main continuation after it, then each of its variations in parentheses before the
// continuation goes on. key is the position the first move is played from.
func (w *treeWriter) line(sibs []*Node, key string, i int) {
	need := true // the next move needs its number, even a Black move's
	for {
		n := sibs[i]
		if c := commentWord(n.Before, nil, nil, "", false); c != "" {
			w.word(c)
			need = true
		}
		num := ""
		switch {
		case !n.Black:
			num = strconv.Itoa(n.Number) + ". "
		case need:
			num = strconv.Itoa(n.Number) + "... "
		}
		w.word(num + n.SAN)
		need = false
		for _, nag := range n.NAGs {
			w.word("$" + strconv.Itoa(nag))
		}
		if c := commentWord(n.Comment, n.Shapes, n.Clock, n.Eval, true); c != "" {
			w.word(c)
			need = true
		}
		if w.x != nil && w.x.After != nil {
			if c := commentWord(noteText(w.x.After(key, n.UCI)), nil, nil, "", false); c != "" {
				w.word(c)
				need = true
			}
		}
		if i == 0 {
			for j := 1; j < len(sibs); j++ {
				w.word("(")
				w.line(sibs, key, j)
				w.word(")")
				need = true
			}
		}
		if len(n.Children) == 0 {
			return
		}
		key, sibs, i = n.Key, n.Children, 0
	}
}

// noteText is an added comment's text made safe to put between braces: a brace would end the comment, and a [%…]
// would be read back as a command.
var noteReplacer = strings.NewReplacer("{", "(", "}", ")", "[%", "[ %", "\r\n", "\n", "\r", "\n")

// CommentSafe makes a comment's text safe to put between braces: a brace would end the comment, and a [%…] would be
// read back as a command. Line breaks are kept as \n.
func CommentSafe(text string) string { return noteReplacer.Replace(text) }

func noteText(s string) string { return strings.TrimSpace(CommentSafe(s)) }

// commentWord is a comment holding text, shapes, clock and evaluation, as "{ … }"; "" when there is nothing to say.
// A comment of paragraphs is written with its line breaks as they are.
func commentWord(text string, shapes []Shape, clock *int64, eval string, commands bool) string {
	text = strings.NewReplacer("{", "(", "}", ")").Replace(text)
	var parts []string
	if text != "" {
		parts = append(parts, text)
	}
	if commands {
		parts = append(parts, shapeCommands(shapes)...)
		if eval != "" {
			parts = append(parts, "[%eval "+eval+"]")
		}
		if clock != nil {
			parts = append(parts, "[%clk "+FormatClock(*clock)+"]")
		}
	}
	if len(parts) == 0 {
		return ""
	}
	return "{ " + strings.Join(parts, " ") + " }"
}

// colourLetters are Lichess's shape colours: G, R, Y, B.
var colourLetters = map[string]byte{"green": 'G', "red": 'R', "yellow": 'Y', "blue": 'B'}

// shapeCommands writes shapes as [%csl …] (squares) and [%cal …] (arrows), a new command wherever the kind changes,
// so the order the shapes came in is kept.
func shapeCommands(shapes []Shape) []string {
	var out []string
	var run []string
	arrows := false
	flush := func() {
		if len(run) == 0 {
			return
		}
		name := "csl"
		if arrows {
			name = "cal"
		}
		out = append(out, "[%"+name+" "+strings.Join(run, ",")+"]")
		run = nil
	}
	for _, s := range shapes {
		letter, ok := colourLetters[s.Colour]
		if !ok {
			continue
		}
		if (s.To != "") != arrows {
			flush()
			arrows = s.To != ""
		}
		run = append(run, string(letter)+s.From+s.To)
	}
	flush()
	return out
}
