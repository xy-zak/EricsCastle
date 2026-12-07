package lichess

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/pgn"
	"ericscastle/internal/useragent"
)

// fakeGames are a player's games as the fake Lichess keeps them, oldest first: the real L07dBpjM under other ids,
// a Chess960 game among them, and two games created in the same millisecond (a simul's).
func fakeGames(t *testing.T) []map[string]any {
	t.Helper()
	text, err := os.ReadFile("testdata/L07dBpjM.pgn")
	if err != nil {
		t.Fatal(err)
	}
	var out []map[string]any
	at := []int64{1000, 2000, 3000, 3000, 4000, 5000, 6000}
	for i, ms := range at {
		id := fmt.Sprintf("game%04d", i)
		variant := "standard"
		if i == 4 {
			variant = "chess960"
		}
		out = append(out, map[string]any{
			"id": id, "createdAt": ms, "rated": i%2 == 0, "variant": variant, "status": "resign", "winner": "black",
			"pgn": strings.ReplaceAll(string(text), "L07dBpjM", id) + "\n\n\n",
		})
	}
	return out
}

// fake is a Lichess that serves fakeGames and does what each request's turn says: "" streams, "429" refuses,
// "break3" streams three games and drops the connection, "stall1" sends one game and then nothing.
type fake struct {
	t     *testing.T
	games []map[string]any
	turns []string

	mu       sync.Mutex
	requests []*http.Request
}

func (f *fake) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	n := len(f.requests)
	f.requests = append(f.requests, r)
	turn := ""
	if n < len(f.turns) {
		turn = f.turns[n]
	}
	f.mu.Unlock()
	path := strings.ToLower(r.URL.Path) // Lichess's names aren't case-sensitive
	switch {
	case path == "/api/user/nobody", path == "/api/games/user/nobody":
		http.NotFound(w, r)
		return
	case turn == "429":
		w.WriteHeader(http.StatusTooManyRequests)
		return
	case path == "/api/user/z_sl":
		w.Write([]byte(`{"id":"z_sl","username":"Z_sl","url":"https://lichess.org/@/Z_sl","title":"FM",
			"profile":{"flag":"GB-SCT","country":"GB"},
			"perfs":{"bullet":{"games":5012,"rating":2101,"rd":45,"prog":3},"blitz":{"games":6400,"rating":2190,"rd":50,"prog":-8},
			"rapid":{"games":12,"rating":1990,"rd":110,"prog":0,"prov":true},"classical":{"games":0,"rating":1500,"rd":500,"prog":0,"prov":true},
			"chess960":{"games":40,"rating":1800},"puzzle":{"games":900,"rating":2300},"storm":{"runs":4,"score":30}},
			"count":{"all":11893,"rated":11000}}`))
		return
	case path == "/api/user/gone":
		w.Write([]byte(`{"id":"gone","username":"Gone","disabled":true}`))
		return
	case path != "/api/games/user/z_sl":
		http.Error(w, "no", http.StatusInternalServerError)
		return
	}
	since, _ := strconv.ParseInt(r.URL.Query().Get("since"), 10, 64)
	until, _ := strconv.ParseInt(r.URL.Query().Get("until"), 10, 64)
	max, _ := strconv.Atoi(r.URL.Query().Get("max"))
	games := f.games
	if r.URL.Query().Get("sort") == "dateDesc" {
		games = slices.Clone(games)
		slices.Reverse(games)
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	sent := 0
	for _, g := range games {
		at := g["createdAt"].(int64)
		if at < since || until > 0 && at > until || max > 0 && sent >= max {
			continue
		}
		b, _ := json.Marshal(g)
		w.Write(append(b, '\n'))
		w.(http.Flusher).Flush()
		sent++
		if turn == "break3" && sent == 3 {
			panic(http.ErrAbortHandler) // the connection drops mid-stream
		}
		if turn == "stall1" && sent == 1 {
			<-r.Context().Done()
			return
		}
	}
}

func (f *fake) query(i int, name string) string { return f.req(i).URL.Query().Get(name) }

func (f *fake) req(i int) *http.Request {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.requests[i]
}

func (f *fake) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.requests)
}

// client is a Client of f that records its waits rather than sleeping.
func client(t *testing.T, f *fake) (*Client, *[]time.Duration, *[]time.Duration) {
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	var waits, told []time.Duration
	c := &Client{
		BaseURL:   srv.URL,
		UserAgent: useragent.String("test", ""),
		Wait:      func(ctx context.Context, d time.Duration) error { waits = append(waits, d); return ctx.Err() },
		OnWait:    func(d time.Duration) { told = append(told, d) },
	}
	return c, &waits, &told
}

