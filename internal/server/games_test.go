package server

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func fixture(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "pgn", "testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func importPGN(t *testing.T, s *Server, text string) (int, importResult) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"pgn": text})
	w := do(s, "POST", "/api/games/import", string(body), jsonHdr)
	var res importResult
	json.NewDecoder(w.Body).Decode(&res)
	return w.Code, res
}

func TestImportListAndDuplicates(t *testing.T) {
	s := newTestServer(t)
	code, res := importPGN(t, s, fixture(t, "lichess.pgn")+"\n\n"+fixture(t, "malformed.pgn"))
	if code != http.StatusOK {
		t.Fatalf("status %d", code)
	}
	if len(res.Added) != 5 || len(res.Duplicates) != 0 || len(res.Errors) != 1 {
		t.Fatalf("result = %+v", res)
	}
	if res.Added[0] != "li-abcdEFGH" || !strings.HasPrefix(res.Added[3], "im-") {
		t.Errorf("ids = %v", res.Added)
	}
	if e := res.Errors[0]; e.Game != 5 || e.Line != 70 || !strings.Contains(e.Message, "Qxh7") {
		t.Errorf("error = %+v (game 2 of the second file is game 5, its line 14 is line 70)", e)
	}

	// The same games again are all duplicates, with their ids.
	_, again := importPGN(t, s, fixture(t, "lichess.pgn"))
	if len(again.Added) != 0 || len(again.Duplicates) != 3 || again.Duplicates[1] != "li-QwErTy12" {
		t.Errorf("second import = %+v", again)
	}

	var page struct {
		Rows   []map[string]any            `json:"rows"`
		Total  int                         `json:"total"`
		Facets map[string][]map[string]any `json:"facets"`
	}
	w := do(s, "GET", "/api/library?player=ericthered&sort=date", "", nil)
	json.NewDecoder(w.Body).Decode(&page)
	if w.Code != http.StatusOK || page.Total != 3 || page.Rows[0]["id"] != "li-zzzzYYYY" {
		t.Fatalf("library: %d %+v", w.Code, page)
	}
	for _, field := range []string{"id", "date", "white", "black", "whiteElo", "blackElo", "result", "speed", "timeControl", "eco", "opening", "source", "plies", "termination", "event", "site", "analysed", "accuracy"} {
		if _, ok := page.Rows[0][field]; !ok {
			t.Errorf("row lacks %s", field)
		}
	}
	if len(page.Facets["speed"]) == 0 {
		t.Error("no speed facet")
	}
	if w := do(s, "GET", "/api/library?sort=elo", "", nil); w.Code != http.StatusBadRequest {
		t.Errorf("bad sort: %d", w.Code)
	}
}

func TestImportErrors(t *testing.T) {
	s := newTestServer(t)
	cases := []struct {
		body, ctype string
		want        int
	}{
		{`{"pgn": "   "}`, "application/json", http.StatusBadRequest},
		{`{"pgn": "1. e4 *", "extra": 1}`, "application/json", http.StatusBadRequest},
		{`{"pgn": "1. e4 *"}`, "text/plain", http.StatusUnsupportedMediaType},
	}
	for _, c := range cases {
		w := do(s, "POST", "/api/games/import", c.body, map[string]string{"Content-Type": c.ctype, "Sec-Fetch-Site": "same-origin"})
		if w.Code != c.want {
			t.Errorf("%s: %d, want %d", c.body, w.Code, c.want)
		}
	}
	// Every game broken: 200 with the errors, nothing added.
	code, res := importPGN(t, s, "1. e4 e5 2. Ke3 *")
	if code != http.StatusOK || len(res.Added) != 0 || len(res.Errors) != 1 {
		t.Errorf("broken game: %d %+v", code, res)
	}
	// A stray result isn't a game: nothing is added as an empty game.
	code, res = importPGN(t, s, "1-0\n1-0\n")
	if code != http.StatusBadRequest || len(res.Added) != 0 || len(res.Duplicates) != 0 || len(res.Errors) != 0 {
		t.Errorf("stray result: %d %+v", code, res)
	}
}

func TestImportBodyLimit(t *testing.T) {
	s := newTestServer(t)
	// Over 1 MiB is fine for this route…
	big := "[White \"A\"]\n\n1. e4 {" + strings.Repeat("long comment ", (2<<20)/13) + "} e5 *\n"
	if code, res := importPGN(t, s, big); code != http.StatusOK || len(res.Added) != 1 {
		t.Errorf("2 MiB import: %d %+v", code, res)
	}
	// …but not over 32 MiB.
	huge := `{"pgn": "` + strings.Repeat("x", maxImport) + `"}`
	w := do(s, "POST", "/api/games/import", huge, jsonHdr)
	if w.Code != http.StatusRequestEntityTooLarge || !strings.Contains(w.Body.String(), "32 MiB") {
		t.Errorf("33 MiB import: %d %s", w.Code, w.Body)
	}
	// Other routes keep the 1 MiB limit.
	w = do(s, "PUT", "/api/play/current", `{"white": "`+strings.Repeat("x", 2<<20)+`"}`, jsonHdr)
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("2 MiB play state: %d", w.Code)
	}
}

