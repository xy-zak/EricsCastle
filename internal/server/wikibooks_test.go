package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"

	"ericscastle/internal/study"
	"ericscastle/internal/wikibooks"
)

// fakeWikibooks is Wikibooks for the server's tests: it answers action=parse for the Ruy López page and the root
// from the real pages saved in internal/wikibooks/testdata, and for any other title of the book with a small page of
// its own. It counts requests and keeps their User-Agents; status, when it isn't 0, is the answer instead.
type fakeWikibooks struct {
	mu     sync.Mutex
	titles []string
	agents []string
	status int
}

var wikiTestFiles = map[string]string{
	wikibooks.Root: "root",
	"Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5": "ruylopez",
}

const wikiRuy = "Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5"

func (f *fakeWikibooks) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	title := r.URL.Query().Get("page")
	f.mu.Lock()
	f.titles = append(f.titles, title)
	f.agents = append(f.agents, r.Header.Get("User-Agent"))
	st := f.status
	f.mu.Unlock()
	if st != 0 && st != http.StatusOK {
		w.WriteHeader(st)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if name, ok := wikiTestFiles[title]; ok {
		b, _ := os.ReadFile("../wikibooks/testdata/" + name + ".json")
		w.Write(b)
		return
	}
	text := "{{Chess Opening Theory/Position|Page of " + title + "\n|eco=[[Chess/ECOC|C60]]\n}}\nText of the page.\n"
	json.NewEncoder(w).Encode(map[string]any{"parse": map[string]any{"title": title, "pageid": 1, "revid": 7, "wikitext": text}})
}

func (f *fakeWikibooks) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.titles)
}

func (f *fakeWikibooks) setStatus(st int) {
	f.mu.Lock()
	f.status = st
	f.mu.Unlock()
}

func withWikibooks(t *testing.T, s *Server, f *fakeWikibooks) {
	t.Helper()
	hs := httptest.NewServer(f)
	t.Cleanup(hs.Close)
	sites := s.sites
	sites.Wikibooks = hs.URL
	s.UseSites(sites)
	s.wikibooks.Gap = -1 // no pause between requests
}

const wikiRuyFEN = "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3"

func wikiGet(s *Server, fen string) *httptest.ResponseRecorder {
	return do(s, "GET", "/api/wikibooks?fen="+url.QueryEscape(fen), "", nil)
}

type wikiBody struct {
	Page *struct {
		Title      string   `json:"title"`
		URL        string   `json:"url"`
		Name       string   `json:"name"`
		ECO        string   `json:"eco"`
		Paragraphs []string `json:"paragraphs"`
		Responses  []struct {
			SAN, UCI, Name, Title string
		} `json:"responses"`
		Table []struct {
			Name, Text, Eval string
			SAN, UCI         []string
		} `json:"table"`
		Revision   int64    `json:"revision"`
		Authors    string   `json:"authors"`
		Licence    string   `json:"licence"`
		LicenceURL string   `json:"licenceUrl"`
		Fetched    string   `json:"fetched"`
		Also       []string `json:"also"`
	} `json:"page"`
}

