package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket/wsjson"

	"ericscastle/internal/lichess"
	"ericscastle/internal/store"
)

// oauthLichess is a fake Lichess for the sign-in: the token exchange, the account, revoking, and the sync's
// user and games.
type oauthLichess struct {
	t          *testing.T
	token      string
	failRevoke bool
	unauth     bool // the games stream answers 401 (a refused token)

	mu        sync.Mutex
	forms     []url.Values
	revokes   int
	gamesAuth []string // the Authorization header of each games request
}

func (f *oauthLichess) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.URL.Path == "/api/token" && r.Method == http.MethodPost:
		b, _ := io.ReadAll(r.Body)
		form, _ := url.ParseQuery(string(b))
		f.mu.Lock()
		f.forms = append(f.forms, form)
		f.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"token_type": "Bearer", "access_token": f.token, "expires_in": 31536000, "refresh_token": "invalid_x"})
	case r.URL.Path == "/api/token" && r.Method == http.MethodDelete:
		f.mu.Lock()
		f.revokes++
		f.mu.Unlock()
		if f.failRevoke {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	case r.URL.Path == "/api/account":
		if r.Header.Get("Authorization") != "Bearer "+f.token {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"id":"z_sl","username":"Z_sl","title":"FM","perfs":{"blitz":{"games":9,"rating":1900}}}`)
	case strings.HasPrefix(r.URL.Path, "/api/user/"):
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"id":"z_sl","username":"Z_sl","title":"FM","url":"https://lichess.org/@/Z_sl","perfs":{"blitz":{"games":9,"rating":1900}}}`)
	case strings.HasPrefix(r.URL.Path, "/api/games/user/"):
		f.mu.Lock()
		f.gamesAuth = append(f.gamesAuth, r.Header.Get("Authorization"))
		f.mu.Unlock()
		if f.unauth {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/x-ndjson")
	default:
		http.NotFound(w, r)
	}
}

// withOAuth points s at the fake Lichess.
func withOAuth(t *testing.T, s *Server, f *oauthLichess) *httptest.Server {
	t.Helper()
	hs := httptest.NewServer(f)
	t.Cleanup(hs.Close)
	s.UseSites(Sites{Lichess: hs.URL})
	return hs
}

