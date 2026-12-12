package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"

	"ericscastle/internal/store"
	"ericscastle/internal/study"
)

// Finding studies (step 9): the catalogue, a player's studies, the sign-in's study:read scope, and fetching a study
// again. Their Lichess is fakeFind below; every study text is written for the tests.

// fakeFind is a Lichess with studies by id (public, or private: only with a bearer token), players' lists of studies
// and a few players.
type fakeFind struct {
	mu       sync.Mutex
	studies  map[string]string   // id → PGN
	private  map[string]bool     // ids only the token's account can read
	modified map[string]string   // id → Last-Modified ("" = none)
	status   map[string]int      // id → a status to answer with instead
	lists    map[string][]string // player → the ids of their studies, the private ones too: those need the token
	players  map[string]bool     // the names /api/user knows
	requests []*http.Request
	// refuseToken: a request with this token gets a 401
	refuseToken string
}

const findToken = "lip_study"

func (f *fakeFind) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	f.requests = append(f.requests, r)
	f.mu.Unlock()
	auth := r.Header.Get("Authorization")
	if f.refuseToken != "" && auth == "Bearer "+f.refuseToken {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	signedIn := auth == "Bearer "+findToken
	switch p := r.URL.Path; {
	case strings.HasPrefix(p, "/api/study/by/"):
		name := strings.TrimPrefix(p, "/api/study/by/")
		if f.status["by:"+name] != 0 {
			w.WriteHeader(f.status["by:"+name])
			return
		}
		w.Header().Set("Content-Type", "application/x-ndjson")
		for i, id := range f.lists[name] {
			if f.private[id] && !signedIn {
				continue
			}
			w.Write([]byte(`{"id":"` + id + `","name":"Study ` + id + `","createdAt":1700000000000,"updatedAt":` + string(rune('1'+i)) + `700000000000,"topics":["Endgame"]}` + "\n"))
		}
	case strings.HasPrefix(p, "/api/user/"):
		if !f.players[strings.TrimPrefix(p, "/api/user/")] {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"username":"` + strings.TrimPrefix(p, "/api/user/") + `","perfs":{}}`))
	case strings.HasPrefix(p, "/api/study/"):
		id := strings.TrimSuffix(strings.TrimPrefix(p, "/api/study/"), ".pgn")
		text, ok := f.studies[id]
		switch {
		case f.status[id] != 0:
			w.WriteHeader(f.status[id])
		case !ok || f.private[id] && !signedIn:
			http.NotFound(w, r)
		default:
			if m := f.modified[id]; m != "" {
				w.Header().Set("Last-Modified", m)
			}
			w.Header().Set("Content-Type", "application/x-chess-pgn")
			w.Write([]byte(text)) // a HEAD gets the headers only
		}
	default:
		http.NotFound(w, r)
	}
}

func (f *fakeFind) asked() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, r := range f.requests {
		out = append(out, r.Method+" "+r.URL.Path+" "+r.Header.Get("Authorization"))
	}
	return out
}

func findServer(t *testing.T, f *fakeFind) *Server {
	t.Helper()
	s := newTestServer(t)
	hs := httptest.NewServer(f)
	t.Cleanup(hs.Close)
	s.UseSites(Sites{Lichess: hs.URL})
	s.shelf.Catalogue = []study.Entry{
		{ID: "basics", Study: "ABCDEFGH", Title: "Basics", Author: "ann", Language: "en", Topics: []string{"opening", "endgame"}, ECO: []string{"C20"}, Level: "beginner", Description: "First steps"},
		{ID: "pawns", Study: "BAUERNEN", Title: "Bauernendspiele", Author: "bob", Language: "de", Topics: []string{"endgame"}, ECO: []string{}, Level: "intermediate"},
		{ID: "gone", Study: "GONEGONE", Title: "Deleted by its author", Author: "cy", Language: "en", Topics: []string{"other"}, ECO: []string{}, Level: "advanced"},
	}
	return s
}

func signInWith(t *testing.T, s *Server, scopes ...string) {
	t.Helper()
	if err := s.store.SetAuth(store.Auth{ID: "z_sl", Username: "Z_sl", Token: findToken, Scopes: scopes}); err != nil {
		t.Fatal(err)
	}
}

type findList struct {
	Studies []struct {
		studyBody
		Catalogue   string `json:"catalogue"`
		Level       string `json:"level"`
		Description string `json:"description"`
	}
}

func listIDs(l findList) []string {
	var out []string
	for _, s := range l.Studies {
		out = append(out, s.ID)
	}
	return out
}

func TestStudyCatalogueOnTheShelf(t *testing.T) {
	f := &fakeFind{studies: map[string]string{"ABCDEFGH": smallStudy}}
	s := findServer(t, f)
	imp := importStudy(t, s, `,"name":"mine.pgn"`).Study

	l := decode[findList](t, do(s, "GET", "/api/studies", "", nil).Body)
	if !slices.Equal(listIDs(l), []string{imp.ID, "st-li-ABCDEFGH", "st-li-BAUERNEN", "st-li-GONEGONE"}) {
		t.Fatalf("list = %v", listIDs(l))
	}
	e := l.Studies[1]
	if e.Local || e.Catalogue != "basics" || e.Level != "beginner" || e.Description != "First steps" || e.Title != "Basics" || e.Author != "ann" ||
		e.Source.Kind != "catalogue" || e.Source.Study != "ABCDEFGH" || !slices.Equal(e.Topics, []string{"opening", "endgame"}) || !slices.Equal(e.ECO, []string{"C20"}) {
		t.Errorf("entry = %+v", e)
	}
	if !l.Studies[0].Local || l.Studies[0].Catalogue != "" {
		t.Errorf("the local study = %+v", l.Studies[0])
	}
	for url, want := range map[string][]string{
		"/api/studies?source=catalogue":             {"st-li-ABCDEFGH", "st-li-BAUERNEN", "st-li-GONEGONE"},
		"/api/studies?source=import":                {imp.ID},
		"/api/studies?source=catalogue&language=de": {"st-li-BAUERNEN"},
		"/api/studies?topic=endgame":                {"st-li-ABCDEFGH", "st-li-BAUERNEN"},
		"/api/studies?q=first+steps":                {"st-li-ABCDEFGH"},
		"/api/studies?q=zzz":                        nil,
	} {
		if got := listIDs(decode[findList](t, do(s, "GET", url, "", nil).Body)); !slices.Equal(got, want) {
			t.Errorf("GET %s = %v, want %v", url, got, want)
		}
	}
	if f.asked() != nil {
		t.Errorf("listing asked Lichess: %v", f.asked())
	}
}

func TestStudyCatalogueFetch(t *testing.T) {
	f := &fakeFind{
		studies:  map[string]string{"ABCDEFGH": smallStudy, "BAUERNEN": strings.ReplaceAll(smallStudy, "Fundamentals", "Pawns")},
		modified: map[string]string{"ABCDEFGH": "Tue, 01 Dec 2026 10:20:30 GMT"},
		status:   map[string]int{"GONEGONE": 403},
	}
	s := findServer(t, f)
	w := do(s, "POST", "/api/studies/catalogue", `{"entry":"basics"}`, jsonHdr)
	res := decode[importBody](t, w.Body)
	if w.Code != 200 || res.Existing || res.Study.ID != "st-li-ABCDEFGH" || res.Study.Title != "Basics" || res.Study.Author != "ann" || res.Study.Language != "en" ||
		!slices.Equal(res.Study.Topics, []string{"opening", "endgame"}) || !slices.Equal(res.Study.ECO, []string{"C20"}) || !res.Study.Local || res.Errors == nil {
		t.Fatalf("fetch: %d %s", w.Code, w.Body)
	}
	if src := res.Study.Source; src.Kind != "catalogue" || src.URL != "https://lichess.org/study/ABCDEFGH" || src.Study != "ABCDEFGH" || src.Modified != "2026-12-01T10:20:30Z" || src.Fetched == "" {
		t.Errorf("source = %+v", src)
	}
	if got := decode[struct{ Source struct{ Catalogue string } }](t, do(s, "GET", "/api/studies/st-li-ABCDEFGH", "", nil).Body); got.Source.Catalogue != "basics" {
		t.Errorf("source.catalogue = %q", got.Source.Catalogue)
	}
	// it is local now, and the entry is not listed twice; the other entries still are
	l := decode[findList](t, do(s, "GET", "/api/studies", "", nil).Body)
	if !slices.Equal(listIDs(l), []string{"st-li-ABCDEFGH", "st-li-BAUERNEN", "st-li-GONEGONE"}) || !l.Studies[0].Local {
		t.Errorf("list = %v", listIDs(l))
	}
	// again: the study that is here, Lichess isn't asked
	before := len(f.asked())
	w = do(s, "POST", "/api/studies/catalogue", `{"entry":"basics"}`, jsonHdr)
	if again := decode[importBody](t, w.Body); w.Code != 200 || !again.Existing || again.Study.ID != "st-li-ABCDEFGH" || len(f.asked()) != before {
		t.Errorf("again: %d %s", w.Code, w.Body)
	}
	// a study that came by its link, not the catalogue, counts as the entry's
	if w := do(s, "POST", "/api/studies/lichess", `{"url":"BAUERNEN"}`, jsonHdr); w.Code != 200 {
		t.Fatal(w.Body)
	}
	before = len(f.asked())
	if w := do(s, "POST", "/api/studies/catalogue", `{"entry":"pawns"}`, jsonHdr); !decode[importBody](t, w.Body).Existing || len(f.asked()) != before {
		t.Errorf("an entry already added by link: %d %s", w.Code, w.Body)
	}
	// the answers: no such entry, the study gone from Lichess
	for entry, c := range map[string]struct {
		status int
		text   string
	}{
		"nothing": {404, "no entry nothing"},
		"gone":    {404, "no such study, or it isn't public"},
	} {
		if w := do(s, "POST", "/api/studies/catalogue", `{"entry":"`+entry+`"}`, jsonHdr); w.Code != c.status || !strings.Contains(errorOf(t, w.Body), c.text) {
			t.Errorf("POST catalogue %s: %d %s", entry, w.Code, w.Body)
		}
	}
	// the body: none, not JSON, and no entry named are asked for as the other routes are
	for _, body := range []string{"", "nope", `{}`, `{"entry":""}`} {
		if w := do(s, "POST", "/api/studies/catalogue", body, jsonHdr); w.Code != 400 && w.Code != 404 {
			t.Errorf("catalogue body %q: %d %s", body, w.Code, w.Body)
		}
	}
	for status, want := range map[int]int{429: 429, 500: 502} {
		f.mu.Lock()
		f.status["GONEGONE"] = status
		f.mu.Unlock()
		if w := do(s, "POST", "/api/studies/catalogue", `{"entry":"gone"}`, jsonHdr); w.Code != want {
			t.Errorf("Lichess %d: %d %s", status, w.Code, w.Body)
		}
	}
	// the other study routes still reach their handlers
	if w := do(s, "POST", "/api/studies/restore", `{"key":"nope"}`, jsonHdr); w.Code == http.StatusNotFound && strings.Contains(w.Body.String(), "404 page not found") {
		t.Errorf("restore: %s", w.Body)
	}
	if w := do(s, "POST", "/api/studies/st-li-ABCDEFGH/whatever", "", jsonHdr); w.Code != http.StatusNotFound {
		t.Errorf("an unknown action: %d", w.Code)
	}
}

func TestStudiesByUser(t *testing.T) {
	f := &fakeFind{
		studies: map[string]string{"ABCDEFGH": smallStudy},
		lists:   map[string][]string{"Someone": {"ABCDEFGH", "OTHERONE"}, "Z_sl": {"ABCDEFGH", "PRIVATE1"}},
		private: map[string]bool{"PRIVATE1": true},
		players: map[string]bool{"Someone": true, "Z_sl": true, "Empty": true},
		status:  map[string]int{"by:Busy": 429, "by:Broken": 500},
	}
	s := findServer(t, f)
	type listed struct {
		User    string
		Studies []struct {
			ID        string
			Study     string
			Name      string
			CreatedAt int64
			UpdatedAt int64
			Topics    []string
			Local     bool
		}
	}
	w := do(s, "GET", "/api/studies/lichess/by/Someone", "", nil)
	got := decode[listed](t, w.Body)
	if w.Code != 200 || got.User != "Someone" || len(got.Studies) != 2 || got.Studies[0].Study != "ABCDEFGH" || got.Studies[0].Local || got.Studies[0].CreatedAt != 1700000000000 ||
		got.Studies[1].Study != "OTHERONE" || got.Studies[0].Name != "Study ABCDEFGH" || !slices.Equal(got.Studies[0].Topics, []string{"Endgame"}) ||
		got.Studies[0].ID != "st-li-ABCDEFGH" || got.Studies[1].ID != "st-li-OTHERONE" {
		t.Fatalf("by user: %d %s", w.Code, w.Body)
	}
	// one is on the shelf now: it says so
	if w := do(s, "POST", "/api/studies/lichess", `{"url":"ABCDEFGH"}`, jsonHdr); w.Code != 200 {
		t.Fatal(w.Body)
	}
	got = decode[listed](t, do(s, "GET", "/api/studies/lichess/by/Someone", "", nil).Body)
	if !got.Studies[0].Local || got.Studies[1].Local {
		t.Errorf("local = %v %v", got.Studies[0].Local, got.Studies[1].Local)
	}
	// a player with no studies: an empty list, not a 404; the name nobody has: 404
	w = do(s, "GET", "/api/studies/lichess/by/Empty", "", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"studies":[]`) {
		t.Errorf("a player with none: %d %s", w.Code, w.Body)
	}
	for url, c := range map[string]struct {
		status int
		text   string
	}{
		"/api/studies/lichess/by/Nobody": {404, "Lichess has no player called Nobody"},
		"/api/studies/lichess/by/a":      {404, "Lichess has no player called a"},
		"/api/studies/lichess/by/Busy":   {429, "Lichess is busy"},
		"/api/studies/lichess/by/Broken": {502, "Lichess couldn't be reached"},
	} {
		if w := do(s, "GET", url, "", nil); w.Code != c.status || !strings.Contains(errorOf(t, w.Body), c.text) {
			t.Errorf("GET %s: %d %s", url, w.Code, w.Body)
		}
	}
	// "a" never reached Lichess (a name has 2 to 30 characters)
	for _, r := range f.asked() {
		if strings.Contains(r, "/by/a ") {
			t.Errorf("asked Lichess for %s", r)
		}
	}
}