func collect(t *testing.T, c *Client, opt GamesOptions) ([]Synced, error) {
	var got []Synced
	err := c.Games(context.Background(), "Z_sl", opt, func(s Synced) error { got = append(got, s); return nil })
	return got, err
}

func ids(games []Synced) []string {
	var out []string
	for _, g := range games {
		out = append(out, g.ID)
	}
	return out
}

var allIDs = []string{"game0000", "game0001", "game0002", "game0003", "game0004", "game0005", "game0006"}

func TestGames(t *testing.T) {
	f := &fake{t: t, games: fakeGames(t)}
	c, waits, _ := client(t, f)
	got, err := collect(t, c, GamesOptions{})
	if err != nil || !slices.Equal(ids(got), allIDs) {
		t.Fatalf("Games: %v %v", ids(got), err)
	}
	r := f.req(0)
	q := r.URL.Query()
	if r.URL.Path != "/api/games/user/Z_sl" || q.Get("sort") != "dateAsc" || q.Get("pgnInJson") != "true" || q.Get("clocks") != "true" ||
		q.Get("evals") != "true" || q.Get("opening") != "true" || q.Has("since") || q.Has("max") {
		t.Errorf("asked for %s", r.URL)
	}
	if r.Header.Get("Accept") != "application/x-ndjson" {
		t.Errorf("Accept %q", r.Header.Get("Accept"))
	}
	if len(*waits) != 0 {
		t.Errorf("waited %v", *waits)
	}
	for i, s := range got {
		if s.CreatedAt != f.games[i]["createdAt"] {
			t.Errorf("%s: createdAt %d", s.ID, s.CreatedAt)
		}
		if s.ID == "game0004" {
			if s.Skip != "variant" || s.PGN != "" {
				t.Errorf("the Chess960 game: skip %q, PGN %d bytes", s.Skip, len(s.PGN))
			}
			continue
		}
		games, errs := pgn.Parse(s.PGN)
		if s.Skip != "" || len(games) != 1 || len(errs) != 0 || !strings.HasSuffix(s.PGN, "0-1\n") {
			t.Fatalf("%s: skip %q, %d games %v", s.ID, s.Skip, len(games), errs)
		}
		g := games[0]
		if g.ID() != "li-"+s.ID || g.Tags.Get("EricsCastleSource") != "lichess:z_sl" || g.Tags.Get("EricsCastleRated") != strconv.FormatBool(i%2 == 0) ||
			g.Tags.Get("EricsCastleEnding") != "resignation" || g.Plies[0].Clock == nil || g.Plies[0].Eval == "" {
			t.Errorf("%s: id %s tags %v", s.ID, g.ID(), g.Tags)
		}
	}

	// Max and Since go to Lichess as asked
	got, err = collect(t, c, GamesOptions{Since: 3000, Max: 2})
	if err != nil || !slices.Equal(ids(got), []string{"game0002", "game0003"}) || f.query(1, "since") != "3000" || f.query(1, "max") != "2" {
		t.Errorf("Since 3000, Max 2: %v %v (since %s max %s)", ids(got), err, f.query(1, "since"), f.query(1, "max"))
	}
}

