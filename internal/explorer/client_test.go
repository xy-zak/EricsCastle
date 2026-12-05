package explorer

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const sample = `{"white":94478,"draws":172904,"black":65253,
 "moves":[{"uci":"g1f3","san":"Nf3","averageRating":2411,"white":86453,"draws":162376,"black":58350,"game":null,
           "opening":{"eco":"C40","name":"King's Knight Opening"}}],
 "topGames":[{"uci":"g1f3","id":"bjSF8DMw","winner":null,"white":{"name":"Nakamura, Hi","rating":2816},
              "black":{"name":"Carlsen, M.","rating":2839},"year":2025,"month":"2025-10"}],
 "recentGames":[{"uci":"g1f3","id":"OmkAAPa1","winner":"white","speed":"blitz","mode":"rated",
                 "white":{"name":"TAFLOH-07","rating":1968},"black":{"name":"Diar015","rating":1951},"year":2026,"month":"2026-10"}],
 "opening":{"eco":"C20","name":"King's Pawn Game"}}`

// fakeExplorer is an explorer that records the last request and answers status.
type fakeExplorer struct {
	t      *testing.T
	status int
	body   string
	last   *http.Request
}

func (f *fakeExplorer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.last = r
	if f.status != 0 && f.status != http.StatusOK {
		w.WriteHeader(f.status)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	io := strings.NewReader(f.body)
	_, _ = io.WriteTo(w)
}

func serve(t *testing.T, f *fakeExplorer) *httptest.Server {
	t.Helper()
	if f.body == "" {
		f.body = sample
	}
	hs := httptest.NewServer(f)
	t.Cleanup(hs.Close)
	return hs
}

func TestGet(t *testing.T) {
	f := &fakeExplorer{t: t}
	hs := serve(t, f)
	c := &Client{Base: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	fen := "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
	res, err := c.Get(context.Background(), Query{DB: "lichess", FEN: fen, Speeds: []string{"blitz", "bullet"},
		Ratings: []int{1600, 2500}, Moves: 12, TopGames: 4, RecentGames: 4})
	if err != nil {
		t.Fatal(err)
	}
	r := f.last
	if r.URL.Path != "/lichess" {
		t.Errorf("path = %q", r.URL.Path)
	}
	q := r.URL.Query()
	if q.Get("fen") != fen || q.Get("speeds") != "blitz,bullet" || q.Get("ratings") != "1600,2500" ||
		q.Get("moves") != "12" || q.Get("topGames") != "4" || q.Get("recentGames") != "4" {
		t.Errorf("query = %v", q)
	}
	if r.Header.Get("User-Agent") != "EricsCastle/test" {
		t.Errorf("User-Agent = %q", r.Header.Get("User-Agent"))
	}
	if r.Header.Get("Authorization") != "Bearer secret" {
		t.Errorf("Authorization = %q", r.Header.Get("Authorization"))
	}
	// the sample, decoded into our own types
	if res.White != 94478 || res.Draws != 172904 || res.Black != 65253 || res.Opening.ECO != "C20" {
		t.Errorf("result = %+v", res)
	}
	if len(res.Moves) != 1 || res.Moves[0].SAN != "Nf3" || res.Moves[0].AverageRating != 2411 || res.Moves[0].Opening.Name != "King's Knight Opening" || res.Moves[0].Game != nil {
		t.Errorf("moves = %+v", res.Moves)
	}
	if len(res.TopGames) != 1 || res.TopGames[0].Winner != nil || res.TopGames[0].White.Name != "Nakamura, Hi" || res.TopGames[0].Year != 2025 {
		t.Errorf("top games = %+v", res.TopGames)
	}
	if len(res.RecentGames) != 1 || res.RecentGames[0].Winner == nil || *res.RecentGames[0].Winner != "white" || res.RecentGames[0].Speed != "blitz" {
		t.Errorf("recent games = %+v", res.RecentGames)
	}
	// what the browser gets is JSON again, with null where the explorer sent null
	b, err := json.Marshal(res)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"game":null`) {
		t.Errorf("the move's game isn't null in %s", b)
	}
}

func TestGetAnonymousAndSizes(t *testing.T) {
	f := &fakeExplorer{t: t}
	hs := serve(t, f)
	c := &Client{Base: hs.URL, UserAgent: "ua"}
	if _, err := c.Get(context.Background(), Query{DB: "masters", FEN: "8/8/8/8/8/8/8/K6k w - - 0 1", Moves: 12, TopGames: 15}); err != nil {
		t.Fatal(err)
	}
	if got := f.last.Header.Get("Authorization"); got != "" {
		t.Errorf("Authorization = %q without a token", got)
	}
	q := f.last.URL.Query()
	if q.Get("topGames") != "15" || q.Get("recentGames") != "" || q.Get("speeds") != "" || q.Get("ratings") != "" {
		t.Errorf("masters query = %v", q)
	}
}

func TestGetErrors(t *testing.T) {
	cases := []struct {
		name   string
		status int
		token  string
		want   error
	}{
		{"401 with a token", http.StatusUnauthorized, "secret", ErrUnauthorized},
		{"401 without one", http.StatusUnauthorized, "", ErrSignIn},
		{"429", http.StatusTooManyRequests, "secret", ErrBusy},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			hs := serve(t, &fakeExplorer{t: t, status: c.status})
			cl := &Client{Base: hs.URL, UserAgent: "ua", Token: c.token}
			if _, err := cl.Get(context.Background(), Query{DB: "lichess", FEN: "8/8/8/8/8/8/8/K6k w - - 0 1"}); !errors.Is(err, c.want) {
				t.Errorf("err = %v, want %v", err, c.want)
			}
		})
	}
	hs := serve(t, &fakeExplorer{t: t, status: http.StatusInternalServerError})
	cl := &Client{Base: hs.URL, UserAgent: "ua"}
	if _, err := cl.Get(context.Background(), Query{DB: "masters", FEN: "8/8/8/8/8/8/8/K6k w - - 0 1"}); err == nil || !strings.Contains(err.Error(), "500") {
		t.Errorf("err = %v, want the status", err)
	}
}
