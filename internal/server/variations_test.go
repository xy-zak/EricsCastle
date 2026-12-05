package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// addVariation posts a variation and gives the payload back with the status.
func addVariation(t *testing.T, s *Server, id, body string) (int, game) {
	t.Helper()
	w := do(s, "POST", "/api/games/"+id+"/variations", body, jsonHdr)
	var g game
	json.NewDecoder(w.Body).Decode(&g)
	return w.Code, g
}

func TestGameVariations(t *testing.T) {
	s := newTestServer(t)
	_, res := importPGN(t, s, "[White \"A\"]\n[Black \"B\"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 1-0\n")
	id := res.Added[0]

	// A variation leaving from ply 1 (after e4), replacing e5.
	code, g := addVariation(t, s, id, `{"at": 1, "moves": ["c7c5", "g1f3"]}`)
	if code != http.StatusOK {
		t.Fatalf("add: %d", code)
	}
	if len(g.Variations) != 1 {
		t.Fatalf("payload variations = %+v", g.Variations)
	}
	v := g.Variations[0]
	if v.At != 1 || len(v.Plies) != 2 || v.Plies[0].SAN != "c5" || v.Plies[0].UCI != "c7c5" || v.Plies[0].Ply != 2 || v.Plies[1].SAN != "Nf3" || v.Plies[1].Ply != 3 {
		t.Errorf("variation = %+v", v)
	}
	if len(g.Plies) != 5 {
		t.Errorf("the mainline changed: %+v", g.Plies)
	}
	// Saved in the file, with its move numbers, and GET gives the same payload.
	b, err := s.store.ReadGame(id)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), "1. e4 e5 (1... c5 2. Nf3) 2. Nf3 Nc6") {
		t.Errorf("file:\n%s", b)
	}
	var got game
	json.NewDecoder(do(s, "GET", "/api/games/"+id, "", nil).Body).Decode(&got)
	if len(got.Variations) != 1 || got.Variations[0].Plies[1].SAN != "Nf3" {
		t.Errorf("GET variations = %+v", got.Variations)
	}

	// The same one again is a conflict.
	if code, _ := addVariation(t, s, id, `{"at": 1, "moves": ["c7c5", "g1f3"]}`); code != http.StatusConflict {
		t.Errorf("duplicate: %d", code)
	}
	// The mainline's own move isn't a variation; an illegal or empty one is refused.
	for _, c := range []struct {
		body string
		want int
	}{
		{`{"at": 1, "moves": ["e7e5"]}`, http.StatusBadRequest},
		{`{"at": 1, "moves": ["e7e6", "e7e5"]}`, http.StatusBadRequest},
		{`{"at": 1, "moves": []}`, http.StatusBadRequest},
		{`{"at": 9, "moves": ["c7c5"]}`, http.StatusBadRequest},
		{`{"moves": ["c7c5"]}`, http.StatusBadRequest},
		{`{"at": 1}`, http.StatusBadRequest},
	} {
		if code, _ := addVariation(t, s, id, c.body); code != c.want {
			t.Errorf("%s: %d, want %d", c.body, code, c.want)
		}
	}
	if code, _ := addVariation(t, s, "im-000000000000", `{"at": 0, "moves": ["d2d4"]}`); code != http.StatusNotFound {
		t.Errorf("missing game: %d", code)
	}
	// The body must be JSON, and only its fields.
	if w := do(s, "POST", "/api/games/"+id+"/variations", `{"at": 1, "moves": ["c7c5"], "x": 1}`, jsonHdr); w.Code != http.StatusBadRequest {
		t.Errorf("unknown field: %d", w.Code)
	}

	// Remove it: the file is as it was.
	w := do(s, "DELETE", "/api/games/"+id+"/variations/1", "", map[string]string{"Sec-Fetch-Site": "same-origin"})
	var after game
	json.NewDecoder(w.Body).Decode(&after)
	if w.Code != http.StatusOK || len(after.Variations) != 0 || len(after.Plies) != 5 {
		t.Errorf("remove: %d %+v", w.Code, after)
	}
	if b, _ := s.store.ReadGame(id); !strings.Contains(string(b), "1. e4 e5 2. Nf3 Nc6 3. Bb5 1-0") || strings.Contains(string(b), "(") {
		t.Errorf("file after remove:\n%s", b)
	}
	for _, n := range []string{"1", "0", "x"} {
		if w := do(s, "DELETE", "/api/games/"+id+"/variations/"+n, "", map[string]string{"Sec-Fetch-Site": "same-origin"}); w.Code != http.StatusNotFound && w.Code != http.StatusBadRequest {
			t.Errorf("remove %s: %d", n, w.Code)
		}
	}
}
