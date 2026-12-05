package lichess

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

// GameInfo asks for one game's export as JSON, without moves or clocks, and reads its clock (seconds) or days per
// turn.
func TestGameInfo(t *testing.T) {
	var req *http.Request
	ongoing := `{"id":"qf9BRm9Q","rated":true,"variant":"standard","speed":"blitz","perf":"blitz",
		"createdAt":1700000000000,"status":"started",
		"players":{"white":{"user":{"name":"Z_sl","id":"z_sl"},"rating":1900},"black":{"user":{"name":"Rival","id":"rival"},"rating":1800}},
		"clock":{"initial":600,"increment":5,"totalTime":905}}`
	corr := `{"id":"corr0001","rated":false,"variant":"standard","speed":"correspondence","perf":"correspondence",
		"createdAt":1700000000000,"status":"started","daysPerTurn":3,
		"players":{"white":{"user":{"name":"Z_sl","id":"z_sl"},"rating":1900},"black":{"user":{"name":"Rival","id":"rival"},"rating":1800}}}`
	hs := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		req = r
		switch r.URL.Path {
		case "/game/export/qf9BRm9Q":
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(ongoing))
		case "/game/export/corr0001":
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(corr))
		default:
			http.NotFound(w, r)
		}
	}))
	defer hs.Close()
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}

	info, err := c.GameInfo(context.Background(), "qf9BRm9Q")
	if err != nil || info.Clock.Initial != 600 || info.Clock.Increment != 5 || info.DaysPerTurn != 0 {
		t.Fatalf("GameInfo: %+v %v", info, err)
	}
	if req.Method != http.MethodGet || req.URL.Path != "/game/export/qf9BRm9Q" ||
		req.URL.Query().Get("moves") != "false" || req.URL.Query().Get("clocks") != "false" ||
		req.URL.Query().Get("evals") != "false" || req.URL.Query().Get("opening") != "false" ||
		req.URL.Query().Get("literate") != "false" || req.Header.Get("Accept") != "application/json" ||
		req.Header.Get("Authorization") != "Bearer secret" {
		t.Errorf("asked %s %s?%s Accept %q", req.Method, req.URL.Path, req.URL.RawQuery, req.Header.Get("Accept"))
	}

	info, err = c.GameInfo(context.Background(), "corr0001")
	if err != nil || info.DaysPerTurn != 3 || info.Clock.Initial != 0 || info.Clock.Increment != 0 {
		t.Errorf("a correspondence game: %+v %v", info, err)
	}

	if _, err := c.GameInfo(context.Background(), "nope1234"); !errors.Is(err, ErrNoGame) {
		t.Errorf("a 404: %v, want ErrNoGame", err)
	}
}

// GameInfo's statuses: a 429 is ErrBusy, and a 401 with a token ErrUnauthorized.
func TestGameInfoStatuses(t *testing.T) {
	code := http.StatusTooManyRequests
	hs := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(code) }))
	defer hs.Close()
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	if _, err := c.GameInfo(context.Background(), "qf9BRm9Q"); !errors.Is(err, ErrBusy) {
		t.Errorf("a 429: %v, want ErrBusy", err)
	}
	code = http.StatusUnauthorized
	if _, err := c.GameInfo(context.Background(), "qf9BRm9Q"); !errors.Is(err, ErrUnauthorized) {
		t.Errorf("a 401: %v, want ErrUnauthorized", err)
	}
}
