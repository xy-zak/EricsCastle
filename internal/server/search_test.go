package server

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"ericscastle/internal/store"
)

// readMsg waits for a message of type typ (any, for "") that ok accepts (any, for nil).
func readMsg(t *testing.T, c *websocket.Conn, typ string, ok func(map[string]any) bool) map[string]any {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		var m map[string]any
		if err := wsjson.Read(ctx, c, &m); err != nil {
			t.Fatalf("waiting for %s: %v", typ, err)
		}
		if (typ == "" || m["t"] == typ) && (ok == nil || ok(m)) {
			return m
		}
	}
}

func searchDone(m map[string]any) bool { return m["state"] == "done" }

func TestPlayerAuto(t *testing.T) {
	s := newTestServer(t)
	withLichess(s, &fakeLichess{games: fakeGames(2)})
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	w := do(s, "POST", "/api/players", `{"site":"lichess","name":"z_sl"}`, jsonHdr)
	if p := decode[map[string]any](t, w.Body); w.Code != http.StatusCreated || p["auto"] != true {
		t.Fatalf("added: %d %s", w.Code, w.Body)
	}
	readSync(t, c, "done")
	w = do(s, "PATCH", "/api/players/lichess/Z_SL", `{"auto":false}`, jsonHdr)
	if p := decode[map[string]any](t, w.Body); w.Code != http.StatusOK || p["auto"] != false || p["name"] != "Z_sl" || p["sync"] == nil {
		t.Fatalf("patch: %d %s", w.Code, w.Body)
	}
	if p, _ := s.store.Player(store.Lichess, "z_sl"); p.Auto {
		t.Error("auto still on")
	}
	if w := do(s, "PATCH", "/api/players/lichess/z_sl", `{}`, jsonHdr); w.Code != http.StatusBadRequest || errorOf(t, w.Body) != `Expected {"auto": true}` {
		t.Errorf("no auto: %d %s", w.Code, w.Body)
	}
	if w := do(s, "PATCH", "/api/players/lichess/nobody", `{"auto":true}`, jsonHdr); w.Code != http.StatusNotFound {
		t.Errorf("nobody: %d %s", w.Code, w.Body)
	}
	// added with auto off
	s.store.RemovePlayer(store.Lichess, "z_sl")
	w = do(s, "POST", "/api/players", `{"site":"lichess","name":"z_sl","auto":false}`, jsonHdr)
	if p := decode[map[string]any](t, w.Body); w.Code != http.StatusCreated || p["auto"] != false {
		t.Fatalf("added, auto off: %d %s", w.Code, w.Body)
	}
	readSync(t, c, "done")
}

// At start, the players with auto on are synced, in the list's order; the others aren't.
func TestStartAutoSync(t *testing.T) {
	s := newTestServer(t)
	f := withLichess(s, &fakeLichess{games: fakeGames(2)})
	s.store.AddPlayer(store.Player{Site: store.ChessCom, Name: "eric"})
	s.store.AddPlayer(store.Player{Site: store.Lichess, Name: "Z_sl", Auto: true})
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	if err := s.StartAutoSync(); err != nil {
		t.Fatal(err)
	}
	if m := readSync(t, c, "done"); m["name"] != "Z_sl" || m["added"] != 2.0 {
		t.Errorf("synced: %v", m)
	}
	if _, ok := s.sync.State(store.ChessCom, "eric"); ok {
		t.Error("a player with auto off was synced")
	}
	if len(f.opts) != 1 {
		t.Errorf("streams: %v", f.opts)
	}
}

