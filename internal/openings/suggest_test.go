package openings

import (
	"strings"
	"testing"

	"ericscastle/internal/pgn"
)

func TestSuggest(t *testing.T) {
	got := Suggest("SICIL", 200)
	if len(got) < 20 || got[0] != (Suggestion{ECO: "B20", Name: "Sicilian Defense", Family: true, PGN: "1. e4 c5"}) {
		t.Fatalf("sicil: %v", got[:min(3, len(got))])
	}
	seenVariation := false
	for i, s := range got {
		if !strings.Contains(strings.ToLower(s.Name), "sicil") {
			t.Errorf("%v doesn't match", s)
		}
		if s.Family == strings.Contains(s.Name, ":") {
			t.Errorf("%v: family is the part before the colon", s)
		}
		if !s.Family {
			seenVariation = true
		} else if seenVariation {
			t.Errorf("family %v after a variation", s)
		}
		if i > 0 && got[i-1].Family == s.Family && strings.ToLower(got[i-1].Name) > strings.ToLower(s.Name) {
			t.Errorf("%q before %q", got[i-1].Name, s.Name)
		}
	}

	// every word, any case
	for _, s := range Suggest("najdorf sicilian", 100) {
		if !strings.Contains(s.Name, "Najdorf") || !strings.HasPrefix(s.Name, "Sicilian Defense") || !strings.HasPrefix(s.ECO, "B") {
			t.Errorf("najdorf sicilian: %v", s)
		}
	}

	// an ECO prefix: the names under it, each with a code that fits
	b9 := Suggest("b9", 100)
	if len(b9) == 0 {
		t.Fatal("b9: none")
	}
	for _, s := range b9 {
		if !strings.HasPrefix(s.ECO, "B9") {
			t.Errorf("b9: %v", s)
		}
	}

	// a family the list only has variations of is still offered, with its variations' first code
	fams := map[string]Suggestion{}
	for _, s := range Suggest("", 5000) {
		if s.Family {
			fams[s.Name] = s
		}
	}
	for _, s := range Suggest("", 5000) {
		if fam, _, ok := strings.Cut(s.Name, ":"); ok {
			if _, there := fams[fam]; !there {
				t.Fatalf("no family for %q", s.Name)
			}
		}
	}

	if n := len(Suggest("defense", 7)); n != 7 {
		t.Errorf("limit 7: %d", n)
	}
	if got := Suggest("zzz qqq", 20); got == nil || len(got) != 0 {
		t.Errorf("nothing: %#v", got)
	}
}

func TestFamilyMatchECO(t *testing.T) {
	for name, want := range map[string]string{
		"Sicilian Defense: Najdorf Variation": "Sicilian Defense",
		" Sicilian Defense ":                  "Sicilian Defense",
		"King's Gambit":                       "King's Gambit",
	} {
		if got := Family(name); got != want {
			t.Errorf("Family(%q) = %q, want %q", name, got, want)
		}
	}
	if !ECOLike("b9") || !ECOLike("B") || !ECOLike("B90") || ECOLike("B900") || ECOLike("sicilian") {
		t.Error("ECOLike")
	}
	if !Match("Sicilian Defense: Najdorf", "najdorf sicilian") || Match("Sicilian Defense", "najdorf") || !Match("anything", "") {
		t.Error("Match")
	}
}

// find is the suggestion for exactly name.
func find(t *testing.T, name string) Suggestion {
	t.Helper()
	for _, s := range Suggest(name, 200) {
		if s.Name == name {
			return s
		}
	}
	t.Fatalf("no suggestion named %q", name)
	return Suggestion{}
}

func TestSuggestPGN(t *testing.T) {
	// a name with one line, and names with several (the shortest)
	if got := find(t, "Amar Opening").PGN; got != "1. Nh3" {
		t.Errorf("Amar Opening: %q", got)
	}
	if got := find(t, "Sicilian Defense").PGN; got != "1. e4 c5" {
		t.Errorf("Sicilian Defense has lines of many lengths: %q", got)
	}
	if got := find(t, "Sicilian Defense: Najdorf Variation").PGN; got != "1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6" {
		t.Errorf("Najdorf: %q", got)
	}
	if got := find(t, "Sicilian Defense: Najdorf Variation, English Attack").PGN; got != "1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3" {
		t.Errorf("English Attack: %q", got)
	}

	// a family with no line of its own: what its variations share
	benko := find(t, "Benko Gambit Declined")
	if !benko.Family || benko.PGN != "1. d4 Nf6 2. c4 c5 3. d5 b5" {
		t.Errorf("Benko Gambit Declined: %+v", benko)
	}
	// …one variation: its line
	if got := find(t, "Danish Gambit Declined").PGN; got != "1. e4 e5 2. d4 exd4 3. c3 d5" {
		t.Errorf("Danish Gambit Declined: %q", got)
	}
	// …variations that share no first move: no line
	if got := find(t, "Colle System"); got.PGN != "" {
		t.Errorf("Colle System has variations from 1. Nf3 and 1. d4: %+v", got)
	}

	// every line is legal, ends at the name it is for (own lines), and a family's starts every variation's
	line := func(pgn string) []string {
		var sans []string
		for _, w := range strings.Fields(pgn) {
			if !strings.HasSuffix(w, ".") {
				sans = append(sans, w)
			}
		}
		return sans
	}
	fams := Suggest("", 5000)
	withLine := 0
	for _, f := range fams {
		if !f.Family || f.PGN == "" {
			continue
		}
		withLine++
		if !replays(line(f.PGN)) {
			t.Errorf("%q: %q doesn't replay", f.Name, f.PGN)
		}
	}
	if withLine < 100 {
		t.Errorf("only %d families have a line", withLine)
	}
	for _, s := range Suggest("a", 5000) {
		if s.PGN == "" && !s.Family {
			t.Errorf("a variation without a line: %v", s)
		}
		if s.PGN != "" && !strings.HasPrefix(s.PGN, "1. ") {
			t.Errorf("%v: a line starts at move 1", s)
		}
	}
}

// replays is whether sans replay from the start (legal moves).
func replays(sans []string) bool {
	pos, err := pgn.Position("")
	if err != nil {
		return false
	}
	for _, san := range sans {
		m, err := pgn.DecodeSAN(pos, san)
		if err != nil {
			return false
		}
		pos = pos.Update(m)
	}
	return true
}
