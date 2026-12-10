package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"ericscastle/internal/engine"
	"ericscastle/internal/engine/enginetest"
	"ericscastle/internal/index"
	"ericscastle/internal/store"
)

func TestMain(m *testing.M) {
	if runStubEngine() {
		return
	}
	if enginetest.IsEngine() {
		enginetest.Run() // this binary started as the fake engine
	}
	os.Exit(m.Run())
}

// newTestServer is a server on a fresh data folder with no engine installed.
func newTestServer(t *testing.T) *Server {
	t.Helper()
	return newServer(t, false)
}

// newEngineServer is newTestServer with the fake engine (enginetest) installed.
func newEngineServer(t *testing.T) *Server {
	t.Helper()
	return newServer(t, true)
}

func newServer(t *testing.T, withEngine bool) *Server {
	t.Helper()
	return newServerAt(t, t.TempDir(), withEngine)
}

// newServerAt is newServer on the data folder dir, which may already hold files (config.json, engine/engine.json).
func newServerAt(t *testing.T, dir string, withEngine bool) *Server {
	t.Helper()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if withEngine {
		enginetest.Install(t, st.EngineDir())
	}
	var sp atomic.Pointer[Server]
	eng := engine.New(st.EngineDir(), engine.Options{Threads: 1, HashMB: 16, OnStatus: func(es engine.Status) {
		if s := sp.Load(); s != nil {
			s.EngineStatus(es)
		}
	}})
	s := New(st, index.New(st), eng, "test")
	s.shelf.Catalogue = nil // a test server's shelf is only what the test puts on it (the catalogue's tests set their own)
	sp.Store(s)
	t.Cleanup(func() {
		s.Close()
		eng.Close()
	})
	return s
}

func do(s *Server, method, url, body string, hdr map[string]string) *httptest.ResponseRecorder {
	var r io.Reader
	if body != "" {
		r = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, url, r)
	req.Host = "localhost:8484"
	for k, v := range hdr {
		if k == "Host" {
			req.Host = v
			continue
		}
		req.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, req)
	return w
}

var jsonHdr = map[string]string{"Content-Type": "application/json", "Sec-Fetch-Site": "same-origin"}

func TestLoopbackHost(t *testing.T) {
	for h, want := range map[string]bool{
		"localhost:8484":     true,
		"LOCALHOST":          true,
		"app.localhost:8484": true,
		"127.0.0.1:8484":     true,
		"127.0.0.2":          true,
		"[::1]:8484":         true,
		"192.168.1.20:8484":  false,
		"evil.example:8484":  false,
		"localhost.evil.com": false,
		"":                   false,
	} {
		if got := loopbackHost(h); got != want {
			t.Errorf("loopbackHost(%q) = %v, want %v", h, got, want)
		}
	}
}

func TestRebindingHostIsRefused(t *testing.T) {
	s := newTestServer(t)
	w := do(s, "GET", "/api/info", "", map[string]string{"Host": "attacker.example:8484"})
	if w.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", w.Code)
	}
}

func TestHostName(t *testing.T) {
	for in, want := range map[string]string{
		"Zak-Pi.Example.ts.net:8484": "zak-pi.example.ts.net",
		"zak-pi.example.ts.net.":     "zak-pi.example.ts.net",
		"[::1]:8484":                 "::1",
		" 100.82.249.64 ":            "100.82.249.64",
		"":                           "",
	} {
		if got := hostName(in); got != want {
			t.Errorf("hostName(%q) = %q, want %q", in, got, want)
		}
	}
}

// --allow-host: a name the user gave is answered (any port, any case); others are still refused, and a cross-site
// write is refused under the allowed name too
func TestAllowedHost(t *testing.T) {
	s := newTestServer(t)
	s.AllowHosts("zak-pi.example.ts.net:8484", "100.82.249.64")
	for _, h := range []string{"zak-pi.example.ts.net:8484", "ZAK-PI.example.ts.net", "zak-pi.example.ts.net:443", "100.82.249.64:8484"} {
		if w := do(s, "GET", "/api/info", "", map[string]string{"Host": h}); w.Code != http.StatusOK {
			t.Errorf("Host %q: status = %d, want 200", h, w.Code)
		}
	}
	for _, h := range []string{"attacker.example:8484", "evil.zak-pi.example.ts.net", "zak-pi.example.ts.net.evil.com", "100.82.249.65"} {
		if w := do(s, "GET", "/api/info", "", map[string]string{"Host": h}); w.Code != http.StatusForbidden {
			t.Errorf("Host %q: status = %d, want 403", h, w.Code)
		}
	}
	host := map[string]string{"Host": "zak-pi.example.ts.net:8484", "Content-Type": "application/json"}
	cross := map[string]string{"Sec-Fetch-Site": "cross-site", "Origin": "https://evil.example"}
	for k, v := range host {
		cross[k] = v
	}
	if w := do(s, "PATCH", "/api/settings", `{"theme":"dark"}`, cross); w.Code != http.StatusForbidden {
		t.Fatalf("cross-site write under an allowed name: status = %d, want 403", w.Code)
	}
	same := map[string]string{"Sec-Fetch-Site": "same-origin"}
	for k, v := range host {
		same[k] = v
	}
	if w := do(s, "PATCH", "/api/settings", `{"theme":"dark"}`, same); w.Code != http.StatusOK {
		t.Fatalf("same-origin write under an allowed name: status = %d, want 200", w.Code)
	}
}