// The token goes to Lichess only when the sign-in has study:read: for a study, a list, the source and a refresh.
func TestStudyTokenOnlyWithTheScope(t *testing.T) {
	newFind := func() *fakeFind {
		return &fakeFind{
			studies:  map[string]string{"ABCDEFGH": smallStudy, "PRIVATE1": strings.ReplaceAll(smallStudy, "Fundamentals", "Private")},
			private:  map[string]bool{"PRIVATE1": true},
			modified: map[string]string{"ABCDEFGH": "Tue, 01 Dec 2026 10:20:30 GMT", "PRIVATE1": "Tue, 01 Dec 2026 10:20:30 GMT"},
			lists:    map[string][]string{"Z_sl": {"ABCDEFGH", "PRIVATE1"}},
			players:  map[string]bool{"Z_sl": true},
		}
	}
	calls := func(s *Server) {
		do(s, "POST", "/api/studies/lichess", `{"url":"ABCDEFGH"}`, jsonHdr)
		do(s, "GET", "/api/studies/lichess/by/Z_sl", "", nil)
		do(s, "GET", "/api/studies/st-li-ABCDEFGH/source", "", nil)
		do(s, "POST", "/api/studies/st-li-ABCDEFGH/refresh", "", jsonHdr)
	}

	// signed in with the scope: all four send the token
	f := newFind()
	s := findServer(t, f)
	signInWith(t, s, "board:play", "study:read")
	calls(s)
	if got := f.asked(); len(got) != 4 {
		t.Fatalf("requests = %v", got)
	}
	for _, r := range f.asked() {
		if !strings.HasSuffix(r, " Bearer "+findToken) {
			t.Errorf("sent without the token: %s", r)
		}
	}
	// and the private study can be added, and the list holds it
	if w := do(s, "POST", "/api/studies/lichess", `{"url":"PRIVATE1"}`, jsonHdr); w.Code != 200 {
		t.Errorf("a private study with the scope: %d %s", w.Code, w.Body)
	}
	if w := do(s, "GET", "/api/studies/lichess/by/Z_sl", "", nil); !strings.Contains(w.Body.String(), "PRIVATE1") {
		t.Errorf("the list lacks the private study: %s", w.Body)
	}

	// signed in without it (an older sign-in): all anonymous, private studies are as unreachable as ever
	f = newFind()
	s = findServer(t, f)
	signInWith(t, s, "board:play", "challenge:read", "challenge:write")
	calls(s)
	for _, r := range f.asked() {
		if !strings.HasSuffix(r, " ") {
			t.Errorf("sent with a token: %s", r)
		}
	}
	if w := do(s, "POST", "/api/studies/lichess", `{"url":"PRIVATE1"}`, jsonHdr); w.Code != 404 {
		t.Errorf("a private study without the scope: %d %s", w.Code, w.Body)
	}
	if w := do(s, "GET", "/api/studies/lichess/by/Z_sl", "", nil); strings.Contains(w.Body.String(), "PRIVATE1") {
		t.Errorf("the list holds the private study: %s", w.Body)
	}

	// signed out: anonymous; a sign-in Lichess refused (marked invalid): anonymous
	f = newFind()
	s = findServer(t, f)
	calls(s)
	for _, r := range f.asked() {
		if !strings.HasSuffix(r, " ") {
			t.Errorf("signed out, sent with a token: %s", r)
		}
	}
	if err := s.store.SetAuth(store.Auth{ID: "z_sl", Username: "Z_sl", Token: findToken, Scopes: []string{"study:read"}, Invalid: true}); err != nil {
		t.Fatal(err)
	}
	n := len(f.asked())
	do(s, "GET", "/api/studies/lichess/by/Z_sl", "", nil)
	if r := f.asked()[n]; !strings.HasSuffix(r, " ") {
		t.Errorf("an invalid sign-in sent its token: %s", r)
	}
}

