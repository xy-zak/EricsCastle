package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/store"
)

// Studies below are written for the tests: the fixtures are never a real Lichess study's text.

const smallStudy = `[Event "Fundamentals: The centre"]
[Site "https://lichess.org/study/ABCDEFGH/chapter1"]
[Result "*"]
[ECO "C20"]
[Opening "King's Pawn Game"]
[Annotator "https://lichess.org/@/some_one"]
[StudyName "Fundamentals"]
[ChapterName "The centre"]
[ChapterURL "https://lichess.org/study/ABCDEFGH/chapter1"]
[Orientation "white"]

{ Take the centre. [%cal Ge2e4] } 1. e4 { Best by test. } 1... e5 ( 1... c5 { The Sicilian. } 2. Nf3 ) 2. Nf3 *


[Event "Fundamentals: Endgame"]
[Site "https://lichess.org/study/ABCDEFGH/chapter2"]
[Result "*"]
[StudyName "Fundamentals"]
[ChapterName "Endgame"]
[ChapterURL "https://lichess.org/study/ABCDEFGH/chapter2"]
[Orientation "black"]
[FEN "8/8/4k3/8/8/4K3/4P3/8 w - - 0 1"]
[SetUp "1"]

{ Opposition. } *
`

// fakeStudies is a Lichess that serves studies by id.
type fakeStudies struct {
	mu       sync.Mutex
	studies  map[string]string // id → PGN
	status   map[string]int    // id → a status to answer with instead
	requests []*http.Request
}

func (f *fakeStudies) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	f.requests = append(f.requests, r)
	id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/study/"), ".pgn")
	text, ok := f.studies[id]
	code := f.status[id]
	f.mu.Unlock()
	switch {
	case !strings.HasPrefix(r.URL.Path, "/api/study/"):
		http.NotFound(w, r)
	case code != 0:
		w.WriteHeader(code)
	case !ok:
		http.NotFound(w, r)
	default:
		w.Header().Set("Last-Modified", "Tue, 01 Dec 2026 10:20:30 GMT")
		w.Header().Set("Content-Type", "application/x-chess-pgn")
		w.Write([]byte(text))
	}
}

func (f *fakeStudies) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.requests)
}

func studyServer(t *testing.T, f *fakeStudies) *Server {
	t.Helper()
	s := newTestServer(t)
	hs := httptest.NewServer(f)
	t.Cleanup(hs.Close)
	s.UseSites(Sites{Lichess: hs.URL})
	return s
}

func jsonString(t *testing.T, s string) string {
	t.Helper()
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`).Replace(s) + `"`
}

type studyBody struct {
	ID       string   `json:"id"`
	Title    string   `json:"title"`
	Author   string   `json:"author"`
	Language string   `json:"language"`
	Topics   []string `json:"topics"`
	ECO      []string `json:"eco"`
	Source   struct {
		Kind, URL, Study string
		Fetched          string
		Modified         string
	} `json:"source"`
	Added    string `json:"added"`
	Chapters any    `json:"chapters"`
	Local    bool   `json:"local"`
}

type importBody struct {
	Study    studyBody
	Existing bool
	Errors   []struct {
		Game  int
		Line  int
		Error string
	}
	Chapter int
}

func importStudy(t *testing.T, s *Server, extra string) importBody {
	t.Helper()
	w := do(s, "POST", "/api/studies/import", `{"pgn":`+jsonString(t, smallStudy)+extra+`}`, jsonHdr)
	if w.Code != http.StatusOK {
		t.Fatalf("import: %d %s", w.Code, w.Body)
	}
	return decode[importBody](t, w.Body)
}

