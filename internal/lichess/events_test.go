package lichess

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// eventLines is a fake event stream: keep-alives, a game started, a challenge, something unknown, the game finished.
var eventLines = []string{
	"\n",
	`{"type":"gameStart","game":{"gameId":"qf9BRm9Q","fullId":"qf9BRm9Qabcd","color":"white","speed":"bullet","perf":"bullet","rated":false,"source":"ai","variant":"standard","fen":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1","compat":{"board":false,"bot":false},"opponent":{"id":null,"username":"Stockfish level 1","ai":1},"status":{"id":20,"name":"started"}}}`,
	`{"type":"challenge","challenge":{"id":"abc123","speed":"rapid","url":"https://lichess.org/abc123"}}`,
	`{"type":"someNewType","whatever":true}`,
	`{"type":"gameFinish","game":{"gameId":"qf9BRm9Q","status":{"id":30,"name":"mate"},"winner":"black"}}`,
}

func eventsServer(t *testing.T, body func(w http.ResponseWriter, r *http.Request)) *httptest.Server {
	t.Helper()
	hs := httptest.NewServer(http.HandlerFunc(body))
	t.Cleanup(hs.Close)
	return hs
}

func TestEvents(t *testing.T) {
	var req *http.Request
	hs := eventsServer(t, func(w http.ResponseWriter, r *http.Request) {
		req = r
		w.Header().Set("Content-Type", "application/x-ndjson")
		for _, l := range eventLines {
			w.Write([]byte(l + "\n"))
			w.(http.Flusher).Flush()
		}
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	var got []Event
	if err := c.Events(context.Background(), func(e Event) error { got = append(got, e); return nil }); err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 { // the unknown type is passed over
		t.Fatalf("%d events: %+v", len(got), got)
	}
	g := got[0]
	if g.Type != "gameStart" || g.Game == nil || g.Game.GameID != "qf9BRm9Q" || g.Game.FullID != "qf9BRm9Qabcd" || g.Game.Color != "white" ||
		g.Game.Speed != "bullet" || g.Game.Rated || g.Game.Opponent.Username != "Stockfish level 1" || g.Game.Opponent.AI != 1 ||
		g.Game.Status.Name != "started" || g.Game.Compat.Board {
		t.Errorf("gameStart = %+v", g)
	}
	if ch := got[1]; ch.Type != "challenge" || ch.Challenge == nil || ch.Challenge.ID != "abc123" || ch.Game != nil {
		t.Errorf("challenge = %+v (%+v)", ch, ch.Challenge)
	}
	if f := got[2]; f.Type != "gameFinish" || f.Game == nil || f.Game.GameID != "qf9BRm9Q" || f.Game.Status.Name != "mate" {
		t.Errorf("gameFinish = %+v", f)
	}
	if req.Header.Get("Authorization") != "Bearer secret" || req.Header.Get("User-Agent") != "EricsCastle/test" ||
		req.Header.Get("Accept") != "application/x-ndjson" || req.URL.Path != "/api/stream/event" {
		t.Errorf("request: %s %s %v", req.Method, req.URL, req.Header)
	}

	// no token: nothing is asked
	if err := (&Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test"}).Events(context.Background(), func(Event) error { return nil }); err == nil {
		t.Error("no token: no error")
	}
}

// A stream that sends nothing is dropped after the idle time (four missed keep-alives); a keep-alive keeps it.
func TestEventsIdle(t *testing.T) {
	hs := eventsServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-ndjson")
		w.(http.Flusher).Flush()
		<-r.Context().Done() // nothing more, ever
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret", idle: 60 * time.Millisecond}
	start := time.Now()
	if err := c.Events(context.Background(), func(Event) error { return nil }); !errors.Is(err, ErrIdle) {
		t.Errorf("silent stream: %v, want ErrIdle", err)
	}
	if d := time.Since(start); d > 5*time.Second {
		t.Errorf("idle drop took %v", d)
	}

	// keep-alives every 20 ms for longer than the idle time: no drop, then the stream closes.
	hs2 := eventsServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-ndjson")
		for range 6 {
			w.Write([]byte("\n"))
			w.(http.Flusher).Flush()
			select {
			case <-r.Context().Done():
				return
			case <-time.After(20 * time.Millisecond):
			}
		}
	})
	c = &Client{BaseURL: hs2.URL, UserAgent: "EricsCastle/test", Token: "secret", idle: 60 * time.Millisecond}
	if err := c.Events(context.Background(), func(Event) error { return nil }); err != nil {
		t.Errorf("kept alive: %v", err)
	}
}

