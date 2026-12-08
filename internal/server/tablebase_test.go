package server

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"

	"ericscastle/internal/tablebase"
)

// fakeTablebase is the tablebase for the server's tests: it counts its requests, keeps their positions and
// User-Agents, and answers status (200 with a small result, in the real API's shape: the moves' values are the
// opponent's) when it isn't 0.
type fakeTablebase struct {
	mu     sync.Mutex
	fens   []string
	agents []string
	status int
}

const tbAnswer = `{"checkmate":false,"stalemate":false,"insufficient_material":false,"dtz":13,"precise_dtz":13,"dtm":13,"category":"win","moves":[
{"uci":"c2c6","san":"Qc6","zeroing":false,"checkmate":false,"stalemate":false,"dtz":-12,"precise_dtz":-12,"dtm":-12,"category":"loss"},
{"uci":"c2e4","san":"Qe4+","zeroing":false,"checkmate":false,"stalemate":false,"dtz":0,"precise_dtz":0,"dtm":0,"category":"draw"},
{"uci":"e1d1","san":"Kd1","zeroing":false,"checkmate":false,"stalemate":false,"dtz":null,"precise_dtz":null,"dtm":null,"category":"unknown"}]}`

func (f *fakeTablebase) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	f.fens = append(f.fens, r.URL.Query().Get("fen"))
	f.agents = append(f.agents, r.Header.Get("User-Agent"))
	st := f.status
	f.mu.Unlock()
	if st != 0 && st != http.StatusOK {
		w.WriteHeader(st)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(tbAnswer))
}

func (f *fakeTablebase) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.fens)
}

func (f *fakeTablebase) setStatus(st int) {
	f.mu.Lock()
	f.status = st
	f.mu.Unlock()
}

func withTablebase(t *testing.T, s *Server, f *fakeTablebase) {
	t.Helper()
	hs := httptest.NewServer(f)
	t.Cleanup(hs.Close)
	sites := s.sites
	sites.Tablebase = hs.URL
	s.UseSites(sites)
}

const (
	tbKQK     = "8/8/8/4k3/8/8/2Q5/4K3 w - - 0 1"
	tbStartFN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
)

func tbGet(s *Server, fen string) *httptest.ResponseRecorder {
	return do(s, "GET", "/api/tablebase?fen="+url.QueryEscape(fen), "", nil)
}

type tbBody struct {
	Category     string `json:"category"`
	DTZ          *int   `json:"dtz"`
	DTM          *int   `json:"dtm"`
	Checkmate    bool   `json:"checkmate"`
	Stalemate    bool   `json:"stalemate"`
	Insufficient bool   `json:"insufficient"`
	Moves        []struct {
		UCI, SAN, Category string
		DTZ, DTM           *int
		Zeroing            bool
	} `json:"moves"`
}

func TestTablebaseRoute(t *testing.T) {
	s := newTestServer(t)
	f := &fakeTablebase{}
	withTablebase(t, s, f)

	w := tbGet(s, tbKQK)
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	got := decode[tbBody](t, w.Body)
	if got.Category != "win" || got.DTZ == nil || *got.DTZ != 13 || got.DTM == nil || *got.DTM != 13 || got.Checkmate || got.Stalemate || got.Insufficient || len(got.Moves) != 3 {
		t.Fatalf("answer = %+v", got)
	}
	// the moves are from the mover's side: the tablebase's loss for the opponent is a win for the mover
	if m := got.Moves[0]; m.UCI != "c2c6" || m.SAN != "Qc6" || m.Category != "win" || m.DTZ == nil || *m.DTZ != 12 || *m.DTM != 12 || m.Zeroing {
		t.Errorf("move 0 = %+v", m)
	}
	if m := got.Moves[1]; m.Category != "draw" || *m.DTZ != 0 {
		t.Errorf("move 1 = %+v", m)
	}
	if m := got.Moves[2]; m.Category != "unknown" || m.DTZ != nil || m.DTM != nil {
		t.Errorf("move 2 = %+v", m)
	}
	// null stays null in the JSON, and the keys are the plan's
	for _, key := range []string{`"insufficient":false`, `"zeroing":false`, `"dtz":null`} {
		if !strings.Contains(w.Body.String(), key) {
			t.Errorf("the JSON has no %s: %s", key, w.Body)
		}
	}
	if f.count() != 1 || !strings.HasPrefix(f.agents[0], "EricsCastle/test (+") || f.fens[0] != tbKQK {
		t.Errorf("request = %q %q", f.fens, f.agents)
	}

	// the same position again, with another fullmove number, comes from the cache: no request, the same answer
	again := tbGet(s, "8/8/8/4k3/8/8/2Q5/4K3 w - - 0 40")
	if again.Code != http.StatusOK || again.Body.String() != w.Body.String() || f.count() != 1 {
		t.Errorf("second call: %d, %d requests, same answer %v", again.Code, f.count(), again.Body.String() == w.Body.String())
	}
	// the cache is a file on the disk
	var cached map[string]any
	if ok, err := s.store.ReadCache("tablebase/"+cacheKeyOf(t, tbKQK), &cached); !ok || err != nil {
		t.Errorf("no cache/tablebase file: %v, %v", ok, err)
	}
}

