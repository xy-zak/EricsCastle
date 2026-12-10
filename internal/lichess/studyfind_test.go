package lichess

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

// a fake Lichess for the study lists and HEAD: it records each request and answers what it is told to.
type fakeFind struct {
	mu       sync.Mutex
	reqs     []*http.Request
	statuses []int // one per request, then 200
	body     string
	modified string
}

func (f *fakeFind) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	n := len(f.reqs)
	f.reqs = append(f.reqs, r)
	status := http.StatusOK
	if n < len(f.statuses) {
		status = f.statuses[n]
	}
	f.mu.Unlock()
	if status != http.StatusOK {
		w.WriteHeader(status)
		return
	}
	if f.modified != "" {
		w.Header().Set("Last-Modified", f.modified)
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Write([]byte(f.body)) // a HEAD gets the headers only
}

func findClient(t *testing.T, f *fakeFind) *Client {
	t.Helper()
	hs := httptest.NewServer(f)
	t.Cleanup(hs.Close)
	return &Client{BaseURL: hs.URL, UserAgent: "test/1"}
}

func TestStudyModified(t *testing.T) {
	f := &fakeFind{modified: "Thu, 28 Nov 2024 13:32:23 GMT", body: "ignored"}
	c := findClient(t, f)
	got, err := c.StudyModified(context.Background(), "ABCDEFGH")
	if want := time.Date(2024, 11, 28, 13, 32, 23, 0, time.UTC); err != nil || !got.Equal(want) {
		t.Fatalf("StudyModified = %v, %v", got, err)
	}
	r := f.reqs[0]
	if r.Method != http.MethodHead || r.URL.Path != "/api/study/ABCDEFGH.pgn" || r.Header.Get("User-Agent") != "test/1" || r.Header.Get("Authorization") != "" {
		t.Errorf("request = %s %s %v", r.Method, r.URL.Path, r.Header)
	}
	// no Last-Modified: the zero time, no error
	if got, err := findClient(t, &fakeFind{}).StudyModified(context.Background(), "ABCDEFGH"); err != nil || !got.IsZero() {
		t.Errorf("none given: %v, %v", got, err)
	}
	// a bad id never reaches Lichess
	if _, err := c.StudyModified(context.Background(), "../x"); !errors.Is(err, ErrNoStudy) || len(f.reqs) != 1 {
		t.Errorf("a bad id: %v after %d requests", err, len(f.reqs))
	}
	for status, want := range map[int]error{404: ErrNoStudy, 403: ErrNoStudy, 429: ErrBusy} {
		if _, err := findClient(t, &fakeFind{statuses: []int{status}}).StudyModified(context.Background(), "ABCDEFGH"); !errors.Is(err, want) {
			t.Errorf("status %d: %v, want %v", status, err, want)
		}
	}
	if _, err := findClient(t, &fakeFind{statuses: []int{500}}).StudyModified(context.Background(), "ABCDEFGH"); err == nil || errors.Is(err, ErrNoStudy) || errors.Is(err, ErrBusy) {
		t.Errorf("a 500: %v", err)
	}
}