// login starts a sign-in from origin ("" = no Origin header) and returns its state and authorize URL.
func login(t *testing.T, s *Server, origin string) (state, at string) {
	t.Helper()
	hdr := map[string]string{"Content-Type": "application/json", "Sec-Fetch-Site": "same-origin"}
	if origin != "" {
		hdr["Origin"] = origin
	}
	w := do(s, "POST", "/api/lichess/login", `{}`, hdr)
	if w.Code != http.StatusOK {
		t.Fatalf("login: %d %s", w.Code, w.Body)
	}
	var body struct {
		URL string `json:"url"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(body.URL)
	if err != nil {
		t.Fatal(err)
	}
	return u.Query().Get("state"), body.URL
}

// callback calls the sign-in's callback with state and extra query params.
func callback(s *Server, state string, extra url.Values) *httptest.ResponseRecorder {
	q := url.Values{"state": {state}}
	for k, v := range extra {
		q[k] = v
	}
	return do(s, "GET", "/auth/lichess/callback?"+q.Encode(), "", nil)
}

func outcome(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	if w.Code != http.StatusSeeOther {
		t.Fatalf("callback: %d %s", w.Code, w.Body)
	}
	loc := w.Header().Get("Location")
	if !strings.HasPrefix(loc, "/#/settings/signin/") {
		t.Fatalf("Location = %q", loc)
	}
	return strings.TrimPrefix(loc, "/#/settings/signin/")
}

func TestLoginRedirect(t *testing.T) {
	s := newTestServer(t)
	s.AllowHosts("zak-pi.example.ts.net")
	cases := []struct {
		name, origin, want string
	}{
		{"a tailnet HTTPS origin", "https://zak-pi.example.ts.net:8484", "https://zak-pi.example.ts.net:8484/auth/lichess/callback"},
		{"a loopback http origin", "http://127.0.0.1:8484", "http://127.0.0.1:8484/auth/lichess/callback"},
		{"no Origin: the Host", "", "http://localhost:8484/auth/lichess/callback"},
	}
	for _, c := range cases {
		_, at := login(t, s, c.origin)
		u, err := url.Parse(at)
		if err != nil {
			t.Fatal(err)
		}
		q := u.Query()
		if got := q.Get("redirect_uri"); got != c.want {
			t.Errorf("%s: redirect_uri = %q, want %q", c.name, got, c.want)
		}
		if q.Get("client_id") != lichess.ClientID || q.Get("response_type") != "code" || q.Get("code_challenge_method") != "S256" ||
			q.Get("code_challenge") == "" || q.Get("state") == "" || q.Get("scope") != lichess.Scope {
			t.Errorf("%s: %s", c.name, at)
		}
		if u.Path != "/oauth" {
			t.Errorf("%s: path %q", c.name, u.Path)
		}
	}
	if w := do(s, "POST", "/api/lichess/login", `{}`, map[string]string{"Content-Type": "application/json", "Sec-Fetch-Site": "same-origin", "Origin": "https://evil.example"}); w.Code != http.StatusBadRequest {
		t.Errorf("a foreign Origin: %d %s, want 400", w.Code, w.Body)
	}
	if w := do(s, "POST", "/api/lichess/login", `{}`, jsonHdr); w.Code != http.StatusOK {
		t.Errorf("login without an Origin: %d %s", w.Code, w.Body)
	}
}

func TestPendingAuths(t *testing.T) {
	p := &pendingAuths{byState: map[string]pendingAuth{}}
	for i := 0; i < 10; i++ {
		p.add(string(rune('a'+i)), pendingAuth{created: time.Now().Add(time.Duration(i) * time.Second)})
	}
	p.mu.Lock()
	n := len(p.byState)
	_, hasA := p.byState["a"]
	_, hasJ := p.byState["j"]
	p.mu.Unlock()
	if n != maxPending || hasA || !hasJ {
		t.Errorf("after 10: %d kept, oldest kept=%v, newest kept=%v", n, hasA, hasJ)
	}
	p.add("old", pendingAuth{created: time.Now().Add(-pendingTTL - time.Minute)})
	if _, ok := p.take("old"); ok {
		t.Error("an expired sign-in was taken")
	}
	p.add("once", pendingAuth{created: time.Now()})
	if _, ok := p.take("once"); !ok {
		t.Fatal("a fresh sign-in wasn't taken")
	}
	if _, ok := p.take("once"); ok {
		t.Error("a sign-in was used twice")
	}
}

func TestCallbackOutcomes(t *testing.T) {
	s := newTestServer(t)
	withOAuth(t, s, &oauthLichess{t: t, token: "good"})

	// unknown state
	if got := outcome(t, callback(s, "nope", nil)); got != "expired" {
		t.Errorf("unknown state: %q", got)
	}
	// expired
	s.pending.mu.Lock()
	s.pending.byState["old"] = pendingAuth{created: time.Now().Add(-pendingTTL - time.Minute)}
	s.pending.mu.Unlock()
	if got := outcome(t, callback(s, "old", nil)); got != "expired" {
		t.Errorf("expired: %q", got)
	}
	// denied, then the same state again is expired
	state, _ := login(t, s, "")
	if got := outcome(t, callback(s, state, url.Values{"error": {"access_denied"}})); got != "denied" {
		t.Errorf("denied: %q", got)
	}
	if got := outcome(t, callback(s, state, nil)); got != "expired" {
		t.Errorf("reused: %q", got)
	}
}

func TestSignIn(t *testing.T) {
	s := newTestServer(t)
	f := &oauthLichess{t: t, token: "lip_secret"}
	withOAuth(t, s, f)
	c, _ := dialWS(t, s)
	read(t, c, "hello")

	state, _ := login(t, s, "http://127.0.0.1:8484")
	if got := outcome(t, callback(s, state, url.Values{"code": {"the-code"}})); got != "ok" {
		t.Fatalf("outcome %q", got)
	}
	// The token exchange carried the PKCE verifier and the same redirect as the authorize step.
	f.mu.Lock()
	form := f.forms[0]
	f.mu.Unlock()
	if form.Get("grant_type") != "authorization_code" || form.Get("code") != "the-code" || form.Get("code_verifier") == "" ||
		form.Get("redirect_uri") != "http://127.0.0.1:8484/auth/lichess/callback" || form.Get("client_id") != lichess.ClientID {
		t.Errorf("token form: %v", form)
	}
	a, ok, err := s.store.Auth()
	if err != nil || !ok || a.Username != "Z_sl" || a.Token != "lip_secret" || a.Invalid || len(a.Scopes) != 3 {
		t.Fatalf("auth = %+v, ok=%v err=%v", a, ok, err)
	}
	// The account message, then the sync's own state.
	var acct map[string]any
	for acct == nil {
		var m map[string]any
		if err := wsjson.Read(context.Background(), c, &m); err != nil {
			t.Fatal(err)
		}
		if m["t"] == "account" {
			acct = m
		}
	}
	if acct["username"] != "Z_sl" || acct["title"] != "FM" || acct["signedIn"] != true || acct["invalid"] != nil {
		t.Errorf("account message: %v", acct)
	}
	readSync(t, c, "done")
	if _, err := s.store.Player(store.Lichess, "Z_sl"); err != nil {
		t.Errorf("the player wasn't added: %v", err)
	}
	if names := s.store.Settings().Names; len(names) != 1 || names[0] != "Z_sl" {
		t.Errorf("Your names = %v", names)
	}
	// Signing in again adds neither a second player nor a second name.
	state, _ = login(t, s, "")
	if got := outcome(t, callback(s, state, url.Values{"code": {"again"}})); got != "ok" {
		t.Fatalf("second sign-in: %q", got)
	}
	if players, _ := s.store.Players(); len(players) != 1 {
		t.Errorf("players after a second sign-in: %v", players)
	}
	if names := s.store.Settings().Names; len(names) != 1 {
		t.Errorf("Your names after a second sign-in: %v", names)
	}
	// The account route shows the username, and never the token.
	w := do(s, "GET", "/api/lichess/account", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("account: %d %s", w.Code, w.Body)
	}
	body := w.Body.String()
	if !strings.Contains(body, `"signedIn":true`) || !strings.Contains(body, `"username":"Z_sl"`) || !strings.Contains(body, `"url":"https://lichess.org/@/Z_sl"`) {
		t.Errorf("account JSON: %s", body)
	}
	if strings.Contains(body, "lip_secret") {
		t.Errorf("the account JSON has the token: %s", body)
	}
}

func TestSignOutRevokesAndRemoves(t *testing.T) {
	for _, fail := range []bool{false, true} {
		s := newTestServer(t)
		f := &oauthLichess{t: t, token: "lip_secret", failRevoke: fail}
		withOAuth(t, s, f)
		state, _ := login(t, s, "")
		outcome(t, callback(s, state, url.Values{"code": {"the-code"}}))
		if w := do(s, "DELETE", "/api/lichess/account", "", nil); w.Code != http.StatusNoContent {
			t.Fatalf("sign out (revoke fails: %v): %d %s", fail, w.Code, w.Body)
		}
		if _, ok, err := s.store.Auth(); ok || err != nil {
			t.Errorf("after sign out (revoke fails: %v): ok=%v err=%v", fail, ok, err)
		}
		f.mu.Lock()
		n := f.revokes
		f.mu.Unlock()
		if n != 1 {
			t.Errorf("revoke asked %d times, want 1", n)
		}
	}
}

func TestUnauthorizedMarksInvalid(t *testing.T) {
	s := newTestServer(t)
	f := &oauthLichess{t: t, token: "stale", unauth: true}
	withOAuth(t, s, f)
	if err := s.store.SetAuth(store.Auth{ID: "z_sl", Username: "Z_sl", Token: "stale"}); err != nil {
		t.Fatal(err)
	}
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	// The sync's 401 marks the sign-in invalid and says so to every window.
	if err := s.addPlayer(store.Player{Site: store.Lichess, Name: "Z_sl", Auto: true}); err != nil {
		t.Fatal(err)
	}
	var acct map[string]any
	for acct == nil {
		var m map[string]any
		if err := wsjson.Read(context.Background(), c, &m); err != nil {
			t.Fatal(err)
		}
		if m["t"] == "account" {
			acct = m
		}
	}
	if acct["invalid"] != true || acct["signedIn"] != true {
		t.Errorf("account message: %v", acct)
	}
	a, ok, _ := s.store.Auth()
	if !ok || !a.Invalid {
		t.Errorf("auth = %+v, want invalid", a)
	}
	if got := s.lichessToken(); got != "" {
		t.Errorf("a later client still gets the refused token: %q", got)
	}
	f.mu.Lock()
	auth := f.gamesAuth
	f.mu.Unlock()
	if len(auth) == 0 || auth[0] != "Bearer stale" {
		t.Errorf("the games requests carried %v, want the token once", auth)
	}
	s.sync.Cancel(store.Lichess, "Z_sl")
}

// A client made before a new sign-in, refused with the old token, leaves the new sign-in alone.
func TestStaleTokenKeepsNewSignIn(t *testing.T) {
	s := newTestServer(t)
	if err := s.store.SetAuth(store.Auth{ID: "z_sl", Username: "Z_sl", Token: "new"}); err != nil {
		t.Fatal(err)
	}
	s.markAuthInvalid("old")
	if a, ok, _ := s.store.Auth(); !ok || a.Invalid {
		t.Errorf("auth = %+v, want the new sign-in still valid", a)
	}
	s.markAuthInvalid("new")
	if a, ok, _ := s.store.Auth(); !ok || !a.Invalid {
		t.Errorf("auth = %+v, want invalid", a)
	}
}