func TestTablebaseRefusals(t *testing.T) {
	s := newTestServer(t)
	f := &fakeTablebase{}
	withTablebase(t, s, f)
	for _, c := range []struct{ url, want string }{
		{"/api/tablebase", "Give a position, e.g. /api/openings?fen=<FEN>."},
		{"/api/tablebase?fen=", "Give a position, e.g. /api/openings?fen=<FEN>."},
		{"/api/tablebase?fen=nonsense", "That isn't a valid FEN."},
		{"/api/tablebase?fen=" + url.QueryEscape("8/8/8/8/8/8/8/8 w - - 0 1"), "That isn't a valid FEN."},
		{"/api/tablebase?fen=" + url.QueryEscape(tbStartFN), "The tablebase covers positions of 7 pieces or fewer, kings included."},
		{"/api/tablebase?fen=" + url.QueryEscape("4k3/8/8/8/8/8/PPPPPP2/4K3 w - - 0 1"), "The tablebase covers positions of 7 pieces or fewer, kings included."},
		{"/api/tablebase?fen=" + url.QueryEscape("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1"), "The tablebase has no positions with castling rights."},
	} {
		w := do(s, "GET", c.url, "", nil)
		if w.Code != http.StatusBadRequest || errorOf(t, w.Body) != c.want {
			t.Errorf("%s: %d %s, want 400 %q", c.url, w.Code, w.Body, c.want)
		}
	}
	if f.count() != 0 {
		t.Errorf("%d requests for positions that can't be asked", f.count())
	}
	// seven pieces are asked
	if w := tbGet(s, "4k3/8/8/8/8/8/PPPPP3/4K3 w - - 0 1"); w.Code != http.StatusOK || f.count() != 1 {
		t.Errorf("7 pieces: %d, %d requests", w.Code, f.count())
	}
}

func TestTablebaseBusyAndUnreachable(t *testing.T) {
	s := newTestServer(t)
	f := &fakeTablebase{status: http.StatusTooManyRequests}
	withTablebase(t, s, f)
	w := tbGet(s, tbKQK)
	if w.Code != http.StatusServiceUnavailable || errorOf(t, w.Body) != "The tablebase is busy: try again in a minute." || f.count() != 1 {
		t.Fatalf("429: %d %s, %d requests", w.Code, w.Body, f.count())
	}
	wantRetryAfter(t, w)
	// a minute's silence: another position isn't asked for
	if w := tbGet(s, "8/8/8/4k3/8/8/3Q4/4K3 w - - 0 1"); w.Code != http.StatusServiceUnavailable || f.count() != 1 {
		t.Errorf("during the silence: %d, %d requests", w.Code, f.count())
	}

	s2 := newTestServer(t)
	f2 := &fakeTablebase{status: http.StatusInternalServerError}
	withTablebase(t, s2, f2)
	if w := tbGet(s2, tbKQK); w.Code != http.StatusBadGateway || errorOf(t, w.Body) != "The tablebase couldn't be reached." {
		t.Errorf("500: %d %s", w.Code, w.Body)
	}
	// and nothing listening at all
	s3 := newTestServer(t)
	s3.UseSites(Sites{Tablebase: "http://127.0.0.1:1"})
	if w := tbGet(s3, tbKQK); w.Code != http.StatusBadGateway {
		t.Errorf("unreachable: %d %s", w.Code, w.Body)
	}
}