func TestStudyImportReadDeleteRestore(t *testing.T) {
	s := newTestServer(t)
	if w := do(s, "GET", "/api/studies", "", nil); w.Code != 200 || strings.TrimSpace(w.Body.String()) != `{"studies":[]}` {
		t.Fatalf("an empty shelf: %d %s", w.Code, w.Body)
	}
	res := importStudy(t, s, `,"name":"book.pgn","language":"en","topics":["opening"]`)
	if res.Existing || len(res.Errors) != 0 || res.Study.Title != "Fundamentals" || res.Study.Language != "en" || !res.Study.Local ||
		res.Study.Source.Kind != "import" || res.Study.Chapters != float64(2) || res.Study.Author != "" ||
		len(res.Study.ECO) != 1 || res.Study.ECO[0] != "C20" || !strings.HasPrefix(res.Study.ID, "st-im-") {
		t.Fatalf("import = %+v", res)
	}
	id := res.Study.ID
	// the same text again: the study that is there
	if again := importStudy(t, s, `,"title":"Another"`); !again.Existing || again.Study.ID != id || again.Study.Title != "Fundamentals" {
		t.Errorf("again = %+v", again)
	}

	// the shelf
	list := decode[struct{ Studies []studyBody }](t, do(s, "GET", "/api/studies", "", nil).Body)
	if len(list.Studies) != 1 || list.Studies[0].ID != id || !list.Studies[0].Local || list.Studies[0].Chapters != float64(2) {
		t.Errorf("list = %+v", list)
	}
	// the study with its chapters
	w := do(s, "GET", "/api/studies/"+id, "", nil)
	d := decode[struct {
		studyBody
		Chapters []map[string]any `json:"chapters"`
	}](t, w.Body)
	if w.Code != 200 || d.Title != "Fundamentals" || len(d.Chapters) != 2 || d.Chapters[0]["name"] != "The centre" ||
		d.Chapters[0]["orientation"] != "white" || d.Chapters[0]["eco"] != "C20" || d.Chapters[0]["plies"] != float64(3) ||
		d.Chapters[1]["orientation"] != "black" || d.Chapters[1]["start"] != "8/8/4k3/8/8/4K3/4P3/8 w - - 0 1" || d.Chapters[1]["plies"] != float64(0) ||
		d.Chapters[0]["number"] != float64(1) {
		t.Fatalf("study: %d %s", w.Code, w.Body)
	}
	// a chapter
	w = do(s, "GET", "/api/studies/"+id+"/chapters/1", "", nil)
	c := decode[struct {
		Number      int
		Name        string
		Orientation string
		Start       string
		Comment     string
		Shapes      []map[string]string
		Moves       []map[string]any
		Result      string
		Tags        []map[string]string
		Warnings    []any
		Side        map[string]any
	}](t, w.Body)
	if w.Code != 200 || c.Number != 1 || c.Name != "The centre" || c.Comment != "Take the centre." || len(c.Shapes) != 1 || c.Shapes[0]["colour"] != "green" ||
		len(c.Moves) != 1 || c.Moves[0]["san"] != "e4" || c.Moves[0]["comment"] != "Best by test." || c.Result != "*" ||
		len(c.Tags) == 0 || c.Tags[0]["name"] != "Event" || c.Tags[0]["value"] != "Fundamentals: The centre" || c.Warnings == nil || c.Side == nil {
		t.Fatalf("chapter: %d %s", w.Code, w.Body)
	}
	kids := c.Moves[0]["children"].([]any)
	if len(kids) != 2 || kids[0].(map[string]any)["san"] != "e5" || kids[1].(map[string]any)["san"] != "c5" {
		t.Errorf("the tree: %v", kids)
	}
	if w := do(s, "GET", "/api/studies/"+id+"/chapters/2", "", nil); w.Code != 200 || !strings.Contains(w.Body.String(), `"moves":[]`) {
		t.Errorf("a bare position: %d %s", w.Code, w.Body)
	}
	for _, p := range []string{"/chapters/0", "/chapters/3", "/chapters/x", "/chapters/-1"} {
		if w := do(s, "GET", "/api/studies/"+id+p, "", nil); w.Code != 404 {
			t.Errorf("GET %s: %d %s", p, w.Code, w.Body)
		}
	}
	if w := do(s, "GET", "/api/studies/st-im-000000000000/chapters/1", "", nil); w.Code != 404 {
		t.Errorf("a missing study's chapter: %d", w.Code)
	}
	if w := do(s, "GET", "/api/studies/st-im-000000000000", "", nil); w.Code != 404 || errorOf(t, w.Body) != "There's no study st-im-000000000000 on the Study tab." {
		t.Errorf("a missing study: %d %s", w.Code, w.Body)
	}
	if w := do(s, "GET", "/api/studies/not-a-study", "", nil); w.Code != 400 {
		t.Errorf("a bad id: %d %s", w.Code, w.Body)
	}

	// the file, as a download
	w = do(s, "GET", "/api/studies/"+id+"/pgn", "", nil)
	if w.Code != 200 || w.Header().Get("Content-Type") != "application/x-chess-pgn" ||
		w.Header().Get("Content-Disposition") != `attachment; filename="Fundamentals.pgn"; filename*=UTF-8''Fundamentals.pgn` ||
		!strings.Contains(w.Body.String(), "Take the centre.") {
		t.Errorf("pgn: %d %v\n%.100s", w.Code, w.Header(), w.Body)
	}

	// patch
	w = do(s, "PATCH", "/api/studies/"+id, `{"title":"  Eröffnung: Mitte/Zentrum ","language":"de","topics":["opening","middlegame"]}`, jsonHdr)
	p := decode[studyBody](t, w.Body)
	if w.Code != 200 || p.ID != id || p.Title != "Eröffnung: Mitte/Zentrum" || p.Language != "de" || len(p.Topics) != 2 {
		t.Fatalf("patch: %d %s", w.Code, w.Body)
	}
	w = do(s, "GET", "/api/studies/"+id+"/pgn", "", nil)
	if cd := w.Header().Get("Content-Disposition"); cd != `attachment; filename="Er_ffnung_ Mitte_Zentrum.pgn"; filename*=UTF-8''Er%C3%B6ffnung_%20Mitte_Zentrum.pgn` {
		t.Errorf("Content-Disposition = %q", cd)
	}
	for body, why := range map[string]string{
		`{"title":"  "}`:         "a blank title",
		`{"language":"deutsch"}`: "a bad language",
		`{"topics":["x"]}`:       "a bad topic",
		`{"nonsense":1}`:         "an unknown field",
		`{"title":`:              "broken JSON",
	} {
		if w := do(s, "PATCH", "/api/studies/"+id, body, jsonHdr); w.Code != 400 {
			t.Errorf("PATCH %s (%s): %d %s", body, why, w.Code, w.Body)
		}
	}
	if w := do(s, "PATCH", "/api/studies/"+id, `{}`, jsonHdr); w.Code != 200 {
		t.Errorf("an empty patch: %d", w.Code)
	}
	if w := do(s, "PATCH", "/api/studies/st-im-000000000000", `{"title":"x"}`, jsonHdr); w.Code != 404 {
		t.Errorf("patch of none: %d", w.Code)
	}
	if w := do(s, "PATCH", "/api/studies/"+id, `{"title":"x"}`, nil); w.Code != http.StatusUnsupportedMediaType && w.Code != http.StatusForbidden {
		t.Errorf("patch without JSON: %d", w.Code)
	}

	// delete, then restore
	w = do(s, "DELETE", "/api/studies/"+id, "", jsonHdr)
	del := decode[struct{ Key string }](t, w.Body)
	if w.Code != 200 || del.Key == "" {
		t.Fatalf("delete: %d %s", w.Code, w.Body)
	}
	if w := do(s, "GET", "/api/studies/"+id, "", nil); w.Code != 404 {
		t.Errorf("after delete: %d", w.Code)
	}
	if w := do(s, "DELETE", "/api/studies/"+id, "", jsonHdr); w.Code != 404 {
		t.Errorf("delete twice: %d", w.Code)
	}
	if list := decode[struct{ Studies []studyBody }](t, do(s, "GET", "/api/studies", "", nil).Body); len(list.Studies) != 0 {
		t.Errorf("list after delete: %+v", list)
	}
	if w := do(s, "GET", "/api/trash", "", nil); strings.Contains(w.Body.String(), id) {
		t.Errorf("the games' trash lists the study: %s", w.Body)
	}
	w = do(s, "POST", "/api/studies/restore", `{"key":"`+del.Key+`"}`, jsonHdr)
	back := decode[studyBody](t, w.Body)
	if w.Code != 200 || back.ID != id || back.Title != "Eröffnung: Mitte/Zentrum" || back.Language != "de" {
		t.Fatalf("restore: %d %s", w.Code, w.Body)
	}
	if w := do(s, "GET", "/api/studies/"+id+"/chapters/1", "", nil); w.Code != 200 {
		t.Errorf("restored chapter: %d", w.Code)
	}
	// restore again: the study is there, and the key is spent
	if w := do(s, "POST", "/api/studies/restore", `{"key":"`+del.Key+`"}`, jsonHdr); w.Code != 404 {
		t.Errorf("restore twice: %d %s", w.Code, w.Body)
	}
	// a study that came back by itself while it was in the trash: 409
	w = do(s, "DELETE", "/api/studies/"+id, "", jsonHdr)
	key2 := decode[struct{ Key string }](t, w.Body).Key
	if res := importStudy(t, s, `,"title":"Back again"`); res.Existing || res.Study.ID != id {
		t.Fatalf("import after delete = %+v", res)
	}
	if w := do(s, "POST", "/api/studies/restore", `{"key":"`+key2+`"}`, jsonHdr); w.Code != http.StatusConflict {
		t.Errorf("restore over: %d %s", w.Code, w.Body)
	}
	for _, body := range []string{`{"key":""}`, `{"key":"../x"}`, `{"key":"nonsense"}`, `{}`} {
		if w := do(s, "POST", "/api/studies/restore", body, jsonHdr); w.Code != 400 && w.Code != 404 {
			t.Errorf("restore %s: %d %s", body, w.Code, w.Body)
		}
	}
	if w := do(s, "POST", "/api/studies/restore", `{"key":1}`, jsonHdr); w.Code != 400 {
		t.Errorf("restore with a number: %d", w.Code)
	}
}