// A token Lichess refuses is marked invalid, and the question is asked again anonymously, which a public study allows.
func TestStudyRefusedTokenTriesAnonymously(t *testing.T) {
	f := &fakeFind{studies: map[string]string{"ABCDEFGH": smallStudy, "PRIVATE1": smallStudy}, private: map[string]bool{"PRIVATE1": true}, refuseToken: findToken}
	s := findServer(t, f)
	signInWith(t, s, "study:read")
	w := do(s, "POST", "/api/studies/lichess", `{"url":"ABCDEFGH"}`, jsonHdr)
	if w.Code != 200 {
		t.Fatalf("a public study with a refused token: %d %s", w.Code, w.Body)
	}
	if got := f.asked(); len(got) != 2 || !strings.HasSuffix(got[0], " Bearer "+findToken) || !strings.HasSuffix(got[1], " ") {
		t.Errorf("requests = %v", got)
	}
	if a, _, _ := s.store.Auth(); !a.Invalid {
		t.Error("the sign-in wasn't marked invalid")
	}
	// the next ones are anonymous from the start
	do(s, "GET", "/api/studies/st-li-ABCDEFGH/source", "", nil)
	if got := f.asked(); len(got) != 3 || !strings.HasSuffix(got[2], " ") {
		t.Errorf("requests = %v", got)
	}
	// a private study is then not found (the answer asks to sign in: Lichess gave a 404 to the anonymous question)
	if w := do(s, "POST", "/api/studies/lichess", `{"url":"PRIVATE1"}`, jsonHdr); w.Code != 404 {
		t.Errorf("private after the refusal: %d %s", w.Code, w.Body)
	}
}

