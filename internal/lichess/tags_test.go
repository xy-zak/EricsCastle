package lichess

import (
	"encoding/json"
	"os"
	"testing"

	"ericscastle/internal/index"
	"ericscastle/internal/pgn"
)

// testdata/L07dBpjM is a real Lichess game, as its API gave it (the JSON cut to the fields worth keeping), and its
// PGN export.
func TestTagsFromTheAPI(t *testing.T) {
	var g Game
	b, _ := os.ReadFile("testdata/L07dBpjM.json")
	if err := json.Unmarshal(b, &g); err != nil {
		t.Fatal(err)
	}
	tags := Tags(g)
	want := pgn.Tags{{Name: "EricsCastleRated", Value: "true"}, {Name: "EricsCastleEnding", Value: "resignation"}, {Name: "EricsCastleTournament", Value: "Square Jungle 8 Arena"}}
	if len(tags) != len(want) {
		t.Fatalf("tags = %v", tags)
	}
	for i := range want {
		if tags[i] != want[i] {
			t.Errorf("tag %d = %v, want %v", i, tags[i], want[i])
		}
	}

	// the PGN with the tags, as the sync will save it: every field filled in
	text, _ := os.ReadFile("testdata/L07dBpjM.pgn")
	synced := pgn.WithTags(string(text), append(tags, pgn.Tag{Name: "EricsCastleSource", Value: "lichess:drnykterstein"}))
	r := row(t, synced)
	if r.Source != "lichess" || r.Rated == nil || !*r.Rated || r.Variant != "standard" || r.Ending != "resignation" || r.Tournament != "Square Jungle 8 Arena" {
		t.Errorf("synced: source %s rated %v variant %q ending %q tournament %q", r.Source, r.Rated, r.Variant, r.Ending, r.Tournament)
	}
	// the same PGN pasted in: an import, so blank
	r = row(t, string(text))
	if r.Source != "import" || r.Rated != nil || r.Variant != "" || r.Ending != "" || r.Tournament != "" {
		t.Errorf("imported: rated %v variant %q ending %q tournament %q", r.Rated, r.Variant, r.Ending, r.Tournament)
	}
}

func row(t *testing.T, text string) index.Row {
	t.Helper()
	games, errs := pgn.Parse(text)
	if len(games) != 1 {
		t.Fatalf("%d games: %v", len(games), errs)
	}
	return index.BuildRow(games[0].ID(), games[0])
}

func TestEndingsAndTournaments(t *testing.T) {
	for status, want := range map[string]string{"mate": "checkmate", "outoftime": "time", "timeout": "abandoned", "draw": "draw", "started": "", "unknownFinish": "", "insufficientMaterialClaim": "insufficient"} {
		if got := Ending(status); got != want {
			t.Errorf("Ending(%s) = %q, want %q", status, got, want)
		}
	}
	casual := Tags(Game{Status: "started", Swiss: "abc123"})
	if casual.Get("EricsCastleRated") != "false" || casual.Get("EricsCastleEnding") != "" || casual.Get("EricsCastleTournament") != "https://lichess.org/swiss/abc123" {
		t.Errorf("a casual Swiss game in progress = %v", casual)
	}
}

func TestWithTags(t *testing.T) {
	got := pgn.WithTags("[White \"A\"]\n[Event \"x\"]\n\n1. e4 *\n", pgn.Tags{{Name: "Event", Value: `Say "hi"`}, {Name: "EricsCastleRated", Value: "true"}})
	want := "[White \"A\"]\n[Event \"Say \\\"hi\\\"\"]\n[EricsCastleRated \"true\"]\n\n1. e4 *\n"
	if got != want {
		t.Errorf("got\n%q\nwant\n%q", got, want)
	}
}
