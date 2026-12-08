package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/store"
)

// fakeCards is a Lichess that knows two players, Rival and Newbie, and a record of games between Z_sl and Rival.
type fakeCards struct {
	mu      sync.Mutex
	paths   []string // path and query of each request
	auth    []string
	code    int           // not 0: every request is answered with it
	delay   time.Duration // each request takes this long
	running int
	most    int    // the most requests at once
	during  func() // called inside each request, to look at the server then
}

const rivalJSON = `{"id":"rival","username":"RiVaL","title":"IM","url":"https://lichess.org/@/RiVaL","profile":{"flag":"DE"},
	"perfs":{"bullet":{"games":0,"rating":1500,"prov":true},"blitz":{"games":812,"rating":1950},"rapid":{"games":9,"rating":1700,"prov":true},
	"puzzle":{"games":300,"rating":2200}}}`

const cardRecord = `{"id":"g1","status":"mate","winner":"white","players":{"white":{"user":{"id":"z_sl"}},"black":{"user":{"id":"rival"}}}}
{"id":"g2","status":"resign","winner":"white","players":{"white":{"user":{"id":"rival"}},"black":{"user":{"id":"z_sl"}}}}
{"id":"g3","status":"draw","players":{"white":{"user":{"id":"rival"}},"black":{"user":{"id":"z_sl"}}}}
{"id":"g4","status":"aborted","players":{"white":{"user":{"id":"rival"}},"black":{"user":{"id":"z_sl"}}}}
`

func (f *fakeCards) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	f.paths = append(f.paths, r.URL.RequestURI())
	f.auth = append(f.auth, r.Header.Get("Authorization"))
	f.running++
	f.most = max(f.most, f.running)
	code, delay, during := f.code, f.delay, f.during
	f.mu.Unlock()
	defer func() { f.mu.Lock(); f.running--; f.mu.Unlock() }()
	if during != nil {
		during()
	}
	time.Sleep(delay)
	switch p := strings.ToLower(r.URL.Path); {
	case code != 0:
		w.WriteHeader(code)
	case p == "/api/user/rival":
		w.Write([]byte(rivalJSON))
	case p == "/api/user/newbie":
		w.Write([]byte(`{"id":"newbie","username":"Newbie","perfs":{"blitz":{"games":0,"rating":1500,"prov":true}}}`))
	case p == "/api/games/user/z_sl" && strings.EqualFold(r.URL.Query().Get("vs"), "rival"):
		w.Write([]byte(cardRecord))
	default:
		http.NotFound(w, r)
	}
}

func (f *fakeCards) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.paths)
}

// cardServer is a server signed in as Z_sl (token "tok") whose Lichess is the fake.
func cardServer(t *testing.T, f *fakeCards) *Server {
	t.Helper()
	s := newTestServer(t)
	hs := httptest.NewServer(f)
	t.Cleanup(hs.Close)
	s.UseSites(Sites{Lichess: hs.URL})
	if err := s.store.SetAuth(store.Auth{ID: "z_sl", Username: "Z_sl", Token: "tok"}); err != nil {
		t.Fatal(err)
	}
	return s
}

type cardBody struct {
	Name, Title, Flag, URL string
	Ratings                map[string]struct {
		Rating, Games int
		Prov          bool
	}
}

