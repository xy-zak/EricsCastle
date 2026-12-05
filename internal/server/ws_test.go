package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"ericscastle/internal/engine/enginetest"
)

type wsMsg struct {
	T      string         `json:"t"`
	Engine map[string]any `json:"engine"`
	FEN    string         `json:"fen"`
	Depth  int            `json:"depth"`
	Reason string         `json:"reason"`
	Error  string         `json:"error"`
	Lines  []struct {
		MultiPV int      `json:"multipv"`
		UCI     []string `json:"uci"`
		SAN     []string `json:"san"`
		CP      *int     `json:"cp"`
		Mate    *int     `json:"mate"`
	} `json:"lines"`
	// the fair-play state
	Locked bool   `json:"locked"`
	Stream string `json:"stream"`
	Paused string `json:"paused"`
	Games  []struct {
		ID             string `json:"id"`
		URL            string `json:"url"`
		Speed          string `json:"speed"`
		Perf           string `json:"perf"`
		Rated          bool   `json:"rated"`
		Opponent       string `json:"opponent"`
		OpponentRating int    `json:"opponentRating"`
		AI             int    `json:"ai"`
		Color          string `json:"color"`
		Board          bool   `json:"board"`
		Clock          string `json:"clock"`
		Days           int    `json:"days"`
	} `json:"games"`
	// the live games
	Game      *boardView `json:"game"`
	GameID    string     `json:"gameId"`
	ID        string     `json:"id"`
	Analysing bool       `json:"analysing"`
	Opponent  string     `json:"opponent"`
	// the challenge lobby
	Challenge  *challengeView  `json:"challenge"`
	Challenges []challengeView `json:"challenges"`
	Seek       *seekView       `json:"seek"`
	Ended      string          `json:"ended"`
	Why        string          `json:"why"`
	ReasonKey  string          `json:"reasonKey"`
	Link       string          `json:"link"`
	Posted     string          `json:"posted"`
}

// dialWS opens the socket of s as a page of its own would (Origin = the server's address).
func dialWS(t *testing.T, s *Server) (*websocket.Conn, *httptest.Server) {
	t.Helper()
	hs := httptest.NewServer(s)
	t.Cleanup(hs.Close)
	return dialURL(t, hs), hs
}

func dialURL(t *testing.T, hs *httptest.Server) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(hs.URL, "http")+"/ws", &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": {hs.URL}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.CloseNow() })
	return c
}

// readLines waits for a live.info about fen with n lines (the first snapshots of a search have fewer).
func readLines(t *testing.T, c *websocket.Conn, fen string, n int) wsMsg {
	t.Helper()
	for {
		m := read(t, c, "live.info")
		if m.FEN == fen && len(m.Lines) == n {
			return m
		}
	}
}

// read waits for the next message of type typ (skipping others), at most a few seconds.
func read(t *testing.T, c *websocket.Conn, typ string) wsMsg {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		var m wsMsg
		if err := wsjson.Read(ctx, c, &m); err != nil {
			t.Fatalf("waiting for %s: %v", typ, err)
		}
		if m.T == typ {
			return m
		}
	}
}

func send(t *testing.T, c *websocket.Conn, v any) {
	t.Helper()
	if err := wsjson.Write(context.Background(), c, v); err != nil {
		t.Fatal(err)
	}
}

func TestWSHello(t *testing.T) {
	c, _ := dialWS(t, newTestServer(t))
	m := read(t, c, "hello")
	if m.Engine["state"] != "missing" {
		t.Errorf("hello = %+v", m)
	}
}

func TestWSRefusesOtherOrigins(t *testing.T) {
	hs := httptest.NewServer(newTestServer(t))
	defer hs.Close()
	url := "ws" + strings.TrimPrefix(hs.URL, "http") + "/ws"
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, res, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {"https://evil.example"}}})
	if err == nil || res == nil || res.StatusCode != http.StatusForbidden {
		t.Errorf("foreign origin: %v %v", res, err)
	}
	// DNS rebinding: a Host that isn't loopback is refused by guard before the socket opens.
	_, res, err = websocket.Dial(ctx, url, &websocket.DialOptions{Host: "attacker.example", HTTPHeader: http.Header{"Origin": {"http://attacker.example"}}})
	if err == nil || res == nil || res.StatusCode != http.StatusForbidden {
		t.Errorf("foreign host: %v %v", res, err)
	}
}

