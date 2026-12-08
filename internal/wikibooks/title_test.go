package wikibooks

import (
	"errors"
	"slices"
	"testing"
)

func TestMoves(t *testing.T) {
	for _, c := range []struct {
		title string
		want  []string
		ok    bool
	}{
		{"Chess Opening Theory", nil, true},
		{"Chess Opening Theory/1. e4", []string{"e4"}, true},
		{"Chess Opening Theory/1. e4/1...e5/2. Nf3", []string{"e4", "e5", "Nf3"}, true},
		{"Chess Opening Theory/1. d4/1...Nf6/2. c4/2...e6/3. Nc3/3...Bb4", []string{"d4", "Nf6", "c4", "e6", "Nc3", "Bb4"}, true},
		// the wiki's own slips are forgiven
		{"Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bc4/3...Bc5/4. O-O/5...Nf6", []string{"e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O", "Nf6"}, true}, // wrong number
		{"Chess Opening Theory/1. e4/1...e5/2.Nf3", []string{"e4", "e5", "Nf3"}, true},                                                                           // no space
		{"Chess Opening Theory/1. e4/1...e6/2. d4/2...d5/3. Nd2/3...Nf6/4.e5/4....Nfd7", []string{"e4", "e6", "d4", "d5", "Nd2", "Nf6", "e5", "Nfd7"}, true},     // four dots
		{"Chess Opening Theory/1. c4/1…c5/2. b4", []string{"c4", "c5", "b4"}, true},                                                                              // an ellipsis character
		{"Chess Opening Theory/1. e4/1...e5/2. f4/2...Bc5/3. fxe5/Qh4+", []string{"e4", "e5", "f4", "Bc5", "fxe5", "Qh4+"}, true},                                // no number
		{"Chess Opening Theory/1. e4/1...d6/2. Bb5+/", nil, false},                                                                                               // empty segment
		{"Chess Opening Theory/1. e4/2. Nf3", nil, false},                                                                                                        // White twice
		{"Chess Opening Theory/ECO index", nil, false},
		{"Chess Opening Theory/Croon's Gambit", nil, false},
		{"Chess Opening Theory/", nil, false},
		{"Chess Strategy/1. e4", nil, false},
	} {
		got, err := Moves(c.title)
		if (err == nil) != c.ok || !slices.Equal(got, c.want) {
			t.Errorf("Moves(%q) = %v, %v; want %v, ok=%v", c.title, got, err, c.want, c.ok)
		}
		if err != nil && !errors.Is(err, ErrNotPosition) {
			t.Errorf("Moves(%q): %v isn't ErrNotPosition", c.title, err)
		}
	}
}

func TestTitleAndURL(t *testing.T) {
	if got := Title([]string{"e4", "e5", "Nf3"}); got != "Chess Opening Theory/1. e4/1...e5/2. Nf3" {
		t.Errorf("Title = %q", got)
	}
	if got := Title(nil); got != Root {
		t.Errorf("Title(nil) = %q", got)
	}
	if got, want := URL("", "Chess Opening Theory/1. e4/1...e5"), "https://en.wikibooks.org/wiki/Chess_Opening_Theory/1._e4/1...e5"; got != want {
		t.Errorf("URL = %q, want %q", got, want)
	}
	if got, want := URL("http://127.0.0.1:9/", "Chess Opening Theory/1. e4/1...Nf6/2. e5/2...Nd5/3. c4/3...Nb6/4. a4/4...a5/5. Nc3"), "http://127.0.0.1:9/wiki/Chess_Opening_Theory/1._e4/1...Nf6/2._e5/2...Nd5/3._c4/3...Nb6/4._a4/4...a5/5._Nc3"; got != want {
		t.Errorf("URL = %q, want %q", got, want)
	}
	if got := URL("", "Chess Opening Theory/Ünï ?#%"); got != "https://en.wikibooks.org/wiki/Chess_Opening_Theory/%C3%9Cn%C3%AF_%3F%23%25" {
		t.Errorf("URL escapes: %q", got)
	}
	// Title(Moves(x)) is x for a well-formed title
	for _, title := range []string{Root, "Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5"} {
		sans, _ := Moves(title)
		if got := Title(sans); got != title {
			t.Errorf("Title(Moves(%q)) = %q", title, got)
		}
	}
}

func TestReplay(t *testing.T) {
	pos, key, err := Replay("Chess Opening Theory/1. e4/1...e5/2. Nf3")
	if err != nil {
		t.Fatal(err)
	}
	if want := "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq -"; key != want {
		t.Errorf("key = %q, want %q", key, want)
	}
	if pos.Turn().String() != "b" {
		t.Errorf("turn = %v", pos.Turn())
	}
	if _, _, err := Replay("Chess Opening Theory/1. e4/1...e5/2. Nf6"); !errors.Is(err, ErrNotPosition) {
		t.Errorf("an illegal move: %v", err)
	}
	// transposition: two titles, one key
	_, a, _ := Replay("Chess Opening Theory/1. d4/1...Nf6/2. c4")
	_, b, _ := Replay("Chess Opening Theory/1. c4/1...Nf6/2. d4")
	if a != b {
		t.Errorf("transposition: %q vs %q", a, b)
	}
}
