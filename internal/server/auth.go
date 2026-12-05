package server

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"log"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"ericscastle/internal/lichess"
	"ericscastle/internal/msg"
	"ericscastle/internal/store"
	"ericscastle/internal/syncer"
)

// Lichess sign-in (M6): OAuth 2.0 with PKCE.
//
//	POST   /api/lichess/login    {} → {url}: where to send the browser for consent
//	GET    /auth/lichess/callback?code=&state=  → 303 /#/settings/signin/<ok|denied|expired|failed>
//	GET    /api/lichess/account  {signedIn, username, title, url, expires, scopes, invalid}: never the token
//	DELETE /api/lichess/account  204: revoke the token (best effort) and remove auth.json
//
//	server → client  {t:"account", …}   the account view, whenever the sign-in changes
//
// The redirect URI comes from the browser's own address (the login request's Origin), never a fixed localhost: the
// app is often reached through Tailscale serve, where the outside is HTTPS and the inside plain HTTP. The pending
// sign-ins (state → verifier, redirect) live in memory: 10 minutes each, one use, at most 8.

const (
	pendingTTL  = 10 * time.Minute
	maxPending  = 8
	stateBytes  = 24
	revokeLimit = 5 * time.Second
)

// pendingAuth is one sign-in waiting for Lichess's callback.
type pendingAuth struct {
	verifier string
	redirect string
	created  time.Time
}

// pendingAuths are the sign-ins waiting for their callback, by state.
type pendingAuths struct {
	mu      sync.Mutex
	byState map[string]pendingAuth
}

// add keeps a sign-in, dropping the expired ones and the oldest when there are too many.
func (p *pendingAuths) add(state string, a pendingAuth) {
	p.mu.Lock()
	defer p.mu.Unlock()
	now := time.Now()
	for k, v := range p.byState {
		if now.Sub(v.created) > pendingTTL {
			delete(p.byState, k)
		}
	}
	for len(p.byState) >= maxPending {
		oldest, at := "", now
		for k, v := range p.byState {
			if oldest == "" || v.created.Before(at) {
				oldest, at = k, v.created
			}
		}
		delete(p.byState, oldest)
	}
	p.byState[state] = a
}

// take removes state's sign-in and returns it; false when it is unknown, already used or expired.
func (p *pendingAuths) take(state string) (pendingAuth, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	a, ok := p.byState[state]
	delete(p.byState, state)
	if !ok || time.Since(a.created) > pendingTTL {
		return pendingAuth{}, false
	}
	return a, true
}

// originOK is whether a browser origin may be the sign-in's redirect: http or https, and its host one guard accepts
// (loopback, or given to AllowHosts).
func (s *Server) originOK(origin string) bool {
	u, err := url.Parse(origin)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return false
	}
	return loopbackHost(u.Host) || s.allowed[hostName(u.Host)]
}

func randomState() (string, error) {
	b := make([]byte, stateBytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func (s *Server) lichessBase() string {
	if s.sites.Lichess == "" {
		return "https://lichess.org"
	}
	return s.sites.Lichess
}

// apiLichessLogin starts a sign-in: a PKCE verifier and a state, kept for the callback, and where to send the browser.
func (s *Server) apiLichessLogin(w http.ResponseWriter, r *http.Request) {
	var body struct{}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errExpected.With("example", `{}`))
		return
	}
	origin := strings.TrimSuffix(r.Header.Get("Origin"), "/")
	if origin == "" {
		origin = "http://" + r.Host // guard has already checked the Host
	} else if !s.originOK(origin) {
		s.fail(w, http.StatusBadRequest, errBadOrigin)
		return
	}
	verifier, challenge, err := lichess.NewPKCE()
	if err != nil {
		s.fail(w, http.StatusInternalServerError, errSignIn)
		return
	}
	state, err := randomState()
	if err != nil {
		s.fail(w, http.StatusInternalServerError, errSignIn)
		return
	}
	redirect := origin + "/auth/lichess/callback"
	s.pending.add(state, pendingAuth{verifier: verifier, redirect: redirect, created: time.Now()})
	writeJSON(w, http.StatusOK, map[string]string{
		"url": lichess.AuthorizeURL(s.lichessBase(), lichess.ClientID, redirect, challenge, state, lichess.Scope),
	})
}