func TestStudySource(t *testing.T) {
	f := &fakeFind{
		studies:  map[string]string{"ABCDEFGH": smallStudy},
		modified: map[string]string{"ABCDEFGH": "Tue, 01 Dec 2026 10:20:30 GMT"},
		status:   map[string]int{},
	}
	s := findServer(t, f)
	if w := do(s, "POST", "/api/studies/lichess", `{"url":"ABCDEFGH"}`, jsonHdr); w.Code != 200 {
		t.Fatal(w.Body)
	}
	type src struct {
		Modified *string `json:"modified"`
		Fetched  string  `json:"fetched"`
		Changed  *bool   `json:"changed"`
	}
	get := func() (int, src) {
		w := do(s, "GET", "/api/studies/st-li-ABCDEFGH/source", "", nil)
		return w.Code, decode[src](t, w.Body)
	}
	// unchanged: the same Last-Modified
	if code, got := get(); code != 200 || got.Modified == nil || *got.Modified != "2026-12-01T10:20:30Z" || got.Changed == nil || *got.Changed || got.Fetched == "" {
		t.Errorf("unchanged: %d %+v", code, got)
	}
	if r := f.requests[len(f.requests)-1]; r.Method != http.MethodHead || r.URL.Path != "/api/study/ABCDEFGH.pgn" {
		t.Errorf("source asked %s %s", r.Method, r.URL.Path)
	}
	// changed on Lichess
	f.mu.Lock()
	f.modified["ABCDEFGH"] = "Fri, 04 Dec 2026 09:00:00 GMT"
	f.mu.Unlock()
	if code, got := get(); code != 200 || got.Changed == nil || !*got.Changed || *got.Modified != "2026-12-04T09:00:00Z" {
		t.Errorf("changed: %d %+v", code, got)
	}
	// Lichess giving no Last-Modified: null, not a guess
	f.mu.Lock()
	f.modified["ABCDEFGH"] = ""
	f.mu.Unlock()
	w := do(s, "GET", "/api/studies/st-li-ABCDEFGH/source", "", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"changed":null`) || !strings.Contains(w.Body.String(), `"modified":null`) {
		t.Errorf("no Last-Modified: %d %s", w.Code, w.Body)
	}
	// errors: not from Lichess 400, not here 404, gone from Lichess 404, busy 429
	imp := importStudy(t, s, `,"name":"mine.pgn"`).Study
	for url, c := range map[string]struct {
		status int
		text   string
	}{
		"/api/studies/" + imp.ID + "/source": {400, "didn't come from Lichess"},
		"/api/studies/st-li-ZZZZZZZZ/source": {404, "no study st-li-ZZZZZZZZ"},
		"/api/studies/not-an-id/source":      {400, "isn't a valid study id"},
	} {
		if w := do(s, "GET", url, "", nil); w.Code != c.status || !strings.Contains(errorOf(t, w.Body), c.text) {
			t.Errorf("GET %s: %d %s", url, w.Code, w.Body)
		}
	}
	f.mu.Lock()
	f.status["ABCDEFGH"] = 404
	f.mu.Unlock()
	if w := do(s, "GET", "/api/studies/st-li-ABCDEFGH/source", "", nil); w.Code != 404 {
		t.Errorf("gone from Lichess: %d %s", w.Code, w.Body)
	}
	f.mu.Lock()
	f.status["ABCDEFGH"] = 429
	f.mu.Unlock()
	if w := do(s, "GET", "/api/studies/st-li-ABCDEFGH/source", "", nil); w.Code != 429 {
		t.Errorf("busy: %d %s", w.Code, w.Body)
	}
}

func TestStudyRefresh(t *testing.T) {
	f := &fakeFind{
		studies:  map[string]string{"ABCDEFGH": smallStudy},
		modified: map[string]string{"ABCDEFGH": "Tue, 01 Dec 2026 10:20:30 GMT"},
	}
	s := findServer(t, f)
	if w := do(s, "POST", "/api/studies/catalogue", `{"entry":"basics"}`, jsonHdr); w.Code != 200 {
		t.Fatal(w.Body)
	}
	id := "st-li-ABCDEFGH"
	// Eric's own: a title, a place in chapter 2, a note in the side file
	if w := do(s, "PATCH", "/api/studies/"+id, `{"title":"My Basics","language":"de","topics":["tactics"]}`, jsonHdr); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if w := do(s, "PUT", "/api/studies/"+id+"/place", `{"chapter":2,"path":""}`, jsonHdr); w.Code != 204 {
		t.Fatal(w.Body)
	}
	if err := s.store.UpdateStudySide(id, func(side map[string]json.RawMessage) error {
		side["notes"] = json.RawMessage(`{"1|k|e2e4":"mine"}`)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	side, _ := s.store.StudySide(id)

	// nothing changed on Lichess: the same answer, changed false
	type answer struct {
		Study   studyBody
		Changed bool
	}
	w := do(s, "POST", "/api/studies/"+id+"/refresh", "", jsonHdr)
	if got := decode[answer](t, w.Body); w.Code != 200 || got.Changed || got.Study.Title != "My Basics" {
		t.Fatalf("unchanged: %d %s", w.Code, w.Body)
	}
	// it changed: a third chapter
	f.mu.Lock()
	f.studies["ABCDEFGH"] = smallStudy + "\n" + strings.Replace(smallStudy[strings.Index(smallStudy, "[Event \"Fundamentals: Endgame"):], "Endgame", "Third", -1)
	f.modified["ABCDEFGH"] = "Fri, 04 Dec 2026 09:00:00 GMT"
	f.mu.Unlock()
	w = do(s, "POST", "/api/studies/"+id+"/refresh", "", jsonHdr)
	got := decode[answer](t, w.Body)
	if w.Code != 200 || !got.Changed || got.Study.Chapters != float64(3) || got.Study.Title != "My Basics" || got.Study.Language != "de" || !slices.Equal(got.Study.Topics, []string{"tactics"}) ||
		got.Study.Source.Modified != "2026-12-04T09:00:00Z" || got.Study.Source.Kind != "catalogue" || !got.Study.Local {
		t.Fatalf("changed: %d %s", w.Code, w.Body)
	}
	// the shelf shows the new chapters, and his place and notes are untouched
	d := decode[struct {
		Chapters []struct{ Number int } `json:"chapters"`
		Place    *struct{ Chapter int } `json:"place"`
		Source   struct{ Fetched string }
	}](t, do(s, "GET", "/api/studies/"+id, "", nil).Body)
	if len(d.Chapters) != 3 || d.Place == nil || d.Place.Chapter != 2 {
		t.Errorf("study = %+v", d)
	}
	if after, _ := s.store.StudySide(id); string(after) != string(side) && !strings.Contains(string(after), `"notes":{"1|k|e2e4":"mine"}`) {
		t.Errorf("side file = %s, was %s", after, side)
	}
	if w := do(s, "GET", "/api/studies/"+id+"/chapters/3", "", nil); w.Code != 200 {
		t.Errorf("the new chapter: %d %s", w.Code, w.Body)
	}
	// and the source now says nothing has changed
	if w := do(s, "GET", "/api/studies/"+id+"/source", "", nil); !strings.Contains(w.Body.String(), `"changed":false`) {
		t.Errorf("source after: %s", w.Body)
	}
	// it shrinks to one chapter: his place (chapter 2) is in a chapter that is gone, and nothing on the server breaks
	f.mu.Lock()
	f.studies["ABCDEFGH"] = smallStudy[:strings.Index(smallStudy, "[Event \"Fundamentals: Endgame")]
	f.mu.Unlock()
	if w := do(s, "POST", "/api/studies/"+id+"/refresh", "", jsonHdr); w.Code != 200 {
		t.Fatalf("shrunk: %d %s", w.Code, w.Body)
	}
	for _, u := range []string{"/api/studies", "/api/studies/" + id, "/api/studies/" + id + "/chapters/1", "/api/studies/" + id + "/pgn"} {
		if w := do(s, "GET", u, "", nil); w.Code != 200 {
			t.Errorf("GET %s after the chapter went: %d %s", u, w.Code, w.Body)
		}
	}
	if w := do(s, "GET", "/api/studies/"+id+"/chapters/2", "", nil); w.Code != 404 {
		t.Errorf("the chapter that went: %d", w.Code)
	}
	if w := do(s, "PUT", "/api/studies/"+id+"/place", `{"chapter":2,"path":""}`, jsonHdr); w.Code != 400 {
		t.Errorf("a place in it: %d", w.Code)
	}
	// errors: an import isn't from Lichess (400), no such study 404, Lichess busy 429, a text with no game 400 and nothing lost
	imp := importStudy(t, s, `,"name":"mine.pgn"`).Study
	if w := do(s, "POST", "/api/studies/"+imp.ID+"/refresh", "", jsonHdr); w.Code != 400 || !strings.Contains(errorOf(t, w.Body), "didn't come from Lichess") {
		t.Errorf("an import: %d %s", w.Code, w.Body)
	}
	if w := do(s, "POST", "/api/studies/st-li-ZZZZZZZZ/refresh", "", jsonHdr); w.Code != 404 {
		t.Errorf("no such study: %d %s", w.Code, w.Body)
	}
	f.mu.Lock()
	f.studies["ABCDEFGH"] = "this is no game"
	f.mu.Unlock()
	before, _ := s.store.ReadStudyPGN(id)
	if w := do(s, "POST", "/api/studies/"+id+"/refresh", "", jsonHdr); w.Code != 400 {
		t.Errorf("no game: %d %s", w.Code, w.Body)
	}
	if after, _ := s.store.ReadStudyPGN(id); string(after) != string(before) {
		t.Error("the study was replaced by a text with no game")
	}
	f.mu.Lock()
	f.status = map[string]int{"ABCDEFGH": 429}
	f.mu.Unlock()
	if w := do(s, "POST", "/api/studies/"+id+"/refresh", "", jsonHdr); w.Code != 429 {
		t.Errorf("busy: %d %s", w.Code, w.Body)
	}
}

// Finding and refreshing studies are shelf routes: the fair-play lock leaves them open.
func TestStudyFindingIsNotLocked(t *testing.T) {
	f := &fakeFind{
		studies: map[string]string{"ABCDEFGH": smallStudy},
		lists:   map[string][]string{"Someone": {"ABCDEFGH"}},
		players: map[string]bool{"Someone": true},
	}
	s := findServer(t, f)
	if w := do(s, "POST", "/api/studies/lichess", `{"url":"ABCDEFGH"}`, jsonHdr); w.Code != 200 {
		t.Fatal(w.Body)
	}
	lockWith(t, s, eventGame("qf9BRm9Q"))
	for _, c := range [][2]string{
		{"GET", "/api/studies?source=catalogue"},
		{"GET", "/api/studies/lichess/by/Someone"},
		{"GET", "/api/studies/st-li-ABCDEFGH/source"},
		{"POST", "/api/studies/st-li-ABCDEFGH/refresh"},
		{"POST", "/api/studies/catalogue"},
		{"DELETE", "/api/studies/st-li-ABCDEFGH/orphans"},
	} {
		body := ""
		if c[1] == "/api/studies/catalogue" {
			body = `{"entry":"pawns"}`
		}
		if w := do(s, c[0], c[1], body, jsonHdr); w.Code == http.StatusForbidden {
			t.Errorf("%s %s while locked: %d %s", c[0], c[1], w.Code, w.Body)
		}
	}
}

// The notes on a chapter Lichess dropped are kept (the side file) and listed by the study's route; DELETE …/orphans
// removes them and nothing else.
func TestStudyOrphans(t *testing.T) {
	f := &fakeFind{studies: map[string]string{"ABCDEFGH": smallStudy}}
	s := findServer(t, f)
	if w := do(s, "POST", "/api/studies/lichess", `{"url":"ABCDEFGH"}`, jsonHdr); w.Code != 200 {
		t.Fatal(w.Body)
	}
	id := "st-li-ABCDEFGH"
	start := func(n string) string {
		return decode[struct {
			StartKey string `json:"startKey"`
		}](t, do(s, "GET", "/api/studies/"+id+"/chapters/"+n, "", nil).Body).StartKey
	}
	for n, text := range map[int]string{1: "On the centre.", 2: "On the endgame."} {
		body, _ := json.Marshal(map[string]any{"chapter": n, "key": start(strconv.Itoa(n)), "uci": "", "text": text})
		if w := do(s, "PUT", "/api/studies/"+id+"/notes", string(body), jsonHdr); w.Code != 200 {
			t.Fatalf("note %d: %d %s", n, w.Code, w.Body)
		}
	}
	getStudy := func() (map[string]json.RawMessage, []struct{ Text string }) {
		w := do(s, "GET", "/api/studies/"+id, "", nil)
		m := map[string]json.RawMessage{}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &m) != nil {
			t.Fatalf("GET study: %d %s", w.Code, w.Body)
		}
		var o []struct{ Text string }
		json.Unmarshal(m["orphans"], &o)
		return m, o
	}
	if m, _ := getStudy(); m["orphans"] != nil {
		t.Errorf("a study that lost no chapter has orphans: %s", m["orphans"])
	}
	// Lichess drops the second chapter: its note is an orphan, the first chapter's is still its own
	f.mu.Lock()
	f.studies["ABCDEFGH"] = smallStudy[:strings.Index(smallStudy, "[Event \"Fundamentals: Endgame")]
	f.mu.Unlock()
	if w := do(s, "POST", "/api/studies/"+id+"/refresh", "", jsonHdr); w.Code != 200 {
		t.Fatalf("refresh: %d %s", w.Code, w.Body)
	}
	if _, o := getStudy(); len(o) != 1 || o[0].Text != "On the endgame." {
		t.Fatalf("orphans = %+v", o)
	}
	if body := do(s, "GET", "/api/studies/"+id+"/chapters/1", "", nil).Body.String(); !strings.Contains(body, "On the centre.") || strings.Contains(body, "On the endgame.") {
		t.Errorf("chapter 1 after the refresh: %.300s", body)
	}
	// removing them: 204, the other note stays, and again is the same
	for range 2 {
		if w := do(s, "DELETE", "/api/studies/"+id+"/orphans", "", jsonHdr); w.Code != http.StatusNoContent || w.Body.Len() != 0 {
			t.Fatalf("DELETE orphans: %d %s", w.Code, w.Body)
		}
		if m, _ := getStudy(); m["orphans"] != nil {
			t.Errorf("orphans after removing them: %s", m["orphans"])
		}
	}
	if body := do(s, "GET", "/api/studies/"+id+"/chapters/1", "", nil).Body.String(); !strings.Contains(body, "On the centre.") {
		t.Errorf("chapter 1's note went with the orphans: %.300s", body)
	}
	// a study that isn't there and an id that can't be one
	if w := do(s, "DELETE", "/api/studies/st-li-ZZZZZZZZ/orphans", "", jsonHdr); w.Code != 404 {
		t.Errorf("no such study: %d %s", w.Code, w.Body)
	}
	if w := do(s, "DELETE", "/api/studies/not-a-study/orphans", "", jsonHdr); w.Code != 400 {
		t.Errorf("a bad id: %d %s", w.Code, w.Body)
	}
}
