package server

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"ericscastle/internal/update"
	"ericscastle/internal/useragent"
)

// fakeGitHub serves a latest release for this computer, signed by its own key, and counts the checks.
type fakeGitHub struct {
	srv      *httptest.Server
	pub      ed25519.PublicKey
	tag      string
	program  []byte
	checks   atomic.Int32
	userAgnt atomic.Value
	down     bool
}

func newFakeGitHub(t *testing.T, tag string) *fakeGitHub {
	t.Helper()
	g := &fakeGitHub{tag: tag, program: []byte("#!/bin/sh\necho new\n")}
	var priv ed25519.PrivateKey
	g.pub, priv, _ = ed25519.GenerateKey(rand.Reader)
	name := "ericscastle-" + runtime.GOOS + "-" + runtime.GOARCH
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	sum := sha256.Sum256(g.program)
	sums := []byte(hex.EncodeToString(sum[:]) + "  " + name + "\n")
	sig := []byte(base64.StdEncoding.EncodeToString(ed25519.Sign(priv, sums)))
	files := map[string][]byte{name: g.program, "SHA256SUMS": sums, "SHA256SUMS.sig": sig}
	g.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/repos/xy-zak/EricsCastle/releases/latest" {
			g.checks.Add(1)
			g.userAgnt.Store(r.Header.Get("User-Agent"))
			if g.down {
				http.Error(w, "down", http.StatusInternalServerError)
				return
			}
			var assets []map[string]string
			for n := range files {
				assets = append(assets, map[string]string{"name": n, "browser_download_url": g.srv.URL + "/dl/" + n})
			}
			json.NewEncoder(w).Encode(map[string]any{"tag_name": "v" + g.tag, "html_url": "https://github.com/xy-zak/EricsCastle/releases/tag/v" + g.tag, "assets": assets})
			return
		}
		if b, ok := files[strings.TrimPrefix(r.URL.Path, "/dl/")]; ok {
			w.Write(b)
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(g.srv.Close)
	return g
}

// updateServer is a test server whose program is a file in a temp folder, running version, against the fake.
func updateServer(t *testing.T, version string, g *fakeGitHub) (*Server, string) {
	t.Helper()
	s := newTestServer(t)
	exe := filepath.Join(t.TempDir(), "ericscastle")
	if err := os.WriteFile(exe, []byte("old program"), 0o755); err != nil {
		t.Fatal(err)
	}
	s.version = version
	s.UseUpdater(update.Options{API: g.srv.URL, Key: g.pub, Exe: exe})
	return s, exe
}

func getJSON(t *testing.T, s *Server, method, url string, want int) map[string]any {
	t.Helper()
	w := do(s, method, url, "", jsonHdr)
	if w.Code != want {
		t.Fatalf("%s %s: %d %s, want %d", method, url, w.Code, w.Body, want)
	}
	var m map[string]any
	json.Unmarshal(w.Body.Bytes(), &m)
	return m
}

func TestUpdateRoutes(t *testing.T) {
	g := newFakeGitHub(t, "1.0.1_2026.12.20")
	s, _ := updateServer(t, "1.0.0_2026.12.05", g)

	m := getJSON(t, s, "GET", "/api/update", 200)
	if m["current"] != "1.0.0_2026.12.05" || m["release"] != true || m["available"] != false || m["latest"] != "" || m["checkedAt"] != nil || m["canWrite"] != true {
		t.Errorf("before a check: %v", m)
	}
	if g.checks.Load() != 0 {
		t.Fatal("asking for the state asked GitHub")
	}

	m = getJSON(t, s, "POST", "/api/update/check", 200)
	if m["latest"] != "1.0.1_2026.12.20" || m["available"] != true || m["checking"] != false || m["url"] == "" || m["checkedAt"] == nil || m["error"] != nil {
		t.Errorf("after a check: %v", m)
	}
	if ua, want := g.userAgnt.Load(), useragent.String("1.0.0_2026.12.05", ""); ua != want {
		t.Errorf("User-Agent = %q, want %q", ua, want)
	}
	if m2 := getJSON(t, s, "GET", "/api/update", 200); m2["latest"] != "1.0.1_2026.12.20" || m2["available"] != true {
		t.Errorf("the state now: %v", m2)
	}

	// a check that fails says why, in the user's words
	g.down = true
	m = getJSON(t, s, "POST", "/api/update/check", 200)
	if e, _ := m["error"].(string); !strings.Contains(e, "500") {
		t.Errorf("failed check: %v", m)
	}
}

