// Package explorer asks Lichess's opening explorer for the games that reached a
// position: the masters database (no token needed) and the Lichess database (the
// sign-in's token). It is the app's one place for that API, so the server's
// proxy and the Book tab's shapes stay its own.
//
//	c := &explorer.Client{UserAgent: ua, Token: token}
//	res, err := c.Get(ctx, explorer.Query{DB: "lichess", FEN: fen, Speeds: speeds, Ratings: ratings, Moves: 12})
//
// The answers are cached by the Cache (cache.go), which also keeps the app
// polite: one request at a time, and a minute's quiet after a 429.
package explorer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// The errors a Client gives. They aren't sentences for a person yet: the
// server says them, through msg.
var (
	ErrSignIn       = errors.New("explorer: the Lichess database needs a sign-in (401)")
	ErrUnauthorized = errors.New("explorer: the token is no longer accepted (401)") // sign in again
	ErrBusy         = errors.New("explorer: too many requests (429)")
)

// DefaultBase is the explorer's address (Client.Base "").
const DefaultBase = "https://explorer.lichess.ovh"

// Speeds are Lichess's explorer speeds, as its API's `speeds` query names them
// (ultraBullet in camelCase; the library's words are lower case: speed.All),
// fastest first. Empty means all.
var Speeds = []string{"ultraBullet", "bullet", "blitz", "rapid", "classical", "correspondence"}

// Ratings are the explorer's rating bands. Empty means all.
var Ratings = []int{0, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500}

// timeout is how long one request may take.
const timeout = 15 * time.Second

// Client asks one explorer database. Base "" is the real site (tests and the
// e2e fake set it); UserAgent is required; Token "" is anonymous.
type Client struct {
	Base      string       // "" = https://explorer.lichess.ovh
	HTTP      *http.Client // nil = a client with a 15 s timeout
	UserAgent string       // useragent.String(...): every request carries it
	Token     string       // "" = anonymous; else the sign-in's bearer token
}

// Query is one request. DB is "masters" or "lichess"; FEN a position; Speeds
// and Ratings (the Lichess database only) narrow the games; a list size of 0
// leaves that list out.
type Query struct {
	DB          string // masters | lichess
	FEN         string
	Speeds      []string // ultraBullet, bullet, blitz, rapid, classical, correspondence; empty = all
	Ratings     []int    // 0, 1000, 1200, …, 2500; empty = all
	Moves       int
	TopGames    int
	RecentGames int
}

// Result is the explorer's answer, as the app uses it.
type Result struct {
	White       int     `json:"white"`
	Draws       int     `json:"draws"`
	Black       int     `json:"black"`
	Moves       []Move  `json:"moves"`
	TopGames    []Game  `json:"topGames,omitempty"`
	RecentGames []Game  `json:"recentGames,omitempty"`
	Opening     Opening `json:"opening"`
}

// Move is one move played from the position, with how the games that played
// it ended. Game is set only when exactly one game played it.
type Move struct {
	UCI           string  `json:"uci"`
	SAN           string  `json:"san"`
	AverageRating int     `json:"averageRating,omitempty"`
	White         int     `json:"white"`
	Draws         int     `json:"draws"`
	Black         int     `json:"black"`
	Game          *Game   `json:"game"`
	Opening       Opening `json:"opening"`
}

// Game is a game in a list (a top game, a recent game, or a move's one game).
type Game struct {
	UCI    string  `json:"uci"`
	ID     string  `json:"id"`
	Winner *string `json:"winner"` // "white", "black", or null for a draw
	White  Player  `json:"white"`
	Black  Player  `json:"black"`
	Year   int     `json:"year,omitempty"`
	Month  string  `json:"month,omitempty"`
	Speed  string  `json:"speed,omitempty"`
	Mode   string  `json:"mode,omitempty"`
}

// Player is a game's side: a name and a rating.
type Player struct {
	Name   string `json:"name"`
	Rating int    `json:"rating"`
}

// Opening is a position's opening: its ECO code and name.
type Opening struct {
	ECO  string `json:"eco"`
	Name string `json:"name"`
}

var defaultHTTP = &http.Client{Timeout: timeout}

// Get asks the explorer for q. A 401 is ErrUnauthorized when a token was sent,
// else ErrSignIn (the Lichess database while signed out); a 429 is ErrBusy;
// any other status is an error with the status.
func (c *Client) Get(ctx context.Context, q Query) (Result, error) {
	if q.DB != "masters" && q.DB != "lichess" {
		return Result{}, fmt.Errorf("explorer: unknown database %q", q.DB)
	}
	if c.UserAgent == "" {
		return Result{}, errors.New("explorer: a request needs a User-Agent")
	}
	base := c.Base
	if base == "" {
		base = DefaultBase
	}
	v := url.Values{"fen": {q.FEN}}
	if q.Moves > 0 {
		v.Set("moves", strconv.Itoa(q.Moves))
	}
	if q.TopGames > 0 {
		v.Set("topGames", strconv.Itoa(q.TopGames))
	}
	if q.RecentGames > 0 {
		v.Set("recentGames", strconv.Itoa(q.RecentGames))
	}
	if q.DB == "lichess" {
		if len(q.Speeds) > 0 {
			v.Set("speeds", strings.Join(q.Speeds, ","))
		}
		if len(q.Ratings) > 0 {
			r := make([]string, len(q.Ratings))
			for i, n := range q.Ratings {
				r[i] = strconv.Itoa(n)
			}
			v.Set("ratings", strings.Join(r, ","))
		}
	}
	path := "/" + q.DB + "?" + v.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(base, "/")+path, nil)
	if err != nil {
		return Result{}, err
	}
	req.Header.Set("User-Agent", c.UserAgent)
	req.Header.Set("Accept", "application/json")
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	h := c.HTTP
	if h == nil {
		h = defaultHTTP
	}
	res, err := h.Do(req)
	if err != nil {
		return Result{}, err
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized:
		if c.Token != "" {
			return Result{}, ErrUnauthorized
		}
		return Result{}, ErrSignIn
	case http.StatusTooManyRequests:
		return Result{}, ErrBusy
	default:
		return Result{}, fmt.Errorf("explorer: %s: %s", q.DB, res.Status)
	}
	var out Result
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		return Result{}, fmt.Errorf("explorer: %s: %w", q.DB, err)
	}
	return out, nil
}

// maxPGN bounds a masters game's PGN: a game is long, but not a megabyte.
const maxPGN = 1 << 20

// MastersPGN is a masters game's PGN by the id a game in a list has: GET
// /masters/pgn/{id}, text/plain, no token needed. A 429 is ErrBusy; any other
// status is an error with the status.
func (c *Client) MastersPGN(ctx context.Context, id string) (string, error) {
	if c.UserAgent == "" {
		return "", errors.New("explorer: a request needs a User-Agent")
	}
	base := c.Base
	if base == "" {
		base = DefaultBase
	}
	path := "/masters/pgn/" + url.PathEscape(id)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(base, "/")+path, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", c.UserAgent)
	req.Header.Set("Accept", "text/plain")
	h := c.HTTP
	if h == nil {
		h = defaultHTTP
	}
	res, err := h.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
	case http.StatusTooManyRequests:
		return "", ErrBusy
	default:
		return "", fmt.Errorf("explorer: masters/pgn: %s", res.Status)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, maxPGN))
	if err != nil {
		return "", fmt.Errorf("explorer: masters/pgn: %w", err)
	}
	return string(b), nil
}