func TestWikibooksRoute(t *testing.T) {
	s := newTestServer(t)
	f := &fakeWikibooks{}
	withWikibooks(t, s, f)

	w := wikiGet(s, wikiRuyFEN)
	if w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	p := decode[wikiBody](t, w.Body).Page
	if p == nil || p.Title != wikiRuy || p.Name != "Ruy López / Spanish game" || p.ECO != "C60—99" || p.Revision != 4671585 {
		t.Fatalf("page: %+v", p)
	}
	if len(p.Paragraphs) < 10 || !strings.HasPrefix(p.Paragraphs[0], "3. Bb5 is known as") {
		t.Errorf("paragraphs: %d", len(p.Paragraphs))
	}
	if p.Authors != "Wikibooks contributors" || p.Licence != "CC BY-SA 4.0" || p.LicenceURL != "https://creativecommons.org/licenses/by-sa/4.0/" || p.Fetched == "" {
		t.Errorf("licence: %+v", p)
	}
	if !strings.HasPrefix(p.URL, "http://127.0.0.1:") || !strings.HasSuffix(p.URL, "/wiki/Chess_Opening_Theory/1._e4/1...e5/2._Nf3/2...Nc6/3._Bb5") {
		t.Errorf("url %q", p.URL)
	}
	// the responses are linked to the pages the book has for the positions after them
	if len(p.Responses) != 9 || p.Responses[0].SAN != "a6" || p.Responses[0].UCI != "a7a6" || p.Responses[0].Name != "Morphy's defence" || p.Responses[0].Title != wikiRuy+"/3...a6" {
		t.Errorf("responses: %+v", p.Responses)
	}
	if len(p.Table) != 9 || p.Table[0].Text != "3...a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 O-O" || len(p.Table[0].UCI) != 9 || p.Table[0].UCI[0] != "a7a6" || p.Table[0].Eval != "=" {
		t.Errorf("table: %+v", p.Table[0])
	}
	// the site was asked once, as the app, for that page
	if f.count() != 1 || f.titles[0] != wikiRuy || !strings.HasPrefix(f.agents[0], "EricsCastle/") {
		t.Errorf("requests %v %v", f.titles, f.agents)
	}
	// kept in the data folder, under cache/wikibooks/<hash>
	var cached struct{ Title string }
	if ok, err := s.store.ReadCache("wikibooks/"+wikibooks.Key(wikiRuy), &cached); !ok || err != nil || cached.Title != wikiRuy {
		t.Errorf("no cache file: %v %v %+v", ok, err, cached)
	}
	// and not asked for again, from the same position reached with other move counters
	if w := wikiGet(s, strings.Replace(wikiRuyFEN, "3 3", "0 1", 1)); w.Code != http.StatusOK || f.count() != 1 {
		t.Errorf("again: %d, %d requests", w.Code, f.count())
	}

	// a position the book has no page for: null, and no request
	w = wikiGet(s, "8/8/8/4k3/8/8/2Q5/4K3 w - - 0 1")
	if w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != `{"page":null}` {
		t.Errorf("no page: %d %s", w.Code, w.Body)
	}

	// no FEN, a bad FEN
	for u, want := range map[string]string{
		"/api/wikibooks":              "Give a position, e.g. /api/openings?fen=<FEN>.",
		"/api/wikibooks?fen=nonsense": "That isn't a valid FEN.",
	} {
		if w := do(s, "GET", u, "", nil); w.Code != http.StatusBadRequest || errorOf(t, w.Body) != want {
			t.Errorf("%s: %d %s", u, w.Code, w.Body)
		}
	}
}

func TestWikibooksRouteBusyAndDown(t *testing.T) {
	s := newTestServer(t)
	f := &fakeWikibooks{}
	withWikibooks(t, s, f)

	f.setStatus(http.StatusTooManyRequests)
	if w := wikiGet(s, wikiRuyFEN); w.Code != http.StatusServiceUnavailable || errorOf(t, w.Body) != "Wikibooks is busy: try again in a minute." {
		t.Errorf("429: %d %s", w.Code, w.Body)
	} else {
		wantRetryAfter(t, w)
	}
	// left alone for a while: the next request doesn't go out
	f.setStatus(0)
	if w := wikiGet(s, wikiRuyFEN); w.Code != http.StatusServiceUnavailable || f.count() != 1 {
		t.Errorf("during the wait: %d, %d requests", w.Code, f.count())
	}

	s2 := newTestServer(t)
	f2 := &fakeWikibooks{status: 503}
	withWikibooks(t, s2, f2)
	if w := wikiGet(s2, wikiRuyFEN); w.Code != http.StatusBadGateway || errorOf(t, w.Body) != "Wikibooks couldn't be reached." {
		t.Errorf("503: %d %s", w.Code, w.Body)
	}
}

