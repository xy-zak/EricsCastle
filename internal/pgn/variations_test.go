package pgn

import (
	"strings"
	"testing"
)

func TestParseVariations(t *testing.T) {
	g := parseOK(t, readFixture(t, "variations.pgn"))[0]
	if got := g.Movetext(); got != "e4 e5 Nf3 Nc6 Bb5 a6" {
		t.Fatalf("mainline = %s", got)
	}
	if len(g.Variations) != 2 {
		t.Fatalf("got %d variations, want 2 (the nested RAVs are inside them): %+v", len(g.Variations), g.Variations)
	}
	v := g.Variations[0]
	if v.At != 1 {
		t.Errorf("variation 1 leaves from ply %d, want 1 (it replaces 1... e5)", v.At)
	}
	if got := strings.Join(sansOf(v.Plies), " "); got != "c5 Nf3 d6 d4" {
		t.Errorf("variation 1 = %s", got)
	}
	if v.Plies[0].Clock == nil || *v.Plies[0].Clock != 298000 || v.Plies[2].Clock != nil || *v.Plies[3].Clock != 295000 {
		t.Errorf("variation 1 clocks = %v %v %v %v", v.Plies[0].Clock, v.Plies[1].Clock, v.Plies[2].Clock, v.Plies[3].Clock)
	}
	if v.Plies[0].UCI != "c7c5" || v.Plies[0].FEN == "" || v.Plies[0].Key == "" {
		t.Errorf("variation 1 ply 1 = %+v", v.Plies[0])
	}
	if w := g.Variations[1]; w.At != 3 || strings.Join(sansOf(w.Plies), " ") != "Nf6 Nxe5" || w.Plies[1].Comment != "A knight for a pawn." {
		t.Errorf("variation 2 = %+v", w)
	}
	// ParseHeaders has no positions, so it reads no variations.
	fast, _ := ParseHeaders(readFixture(t, "variations.pgn"))
	if len(fast[0].Variations) != 0 {
		t.Errorf("ParseHeaders read %d variations", len(fast[0].Variations))
	}
}

func sansOf(plies []Ply) []string {
	out := make([]string, len(plies))
	for i, p := range plies {
		out[i] = p.SAN
	}
	return out
}

func TestVariationThatDoesNotReplayIsSkipped(t *testing.T) {
	for _, text := range []string{
		"1. e4 e5 (1... c5 Kxh8) 2. Nf3 *",       // an illegal move drops the whole RAV
		"1. e4 e5 (1... c5 -- 2. d4) 2. Nf3 *",   // a null move too
		"1. e4 e5 (1... Nf6) (1... c5 2. Nf3) *", // the good one after the bad one
	} {
		games, errs := Parse(text)
		if len(errs) != 0 || len(games) != 1 {
			t.Fatalf("%q: games %d, errors %v", text, len(games), errs)
		}
		for _, v := range games[0].Variations {
			if len(v.Plies) == 0 {
				t.Errorf("%q: an empty variation", text)
			}
		}
	}
	if g, _ := Parse("1. e4 e5 (1... c5 Kxh8) 2. Nf3 *"); len(g[0].Variations) != 0 {
		t.Errorf("an illegal RAV was kept: %+v", g[0].Variations)
	}
	for _, null := range []string{"--", "Z0"} { // a null move drops the RAV in either form
		if g, _ := Parse("1. e4 e5 (1... c5 " + null + " 2. d4) 2. Nf3 *"); len(g[0].Variations) != 0 {
			t.Errorf("a RAV with %s was kept: %+v", null, g[0].Variations)
		}
	}
	if g, _ := Parse("1. e4 e5 (1... Kxh8) (1... c5 2. Nf3) *"); len(g[0].Variations) != 1 || g[0].Variations[0].Plies[0].SAN != "c5" {
		t.Errorf("the good RAV after a bad one: %+v", g[0].Variations)
	}
}

// N is a variation's place among the file's RAVs, so the one after a RAV that didn't replay is still removed by it.
func TestVariationNCountsSkippedRAVs(t *testing.T) {
	text := "1. e4 e5 (1... Kxh8) (1... c5 2. Nf3) 2. Nf3 *"
	g, _ := Parse(text)
	if len(g[0].Variations) != 1 || g[0].Variations[0].N != 2 {
		t.Fatalf("variations = %+v, want one with N 2", g[0].Variations)
	}
	out, err := RemoveVariation(text, g[0].Variations[0].N)
	if err != nil || out != "1. e4 e5 (1... Kxh8) 2. Nf3 *" {
		t.Errorf("RemoveVariation = %q, %v", out, err)
	}
}

const varText = "[Event \"x\"]\n[White \"A\"]\n[Black \"B\"]\n\n1. e4 e5 {[%clk 0:03:00]} $1 2. Nf3 Nc6 3. Bb5 a6 1-0\n"

