package lichess

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/useragent"
)

// recordLines are games of Z_sl against Rival: ids are Lichess's lower-case ones, and the user is on both sides.
const recordLines = `{"id":"a1","status":"mate","winner":"white","players":{"white":{"user":{"name":"Z_sl","id":"z_sl"}},"black":{"user":{"name":"Rival","id":"rival"}}}}
{"id":"a2","status":"resign","winner":"black","players":{"white":{"user":{"name":"Z_sl","id":"z_sl"}},"black":{"user":{"name":"Rival","id":"rival"}}}}
{"id":"a3","status":"outoftime","winner":"black","players":{"white":{"user":{"name":"Rival","id":"rival"}},"black":{"user":{"name":"Z_sl","id":"z_sl"}}}}

{"id":"a4","status":"stalemate","players":{"white":{"user":{"name":"Rival","id":"rival"}},"black":{"user":{"name":"Z_sl","id":"z_sl"}}}}
{"id":"a5","status":"draw","players":{"white":{"user":{"name":"Z_sl","id":"z_sl"}},"black":{"user":{"name":"Rival","id":"rival"}}}}
{"id":"a6","status":"resign","winner":"white","players":{"white":{"user":{"name":"Rival","id":"rival"}},"black":{"user":{"name":"Z_sl","id":"z_sl"}}}}
{"id":"a7","status":"aborted","players":{"white":{"user":{"name":"Z_sl","id":"z_sl"}},"black":{"user":{"name":"Rival","id":"rival"}}}}
{"id":"a8","status":"noStart","winner":"white","players":{"white":{"user":{"name":"Z_sl","id":"z_sl"}},"black":{"user":{"name":"Rival","id":"rival"}}}}
{"id":"a9","status":"started","players":{"white":{"user":{"name":"Z_sl","id":"z_sl"}},"black":{"user":{"name":"Rival","id":"rival"}}}}
{"id":"b1","status":"unknownTermination","players":{"white":{"user":{"name":"Z_sl","id":"z_sl"}},"black":{"user":{"name":"Rival","id":"rival"}}}}
{"id":"b2","status":"created","players":{"white":{"user":{"name":"Z_sl","id":"z_sl"}},"black":{"user":{"name":"Rival","id":"rival"}}}}
{"id":"b3","status":"mate","winner":"white","players":{"white":{"user":{"name":"Z_sl","id":"z_sl"}},"black":{"user":{"name":"Rival","id":"rival"}}}}
`

// recordClient is a Client of a fake Lichess that answers with code and body, and the request it got.
func recordClient(t *testing.T, code int, body string) (*Client, func() *http.Request) {
	t.Helper()
	var mu sync.Mutex
	var got *http.Request
	hs := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		got = r
		mu.Unlock()
		w.WriteHeader(code)
		w.Write([]byte(body))
	}))
	t.Cleanup(hs.Close)
	c := &Client{BaseURL: hs.URL, UserAgent: useragent.String("test", ""), Token: "tok"}
	return c, func() *http.Request { mu.Lock(); defer mu.Unlock(); return got }
}

func TestRecordCounts(t *testing.T) {
	c, req := recordClient(t, 200, recordLines)
	got, err := c.Record(context.Background(), "Z_sl", "Rival")
	if err != nil {
		t.Fatal(err)
	}
	// wins: a1 (white), a3 (black); draws: a4, a5; losses: a2, a6; b3 is a third win
	if want := (Record{Win: 3, Draw: 2, Loss: 2, Games: 7}); got != want {
		t.Errorf("Record = %+v, want %+v", got, want)
	}
	r := req()
	if r.URL.Path != "/api/games/user/Z_sl" {
		t.Errorf("path %q", r.URL.Path)
	}
	q := r.URL.Query()
	for k, v := range map[string]string{"vs": "Rival", "moves": "false", "tags": "false", "clocks": "false", "evals": "false", "opening": "false", "literate": "false"} {
		if q.Get(k) != v {
			t.Errorf("query %s = %q, want %q", k, q.Get(k), v)
		}
	}
	if r.Header.Get("Accept") != "application/x-ndjson" || r.Header.Get("Authorization") != "Bearer tok" || r.Header.Get("User-Agent") == "" {
		t.Errorf("headers %v", r.Header)
	}
}

// The user's own case doesn't matter, nor does a game without the user in it (an id Lichess didn't send).
func TestRecordColourIsFoundByLowerCaseID(t *testing.T) {
	body := `{"id":"x1","status":"mate","winner":"black","players":{"white":{"user":{"id":"rival"}},"black":{"user":{"id":"z_sl"}}}}
{"id":"x2","status":"mate","winner":"white","players":{"white":{"user":{"id":"someone"}},"black":{"user":{"id":"other"}}}}
{"id":"x3","status":"mate","winner":"white","players":{"white":{"aiLevel":3},"black":{"user":{"id":"z_sl"}}}}
`
	c, _ := recordClient(t, 200, body)
	got, err := c.Record(context.Background(), "z_SL", "rival")
	if err != nil {
		t.Fatal(err)
	}
	if want := (Record{Win: 1, Loss: 1, Games: 2}); got != want {
		t.Errorf("Record = %+v, want %+v", got, want)
	}
}

func TestRecordNoGames(t *testing.T) {
	c, _ := recordClient(t, 200, "")
	got, err := c.Record(context.Background(), "Z_sl", "Rival")
	if err != nil || got != (Record{}) {
		t.Errorf("Record = %+v, %v", got, err)
	}
}

func TestRecordErrors(t *testing.T) {
	for _, tc := range []struct {
		code int
		want error
	}{
		{404, ErrNoPlayer}, {429, ErrBusy}, {401, ErrUnauthorized},
	} {
		c, _ := recordClient(t, tc.code, "")
		c.Wait = func(context.Context, time.Duration) error { t.Error("Record waited out a 429"); return nil }
		if _, err := c.Record(context.Background(), "Z_sl", "Rival"); !errors.Is(err, tc.want) {
			t.Errorf("%d: %v, want %v", tc.code, err, tc.want)
		}
	}
	// without a token a 401 is just a failure
	c, _ := recordClient(t, 401, "")
	c.Token = ""
	if _, err := c.Record(context.Background(), "Z_sl", "Rival"); err == nil || errors.Is(err, ErrUnauthorized) {
		t.Errorf("anonymous 401: %v", err)
	}
	c, _ = recordClient(t, 200, "not json\n")
	if _, err := c.Record(context.Background(), "Z_sl", "Rival"); err == nil || !strings.Contains(err.Error(), "can't be read") {
		t.Errorf("garbage: %v", err)
	}
}
