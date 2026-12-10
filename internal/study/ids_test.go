package study

import (
	"regexp"
	"testing"
)

func TestStudyIDs(t *testing.T) {
	a, b := WikibooksID("Chess Opening Theory/1. e4/1...e5"), WikibooksID("Chess Opening Theory/1. d4")
	if !regexp.MustCompile(`^st-wb-[0-9a-f]{12}$`).MatchString(a) || a == b || a != WikibooksID("Chess Opening Theory/1. e4/1...e5") {
		t.Errorf("Wikibooks ids %q %q", a, b)
	}
	if got := LichessID("AbCdEfGh"); got != "st-li-AbCdEfGh" {
		t.Errorf("Lichess id %q", got)
	}
	if x, y := importID("1. e4 *\n"), importID("1. d4 *\n"); !regexp.MustCompile(`^st-im-[0-9a-f]{12}$`).MatchString(x) || x == y {
		t.Errorf("import ids %q %q", x, y)
	}
}