func TestOpeningsSuggestRoute(t *testing.T) {
	s := newTestServer(t)
	type body struct {
		Openings []struct {
			ECO, Name string
			Family    bool
			PGN       string `json:"pgn"`
		}
	}
	w := do(s, "GET", "/api/openings/suggest?q=sicil&limit=2", "", nil)
	got := decode[body](t, w.Body)
	if w.Code != http.StatusOK || len(got.Openings) != 2 || got.Openings[0].Name != "Sicilian Defense" || !got.Openings[0].Family || got.Openings[0].ECO != "B20" {
		t.Fatalf("sicil: %d %s", w.Code, w.Body)
	}
	// each name carries its moves (the shelf's Wikibooks dialog fills its Moves field from them); one with none leaves it out
	if got.Openings[0].PGN != "1. e4 c5" || !strings.Contains(w.Body.String(), `"pgn":"1. e4 c5"`) {
		t.Errorf("pgn: %s", w.Body)
	}
	if w := do(s, "GET", "/api/openings/suggest?q=colle+system&limit=1", "", nil); strings.Contains(w.Body.String(), `"pgn"`) {
		t.Errorf("a family whose variations share no first move has no pgn: %s", w.Body)
	}
	if got := decode[body](t, do(s, "GET", "/api/openings/suggest?q=defense&limit=1000", "", nil).Body); len(got.Openings) != 100 {
		t.Errorf("limit 1000: %d", len(got.Openings))
	}
	if got := decode[body](t, do(s, "GET", "/api/openings/suggest?q=e", "", nil).Body); len(got.Openings) != 20 {
		t.Errorf("default limit: %d", len(got.Openings))
	}
	if w := do(s, "GET", "/api/openings/suggest?q=zzzz", "", nil); strings.TrimSpace(w.Body.String()) != `{"openings":[]}` {
		t.Errorf("none: %s", w.Body)
	}
}

type searchBody struct {
	Search  map[string]any   `json:"search"`
	Results []map[string]any `json:"results"`
}

func resultIDs(rs []map[string]any) []string {
	var out []string
	for _, r := range rs {
		out = append(out, r["id"].(string))
	}
	return out
}