// ExportIDs asks for games by id: one POST with a plain-text body, the query, the Accept and the bearer. Lichess
// answers in its own order, so fn is called in the order asked for, and an id Lichess doesn't know is passed over.
func TestExportIDs(t *testing.T) {
	rec := func(id string) map[string]any {
		return map[string]any{"id": id, "createdAt": 1000, "variant": "standard", "rated": true, "status": "resign", "winner": "white",
			"pgn": "[Event \"Test\"]\n[Site \"https://lichess.org/" + id + "\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 1-0\n"}
	}
	// out of order, and one of them twice
	records := []map[string]any{rec("cccccccc"), rec("aaaaaaaa"), rec("bbbbbbbb"), rec("aaaaaaaa")}
	var req *http.Request
	var body string
	hs := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		req = r
		b, _ := io.ReadAll(r.Body)
		body = string(b)
		w.Header().Set("Content-Type", "application/x-ndjson")
		for _, r := range records {
			json.NewEncoder(w).Encode(r)
		}
	}))
	defer hs.Close()
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	var got []Synced
	err := c.ExportIDs(context.Background(), []string{"aaaaaaaa", "bbbbbbbb", "cccccccc", "dddddddd"}, func(s Synced) error {
		got = append(got, s)
		return nil
	})
	if err != nil || !slices.Equal(ids(got), []string{"aaaaaaaa", "bbbbbbbb", "cccccccc"}) {
		t.Fatalf("ExportIDs: %v %v", ids(got), err)
	}
	if req.Method != http.MethodPost || req.URL.Path != "/api/games/export/_ids" {
		t.Errorf("asked %s %s", req.Method, req.URL.Path)
	}
	q := req.URL.Query()
	if q.Get("pgnInJson") != "true" || q.Get("clocks") != "true" || q.Get("evals") != "true" || q.Get("opening") != "true" {
		t.Errorf("query = %v", q)
	}
	if req.Header.Get("Accept") != "application/x-ndjson" || req.Header.Get("Authorization") != "Bearer secret" ||
		req.Header.Get("Content-Type") != "text/plain" || req.Header.Get("User-Agent") != "EricsCastle/test" {
		t.Errorf("headers = %v", req.Header)
	}
	if body != "aaaaaaaa,bbbbbbbb,cccccccc,dddddddd" {
		t.Errorf("body = %q", body)
	}
	games, _ := pgn.Parse(got[0].PGN)
	if len(games) != 1 || games[0].ID() != "li-aaaaaaaa" || games[0].Tags.Get("EricsCastleSource") != "lichess" {
		t.Errorf("the game made: %v", games)
	}

	// a refused token
	hs2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusUnauthorized) }))
	defer hs2.Close()
	c2 := &Client{BaseURL: hs2.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	if err := c2.ExportIDs(context.Background(), []string{"aaaaaaaa"}, func(Synced) error { return nil }); !errors.Is(err, ErrUnauthorized) {
		t.Errorf("a 401 with a token: %v, want ErrUnauthorized", err)
	}
}

// Newest first: sort=dateDesc with until, vs, rated and perfType as asked; a 429 and a broken stream resume from
// the last game's createdAt as until, passing over the games given in that millisecond.
func TestGamesDesc(t *testing.T) {
	f := &fake{t: t, games: fakeGames(t), turns: []string{"429", "break3", ""}}
	c, waits, _ := client(t, f)
	rated := true
	got, err := collect(t, c, GamesOptions{Since: 1500, Until: 5500, Desc: true, Vs: "Eric", Rated: &rated, Perfs: []string{"blitz", "ultraBullet"}})
	// game0005 (5000) down to game0001 (2000); game0002 and game0003 share 3000 ms, and the break comes after game0003
	want := []string{"game0005", "game0004", "game0003", "game0002", "game0001"}
	if err != nil || !slices.Equal(ids(got), want) {
		t.Fatalf("Games: %v %v", ids(got), err)
	}
	q := f.req(1).URL.Query()
	if q.Get("sort") != "dateDesc" || q.Get("since") != "1500" || q.Get("until") != "5500" || q.Get("vs") != "Eric" || q.Get("rated") != "true" ||
		q.Get("perfType") != "blitz,ultraBullet" {
		t.Errorf("asked for %s", f.req(1).URL)
	}
	if q := f.req(2).URL.Query(); q.Get("until") != "3000" || q.Get("since") != "1500" || q.Get("sort") != "dateDesc" || q.Get("vs") != "Eric" {
		t.Errorf("resumed with %s", f.req(2).URL)
	}
	if len(*waits) != 2 {
		t.Errorf("waited %v", *waits)
	}
	// casual only, all perfs: rated=false, no perfType
	f = &fake{t: t, games: fakeGames(t)}
	c, _, _ = client(t, f)
	casual := false
	if _, err := collect(t, c, GamesOptions{Rated: &casual}); err != nil || f.query(0, "rated") != "false" || f.req(0).URL.Query().Has("perfType") || f.req(0).URL.Query().Has("until") {
		t.Errorf("casual: %s %v", f.req(0).URL, err)
	}
}

// Every request names the app, and only the app: the same User-Agent each time, no username or other detail in a
// header.
func TestUserAgent(t *testing.T) {
	f := &fake{t: t, games: fakeGames(t), turns: []string{"", "429", "break3", ""}}
	c, _, _ := client(t, f)
	c.UserAgent = useragent.String("test", "eric@example.com")
	if _, err := c.User(context.Background(), "z_sl"); err != nil {
		t.Fatal(err)
	}
	if _, err := collect(t, c, GamesOptions{}); err != nil {
		t.Fatal(err)
	}
	if f.count() != 4 {
		t.Fatalf("%d requests", f.count())
	}
	for i := range f.count() {
		r := f.req(i)
		if ua := r.Header.Get("User-Agent"); ua != "EricsCastle/test (+https://github.com/xy-zak/EricsCastle; contact: eric@example.com)" {
			t.Errorf("User-Agent %q", ua)
		}
		for k, vs := range r.Header {
			for _, v := range vs {
				if strings.Contains(strings.ToLower(v), "z_sl") {
					t.Errorf("the username in header %s: %q", k, v)
				}
			}
		}
	}
	if _, err := (&Client{BaseURL: c.BaseURL}).User(context.Background(), "z_sl"); err == nil {
		t.Error("no User-Agent: no error")
	}
	if err := (&Client{BaseURL: c.BaseURL}).Games(context.Background(), "z_sl", GamesOptions{}, func(Synced) error { return nil }); err == nil {
		t.Error("no User-Agent: no error")
	}
}