func TestUpdateFailedCheckIsSaidInGerman(t *testing.T) {
	g := newFakeGitHub(t, "1.0.1_2026.12.20")
	g.down = true
	s, _ := updateServer(t, "1.0.0_2026.12.05", g)
	do(s, "PATCH", "/api/settings", `{"lang":"de"}`, jsonHdr)
	m := getJSON(t, s, "POST", "/api/update/check", 200)
	if e, _ := m["error"].(string); !strings.Contains(e, "GitHub") || strings.Contains(e, "Couldn't") {
		t.Errorf("error = %q, want it in German", e)
	}
}

// A development build is told the latest release but never offered it.
func TestUpdateDevBuild(t *testing.T) {
	g := newFakeGitHub(t, "1.0.1_2026.12.20")
	s, exe := updateServer(t, "dev", g)
	m := getJSON(t, s, "POST", "/api/update/check", 200)
	if m["release"] != false || m["available"] != false || m["latest"] != "1.0.1_2026.12.20" {
		t.Errorf("check = %v", m)
	}
	getJSON(t, s, "POST", "/api/update/install", http.StatusConflict)
	if b, _ := os.ReadFile(exe); string(b) != "old program" {
		t.Errorf("the program changed: %q", b)
	}
}

// A packaged program is told the latest release and that an update is available, but the install is refused.
func TestUpdatePackaged(t *testing.T) {
	g := newFakeGitHub(t, "1.0.1_2026.12.20")
	s, exe := updateServer(t, "1.0.0_2026.12.05", g)
	s.UseUpdater(update.Options{API: g.srv.URL, Key: g.pub, Exe: exe, Packaged: true})
	if m := getJSON(t, s, "GET", "/api/update", 200); m["packaged"] != true {
		t.Errorf("state = %v, want packaged", m)
	}
	m := getJSON(t, s, "POST", "/api/update/check", 200)
	if m["packaged"] != true || m["available"] != true || m["latest"] != "1.0.1_2026.12.20" {
		t.Errorf("check = %v", m)
	}
	w := do(s, "POST", "/api/update/install", "", jsonHdr)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "installed from a package") {
		t.Fatalf("install of a packaged build: %d %s", w.Code, w.Body)
	}
	if b, _ := os.ReadFile(exe); string(b) != "old program" {
		t.Errorf("the program changed: %q", b)
	}
	// the state says it is not packaged otherwise
	s2, _ := updateServer(t, "1.0.0_2026.12.05", g)
	if m := getJSON(t, s2, "GET", "/api/update", 200); m["packaged"] != false {
		t.Errorf("an ordinary build says packaged: %v", m)
	}
}

func TestUpdateInstallNeedsAnUpdate(t *testing.T) {
	g := newFakeGitHub(t, "1.0.1_2026.12.20")
	s, _ := updateServer(t, "1.0.0_2026.12.05", g)
	getJSON(t, s, "POST", "/api/update/install", http.StatusConflict) // nothing checked yet
	g.tag = "1.0.0_2026.12.05"
	// the same version as the latest
	s2, _ := updateServer(t, "1.0.1_2026.12.20", newFakeGitHub(t, "1.0.1_2026.12.20"))
	getJSON(t, s2, "POST", "/api/update/check", 200)
	getJSON(t, s2, "POST", "/api/update/install", http.StatusConflict)
}

// While a Lichess game is in progress the app can't restart: the install is refused with 409, as the fair-play lock
// refuses what would help a player; the rest of the update is open.
func TestUpdateInstallRefusedDuringALichessGame(t *testing.T) {
	g := newFakeGitHub(t, "1.0.1_2026.12.20")
	s, exe := updateServer(t, "1.0.0_2026.12.05", g)
	getJSON(t, s, "POST", "/api/update/check", 200)
	lockWith(t, s, eventGame("qf9BRm9Q"))
	w := do(s, "POST", "/api/update/install", "", jsonHdr)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "Rival") {
		t.Fatalf("install during a game: %d %s", w.Code, w.Body)
	}
	if b, _ := os.ReadFile(exe); string(b) != "old program" {
		t.Errorf("the program changed: %q", b)
	}
	getJSON(t, s, "GET", "/api/update", 200)
	getJSON(t, s, "POST", "/api/update/check", 200)
}