func TestSearchRoutes(t *testing.T) {
	s := newTestServer(t)
	f := withLichess(s, &fakeLichess{games: fakeGames(3)})
	if got := decode[searchBody](t, do(s, "GET", "/api/search", "", nil).Body); got.Search != nil || got.Results == nil || len(got.Results) != 0 {
		t.Fatalf("before any: %+v", got)
	}
	for body, want := range map[string]string{
		`{"site":"lichess"}`: "Give the player's name on Lichess: letters, digits, _ and - only.",
		`{"site":"lichess","user":"x","rating":{"min":5,"max":1}}`: "A rating range goes from the lower rating to the higher one, each 0 or more.",
		`{"site":"lichess","user":"x","fen":"nonsense"}`:           "",
		`{"site":"lichess","user":"x","wat":1}`:                    `Expected {"site": "lichess", "user": "DrNykterstein"}`,
	} {
		w := do(s, "POST", "/api/search", body, jsonHdr)
		if w.Code != http.StatusBadRequest || want != "" && errorOf(t, w.Body) != want {
			t.Errorf("%s: %d %s", body, w.Code, w.Body)
		}
	}

	c, _ := dialWS(t, s)
	read(t, c, "hello")
	w := do(s, "POST", "/api/search", `{"site":"lichess","user":"z_sl","speeds":["blitz"],"rated":"rated"}`, jsonHdr)
	st := decode[map[string]any](t, w.Body)
	if w.Code != http.StatusAccepted || st["id"] != 1.0 || st["state"] != "running" || st["params"].(map[string]any)["user"] != "z_sl" {
		t.Fatalf("start: %d %s", w.Code, w.Body)
	}
	done := readMsg(t, c, "search", searchDone)
	// fakeGames have no time control (untimed) and say nothing of rated: none is blitz
	if done["matched"] != 0.0 || done["scanned"] != 3.0 || done["finished"] == nil {
		t.Errorf("blitz: %v", done)
	}
	if o := f.opts[len(f.opts)-1]; !o.Desc || o.Rated == nil || !slices.Equal(o.Perfs, []string{"blitz"}) {
		t.Errorf("asked for %+v", o)
	}

	s.store.AddGame("li-game0002", []byte(f.games[2].PGN))
	do(s, "POST", "/api/search", `{"site":"lichess","user":"z_sl"}`, jsonHdr)
	if done = readMsg(t, c, "search", searchDone); done["id"] != 2.0 || done["matched"] != 3.0 {
		t.Fatalf("all: %v", done)
	}
	got := decode[searchBody](t, do(s, "GET", "/api/search", "", nil).Body)
	if got.Search["id"] != 2.0 || got.Search["state"] != "done" || !slices.Equal(resultIDs(got.Results), []string{"li-game0002", "li-game0001", "li-game0000"}) ||
		got.Results[0]["inLibrary"] != true || got.Results[1]["inLibrary"] != false || got.Results[1]["white"] != "Z_sl" {
		t.Fatalf("results: %+v", got)
	}
	if got := decode[searchBody](t, do(s, "GET", "/api/search?offset=2", "", nil).Body); !slices.Equal(resultIDs(got.Results), []string{"li-game0000"}) {
		t.Errorf("offset 2: %+v", got.Results)
	}
	// your games say so, as the library's rows do: mine, and your side
	if w := do(s, "PATCH", "/api/settings", `{"names":["Z_sl"]}`, jsonHdr); w.Code != http.StatusOK {
		t.Fatalf("names: %d %s", w.Code, w.Body)
	}
	got = decode[searchBody](t, do(s, "GET", "/api/search", "", nil).Body)
	for _, r := range got.Results {
		if r["mine"] != true || r["you"] != "white" {
			t.Errorf("your game %v not marked: mine %v, you %v", r["id"], r["mine"], r["you"])
		}
	}
	if w := do(s, "GET", "/api/search?offset=-1", "", nil); w.Code != http.StatusBadRequest {
		t.Errorf("offset -1: %d", w.Code)
	}

	// a result as a game, the same JSON as a library game's
	w = do(s, "GET", "/api/search/games/li-game0001", "", nil)
	found := decode[map[string]any](t, w.Body)
	if w.Code != http.StatusOK || found["id"] != "li-game0001" || len(found["plies"].([]any)) != 2 {
		t.Fatalf("search game: %d %s", w.Code, w.Body)
	}
	if w := do(s, "GET", "/api/search/games/li-nothere", "", nil); w.Code != http.StatusNotFound || errorOf(t, w.Body) != "That game isn't among the search's results." {
		t.Errorf("not a result: %d %s", w.Code, w.Body)
	}

	// add: one new, one there already, one not a result
	if w := do(s, "POST", "/api/search/add", `{"ids":[]}`, jsonHdr); w.Code != http.StatusBadRequest {
		t.Errorf("no ids: %d", w.Code)
	}
	w = do(s, "POST", "/api/search/add", `{"ids":["li-game0001","li-game0002","li-bogus123"]}`, jsonHdr)
	if added := decode[map[string]int](t, w.Body); w.Code != http.StatusOK || added["added"] != 1 || added["seen"] != 1 {
		t.Fatalf("add: %d %s", w.Code, w.Body)
	}
	if b, err := s.store.ReadGame("li-game0001"); err != nil || string(b) != f.games[1].PGN {
		t.Errorf("saved: %q %v", b, err)
	}
	if _, ok := s.index.Get("li-game0001"); !ok {
		t.Error("not in the index")
	}
	got = decode[searchBody](t, do(s, "GET", "/api/search", "", nil).Body)
	if got.Results[1]["inLibrary"] != true || got.Results[2]["inLibrary"] != false {
		t.Errorf("in library: %+v", got.Results)
	}
	lib := decode[map[string]any](t, do(s, "GET", "/api/games/li-game0001", "", nil).Body)
	if !slices.Equal(slices.Sorted(maps.Keys(lib)), slices.Sorted(maps.Keys(found))) {
		t.Errorf("keys: %v, library %v", slices.Sorted(maps.Keys(found)), slices.Sorted(maps.Keys(lib)))
	}

	if w := do(s, "DELETE", "/api/search", "", jsonHdr); w.Code != http.StatusNoContent {
		t.Errorf("stop: %d", w.Code)
	}
	if got := decode[searchBody](t, do(s, "GET", "/api/search", "", nil).Body); got.Search["state"] != "done" || len(got.Results) != 3 {
		t.Errorf("stopped after it ended: %+v", got.Search)
	}
}

// A search of Lichess pauses the Lichess sync running; it resumes when the search ends.
func TestSearchPausesSync(t *testing.T) {
	s := newTestServer(t)
	f := withLichess(s, &fakeLichess{games: fakeGames(5), block: make(chan struct{}), wait: make(chan struct{})})
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	do(s, "POST", "/api/players", `{"site":"lichess","name":"Z_sl"}`, jsonHdr)
	<-f.block
	do(s, "POST", "/api/search", `{"site":"lichess","user":"someone"}`, jsonHdr)
	// the sync's paused state (throttled per player) and the search's "paused Z_sl" may come in either order
	var paused map[string]any
	for searchSaid := false; paused == nil || !searchSaid; {
		m := readMsg(t, c, "", func(m map[string]any) bool {
			return m["t"] == "sync" && m["paused"] == true || m["t"] == "search" && m["paused"] == "Z_sl"
		})
		if m["t"] == "sync" {
			paused = m
		} else {
			searchSaid = true
		}
	}
	if paused["state"] != "queued" || paused["added"] != 1.0 {
		t.Errorf("paused: %v", paused)
	}
	got := decode[playersBody](t, do(s, "GET", "/api/players", "", nil).Body)
	if sy := got.Players[0]["sync"].(map[string]any); sy["state"] != "queued" || sy["paused"] != true {
		t.Errorf("player's sync: %v", sy)
	}
	close(f.wait)
	done := readMsg(t, c, "search", searchDone)
	if done["paused"] != "Z_sl" || done["matched"] != 5.0 {
		t.Errorf("search: %v", done)
	}
	if m := readSync(t, c, "done"); m["added"] != 5.0 || m["paused"] != nil {
		t.Errorf("resumed: %v", m)
	}
}

