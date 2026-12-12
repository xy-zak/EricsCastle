package analysis

import (
	"slices"
	"strings"
	"testing"

	"ericscastle/internal/pgn"
)

func TestAnnotate(t *testing.T) {
	g := fixtureGames(t)["byrne-fischer"]
	a, _ := buildRecorded(t, "byrne-fischer")
	a.Engine = "Stockfish 19"
	out, err := Annotate(g, a, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`[Annotator "Eric's Castle, Stockfish 19"]`,
		"{Accuracy: White 87.6, Black 97.0.}",
		"17... Be6 $3 {[%eval -3.55]}",                        // Brilliant, and the eval after it
		"18. Bxb6 $2 {[%eval -7.31] Mistake. Best was Qxc3.}", // a slip says the better move…
		"(18. Qxc3 Qxc5 19. dxc5 Bxc3",                        // …and shows its line
		"41... Rc2# 0-1",                                      // no eval for the final mate
	} {
		if !strings.Contains(strings.Join(strings.Fields(out), " "), want) {
			t.Errorf("no %q in\n%s", want, out)
		}
	}
	for _, line := range strings.Split(out, "\n") {
		if len(line) > 80 && !strings.HasPrefix(line, "[") {
			t.Errorf("line over 80 columns: %q", line)
		}
	}
	// It reads back: the same mainline, the evals, one game, no errors.
	games, errs := pgn.Parse(out)
	if len(errs) > 0 || len(games) != 1 {
		t.Fatalf("parse back: %d games, %v", len(games), errs)
	}
	back := games[0]
	if !slices.Equal(FromPGN(back).Moves, FromPGN(g).Moves) || back.Result != "0-1" {
		t.Error("the mainline changed")
	}
	if back.Plies[33].Eval != "-3.55" || back.Tags.Get("Annotator") != "Eric's Castle, Stockfish 19" {
		t.Errorf("eval %q, annotator %q", back.Plies[33].Eval, back.Tags.Get("Annotator"))
	}
	if !strings.Contains(back.Comment, "Accuracy") || !strings.Contains(back.Plies[34].Comment, "Mistake. Best was Qxc3.") {
		t.Errorf("comments: %q / %q", back.Comment, back.Plies[34].Comment)
	}

	// Comments in the user's language; clocks kept; a Miss is ? with its word; an Annotator tag replaced.
	words := func(key string) (string, bool) {
		switch key {
		case "server.analysis.pgnSlip":
			return "{label}. Besser war {move}.", true
		case "server.analysis.label.miss":
			return "Verpasst", true
		}
		return "", false
	}
	ms := 61000
	g2 := &pgn.Game{Tags: pgn.Tags{{Name: "White", Value: "A"}, {Name: "Annotator", Value: "someone"}}, Start: pgn.StartFEN, Result: "*",
		Plies: []pgn.Ply{{SAN: "e4", UCI: "e2e4", Clock: ptrInt64(int64(ms))}, {SAN: "a5", UCI: "a7a5"}}}
	a2 := &Analysis{Engine: "Fake", Plies: []Ply{
		{Ply: 1, Eval: Eval{Mate: ptr(3)}, Label: Best},
		{Ply: 2, Eval: Eval{CP: ptr(80)}, Label: Miss, Best: &Line{UCI: []string{"e7e5", "g1f3"}, SAN: []string{"e5", "Nf3"}}},
	}}
	out, err = Annotate(g2, a2, words)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`[Annotator "Eric's Castle, Fake"]`, "{Accuracy: White –, Black –.}", "1. e4 {[%eval #3] [%clk 0:01:01]}",
		"1... a5 $2 {[%eval 0.80] Verpasst. Besser war e5.} (1... e5 2. Nf3) *"} {
		if !strings.Contains(strings.Join(strings.Fields(out), " "), want) {
			t.Errorf("no %q in\n%s", want, out)
		}
	}
	if strings.Count(out, "[Annotator") != 1 {
		t.Errorf("two Annotator tags:\n%s", out)
	}
}

// A comment's own text is escaped, so a [%eval] in it isn't read back as a command and a brace doesn't end it.
func TestAnnotateCommentTextIsSafe(t *testing.T) {
	g := &pgn.Game{Tags: pgn.Tags{}, Start: pgn.StartFEN, Result: "*", Plies: []pgn.Ply{
		{SAN: "e4", UCI: "e2e4", Comment: "A note with [%eval 9.9], a } brace and a { one."},
		{SAN: "a5", UCI: "a7a5"},
	}}
	a := &Analysis{Engine: "Fake", Plies: []Ply{
		{Ply: 1, Eval: Eval{CP: ptr(20)}, Label: Best},
		{Ply: 2, Eval: Eval{CP: ptr(30)}, Label: Best},
	}}
	out, err := Annotate(g, a, nil)
	if err != nil {
		t.Fatal(err)
	}
	games, errs := pgn.Parse(out)
	if len(errs) > 0 || len(games) != 1 {
		t.Fatalf("parse back: %d games, %v\n%s", len(games), errs, out)
	}
	p := games[0].Plies[0]
	if p.Eval != "0.20" {
		t.Errorf("eval = %q, want the analysis's 0.20, not the text's 9.9", p.Eval)
	}
	for _, want := range []string{"[ %eval 9.9]", "a ) brace", "a ( one"} {
		if !strings.Contains(p.Comment, want) {
			t.Errorf("no %q in comment %q", want, p.Comment)
		}
	}
}

func ptrInt64(v int64) *int64 { return &v }
