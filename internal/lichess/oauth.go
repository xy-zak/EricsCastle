package lichess

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Lichess sign-in (OAuth 2.0 with PKCE, S256 only): the app is an unregistered public client with a fixed id.
const (
	ClientID = "ericscastle"
	// Scope is what the sign-in asks to do: play board games, read and send challenges, and read the account's
	// studies (the private and unlisted ones too: the Study tab's "Your studies"). A sign-in made before study:read
	// was added lacks it and keeps working, anonymously, for studies.
	Scope = "board:play challenge:read challenge:write study:read"
	// StudyScope is the scope a token needs to be sent to the study endpoints.
	StudyScope = "study:read"
)

// NewPKCE makes a code verifier (32 random bytes, base64url without padding) and its S256 challenge.
func NewPKCE() (verifier, challenge string, err error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", "", err
	}
	verifier = base64.RawURLEncoding.EncodeToString(b)
	return verifier, S256(verifier), nil
}

// S256 is a verifier's challenge: base64url(sha256(verifier)), without padding (RFC 7636).
func S256(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// AuthorizeURL is Lichess's consent page for the sign-in: base is https://lichess.org (or the e2e fake's address).
func AuthorizeURL(base, clientID, redirect, challenge, state, scope string) string {
	q := url.Values{
		"response_type":         {"code"},
		"client_id":             {clientID},
		"redirect_uri":          {redirect},
		"code_challenge_method": {"S256"},
		"code_challenge":        {challenge},
		"scope":                 {scope},
		"state":                 {state},
	}
	return strings.TrimSuffix(base, "/") + "/oauth?" + q.Encode()
}

// Token is the sign-in Lichess gave: the access token and how long it lasts. Lichess also sends a refresh token,
// but it can't be used, so it is ignored.
type Token struct {
	AccessToken string
	ExpiresIn   time.Duration
}

// ExchangeToken exchanges an authorization code for an access token: POST /api/token (form-encoded, PKCE).
func (c *Client) ExchangeToken(ctx context.Context, code, verifier, redirect, clientID string) (Token, error) {
	form := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"code_verifier": {verifier},
		"redirect_uri":  {redirect},
		"client_id":     {clientID},
	}
	res, err := c.do(ctx, http.MethodPost, "/api/token", strings.NewReader(form.Encode()), "application/x-www-form-urlencoded", "application/json")
	if err != nil {
		return Token{}, err
	}
	defer res.Body.Close()
	if err := c.status(res, "/api/token"); err != nil {
		return Token{}, err
	}
	var body struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int64  `json:"expires_in"`
	}
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		return Token{}, fmt.Errorf("lichess: /api/token: %w", err)
	}
	if body.AccessToken == "" {
		return Token{}, fmt.Errorf("lichess: /api/token gave no access token")
	}
	return Token{AccessToken: body.AccessToken, ExpiresIn: time.Duration(body.ExpiresIn) * time.Second}, nil
}

// Account is who the token belongs to.
type Account struct {
	ID       string `json:"id"`
	Username string `json:"username"`
	Title    string `json:"title"`
}

// Account reads the signed-in account: GET /api/account, with the token.
func (c *Client) Account(ctx context.Context) (Account, error) {
	res, err := c.get(ctx, "/api/account", "application/json")
	if err != nil {
		return Account{}, err
	}
	defer res.Body.Close()
	if err := c.status(res, "/api/account"); err != nil {
		return Account{}, err
	}
	var a Account
	if err := json.NewDecoder(res.Body).Decode(&a); err != nil {
		return Account{}, fmt.Errorf("lichess: /api/account: %w", err)
	}
	if a.Username == "" {
		return Account{}, fmt.Errorf("lichess: /api/account gave no username")
	}
	return a, nil
}

// Revoke ends the token's sign-in: DELETE /api/token (204).
func (c *Client) Revoke(ctx context.Context) error {
	res, err := c.do(ctx, http.MethodDelete, "/api/token", nil, "", "application/json")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	return c.status(res, "/api/token")
}
