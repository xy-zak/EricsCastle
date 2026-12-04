package analysis

import (
	"os"
	"testing"

	"ericscastle/internal/pgn"
)

// fixtureGames are testdata/games.pgn by FixtureName.
func fixtureGames(t *testing.T) map[string]*pgn.Game {
	t.Helper()
	b, err := os.ReadFile("testdata/games.pgn")
	if err != nil {
		t.Fatal(err)
	}
	games, errs := pgn.Parse(string(b))
	if len(errs) > 0 {
		t.Fatal(errs[0])
	}
	out := map[string]*pgn.Game{}
	for _, g := range games {
		out[g.Tags.Get("FixtureName")] = g
	}
	return out
}

func phaseText(p *int) int {
	if p == nil {
		return -1
	}
	return *p
}

// The phases of known games. The expected plies were checked with a second, independent port of scalachess's
// Divider (a Python script over the games' FENs).
func TestDivide(t *testing.T) {
	games := fixtureGames(t)
	for name, want := range map[string][2]int{
		"byrne-fischer":    {20, 59},
		"kasparov-topalov": {22, 61},
		"opera":            {17, 32},
		"lichess-L07dBpjM": {24, 47},
		"generated-3":      {24, -1}, // never an endgame
	} {
		_, pos, err := replay(FromPGN(games[name]))
		if err != nil {
			t.Fatal(err)
		}
		ph := Divide(pos[:len(pos)-1])
		if got := [2]int{phaseText(ph.Middlegame), phaseText(ph.Endgame)}; got != want {
			t.Errorf("%s: phases %v, want %v", name, got, want)
		}
	}
	// The start isn't mixed at all; a short game stays in the opening.
	_, pos, _ := replay(Game{Moves: []string{"e2e4", "e7e5", "g1f3"}})
	if mixedness(pos[0].Board()) != 0 {
		t.Errorf("start mixedness %d", mixedness(pos[0].Board()))
	}
	if ph := Divide(pos); ph.Middlegame != nil || ph.Endgame != nil {
		t.Errorf("short game: %+v", ph)
	}
	// An endgame reached without a middlegame first leaves the middlegame out (Divider's filter).
	_, pos, _ = replay(Game{Start: "4k3/8/8/8/8/8/8/4K2R w K - 0 1", Moves: []string{"h1h2"}})
	if ph := Divide(pos); phaseText(ph.Middlegame) != -1 || phaseText(ph.Endgame) != 0 {
		t.Errorf("rook ending: %d %d", phaseText(ph.Middlegame), phaseText(ph.Endgame))
	}
	ph := Phases{Middlegame: ptr(20), Endgame: ptr(59)}
	for ply, want := range map[int]string{1: "opening", 20: "opening", 21: "middlegame", 59: "middlegame", 60: "endgame"} {
		if got := PhaseOf(ph, ply); got != want {
			t.Errorf("ply %d: %s, want %s", ply, got, want)
		}
	}
}