func TestAddVariation(t *testing.T) {
	// After move at+1, with the move number of the side that starts it.
	out, err := AddVariation(varText, 1, []string{"c7c5"})
	if err != nil {
		t.Fatal(err)
	}
	want := "1. e4 e5 {[%clk 0:03:00]} $1 (1... c5) 2. Nf3 Nc6 3. Bb5 a6 1-0"
	if !strings.Contains(out, want) {
		t.Errorf("got:\n%s\nwant %q in it", out, want)
	}
	// The rest of the file is byte-for-byte what it was.
	if !strings.HasPrefix(out, "[Event \"x\"]\n[White \"A\"]\n[Black \"B\"]\n\n1. e4 e5") || !strings.HasSuffix(out, "3. Bb5 a6 1-0\n") {
		t.Errorf("the text around the variation changed:\n%q", out)
	}
	g := parseOK(t, out)[0]
	if len(g.Variations) != 1 || g.Variations[0].At != 1 || g.Variations[0].Plies[0].UCI != "c7c5" {
		t.Errorf("read back: %+v", g.Variations)
	}

	// At 0 it replaces the first move, written after it.
	out, err = AddVariation(varText, 0, []string{"d2d4", "d7d5"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, "1. e4 (1. d4 d5) e5") {
		t.Errorf("got:\n%s", out)
	}

	// It goes after the move's own comment, NAG and variations, before the next move.
	text := "1. e4 e5 {a comment} $1 (1... c5) 2. Nf3 *\n"
	out, err = AddVariation(text, 1, []string{"d7d5"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, "1. e4 e5 {a comment} $1 (1... c5) (1... d5) 2. Nf3 *") {
		t.Errorf("got:\n%s", out)
	}
	// Before a result.
	out, err = AddVariation("1. e4 e5 1-0\n", 1, []string{"c7c5"})
	if err != nil || !strings.Contains(out, "1. e4 e5 (1... c5) 1-0") {
		t.Errorf("got %q, %v", out, err)
	}
	// Before the next game's tags, a game with no result.
	out, err = AddVariation("[White \"A\"]\n1. e4 e5\n[White \"B\"]\n1. d4\n", 1, []string{"c7c5"})
	if err != nil || !strings.Contains(out, "1. e4 e5 (1... c5)\n[White \"B\"]") {
		t.Errorf("got %q, %v", out, err)
	}
	// A Black move's number in the middle of the game: "5...".
	out, err = AddVariation("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1", 9, []string{"b7b5"})
	if err != nil || !strings.Contains(out, "5. O-O Be7 (5... b5) 6. Re1") {
		t.Errorf("got %q, %v", out, err)
	}
}

func TestAddVariationErrors(t *testing.T) {
	if _, err := AddVariation(varText, 1, nil); err == nil {
		t.Error("an empty variation was accepted")
	}
	if _, err := AddVariation(varText, 1, []string{"e2e5"}); err == nil {
		t.Error("an illegal move was accepted")
	}
	if _, err := AddVariation(varText, 6, []string{"h2h4"}); err == nil {
		t.Error("a variation from after the last move was accepted")
	}
	if _, err := AddVariation("no game here", 0, []string{"e2e4"}); err == nil {
		t.Error("a text with no game was accepted")
	}
}

func TestRemoveVariation(t *testing.T) {
	out, err := AddVariation(varText, 1, []string{"c7c5"})
	if err != nil {
		t.Fatal(err)
	}
	back, err := RemoveVariation(out, 1)
	if err != nil {
		t.Fatal(err)
	}
	if back != varText {
		t.Errorf("remove did not give the text back:\n%q\n%q", back, varText)
	}
	// The n-th: the others, nested RAVs included, stay as they were.
	text := "1. e4 e5 (1... c5 (2. Nf3 d6) 2. d4) (1... Nf6) {a comment} 2. Nf3 *\n"
	got, err := RemoveVariation(text, 1)
	if err != nil {
		t.Fatal(err)
	}
	if got != "1. e4 e5 (1... Nf6) {a comment} 2. Nf3 *\n" {
		t.Errorf("got %q", got)
	}
	got, err = RemoveVariation(text, 2)
	if err != nil {
		t.Fatal(err)
	}
	if got != "1. e4 e5 (1... c5 (2. Nf3 d6) 2. d4) {a comment} 2. Nf3 *\n" {
		t.Errorf("got %q", got)
	}
	// Clocks and comments around it are untouched.
	text = "1. e4 {[%clk 0:03:00]} e5 (1... c5 {[%clk 0:02:59]} 2. d4) {[%clk 0:02:58]} 2. Nf3 *\n"
	if got, err = RemoveVariation(text, 1); err != nil || got != "1. e4 {[%clk 0:03:00]} e5 {[%clk 0:02:58]} 2. Nf3 *\n" {
		t.Errorf("got %q, %v", got, err)
	}
	for _, n := range []int{0, -1, 3} {
		if _, err := RemoveVariation(text, n); err == nil {
			t.Errorf("n = %d was accepted", n)
		}
	}
}

// The edit a save makes reads back as the same variation, at the same place in the game.
func TestAddVariationRoundTrip(t *testing.T) {
	g := parseOK(t, varText)[0]
	side := []string{"d2d4", "d7d5"}
	for at := range g.Plies {
		u := side[at%2] // the side to move after at plies
		out, err := AddVariation(varText, at, []string{u})
		if err != nil {
			t.Fatalf("at %d: %v", at, err)
		}
		h := parseOK(t, out)[0]
		if len(h.Variations) != 1 || h.Variations[0].At != at || h.Variations[0].Plies[0].UCI != u {
			t.Errorf("at %d read back %+v", at, h.Variations)
		}
		if got := h.Movetext(); got != g.Movetext() {
			t.Errorf("at %d the mainline changed: %s", at, got)
		}
	}
}
