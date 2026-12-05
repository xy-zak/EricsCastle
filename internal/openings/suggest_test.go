package openings

import (
	"strings"
	"testing"
)

func TestSuggest(t *testing.T) {
	got := Suggest("SICIL", 200)
	if len(got) < 20 || got[0] != (Suggestion{ECO: "B20", Name: "Sicilian Defense", Family: true}) {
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
