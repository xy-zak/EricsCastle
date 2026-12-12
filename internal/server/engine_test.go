package server

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"ericscastle/internal/engine"
	"ericscastle/internal/engine/enginetest"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

func init() {
	// No test ever downloads from GitHub: an install goes to a port nothing listens on, unless a test says otherwise.
	os.Setenv("ERICSCASTLE_DOWNLOAD_BASE", "http://127.0.0.1:1/")
}

func decode[T any](t *testing.T, w interface{ Bytes() []byte }) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(w.Bytes(), &v); err != nil {
		t.Fatalf("not JSON: %v: %s", err, w.Bytes())
	}
	return v
}

func errorOf(t *testing.T, body interface{ Bytes() []byte }) string {
	t.Helper()
	return decode[map[string]any](t, body)["error"].(string)
}

func TestEngineStatusMissing(t *testing.T) {
	s := newTestServer(t)
	w := do(s, "GET", "/api/engine", "", nil)
	st := decode[map[string]any](t, w.Body)
	if w.Code != http.StatusOK || st["state"] != "missing" {
		t.Fatalf("status: %d %s", w.Code, w.Body)
	}
}

func TestEngineStatusJSON(t *testing.T) {
	s := newTestServer(t)
	st := decode[map[string]any](t, do(s, "GET", "/api/engine", "", nil).Body)
	for _, k := range []string{"state", "custom", "threads", "hashMB", "cores", "licence", "source", "supported", "version"} {
		if _, ok := st[k]; !ok {
			t.Errorf("no %q in %v", k, st)
		}
	}
	if runtime.GOOS == "linux" && runtime.GOARCH == "arm64" {
		a, _ := st["asset"].(map[string]any)
		if a["name"] != "stockfish-linux-arm64-universal.tar.gz" || a["sha256"] == "" || a["size"].(float64) < 1e6 {
			t.Errorf("asset = %v", st["asset"])
		}
	}
}

func TestEngineNeededIs409(t *testing.T) {
	s := newTestServer(t)
	for path, body := range map[string]string{
		"/api/play/bot-move": `{"start":"","moves":["e2e4"],"elo":1500}`,
		"/api/play/hint":     `{"start":"","moves":["e2e4"]}`,
	} {
		w := do(s, "POST", path, body, jsonHdr)
		if w.Code != http.StatusConflict || errorOf(t, w.Body) != "The engine isn't installed yet." {
			t.Errorf("%s: %d %s", path, w.Code, w.Body)
		}
	}
}

func TestBotMoveRefusesBadInput(t *testing.T) {
	for _, withEngine := range []bool{false, true} {
		s := newServer(t, withEngine)
		cases := []struct{ body, want string }{
			{`{"moves":["e2e5"],"elo":1500}`, "Move 1 (e2e5) isn't legal in that position."},
			{`{"moves":["e4"],"elo":1500}`, "isn't legal"},
			{`{"moves":["f2f3","e7e5","g2g4","d8h4"],"elo":1500}`, "The game is already over."},
			{`{"start":"7k/5Q2/6K1/8/8/8/8/8 b - - 0 1","elo":1500}`, "The game is already over."},
			{`{"start":"8/8/8/8/8/8/8/8 w - - 0 1","elo":1500}`, "The start position can't be used: each side needs exactly one king."},
			{`{"moves":[],"elo":1319}`, "The bot's Elo must be between 1320 and 3190."},
			{`{"moves":[],"elo":3191}`, "The bot's Elo must be between 1320 and 3190."},
			{`{"moves":[]}`, "The bot's Elo must be between 1320 and 3190."},
			{`{"moves":[],"elo":1500,"wtime":-1}`, "The clocks can't be negative."},
			{`{"moves":[],"elo":1500,"ponder":true}`, "Expected"},
		}
		for _, c := range cases {
			w := do(s, "POST", "/api/play/bot-move", c.body, jsonHdr)
			if w.Code != http.StatusBadRequest || !strings.Contains(errorOf(t, w.Body), c.want) {
				t.Errorf("engine %v, %s: %d %s", withEngine, c.body, w.Code, w.Body)
			}
		}
		w := do(s, "POST", "/api/play/hint", `{"moves":["f2f3","e7e5","g2g4","d8h4"]}`, jsonHdr)
		if w.Code != http.StatusBadRequest || errorOf(t, w.Body) != "The game is already over." {
			t.Errorf("hint after mate: %d %s", w.Code, w.Body)
		}
	}
}