func TestStudyImportErrors(t *testing.T) {
	s := newTestServer(t)
	post := func(body string) (int, string) {
		w := do(s, "POST", "/api/studies/import", body, jsonHdr)
		return w.Code, w.Body.String()
	}
	if code, body := post(`{"pgn":""}`); code != 400 || !strings.Contains(body, "no game") {
		t.Errorf("empty: %d %s", code, body)
	}
	if code, body := post(`{"pgn":"hello"}`); code != 400 {
		t.Errorf("junk: %d %s", code, body)
	}
	if code, body := post(`{"pgn":"[Event \"x\"]\n\n1. e4 e5 2. Qxh7 *\n"}`); code != 400 || !strings.Contains(body, "None of the games") || !strings.Contains(body, "Qxh7") {
		t.Errorf("all broken: %d %s", code, body)
	}
	if code, body := post(`{"pgn":"1. e4 *","language":"English"}`); code != 400 || !strings.Contains(body, "language code") {
		t.Errorf("bad language: %d %s", code, body)
	}
	if code, body := post(`{"pgn":"1. e4 *","topics":["x"]}`); code != 400 || !strings.Contains(body, "isn't a topic") {
		t.Errorf("bad topic: %d %s", code, body)
	}
	if code, _ := post(`{"text":"1. e4 *"}`); code != 400 {
		t.Errorf("unknown field: %d", code)
	}
	if w := do(s, "POST", "/api/studies/import", `{"pgn":"1. e4 *"}`, map[string]string{"Sec-Fetch-Site": "same-origin"}); w.Code != http.StatusUnsupportedMediaType {
		t.Errorf("no content type: %d", w.Code)
	}
	// one broken game: the others are chapters, and the report names it
	text := `[Event "ok"]` + "\n\n1. e4 e5 *\n\n" + `[Event "bad"]` + "\n\n1. e4 e5 2. Qxh7 *\n\n" + `[Event "ok2"]` + "\n\n1. d4 *\n"
	w := do(s, "POST", "/api/studies/import", `{"pgn":`+jsonString(t, text)+`,"name":"two.pgn"}`, jsonHdr)
	res := decode[importBody](t, w.Body)
	if w.Code != 200 || res.Study.Chapters != float64(2) || res.Study.Title != "ok" || len(res.Errors) != 1 ||
		res.Errors[0].Game != 2 || res.Errors[0].Line != 7 || !strings.Contains(res.Errors[0].Error, "Qxh7") {
		t.Errorf("one broken game: %d %s", w.Code, w.Body)
	}
	if !strings.Contains(w.Body.String(), `"errors":[{"game":2,"line":7,"error":`) {
		t.Errorf("the report's shape: %s", w.Body)
	}
	if w := do(s, "POST", "/api/studies/import", `{"pgn":`+jsonString(t, smallStudy)+`}`, jsonHdr); !strings.Contains(w.Body.String(), `"errors":[]`) {
		t.Errorf("no errors should be a list: %s", w.Body)
	}
	// the import limit is the games' (32 MiB), not 1 MiB
	big := strings.Repeat(" ", 2<<20)
	if code, body := post(`{"pgn":"1. e4 *` + big + `"}`); code != 200 {
		t.Errorf("a 2 MiB import: %d %.100s", code, body)
	}
}