func TestEventsErrors(t *testing.T) {
	// 401 with a token
	hs := eventsServer(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusUnauthorized) })
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	if err := c.Events(context.Background(), func(Event) error { return nil }); !errors.Is(err, ErrUnauthorized) {
		t.Errorf("401: %v, want ErrUnauthorized", err)
	}
	// 429
	hs = eventsServer(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusTooManyRequests) })
	c = &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	if err := c.Events(context.Background(), func(Event) error { return nil }); !errors.Is(err, ErrBusy) {
		t.Errorf("429: %v, want ErrBusy", err)
	}
	// fn's error stops it
	hs = eventsServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(eventLines[1] + "\n"))
		w.(http.Flusher).Flush()
	})
	c = &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	stop := errors.New("stop")
	if err := c.Events(context.Background(), func(Event) error { return stop }); err != stop {
		t.Errorf("fn's error: %v", err)
	}
	// cancelled
	hs = eventsServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	})
	c = &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	ctx, cancel := context.WithCancel(context.Background())
	go func() { time.Sleep(30 * time.Millisecond); cancel() }()
	if err := c.Events(ctx, func(Event) error { return nil }); !errors.Is(err, context.Canceled) {
		t.Errorf("cancelled: %v", err)
	}
}

func TestPlaying(t *testing.T) {
	var req *http.Request
	hs := eventsServer(t, func(w http.ResponseWriter, r *http.Request) {
		req = r
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"nbMyTurn":1,"nowPlaying":[{"gameId":"qf9BRm9Q","fullId":"qf9BRm9Qabcd","color":"black","speed":"correspondence","perf":"correspondence","rated":true,"source":"friend","variant":"standard","isMyTurn":true,"opponent":{"id":"z_sl","username":"Z_sl","rating":1900},"compat":{"board":true,"bot":false}}]}`))
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	games, err := c.Playing(context.Background())
	if err != nil || len(games) != 1 {
		t.Fatalf("Playing: %v %v", games, err)
	}
	g := games[0]
	if g.GameID != "qf9BRm9Q" || g.FullID != "qf9BRm9Qabcd" || g.Color != "black" || g.Speed != "correspondence" || !g.Rated ||
		!g.Compat.Board || g.Compat.Bot || g.Opponent.Username != "Z_sl" || g.Opponent.Rating != 1900 {
		t.Errorf("game = %+v", g)
	}
	if req.URL.Path != "/api/account/playing" || req.URL.Query().Get("nb") != "50" ||
		req.Header.Get("Authorization") != "Bearer secret" || req.Header.Get("User-Agent") != "EricsCastle/test" {
		t.Errorf("request: %s %v", req.URL, req.Header)
	}

	hs2 := eventsServer(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusTooManyRequests) })
	c = &Client{BaseURL: hs2.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	if _, err := c.Playing(context.Background()); !errors.Is(err, ErrBusy) {
		t.Errorf("429: %v, want ErrBusy", err)
	}
	if _, err := (&Client{BaseURL: hs2.URL, UserAgent: "EricsCastle/test"}).Playing(context.Background()); err == nil {
		t.Error("no token: no error")
	}
}

// Lichess's own challenge lines: the variant an object, a null title read as "", a clock or days per turn, compat
// beside the challenge, and a declined challenge with its reason and key.
func TestChallengeRealShape(t *testing.T) {
	clock := `{"type":"challenge","challenge":{"id":"H5R5b2vN","url":"https://lichess.org/H5R5b2vN","status":"created",` +
		`"challenger":{"id":"rival","name":"Rival","title":null,"rating":1800,"provisional":false,"online":true},` +
		`"destUser":{"id":"z_sl","name":"Z_sl","rating":1900,"provisional":false,"online":true},` +
		`"variant":{"key":"standard","name":"Standard","short":"Std"},"rated":true,"speed":"rapid",` +
		`"timeControl":{"type":"clock","limit":600,"increment":5,"show":"10+5"},"color":"random","finalColor":"white",` +
		`"perf":{"icon":"x","name":"Rapid"},"direction":"in"},"compat":{"bot":false,"board":true}}`
	var e Event
	if err := json.Unmarshal([]byte(clock), &e); err != nil {
		t.Fatal(err)
	}
	ch := e.Challenge
	if e.Type != "challenge" || ch == nil || ch.ID != "H5R5b2vN" || ch.Variant != "standard" || ch.Challenger.Name != "Rival" ||
		ch.Challenger.Title != "" || ch.DestUser == nil || ch.DestUser.Name != "Z_sl" || !ch.Rated || ch.Speed != "rapid" ||
		ch.TimeControl.Type != "clock" || ch.TimeControl.Limit != 600 || ch.TimeControl.Increment != 5 ||
		ch.Color != "random" || ch.FinalColor != "white" || ch.Direction != "in" || !e.Compat.Board || e.Compat.Bot || ch.Open {
		t.Errorf("clock challenge = %+v, compat %+v", ch, e.Compat)
	}

	corr := `{"type":"challenge","challenge":{"id":"corr1234","variant":{"key":"standard","name":"Standard"},` +
		`"speed":"correspondence","timeControl":{"type":"correspondence","daysPerTurn":3},"direction":"out",` +
		`"destUser":{"id":"rival","name":"Rival"}}}`
	if err := json.Unmarshal([]byte(corr), &e); err != nil {
		t.Fatal(err)
	}
	if ch := e.Challenge; ch == nil || ch.TimeControl.Type != "correspondence" || ch.TimeControl.DaysPerTurn != 3 || ch.Direction != "out" {
		t.Errorf("correspondence challenge = %+v", ch)
	}

	declined := `{"type":"challengeDeclined","challenge":{"id":"H5R5b2vN","speed":"rapid",` +
		`"declineReason":"I'm not accepting challenges at the moment.","declineReasonKey":"generic"}}`
	if err := json.Unmarshal([]byte(declined), &e); err != nil {
		t.Fatal(err)
	}
	if ch := e.Challenge; e.Type != "challengeDeclined" || ch == nil || ch.DeclineReasonKey != "generic" ||
		ch.DeclineReason != "I'm not accepting challenges at the moment." {
		t.Errorf("declined challenge = %+v", ch)
	}
}

// Lichess's own lines carry the variant as an object (and a null opponent id for the AI): they must read, or the
// stream breaks on every game event and reconnects for ever.
func TestEventRealShape(t *testing.T) {
	line := `{"type":"gameStart","game":{"fullId":"vDBagVrzxlAY","gameId":"vDBagVrz","fen":"r1bqk2r/pppp1ppp/2n2n2/1Bb1p3/4P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 4 5","color":"white","lastMove":"f8c5","source":"ai","status":{"id":20,"name":"started"},"variant":{"key":"standard","name":"Standard"},"speed":"rapid","perf":"rapid","rated":false,"hasMoved":true,"opponent":{"id":null,"username":"Stockfish level 1","ai":1},"isMyTurn":true,"secondsLeft":518,"rating":1500,"compat":{"bot":false,"board":true},"id":"vDBagVrz"}}`
	var e Event
	if err := json.Unmarshal([]byte(line), &e); err != nil {
		t.Fatal(err)
	}
	g := e.Game
	if e.Type != "gameStart" || g == nil || g.GameID != "vDBagVrz" || g.Variant != "standard" || !g.Compat.Board || g.Opponent.AI != 1 || g.Speed != "rapid" {
		t.Errorf("read %+v", g)
	}
	var playing struct {
		NowPlaying []EventGame `json:"nowPlaying"`
	}
	if err := json.Unmarshal([]byte(`{"nowPlaying":[{"gameId":"a","variant":{"key":"chess960","name":"Chess960"}},{"gameId":"b","variant":"standard"}]}`), &playing); err != nil {
		t.Fatal(err)
	}
	if playing.NowPlaying[0].Variant != "chess960" || playing.NowPlaying[1].Variant != "standard" {
		t.Errorf("variants %q %q", playing.NowPlaying[0].Variant, playing.NowPlaying[1].Variant)
	}
}