func TestWikibooksPreviewAndAdd(t *testing.T) {
	s := newTestServer(t)
	f := &fakeWikibooks{}
	withWikibooks(t, s, f)

	// the moves typed, in any of the usual ways
	for _, moves := range []string{"1. e4 e5 2. Nf3 Nc6 3. Bb5", "e4 e5 Nf3 Nc6 Bb5", "1.e4 e5 2.Nf3 Nc6 3.Bb5 *"} {
		w := do(s, "GET", "/api/studies/wikibooks/preview?moves="+url.QueryEscape(moves), "", nil)
		if w.Code != http.StatusOK {
			t.Fatalf("%q: %d %s", moves, w.Code, w.Body)
		}
		got := decode[struct {
			Title  string `json:"title"`
			Plies  int    `json:"plies"`
			Counts []int  `json:"counts"`
		}](t, w.Body)
		if got.Title != wikiRuy || got.Plies != 5 || len(got.Counts) != 4 || got.Counts[0] != 1 || got.Counts[1] < 5 || got.Counts[3] < got.Counts[2] || got.Counts[2] < got.Counts[1] {
			t.Errorf("%q: %+v", moves, got)
		}
	}
	// the same by title; an empty one is the start position
	if w := do(s, "GET", "/api/studies/wikibooks/preview?title="+url.QueryEscape(wikiRuy), "", nil); w.Code != http.StatusOK {
		t.Errorf("by title: %d %s", w.Code, w.Body)
	}
	if w := do(s, "GET", "/api/studies/wikibooks/preview?moves=", "", nil); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"title":"Chess Opening Theory"`) {
		t.Errorf("root: %d %s", w.Code, w.Body)
	}
	// a wrong move, a title that isn't a page, a position with no page
	for u, c := range map[string]struct {
		code int
		want string
	}{
		"?moves=" + url.QueryEscape("1. e4 e5 2. Nf6"):                         {400, `"Nf6" isn't a legal move there.`},
		"?title=" + url.QueryEscape("Chess Opening Theory/1. h4/1...h5/2. a4"): {400, `"Chess Opening Theory/1. h4/1...h5/2. a4" isn't a Chess Opening Theory page`},
		"?moves=" + url.QueryEscape("1. h4 h5 2. a4 a5 3. b4 b5 4. c4 c5"):     {404, "Chess Opening Theory has no page for that position."},
	} {
		w := do(s, "GET", "/api/studies/wikibooks/preview"+u, "", nil)
		if w.Code != c.code || errorOf(t, w.Body) != c.want {
			t.Errorf("%s: %d %s", u, w.Code, w.Body)
		}
	}
	// nearest=1 (the moves are an opening's line, picked by its name): a line with no page of its own gets the deepest page
	// on it, and says so; typed moves (no nearest) are still refused
	type near struct {
		Title string `json:"title"`
		Plies int    `json:"plies"`
		Exact bool   `json:"exact"`
	}
	for moves, want := range map[string]near{
		"1. d4 Nf6 2. c4 c6": {"Chess Opening Theory/1. d4/1...Nf6/2. c4", 3, false},
		"1. e4 e5 2. Nf3":    {"Chess Opening Theory/1. e4/1...e5/2. Nf3", 3, true},
	} {
		w := do(s, "GET", "/api/studies/wikibooks/preview?nearest=1&moves="+url.QueryEscape(moves), "", nil)
		if got := decode[near](t, w.Body); w.Code != http.StatusOK || got != want {
			t.Errorf("nearest %q: %d %s", moves, w.Code, w.Body)
		}
	}
	if w := do(s, "GET", "/api/studies/wikibooks/preview?moves="+url.QueryEscape("1. d4 Nf6 2. c4 c6"), "", nil); w.Code != http.StatusNotFound {
		t.Errorf("typed moves with no page: %d %s", w.Code, w.Body)
	}
	if w := do(s, "GET", "/api/studies/wikibooks/preview?nearest=1&moves="+url.QueryEscape("1. e4 e5 2. Nf6"), "", nil); w.Code != http.StatusBadRequest {
		t.Errorf("nearest, a wrong move: %d %s", w.Code, w.Body)
	}
	if f.count() != 0 {
		t.Errorf("a preview asked the site %d times", f.count())
	}

	// add: the page and the ones one move under it
	w := do(s, "POST", "/api/studies/wikibooks", `{"moves":"1. e4 e5 2. Nf3 Nc6 3. Bb5","depth":1}`, jsonHdr)
	if w.Code != http.StatusOK {
		t.Fatalf("add: %d %s", w.Code, w.Body)
	}
	res := decode[importBody](t, w.Body)
	want := len(wikibooks.Default().Under(wikiRuy, 1)) + 1
	if res.Existing || res.Study.Chapters != float64(want) || res.Study.ID != study.WikibooksID(wikiRuy) || len(res.Errors) != 0 {
		t.Fatalf("study: %+v (want %d chapters, id %s)", res, want, study.WikibooksID(wikiRuy))
	}
	if f.count() != want {
		t.Errorf("%d pages fetched for %d chapters", f.count(), want)
	}
	st := res.Study
	licence := decode[struct{ Study struct{ Licence string } }](t, w.Body).Study.Licence
	if st.Title != "Chess Opening Theory: Ruy López / Spanish game" || st.Source.Kind != "wikibooks" || licence != "CC BY-SA 4.0" ||
		st.Language != "en" || len(st.Topics) != 1 || st.Topics[0] != "opening" || st.Author != "Wikibooks contributors" ||
		len(st.ECO) != 1 || st.ECO[0] != "C60" || !strings.HasSuffix(st.Source.URL, "/wiki/Chess_Opening_Theory/1._e4/1...e5/2._Nf3/2...Nc6/3._Bb5") {
		t.Errorf("meta: %+v", st)
	}
	// the chapter opens, with the page's text and its attribution
	w = do(s, "GET", "/api/studies/"+st.ID+"/chapters/1", "", nil)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "Wikibooks contributors, CC BY-SA 4.0") || !strings.Contains(w.Body.String(), "3. Bb5 is known as") {
		t.Errorf("chapter: %d %.300s", w.Code, w.Body)
	}
	// the same opening again, whatever the depth, is the study that is there: nothing is fetched
	before := f.count()
	w = do(s, "POST", "/api/studies/wikibooks", `{"title":`+jsonString(t, wikiRuy)+`,"depth":2}`, jsonHdr)
	again := decode[importBody](t, w.Body)
	if w.Code != http.StatusOK || !again.Existing || again.Study.ID != st.ID || f.count() != before {
		t.Errorf("again: %d %+v, %d requests", w.Code, again, f.count())
	}

	// bad requests
	if w := do(s, "POST", "/api/studies/wikibooks", `{"moves":"1. e4 Nf6 2. e4"}`, jsonHdr); w.Code != http.StatusBadRequest {
		t.Errorf("a wrong move: %d %s", w.Code, w.Body)
	}
	if w := do(s, "POST", "/api/studies/wikibooks", `[1]`, jsonHdr); w.Code != http.StatusBadRequest {
		t.Errorf("not an object: %d %s", w.Code, w.Body)
	}
}