func TestStudyImportInGerman(t *testing.T) {
	s := german(t, newTestServer(t))
	if w := do(s, "GET", "/api/studies/st-im-000000000000", "", nil); errorOf(t, w.Body) != "Eine Studie st-im-000000000000 gibt es nicht auf dem Study-Tab." {
		t.Errorf("not found: %s", w.Body)
	}
	w := do(s, "POST", "/api/studies/import", `{"pgn":"  "}`, jsonHdr)
	if got := errorOf(t, w.Body); got != "In diesem Text steht keine Partie, aus der sich Kapitel machen ließen." {
		t.Errorf("no game: %q", got)
	}
	text := `[Event "ok"]` + "\n\n1. e4 e5 *\n\n" + `[Event "bad"]` + "\n\n1. e4 e5 2. Qxh7 *\n"
	w = do(s, "POST", "/api/studies/import", `{"pgn":`+jsonString(t, text)+`}`, jsonHdr)
	res := decode[importBody](t, w.Body)
	if len(res.Errors) != 1 || !strings.Contains(res.Errors[0].Error, "Qxh7") || strings.Contains(res.Errors[0].Error, "isn't") {
		t.Errorf("the report in German: %+v", res.Errors)
	}
	// an untitled study gets the German title
	w = do(s, "POST", "/api/studies/import", `{"pgn":"1. d4 d5 *"}`, jsonHdr)
	if decode[importBody](t, w.Body).Study.Title != "Importierte Studie" {
		t.Errorf("title: %s", w.Body)
	}
}

