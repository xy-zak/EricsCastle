package server

import (
	"bytes"
	"encoding/json"
	"flag"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"ericscastle/internal/msg"
	"ericscastle/internal/store"
	"ericscastle/web"
)

var rewrite = flag.Bool("update", false, "rewrite web/i18n/en/server.js from the sentences in the code")

const serverCatalog = "../../web/i18n/en/server.js"

// The server's sentences in English are written in the code (msg.New); web/i18n/en/server.js is made from them, so
// translators have them all in one place. go test ./internal/server -run TestServerCatalog -update rewrites it.
func TestServerCatalog(t *testing.T) {
	all := msg.All() // every package the server uses is linked in, so this is all of them
	keys := make([]string, 0, len(all))
	for k := range all {
		if !strings.HasPrefix(k, "server.") {
			t.Errorf("%s: a server sentence's key starts with server.", k)
		}
		keys = append(keys, k)
	}
	slices.Sort(keys)
	var b strings.Builder
	b.WriteString("// The server's sentences in English: errors, the engine's state, the pages it answers with. Made from the\n")
	b.WriteString("// code, don't edit: go test ./internal/server -run TestServerCatalog -update (docs/TRANSLATING.md).\n")
	b.WriteString("export default {\n")
	for _, k := range keys {
		var v bytes.Buffer
		enc := json.NewEncoder(&v)
		enc.SetEscapeHTML(false) // <FEN>, not \u003cFEN\u003e
		enc.Encode(all[k])
		b.WriteString("  \"" + k + "\": " + strings.TrimSuffix(v.String(), "\n") + ",\n")
	}
	b.WriteString("};\n")
	if *rewrite {
		if err := os.WriteFile(serverCatalog, []byte(b.String()), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got, err := os.ReadFile(serverCatalog)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != b.String() {
		t.Fatalf("web/i18n/en/server.js isn't the code's sentences: go test ./internal/server -run TestServerCatalog -update")
	}
	if c, err := web.ParseCatalog(got); err != nil || len(c) != len(keys) {
		t.Fatalf("en/server.js doesn't read back: %v", err)
	}
}

func TestUnknownLanguageRefused(t *testing.T) {
	s := newTestServer(t)
	w := do(s, "PATCH", "/api/settings", `{"lang":"xx"}`, jsonHdr)
	if w.Code != http.StatusBadRequest || errorOf(t, w.Body) != "There are no words for the language xx." {
		t.Errorf("lang xx: %d %s", w.Code, w.Body)
	}
	if got := decode[store.Settings](t, do(s, "GET", "/api/settings", "", nil).Body); got.Lang != "en" {
		t.Errorf("a refused language was kept: %+v", got)
	}
}

// A language config.json names that has no folder in web/i18n (edited by hand, or taken out) is shown as English,
// which is what the app then speaks.
func TestLanguageWithoutWords(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "config.json"), []byte(`{"lang":"xx","theme":"dark"}`), 0o644)
	s := newServerAt(t, dir, false)
	if got := decode[store.Settings](t, do(s, "GET", "/api/settings", "", nil).Body); got.Lang != "en" || got.Theme != "dark" {
		t.Errorf("settings = %+v, want lang en", got)
	}
	if body := do(s, "GET", "/", "", nil).Body.String(); !strings.Contains(body, `lang="en"`) {
		t.Errorf("index isn't English:\n%.300s", body)
	}
}

// german is a server whose language is set to German.
func german(t *testing.T, s *Server) *Server {
	t.Helper()
	if w := do(s, "PATCH", "/api/settings", `{"lang":"de"}`, jsonHdr); w.Code != http.StatusOK {
		t.Fatalf("lang de: %d %s", w.Code, w.Body)
	}
	return s
}

func TestIndexCarriesLanguage(t *testing.T) {
	s := german(t, newTestServer(t))
	if body := do(s, "GET", "/", "", nil).Body.String(); !strings.Contains(body, `lang="de"`) {
		t.Errorf("index doesn't carry lang de:\n%.300s", body)
	}
}