func TestWSLiveWithoutEngine(t *testing.T) {
	c, _ := dialWS(t, newTestServer(t))
	read(t, c, "hello")
	send(t, c, map[string]any{"t": "live.start", "fen": "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"})
	if m := read(t, c, "live.stopped"); m.Reason != "missing" || m.Error != "The engine isn't installed yet." || !strings.HasPrefix(m.FEN, "rnbqkbnr/") {
		t.Errorf("stopped = %+v", m)
	}
}

func TestWSLiveBadPosition(t *testing.T) {
	c, _ := dialWS(t, newEngineServer(t))
	read(t, c, "hello")
	send(t, c, map[string]any{"t": "live.start", "fen": "8/8/8/8/8/8/8/8 w - - 0 1"})
	if m := read(t, c, "live.stopped"); m.Reason != "error" || !strings.Contains(m.Error, "each side needs exactly one king") {
		t.Errorf("stopped = %+v", m)
	}
	// Junk and unknown types are ignored; the socket stays open.
	c.Write(context.Background(), websocket.MessageText, []byte("not json"))
	send(t, c, map[string]any{"t": "mystery"})
	send(t, c, map[string]any{"t": "live.start", "fen": "nonsense"})
	if m := read(t, c, "live.stopped"); m.Reason != "error" {
		t.Errorf("stopped = %+v", m)
	}
}

const afterE4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"

func TestWSLiveInfo(t *testing.T) {
	t.Setenv(enginetest.EnvDelay, "40ms") // a search that lasts a few seconds
	c, _ := dialWS(t, newEngineServer(t))
	read(t, c, "hello")
	send(t, c, map[string]any{"t": "live.start", "fen": afterE4, "multipv": 2})
	m := readLines(t, c, afterE4, 2)
	if m.Depth < 1 {
		t.Fatalf("info = %+v", m)
	}
	for i, l := range m.Lines {
		if l.MultiPV != i+1 || len(l.UCI) == 0 || len(l.SAN) != len(l.UCI) || l.CP == nil {
			t.Errorf("line %d = %+v", i, l)
			continue
		}
		// The fake scores its lines as good for the side to move; Black is to move, so White's view is negative.
		if *l.CP >= 0 {
			t.Errorf("line %d: cp %d isn't from White's point of view", i, *l.CP)
		}
	}
	// SAN for Black's reply: no piece letters for a pawn, and the moves replay.
	if l := m.Lines[0]; !strings.ContainsAny(l.SAN[0][:1], "abcdefghNBRQKO") {
		t.Errorf("SAN = %v", l.SAN)
	}
	// Throttled: snapshots come at most about 10 a second.
	start := time.Now()
	for range 5 {
		read(t, c, "live.info")
	}
	if d := time.Since(start); d < 400*time.Millisecond {
		t.Errorf("5 snapshots in %v: not throttled", d)
	}
	// live.stop: no more snapshots.
	send(t, c, map[string]any{"t": "live.stop"})
	time.Sleep(150 * time.Millisecond)
	ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
	defer cancel()
	var later wsMsg
	if err := wsjson.Read(ctx, c, &later); err == nil {
		t.Errorf("after live.stop: %+v", later)
	}
}