func TestStudyLichess(t *testing.T) {
	f := &fakeStudies{studies: map[string]string{"ABCDEFGH": smallStudy}}
	s := studyServer(t, f)
	// signed in: the token still isn't sent
	if err := s.store.SetAuth(store.Auth{ID: "z_sl", Username: "Z_sl", Token: "tok"}); err != nil {
		t.Fatal(err)
	}
	w := do(s, "POST", "/api/studies/lichess", `{"url":"https://lichess.org/study/ABCDEFGH/chapter2?x=1"}`, jsonHdr)
	res := decode[importBody](t, w.Body)
	if w.Code != 200 || res.Existing || res.Chapter != 2 || res.Study.ID != "st-li-ABCDEFGH" || res.Study.Title != "Fundamentals" ||
		res.Study.Author != "some_one" || res.Study.Chapters != float64(2) || res.Study.Language != "" || !res.Study.Local {
		t.Fatalf("lichess: %d %s", w.Code, w.Body)
	}
	if src := res.Study.Source; src.Kind != "lichess" || src.URL != "https://lichess.org/study/ABCDEFGH" || src.Study != "ABCDEFGH" ||
		src.Modified != "2026-12-01T10:20:30Z" || src.Fetched == "" {
		t.Errorf("source = %+v", src)
	}
	if f.count() != 1 {
		t.Fatalf("%d requests", f.count())
	}
	r := f.requests[0]
	if r.URL.Path != "/api/study/ABCDEFGH.pgn" || r.Header.Get("Authorization") != "" || r.Header.Get("Accept") != "application/x-chess-pgn" ||
		!strings.Contains(r.Header.Get("User-Agent"), "EricsCastle") && r.Header.Get("User-Agent") == "" {
		t.Errorf("request: %s %v", r.URL, r.Header)
	}
	if ua := r.Header.Get("User-Agent"); strings.Contains(strings.ToLower(ua), "z_sl") {
		t.Errorf("User-Agent = %q", ua)
	}
	// it is on the shelf, and its chapters read
	if w := do(s, "GET", "/api/studies/st-li-ABCDEFGH/chapters/2", "", nil); w.Code != 200 {
		t.Errorf("chapter: %d %s", w.Code, w.Body)
	}
	// again, by a bare id and by another chapter's link: the study is here, Lichess isn't asked again
	for url, chapter := range map[string]int{"ABCDEFGH": 0, "lichess.org/study/ABCDEFGH/chapter1": 1, "https://lichess.org/study/ABCDEFGH/zzzzzzzz": 0} {
		w = do(s, "POST", "/api/studies/lichess", `{"url":"`+url+`"}`, jsonHdr)
		again := decode[importBody](t, w.Body)
		if w.Code != 200 || !again.Existing || again.Chapter != chapter || again.Study.ID != "st-li-ABCDEFGH" || again.Study.Title != "Fundamentals" || again.Errors == nil {
			t.Errorf("again %s: %d %s", url, w.Code, w.Body)
		}
	}
	if f.count() != 1 {
		t.Errorf("Lichess was asked %d times", f.count())
	}
	// the list says where it came from
	if list := decode[struct{ Studies []studyBody }](t, do(s, "GET", "/api/studies?source=lichess", "", nil).Body); len(list.Studies) != 1 {
		t.Errorf("list = %+v", list)
	}
	if list := decode[struct{ Studies []studyBody }](t, do(s, "GET", "/api/studies?source=import", "", nil).Body); len(list.Studies) != 0 {
		t.Errorf("list = %+v", list)
	}
}

