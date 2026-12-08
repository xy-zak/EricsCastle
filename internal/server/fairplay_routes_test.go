package server

import (
	"net/http"
	"net/url"
	"os"
	"regexp"
	"testing"
)

// Every study, Wikibooks and tablebase route is named here as an aid (behind the fair-play lock while a Lichess
// game is in progress) or as the shelf (open: a library, not an aid). A route added to server.go and not listed
// fails, so a new one is never open by default without someone deciding it.
func TestFairPlayCoversEveryStudyRoute(t *testing.T) {
	aids := map[string]bool{
		"GET /api/studies/at":                true,
		"GET /api/studies/wikibooks/preview": true, // whether a position has a page, and how many lines follow it
		"GET /api/studies/{id}/chapters/{n}": true,
		"GET /api/studies/{id}/pgn":          true, // the file with Eric's notes in it
		"GET /api/tablebase":                 true,
		"GET /api/wikibooks":                 true,
		"GET /api/studies":                   false,
		"POST /api/studies/import":           false,
		"POST /api/studies/lichess":          false,
		"POST /api/studies/wikibooks":        true, // says, by making it or not, whether the moves typed have a page
		"POST /api/studies/restore":          false,
		"POST /api/studies/catalogue":        false,
		"POST /api/studies/{id}/refresh":     false,
		"GET /api/studies/lichess/by/{user}": false,
		"GET /api/studies/{id}/source":       false,
		"GET /api/studies/{id}":              false,
		"PATCH /api/studies/{id}":            false,
		"DELETE /api/studies/{id}":           false,
		"PUT /api/studies/{id}/place":        false,
		"PUT /api/studies/{id}/notes":        false, // writing a note isn't reading one
		"DELETE /api/studies/{id}/orphans":   false, // nor is removing one
	}
	src, err := os.ReadFile("server.go")
	if err != nil {
		t.Fatal(err)
	}
	route := regexp.MustCompile(`m\.HandleFunc\("((?:GET|POST|PUT|PATCH|DELETE) /api/(?:studies|wikibooks|tablebase)[^"]*)", (s\.unlessLocked\()?`)
	seen := map[string]bool{}
	for _, m := range route.FindAllStringSubmatch(string(src), -1) {
		pattern, locked := m[1], m[2] != ""
		seen[pattern] = true
		want, listed := aids[pattern]
		switch {
		case !listed:
			t.Errorf("%s isn't listed here: decide whether it is an aid (locked) or the shelf (open)", pattern)
		case want != locked:
			t.Errorf("%s: locked %v, want %v", pattern, locked, want)
		}
	}
	for pattern := range aids {
		if !seen[pattern] {
			t.Errorf("%s is listed but server.go has no such route", pattern)
		}
	}

	// and the preview, newly locked, answers as the others do
	s := newTestServer(t)
	preview := "/api/studies/wikibooks/preview?moves=" + url.QueryEscape("1. e4 e5")
	if w := do(s, "GET", preview, "", nil); w.Code != http.StatusOK {
		t.Fatalf("preview before the lock: %d %s", w.Code, w.Body)
	}
	lockWith(t, s, eventGame("qf9BRm9Q"))
	if w := do(s, "GET", preview, "", nil); w.Code != http.StatusForbidden {
		t.Errorf("preview while locked: %d %s, want 403", w.Code, w.Body)
	}
}