func TestWSLiveWhiteToMove(t *testing.T) {
	c, _ := dialWS(t, newEngineServer(t))
	read(t, c, "hello")
	start := "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
	send(t, c, map[string]any{"t": "live.start", "fen": start, "multipv": 9}) // at most 5
	m := readLines(t, c, start, 5)
	if m.Lines[0].CP == nil || *m.Lines[0].CP <= 0 {
		t.Errorf("info = %+v", m)
	}
	// A mate for Black, with Black to move: negative mate from White's view.
	send(t, c, map[string]any{"t": "live.start", "fen": "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2", "multipv": 1})
	m = readLines(t, c, "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2", 1)
	if l := m.Lines[0]; l.Mate == nil || *l.Mate != -1 || l.SAN[0] != "Qh4#" {
		t.Errorf("mate line = %+v", m.Lines)
	}
}

func TestWSLiveReplaced(t *testing.T) {
	s := newEngineServer(t)
	a, hs := dialWS(t, s)
	b := dialURL(t, hs)
	read(t, a, "hello")
	read(t, b, "hello")
	send(t, a, map[string]any{"t": "live.start", "fen": afterE4})
	read(t, a, "live.info")
	send(t, b, map[string]any{"t": "live.start", "fen": afterE4})
	if m := read(t, a, "live.stopped"); m.Reason != "replaced" || m.Error != "Another window is using the engine." || m.FEN != afterE4 {
		t.Errorf("a: %+v", m)
	}
	read(t, b, "live.info")
	// A hint takes the live engine too.
	w := do(s, "POST", "/api/play/hint", `{"moves":["e2e4"]}`, jsonHdr)
	if w.Code != http.StatusOK {
		t.Errorf("hint: %d %s", w.Code, w.Body)
	}
	if m := read(t, b, "live.stopped"); m.Reason != "replaced" {
		t.Errorf("b: %+v", m)
	}
}

func TestWSEngineBroadcast(t *testing.T) {
	s := newTestServer(t)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	path, _ := json.Marshal(enginetest.Path())
	if w := do(s, "POST", "/api/engine/custom", `{"path":`+string(path)+`}`, jsonHdr); w.Code != http.StatusOK {
		t.Fatalf("custom: %d %s", w.Code, w.Body)
	}
	for {
		m := read(t, c, "engine")
		if m.Engine["state"] == "ready" {
			break
		}
	}
	do(s, "PATCH", "/api/settings", `{"engineHash":64}`, jsonHdr)
	for {
		m := read(t, c, "engine")
		if m.Engine["hashMB"] == 64.0 {
			break
		}
	}
}

func TestWSClosedOnShutdown(t *testing.T) {
	s := newEngineServer(t)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	send(t, c, map[string]any{"t": "live.start", "fen": afterE4})
	read(t, c, "live.info")
	done := make(chan struct{})
	go func() { s.Close(); close(done) }()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		if _, _, err := c.Read(ctx); err != nil {
			if websocket.CloseStatus(err) != websocket.StatusGoingAway {
				t.Errorf("closed with %v", err)
			}
			break
		}
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Close didn't return")
	}
}

func TestWSInstallBroadcast(t *testing.T) {
	if !strings.Contains("linux/arm64 linux/amd64 darwin/arm64 darwin/amd64 windows/amd64 windows/arm64", runtime.GOOS+"/"+runtime.GOARCH) {
		t.Skip("no download for this computer")
	}
	nothing := httptest.NewServer(http.NotFoundHandler()) // a release without the file
	defer nothing.Close()
	t.Setenv("ERICSCASTLE_DOWNLOAD_BASE", nothing.URL+"/")
	s := newTestServer(t)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	if w := do(s, "POST", "/api/engine/install", "{}", jsonHdr); w.Code != http.StatusAccepted {
		t.Fatalf("install: %d %s", w.Code, w.Body)
	}
	sawInstalling := false
	for {
		m := read(t, c, "engine")
		if m.Engine["state"] == "installing" {
			sawInstalling = true
			continue
		}
		if m.Engine["error"] != nil && m.Engine["error"] != "" {
			if m.Engine["state"] != "missing" {
				t.Errorf("after a failed install: %v", m.Engine)
			}
			break
		}
	}
	if !sawInstalling {
		t.Error("no installing status was broadcast")
	}
}