func TestStudyLichessErrors(t *testing.T) {
	f := &fakeStudies{
		studies: map[string]string{"EMPTYSTD": "no games in this", "BLANKSTD": "", "GOODSTDY": smallStudy},
		status:  map[string]int{"PRIVATE1": 403, "BUSYSTDY": 429, "BROKEN01": 500},
	}
	s := studyServer(t, f)
	for _, c := range []struct {
		url    string
		status int
		text   string
		asks   int
	}{
		{`https://lichess.org/abcdEFGH`, 400, "isn't a link to a Lichess study", 0}, // a game
		{`https://example.com/study/ABCDEFGH`, 400, "isn't a link", 0},
		{``, 400, "isn't a link", 0},
		{`GONEGONE`, 404, "no such study, or it isn't public", 1},
		{`PRIVATE1`, 404, "no such study, or it isn't public", 1},
		{`BUSYSTDY`, 429, "Lichess is busy", 1}, // at once: no waiting for a minute
		{`BROKEN01`, 502, "Lichess couldn't be reached", 1},
		{`EMPTYSTD`, 400, "None of the games in that text could be read", 1},
		{`BLANKSTD`, 400, "no game in that text", 1},
	} {
		before := f.count()
		w := do(s, "POST", "/api/studies/lichess", `{"url":"`+c.url+`"}`, jsonHdr)
		if w.Code != c.status || !strings.Contains(errorOf(t, w.Body), c.text) || f.count()-before != c.asks {
			t.Errorf("%q: %d %s after %d requests", c.url, w.Code, w.Body, f.count()-before)
		}
	}
	if w := do(s, "POST", "/api/studies/lichess", `{"link":"x"}`, jsonHdr); w.Code != 400 {
		t.Errorf("unknown field: %d", w.Code)
	}
	if list := decode[struct{ Studies []studyBody }](t, do(s, "GET", "/api/studies", "", nil).Body); len(list.Studies) != 0 {
		t.Errorf("a failed fetch left a study: %+v", list)
	}
}