func TestUserStudies(t *testing.T) {
	f := &fakeFind{body: `{"id":"AAAAAAAA","name":"One","createdAt":1700000000000,"updatedAt":1700000100000,"topics":["Endgame","Rook"]}
{"id":"BBBBBBBB","name":"Two","createdAt":1600000000000,"updatedAt":1600000100000}

not json
{"id":"short","name":"Bad id","createdAt":1,"updatedAt":2}
{"id":"CCCCCCCC","name":"Three","createdAt":1500000000000,"updatedAt":1500000100000,"topics":[]}
`}
	c := findClient(t, f)
	c.Token = "tok"
	got, err := c.UserStudies(context.Background(), "Some_One")
	if err != nil {
		t.Fatal(err)
	}
	want := []UserStudy{
		{ID: "AAAAAAAA", Name: "One", CreatedAt: 1700000000000, UpdatedAt: 1700000100000, Topics: []string{"Endgame", "Rook"}},
		{ID: "BBBBBBBB", Name: "Two", CreatedAt: 1600000000000, UpdatedAt: 1600000100000, Topics: []string{}},
		{ID: "CCCCCCCC", Name: "Three", CreatedAt: 1500000000000, UpdatedAt: 1500000100000, Topics: []string{}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("UserStudies = %+v, want %+v", got, want)
	}
	r := f.reqs[0]
	if r.URL.Path != "/api/study/by/Some_One" || r.URL.Query().Get("topics") != "true" || r.Header.Get("Accept") != "application/x-ndjson" || r.Header.Get("Authorization") != "Bearer tok" {
		t.Errorf("request = %s %v", r.URL, r.Header)
	}
	// anonymous sends no Authorization
	f2 := &fakeFind{}
	if got, err := findClient(t, f2).UserStudies(context.Background(), "someone"); err != nil || len(got) != 0 || got == nil || f2.reqs[0].Header.Get("Authorization") != "" {
		t.Errorf("anonymous, none: %v, %v", got, err)
	}
	// a name that can't be one never reaches Lichess
	for _, name := range []string{"", "a", "../x", "a b", "x/y", "a?b", strings.Repeat("a", 31)} {
		if _, err := c.UserStudies(context.Background(), name); !errors.Is(err, ErrNoPlayer) {
			t.Errorf("name %q: %v", name, err)
		}
	}
	if len(f.reqs) != 1 {
		t.Errorf("%d requests", len(f.reqs))
	}
}

func TestUserStudiesErrors(t *testing.T) {
	if _, err := findClient(t, &fakeFind{statuses: []int{404}}).UserStudies(context.Background(), "nobody"); !errors.Is(err, ErrNoPlayer) {
		t.Errorf("404: %v", err)
	}
	// a refused token is ErrUnauthorized; the same without a token is a plain failure
	c := findClient(t, &fakeFind{statuses: []int{401}})
	c.Token = "old"
	if _, err := c.UserStudies(context.Background(), "someone"); !errors.Is(err, ErrUnauthorized) {
		t.Errorf("401 with a token: %v", err)
	}
	if _, err := findClient(t, &fakeFind{statuses: []int{401}}).UserStudies(context.Background(), "someone"); err == nil || errors.Is(err, ErrUnauthorized) {
		t.Errorf("401 without: %v", err)
	}
	// a 429: waited out once, then the list; two in a row are busy; Wait refusing is busy at once
	f := &fakeFind{statuses: []int{429}, body: `{"id":"AAAAAAAA","name":"One","createdAt":1,"updatedAt":2}` + "\n"}
	c = findClient(t, f)
	var waited time.Duration
	c.Wait = func(_ context.Context, d time.Duration) error { waited = d; return nil }
	if got, err := c.UserStudies(context.Background(), "someone"); err != nil || len(got) != 1 || waited != time.Minute || len(f.reqs) != 2 {
		t.Errorf("after a wait: %v, %v, waited %v, %d requests", got, err, waited, len(f.reqs))
	}
	c = findClient(t, &fakeFind{statuses: []int{429, 429}})
	c.Wait = func(context.Context, time.Duration) error { return nil }
	if _, err := c.UserStudies(context.Background(), "someone"); !errors.Is(err, ErrBusy) {
		t.Errorf("two 429s: %v", err)
	}
	c = findClient(t, &fakeFind{statuses: []int{429}})
	c.Wait = func(context.Context, time.Duration) error { return ErrBusy }
	if _, err := c.UserStudies(context.Background(), "someone"); !errors.Is(err, ErrBusy) {
		t.Errorf("busy at once: %v", err)
	}
}

func TestUserStudiesAreBounded(t *testing.T) {
	var b strings.Builder
	for i := 0; i < maxUserStudies+50; i++ {
		fmt.Fprintf(&b, `{"id":"%08d","name":"S%d","createdAt":1,"updatedAt":2}`+"\n", i, i)
	}
	got, err := findClient(t, &fakeFind{body: b.String()}).UserStudies(context.Background(), "someone")
	if err != nil || len(got) != maxUserStudies {
		t.Errorf("%d studies, %v; want %d", len(got), err, maxUserStudies)
	}
	// a line longer than the reader's buffer stops the list, keeping what came before
	long := `{"id":"AAAAAAAA","name":"One","createdAt":1,"updatedAt":2}` + "\n" + `{"id":"BBBBBBBB","name":"` + strings.Repeat("x", 2<<20) + `"}` + "\n"
	got, err = findClient(t, &fakeFind{body: long}).UserStudies(context.Background(), "someone")
	if err != nil || len(got) != 1 {
		t.Errorf("a huge line: %v, %v", got, err)
	}
}

// StudyPGN sends the Client's token when it has one, and none when it hasn't.
func TestStudyPGNToken(t *testing.T) {
	f := &fakeStudy{body: "x"}
	c := studyClient(t, f)
	c.Token = "tok"
	if _, _, err := c.StudyPGN(context.Background(), "ABCDEFGH"); err != nil || f.requests[0].Header.Get("Authorization") != "Bearer tok" {
		t.Errorf("with a token: %v %v", err, f.requests[0].Header)
	}
	f = &fakeStudy{statuses: []int{401}}
	c = studyClient(t, f)
	c.Token = "old"
	if _, _, err := c.StudyPGN(context.Background(), "ABCDEFGH"); !errors.Is(err, ErrUnauthorized) {
		t.Errorf("a refused token: %v", err)
	}
}