func TestGetGame(t *testing.T) {
	s := newTestServer(t)
	importPGN(t, s, fixture(t, "lichess.pgn")+fixture(t, "rav.pgn"))
	w := do(s, "GET", "/api/games/li-abcdEFGH", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d %s", w.Code, w.Body)
	}
	var g game
	json.NewDecoder(w.Body).Decode(&g)
	if g.ID != "li-abcdEFGH" || g.Result != "1-0" || g.Source != "import" || len(g.Plies) != 25 || g.Row.Plies != 25 {
		t.Fatalf("game = %+v", g)
	}
	if g.Headers["White"] != "ericthered" || g.Tags[0] != [2]string{"Event", "Rated Blitz game"} || len(g.Tags) != 18 {
		t.Errorf("headers %v tags %v", g.Headers, g.Tags)
	}
	if !strings.HasPrefix(g.Start, "rnbqkbnr/pppppppp/") {
		t.Errorf("start = %s", g.Start)
	}
	p := g.Plies[0]
	if p.Ply != 1 || p.SAN != "e4" || p.UCI != "e2e4" || *p.Clock != 180000 || *p.Eval != "0.18" || !p.Book || p.Opening.ECO != "B00" {
		t.Errorf("ply 1 = %+v", p)
	}
	// Book until the game leaves the openings list, then never again.
	left := -1
	for i, p := range g.Plies {
		if !p.Book && left < 0 {
			left = i
		}
		if p.Book && left >= 0 {
			t.Errorf("ply %d is book after leaving book at ply %d", i+1, left+1)
		}
	}
	if left < 10 || g.Plies[left-1].Opening.ECO != "C57" {
		t.Errorf("left book at ply %d with opening %+v", left+1, g.Plies[max(left-1, 0)].Opening)
	}
	if g.Opening == nil || !strings.Contains(g.Opening.Name, "Fried Liver") {
		t.Errorf("game opening = %+v", g.Opening)
	}
	if g.Plies[24].Eval != nil {
		t.Error("a ply without an eval command should have eval null")
	}

	// The raw JSON uses the contract's names.
	raw := do(s, "GET", "/api/games/li-abcdEFGH", "", nil).Body.String()
	for _, field := range []string{`"headers"`, `"tags"`, `"start"`, `"plies"`, `"ply":1`, `"san"`, `"uci"`, `"fen"`, `"clock"`, `"comment"`, `"eval"`, `"book"`, `"opening"`, `"row"`} {
		if !strings.Contains(raw, field) {
			t.Errorf("payload lacks %s", field)
		}
	}
}

func TestGameIDsAreChecked(t *testing.T) {
	s := newTestServer(t)
	for _, path := range []string{"/api/games/..%2Fconfig", "/api/games/..%2F..%2Fetc%2Fpasswd", "/api/games/a.pgn", "/api/games/con"} {
		for _, method := range []string{"GET", "DELETE"} {
			w := do(s, method, path, "", map[string]string{"Sec-Fetch-Site": "same-origin"})
			if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "isn't a valid game id") {
				t.Errorf("%s %s: %d %s", method, path, w.Code, w.Body)
			}
		}
	}
	// The mux cleans a literal "..", so this never reaches the handler.
	if w := do(s, "GET", "/api/games/../settings", "", nil); w.Code == http.StatusOK && strings.Contains(w.Body.String(), "theme") {
		t.Error("a path with .. reached another route")
	}
	if w := do(s, "GET", "/api/games/im-000000000000", "", nil); w.Code != http.StatusNotFound {
		t.Errorf("missing game: %d", w.Code)
	}
}

func TestDeleteGame(t *testing.T) {
	s := newTestServer(t)
	importPGN(t, s, fixture(t, "lichess.pgn"))
	w := do(s, "DELETE", "/api/games/li-QwErTy12", "", map[string]string{"Sec-Fetch-Site": "same-origin"})
	if w.Code != http.StatusOK {
		t.Fatalf("delete: %d %s", w.Code, w.Body)
	}
	var ans struct {
		Trash string `json:"trash"`
	}
	json.NewDecoder(w.Body).Decode(&ans)
	if ans.Trash == "" {
		t.Fatalf("delete answered no trash key: %s", w.Body)
	}
	if w := do(s, "GET", "/api/games/li-QwErTy12", "", nil); w.Code != http.StatusNotFound {
		t.Errorf("after delete: %d", w.Code)
	}
	if _, ok := s.index.Get("li-QwErTy12"); ok {
		t.Error("deleted game still in the library")
	}
	trash, _ := filepath.Glob(filepath.Join(s.store.Root(), "trash", ans.Trash, "li-QwErTy12.pgn"))
	if len(trash) != 1 {
		t.Errorf("trash = %v", trash)
	}
	if w := do(s, "DELETE", "/api/games/li-QwErTy12", "", map[string]string{"Sec-Fetch-Site": "same-origin"}); w.Code != http.StatusNotFound {
		t.Errorf("second delete: %d", w.Code)
	}
}

func TestOpenings(t *testing.T) {
	s := newTestServer(t)
	get := func(fen string) (int, map[string]any) {
		w := do(s, "GET", "/api/openings?fen="+strings.ReplaceAll(fen, " ", "%20"), "", nil)
		var out map[string]any
		json.NewDecoder(w.Body).Decode(&out)
		return w.Code, out
	}
	code, o := get("rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2")
	if code != http.StatusOK || o["eco"] != "B20" || o["name"] != "Sicilian Defense" || o["book"] != true {
		t.Errorf("sicilian: %d %v", code, o)
	}
	_, o = get("rnbqkbnr/ppp1pppp/8/3p4/8/7N/PPPPPPPP/RNBQKB1R w KQkq - 0 2") // 1. Nh3 d5: book, no name
	if o["book"] != true || o["name"] != "" {
		t.Errorf("unnamed book position: %v", o)
	}
	_, o = get("4k3/8/8/8/8/8/8/4K3 w - - 0 1")
	if len(o) != 1 || o["book"] != false {
		t.Errorf("not book: %v", o)
	}
	if code, _ := get("nonsense"); code != http.StatusBadRequest {
		t.Errorf("bad fen: %d", code)
	}
	if code, _ := get(""); code != http.StatusBadRequest {
		t.Errorf("no fen: %d", code)
	}
}
