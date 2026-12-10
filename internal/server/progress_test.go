package server

import (
	"encoding/json"
	"strings"
	"testing"
)

// The Progress route: your games (your names from the settings), its filters checked, the browser's time zone.
func TestProgressRoute(t *testing.T) {
	s := newTestServer(t)
	importOne(t, s, strings.Replace(longGame, "Nxd6 *", "Nxd6 1-0", 1)) // a game still going (*) isn't counted
	if w := do(s, "PATCH", "/api/settings", `{"names":["Long"]}`, jsonHdr); w.Code != 200 {
		t.Fatalf("names: %d %s", w.Code, w.Body)
	}
	var p struct {
		Games    int `json:"games"`
		Accounts []struct {
			Key   string `json:"key"`
			Games int    `json:"games"`
		} `json:"accounts"`
		Openings struct {
			White struct {
				G int `json:"g"`
			} `json:"white"`
		} `json:"openings"`
	}
	w := do(s, "GET", "/api/stats/progress?tz=Europe/Amsterdam", "", nil)
	if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil || w.Code != 200 {
		t.Fatalf("progress: %d %s", w.Code, w.Body)
	}
	if p.Games != 1 || len(p.Accounts) != 1 || p.Accounts[0].Key != "" || p.Openings.White.G != 1 {
		t.Errorf("progress %+v", p)
	}
	// the numbers only the cut panels read are not sent
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(w.Body.Bytes(), &raw); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"endings", "lengths", "bots"} {
		if _, ok := raw[k]; ok {
			t.Errorf("progress still sends %q", k)
		}
	}
	var in struct {
		Openings map[string]json.RawMessage `json:"openings"`
		Habits   map[string]json.RawMessage `json:"habits"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &in)
	if _, ok := in.Openings["exits"]; ok || len(in.Openings) == 0 {
		t.Errorf("openings keys %v", in.Openings)
	}
	if _, ok := in.Habits["moves"]; ok || len(in.Habits) == 0 {
		t.Errorf("habits keys %v", in.Habits)
	}
	for url, msg := range map[string]string{
		"/api/stats/progress?account=elsewhere:x": "Account must be local, or a site and a name such as lichess:name",
		"/api/stats/progress?rated=maybe":         "Rated must be yes or no",
		"/api/stats/progress?speed=hyper":         "Speed must be one of ultrabullet, bullet, blitz, rapid, classical, correspondence, untimed",
	} {
		if w := do(s, "GET", url, "", nil); w.Code != 400 || errorOf(t, w.Body) != msg {
			t.Errorf("%s: %d %s", url, w.Code, w.Body)
		}
	}
}