// A 429 at the start is waited out; a stream that drops is asked for again, here hitting a 429 too, and resumes
// after the last game given, which shares its millisecond with the next: each game comes once, in order.
func TestGamesResume(t *testing.T) {
	f := &fake{t: t, games: fakeGames(t), turns: []string{"429", "break3", "429", ""}}
	c, waits, told := client(t, f)
	got, err := collect(t, c, GamesOptions{Since: 500, Max: 6})
	if err != nil || !slices.Equal(ids(got), allIDs[:6]) {
		t.Fatalf("Games: %v %v", ids(got), err)
	}
	if !slices.Equal(*told, []time.Duration{time.Minute, time.Minute}) || !slices.Equal(*waits, []time.Duration{time.Minute, 5 * time.Second, time.Minute}) {
		t.Errorf("told %v, waited %v", *told, *waits)
	}
	// game0002 (3000 ms) was the last given before the break: asked again from its millisecond, the 3 left plus it
	if f.query(1, "since") != "500" || f.query(1, "max") != "6" || f.query(3, "since") != "3000" || f.query(3, "max") != "4" {
		t.Errorf("resumed with since %s max %s", f.query(3, "since"), f.query(3, "max"))
	}
}

func TestGamesStalled(t *testing.T) {
	f := &fake{t: t, games: fakeGames(t), turns: []string{"stall1"}}
	c, waits, _ := client(t, f)
	c.idle = 50 * time.Millisecond
	got, err := collect(t, c, GamesOptions{})
	if err != nil || !slices.Equal(ids(got), allIDs) || len(*waits) != 1 || f.query(1, "since") != "1000" {
		t.Errorf("Games: %v %v, waited %v, since %s", ids(got), err, *waits, f.query(1, "since"))
	}
}

func TestGamesStops(t *testing.T) {
	ctx := context.Background()
	// fn's error stops the stream, and is Games's
	f := &fake{t: t, games: fakeGames(t)}
	c, _, _ := client(t, f)
	stop := errors.New("disk full")
	n := 0
	err := c.Games(ctx, "z_sl", GamesOptions{}, func(Synced) error {
		if n++; n == 2 {
			return stop
		}
		return nil
	})
	if err != stop || n != 2 || f.count() != 1 {
		t.Errorf("fn's error: %v after %d games, %d requests", err, n, f.count())
	}

	// 404: no such player
	if err := c.Games(ctx, "nobody", GamesOptions{}, func(Synced) error { return nil }); !errors.Is(err, ErrNoPlayer) {
		t.Errorf("a missing player: %v", err)
	}

	// cancelled mid-stream
	f = &fake{t: t, games: fakeGames(t), turns: []string{"stall1"}}
	c, _, _ = client(t, f)
	cctx, cancel := context.WithCancel(ctx)
	err = c.Games(cctx, "z_sl", GamesOptions{}, func(Synced) error { cancel(); return nil })
	if !errors.Is(err, context.Canceled) || f.count() != 1 {
		t.Errorf("cancelled mid-stream: %v, %d requests", err, f.count())
	}

	// cancelled while waiting out a 429, with the real Wait
	f = &fake{t: t, games: fakeGames(t), turns: []string{"429"}}
	c, _, _ = client(t, f)
	c.Wait = nil
	cctx, cancel = context.WithCancel(ctx)
	c.OnWait = func(time.Duration) { cancel() }
	start := time.Now()
	if err := c.Games(cctx, "z_sl", GamesOptions{}, func(Synced) error { return nil }); !errors.Is(err, context.Canceled) || time.Since(start) > 5*time.Second {
		t.Errorf("cancelled in a wait: %v after %v", err, time.Since(start))
	}

	// 429 every time: given up on after a few minutes' waiting
	f = &fake{t: t, games: fakeGames(t), turns: slices.Repeat([]string{"429"}, 20)}
	c, waits, _ := client(t, f)
	if err := c.Games(ctx, "z_sl", GamesOptions{}, func(Synced) error { return nil }); !errors.Is(err, ErrBusy) || len(*waits) != tries-1 {
		t.Errorf("429 every time: %v after %d waits", err, len(*waits))
	}
}