// syncedGame is a game synced for Lichess's Z_sl, as the sync saves it.
func syncedGame(id string) string {
	return "[Event \"Rated blitz game\"]\n[Site \"https://lichess.org/" + id + "\"]\n[White \"Z_sl\"]\n[Black \"x\"]\n[Result \"1-0\"]\n" +
		"[EricsCastleRated \"true\"]\n[EricsCastleSource \"lichess:z_sl\"]\n\n1. e4 e5 1-0\n"
}

func TestFavouritesAndDelete(t *testing.T) {
	s := newTestServer(t)
	_, res := importPGN(t, s, fixture(t, "lichess.pgn"))
	if len(res.Added) < 2 {
		t.Fatalf("imported %v", res)
	}
	a, b := res.Added[0], res.Added[1]
	s.store.AddGame("li-synced01", []byte(syncedGame("synced01")))
	s.index.Refresh("li-synced01")
	s.store.AddPlayer(store.Player{Site: store.Lichess, Name: "Z_sl"})
	s.index.LoadMeta()

	fav := func(body string) (int, map[string]int) {
		w := do(s, "POST", "/api/games/favourite", body, jsonHdr)
		var got map[string]int
		json.Unmarshal(w.Body.Bytes(), &got)
		return w.Code, got
	}
	if code, got := fav(`{"ids":["` + a + `","li-synced01","li-nothere","li-synced01"],"favourite":true}`); code != http.StatusOK || got["changed"] != 2 {
		t.Fatalf("favourite: %d %v", code, got)
	}
	if code, got := fav(`{"ids":["` + a + `"],"favourite":true}`); code != http.StatusOK || got["changed"] != 0 {
		t.Errorf("again: %d %v", code, got)
	}
	for _, body := range []string{`{"ids":["` + a + `"]}`, `{"ids":[],"favourite":true}`, `{"favourite":true}`} {
		if code, _ := fav(body); code != http.StatusBadRequest {
			t.Errorf("%s: %d", body, code)
		}
	}
	page := decode[map[string]any](t, do(s, "GET", "/api/library?favourite=yes", "", nil).Body)
	if page["total"] != 2.0 || page["rows"].([]any)[0].(map[string]any)["favourite"] != true {
		t.Errorf("favourites: %v", page)
	}
	type idsBody struct {
		IDs    []string `json:"ids"`
		Synced int      `json:"synced"`
	}
	ids := decode[idsBody](t, do(s, "GET", "/api/library/ids?favourite=yes&sort=date", "", nil).Body)
	if len(ids.IDs) != 2 || ids.Synced != 1 || !slices.Contains(ids.IDs, a) {
		t.Errorf("ids: %+v", ids)
	}
	if all := decode[idsBody](t, do(s, "GET", "/api/library/ids", "", nil).Body); len(all.IDs) != len(res.Added)+1 || all.Synced != 1 {
		t.Errorf("all ids: %+v", all)
	}
	if w := do(s, "GET", "/api/library/ids?favourite=maybe", "", nil); w.Code != http.StatusBadRequest {
		t.Errorf("favourite=maybe: %d", w.Code)
	}
	g := decode[map[string]any](t, do(s, "GET", "/api/games/li-synced01", "", nil).Body)
	if row := g["row"].(map[string]any); row["synced"] != true || row["favourite"] != true || row["account"] != "lichess:z_sl" {
		t.Errorf("row: %v", row)
	}

	// a game of an account in Live sync can't be deleted
	w := do(s, "DELETE", "/api/games/li-synced01", "", jsonHdr)
	if w.Code != http.StatusConflict || errorOf(t, w.Body) != "Z_sl's games are synced from Lichess: remove Z_sl from Live sync on the Explorer tab first, then their games can be deleted." {
		t.Fatalf("delete synced: %d %s", w.Code, w.Body)
	}
	w = do(s, "POST", "/api/games/delete", `{"ids":["`+a+`","li-synced01","li-nothere"]}`, jsonHdr)
	var del struct {
		Deleted, Kept int
		Accounts      []map[string]string
	}
	json.Unmarshal(w.Body.Bytes(), &del)
	if w.Code != http.StatusOK || del.Deleted != 1 || del.Kept != 1 || len(del.Accounts) != 1 || del.Accounts[0]["site"] != "lichess" || del.Accounts[0]["name"] != "Z_sl" {
		t.Fatalf("bulk delete: %d %s", w.Code, w.Body)
	}
	if _, err := s.store.StatGame(a); err == nil {
		t.Error("not deleted")
	}
	if favs, _ := s.store.Favourites(); len(favs) != 1 || !favs["li-synced01"] {
		t.Errorf("favourites after delete: %v", favs)
	}
	w = do(s, "POST", "/api/games/delete", `{"ids":["`+b+`"]}`, jsonHdr)
	var one struct {
		Accounts []map[string]string `json:"accounts"`
		Deleted  int                 `json:"deleted"`
		Kept     int                 `json:"kept"`
		Trash    []string            `json:"trash"`
	}
	json.Unmarshal(w.Body.Bytes(), &one)
	if w.Code != http.StatusOK || one.Deleted != 1 || one.Kept != 0 || len(one.Accounts) != 0 || len(one.Trash) != 1 {
		t.Errorf("delete one: %d %s", w.Code, w.Body)
	}
	if w := do(s, "POST", "/api/games/delete", `{"ids":[]}`, jsonHdr); w.Code != http.StatusBadRequest || errorOf(t, w.Body) != "Give from 1 to 100000 game ids." {
		t.Errorf("no ids: %d %s", w.Code, w.Body)
	}

	// out of Live sync, it can
	do(s, "DELETE", "/api/players/lichess/z_sl", "", jsonHdr)
	if w := do(s, "DELETE", "/api/games/li-synced01", "", jsonHdr); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"trash"`) {
		t.Errorf("delete once unsynced: %d %s", w.Code, w.Body)
	}
	if favs, _ := s.store.Favourites(); len(favs) != 0 {
		t.Errorf("favourites: %v", favs)
	}
}

// A top search: the explorer's masters games, fetched through it, as results that can be previewed and added.
func TestSearchTop(t *testing.T) {
	s := newTestServer(t)
	f := &fakeExplorer{}
	withExplorer(t, s, f)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	w := do(s, "POST", "/api/search", `{"kind":"top","db":"masters","fen":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"}`, jsonHdr)
	st := decode[map[string]any](t, w.Body)
	if w.Code != http.StatusAccepted || st["id"] != 1.0 || st["params"].(map[string]any)["kind"] != "top" {
		t.Fatalf("start: %d %s", w.Code, w.Body)
	}
	if done := readMsg(t, c, "search", searchDone); done["matched"] != 1.0 || done["scanned"] != 1.0 || done["capped"] != nil {
		t.Fatalf("top: %v", done)
	}
	got := decode[searchBody](t, do(s, "GET", "/api/search", "", nil).Body)
	if len(got.Results) != 1 || got.Results[0]["ref"] != "TopGame1" || got.Results[0]["list"] != "top" ||
		!strings.HasPrefix(got.Results[0]["id"].(string), "im-") {
		t.Fatalf("results: %+v", got.Results)
	}
	id := got.Results[0]["id"].(string)
	if w := do(s, "GET", "/api/search/games/"+id, "", nil); w.Code != http.StatusOK {
		t.Fatalf("preview: %d %s", w.Code, w.Body)
	}
	w = do(s, "POST", "/api/search/add", `{"ids":["`+id+`"]}`, jsonHdr)
	if added := decode[map[string]int](t, w.Body); w.Code != http.StatusOK || added["added"] != 1 || added["seen"] != 0 {
		t.Fatalf("add: %d %s", w.Code, w.Body)
	}
	if _, err := s.store.StatGame(id); err != nil {
		t.Errorf("not saved: %v", err)
	}
	// the explorer was asked once, and the PGN once
	if got := f.count(); got != 2 {
		t.Errorf("the explorer was asked %d times, want twice (the position and its game)", got)
	}
}
