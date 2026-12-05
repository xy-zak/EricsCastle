package server

import (
	"net/http"
	"strings"
	"testing"
)

// Rule 2: the id-list routes take 8 MiB (maxIDsBody), not the 1 MiB of most routes. Favourite is one of them.
func TestIDListBodyLimit(t *testing.T) {
	s := newTestServer(t)
	base := `{"ids":["li-aaaaaaaa"],"favourite":true}`
	body := func(n int) string {
		t.Helper()
		if n < len(base) {
			t.Fatalf("the limit %d is smaller than the test body", n)
		}
		return base + strings.Repeat(" ", n-len(base))
	}
	// Just under the limit: accepted (the id isn't in the library, so nothing changes).
	if w := do(s, "POST", "/api/games/favourite", body(maxIDsBody-1), jsonHdr); w.Code != http.StatusOK {
		t.Errorf("just under 8 MiB: %d %s", w.Code, w.Body)
	}
	// Over it: 413 with the documented sentence.
	w := do(s, "POST", "/api/games/favourite", body(maxIDsBody+1), jsonHdr)
	if w.Code != http.StatusRequestEntityTooLarge || !strings.Contains(w.Body.String(), "8 MiB") {
		t.Errorf("over 8 MiB: %d %s, want 413 naming 8 MiB", w.Code, w.Body)
	}
}