func TestCrossSiteWriteIsRefused(t *testing.T) {
	s := newTestServer(t)
	w := do(s, "PATCH", "/api/settings", `{"theme":"dark"}`, map[string]string{
		"Content-Type": "application/json", "Sec-Fetch-Site": "cross-site", "Origin": "https://evil.example",
	})
	if w.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", w.Code)
	}
	if s.store.Settings().Theme != "system" {
		t.Fatal("a cross-site request changed the settings")
	}
}

func TestSecurityHeaders(t *testing.T) {
	w := do(newTestServer(t), "GET", "/", "", nil)
	if w.Header().Get("X-Frame-Options") != "DENY" {
		t.Error("missing X-Frame-Options: DENY")
	}
	if csp := w.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "frame-ancestors 'none'") || !strings.Contains(csp, "script-src 'self'") {
		t.Errorf("CSP = %q", csp)
	}
}

func TestSettingsRoundTrip(t *testing.T) {
	s := newTestServer(t)
	w := do(s, "PATCH", "/api/settings", `{"theme":"dark","motion":"calm"}`, jsonHdr)
	if w.Code != http.StatusOK {
		t.Fatalf("patch: %d %s", w.Code, w.Body)
	}
	var got store.Settings
	json.NewDecoder(do(s, "GET", "/api/settings", "", nil).Body).Decode(&got)
	if got.Theme != "dark" || got.Motion != "calm" {
		t.Fatalf("settings = %+v", got)
	}
}

func TestSettingsErrors(t *testing.T) {
	s := newTestServer(t)
	cases := []struct {
		body, ctype string
		want        int
	}{
		{`{"theme":"neon"}`, "application/json", http.StatusBadRequest},
		{`{"colour":"red"}`, "application/json", http.StatusBadRequest},
		{`{"theme":"dark"}`, "text/plain", http.StatusUnsupportedMediaType},
		{`{"theme":"dark"}{"theme":"light"}`, "application/json", http.StatusBadRequest}, // trailing JSON
		{`{"theme":"dark"} junk`, "application/json", http.StatusBadRequest},             // trailing junk
	}
	for _, c := range cases {
		w := do(s, "PATCH", "/api/settings", c.body, map[string]string{"Content-Type": c.ctype, "Sec-Fetch-Site": "same-origin"})
		if w.Code != c.want {
			t.Errorf("%s (%s): status %d, want %d", c.body, c.ctype, w.Code, c.want)
		}
		var e map[string]string
		json.NewDecoder(w.Body).Decode(&e)
		if e["error"] == "" {
			t.Errorf("%s: no error message", c.body)
		}
	}
	w := do(s, "PATCH", "/api/settings", `{"theme":"neon"}`, jsonHdr)
	var e map[string]string
	json.NewDecoder(w.Body).Decode(&e)
	if e["error"] != "The theme must be system, light or dark." {
		t.Errorf("error = %q", e["error"])
	}
}

func TestIndexCarriesSettings(t *testing.T) {
	s := newTestServer(t)
	do(s, "PATCH", "/api/settings", `{"theme":"dark","motion":"off"}`, jsonHdr)
	body := do(s, "GET", "/", "", nil).Body.String()
	if !strings.Contains(body, `data-theme="dark"`) || !strings.Contains(body, `data-motion="off"`) {
		t.Fatalf("index doesn't carry the settings:\n%.300s", body)
	}
}

func TestStaticFiles(t *testing.T) {
	s := newTestServer(t)
	for _, p := range []string{"/static/app.js", "/static/ui.js", "/static/tokens.css", "/static/theme.css", "/static/fonts/AlloVariable.woff2", "/static/views/library.js"} {
		w := do(s, "GET", p, "", nil)
		if w.Code != http.StatusOK {
			t.Errorf("%s: status %d", p, w.Code)
		}
		if strings.HasSuffix(p, ".js") && !strings.HasPrefix(w.Header().Get("Content-Type"), "text/javascript") {
			t.Errorf("%s: content type %q", p, w.Header().Get("Content-Type"))
		}
	}
	if w := do(s, "GET", "/static/views/", "", nil); w.Code != http.StatusNotFound {
		t.Errorf("folder listing: status %d, want 404", w.Code)
	}
}

func TestUnknownRoutes(t *testing.T) {
	s := newTestServer(t)
	w := do(s, "GET", "/api/nope", "", nil)
	if w.Code != http.StatusNotFound || !strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") {
		t.Errorf("/api/nope: %d %s", w.Code, w.Header().Get("Content-Type"))
	}
	w = do(s, "GET", "/nope", "", nil)
	if w.Code != http.StatusNotFound || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/html") {
		t.Errorf("/nope: %d %s", w.Code, w.Header().Get("Content-Type"))
	}
}

func TestInfo(t *testing.T) {
	var got map[string]any
	json.NewDecoder(do(newTestServer(t), "GET", "/api/info", "", nil).Body).Decode(&got)
	if got["version"] != "test" || got["data"] == "" || got["os"] == "" {
		t.Fatalf("info = %v", got)
	}
	// Play's setup and its bot wait are built from these, not from copies in the browser
	bot, _ := got["bot"].(map[string]any)
	if bot["minElo"] != float64(store.MinElo) || bot["maxElo"] != float64(store.MaxElo) ||
		bot["waitMin"] != float64(botWaitMin.Milliseconds()) || bot["waitMax"] != float64(botWaitMax.Milliseconds()) ||
		bot["clockShare"] != float64(botClockShare) {
		t.Errorf("bot = %v", bot)
	}
}
