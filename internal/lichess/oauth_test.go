package lichess

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"
)

// RFC 7636, Appendix B: the verifier and the S256 challenge it makes.
func TestS256RFC7636Vector(t *testing.T) {
	const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
	const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
	if got := S256(verifier); got != challenge {
		t.Fatalf("S256 = %q, want %q", got, challenge)
	}
}

func TestNewPKCE(t *testing.T) {
	v1, c1, err := NewPKCE()
	if err != nil {
		t.Fatal(err)
	}
	v2, _, _ := NewPKCE()
	if v1 == "" || v1 == v2 {
		t.Fatalf("verifiers %q and %q", v1, v2)
	}
	if len(v1) != 43 {
		t.Errorf("verifier length %d, want 43 (32 bytes base64url)", len(v1))
	}
	if strings.ContainsAny(v1, "=+/") {
		t.Errorf("verifier %q isn't base64url without padding", v1)
	}
	if c1 != S256(v1) {
		t.Errorf("challenge %q isn't S256(%q)", c1, v1)
	}
}

func TestAuthorizeURL(t *testing.T) {
	u, err := url.Parse(AuthorizeURL("https://lichess.org/", ClientID, "https://pi.example:8484/auth/lichess/callback", "chal", "st", Scope))
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	if u.Scheme != "https" || u.Host != "lichess.org" || u.Path != "/oauth" {
		t.Errorf("address %s", u)
	}
	want := map[string]string{
		"response_type": "code", "client_id": "ericscastle",
		"redirect_uri":          "https://pi.example:8484/auth/lichess/callback",
		"code_challenge_method": "S256", "code_challenge": "chal", "state": "st",
		"scope": "board:play challenge:read challenge:write study:read",
	}
	for k, v := range want {
		if got := q.Get(k); got != v {
			t.Errorf("%s = %q, want %q", k, got, v)
		}
	}
	// The e2e fake's base ends in /lichess: the consent page is under it.
	if got := AuthorizeURL("http://127.0.0.1:1/lichess", ClientID, "r", "c", "s", Scope); !strings.HasPrefix(got, "http://127.0.0.1:1/lichess/oauth?") {
		t.Errorf("with a base: %s", got)
	}
}

// oauthFake records the requests the sign-in makes and answers them like Lichess.
type oauthFake struct {
	t        *testing.T
	requests []*http.Request
	forms    []url.Values
	status   int    // the token endpoint's status (0: 200)
	token    string // the token it gives
}