// The install: 202 at once, the state and progress over the socket, then the file is in place and Restarting closes.
func TestUpdateInstall(t *testing.T) {
	g := newFakeGitHub(t, "1.0.1_2026.12.20")
	s, exe := updateServer(t, "1.0.0_2026.12.05", g)
	getJSON(t, s, "POST", "/api/update/check", 200)
	c, _ := dialWS(t, s)
	hello := readMsg(t, c, "update", nil)
	if hello["available"] != true || hello["latest"] != "1.0.1_2026.12.20" {
		t.Fatalf("a new window is told the state: %v", hello)
	}

	m := getJSON(t, s, "POST", "/api/update/install", http.StatusAccepted)
	if m["t"] != nil && m["current"] != "1.0.0_2026.12.05" {
		t.Errorf("answer = %v", m)
	}
	select {
	case <-s.Restarting():
	case <-time.After(10 * time.Second):
		t.Fatal("the app never asked to restart")
	}
	if b, _ := os.ReadFile(exe); string(b) != string(g.program) {
		t.Errorf("the program is %q, want the new one", b)
	}
	if _, err := os.Stat(exe + ".old"); err != nil {
		t.Errorf("no .old file: %v", err)
	}
	last := readMsg(t, c, "update", func(m map[string]any) bool {
		in, _ := m["install"].(map[string]any)
		return in != nil && in["stage"] == "restart"
	})
	if last["current"] != "1.0.0_2026.12.05" {
		t.Errorf("the restart message: %v", last)
	}
	// a second install while it waits to restart is refused
	getJSON(t, s, "POST", "/api/update/install", http.StatusConflict)
}

func TestUpdateInstallFailureIsTold(t *testing.T) {
	g := newFakeGitHub(t, "1.0.1_2026.12.20")
	s, exe := updateServer(t, "1.0.0_2026.12.05", g)
	other, _, _ := ed25519.GenerateKey(rand.Reader)
	s.UseUpdater(update.Options{API: g.srv.URL, Key: other, Exe: exe}) // a release signed by another key
	getJSON(t, s, "POST", "/api/update/check", 200)
	c, _ := dialWS(t, s)
	getJSON(t, s, "POST", "/api/update/install", http.StatusAccepted)
	failed := readMsg(t, c, "update", func(m map[string]any) bool { return m["installError"] != nil })
	if e, _ := failed["installError"].(string); !strings.Contains(e, "signature") || failed["install"] != nil || failed["available"] != true {
		t.Errorf("message = %v", failed)
	}
	select {
	case <-s.Restarting():
		t.Fatal("restart asked for after a failed install")
	default:
	}
	if b, _ := os.ReadFile(exe); string(b) != "old program" {
		t.Errorf("the program changed: %q", b)
	}
}

// A window that connects after an update is told which version this one was updated from.
func TestUpdateSocketSaysItWasUpdated(t *testing.T) {
	g := newFakeGitHub(t, "1.0.1_2026.12.20")
	t.Setenv(update.EnvUpdated, "1.0.0_2026.12.05")
	s, _ := updateServer(t, "1.0.1_2026.12.20", g)
	c, _ := dialWS(t, s)
	if m := readMsg(t, c, "update", nil); m["updatedFrom"] != "1.0.0_2026.12.05" || m["current"] != "1.0.1_2026.12.20" {
		t.Errorf("update message = %v", m)
	}
	// started again by a rollback (the same version): nothing to announce
	s2, _ := updateServer(t, "1.0.0_2026.12.05", g)
	if m := getJSON(t, s2, "GET", "/api/update", 200); m["updatedFrom"] != nil {
		t.Errorf("a restart at the same version says it was updated: %v", m)
	}
}

func TestStartUpdateCheckObeysTheSetting(t *testing.T) {
	g := newFakeGitHub(t, "1.0.1_2026.12.20")
	s, _ := updateServer(t, "1.0.0_2026.12.05", g)
	do(s, "PATCH", "/api/settings", `{"checkUpdates":false}`, jsonHdr)
	s.StartUpdateCheck(20 * time.Millisecond)
	time.Sleep(300 * time.Millisecond)
	if n := g.checks.Load(); n != 0 {
		t.Fatalf("checked %d times with the setting off", n)
	}
	s.StartUpdateCheck(0)
	// the setting is read when the time comes: turned on again, it checks
	do(s, "PATCH", "/api/settings", `{"checkUpdates":true}`, jsonHdr)
	s.StartUpdateCheck(20 * time.Millisecond)
	until(t, "the check", func() bool { return g.checks.Load() == 1 })
	time.Sleep(200 * time.Millisecond)
	if n := g.checks.Load(); n != 1 {
		t.Errorf("checked %d times, want once", n)
	}
	if m := getJSON(t, s, "GET", "/api/update", 200); m["available"] != true {
		t.Errorf("state = %v", m)
	}
}

func TestCheckUpdatesIsASetting(t *testing.T) {
	s := newTestServer(t)
	if m := getJSON(t, s, "GET", "/api/settings", 200); m["checkUpdates"] != true {
		t.Errorf("default: %v", m["checkUpdates"])
	}
	if w := do(s, "PATCH", "/api/settings", `{"checkUpdates":false}`, jsonHdr); w.Code != 200 || !strings.Contains(w.Body.String(), `"checkUpdates":false`) {
		t.Errorf("patch: %d %s", w.Code, w.Body)
	}
}