// Asking Lichess holds the site: while another question holds it, the study waits its turn and asks after.
func TestStudyLichessWaitsForTheSite(t *testing.T) {
	f := &fakeStudies{studies: map[string]string{"ABCDEFGH": smallStudy}}
	s := studyServer(t, f)
	held, release := make(chan struct{}), make(chan struct{})
	go s.sync.WithSite(context.Background(), store.Lichess, func(context.Context) error {
		close(held)
		<-release
		return nil
	})
	<-held
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() { done <- do(s, "POST", "/api/studies/lichess", `{"url":"ABCDEFGH"}`, jsonHdr) }()
	select {
	case w := <-done:
		t.Fatalf("answered while the site was held: %d %s", w.Code, w.Body)
	case <-time.After(300 * time.Millisecond):
	}
	if f.count() != 0 {
		t.Errorf("Lichess was asked while the site was held")
	}
	close(release)
	if w := <-done; w.Code != 200 || f.count() != 1 {
		t.Errorf("after the site was free: %d %s, %d requests", w.Code, w.Body, f.count())
	}
}

func TestStudyList(t *testing.T) {
	s := newTestServer(t)
	add := func(title, author, lang, topics, chapter string) {
		body := `{"pgn":` + jsonString(t, "[ChapterName \""+chapter+"\"]\n\n1. e4 *\n") + `,"title":"` + title + `","author":"` + author + `","language":"` + lang + `","topics":` + topics + `}`
		if w := do(s, "POST", "/api/studies/import", body, jsonHdr); w.Code != 200 {
			t.Fatalf("import %s: %d %s", title, w.Code, w.Body)
		}
	}
	add("Zebra", "", "en", `["opening"]`, "Intro")
	add("Endspiel", "Hans Müller", "de", `["endgame","tactics"]`, "Der Turm")
	add("apple", "", "", `[]`, "Pins")
	titles := func(q string) []string {
		var out []string
		for _, st := range decode[struct{ Studies []studyBody }](t, do(s, "GET", "/api/studies"+q, "", nil).Body).Studies {
			out = append(out, st.Title)
		}
		return out
	}
	for q, want := range map[string]string{
		"":                                   "apple Endspiel Zebra",
		"?q=ZEBRA":                           "Zebra",
		"?q=muller":                          "Endspiel",
		"?q=m%C3%9CLLER":                     "Endspiel",
		"?q=turm":                            "Endspiel",
		"?q=pins":                            "apple",
		"?q=nothing":                         "",
		"?language=de":                       "Endspiel",
		"?language=none":                     "apple",
		"?language=":                         "apple Endspiel Zebra",
		"?topic=tactics":                     "Endspiel",
		"?source=import":                     "apple Endspiel Zebra",
		"?source=lichess":                    "",
		"?language=en&topic=opening&q=zeb":   "Zebra",
		"?language=en&topic=endgame":         "",
		"?q=" + url.QueryEscape("  zebra  "): "Zebra",
	} {
		if got := strings.Join(titles(q), " "); got != want {
			t.Errorf("GET /api/studies%s = %q, want %q", q, got, want)
		}
	}
}

