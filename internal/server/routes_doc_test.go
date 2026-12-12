package server

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// TestRoutesDocumented holds docs/ARCHITECTURE-DETAILED.md's API table to the mux: every route routes() registers is a row
// there, so a client author can find it. The table writes a route loosely (a query string, the annotated PGN's
// suffix, /static/…) and the mux exactly, so both sides are normalised to "METHOD /path" before they are compared.
func TestRoutesDocumented(t *testing.T) {
	src, err := os.ReadFile("server.go")
	if err != nil {
		t.Fatal(err)
	}
	registered := map[string]bool{}
	// m.HandleFunc("GET /api/info", …) and m.Handle("GET /static/", …)
	route := regexp.MustCompile(`m\.Handle(?:Func)?\("([A-Z]+) ([^"]+)"`)
	for _, m := range route.FindAllStringSubmatch(string(src), -1) {
		registered[routeKey(m[1], m[2])] = true
	}
	if len(registered) == 0 {
		t.Fatal("no routes found in server.go")
	}

	doc, err := os.ReadFile("../../docs/ARCHITECTURE-DETAILED.md")
	if err != nil {
		t.Fatal(err)
	}
	documented := map[string]bool{}
	row := regexp.MustCompile("(?m)^\\| (GET|POST|PUT|PATCH|DELETE) \\| `([^`]+)`")
	for _, m := range row.FindAllStringSubmatch(string(doc), -1) {
		documented[routeKey(m[1], m[2])] = true
	}

	for r := range registered {
		if !documented[r] {
			t.Errorf("route not in docs/ARCHITECTURE-DETAILED.md's API table: %s", r)
		}
	}
}

// routeKey is "METHOD /path", with the table's loose spellings made exact: a query string or a [suffix] cut, the
// index's /{$} written /, and a trailing … dropped (/static/… is /static/).
func routeKey(method, path string) string {
	if i := strings.IndexAny(path, "?["); i >= 0 {
		path = path[:i]
	}
	path = strings.TrimSuffix(path, "/{$}")
	if path == "" {
		path = "/"
	}
	path = strings.TrimSuffix(path, "…")
	return method + " " + path
}