// authCallback finishes a sign-in: state is the CSRF check (it is a top-level GET from lichess.org, so
// CrossOriginProtection doesn't apply). It always answers 303 to Settings' Lichess section, with the outcome in the
// address (the Explorer's old address is forwarded by the browser app).
func (s *Server) authCallback(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	outcome := "failed"
	p, ok := s.pending.take(q.Get("state"))
	switch {
	case q.Get("error") != "": // cancelled on Lichess: say so even if the state has run out meanwhile
		outcome = "denied"
	case !ok:
		outcome = "expired"
	case q.Get("code") == "":
		outcome = "failed"
	default:
		if err := s.finishSignIn(r.Context(), p, q.Get("code")); err != nil {
			log.Printf("lichess sign-in failed: %v", err) // never the code or a token: the errors don't carry them
		} else {
			outcome = "ok"
		}
	}
	http.Redirect(w, r, "/#/settings/signin/"+outcome, http.StatusSeeOther)
}

// finishSignIn exchanges code for a token, saves the sign-in and adds the account to the players and to Your names.
func (s *Server) finishSignIn(ctx context.Context, p pendingAuth, code string) error {
	c := &lichess.Client{BaseURL: s.sites.Lichess, UserAgent: s.userAgent()}
	tok, err := c.ExchangeToken(ctx, code, p.verifier, p.redirect, lichess.ClientID)
	if err != nil {
		return err
	}
	c.Token = tok.AccessToken
	acct, err := c.Account(ctx)
	if err != nil {
		return err
	}
	now := time.Now().UTC().Truncate(time.Second)
	if err := s.store.SetAuth(store.Auth{
		ID: acct.ID, Username: acct.Username, Title: acct.Title, Token: tok.AccessToken,
		Scopes: strings.Fields(lichess.Scope), Expires: now.Add(tok.ExpiresIn), Created: now,
	}); err != nil {
		return err
	}
	s.addAccountPlayer(acct)
	s.addAccountName(acct.Username)
	s.sendAccount()
	return nil
}

// addAccountPlayer lists the signed-in account as a Lichess player (auto: synced when the app starts) and starts
// its first sync, unless it is listed already.
func (s *Server) addAccountPlayer(a lichess.Account) {
	if _, err := s.store.Player(store.Lichess, a.Username); err == nil {
		return
	} else if !errors.Is(err, store.ErrNotFound) {
		log.Printf("lichess sign-in: reading the players: %v", err)
		return
	}
	p := store.Player{Site: store.Lichess, Name: a.Username, Title: a.Title, URL: "https://lichess.org/@/" + a.Username, Auto: true}
	if err := s.addPlayer(p); err != nil {
		log.Printf("lichess sign-in: adding %s as a player: %v", a.Username, err)
	}
}

// addPlayer lists p and starts its first sync (the part apiAddPlayer and the sign-in share).
func (s *Server) addPlayer(p store.Player) error {
	if err := s.store.AddPlayer(p); err != nil {
		return err
	}
	if err := s.index.LoadMeta(); err != nil { // their games (some may be here already) are synced now
		return err
	}
	_, err := s.sync.Start(p.Site, p.Name)
	return err
}

// addAccountName adds name to Your names (any case counts as there), if there's room.
func (s *Server) addAccountName(name string) {
	set := s.store.Settings()
	if slices.ContainsFunc(set.Names, func(n string) bool { return strings.EqualFold(n, name) }) || len(set.Names) >= store.MaxNames {
		return
	}
	names := append(slices.Clone(set.Names), name)
	if _, err := s.store.UpdateSettings(store.SettingsPatch{Names: &names}); err != nil {
		log.Printf("lichess sign-in: adding %s to Your names: %v", name, err)
	}
}