// GET /api/studies/at is a route of its own and is not the study called "at"; every other fixed route likewise.
func TestStudiesAtBeatsID(t *testing.T) {
	s := newTestServer(t)
	id := importStudy(t, s, "").Study.ID
	w := do(s, "GET", "/api/studies/at?fen="+url.QueryEscape("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1"), "", nil)
	at := decode[struct {
		Studies []struct {
			ID      string
			Title   string
			Chapter int
			Name    string
			Path    string
		}
	}](t, w.Body)
	if w.Code != 200 || len(at.Studies) != 1 || at.Studies[0].ID != id || at.Studies[0].Title != "Fundamentals" || at.Studies[0].Chapter != 1 ||
		at.Studies[0].Name != "The centre" || at.Studies[0].Path != "1" {
		t.Fatalf("at: %d %s", w.Code, w.Body)
	}
	// a position in a side line
	w = do(s, "GET", "/api/studies/at?fen="+url.QueryEscape("rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"), "", nil)
	if at := decode[struct{ Studies []struct{ Path string } }](t, w.Body); len(at.Studies) != 1 || at.Studies[0].Path != "1.v1" {
		t.Errorf("a side line: %s", w.Body)
	}
	// the counters don't matter, transpositions do: the same position by the key
	w = do(s, "GET", "/api/studies/at?fen="+url.QueryEscape("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 5 9"), "", nil)
	if at := decode[struct{ Studies []struct{ Path string } }](t, w.Body); len(at.Studies) != 1 {
		t.Errorf("with other counters: %s", w.Body)
	}
	if w := do(s, "GET", "/api/studies/at?fen="+url.QueryEscape("8/8/8/8/8/8/8/K6k w - - 0 1"), "", nil); w.Code != 200 || strings.TrimSpace(w.Body.String()) != `{"studies":[]}` {
		t.Errorf("no study: %d %s", w.Code, w.Body)
	}
	if w := do(s, "GET", "/api/studies/at", "", nil); w.Code != 400 || !strings.Contains(errorOf(t, w.Body), "Give a position") {
		t.Errorf("no fen: %d %s", w.Code, w.Body)
	}
	if w := do(s, "GET", "/api/studies/at?fen=nonsense", "", nil); w.Code != 400 || errorOf(t, w.Body) != "That isn't a valid FEN." {
		t.Errorf("bad fen: %d %s", w.Code, w.Body)
	}
	// the id route still answers for ids
	if w := do(s, "GET", "/api/studies/"+id, "", nil); w.Code != 200 || !strings.Contains(w.Body.String(), `"chapters":[{`) {
		t.Errorf("GET by id: %d", w.Code)
	}
	if w := do(s, "GET", "/api/studies/restore", "", nil); w.Code != 400 {
		t.Errorf("GET restore: %d", w.Code)
	}
}

// The study's files are in the data folder as planned.
func TestStudyFilesInTheDataFolder(t *testing.T) {
	dir := t.TempDir()
	s := newServerAt(t, dir, false)
	id := importStudy(t, s, "").Study.ID
	for _, f := range []string{"studies.json", "studies/" + id + ".pgn"} {
		if _, err := os.Stat(filepath.Join(dir, f)); err != nil {
			t.Errorf("%s: %v", f, err)
		}
	}
	// a restart sees the shelf
	s2 := newServerAt(t, dir, false)
	if w := do(s2, "GET", "/api/studies/"+id+"/chapters/1", "", nil); w.Code != 200 {
		t.Errorf("after a restart: %d %s", w.Code, w.Body)
	}
	key := decode[struct{ Key string }](t, do(s2, "DELETE", "/api/studies/"+id, "", jsonHdr).Body).Key
	if _, err := os.Stat(filepath.Join(dir, "trash", "studies", key, id+".pgn")); err != nil {
		t.Errorf("trash: %v", err)
	}
	// the games' trash route never shows or restores it
	if w := do(s2, "GET", "/api/trash", "", nil); strings.Contains(w.Body.String(), "st-im") {
		t.Errorf("trash: %s", w.Body)
	}
	if w := do(s2, "POST", "/api/trash/restore", `{"keys":["`+key+`"]}`, jsonHdr); strings.Contains(w.Body.String(), `"restored":["st-`) {
		t.Errorf("games' restore took a study: %s", w.Body)
	}
}
