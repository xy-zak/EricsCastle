package analysis

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"
)

// TestWinContract holds the win curve and the mate encoding to testdata/contract/wincurve.json, which
// web/analysis/evalbar.js is checked against in the browser tests (graph.test.js).
func TestWinContract(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "testdata", "contract", "wincurve.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fx struct {
		Win []struct {
			Cp  int
			Win float64
		} `json:"win"`
		Mate []struct{ Mate, Cp int } `json:"mate"`
	}
	if err := json.Unmarshal(b, &fx); err != nil {
		t.Fatal(err)
	}
	for _, c := range fx.Win {
		if got := Win(c.Cp); math.Abs(got-c.Win) > 1e-5 {
			t.Errorf("Win(%d) = %f, want %f", c.Cp, got, c.Win)
		}
	}
	for _, c := range fx.Mate {
		m := c.Mate
		if got := CP(nil, &m); got != c.Cp {
			t.Errorf("CP(mate %d) = %d, want %d", c.Mate, got, c.Cp)
		}
	}
}
