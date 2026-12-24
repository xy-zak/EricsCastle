package web

import (
	"io/fs"
	"regexp"
	"strings"
	"testing"

	"ericscastle/internal/openings"
	"ericscastle/internal/pgn"
)

// The title page's openings (views/homegames.js): every line is legal, and the opening named with it is the one the
// app's openings list gives the line, so the info card names it as Analyse would. Each game has its words to
// translate (where, note) in the source catalog; TestCatalogs checks the other languages have them too.

var homeGameRe = regexp.MustCompile(`\{ id: "([a-z]+)", white: "[^"]+", black: "[^"]+", year: (\d{4}), result: "(1-0|0-1|1/2-1/2)", eco: "([A-E]\d\d)", opening: "([^"]+)",\s*moves: "([^"]+)" \}`)

func TestHomeGames(t *testing.T) {
	b, err := fs.ReadFile(FS, "views/homegames.js")
	if err != nil {
		t.Fatal(err)
	}
	all := homeGameRe.FindAllStringSubmatch(string(b), -1)
	if n := strings.Count(string(b), "{ id: "); len(all) != n || n < 10 {
		t.Fatalf("%d games read of %d in views/homegames.js: each must be one record as the others are", len(all), n)
	}
	en := map[string]string{}
	for _, c := range readCatalogs(t, Source) {
		for k, v := range c {
			en[k] = v
		}
	}
	seen := map[string]bool{}
	for _, g := range all {
		id, eco, name, moves := g[1], g[4], g[5], strings.Fields(g[6])
		if seen[id] {
			t.Errorf("%s: two games have this id", id)
		}
		seen[id] = true
		pos, _ := pgn.Position("")
		for i, san := range moves {
			m, err := pgn.DecodeSAN(pos, san)
			if err != nil {
				t.Errorf("%s: move %d (%s) can't be played: %v", id, i+1, san, err)
				break
			}
			pos = pos.Update(m)
		}
		if o, ok := openings.ForMoves("", moves); !ok || o.ECO != eco || o.Name != name {
			t.Errorf("%s: the openings list names it %s %q, not %s %q", id, o.ECO, o.Name, eco, name)
		}
		for _, k := range []string{"where", "note"} {
			if en["app.home.game."+id+"."+k] == "" {
				t.Errorf("%s: no words for app.home.game.%s.%s", id, id, k)
			}
		}
	}
}