// accountView is the sign-in as the API and the WebSocket give it: never the token.
type accountView struct {
	SignedIn bool      `json:"signedIn"`
	Username string    `json:"username,omitempty"`
	Title    string    `json:"title,omitempty"`
	URL      string    `json:"url,omitempty"`
	Expires  time.Time `json:"expires,omitzero"`
	Scopes   []string  `json:"scopes,omitempty"`
	Invalid  bool      `json:"invalid,omitempty"` // Lichess refused the token: sign in again
}

func (s *Server) accountView() (accountView, error) {
	a, ok, err := s.store.Auth()
	if err != nil || !ok {
		return accountView{}, err
	}
	return accountView{SignedIn: true, Username: a.Username, Title: a.Title, URL: "https://lichess.org/@/" + a.Username,
		Expires: a.Expires, Scopes: a.Scopes, Invalid: a.Invalid}, nil
}

// sendAccount tells every window the sign-in's new state.
func (s *Server) sendAccount() {
	v, err := s.accountView()
	if err == nil {
		s.hub.broadcastJSON(struct {
			T string `json:"t"`
			accountView
		}{"account", v})
	}
	s.live.follow() // the event stream follows the sign-in: started, or stopped and its games forgotten
}

func (s *Server) apiLichessAccount(w http.ResponseWriter, r *http.Request) {
	v, err := s.accountView()
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, v)
}

// apiLichessSignOut revokes the token (best effort, with a short timeout) and removes auth.json. The player and Your
// names stay.
func (s *Server) apiLichessSignOut(w http.ResponseWriter, r *http.Request) {
	if a, ok, err := s.store.Auth(); err != nil {
		s.storeError(w, err)
		return
	} else if ok {
		ctx, cancel := context.WithTimeout(r.Context(), revokeLimit)
		defer cancel()
		c := &lichess.Client{BaseURL: s.sites.Lichess, UserAgent: s.userAgent(), Token: a.Token}
		if err := c.Revoke(ctx); err != nil {
			log.Printf("lichess sign-out: revoking the token: %v", err)
		}
	}
	if err := s.store.ClearAuth(); err != nil {
		s.storeError(w, err)
		return
	}
	s.sendAccount()
	w.WriteHeader(http.StatusNoContent)
}

// lichessToken is the bearer token for new Lichess clients: "" when signed out or when Lichess refused it.
func (s *Server) lichessToken() string {
	a, ok, err := s.store.Auth()
	if err != nil || !ok || a.Invalid {
		return ""
	}
	return a.Token
}

// markAuthInvalid remembers that Lichess refused token (401): the UI says "Sign in again" and new clients go
// anonymous. Only that token: a client made before a new sign-in mustn't mark the new one invalid.
func (s *Server) markAuthInvalid(token string) {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	a, ok, err := s.store.Auth()
	if err != nil || !ok || a.Invalid || a.Token != token {
		return
	}
	a.Invalid = true
	if err := s.store.SetAuth(a); err != nil {
		return
	}
	s.sendAccount()
}

// authLichess is a Lichess client that marks the sign-in invalid when Lichess refuses its token. Both the syncs and
// the searches get their clients from s.newLichess, so both are covered; the error goes on to the caller as usual.
type authLichess struct {
	s     *Server
	token string // the token inner sends ("" = anonymous)
	inner syncer.Lichess
}

func (a authLichess) User(ctx context.Context, name string) (lichess.Profile, error) {
	p, err := a.inner.User(ctx, name)
	a.check(err)
	return p, err
}

func (a authLichess) Games(ctx context.Context, user string, opt lichess.GamesOptions, fn func(lichess.Synced) error) error {
	err := a.inner.Games(ctx, user, opt, fn)
	a.check(err)
	return err
}

func (a authLichess) ExportIDs(ctx context.Context, ids []string, fn func(lichess.Synced) error) error {
	err := a.inner.ExportIDs(ctx, ids, fn)
	a.check(err)
	return err
}

func (a authLichess) check(err error) {
	if a.token != "" && errors.Is(err, lichess.ErrUnauthorized) {
		a.s.markAuthInvalid(a.token)
	}
}

var (
	errBadOrigin = msg.New("server.auth.origin", "The address this page is open at isn't one the app answers to.").With()
	errSignIn    = msg.New("server.auth.signIn", "Couldn't start signing in to Lichess.").With()
)
