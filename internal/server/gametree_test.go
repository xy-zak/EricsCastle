package server

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
)

// rawGame is a game payload read as plain JSON, to see which keys it has.
func rawGame(t *testing.T, s *Server, method, route, body string) map[string]json.RawMessage {
	t.Helper()
	w := do(s, method, route, body, jsonHdr)
	if w.Code != http.StatusOK {
		t.Fatalf("%s %s: %d %s", method, route, w.Code, w.Body)
	}
	var m map[string]json.RawMessage
	if err := json.NewDecoder(w.Body).Decode(&m); err != nil {
		t.Fatal(err)
	}
	return m
}

// The game payload carries its tree only when the game has something the move list can't show.
func TestGamePayloadTree(t *testing.T) {
	s := newTestServer(t)
	_, plain := importPGN(t, s, "[White \"A\"]\n[Black \"B\"]\n\n{ Old game. } 1. e4 { [%clk 0:05:00] } e5 { [%clk 0:04:59] } 2. Nf3 Nc6 1-0\n")
	_, noted := importPGN(t, s, "[White \"C\"]\n[Black \"D\"]\n\n1. e4 e5 $1 2. Nf3 { Develops. } (2. Nc3 Nf6 (2... Bc5)) 2... Nc6 1-0\n")
	if len(plain.Added) != 1 || len(noted.Added) != 1 {
		t.Fatalf("imports: %+v %+v", plain, noted)
	}

	// a plain game, even with a game comment and clocks: no tree key at all
	m := rawGame(t, s, "GET", "/api/games/"+plain.Added[0], "")
	if _, has := m["tree"]; has {
		t.Errorf("a plain game has a tree: %s", m["tree"])
	}
	// saved variations alone don't make one either, and the answers of POST and DELETE say the same
	m = rawGame(t, s, "POST", "/api/games/"+plain.Added[0]+"/variations", `{"at": 1, "moves": ["c7c5", "g1f3"]}`)
	if _, has := m["tree"]; has || len(m["variations"]) < 10 {
		t.Errorf("a game with a saved variation: tree %s, variations %s", m["tree"], m["variations"])
	}
	// two that begin with the same move (the tree would merge them into one with a variation inside) are still two
	// saved variations and no tree
	m = rawGame(t, s, "POST", "/api/games/"+plain.Added[0]+"/variations", `{"at": 1, "moves": ["c7c5", "d2d4"]}`)
	if _, has := m["tree"]; has {
		t.Errorf("two saved variations that begin alike: a tree %s", m["tree"])
	}
	var two game
	json.Unmarshal(mustJSON(t, m), &two)
	if len(two.Variations) != 2 {
		t.Errorf("variations = %+v", two.Variations)
	}
	m = rawGame(t, s, "DELETE", "/api/games/"+plain.Added[0]+"/variations/1", "")
	if _, has := m["tree"]; has {
		t.Errorf("after Remove: a tree %s", m["tree"])
	}

	// an annotated one: the tree, in the chapter route's shape
	var g game
	if w := do(s, "GET", "/api/games/"+noted.Added[0], "", nil); w.Code != http.StatusOK || json.NewDecoder(w.Body).Decode(&g) != nil {
		t.Fatalf("GET: %d", w.Code)
	}
	if g.Tree == nil || len(g.Tree.Moves) != 1 {
		t.Fatalf("tree = %+v", g.Tree)
	}
	e4 := g.Tree.Moves[0]
	e5 := e4.Children[0]
	if e4.SAN != "e4" || e5.SAN != "e5" || len(e5.NAGs) != 1 || e5.NAGs[0] != 1 {
		t.Errorf("e4 e5 = %+v %+v", e4, e5)
	}
	nf3 := e5.Children
	if len(nf3) != 2 || nf3[0].Comment != "Develops." || nf3[0].FEN == "" || nf3[0].UCI != "g1f3" {
		t.Fatalf("2. Nf3 and its alternatives = %+v", nf3)
	}
	// the top-level variation's first node says which saved variation it is, the nested one's isn't
	nc3 := nf3[1]
	if nc3.SAN != "Nc3" || nc3.RAV != 1 || len(g.Variations) != 1 || g.Variations[0].N != 1 {
		t.Errorf("Nc3 rav = %d, variations = %+v", nc3.RAV, g.Variations)
	}
	if len(nc3.Children) != 2 || nc3.Children[0].SAN != "Nf6" || nc3.Children[1].SAN != "Bc5" || nc3.Children[1].RAV != 0 {
		t.Errorf("Nc3's own line and the variation inside it: %+v", nc3.Children)
	}
	// the mainline in the tree is the payload's mainline
	n, sans := g.Tree.Moves[0], []string{}
	for n != nil {
		sans = append(sans, n.SAN)
		if len(n.Children) == 0 {
			break
		}
		n = n.Children[0]
	}
	if strings.Join(sans, " ") != "e4 e5 Nf3 Nc6" || len(g.Plies) != 4 {
		t.Errorf("tree mainline %v, plies %d", sans, len(g.Plies))
	}

	// saving a variation into it adds a top-level node, removing one takes it out; the tree stays while the
	// annotations do
	code, g2 := addVariation(t, s, noted.Added[0], `{"at": 1, "moves": ["c7c5", "g1f3"]}`)
	if code != http.StatusOK || g2.Tree == nil {
		t.Fatalf("add: %d, tree %+v", code, g2.Tree)
	}
	c5 := g2.Tree.Moves[0].Children
	if len(c5) != 2 || c5[1].SAN != "c5" || c5[1].RAV == 0 || c5[1].RAV != g2.Variations[0].N || g2.Variations[0].Plies[0].SAN != "c5" {
		t.Errorf("e4's alternatives after saving c5: %+v (variations %+v)", c5, g2.Variations)
	}
	w := do(s, "DELETE", "/api/games/"+noted.Added[0]+"/variations/"+strconv.Itoa(c5[1].RAV), "", nil)
	var g3 game
	json.NewDecoder(w.Body).Decode(&g3)
	if w.Code != http.StatusOK || g3.Tree == nil || len(g3.Tree.Moves[0].Children) != 1 {
		t.Errorf("remove: %d, %+v", w.Code, g3.Tree)
	}
	// and when the only annotations were in the variation removed, the tree is gone with them
	_, only := importPGN(t, s, "[White \"E\"]\n[Black \"F\"]\n\n1. e4 e5 (1... c5 { Sicilian. } 2. Nf3) 2. Nf3 1-0\n")
	var g4 game
	json.NewDecoder(do(s, "GET", "/api/games/"+only.Added[0], "", nil).Body).Decode(&g4)
	if g4.Tree == nil || g4.Tree.Moves[0].Children[0].Children == nil {
		t.Fatalf("a comment inside a variation: tree %+v", g4.Tree)
	}
	m = rawGame(t, s, "DELETE", "/api/games/"+only.Added[0]+"/variations/1", "")
	if _, has := m["tree"]; has {
		t.Errorf("the variation with the only comment removed: tree %s", m["tree"])
	}

	// a game synced from Lichess keeps the move list, whatever Lichess's analysis wrote into it
	_, synced := importPGN(t, s, "[White \"G\"]\n[Black \"H\"]\n[EricsCastleSource \"lichess:Z_SL\"]\n\n1. e4 e5 2. Nf3?! { Inaccuracy. d4 was best. } (2. d4 exd4) 2... Nc6 1-0\n")
	if len(synced.Added) != 1 {
		t.Fatalf("synced import: %+v", synced)
	}
	m = rawGame(t, s, "GET", "/api/games/"+synced.Added[0], "")
	if _, has := m["tree"]; has || string(m["source"]) != `"lichess"` {
		t.Errorf("a synced Lichess game: source %s, tree %s", m["source"], m["tree"])
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// The game payload's tree leaves out each node's key (nothing in Analyse reads it); the chapter route's tree, the
// same nodes, has it, for the notes filed under it.
func TestGamePayloadTreeHasNoKeys(t *testing.T) {
	s := newTestServer(t)
	text := "[White \"C\"]\n[Black \"D\"]\n\n1. e4 e5 $1 2. Nf3 { Develops. } (2. Nc3 Nf6 (2... Bc5)) 2... Nc6 1-0\n"
	_, imp := importPGN(t, s, text)
	if len(imp.Added) != 1 {
		t.Fatalf("import: %+v", imp)
	}
	tree := rawGame(t, s, "GET", "/api/games/"+imp.Added[0], "")["tree"]
	if len(tree) == 0 || strings.Contains(string(tree), `"key"`) {
		t.Fatalf("the game's tree has a key (or no tree): %s", tree)
	}
	for _, want := range []string{`"san":"Nc3"`, `"uci":"g1f3"`, `"fen":"`, `"n":2`, `"comment":"Develops."`, `"rav":1`, `"black":true`, `"nags":[1]`} {
		if !strings.Contains(string(tree), want) {
			t.Errorf("the game's tree lost %s: %s", want, tree)
		}
	}
	// the same text as a study chapter: every node has its key
	body, _ := json.Marshal(map[string]string{"pgn": text})
	w := do(s, "POST", "/api/studies/import", string(body), jsonHdr)
	var st struct{ Study struct{ ID string } }
	if w.Code != http.StatusOK || json.NewDecoder(w.Body).Decode(&st) != nil {
		t.Fatalf("study import: %d %s", w.Code, w.Body)
	}
	c := decode[noteChapter](t, do(s, "GET", "/api/studies/"+st.Study.ID+"/chapters/1", "", nil).Body)
	var keys func(ns []noteNode) (n, empty int)
	keys = func(ns []noteNode) (n, empty int) {
		for _, x := range ns {
			n++
			if x.Key == "" {
				empty++
			}
			a, b := keys(x.Children)
			n, empty = n+a, empty+b
		}
		return n, empty
	}
	if n, empty := keys(c.Moves); n != 7 || empty != 0 {
		t.Errorf("the chapter's nodes: %d, %d without a key", n, empty)
	}
}
