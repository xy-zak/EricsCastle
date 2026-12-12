package speed

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// TestContract holds the bands and the vocabulary to testdata/contract/speeds.json, which the browser's copies
// (web/lichessrules.js, web/words.js) are checked against too.
func TestContract(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "testdata", "contract", "speeds.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fx struct {
		Library []string `json:"library"`
		Cases   []struct {
			Base, Inc int
			Speed     string
		} `json:"cases"`
	}
	if err := json.Unmarshal(b, &fx); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(All, fx.Library) {
		t.Errorf("All = %v, want %v", All, fx.Library)
	}
	for _, c := range fx.Cases {
		if got := Lichess(Of(c.Base, c.Inc)); got != c.Speed {
			t.Errorf("Of(%d, %d) = %s, want %s", c.Base, c.Inc, got, c.Speed)
		}
	}
}
