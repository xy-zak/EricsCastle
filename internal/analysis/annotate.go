package analysis

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/corentings/chess/v2"

	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
)

// Annotated PGN: the game's tags (plus Annotator), the accuracy in a comment before the first move, and on every
// move its NAG (!! ! ?! ? ??, a Miss as ? with a comment), [%eval] (and the game's [%clk]), and on each slip a
// comment saying the better move and the engine's line as a variation. Comments are in the user's language.

// NAGs for the labels (PGN standard: $1 !, $2 ?, $3 !!, $4 ??, $6 ?!).
var nags = map[string]string{Brilliant: "$3", Great: "$1", Inaccuracy: "$6", Mistake: "$2", Miss: "$2", Blunder: "$4"}

// Slips are the labels that get the better move as a comment and a variation.
var slips = map[string]bool{Inaccuracy: true, Mistake: true, Miss: true, Blunder: true}

var (
	pgnAccuracy = msg.New("server.analysis.pgnAccuracy", "Accuracy: White {white}, Black {black}.")
	pgnSlip     = msg.New("server.analysis.pgnSlip", "{label}. Best was {move}.")
	labelWords  = map[string]msg.Msg{
		Inaccuracy: msg.New("server.analysis.label.inaccuracy", "Inaccuracy"),
		Mistake:    msg.New("server.analysis.label.mistake", "Mistake"),
		Miss:       msg.New("server.analysis.label.miss", "Miss"),
		Blunder:    msg.New("server.analysis.label.blunder", "Blunder"),
	}
)

// AnnotatorTag is the value of the Annotator tag for an engine's name.
func AnnotatorTag(engine string) string { return "Eric's Castle, " + engine }

// Annotate writes g (parsed with pgn.Parse) with a, its analysis, as annotated PGN, comments said in words.
func Annotate(g *pgn.Game, a *Analysis, words msg.Words) (string, error) {
	var b strings.Builder
	tags := append(pgn.Tags(nil), g.Tags...)
	annotator := pgn.Tag{Name: "Annotator", Value: AnnotatorTag(a.Engine)}
	replaced := false
	for i, t := range tags {
		if t.Name == "Annotator" {
			tags[i], replaced = annotator, true
		}
	}
	if !replaced {
		tags = append(tags, annotator)
	}
	for _, t := range tags {
		fmt.Fprintf(&b, "[%s \"%s\"]\n", t.Name, escapeTag(t.Value))
	}
	b.WriteByte('\n')

	pos, err := pgn.Position(startOf(g.Start))
	if err != nil {
		return "", err
	}
	var words2 []string
	words2 = append(words2, comment(pgnAccuracy.In(words, "white", pct(a.Accuracy.White), "black", pct(a.Accuracy.Black)))...)
	if c := strings.TrimSpace(g.Comment); c != "" {
		words2 = append(words2, comment(c)...)
	}
	needNumber := true
	for i, p := range g.Plies {
		m, err := pgn.DecodeUCI(pos, p.UCI)
		if err != nil {
			return "", err
		}
		words2 = append(words2, moveNumber(pos, needNumber)...)
		needNumber = false
		words2 = append(words2, p.SAN)
		var ap *Ply
		if i < len(a.Plies) {
			ap = &a.Plies[i]
		}
		var parts []string
		if ap != nil {
			if nag := nags[ap.Label]; nag != "" {
				words2 = append(words2, nag)
			}
			if e := evalCommand(ap.Eval); e != "" {
				parts = append(parts, e)
			}
		}
		if p.Clock != nil {
			parts = append(parts, "[%clk "+pgn.FormatClock(*p.Clock)+"]")
		}
		if c := strings.TrimSpace(p.Comment); c != "" {
			parts = append(parts, c)
		}
		slip := ap != nil && slips[ap.Label] && ap.Best != nil && len(ap.Best.SAN) > 0
		if slip {
			parts = append(parts, pgnSlip.In(words, "label", labelWords[ap.Label].In(words), "move", ap.Best.SAN[0]))
		}
		if len(parts) > 0 {
			words2 = append(words2, commentParts(parts)...)
			needNumber = true
		}
		if slip {
			words2 = append(words2, variation(pos, ap.Best.UCI)...)
			needNumber = true
		}
		pos = pos.Update(m)
	}
	words2 = append(words2, g.Result)
	b.WriteString(wrap(words2, 80))
	b.WriteByte('\n')
	return b.String(), nil
}

func startOf(start string) string {
	if strings.TrimSpace(start) == pgn.StartFEN {
		return ""
	}
	return start
}

// pct writes an accuracy for the comment: one decimal, or – when there is none.
func pct(v *float64) string {
	if v == nil {
		return "–"
	}
	return strconv.FormatFloat(*v, 'f', 1, 64)
}

// evalCommand is [%eval 0.24] / [%eval #-3] for a position's eval; none for a game's final mate.
func evalCommand(e Eval) string {
	switch {
	case e.Mate != nil:
		return fmt.Sprintf("[%%eval #%d]", *e.Mate)
	case e.CP != nil && abs(*e.CP) >= MateCP:
		return ""
	case e.CP != nil:
		return fmt.Sprintf("[%%eval %.2f]", float64(*e.CP)/100)
	}
	return ""
}

func moveNumber(pos *chess.Position, need bool) []string {
	f := strings.Fields(pos.String())
	n := f[5]
	if f[1] == "w" {
		return []string{n + "."}
	}
	if need {
		return []string{n + "..."}
	}
	return nil
}

// variation is a line from pos as a PGN variation: (12. Nf3 Nc6 13. d4) or (12... Nc6 13. d4).
func variation(pos *chess.Position, uci []string) []string {
	var out []string
	for i, u := range uci {
		m, err := pgn.DecodeUCI(pos, u)
		if err != nil {
			break
		}
		out = append(out, moveNumber(pos, i == 0)...)
		out = append(out, pgn.SAN(pos, m))
		pos = pos.Update(m)
	}
	if len(out) == 0 {
		return nil
	}
	out[0] = "(" + out[0]
	out[len(out)-1] += ")"
	return out
}

// comment is a text as one PGN comment, split into words for wrapping.
func comment(text string) []string { return commentParts([]string{text}) }

// commentParts are texts in one PGN comment. [%…] commands stay whole on a line; braces are taken out of the text.
func commentParts(parts []string) []string {
	var out []string
	for _, p := range parts {
		if strings.HasPrefix(p, "[%") {
			out = append(out, p)
			continue
		}
		clean := strings.NewReplacer("{", "(", "}", ")").Replace(p)
		out = append(out, strings.Fields(clean)...)
	}
	if len(out) == 0 {
		return nil
	}
	out[0] = "{" + out[0]
	out[len(out)-1] += "}"
	return out
}

func escapeTag(v string) string {
	v = strings.Join(strings.Fields(v), " ")
	v = strings.ReplaceAll(v, `\`, `\\`)
	return strings.ReplaceAll(v, `"`, `\"`)
}

// wrap joins words with spaces into lines of at most width columns (a word longer than that has a line to
// itself).
func wrap(words []string, width int) string {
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