func (f *oauthFake) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.requests = append(f.requests, r)
	switch r.URL.Path {
	case "/api/token":
		if r.Method == http.MethodDelete {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		b, _ := io.ReadAll(r.Body)
		form, _ := url.ParseQuery(string(b))
		f.forms = append(f.forms, form)
		if f.status != 0 {
			w.WriteHeader(f.status)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"token_type": "Bearer", "access_token": f.token, "expires_in": 31536000, "refresh_token": "invalid_x"})
	case "/api/account":
		if r.Header.Get("Authorization") != "Bearer good" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"id":"z_sl","username":"Z_sl","title":"FM","perfs":{}}`)
	default:
		http.NotFound(w, r)
	}
}

func oauthClient(t *testing.T, f *oauthFake) *Client {
	t.Helper()
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	return &Client{BaseURL: srv.URL, UserAgent: "Eric's Castle test"}
}

func TestTokenExchange(t *testing.T) {
	f := &oauthFake{t: t, token: "good"}
	c := oauthClient(t, f)
	got, err := c.ExchangeToken(context.Background(), "the-code", "the-verifier", "https://pi/auth/lichess/callback", ClientID)
	if err != nil {
		t.Fatal(err)
	}
	if got.AccessToken != "good" || got.ExpiresIn != 31536000*time.Second {
		t.Errorf("token = %+v", got)
	}
	r, form := f.requests[0], f.forms[0]
	if r.Method != http.MethodPost || r.URL.Path != "/api/token" {
		t.Errorf("%s %s", r.Method, r.URL.Path)
	}
	if r.Header.Get("User-Agent") != c.UserAgent || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/x-www-form-urlencoded") {
		t.Errorf("headers %v", r.Header)
	}
	if r.Header.Get("Authorization") != "" {
		t.Errorf("the exchange sent an Authorization header: %q", r.Header.Get("Authorization"))
	}
	want := map[string]string{
		"grant_type": "authorization_code", "code": "the-code", "code_verifier": "the-verifier",
		"redirect_uri": "https://pi/auth/lichess/callback", "client_id": "ericscastle",
	}
	for k, v := range want {
		if got := form.Get(k); got != v {
			t.Errorf("%s = %q, want %q", k, got, v)
		}
	}
}

func TestTokenRefused(t *testing.T) {
	f := &oauthFake{t: t, status: http.StatusBadRequest}
	c := oauthClient(t, f)
	if _, err := c.ExchangeToken(context.Background(), "bad", "v", "r", ClientID); err == nil {
		t.Fatal("a refused exchange should fail")
	}
}

func TestAccount(t *testing.T) {
	f := &oauthFake{t: t, token: "good"}
	c := oauthClient(t, f)
	c.Token = "good"
	a, err := c.Account(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if a.ID != "z_sl" || a.Username != "Z_sl" || a.Title != "FM" {
		t.Errorf("account = %+v", a)
	}
	if got := f.requests[0].Header.Get("Authorization"); got != "Bearer good" {
		t.Errorf("Authorization = %q", got)
	}
	if got := f.requests[0].Header.Get("User-Agent"); got != c.UserAgent {
		t.Errorf("User-Agent = %q", got)
	}
}

// No token: no Authorization header, and a 401 is just an error (not ErrUnauthorized).
func TestAccountAnonymous(t *testing.T) {
	f := &oauthFake{t: t}
	c := oauthClient(t, f)
	_, err := c.Account(context.Background())
	if err == nil || errors.Is(err, ErrUnauthorized) {
		t.Fatalf("anonymous 401: %v", err)
	}
	if got := f.requests[0].Header.Get("Authorization"); got != "" {
		t.Errorf("Authorization = %q, want none", got)
	}
}

func TestAccountUnauthorized(t *testing.T) {
	f := &oauthFake{t: t}
	c := oauthClient(t, f)
	c.Token = "stale"
	if _, err := c.Account(context.Background()); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("a 401 with a token: %v, want ErrUnauthorized", err)
	}
}

func TestRevoke(t *testing.T) {
	f := &oauthFake{t: t}
	c := oauthClient(t, f)
	c.Token = "good"
	if err := c.Revoke(context.Background()); err != nil {
		t.Fatal(err)
	}
	r := f.requests[0]
	if r.Method != http.MethodDelete || r.URL.Path != "/api/token" || r.Header.Get("Authorization") != "Bearer good" {
		t.Errorf("%s %s, Authorization %q", r.Method, r.URL.Path, r.Header.Get("Authorization"))
	}
	if r.Header.Get("User-Agent") != c.UserAgent {
		t.Errorf("User-Agent = %q", r.Header.Get("User-Agent"))
	}
}

// A token sent but refused: the games stream says ErrUnauthorized, not a broken stream to retry.
func TestGamesUnauthorized(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	t.Cleanup(srv.Close)
	c := &Client{BaseURL: srv.URL, UserAgent: "test", Token: "stale"}
	err := c.Games(context.Background(), "z_sl", GamesOptions{}, func(Synced) error { return nil })
	if !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("Games: %v, want ErrUnauthorized", err)
	}
}

// The scope asks for study:read, so the Study tab can read the account's private studies.
func TestScopeHasStudyRead(t *testing.T) {
	if !slices.Contains(strings.Fields(Scope), StudyScope) {
		t.Errorf("Scope %q lacks %s", Scope, StudyScope)
	}
}
