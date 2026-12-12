package lichess

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

// The challenge and seek forms, the held answers, and the speed rules (M6 Step 5).

func challengeServer(t *testing.T, body func(w http.ResponseWriter, r *http.Request)) *httptest.Server {
	t.Helper()
	hs := httptest.NewServer(http.HandlerFunc(body))
	t.Cleanup(hs.Close)
	return hs
}

func formOf(t *testing.T, r *http.Request) url.Values {
	t.Helper()
	if err := r.ParseForm(); err != nil {
		t.Fatal(err)
	}
	return r.PostForm
}

// A real-time seek sends Lichess's form and holds the answer open; its end is Wait's "" with no error.
func TestSeekRealTime(t *testing.T) {
	var req *http.Request
	var form url.Values
	hs := challengeServer(t, func(w http.ResponseWriter, r *http.Request) {
		req, form = r, formOf(t, r)
		w.Header().Set("Content-Type", "application/x-ndjson")
		w.Write([]byte("\n")) // a keep-alive
		w.(http.Flusher).Flush()
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	h, id, err := c.Seek(context.Background(), SeekOptions{Limit: 600, Increment: 5, Rated: true, Color: "white", RatingRange: "1500-1800"})
	if err != nil || h == nil || id != "" {
		t.Fatalf("Seek: %v %v %v", h, id, err)
	}
	if done, err := h.Wait(); done != "" || err != nil {
		t.Errorf("Wait = %q %v, want the stream's end", done, err)
	}
	if req.Method != http.MethodPost || req.URL.Path != "/api/board/seek" || req.Header.Get("Accept") != "application/x-ndjson" ||
		req.Header.Get("Content-Type") != "application/x-www-form-urlencoded" || req.Header.Get("Authorization") != "Bearer secret" {
		t.Errorf("request: %s %s %v", req.Method, req.URL, req.Header)
	}
	want := url.Values{"rated": {"true"}, "time": {"10"}, "increment": {"5"}, "color": {"white"}, "ratingRange": {"1500-1800"}}
	if form.Encode() != want.Encode() {
		t.Errorf("form = %v, want %v", form, want)
	}
}

// The time is in minutes without trailing zeros.
func TestSeekMinutes(t *testing.T) {
	for _, c := range []struct {
		seconds int
		want    string
	}{{600, "10"}, {30, "0.5"}, {45, "0.75"}, {0, "0"}, {90, "1.5"}} {
		if got := Minutes(c.seconds); got != c.want {
			t.Errorf("Minutes(%d) = %q, want %q", c.seconds, got, c.want)
		}
	}
}

// A correspondence seek is answered at once with its id, and nothing is held.
func TestSeekCorrespondence(t *testing.T) {
	var form url.Values
	hs := challengeServer(t, func(w http.ResponseWriter, r *http.Request) {
		form = formOf(t, r)
		w.Write([]byte(`{"id":"seek1234"}`))
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	h, id, err := c.Seek(context.Background(), SeekOptions{Days: 3, Rated: true})
	if err != nil || h != nil || id != "seek1234" {
		t.Fatalf("Seek: %v %q %v", h, id, err)
	}
	if form.Get("days") != "3" || form.Get("rated") != "true" || form.Has("time") {
		t.Errorf("form = %v", form)
	}
}

// A held answer that is silent for the idle time is dropped as ErrIdle; Close cancels it.
func TestHoldIdleAndClose(t *testing.T) {
	hs := challengeServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-ndjson")
		w.(http.Flusher).Flush()
		<-r.Context().Done() // nothing more, ever
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret", idle: 60 * time.Millisecond}
	h, _, err := c.Seek(context.Background(), SeekOptions{Limit: 600})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.Wait(); !errors.Is(err, ErrIdle) {
		t.Errorf("silent hold: %v, want ErrIdle", err)
	}

	hs2 := challengeServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-ndjson")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	})
	c = &Client{BaseURL: hs2.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	h, _, err = c.Seek(context.Background(), SeekOptions{Limit: 600})
	if err != nil {
		t.Fatal(err)
	}
	h.Close()
	if _, err := h.Wait(); err == nil {
		t.Error("a closed hold ended with no error")
	}
}

// A 400 is Lichess's refusal, 401 the token, 429 busy, and no token asks nothing.
func TestSeekErrors(t *testing.T) {
	for _, c := range []struct {
		code int
		want error
	}{{http.StatusBadRequest, &RefusedError{}}, {http.StatusUnauthorized, ErrUnauthorized}, {http.StatusTooManyRequests, ErrBusy}} {
		hs := challengeServer(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(c.code)
			w.Write([]byte(`{"error":"Too short"}`))
		})
		cl := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
		_, _, err := cl.Seek(context.Background(), SeekOptions{Limit: 600})
		var refused *RefusedError
		switch {
		case c.code == http.StatusBadRequest:
			if !errors.As(err, &refused) || refused.Why != "Too short" {
				t.Errorf("400: %v", err)
			}
		case !errors.Is(err, c.want):
			t.Errorf("%d: %v, want %v", c.code, err, c.want)
		}
	}
	if _, _, err := (&Client{UserAgent: "EricsCastle/test"}).Seek(context.Background(), SeekOptions{Limit: 600}); err == nil {
		t.Error("no token: no error")
	}
}

// A challenge's answer's first line is the challenge (bare or wrapped), then its hold gives the done line.
func TestChallengeFirstLineAndDone(t *testing.T) {
	for _, first := range []string{
		`{"id":"abc123","speed":"rapid","direction":"out"}`,
		`{"challenge":{"id":"abc123","speed":"rapid","direction":"out"}}`,
	} {
		var form url.Values
		hs := challengeServer(t, func(w http.ResponseWriter, r *http.Request) {
			form = formOf(t, r)
			w.Header().Set("Content-Type", "application/x-ndjson")
			w.Write([]byte("\n" + first + "\n"))
			w.(http.Flusher).Flush()
			w.Write([]byte(`{"done":"accepted"}` + "\n"))
			w.(http.Flusher).Flush()
		})
		c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
		ch, h, err := c.Challenge(context.Background(), "Rival", ChallengeOptions{Limit: 600, Increment: 5, Rated: true, Color: "black"})
		if err != nil || h == nil || ch.ID != "abc123" || ch.Speed != "rapid" {
			t.Fatalf("Challenge: %+v %v %v", ch, h, err)
		}
		if done, err := h.Wait(); done != "accepted" || err != nil {
			t.Errorf("Wait = %q %v", done, err)
		}
		want := url.Values{"rated": {"true"}, "color": {"black"}, "clock.limit": {"600"}, "clock.increment": {"5"}, "keepAliveStream": {"true"}}
		if form.Encode() != want.Encode() {
			t.Errorf("form = %v, want %v", form, want)
		}
	}
}

// A correspondence challenge is answered once: the challenge, no hold.
func TestChallengeCorrespondence(t *testing.T) {
	var form url.Values
	hs := challengeServer(t, func(w http.ResponseWriter, r *http.Request) {
		form = formOf(t, r)
		w.Write([]byte(`{"id":"corr1234","direction":"out","timeControl":{"type":"correspondence","daysPerTurn":3}}`))
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	ch, h, err := c.Challenge(context.Background(), "Rival", ChallengeOptions{Days: 3, Rated: true})
	if err != nil || h != nil || ch.ID != "corr1234" || ch.TimeControl.DaysPerTurn != 3 {
		t.Fatalf("Challenge: %+v %v %v", ch, h, err)
	}
	if form.Get("days") != "3" || form.Has("clock.limit") || form.Has("keepAliveStream") {
		t.Errorf("form = %v", form)
	}
}

// The AI game's form has the level, the clock and the colour, and its id is the game's.
func TestChallengeAI(t *testing.T) {
	var form url.Values
	hs := challengeServer(t, func(w http.ResponseWriter, r *http.Request) {
		form = formOf(t, r)
		w.WriteHeader(http.StatusCreated)
		w.Write([]byte(`{"id":"ai123456","speed":"rapid"}`))
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	id, err := c.ChallengeAI(context.Background(), 4, ChallengeOptions{Limit: 600, Increment: 5, Color: "white"})
	if err != nil || id != "ai123456" {
		t.Fatalf("ChallengeAI: %q %v", id, err)
	}
	want := url.Values{"level": {"4"}, "clock.limit": {"600"}, "clock.increment": {"5"}, "color": {"white"}}
	if form.Encode() != want.Encode() {
		t.Errorf("form = %v, want %v", form, want)
	}
}

// Accept, cancel and decline go to their routes; a decline carries its reason.
func TestChallengeActions(t *testing.T) {
	var paths []string
	var forms []url.Values
	hs := challengeServer(t, func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		forms = append(forms, formOf(t, r))
		w.Write([]byte(`{"ok":true}`))
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	ctx := context.Background()
	if err := c.AcceptChallenge(ctx, "abc123"); err != nil {
		t.Fatal(err)
	}
	if err := c.CancelChallenge(ctx, "abc123"); err != nil {
		t.Fatal(err)
	}
	if err := c.DeclineChallenge(ctx, "abc123", "later"); err != nil {
		t.Fatal(err)
	}
	want := []string{"/api/challenge/abc123/accept", "/api/challenge/abc123/cancel", "/api/challenge/abc123/decline"}
	for i, p := range want {
		if paths[i] != p {
			t.Errorf("asked %s, want %s", paths[i], p)
		}
	}
	if forms[2].Get("reason") != "later" {
		t.Errorf("decline form = %v", forms[2])
	}

	// a 404 is no such challenge
	hs404 := challengeServer(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNotFound) })
	c404 := &Client{BaseURL: hs404.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	if err := c404.AcceptChallenge(ctx, "gone"); !errors.Is(err, ErrNoChallenge) {
		t.Errorf("404: %v, want ErrNoChallenge", err)
	}
}

// GET /api/challenge gives the incoming and outgoing lists.
func TestChallenges(t *testing.T) {
	var req *http.Request
	hs := challengeServer(t, func(w http.ResponseWriter, r *http.Request) {
		req = r
		w.Write([]byte(`{"in":[{"id":"in1","direction":"in"}],"out":[{"id":"out1","direction":"out"}]}`))
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	in, out, err := c.Challenges(context.Background())
	if err != nil || len(in) != 1 || len(out) != 1 || in[0].ID != "in1" || out[0].ID != "out1" {
		t.Fatalf("Challenges: %v %v %v", in, out, err)
	}
	if req.Method != http.MethodGet || req.URL.Path != "/api/challenge" || req.Header.Get("Authorization") != "Bearer secret" {
		t.Errorf("request: %s %s %v", req.Method, req.URL, req.Header)
	}
	if _, _, err := (&Client{UserAgent: "EricsCastle/test"}).Challenges(context.Background()); err == nil {
		t.Error("no token: no error")
	}
}

// The contract's speed table, and Lichess's valid limits and days.
func TestSpeedRules(t *testing.T) {
	for _, c := range []struct {
		limit, inc, days int
		want             string
	}{
		{120, 1, 0, "bullet"},     // 2+1 = 160
		{60, 3, 0, "blitz"},       // 1+3 = 180
		{180, 0, 0, "blitz"},      // 3+0
		{420, 0, 0, "blitz"},      // 7+0
		{480, 0, 0, "rapid"},      // 8+0
		{1440, 0, 0, "rapid"},     // 24+0
		{1500, 0, 0, "classical"}, // 25+0
		{0, 5, 0, "blitz"},        // 0+5 = 200
		{420, 2, 0, "rapid"},      // 7+2 = 500
		{0, 0, 0, "ultraBullet"},
		{30, 0, 0, "bullet"},
		{0, 0, 1, "correspondence"},
	} {
		if got := Speed(c.limit, c.inc, c.days); got != c.want {
			t.Errorf("Speed(%d, %d, %d) = %q, want %q", c.limit, c.inc, c.days, got, c.want)
		}
	}
	for limit, want := range map[int]bool{
		0: true, 15: true, 30: true, 45: true, 90: true, 60: true, 180: true, 10800: true,
		1: false, 61: false, 120: true, 18000: false, -60: false,
	} {
		if got := ClockLimit(limit); got != want {
			t.Errorf("ClockLimit(%d) = %v, want %v", limit, got, want)
		}
	}
	for days, want := range map[int]bool{1: true, 2: true, 3: true, 5: true, 7: true, 10: true, 14: true, 0: false, 4: false, 15: false} {
		if got := DaysPerTurn(days); got != want {
			t.Errorf("DaysPerTurn(%d) = %v, want %v", days, got, want)
		}
	}
}

// The challenge's first line as Lichess sends it reads: the variant an object, a null title.
func TestChallengeReadsRealShape(t *testing.T) {
	line := `{"challenge":{"id":"H5R5b2vN","url":"https://lichess.org/H5R5b2vN","status":"created",` +
		`"challenger":{"id":"rival","name":"Rival","title":null,"rating":1800,"provisional":false,"online":true},` +
		`"destUser":{"id":"z_sl","name":"Z_sl"},"variant":{"key":"standard","name":"Standard","short":"Std"},` +
		`"rated":true,"speed":"rapid","timeControl":{"type":"clock","limit":600,"increment":5,"show":"10+5"}` +
		`,"color":"random","finalColor":"white","direction":"out"}}`
	br := newReader(line)
	ch, err := firstChallenge(br)
	if err != nil || ch.ID != "H5R5b2vN" || ch.Variant != "standard" || ch.Challenger.Title != "" ||
		ch.TimeControl.Limit != 600 || ch.DestUser == nil || ch.DestUser.Name != "Z_sl" {
		t.Fatalf("firstChallenge: %+v %v", ch, err)
	}
}

// newReader is a buffered reader over one string, for reading a line as a stream.
func newReader(s string) *bufio.Reader { return bufio.NewReader(strings.NewReader(s)) }

// An open challenge is made with the clock's form, and its answer's "open": {} reads as Open.
func TestCreateOpen(t *testing.T) {
	var form url.Values
	hs := challengeServer(t, func(w http.ResponseWriter, r *http.Request) {
		form = formOf(t, r)
		w.Write([]byte(`{"id":"open1234","url":"https://lichess.org/game/open1234","status":"created",` +
			`"challenger":null,"destUser":null,"variant":{"key":"standard","name":"Standard","short":"Std"},` +
			`"rated":false,"speed":"rapid","timeControl":{"type":"clock","limit":600,"increment":0,"show":"10+0"},` +
			`"color":"random","finalColor":"black","open":{},"urlWhite":"https://lichess.org/game/open1234?color=white",` +
			`"urlBlack":"https://lichess.org/game/open1234?color=black"}`))
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	ch, err := c.CreateOpen(context.Background(), ChallengeOptions{Limit: 600})
	if err != nil || !ch.Open || ch.ID != "open1234" || ch.FinalColor != "black" ||
		ch.URLWhite == "" || ch.URLBlack == "" || ch.Challenger.Name != "" || ch.DestUser != nil {
		t.Fatalf("CreateOpen: %+v %v", ch, err)
	}
	if form.Get("clock.limit") != "600" || form.Get("clock.increment") != "0" || form.Get("rated") != "false" {
		t.Errorf("form = %v", form)
	}
}

// Seating in an open challenge asks for the colour; a plain accept asks for none.
func TestAcceptChallengeAsColor(t *testing.T) {
	var reqs []*http.Request
	hs := challengeServer(t, func(w http.ResponseWriter, r *http.Request) {
		reqs = append(reqs, r)
		w.Write([]byte(`{"ok":true}`))
	})
	c := &Client{BaseURL: hs.URL, UserAgent: "EricsCastle/test", Token: "secret"}
	if err := c.AcceptChallengeAs(context.Background(), "open1234", "white"); err != nil {
		t.Fatal(err)
	}
	if err := c.AcceptChallenge(context.Background(), "abc123"); err != nil {
		t.Fatal(err)
	}
	if reqs[0].URL.Path != "/api/challenge/open1234/accept" || reqs[0].URL.Query().Get("color") != "white" {
		t.Errorf("seating: %s", reqs[0].URL)
	}
	if reqs[1].URL.Query().Has("color") {
		t.Errorf("a plain accept asked for a colour: %s", reqs[1].URL)
	}
}

// wireChallenge is a Challenge as Lichess writes it, for tests that need one.
func wireChallenge(id string) map[string]any {
	b, _ := json.Marshal(Challenge{ID: id, URL: "https://lichess.org/" + id, Speed: "rapid", Direction: "in",
		Variant: "standard", TimeControl: ChallengeTime{Type: "clock", Limit: 600, Increment: 0}})
	var m map[string]any
	json.Unmarshal(b, &m)
	m["variant"] = map[string]any{"key": "standard", "name": "Standard"}
	return m
}