func TestPlayerCard(t *testing.T) {
	f := &fakeCards{}
	s := cardServer(t, f)
	w := do(s, "GET", "/api/lichess/players/rival", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("card: %d %s", w.Code, w.Body)
	}
	c := decode[cardBody](t, w.Body)
	if c.Name != "RiVaL" || c.Title != "IM" || c.Flag != "DE" || c.URL != "https://lichess.org/@/RiVaL" {
		t.Errorf("card: %+v", c)
	}
	if len(c.Ratings) != 2 || c.Ratings["blitz"].Rating != 1950 || c.Ratings["blitz"].Games != 812 || c.Ratings["blitz"].Prov ||
		!c.Ratings["rapid"].Prov || c.Ratings["rapid"].Games != 9 {
		t.Errorf("ratings: %+v", c.Ratings)
	}
	if f.paths[0] != "/api/user/rival" || f.auth[0] != "Bearer tok" {
		t.Errorf("asked %v with %v", f.paths, f.auth)
	}
	// again, in another case: from the cache
	for _, name := range []string{"rival", "RIVAL"} {
		if w := do(s, "GET", "/api/lichess/players/"+name, "", nil); w.Code != http.StatusOK || decode[cardBody](t, w.Body).Name != "RiVaL" {
			t.Errorf("again: %d %s", w.Code, w.Body)
		}
	}
	if f.count() != 1 {
		t.Errorf("Lichess was asked %d times: %v", f.count(), f.paths)
	}
	// a player with no games anywhere still has a card, with no ratings (an object, not null)
	w = do(s, "GET", "/api/lichess/players/newbie", "", nil)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"ratings":{}`) {
		t.Errorf("newbie: %d %s", w.Code, w.Body)
	}
}

// The cache forgets a profile after ten minutes and a record after half an hour.
func TestPlayerCardExpires(t *testing.T) {
	f := &fakeCards{}
	s := cardServer(t, f)
	now := time.Now()
	s.cards.now = func() time.Time { return now }
	do(s, "GET", "/api/lichess/players/rival", "", nil)
	do(s, "GET", "/api/lichess/players/rival/record?game=abcd1234", "", nil)
	now = now.Add(profileKeep - time.Second)
	do(s, "GET", "/api/lichess/players/rival", "", nil)
	do(s, "GET", "/api/lichess/players/rival/record?game=abcd1234", "", nil)
	if f.count() != 2 {
		t.Fatalf("before the end: %v", f.paths)
	}
	now = now.Add(2 * time.Second)
	do(s, "GET", "/api/lichess/players/rival", "", nil)
	do(s, "GET", "/api/lichess/players/rival/record?game=abcd1234", "", nil)
	if f.count() != 3 {
		t.Fatalf("after ten minutes: %v", f.paths)
	}
	now = now.Add(recordKeep)
	do(s, "GET", "/api/lichess/players/rival/record?game=abcd1234", "", nil)
	if f.count() != 4 {
		t.Fatalf("after half an hour: %v", f.paths)
	}
}

func TestCardCacheStaysSmall(t *testing.T) {
	c := newCardCache()
	now := time.Now()
	c.now = func() time.Time { return now }
	for i := range 3 * cardCacheLimit {
		now = now.Add(time.Second)
		put(c, c.profiles, string(rune('a'+i%26))+strings.Repeat("x", i), cardProfile{}, time.Hour)
	}
	if len(c.profiles) > cardCacheLimit {
		t.Errorf("%d profiles kept", len(c.profiles))
	}
	now = now.Add(2 * time.Hour)
	put(c, c.profiles, "last", cardProfile{}, time.Hour)
	if len(c.profiles) != 1 {
		t.Errorf("%d profiles kept after they expired", len(c.profiles))
	}
}

func TestPlayerCardAnonymous(t *testing.T) {
	f := &fakeCards{}
	s := cardServer(t, f)
	if err := s.store.ClearAuth(); err != nil {
		t.Fatal(err)
	}
	if w := do(s, "GET", "/api/lichess/players/rival", "", nil); w.Code != http.StatusOK {
		t.Fatalf("signed out: %d %s", w.Code, w.Body)
	}
	if f.auth[0] != "" {
		t.Errorf("signed out, asked with %q", f.auth[0])
	}
}

func TestPlayerCardRefusals(t *testing.T) {
	f := &fakeCards{}
	s := cardServer(t, f)
	for _, name := range []string{"a", "x.y", "has%20space", strings.Repeat("a", 31), "caf%C3%A9"} {
		w := do(s, "GET", "/api/lichess/players/"+name, "", nil)
		if w.Code != http.StatusBadRequest || !strings.Contains(errorOf(t, w.Body), "isn't a Lichess name") {
			t.Errorf("%q: %d %s", name, w.Code, w.Body)
		}
		if w := do(s, "GET", "/api/lichess/players/"+name+"/record?game=abcd1234", "", nil); w.Code != http.StatusBadRequest {
			t.Errorf("%q record: %d %s", name, w.Code, w.Body)
		}
	}
	if f.count() != 0 {
		t.Errorf("Lichess was asked for a bad name: %v", f.paths)
	}
	w := do(s, "GET", "/api/lichess/players/nobody", "", nil)
	if w.Code != http.StatusNotFound || errorOf(t, w.Body) != "Lichess has no player called nobody." {
		t.Errorf("nobody: %d %s", w.Code, w.Body)
	}
	if w := do(s, "GET", "/api/lichess/players/nobody", "", nil); w.Code != http.StatusNotFound || f.count() != 2 {
		t.Errorf("a missing player isn't kept: %d, asked %d times", w.Code, f.count())
	}
}

func TestPlayerRecord(t *testing.T) {
	f := &fakeCards{}
	s := cardServer(t, f)
	w := do(s, "GET", "/api/lichess/players/Rival/record?game=abcd1234", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("record: %d %s", w.Code, w.Body)
	}
	if got := decode[map[string]int](t, w.Body); got["win"] != 1 || got["loss"] != 1 || got["draw"] != 1 || got["games"] != 3 {
		t.Errorf("record: %v", got)
	}
	if len(f.paths) != 1 || !strings.HasPrefix(f.paths[0], "/api/games/user/Z_sl?") || !strings.Contains(f.paths[0], "vs=Rival") || f.auth[0] != "Bearer tok" {
		t.Errorf("asked %v with %v", f.paths, f.auth)
	}
	do(s, "GET", "/api/lichess/players/rival/record?game=abcd1234", "", nil) // the same game: kept
	if f.count() != 1 {
		t.Errorf("asked again: %v", f.paths)
	}
	do(s, "GET", "/api/lichess/players/rival/record?game=efgh5678", "", nil) // the next game: asked again
	if f.count() != 2 {
		t.Errorf("next game: %v", f.paths)
	}
}

func TestPlayerRecordRefusals(t *testing.T) {
	f := &fakeCards{}
	s := cardServer(t, f)
	for _, name := range []string{"z_sl", "Z_SL"} {
		w := do(s, "GET", "/api/lichess/players/"+name+"/record?game=abcd1234", "", nil)
		if w.Code != http.StatusBadRequest || !strings.Contains(errorOf(t, w.Body), "you") {
			t.Errorf("own name %s: %d %s", name, w.Code, w.Body)
		}
	}
	for _, q := range []string{"", "?game=", "?game=short", "?game=abcd1234/../x"} {
		if w := do(s, "GET", "/api/lichess/players/rival/record"+q, "", nil); w.Code != http.StatusBadRequest {
			t.Errorf("%q: %d %s", q, w.Code, w.Body)
		}
	}
	if f.count() != 0 {
		t.Errorf("Lichess was asked: %v", f.paths)
	}
	// signed out, or with a sign-in Lichess refused: sign in again
	if err := s.store.SetAuth(store.Auth{ID: "z_sl", Username: "Z_sl", Token: "tok", Invalid: true}); err != nil {
		t.Fatal(err)
	}
	if w := do(s, "GET", "/api/lichess/players/rival/record?game=abcd1234", "", nil); w.Code != http.StatusUnauthorized ||
		errorOf(t, w.Body) != "Lichess no longer accepts the sign-in: sign in again." {
		t.Errorf("invalid sign-in: %d %s", w.Code, w.Body)
	}
	s.store.ClearAuth()
	if w := do(s, "GET", "/api/lichess/players/rival/record?game=abcd1234", "", nil); w.Code != http.StatusUnauthorized {
		t.Errorf("signed out: %d %s", w.Code, w.Body)
	}
	if f.count() != 0 {
		t.Errorf("Lichess was asked: %v", f.paths)
	}
}

// Lichess's refusals: 401 marks the sign-in invalid, 429 is "busy" (and isn't kept), a break is a failure.
func TestCardLichessErrors(t *testing.T) {
	f := &fakeCards{code: http.StatusUnauthorized}
	s := cardServer(t, f)
	w := do(s, "GET", "/api/lichess/players/rival/record?game=abcd1234", "", nil)
	if w.Code != http.StatusUnauthorized {
		t.Errorf("401: %d %s", w.Code, w.Body)
	}
	if s.lichessToken() != "" {
		t.Error("the sign-in wasn't marked invalid")
	}
	// a card by the profile route: the same, for the token it was asked with
	s = cardServer(t, &fakeCards{code: http.StatusUnauthorized})
	if w := do(s, "GET", "/api/lichess/players/rival", "", nil); w.Code != http.StatusUnauthorized || s.lichessToken() != "" {
		t.Errorf("profile 401: %d %s", w.Code, w.Body)
	}

	f = &fakeCards{code: http.StatusTooManyRequests}
	s = cardServer(t, f)
	start := time.Now()
	for _, path := range []string{"/api/lichess/players/rival", "/api/lichess/players/rival/record?game=abcd1234"} {
		w := do(s, "GET", path, "", nil)
		if w.Code != http.StatusTooManyRequests || errorOf(t, w.Body) != "Lichess is busy: try again in a minute." {
			t.Errorf("%s 429: %d %s", path, w.Code, w.Body)
		}
	}
	if d := time.Since(start); d > 5*time.Second {
		t.Errorf("a 429 took %v: a person is waiting", d)
	}
	f.mu.Lock()
	f.code = http.StatusInternalServerError
	f.mu.Unlock()
	if w := do(s, "GET", "/api/lichess/players/rival/record?game=abcd1234", "", nil); w.Code != http.StatusBadGateway {
		t.Errorf("500: %d %s", w.Code, w.Body)
	}
}

// One request at a time: two cards at once ask Lichess one after the other.
func TestCardsAskOneAtATime(t *testing.T) {
	f := &fakeCards{delay: 40 * time.Millisecond}
	s := cardServer(t, f)
	var wg sync.WaitGroup
	for _, path := range []string{"/api/lichess/players/rival", "/api/lichess/players/newbie", "/api/lichess/players/rival/record?game=abcd1234"} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if w := do(s, "GET", path, "", nil); w.Code != http.StatusOK {
				t.Errorf("%s: %d %s", path, w.Code, w.Body)
			}
		}()
	}
	wg.Wait()
	if f.count() != 3 || f.most != 1 {
		t.Errorf("%d requests, %d at once", f.count(), f.most)
	}
}

// The site is held while a card asks: a sync of Lichess is paused then, and goes on after.
func TestCardHoldsLichess(t *testing.T) {
	f := &fakeCards{}
	s := cardServer(t, f)
	sf := withLichess(s, &fakeLichess{games: fakeGames(5), block: make(chan struct{})})
	do(s, "POST", "/api/players", `{"site":"lichess","name":"Z_sl"}`, jsonHdr)
	<-sf.block // the sync is streaming
	var paused string
	f.mu.Lock()
	f.during = func() { paused = s.sync.Paused(store.Lichess) }
	f.mu.Unlock()
	if w := do(s, "GET", "/api/lichess/players/rival", "", nil); w.Code != http.StatusOK {
		t.Fatalf("card: %d %s", w.Code, w.Body)
	}
	if paused != "Z_sl" {
		t.Errorf("while the card asked, the paused sync was %q", paused)
	}
	until(t, "the sync to go on", func() bool { return s.sync.Paused(store.Lichess) == "" })
}

// The card isn't refused while a game is in progress (the fair-play lock): it is what lichess.org shows anyway.
func TestCardsWorkUnderTheFairPlayLock(t *testing.T) {
	f := &fakeCards{}
	s := cardServer(t, f)
	lockWith(t, s, eventGame("abcd1234"))
	if !s.live.view().Locked {
		t.Fatal("the lock isn't on")
	}
	for _, path := range []string{"/api/lichess/players/rival", "/api/lichess/players/rival/record?game=abcd1234"} {
		if w := do(s, "GET", path, "", nil); w.Code != http.StatusOK {
			t.Errorf("%s under the lock: %d %s", path, w.Code, w.Body)
		}
	}
}
