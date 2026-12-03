package msg

import (
	"errors"
	"fmt"
	"testing"
)

var (
	tMove  = New("test.move", "{move} isn't a legal move here")
	tStart = New("test.start", "The start position can't be used: {why}.")
	tGone  = New("test.gone", "Game {id} is gone.")
)

func TestSay(t *testing.T) {
	de := map[string]string{"test.move": "{move} ist hier kein erlaubter Zug", "test.start": "Die Startstellung geht nicht: {why}."}
	words := func(k string) (string, bool) { s, ok := de[k]; return s, ok }
	sentinel := errors.New("invalid")

	inner := tMove.With("move", "Nf9")
	outer := tStart.Wrap(sentinel, "why", inner)
	for _, c := range []struct {
		err   error
		words Words
		want  string
	}{
		{inner, nil, "Nf9 isn't a legal move here"},
		{outer, nil, "The start position can't be used: Nf9 isn't a legal move here."},
		{outer, words, "Die Startstellung geht nicht: Nf9 ist hier kein erlaubter Zug."},
		{tGone.With("id", 7), words, "Game 7 is gone."},                                   // not translated yet: English
		{tGone.With(), nil, "Game {id} is gone."},                                         // a missing value shows its hole
		{fmt.Errorf("%w", inner), words, "Nf9 ist hier kein erlaubter Zug"},               // only wrapped: translated
		{fmt.Errorf("reading: %w", inner), words, "reading: Nf9 isn't a legal move here"}, // more words: as it is
		{errors.New("permission denied"), words, "permission denied"},
		{nil, words, ""},
	} {
		if got := Say(c.err, c.words); got != c.want {
			t.Errorf("Say(%q) = %q, want %q", c.err, got, c.want)
		}
	}
	if !errors.Is(outer, sentinel) {
		t.Error("Wrap: errors.Is doesn't find the sentinel")
	}
	if All()["test.move"] != "{move} isn't a legal move here" {
		t.Error("All doesn't have test.move")
	}
}

func TestTwice(t *testing.T) {
	New("test.twice", "Same.")
	New("test.twice", "Same.") // the same words again are fine
	defer func() {
		if recover() == nil {
			t.Error("a key defined twice with other words didn't panic")
		}
	}()
	New("test.twice", "Different.")
}