func TestWikibooksAddWhenTheSiteIsDown(t *testing.T) {
	s := newTestServer(t)
	f := &fakeWikibooks{}
	withWikibooks(t, s, f)
	f.setStatus(http.StatusServiceUnavailable)
	if w := do(s, "POST", "/api/studies/wikibooks", `{"moves":"1. e4","depth":1}`, jsonHdr); w.Code != http.StatusBadGateway || errorOf(t, w.Body) != "Wikibooks couldn't be reached." {
		t.Errorf("down: %d %s", w.Code, w.Body)
	}
	f.setStatus(http.StatusTooManyRequests)
	if w := do(s, "POST", "/api/studies/wikibooks", `{"moves":"1. d4","depth":1}`, jsonHdr); w.Code != http.StatusServiceUnavailable {
		t.Errorf("busy: %d %s", w.Code, w.Body)
	}
	if got := do(s, "GET", "/api/studies", "", nil).Body.String(); strings.Contains(got, "st-wb-") {
		t.Errorf("a study was kept: %s", got)
	}
}

// While a Lichess game is in progress the Wikibooks pane's route is refused as the tablebase is, and so are the
// preview and making a study of an opening: each looks a position up by the moves typed, so each would say whether
// they are theory.
func TestWikibooksLock(t *testing.T) {
	s := newTestServer(t)
	f := &fakeWikibooks{}
	withWikibooks(t, s, f)
	if w := wikiGet(s, wikiRuyFEN); w.Code != http.StatusOK {
		t.Fatal(w.Body)
	}
	lockWith(t, s, eventGame("qf9BRm9Q"))
	requests := f.count()
	want := "Your Lichess game against Rival is in progress: the engine, hints, the explorer and the book are off until it ends."
	for _, fen := range []string{wikiRuyFEN, "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1"} { // cached, and not
		if w := wikiGet(s, fen); w.Code != http.StatusForbidden || errorOf(t, w.Body) != want {
			t.Errorf("locked: %d %s", w.Code, w.Body)
		}
	}
	if f.count() != requests {
		t.Error("the site was asked while locked")
	}
	if w := do(s, "GET", "/api/studies/wikibooks/preview?moves=e4", "", nil); w.Code != http.StatusForbidden || errorOf(t, w.Body) != want {
		t.Errorf("preview: %d %s", w.Code, w.Body)
	}
	if w := do(s, "GET", "/api/studies/wikibooks/preview?nearest=1&moves=e4", "", nil); w.Code != http.StatusForbidden || errorOf(t, w.Body) != want {
		t.Errorf("preview by name: %d %s", w.Code, w.Body)
	}
	if w := do(s, "GET", "/api/openings/suggest?q=sicilian&limit=1", "", nil); w.Code != http.StatusOK { // the names stay open: Search has them
		t.Errorf("suggest while locked: %d %s", w.Code, w.Body)
	}
	if w := do(s, "POST", "/api/studies/wikibooks", `{"moves":"1. e4","depth":0}`, jsonHdr); w.Code != http.StatusForbidden || errorOf(t, w.Body) != want {
		t.Errorf("add: %d %s", w.Code, w.Body)
	}
	if f.count() != requests {
		t.Error("the site was asked while locked")
	}
	lockWith(t, s)
	if w := wikiGet(s, wikiRuyFEN); w.Code != http.StatusOK {
		t.Errorf("after the lock: %d %s", w.Code, w.Body)
	}
}