func TestEngineCustomErrors(t *testing.T) {
	s := newTestServer(t)
	notEngine := filepath.Join(t.TempDir(), "notes.txt")
	os.WriteFile(notEngine, []byte("hello"), 0o644)
	cases := []struct{ body, want string }{
		{`{"path":""}`, "Give the full path of the engine's program."},
		{`{"path":"  "}`, "Give the full path of the engine's program."},
		{`{"path":"stockfish"}`, "The engine's path must be a full path"},
		{`{"path":"` + filepath.ToSlash(filepath.Join(t.TempDir(), "nothing-here")) + `"}`, ""},
		{`{"path":"` + filepath.ToSlash(notEngine) + `"}`, ""},
		{`{"file":"/x"}`, "Expected"},
	}
	for _, c := range cases {
		w := do(s, "POST", "/api/engine/custom", c.body, jsonHdr)
		msg := errorOf(t, w.Body)
		if w.Code != http.StatusBadRequest || msg == "" || !strings.Contains(msg, c.want) {
			t.Errorf("%s: %d %s", c.body, w.Code, w.Body)
		}
	}
	if st := decode[map[string]any](t, do(s, "GET", "/api/engine", "", nil).Body); st["state"] != "missing" {
		t.Errorf("a refused engine was kept: %v", st)
	}
}

// /api/engine/custom runs a program the user names, so only the app's own page may call it: a cross-site request
// and a body that isn't JSON (which a plain HTML form could send) are refused before anything starts.
func TestEngineCustomSameOriginOnly(t *testing.T) {
	s := newTestServer(t)
	path, _ := json.Marshal(enginetest.Path())
	body := `{"path":` + string(path) + `}`
	for _, h := range []map[string]string{
		{"Content-Type": "application/json", "Sec-Fetch-Site": "cross-site", "Origin": "https://evil.example"},
		{"Content-Type": "text/plain", "Sec-Fetch-Site": "same-origin"},
		{"Content-Type": "application/x-www-form-urlencoded", "Sec-Fetch-Site": "same-origin"},
	} {
		if w := do(s, "POST", "/api/engine/custom", body, h); w.Code != http.StatusForbidden && w.Code != http.StatusUnsupportedMediaType {
			t.Errorf("%v: %d %s", h, w.Code, w.Body)
		}
	}
	if w := do(s, "POST", "/api/engine/custom", body, map[string]string{"Content-Type": "application/json", "Host": "attacker.example"}); w.Code != http.StatusForbidden {
		t.Errorf("foreign Host: %d", w.Code)
	} else if w.Header().Get("X-Frame-Options") != "DENY" || w.Header().Get("Content-Security-Policy") == "" {
		t.Errorf("foreign Host 403 without the security headers: %v", w.Header())
	}
	if st := decode[map[string]any](t, do(s, "GET", "/api/engine", "", nil).Body); st["state"] != "missing" {
		t.Errorf("a refused request chose an engine: %v", st)
	}
}

