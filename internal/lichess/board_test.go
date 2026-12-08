package lichess

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"ericscastle/internal/pgn"
)

func boardServer(t *testing.T, body func(w http.ResponseWriter, r *http.Request)) *httptest.Server {
	t.Helper()
	hs := httptest.NewServer(http.HandlerFunc(body))
	t.Cleanup(hs.Close)
	return hs
}

// The game stream hands over gameFull, gameState and opponentGone; keep-alives and chat lines are passed over.
func TestGameStream(t *testing.T) {
	lines := []string{
		"\n",
		`{"type":"gameFull","id":"qf9BRm9Q","variant":{"key":"standard"},"speed":"rapid","perf":{"name":"Rapid"},"rated":true,"createdAt":123,"white":{"id":"z_sl","name":"Z_sl","title":"FM","rating":1900,"provisional":false},"black":{"aiLevel":3},"initialFen":"startpos","clock":{"initial":480000,"increment":0},"state":{"type":"gameState","moves":"","wtime":480000,"btime":480000,"winc":0,"binc":0,"status":"started"}}`,
		"\n",
		`{"type":"gameState","moves":"e2e4 e7e5","wtime":478000,"btime":477000,"winc":2,"binc":1,"status":"mate","winner":"white","wdraw":true,"btakeback":true}`,
		`{"type":"gameState","moves":"e2e4","wtime":480000,"btime":480000,"winc":0,"binc":0,"status":"started","expiration":{"idleMillis":4200,"millisToMove":25000}}`,
		`{"type":"chatLine","username":"Rival","text":"hi"}`,
		`{"type":"opponentGone","gone":true,"claimWinInSeconds":10}`,
	}
	var req *http.Request
	hs := boardServer(t, func(w http.ResponseWriter, r *http.Request) {
		req = r
		w.Header().Set("Content-Type", "application/x-ndjson")
		for _, l := range lines {
			w.Write([]byte(l + "\n"))
			w.(http.Flusher).Flush()
		}
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	var got []GameEvent
	if err := c.GameStream(context.Background(), "qf9BRm9Q", func(e GameEvent) error { got = append(got, e); return nil }); err != nil {
		t.Fatal(err)
	}
	if len(got) != 4 {
		t.Fatalf("%d events: %+v", len(got), got)
	}
	f := got[0].Full
	if got[0].Type != "gameFull" || f == nil || f.ID != "qf9BRm9Q" || f.Variant.Key != "standard" || f.Speed != "rapid" || f.Perf.Name != "Rapid" ||
		!f.Rated || f.White.Name != "Z_sl" || f.White.Title != "FM" || f.White.Rating != 1900 || f.Black.AILevel != 3 ||
		f.InitialFEN != "startpos" || f.Clock == nil || f.Clock.Initial != 480000 || f.State.Status != "started" {
		t.Errorf("gameFull = %+v", got[0])
	}
	st := got[1].State
	if got[1].Type != "gameState" || st == nil || st.Moves != "e2e4 e7e5" || st.WTime != 478000 || st.BTime != 477000 ||
		st.WInc != 2 || st.BInc != 1 || !st.WDraw || !st.BTakeback || st.BDraw || st.Status != "mate" || st.Winner != "white" {
		t.Errorf("gameState = %+v", got[1])
	}
	if st.Expiration != nil || got[0].Full.State.Expiration != nil {
		t.Errorf("a state without expiration has one: %+v", st.Expiration)
	}
	if e := got[2].State.Expiration; got[2].Type != "gameState" || e == nil || e.IdleMillis != 4200 || e.MillisToMove != 25000 {
		t.Errorf("expiration = %+v", e)
	}
	if g := got[3].Gone; got[3].Type != "opponentGone" || g == nil || !g.Gone || g.ClaimWinInSeconds != 10 {
		t.Errorf("opponentGone = %+v", got[3])
	}
	if req.Method != http.MethodGet || req.URL.Path != "/api/board/game/stream/qf9BRm9Q" ||
		req.Header.Get("Authorization") != "Bearer secret" || req.Header.Get("Accept") != "application/x-ndjson" ||
		req.Header.Get("User-Agent") != "EricsCastle/test" {
		t.Errorf("request: %s %s %v", req.Method, req.URL, req.Header)
	}

	// no token: nothing is asked
	if err := (&Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test"}).GameStream(context.Background(), "qf9BRm9Q", func(GameEvent) error { return nil }); err == nil {
		t.Error("no token: no error")
	}
}

// A game stream that sends nothing is dropped after the idle time; a keep-alive keeps it.
func TestGameStreamIdle(t *testing.T) {
	hs := boardServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-ndjson")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret", idle: 60 * time.Millisecond}
	if err := c.GameStream(context.Background(), "qf9BRm9Q", func(GameEvent) error { return nil }); !errors.Is(err, ErrIdle) {
		t.Errorf("silent stream: %v, want ErrIdle", err)
	}

	hs2 := boardServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-ndjson")
		for range 4 {
			w.Write([]byte("\n"))
			w.(http.Flusher).Flush()
			time.Sleep(20 * time.Millisecond)
		}
	})
	c = &Client{BaseURL: hs2.URL, UserAgent: "EricsCastle/test", Token: "secret", idle: 60 * time.Millisecond}
	if err := c.GameStream(context.Background(), "qf9BRm9Q", func(GameEvent) error { return nil }); err != nil {
		t.Errorf("kept alive: %v", err)
	}
}

