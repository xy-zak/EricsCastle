package index

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"ericscastle/internal/speed"
)

// TestSpeedContract holds the TimeControl tag's band to testdata/contract/speeds.json, the same cases the browser's
// speedOf is checked against.
func TestSpeedContract(t *testing.T) {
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
	if !slices.Equal(Speeds, fx.Library) {
		t.Errorf("Speeds = %v, want %v", Speeds, fx.Library)
	}
	for _, c := range fx.Cases {
		tc := fmt.Sprintf("%d+%d", c.Base, c.Inc)
		if got := speed.Lichess(Speed(tc, false)); got != c.Speed {
			t.Errorf("Speed(%q) = %s, want %s", tc, got, c.Speed)
		}
	}
}