func TestEngineCustomAndReset(t *testing.T) {
	s := newTestServer(t)
	path, _ := json.Marshal(enginetest.Path())
	w := do(s, "POST", "/api/engine/custom", `{"path":`+string(path)+`}`, jsonHdr)
	st := decode[map[string]any](t, w.Body)
	if w.Code != http.StatusOK || st["state"] != "ready" || st["custom"] != true || st["name"] != enginetest.Name {
		t.Fatalf("custom: %d %s", w.Code, w.Body)
	}
	// Quotes from "Copy as path" are taken off.
	w = do(s, "POST", "/api/engine/custom", `{"path":"\"`+strings.Trim(string(path), `"`)+`\""}`, jsonHdr)
	if w.Code != http.StatusOK {
		t.Errorf("quoted path: %d %s", w.Code, w.Body)
	}
	w = do(s, "DELETE", "/api/engine/custom", "", jsonHdr)
	st = decode[map[string]any](t, w.Body)
	if w.Code != http.StatusOK || st["state"] != "missing" || st["custom"] != false {
		t.Errorf("reset: %d %s", w.Code, w.Body)
	}
}

func TestEngineInstallFails(t *testing.T) {
	// The download base points at nothing (init), so the install starts and then fails with a sentence.
	s := newTestServer(t)
	w := do(s, "POST", "/api/engine/install", "{}", jsonHdr)
	if runtime.GOOS == "linux" && runtime.GOARCH == "arm64" && w.Code != http.StatusAccepted {
		t.Fatalf("install: %d %s", w.Code, w.Body)
	}
	if w.Code == http.StatusAccepted {
		if st := decode[map[string]any](t, w.Body); st["state"] != "installing" && st["state"] != "missing" {
			t.Errorf("install: %s", w.Body)
		}
	}
}

func TestBotMove(t *testing.T) {
	s := newEngineServer(t)
	for _, body := range []string{
		`{"start":"","moves":["e2e4"],"elo":1320}`,
		`{"start":"","moves":["e2e4","e7e5"],"elo":3190,"wtime":60000,"btime":60000,"winc":1000,"binc":1000}`,
		`{"start":"4k3/8/8/8/8/8/4P3/4K3 b - - 0 12","moves":["e8d7"],"elo":2000}`,
	} {
		var req botMoveBody
		json.Unmarshal([]byte(body), &req)
		w := do(s, "POST", "/api/play/bot-move", body, jsonHdr)
		if w.Code != http.StatusOK {
			t.Errorf("%s: %d %s", body, w.Code, w.Body)
			continue
		}
		res := decode[map[string]string](t, w.Body)
		pos, _ := pgn.Position(req.Start)
		if ps, _ := pgn.Replay(req.Start, req.Moves); len(ps) > 0 {
			pos = ps[len(ps)-1]
		}
		m, err := pgn.DecodeUCI(pos, res["uci"])
		if err != nil || pgn.SAN(pos, m) != res["san"] {
			t.Errorf("%s: %v, %v", body, res, err)
		}
	}
	// The fake plays a mate in one when it has one, as the best move.
	w := do(s, "POST", "/api/play/bot-move", `{"moves":["f2f3","e7e5","g2g4"],"elo":1500}`, jsonHdr)
	if res := decode[map[string]string](t, w.Body); res["uci"] != "d8h4" || res["san"] != "Qh4#" {
		t.Errorf("mate in one: %s", w.Body)
	}
}

// The bot's first move of a game tells the engine it's a new game; later moves don't.
func TestBotMoveNewGame(t *testing.T) {
	log := enginetest.LogTo(t)
	s := newEngineServer(t)
	for _, body := range []string{`{"moves":["e2e4"],"elo":1500}`, `{"moves":["e2e4","e7e5","g1f3"],"elo":1500}`, `{"moves":[],"elo":1500}`} {
		if w := do(s, "POST", "/api/play/bot-move", body, jsonHdr); w.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body)
		}
	}
	n := 0
	for _, c := range log() {
		if c == "ucinewgame" {
			n++
		}
	}
	if n != 2 {
		t.Errorf("ucinewgame sent %d times, want 2", n)
	}
}

func TestBotMoveTime(t *testing.T) {
	for elo, want := range map[int]int64{1320: 1000, 3190: 2000, 2255: 1500} {
		if got := botMoveTime(elo).Milliseconds(); got != want {
			t.Errorf("elo %d: %d ms, want %d", elo, got, want)
		}
	}
}