func TestGameStreamErrors(t *testing.T) {
	for _, c := range []struct {
		code int
		want error
	}{
		{http.StatusUnauthorized, ErrUnauthorized},
		{http.StatusNotFound, ErrNoGame},
		{http.StatusTooManyRequests, ErrBusy},
	} {
		hs := boardServer(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(c.code) })
		cl := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
		if err := cl.GameStream(context.Background(), "qf9BRm9Q", func(GameEvent) error { return nil }); !errors.Is(err, c.want) {
			t.Errorf("%d: %v, want %v", c.code, err, c.want)
		}
	}
}

// Each action goes to its Lichess route as a POST, with the id escaped and offeringDraw where it applies.
func TestBoardActions(t *testing.T) {
	var got []*http.Request
	hs := boardServer(t, func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r)
		w.Write([]byte(`{"ok":true}`))
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	ctx := context.Background()
	steps := []struct {
		call func() error
		path string
	}{
		{func() error { return c.BoardMove(ctx, "qf9BRm9Q", "e2e4", false) }, "/api/board/game/qf9BRm9Q/move/e2e4"},
		{func() error { return c.BoardMove(ctx, "qf9BRm9Q", "e7e8q", true) }, "/api/board/game/qf9BRm9Q/move/e7e8q"},
		{func() error { return c.BoardResign(ctx, "qf9BRm9Q") }, "/api/board/game/qf9BRm9Q/resign"},
		{func() error { return c.BoardAbort(ctx, "qf9BRm9Q") }, "/api/board/game/qf9BRm9Q/abort"},
		{func() error { return c.BoardDraw(ctx, "qf9BRm9Q", true) }, "/api/board/game/qf9BRm9Q/draw/yes"},
		{func() error { return c.BoardDraw(ctx, "qf9BRm9Q", false) }, "/api/board/game/qf9BRm9Q/draw/no"},
		{func() error { return c.BoardTakeback(ctx, "qf9BRm9Q", true) }, "/api/board/game/qf9BRm9Q/takeback/yes"},
		{func() error { return c.BoardTakeback(ctx, "qf9BRm9Q", false) }, "/api/board/game/qf9BRm9Q/takeback/no"},
		{func() error { return c.BoardClaimVictory(ctx, "qf9BRm9Q") }, "/api/board/game/qf9BRm9Q/claim-victory"},
		{func() error { return c.BoardClaimDraw(ctx, "qf9BRm9Q") }, "/api/board/game/qf9BRm9Q/claim-draw"},
	}
	for i, st := range steps {
		if err := st.call(); err != nil {
			t.Fatalf("%s: %v", st.path, err)
		}
		r := got[i]
		if r.Method != http.MethodPost || r.URL.Path != st.path {
			t.Errorf("asked %s %s, want POST %s", r.Method, r.URL.Path, st.path)
		}
		if r.Header.Get("Authorization") != "Bearer secret" {
			t.Errorf("%s: no bearer", st.path)
		}
		offering := r.URL.Query().Get("offeringDraw")
		if st.path == "/api/board/game/qf9BRm9Q/move/e7e8q" && offering != "true" {
			t.Errorf("offeringDraw = %q", offering)
		}
		if st.path != "/api/board/game/qf9BRm9Q/move/e7e8q" && offering != "" {
			t.Errorf("%s: offeringDraw = %q", st.path, offering)
		}
	}
}

