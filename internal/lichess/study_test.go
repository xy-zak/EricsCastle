package lichess

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestParseStudyRef(t *testing.T) {
	for _, c := range []struct {
		in, study, chapter string
		ok                 bool
	}{
		{"https://lichess.org/study/ABCDEFGH", "ABCDEFGH", "", true},
		{"https://lichess.org/study/ABCDEFGH/", "ABCDEFGH", "", true},
		{"https://lichess.org/study/ABCDEFGH/CHAPTER1", "ABCDEFGH", "CHAPTER1", true},
		{"https://lichess.org/study/abCD1234/IjKlMnOp#12", "abCD1234", "IjKlMnOp", true},
		{"lichess.org/study/ABCDEFGH", "ABCDEFGH", "", true},
		{"http://lichess.org/study/ABCDEFGH", "ABCDEFGH", "", true},
		{"https://www.lichess.org/study/ABCDEFGH", "ABCDEFGH", "", true},
		{"www.lichess.org/study/ABCDEFGH", "ABCDEFGH", "", true},
		{"HTTPS://LICHESS.ORG/study/ABCDEFGH", "ABCDEFGH", "", true},
		{"https://lichess.org/study/ABCDEFGH.pgn", "ABCDEFGH", "", true},
		{"https://lichess.org/study/ABCDEFGH/CHAPTER1.pgn", "ABCDEFGH", "CHAPTER1", true},
		{"https://lichess.org/study/ABCDEFGH?foo=bar", "ABCDEFGH", "", true},
		{"https://lichess.org/study/ABCDEFGH/CHAPTER1?color=black#4", "ABCDEFGH", "CHAPTER1", true},
		{"  https://lichess.org/study/ABCDEFGH \n", "ABCDEFGH", "", true},
		{"ABCDEFGH", "ABCDEFGH", "", true},
		{" abcd1234 ", "abcd1234", "", true},

		{"", "", "", false},
		{"https://lichess.org/abcdEFGH", "", "", false},       // a game, not a study
		{"https://lichess.org/abcdEFGH/black", "", "", false}, // a game from Black's side
		{"https://lichess.org/@/someone", "", "", false},
		{"https://lichess.org/study", "", "", false},
		{"https://lichess.org/study/", "", "", false},
		{"https://lichess.org/study/ABCDEFG", "", "", false},    // seven characters
		{"https://lichess.org/study/ABCDEFGHI", "", "", false},  // nine
		{"https://lichess.org/study/ABCDEFGH/x", "", "", false}, // not a chapter id
		{"https://lichess.org/study/by/someone", "", "", false}, // a list of studies
		{"https://lichess.org/study/ABCDEFGH/CHAPTER1/more", "", "", false},
		{"https://lichess.org/study/ABCD-FGH", "", "", false},
		{"https://example.com/study/ABCDEFGH", "", "", false},
		{"https://lichess.org.evil.example/study/ABCDEFGH", "", "", false},
		{"https://notlichess.org/study/ABCDEFGH", "", "", false},
		{"https://evil.example/https://lichess.org/study/ABCDEFGH", "", "", false},
		{"ftp://lichess.org/study/ABCDEFGH", "", "", false},
		{"https://chess.com/study/ABCDEFGH", "", "", false},
		{"ABCDEFG", "", "", false},
		{"ABCD EFG", "", "", false},
		{"../../etc/pass", "", "", false},
	} {
		study, chapter, ok := ParseStudyRef(c.in)
		if study != c.study || chapter != c.chapter || ok != c.ok {
			t.Errorf("ParseStudyRef(%q) = %q, %q, %v; want %q, %q, %v", c.in, study, chapter, ok, c.study, c.chapter, c.ok)
		}
	}
}

// fakeStudy is a Lichess that serves one study's PGN, answering with the status it is told to.
type fakeStudy struct {
	mu       sync.Mutex
	statuses []int // one per request, then 200
	body     string
	modified string
	requests []*http.Request
}

func (f *fakeStudy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	n := len(f.requests)
	f.requests = append(f.requests, r)
	status := http.StatusOK
	if n < len(f.statuses) {
		status = f.statuses[n]
	}
	f.mu.Unlock()
	if r.URL.Path != "/api/study/ABCDEFGH.pgn" {
		http.NotFound(w, r)
		return
	}
	if status != http.StatusOK {
		w.WriteHeader(status)
		return
	}
	w.Header().Set("Content-Type", "application/x-chess-pgn")
	if f.modified != "" {
		w.Header().Set("Last-Modified", f.modified)
	}
	w.Write([]byte(f.body))
}

