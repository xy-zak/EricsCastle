package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"ericscastle/internal/store"
)

// fakeExplorer is the opening explorer for the server's tests: it counts its
// requests, keeps their Authorization headers, and answers status (200 with a
// small result).
type fakeExplorer struct {
	mu     sync.Mutex
	n      int
	auth   []string
	status int
}

func (f *fakeExplorer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	f.n++
	f.auth = append(f.auth, r.Header.Get("Authorization"))
	st := f.status
	f.mu.Unlock()
	if st != 0 && st != http.StatusOK {
		w.WriteHeader(st)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"white": 10, "draws": 20, "black": 30,
		"moves":   []map[string]any{{"uci": "e2e4", "san": "e4", "averageRating": 2000, "white": 5, "draws": 10, "black": 15, "game": nil, "opening": map[string]string{"eco": "B00", "name": "King's Pawn"}}},
		"opening": map[string]string{"eco": "A00", "name": "Start"},
	})
}

func (f *fakeExplorer) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.n
}

func (f *fakeExplorer) lastAuth() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.auth) == 0 {
		return ""
	}
	return f.auth[len(f.auth)-1]
}

// withExplorer points s at the fake explorer.
func withExplorer(t *testing.T, s *Server, f *fakeExplorer) {
	t.Helper()
	hs := httptest.NewServer(f)
	t.Cleanup(hs.Close)
	s.UseSites(Sites{Explorer: hs.URL})
}

func signIn(t *testing.T, s *Server, token string) {
	t.Helper()
	if err := s.store.SetAuth(store.Auth{ID: "z_sl", Username: "Z_sl", Token: token}); err != nil {
		t.Fatal(err)
	}
}

const startFEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR%20w%20KQkq%20-%200%201"

func TestExplorerMastersWhileSignedOut(t *testing.T) {
	s := newTestServer(t)
	f := &fakeExplorer{}
	withExplorer(t, s, f)
	w := do(s, "GET", "/api/explorer?db=masters&fen="+startFEN, "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if got := decode[map[string]any](t, w.Body); got["white"] != float64(10) {
		t.Errorf("body = %v", got)
	}
	if f.lastAuth() != "" {
		t.Errorf("masters sent an Authorization header while signed out: %q", f.lastAuth())
	}
}

func TestExplorerLichessSignedOut(t *testing.T) {
	s := newTestServer(t)
	f := &fakeExplorer{}
	withExplorer(t, s, f)
	w := do(s, "GET", "/api/explorer?db=lichess&fen="+startFEN, "", nil)
	if w.Code != http.StatusForbidden || !strings.Contains(errorOf(t, w.Body), "Sign in to Lichess") {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if f.count() != 0 {
		t.Error("the explorer was asked while signed out")
	}
}

func TestExplorerLichessWithToken(t *testing.T) {
	s := newTestServer(t)
	f := &fakeExplorer{}
	withExplorer(t, s, f)
	signIn(t, s, "lip_test")
	w := do(s, "GET", "/api/explorer?db=lichess&fen="+startFEN+"&speeds=blitz,bullet&ratings=1600,2000", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if got := f.lastAuth(); got != "Bearer lip_test" {
		t.Errorf("Authorization = %q", got)
	}
	// the second identical call is the cache's: the fake is asked once
	if w := do(s, "GET", "/api/explorer?db=lichess&fen="+startFEN+"&speeds=blitz,bullet&ratings=1600,2000", "", nil); w.Code != http.StatusOK {
		t.Fatalf("second: %d %s", w.Code, w.Body)
	}
	if got := f.count(); got != 1 {
		t.Errorf("the explorer was asked %d times, want once", got)
	}
}

func TestExplorerRefusedToken(t *testing.T) {
	s := newTestServer(t)
	f := &fakeExplorer{status: http.StatusUnauthorized}
	withExplorer(t, s, f)
	signIn(t, s, "lip_refused")
	w := do(s, "GET", "/api/explorer?db=lichess&fen="+startFEN, "", nil)
	if w.Code != http.StatusForbidden || !strings.Contains(errorOf(t, w.Body), "Sign in to Lichess") {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	a, ok, err := s.store.Auth()
	if err != nil || !ok || !a.Invalid {
		t.Errorf("the refused token wasn't marked invalid: %+v ok=%v err=%v", a, ok, err)
	}
}

func TestExplorerBusy(t *testing.T) {
	s := newTestServer(t)
	f := &fakeExplorer{status: http.StatusTooManyRequests}
	withExplorer(t, s, f)
	w := do(s, "GET", "/api/explorer?db=masters&fen="+startFEN, "", nil)
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(errorOf(t, w.Body), "busy") {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
}

func TestExplorerBadParams(t *testing.T) {
	s := newTestServer(t)
	withExplorer(t, s, &fakeExplorer{})
	for _, c := range []struct{ name, query string }{
		{"db", "db=masters2&fen=" + startFEN},
		{"no db", "fen=" + startFEN},
		{"fen", "db=masters&fen=not-a-fen"},
		{"no fen", "db=masters"},
		{"speed", "db=lichess&fen=" + startFEN + "&speeds=blitz,nonsense"},
		{"rating", "db=lichess&fen=" + startFEN + "&ratings=1600,999"},
	} {
		if w := do(s, "GET", "/api/explorer?"+c.query, "", nil); w.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s, want 400", c.name, w.Code, w.Body)
		}
	}
}