// A refused action is a RefusedError with Lichess's words; a bad move is refused before any request.
func TestBoardActionErrors(t *testing.T) {
	asked := 0
	hs := boardServer(t, func(w http.ResponseWriter, r *http.Request) {
		asked++
		w.WriteHeader(http.StatusBadRequest)
		w.Write([]byte(`{"error":"Not your turn, or game already over"}`))
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	err := c.BoardMove(context.Background(), "qf9BRm9Q", "e2e4", false)
	var refused *RefusedError
	if !errors.As(err, &refused) || refused.Why != "Not your turn, or game already over" {
		t.Errorf("400: %v (%+v)", err, refused)
	}
	if asked != 1 {
		t.Errorf("asked %d times, want 1", asked)
	}

	// no error text in the body: the status's own words
	hs2 := boardServer(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusBadRequest) })
	c2 := &Client{BaseURL: hs2.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	if err := c2.BoardResign(context.Background(), "qf9BRm9Q"); !errors.As(err, &refused) || refused.Why != "400 Bad Request" {
		t.Errorf("400 without a body: %v", err)
	}

	// a bad move: refused here, nothing sent
	before := asked
	if err := c.BoardMove(context.Background(), "qf9BRm9Q", "e2e9", false); err == nil {
		t.Error("e2e9: no error")
	}
	if err := c.BoardMove(context.Background(), "qf9BRm9Q", "e2e4x", false); err == nil {
		t.Error("e2e4x: no error")
	}
	if asked != before {
		t.Errorf("a bad move was sent (%d requests)", asked-before)
	}
}

// ExportGame asks for one id and saves it as the account's game (the source tag the index reads).
func TestExportGame(t *testing.T) {
	rec := map[string]any{"id": "abcdefgh", "createdAt": 1000, "variant": "standard", "rated": true, "status": "resign", "winner": "white",
		"pgn": "[Event \"Test\"]\n[Site \"https://lichess.org/abcdefgh\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 1-0\n"}
	var body string
	hs := boardServer(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		body = string(b)
		w.Header().Set("Content-Type", "application/x-ndjson")
		json.NewEncoder(w).Encode(rec)
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	g, ok, err := c.ExportGame(context.Background(), "abcdefgh", "Z_SL")
	if err != nil || !ok || g.ID != "abcdefgh" {
		t.Fatalf("ExportGame: %+v %v %v", g, ok, err)
	}
	if body != "abcdefgh" {
		t.Errorf("body = %q", body)
	}
	games, _ := pgn.Parse(g.PGN)
	if len(games) != 1 || games[0].Tags.Get("EricsCastleSource") != "lichess:z_sl" {
		t.Errorf("the game made: %v", games)
	}

	// Lichess doesn't return it
	hs2 := boardServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-ndjson")
	})
	c2 := &Client{BaseURL: hs2.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	if _, ok, err := c2.ExportGame(context.Background(), "abcdefgh", "Z_sl"); ok || err != nil {
		t.Errorf("not returned: %v %v, want false and no error", ok, err)
	}
}