func studyClient(t *testing.T, f *fakeStudy) *Client {
	t.Helper()
	hs := httptest.NewServer(f)
	t.Cleanup(hs.Close)
	return &Client{BaseURL: hs.URL, UserAgent: "test/1"}
}

func TestStudyPGN(t *testing.T) {
	f := &fakeStudy{body: "[Event \"A\"]\n\n1. e4 *\n", modified: "Tue, 01 Dec 2026 10:20:30 GMT"}
	c := studyClient(t, f)
	text, modified, err := c.StudyPGN(context.Background(), "ABCDEFGH")
	if err != nil || text != f.body {
		t.Fatalf("StudyPGN = %q, %v", text, err)
	}
	if want := time.Date(2026, 12, 1, 10, 20, 30, 0, time.UTC); !modified.Equal(want) {
		t.Errorf("modified = %v, want %v", modified, want)
	}
	r := f.requests[0]
	if r.Header.Get("Accept") != "application/x-chess-pgn" || r.Header.Get("User-Agent") != "test/1" || r.Header.Get("Authorization") != "" {
		t.Errorf("request headers = %v", r.Header)
	}

	// no Last-Modified: zero
	f2 := &fakeStudy{body: "x"}
	if _, modified, err := studyClient(t, f2).StudyPGN(context.Background(), "ABCDEFGH"); err != nil || !modified.IsZero() {
		t.Errorf("no Last-Modified: %v, %v", modified, err)
	}
	// a bad id never reaches Lichess
	if _, _, err := c.StudyPGN(context.Background(), "../x"); !errors.Is(err, ErrNoStudy) || len(f.requests) != 1 {
		t.Errorf("a bad id: %v after %d requests", err, len(f.requests))
	}
}

func TestStudyPGNNotThere(t *testing.T) {
	for _, status := range []int{http.StatusNotFound, http.StatusForbidden} {
		c := studyClient(t, &fakeStudy{statuses: []int{status}})
		if _, _, err := c.StudyPGN(context.Background(), "ABCDEFGH"); !errors.Is(err, ErrNoStudy) {
			t.Errorf("status %d: %v, want ErrNoStudy", status, err)
		}
	}
	// any other failure is its own error
	c := studyClient(t, &fakeStudy{statuses: []int{http.StatusInternalServerError}})
	if _, _, err := c.StudyPGN(context.Background(), "ABCDEFGH"); err == nil || errors.Is(err, ErrNoStudy) || errors.Is(err, ErrBusy) {
		t.Errorf("a 500: %v", err)
	}
}

func TestStudyPGNBusy(t *testing.T) {
	// the wait hook says busy at once, as the server's study client does
	f := &fakeStudy{statuses: []int{http.StatusTooManyRequests}}
	c := studyClient(t, f)
	var waited time.Duration
	c.Wait = func(_ context.Context, d time.Duration) error { waited = d; return ErrBusy }
	if _, _, err := c.StudyPGN(context.Background(), "ABCDEFGH"); !errors.Is(err, ErrBusy) {
		t.Errorf("a 429 with Wait refusing: %v", err)
	}
	if waited != time.Minute || len(f.requests) != 1 {
		t.Errorf("waited %v after %d requests", waited, len(f.requests))
	}

	// a 429 waited out once, then the answer
	f = &fakeStudy{statuses: []int{http.StatusTooManyRequests}, body: "ok"}
	c = studyClient(t, f)
	c.Wait = func(context.Context, time.Duration) error { return nil }
	if text, _, err := c.StudyPGN(context.Background(), "ABCDEFGH"); err != nil || text != "ok" || len(f.requests) != 2 {
		t.Errorf("after a wait: %q, %v, %d requests", text, err, len(f.requests))
	}

	// two 429s in a row: busy
	f = &fakeStudy{statuses: []int{429, 429}}
	c = studyClient(t, f)
	c.Wait = func(context.Context, time.Duration) error { return nil }
	if _, _, err := c.StudyPGN(context.Background(), "ABCDEFGH"); !errors.Is(err, ErrBusy) {
		t.Errorf("two 429s: %v", err)
	}
}

func TestStudyPGNLimit(t *testing.T) {
	f := &fakeStudy{body: strings.Repeat("x", maxStudyBytes+10)}
	if _, _, err := studyClient(t, f).StudyPGN(context.Background(), "ABCDEFGH"); err == nil {
		t.Error("a study over 8 MiB was read")
	}
	f = &fakeStudy{body: strings.Repeat("x", maxStudyBytes)}
	if text, _, err := studyClient(t, f).StudyPGN(context.Background(), "ABCDEFGH"); err != nil || len(text) != maxStudyBytes {
		t.Errorf("a study of exactly 8 MiB: %d, %v", len(text), err)
	}
}