func TestHint(t *testing.T) {
	s := newEngineServer(t)
	w := do(s, "POST", "/api/play/hint", `{"start":"","moves":["e2e4","e7e5"]}`, jsonHdr)
	if w.Code != http.StatusOK {
		t.Fatalf("hint: %d %s", w.Code, w.Body)
	}
	var res struct {
		UCI, SAN string
		PV       []string
	}
	json.Unmarshal(w.Body.Bytes(), &res)
	pos, _ := pgn.Position("")
	for _, u := range []string{"e2e4", "e7e5"} {
		m, _ := pgn.DecodeUCI(pos, u)
		pos = pos.Update(m)
	}
	m, err := pgn.DecodeUCI(pos, res.UCI)
	if err != nil || pgn.SAN(pos, m) != res.SAN || len(res.PV) == 0 || len(res.PV) > 6 || res.PV[0] != res.SAN {
		t.Errorf("hint = %+v (%v)", res, err)
	}
}

func TestEngineSettings(t *testing.T) {
	s := newTestServer(t)
	settings := decode[map[string]any](t, do(s, "GET", "/api/settings", "", nil).Body)
	if settings["engineThreads"] != 0.0 || settings["engineHash"] != 256.0 {
		t.Fatalf("defaults = %v", settings)
	}
	w := do(s, "PATCH", "/api/settings", `{"engineThreads":1,"engineHash":32}`, jsonHdr)
	settings = decode[map[string]any](t, w.Body)
	if w.Code != http.StatusOK || settings["engineThreads"] != 1.0 || settings["engineHash"] != 32.0 {
		t.Fatalf("patch: %d %s", w.Code, w.Body)
	}
	st := decode[map[string]any](t, do(s, "GET", "/api/engine", "", nil).Body)
	if st["hashMB"] != 32.0 {
		t.Errorf("Configure wasn't called: %v", st)
	}
	for body, want := range map[string]string{
		`{"engineThreads":-1}`: "The engine's threads must be 0 (automatic) or 1 to " + strconv.Itoa(runtime.NumCPU()) + ".",
		`{"engineThreads":` + strconv.Itoa(runtime.NumCPU()+1) + `}`: "The engine's threads must be",
		`{"engineHash":8}`:     "The engine's hash must be 16 to 2048 MB.",
		`{"engineHash":4096}`:  "The engine's hash must be 16 to 2048 MB.",
		`{"engineHash":"big"}`: "Expected",
	} {
		w := do(s, "PATCH", "/api/settings", body, jsonHdr)
		if w.Code != http.StatusBadRequest || !strings.Contains(errorOf(t, w.Body), want) {
			t.Errorf("%s: %d %s", body, w.Code, w.Body)
		}
	}
}

const botGame = `{"white":"Eric","black":"Stockfish (1800)","opponent":"bot","bot":{"elo":1800,"side":"black"},
"start":"","timeControl":null,"options":{"takebacks":true,"autoFlip":false,"hints":true},
"moves":["f2f3","e7e5","g2g4","d8h4"],"clocks":[],"takebacks":1,"hints":2,"started":"2026-12-03T15:04:05Z"}`

