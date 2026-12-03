package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"ericscastle/internal/store"
)

const scholarsMate = `{"white":"Eric","black":"Zak","opponent":"friend","start":"","timeControl":{"base":180000,"inc":2000},
"options":{"takebacks":true,"autoFlip":false},"moves":["e2e4","e7e5","f1c4","b8c6","d1h5","g8f6","h5f7"],
"clocks":[180000,179000,178000,177000,176000,175000,174000],"takebacks":1,"started":"2026-12-03T15:04:05Z"}`

func TestPlayCurrent(t *testing.T) {
	s := newTestServer(t)
	w := do(s, "GET", "/api/play/current", "", nil)
	if w.Code != http.StatusNotFound || !strings.Contains(w.Body.String(), `"No game in progress."`) {
		t.Fatalf("no game: %d %s", w.Code, w.Body)
	}
	w = do(s, "PUT", "/api/play/current", scholarsMate, jsonHdr)
	if w.Code != http.StatusOK {
		t.Fatalf("put: %d %s", w.Code, w.Body)
	}
	var got store.PlayState
	json.NewDecoder(do(s, "GET", "/api/play/current", "", nil).Body).Decode(&got)
	if got.White != "Eric" || len(got.Moves) != 7 || got.TimeControl.Inc != 2000 || !got.Options.Takebacks || got.Takebacks != 1 {
		t.Errorf("got %+v", got)
	}
	// An empty game comes back with lists, not nulls.
	w = do(s, "PUT", "/api/play/current", `{"white":"A","black":"B"}`, jsonHdr)
	if body := w.Body.String(); !strings.Contains(body, `"moves":[]`) || !strings.Contains(body, `"clocks":[]`) || !strings.Contains(body, `"timeControl":null`) {
		t.Errorf("empty game: %s", body)
	}
	if w := do(s, "DELETE", "/api/play/current", "", jsonHdr); w.Code != http.StatusNoContent {
		t.Errorf("delete: %d", w.Code)
	}
	if w := do(s, "GET", "/api/play/current", "", nil); w.Code != http.StatusNotFound {
		t.Errorf("after delete: %d", w.Code)
	}
}

func TestPlayCurrentErrors(t *testing.T) {
	s := newTestServer(t)
	cases := []struct {
		body string
		want string
	}{
		{`{"moves":["e2e4","e2e4"]}`, "move 2 (e2e4) isn't legal"},
		{`{"moves":["e4"]}`, "UCI"},
		{`{"moves":["e2e4"],"clocks":[1000]}`, "untimed game can't have clocks"},
		{`{"start":"8/8/8/8/8/8/8/8 w - - 0 1"}`, "start position"},
		{`{"mystery":true}`, "expected"},
	}
	for _, c := range cases {
		w := do(s, "PUT", "/api/play/current", c.body, jsonHdr)
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), c.want) {
			t.Errorf("%s: %d %s", c.body, w.Code, w.Body)
		}
	}
}

func TestPlayFinish(t *testing.T) {
	s := newTestServer(t)
	do(s, "PUT", "/api/play/current", scholarsMate, jsonHdr)
	w := do(s, "POST", "/api/play/finish", `{"state":`+scholarsMate+`,"result":"1-0","termination":"checkmate"}`, jsonHdr)
	if w.Code != http.StatusOK {
		t.Fatalf("finish: %d %s", w.Code, w.Body)
	}
	var res map[string]string
	json.NewDecoder(w.Body).Decode(&res)
	id := res["id"]
	if !strings.HasPrefix(id, "pl-20261203-") || len(id) != len("pl-20261203-abc123") {
		t.Fatalf("id = %q", id)
	}
	if w := do(s, "GET", "/api/play/current", "", nil); w.Code != http.StatusNotFound {
		t.Error("finishing left the game in progress")
	}
	// It's in the library at once, and opens as a game.
	row, ok := s.index.Get(id)
	if !ok || row.Source != "local" || row.Result != "1-0" || row.Speed != "blitz" || row.Plies != 7 || row.White != "Eric" {
		t.Errorf("row = %+v", row)
	}
	var g game
	json.NewDecoder(do(s, "GET", "/api/games/"+id, "", nil).Body).Decode(&g)
	if len(g.Plies) != 7 || g.Plies[6].SAN != "Qxf7#" || *g.Plies[6].Clock != 174000 || g.Headers["Takebacks"] != "1" {
		t.Errorf("game = %+v", g)
	}

	for _, body := range []string{
		`{"state":` + scholarsMate + `,"result":"0-1","termination":"checkmate"}`,
		`{"state":` + scholarsMate + `,"result":"1-0","termination":"boredom"}`,
		`{"state":{"moves":["e2e4"]},"result":"1/2-1/2","termination":"resignation"}`,
		`{"state":{},"result":"1-0"}`,
	} {
		if w := do(s, "POST", "/api/play/finish", body, jsonHdr); w.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", body, w.Code, w.Body)
		}
	}
}

func TestBoardSettings(t *testing.T) {
	s := newTestServer(t)
	var got map[string]any
	json.NewDecoder(do(s, "GET", "/api/settings", "", nil).Body).Decode(&got)
	if got["coords"] != true || got["legalDots"] != true || got["autoQueen"] != false {
		t.Fatalf("defaults = %v", got)
	}
	w := do(s, "PATCH", "/api/settings", `{"autoQueen":true,"coords":false}`, jsonHdr)
	json.NewDecoder(w.Body).Decode(&got)
	if w.Code != http.StatusOK || got["autoQueen"] != true || got["coords"] != false || got["legalDots"] != true || got["theme"] != "system" {
		t.Errorf("after patch: %d %v", w.Code, got)
	}
	if w := do(s, "PATCH", "/api/settings", `{"autoQueen":"yes"}`, jsonHdr); w.Code != http.StatusBadRequest {
		t.Errorf("a string for a bool: %d", w.Code)
	}
}
