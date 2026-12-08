package wikibooks

import (
	"bytes"
	"slices"
	"strings"
	"testing"

	"ericscastle/internal/pgn"
)

func TestEmbeddedIndex(t *testing.T) {
	idx := Default()
	if idx.Len() < 2500 {
		t.Fatalf("the embedded index has %d pages: run `go run ./scripts/wikibooks-index`", idx.Len())
	}
	// every title replays (the script only keeps those), and the start position is the root page
	if got := idx.Keys(); got < idx.Len()-50 || got > idx.Len() {
		t.Errorf("%d pages for %d positions", idx.Len(), got)
	}
	startKey, _ := pgn.KeyFromFEN("")
	if got := Lookup(startKey); !slices.Equal(got, []string{Root}) {
		t.Errorf("Lookup(start) = %v", got)
	}
	// 1. e4 e5 2. Nf3 Nc6 3. Bb5 is a page, found by the position however it was reached
	_, key, err := Replay("Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5")
	if err != nil {
		t.Fatal(err)
	}
	if got := Lookup(key); len(got) == 0 || got[0] != "Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5" {
		t.Errorf("Lookup(Ruy Lopez) = %v", got)
	}
	// a position no page is for
	if got := Lookup("8/8/8/8/8/8/8/K6k w - -"); got != nil {
		t.Errorf("Lookup(nothing) = %v", got)
	}
	// every page is found by its own title's position
	for _, title := range idx.Titles() {
		_, k, err := Replay(title)
		if err != nil {
			t.Fatalf("%q: %v", title, err)
		}
		if !slices.Contains(Lookup(k), title) {
			t.Errorf("%q isn't found by its own position", title)
		}
	}
}

func TestTranspositionsKeptShortestFirst(t *testing.T) {
	idx := NewIndex([]string{
		"Chess Opening Theory/1. d4/1...Nf6/2. c4/2...e6/3. Nc3", // transposes to the next
		"Chess Opening Theory/1. c4/1...Nf6/2. Nc3/2...e6/3. d4",
		"Chess Opening Theory/1. d4/1...Nf6/2. c4",
		"Chess Opening Theory/1. d4/1...Nf6/2. c4/2...e6/3. Nc3/3...Bb4", // longer, a different position
		"Chess Opening Theory/1. d4/1...Nf6/2. Nf6",                      // not legal: no position
		"Chess Opening Theory/ECO index",                                 // not a position: no position
	})
	_, key, _ := Replay("Chess Opening Theory/1. d4/1...Nf6/2. c4/2...e6/3. Nc3")
	got := idx.Lookup(key)
	want := []string{
		"Chess Opening Theory/1. c4/1...Nf6/2. Nc3/2...e6/3. d4",
		"Chess Opening Theory/1. d4/1...Nf6/2. c4/2...e6/3. Nc3",
	}
	if !slices.Equal(got, want) {
		t.Errorf("Lookup = %v, want both, alphabetical among equals: %v", got, want)
	}
	if idx.Keys() != 4 { // root, c4, the Nc3 position (two titles), Bb4
		t.Errorf("Keys = %d, want 4", idx.Keys())
	}
}

func TestUnder(t *testing.T) {
	idx := NewIndex([]string{
		"Chess Opening Theory/1. e4",
		"Chess Opening Theory/1. e4/1...e5",
		"Chess Opening Theory/1. e4/1...c5",
		"Chess Opening Theory/1. e4/1...e5/2. Nf3",
		"Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6",
		"Chess Opening Theory/1. e4/1...c5/2. Nf3",
		"Chess Opening Theory/1. e4e/1...e5", // not under 1. e4 (and not legal)
		"Chess Opening Theory/1. d4",
	})
	got := idx.Under("Chess Opening Theory/1. e4", 2)
	want := []string{
		"Chess Opening Theory/1. e4/1...c5",
		"Chess Opening Theory/1. e4/1...e5",
		"Chess Opening Theory/1. e4/1...c5/2. Nf3",
		"Chess Opening Theory/1. e4/1...e5/2. Nf3",
	}
	if !slices.Equal(got, want) {
		t.Errorf("Under(.., 2) = %v, want %v", got, want)
	}
	if got := idx.Under("Chess Opening Theory/1. e4", 0); got != nil {
		t.Errorf("Under(.., 0) = %v", got)
	}
	if got := idx.Under(Root, 1); len(got) != 2 {
		t.Errorf("Under(root, 1) = %v", got)
	}
	if !idx.Has("Chess Opening Theory/1. d4") || idx.Has("Chess Opening Theory/1. h4") || !idx.Has(Root) {
		t.Error("Has")
	}
}

func TestIndexFileRoundTrip(t *testing.T) {
	titles := []string{"Chess Opening Theory/1. e4/1...e5", "Chess Opening Theory/1. e4", "Chess Opening Theory/1. d4"}
	var a, b bytes.Buffer
	if err := WriteIndex(&a, titles); err != nil {
		t.Fatal(err)
	}
	if err := WriteIndex(&b, titles); err != nil || !bytes.Equal(a.Bytes(), b.Bytes()) {
		t.Fatal("the same titles aren't the same bytes")
	}
	idx, err := ReadIndex(bytes.NewReader(a.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	if got := idx.Titles(); !slices.Equal(got, []string{Root, "Chess Opening Theory/1. d4", "Chess Opening Theory/1. e4", "Chess Opening Theory/1. e4/1...e5"}) {
		t.Errorf("Titles = %v", got)
	}
	if idx, err := ReadIndex(strings.NewReader("")); err != nil || idx.Len() != 1 {
		t.Errorf("an empty file: %v, %v", idx, err)
	}
}