func TestPlayBotState(t *testing.T) {
	s := newTestServer(t)
	w := do(s, "PUT", "/api/play/current", botGame, jsonHdr)
	if w.Code != http.StatusOK {
		t.Fatalf("put: %d %s", w.Code, w.Body)
	}
	got := decode[map[string]any](t, do(s, "GET", "/api/play/current", "", nil).Body)
	bot, _ := got["bot"].(map[string]any)
	opts, _ := got["options"].(map[string]any)
	if bot["elo"] != 1800.0 || bot["side"] != "black" || opts["hints"] != true || got["hints"] != 2.0 {
		t.Errorf("got %v", got)
	}
	// A friend game says bot: null.
	w = do(s, "PUT", "/api/play/current", `{"white":"A","black":"B"}`, jsonHdr)
	if !strings.Contains(w.Body.String(), `"bot":null`) || !strings.Contains(w.Body.String(), `"hints":0`) {
		t.Errorf("friend game: %s", w.Body)
	}
	for _, c := range []struct{ body, want string }{
		{`{"opponent":"bot"}`, "A game against the bot needs the bot's Elo and side."},
		{`{"opponent":"friend","bot":{"elo":1800,"side":"black"}}`, "Only a game against the bot has a bot."},
		{`{"opponent":"bot","bot":{"elo":1000,"side":"black"}}`, "The bot's Elo must be between 1320 and 3190."},
		{`{"opponent":"bot","bot":{"elo":1800,"side":"random"}}`, "The bot's side must be white or black."},
		{`{"opponent":"bot","bot":{"elo":1800,"side":"black","nerf":true}}`, "Expected"},
	} {
		w := do(s, "PUT", "/api/play/current", c.body, jsonHdr)
		if w.Code != http.StatusBadRequest || !strings.Contains(errorOf(t, w.Body), c.want) {
			t.Errorf("%s: %d %s", c.body, w.Code, w.Body)
		}
	}
}

func TestFinishBotGame(t *testing.T) {
	for _, withEngine := range []bool{false, true} {
		s := newServer(t, withEngine)
		w := do(s, "POST", "/api/play/finish", `{"state":`+botGame+`,"result":"0-1","termination":"checkmate"}`, jsonHdr)
		if w.Code != http.StatusOK {
			t.Fatalf("finish: %d %s", w.Code, w.Body)
		}
		id := decode[map[string]string](t, w.Body)["id"]
		g := decode[game](t, do(s, "GET", "/api/games/"+id, "", nil).Body)
		name := "Stockfish 19" // no engine: the release's name
		if withEngine {
			name = enginetest.Name // as the engine calls itself
		}
		h := g.Headers
		if h["BlackElo"] != "1800" || h["WhiteElo"] != "" || h["Bot"] != name+", Elo 1800" || h["Hints"] != "2" || h["Event"] != "Casual game" || h["Black"] != "Stockfish (1800)" {
			t.Errorf("engine %v: headers = %v", withEngine, h)
		}
		if row, _ := s.index.Get(id); row.BlackElo != 1800 {
			t.Errorf("row = %+v", row)
		}
	}
}

func TestBotClockTime(t *testing.T) {
	s, ms := time.Second, time.Millisecond
	lo, hi := store.MinElo, store.MaxElo
	for _, c := range []struct {
		left, inc time.Duration
		elo       int
		want      time.Duration
	}{
		{180 * s, 2 * s, hi, 3600*ms + 1500*ms}, // 3+2 at the start: about 5 s
		{180 * s, 2 * s, lo, 3 * s},             // a weak bot: at most 3 s
		{1800 * s, 0, hi, 6 * s},                // 30+0: at most 6 s, even at the top
		{4 * s, 0, hi, 80 * ms},                 // short of time: a 50th
		{1 * s, 10 * s, hi, 250 * ms},           // never more than a quarter of what's left
		{0, 0, hi, 50 * ms},
	} {
		if got := botClockTime(c.left, c.inc, c.elo); got != c.want {
			t.Errorf("botClockTime(%v, %v, %d) = %v, want %v", c.left, c.inc, c.elo, got, c.want)
		}
	}
}

// The bot's strength range is the engine's (its UCI_Elo clamp) and the store's (what a game's bot may be). The
// two packages can't import each other, so this test holds their numbers together.
func TestBotEloRange(t *testing.T) {
	if engine.MinElo != store.MinElo || engine.MaxElo != store.MaxElo {
		t.Fatalf("engine's UCI_Elo range %d..%d is not the store's %d..%d", engine.MinElo, engine.MaxElo, store.MinElo, store.MaxElo)
	}
}