func TestErrorsInGerman(t *testing.T) {
	s := german(t, newTestServer(t))
	for _, c := range []struct{ method, url, body, want string }{
		// a store sentence, capitalised
		{"PATCH", "/api/settings", `{"theme":"neon"}`, "Das Farbschema muss system, light oder dark sein."},
		{"DELETE", "/api/games/im-000000000000", "", "Eine Partie im-000000000000 gibt es nicht in der Bibliothek."},
		// pgn's sentence inside the server's
		{"POST", "/api/play/hint", `{"start":"8/8/8/8/8/8/8/8 w - - 0 1"}`, "Die Startstellung lässt sich nicht verwenden: jede Seite braucht genau einen König."},
		// pgn's inside the store's
		{"PUT", "/api/play/current", `{"moves":["e2e4","e2e4"]}`, "Zug 2 (e2e4) ist in dieser Stellung nicht erlaubt."},
		{"POST", "/api/play/hint", `{"moves":[]}`, "Die Engine ist noch nicht installiert."},
		{"PATCH", "/api/settings", `{"theme":"dark"`, "Erwartet: Einstellungen, z. B. {\"theme\": \"dark\"}"},
	} {
		w := do(s, c.method, c.url, c.body, jsonHdr)
		if got := errorOf(t, w.Body); got != c.want {
			t.Errorf("%s %s %s: %d %q, want %q", c.method, c.url, c.body, w.Code, got, c.want)
		}
	}
	// The import report's messages are fragments, beside the game and line.
	w := do(s, "POST", "/api/games/import", `{"pgn":"1. e4 e5 2. Ke3 *"}`, jsonHdr)
	res := decode[importResult](t, w.Body)
	if len(res.Errors) != 1 || res.Errors[0].Message != "2. Ke3 ist hier kein erlaubter Zug" {
		t.Errorf("import report: %s", w.Body)
	}
}

func TestStatusPageInGerman(t *testing.T) {
	s := german(t, newTestServer(t))
	w := do(s, "GET", "/nope", "", nil)
	body := w.Body.String()
	for _, want := range []string{`<html lang="de">`, "404 · Nicht hier", "<h1>Unter dieser Adresse gibt es nichts.</h1>", ">Zurück zur Bibliothek</a>"} {
		if w.Code != http.StatusNotFound || !strings.Contains(body, want) {
			t.Errorf("404 page: %d, no %q in\n%s", w.Code, want, body)
		}
	}
	if got := errorOf(t, do(s, "GET", "/api/nope", "", nil).Body); got != "Unter dieser Adresse gibt es nichts." {
		t.Errorf("/api/nope: %q", got)
	}
	w = do(s, "GET", "/", "", map[string]string{"Host": "attacker.example"})
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "403 · Abgelehnt") {
		t.Errorf("foreign host: %d %s", w.Code, w.Body)
	}
}

// The engine's status error is said in the language of the moment it's sent: over HTTP, in the WebSocket's hello,
// and in live.stopped.
func TestEngineErrorInGerman(t *testing.T) {
	dir := t.TempDir()
	gone := filepath.Join(t.TempDir(), "gone")
	conf, _ := json.Marshal(map[string]any{"name": "X", "path": gone, "custom": true})
	os.MkdirAll(filepath.Join(dir, "engine"), 0o755)
	os.WriteFile(filepath.Join(dir, "engine", "engine.json"), conf, 0o644)
	s := newServerAt(t, dir, false)
	en := "Your engine is no longer at " + gone + "; choose it again in Settings."
	de := "Deine Engine ist nicht mehr unter " + gone + "; wähl sie in den Einstellungen neu aus."
	if st := decode[map[string]any](t, do(s, "GET", "/api/engine", "", nil).Body); st["state"] != "broken" || st["error"] != en {
		t.Fatalf("English status: %v", st)
	}
	german(t, s)
	if st := decode[map[string]any](t, do(s, "GET", "/api/engine", "", nil).Body); st["state"] != "broken" || st["error"] != de {
		t.Errorf("German status: %v", st)
	}
	w := do(s, "POST", "/api/play/hint", `{"moves":[]}`, jsonHdr)
	if w.Code != http.StatusConflict || errorOf(t, w.Body) != de {
		t.Errorf("hint with a broken engine: %d %s", w.Code, w.Body)
	}
	c, _ := dialWS(t, s)
	if m := read(t, c, "hello"); m.Engine["error"] != de {
		t.Errorf("hello: %v", m.Engine)
	}
	send(t, c, map[string]any{"t": "live.start", "fen": "8/8/8/8/8/8/8/8 w - - 0 1"})
	if m := read(t, c, "live.stopped"); m.Error != "Diese Stellung lässt sich nicht analysieren: jede Seite braucht genau einen König." {
		t.Errorf("live.stopped: %+v", m)
	}
}