// While a Lichess game is in progress the chapter, position, download and tablebase routes are refused as the
// explorer is (403 and the lock's sentence); the shelf itself, a library and not an aid, stays open.
func TestFairPlayLocksTheStudyAidsNotTheShelf(t *testing.T) {
	f := &fakeStudies{studies: map[string]string{"ABCDEFGH": smallStudy, "ZZZZZZZZ": strings.ReplaceAll(smallStudy, "Fundamentals", "Other")}}
	s := studyServer(t, f)
	tb := &fakeTablebase{}
	withTablebase(t, s, tb)

	res := importStudy(t, s, `,"name":"book.pgn"`)
	id := res.Study.ID
	// before the lock all four work
	aids := []string{
		"/api/studies/" + id + "/chapters/1",
		"/api/studies/at?fen=" + url.QueryEscape("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1"),
		"/api/studies/" + id + "/pgn",
		"/api/tablebase?fen=" + url.QueryEscape("8/8/8/4k3/8/8/2Q5/4K3 w - - 0 1"),
	}
	for _, u := range aids {
		if w := do(s, "GET", u, "", nil); w.Code != http.StatusOK {
			t.Fatalf("%s before the lock: %d %s", u, w.Code, w.Body)
		}
	}

	lockWith(t, s, eventGame("qf9BRm9Q"))
	want := "Your Lichess game against Rival is in progress: the engine, hints, the explorer and the book are off until it ends."
	requests := tb.count()
	for _, u := range aids {
		w := do(s, "GET", u, "", nil)
		if w.Code != http.StatusForbidden || errorOf(t, w.Body) != want {
			t.Errorf("GET %s while locked: %d %s, want 403 %q", u, w.Code, w.Body, want)
		}
	}
	// the tablebase wasn't asked even for a position it has cached, nor for a new one
	if w := tbGet(s, "8/8/8/4k3/8/8/3Q4/4K3 w - - 0 1"); w.Code != http.StatusForbidden || tb.count() != requests {
		t.Errorf("a new position while locked: %d, %d requests (was %d)", w.Code, tb.count(), requests)
	}
	// the same sentence the explorer says
	if w := do(s, "GET", "/api/explorer?db=masters&fen="+url.QueryEscape(tbStartFN), "", nil); errorOf(t, w.Body) != want {
		t.Errorf("explorer: %s", w.Body)
	}

	// the shelf: list, get, import, add from Lichess, patch, place, delete, restore
	if w := do(s, "GET", "/api/studies", "", nil); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), id) {
		t.Errorf("list: %d %s", w.Code, w.Body)
	}
	if w := do(s, "GET", "/api/studies/"+id, "", nil); w.Code != http.StatusOK {
		t.Errorf("get: %d %s", w.Code, w.Body)
	}
	if w := do(s, "POST", "/api/studies/import", `{"pgn":`+jsonString(t, "[Event \"Locked import\"]\n\n1. c4 e5 *\n")+`}`, jsonHdr); w.Code != http.StatusOK {
		t.Errorf("import: %d %s", w.Code, w.Body)
	}
	if w := do(s, "POST", "/api/studies/lichess", `{"url":"https://lichess.org/study/ABCDEFGH"}`, jsonHdr); w.Code != http.StatusOK {
		t.Errorf("add from Lichess: %d %s", w.Code, w.Body)
	}
	if w := do(s, "PATCH", "/api/studies/"+id, `{"title":"Renamed"}`, jsonHdr); w.Code != http.StatusOK {
		t.Errorf("patch: %d %s", w.Code, w.Body)
	}
	if w := do(s, "PUT", "/api/studies/"+id+"/place", `{"chapter":1,"path":"1"}`, jsonHdr); w.Code != http.StatusNoContent {
		t.Errorf("place: %d %s", w.Code, w.Body) // where the reader stands is not an aid
	}
	w := do(s, "DELETE", "/api/studies/"+id, "", jsonHdr)
	if w.Code != http.StatusOK {
		t.Fatalf("delete: %d %s", w.Code, w.Body)
	}
	key := decode[map[string]string](t, w.Body)["key"]
	if w := do(s, "POST", "/api/studies/restore", `{"key":`+jsonString(t, key)+`}`, jsonHdr); w.Code != http.StatusOK {
		t.Errorf("restore: %d %s", w.Code, w.Body)
	}

	// when the game ends, they all work again
	lockWith(t, s)
	for _, u := range aids {
		if w := do(s, "GET", u, "", nil); w.Code != http.StatusOK {
			t.Errorf("%s after the lock: %d %s", u, w.Code, w.Body)
		}
	}
}

func cacheKeyOf(t *testing.T, fen string) string {
	t.Helper()
	norm, err := tablebase.Normalise(fen)
	if err != nil {
		t.Fatal(err)
	}
	return tablebase.Key(norm)
}