func TestUser(t *testing.T) {
	f := &fake{t: t, turns: []string{"429"}}
	c, waits, _ := client(t, f)
	ctx := context.Background()
	p, err := c.User(ctx, "z_sl")
	want := map[string]Rating{"bullet": {2101, 5012, false}, "blitz": {2190, 6400, false}, "rapid": {1990, 12, true}} // rapid is provisional
	if err != nil || p.Name != "Z_sl" || p.Title != "FM" || p.Flag != "GB-SCT" || p.URL != "https://lichess.org/@/Z_sl" || p.Closed || len(p.Ratings) != 3 {
		t.Fatalf("User: %+v %v", p, err)
	}
	for k, r := range want {
		if p.Ratings[k] != r {
			t.Errorf("%s: %+v, want %+v", k, p.Ratings[k], r)
		}
	}
	if len(*waits) != 1 || f.req(0).Header.Get("Accept") != "application/json" {
		t.Errorf("waits %v", *waits)
	}
	if p, err := c.User(ctx, "gone"); err != nil || !p.Closed || p.URL != "https://lichess.org/@/Gone" || p.Ratings != nil {
		t.Errorf("a closed account: %+v %v", p, err)
	}
	if _, err := c.User(ctx, "nobody"); !errors.Is(err, ErrNoPlayer) {
		t.Errorf("a missing player: %v", err)
	}
}

// The flag is profile.flag; an older account has profile.country only; many have neither.
func TestUserFlag(t *testing.T) {
	for body, want := range map[string]string{
		`{"username":"A","profile":{"flag":"DE","country":"AT"}}`: "DE",
		`{"username":"A","profile":{"country":"NL"}}`:             "NL",
		`{"username":"A","profile":{"bio":"hi"}}`:                 "",
		`{"username":"A"}`: "",
	} {
		hs := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, body) }))
		c := &Client{BaseURL: hs.URL, UserAgent: useragent.String("test", "")}
		p, err := c.User(context.Background(), "a")
		hs.Close()
		if err != nil || p.Flag != want {
			t.Errorf("%s: flag %q (%v), want %q", body, p.Flag, err, want)
		}
	}
}

// The real Lichess, once, when asked for: ERICSCASTLE_LIVE=1 go test -run Live ./internal/lichess/
func TestLive(t *testing.T) {
	if os.Getenv("ERICSCASTLE_LIVE") != "1" {
		t.Skip("ERICSCASTLE_LIVE=1 asks the real lichess.org")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	c := &Client{UserAgent: useragent.String("dev", ""), OnWait: func(d time.Duration) { t.Logf("429: waiting %v", d) }}
	p, err := c.User(ctx, "z_sl")
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("User: %+v", p)
	n, skipped, prev := 0, 0, int64(0)
	err = c.Games(ctx, "z_sl", GamesOptions{Max: 30}, func(s Synced) error {
		n++
		if s.CreatedAt < prev {
			t.Errorf("%s: created %d, before the game before it", s.ID, s.CreatedAt)
		}
		prev = s.CreatedAt
		if s.Skip != "" {
			skipped++
			t.Logf("%s: skipped (%s)", s.ID, s.Skip)
			return nil
		}
		games, errs := pgn.Parse(s.PGN)
		if len(games) != 1 || len(errs) != 0 {
			t.Errorf("%s: %d games, %v", s.ID, len(games), errs)
			return nil
		}
		g := games[0]
		if g.ID() != "li-"+s.ID || g.Tags.Get("EricsCastleRated") == "" || g.Tags.Get("EricsCastleSource") != "lichess:z_sl" {
			t.Errorf("%s: id %s tags %v", s.ID, g.ID(), g.Tags)
		}
		if n <= 3 || n == 30 {
			t.Logf("%s %s %s–%s %s %s %s (%d plies, clock %v, ending %q, tournament %q)", s.ID, time.UnixMilli(s.CreatedAt).UTC().Format(time.DateTime),
				g.Tags.Get("White"), g.Tags.Get("Black"), g.Tags.Get("Result"), g.Tags.Get("Variant"), g.Tags.Get("TimeControl"),
				len(g.Plies), len(g.Plies) > 0 && g.Plies[0].Clock != nil, g.Tags.Get("EricsCastleEnding"), g.Tags.Get("EricsCastleTournament"))
		}
		return nil
	})
	if err != nil || n != 30 {
		t.Errorf("Games: %d games, %v", n, err)
	}
	t.Logf("%d games, %d skipped", n, skipped)
}
