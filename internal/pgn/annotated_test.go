package pgn

import "testing"

func TestAnnotated(t *testing.T) {
	for _, c := range []struct {
		name string
		pgn  string
		want bool
	}{
		{"a plain game", `1. e4 e5 2. Nf3 Nc6 *`, false},
		{"clocks and evals are not comments", `1. e4 { [%clk 0:05:00] [%eval 0.3] } e5 { [%clk 0:04:58] } 2. Nf3 { [%eval 0.2,12] } *`, false},
		{"shapes alone are not comments", `1. e4 { [%cal Ge2e4] [%csl Rd5] } e5 *`, false},
		{"the game's opening comment is shown apart", `{ An old game. } 1. e4 e5 *`, false},
		{"saved variations only", `1. e4 e5 (1... c5 2. Nf3 d6) (1... e6) 2. Nf3 (2. Nc3 Nf6 3. f4) Nc6 *`, false},
		{"a variation of the first move", `1. e4 (1. d4 d5) e5 *`, false},
		{"saved variations that begin alike", `1. e4 e5 (1... c5 2. Nf3) (1... c5 2. c3) 2. Nf3 *`, false},
		{"a variation that repeats the mainline's move", `1. e4 e5 (1... e5 2. Nc3) 2. Nf3 *`, false},
		{"a null move and a result in a variation", `1. e4 e5 (1... c5 2. Nf3 1-0) 2. Nf3 e.p. *`, false},
		{"a comment before the first move in two games' text", `{ Intro. } {  More. } 1. e4 e5 *`, false},
		{"a comment after a mainline move", `1. e4 { The king's pawn. } e5 *`, true},
		{"a comment after the last move", `1. e4 e5 { Level. } *`, true},
		{"a comment before a move, in a variation", `1. e4 e5 (1... { Sharper. } c5) *`, true},
		{"a comment inside a saved variation", `1. e4 e5 (1... c5 { The Sicilian. } 2. Nf3) 2. Nf3 *`, true},
		{"a NAG on the mainline", `1. e4 $1 e5 *`, true},
		{"a glyph on the mainline", `1. e4 e5 2. Nf3!? Nc6 *`, true},
		{"a glyph in a saved variation", `1. e4 e5 (1... c5? 2. Nf3) 2. Nf3 *`, true},
		{"a variation of a variation", `1. e4 e5 (1... c5 2. Nf3 (2. Nc3) 2... d6) 2. Nf3 *`, true},
		{"a variation of a saved variation's first move", `1. e4 e5 (1... c5 (1... e6) 2. Nf3) 2. Nf3 *`, true},
		{"a variation of a variation of a later move", `1. e4 e5 2. Nf3 (2. Nc3 Nf6 (2... Bc5) 3. f4) Nc6 *`, true},
		{"a variation of a mainline move after a long line", `1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 (7... O-O 8. c3) 8. c3 O-O *`, false},
	} {
		games, errs := Parse("[Event \"x\"]\n\n" + c.pgn + "\n")
		if len(errs) > 0 || len(games) != 1 {
			t.Fatalf("%s: %v %v", c.name, games, errs)
		}
		if got := games[0].Annotated(); got != c.want {
			t.Errorf("%s: Annotated = %v, want %v", c.name, got, c.want)
		}
	}
}

// TreeOf reads the game Parse has read, the same as ParseTree: the first game's tree, with its opening comment.
func TestTreeOf(t *testing.T) {
	text := "[Event \"x\"]\n\n{ Intro. } 1. e4 { Best by test. } e5 (1... c5 $1) 2. Nf3 *\n"
	games, errs := Parse(text)
	if len(errs) > 0 || len(games) != 1 {
		t.Fatalf("Parse: %v %v", games, errs)
	}
	tr, err := TreeOf(games[0])
	if err != nil {
		t.Fatal(err)
	}
	if tr.Comment != "Intro." || len(tr.Moves) != 1 || tr.Moves[0].Comment != "Best by test." || !games[0].Annotated() {
		t.Errorf("tree = %+v", tr)
	}
	e5 := tr.Moves[0].Children
	if len(e5) != 2 || e5[1].SAN != "c5" || e5[1].RAV != 1 || len(e5[1].NAGs) != 1 {
		t.Errorf("e5's alternatives = %+v", e5)
	}
	from, _ := ParseTree(text)
	if len(from) != 1 || from[0].Raw != tr.Raw || from[0].Comment != tr.Comment {
		t.Errorf("ParseTree reads it differently: %+v", from)
	}
}
