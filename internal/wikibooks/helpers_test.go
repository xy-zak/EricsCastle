package wikibooks

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"sync"
	"testing"
)

// The pages in testdata/ were fetched once from en.wikibooks.org (action=parse, prop=wikitext|revid, formatversion=2)
// on 2026-12-08, and are CC BY-SA 4.0 like the rest of the book: they are test input only, not shipped.
var testPageFiles = map[string]string{
	"Chess Opening Theory":                                    "root",
	"Chess Opening Theory/1. e4":                              "e4",
	"Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5": "ruylopez",
	"Chess Opening Theory/1. e4/1...c5/2. Nf3/2...d6/3. d4/3...cxd4/4. Nxd4/4...Nf6/5. Nc3/5...a6": "najdorf",
	"Chess Opening Theory/1. d4/1...d5/2. c4/2...e6/3. Nc3/3...Nf6/4. Bg5":                         "qgd",
	"Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bc4/3...Bc5/4. b4":                        "evans",
}

type rawPage struct {
	Parse struct {
		Title    string `json:"title"`
		Revid    int64  `json:"revid"`
		Wikitext string `json:"wikitext"`
	} `json:"parse"`
}

func readRaw(t testing.TB, name string) rawPage {
	t.Helper()
	b, err := os.ReadFile("testdata/" + name + ".json")
	if err != nil {
		t.Fatal(err)
	}
	var r rawPage
	if err := json.Unmarshal(b, &r); err != nil {
		t.Fatal(err)
	}
	return r
}

// testPage is the parsed page saved as testdata/<name>.json.
func testPage(t testing.TB, name string) *Page {
	t.Helper()
	r := readRaw(t, name)
	return ParsePage("", r.Parse.Title, r.Parse.Revid, r.Parse.Wikitext)
}

// fakeWiki answers action=parse for the pages in testdata (by title) the way MediaWiki does, and counts requests.
type fakeWiki struct {
	*httptest.Server
	mu       sync.Mutex
	requests []*http.Request
	status   int    // non-zero: answer with this status
	errCode  string // non-empty: answer {"error":{"code":…}}
}

func newFakeWiki(t testing.TB) *fakeWiki {
	f := &fakeWiki{}
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.requests = append(f.requests, r.Clone(context.Background()))
		status, code := f.status, f.errCode
		f.mu.Unlock()
		if status != 0 {
			w.Header().Set("Retry-After", "7")
			w.WriteHeader(status)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if code != "" {
			json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": code, "info": "x"}})
			return
		}
		name, ok := testPageFiles[r.URL.Query().Get("page")]
		if !ok {
			json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "missingtitle", "info": "no"}})
			return
		}
		b, _ := os.ReadFile("testdata/" + name + ".json")
		w.Write(b)
	}))
	t.Cleanup(f.Close)
	return f
}

func (f *fakeWiki) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.requests)
}

// memStore is a Store in memory.
type memStore struct {
	mu    sync.Mutex
	files map[string][]byte
}

func (m *memStore) ReadCache(name string, v any) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b, ok := m.files[name]
	if !ok {
		return false, nil
	}
	return true, json.Unmarshal(b, v)
}

func (m *memStore) WriteCache(name string, v any) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.files == nil {
		m.files = map[string][]byte{}
	}
	b, err := json.Marshal(v)
	m.files[name] = b
	return err
}
