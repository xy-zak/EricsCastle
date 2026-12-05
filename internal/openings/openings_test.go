package openings

import (
	"strings"
	"testing"
	"time"

	"ericscastle/internal/pgn"
)

// fenAfter plays SAN moves from the start and returns the FEN.
func fenAfter(t *testing.T, moves string) string {
	t.Helper()
	pos, _ := pgn.Position("")
	for _, san := range strings.Fields(moves) {
		m, err := pgn.DecodeSAN(pos, san)
		if err != nil {
			t.Fatalf("%s: %v", moves, err)
		}
		pos = pos.Update(m)
	}
	return pgn.FEN(pos)
}

// keyAfter plays SAN moves from the start and returns the position's EPD key.
func keyAfter(t *testing.T, moves string) string {
	t.Helper()
	key, err := pgn.KeyFromFEN(fenAfter(t, moves))
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func TestListLoads(t *testing.T) {
	t0 := time.Now()
	Warm()
	t.Logf("%d positions, longest line %d plies, built in %v", len(table.byKey), MaxPly(), time.Since(t0))
	if err := Err(); err != nil {
		t.Fatal(err)
	}
	if len(table.byKey) < 3000 || MaxPly() < 20 {
		t.Fatalf("table looks too small: %d positions, max ply %d", len(table.byKey), MaxPly())
	}
}

func TestLookup(t *testing.T) {
	cases := []struct {
		moves, eco, name string
	}{
		{"e4", "B00", "King's Pawn Game"},
		{"e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6", "B90", "Sicilian Defense: Najdorf Variation"},
		{"d4 Nf6 c4 e6 Nc3 Bb4", "E20", "Nimzo-Indian Defense"},
		// The same positions reached by other move orders.
		{"c4 e6 Nc3 Nf6 d4 Bb4", "E20", "Nimzo-Indian Defense"},
		{"Nf3 c5 e4 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6", "B90", "Sicilian Defense: Najdorf Variation"},
	}
	for _, c := range cases {
		o, ok, _ := LookupKey(keyAfter(t, c.moves))
		if !ok || o.ECO != c.eco || o.Name != c.name {
			t.Errorf("%s: got %+v %v, want %s %s", c.moves, o, ok, c.eco, c.name)
		}
	}
}

func TestBookWithoutName(t *testing.T) {
	// 1. Nh3 d5 has no name, but leads to the Amar Opening: Paris Gambit.
	key := keyAfter(t, "Nh3 d5")
	if _, named, _ := LookupKey(key); named {
		t.Error("1. Nh3 d5 shouldn't have a name of its own")
	}
	if _, _, book := LookupKey(key); !book {
		t.Error("1. Nh3 d5 should be book")
	}
	if _, _, book := LookupKey(keyAfter(t, "a4 h5 Ra3 Rh6 Rb3")); book {
		t.Error("1. a4 h5 2. Ra3 Rh6 3. Rb3 shouldn't be book")
	}
}

func TestEnPassantDoesNotHideAName(t *testing.T) {
	// After 1. e4 the FEN may or may not carry "e3"; the name is the same.
	for _, fen := range []string{
		"rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
		"rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
		"rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -",
	} {
		key, err := pgn.KeyFromFEN(fen)
		if err != nil {
			t.Fatal(err)
		}
		if o, named, _ := LookupKey(key); !named || o.ECO != "B00" {
			t.Errorf("%s: got %+v %v", fen, o, named)
		}
	}
}

func TestForMoves(t *testing.T) {
	o, ok := ForMoves("", strings.Fields("e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Nxd5 Nxf7 Kxf7 Qf3+ Ke6 Nc3"))
	if !ok || o.ECO != "C57" || !strings.Contains(o.Name, "Fried Liver") {
		t.Fatalf("got %+v %v", o, ok)
	}
	// Leaving book keeps the last name reached.
	if o, ok := ForMoves("", []string{"a3", "h6", "h3", "Rh7"}); !ok || o.ECO != "A00" {
		t.Errorf("1. a3 h6 2. h3 Rh7: got %+v %v, want A00", o, ok)
	}
	if _, ok := ForMoves("8/8/8/4k3/8/8/4K3/8 w - - 0 1", []string{"Kd3"}); ok {
		t.Error("a bare-kings position shouldn't be named")
	}
}
