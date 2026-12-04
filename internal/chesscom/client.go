package chesscom

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The errors a Client gives. They aren't sentences for a person yet: the sync (M5) says them, through msg.
var (
	ErrNoPlayer = errors.New("chesscom: no such player") // 404 from /pub/player/{user}
	ErrBusy     = errors.New("chesscom: too many requests (429), still after waiting")
)

// Client asks Chess.com's public API, one request at a time.
type Client struct {
	UserAgent string        // required here (not by Chess.com): useragent.String(...); a request without one is an error
	HTTP      *http.Client  // nil: a client with a 30 s timeout
	Base      string        // "": https://api.chess.com/pub (tests point it elsewhere)
	Retries   int           // how many times a 429 is waited out; 0: 3
	Wait      time.Duration // the first wait after a 429 without Retry-After, doubled each time; 0: 2 s

	mu     sync.Mutex // one request at a time: Chess.com refuses requests in parallel with 429
	events map[string]string
}

// Rating is one speed's rating on a Profile, and the games it's from.
type Rating struct {
	Rating int `json:"rating"`
	Games  int `json:"games"`
}

// Profile is what the library shows of a player.
type Profile struct {
	Name    string // as Chess.com spells it (from the profile's url / username)
	Title   string
	URL     string            // https://www.chess.com/member/<name>
	Ratings map[string]Rating // bullet, blitz, rapid, daily: only those with a record (from /stats: chess_bullet…)
	Closed  bool              // status "closed" / "closed:fair_play_violations"
}

// The profile's username is lower case; its url keeps the spelling the player chose.
var memberURL = regexp.MustCompile(`/member/([A-Za-z0-9_-]+)/?$`)

// Profile: GET /pub/player/{user} then /pub/player/{user}/stats. 404 → ErrNoPlayer.
func (c *Client) Profile(ctx context.Context, user string) (Profile, error) {
	path := "/player/" + url.PathEscape(strings.ToLower(user))
	var body struct {
		Username string `json:"username"`
		URL      string `json:"url"`
		Title    string `json:"title"`
		Status   string `json:"status"`
	}
	if err := c.get(ctx, path, &body); err != nil {
		return Profile{}, err
	}
	name := body.Username
	if m := memberURL.FindStringSubmatch(body.URL); m != nil && strings.EqualFold(m[1], body.Username) {
		name = m[1]
	}
	if name == "" {
		return Profile{}, fmt.Errorf("chesscom: %s gave no username", path)
	}
	p := Profile{Name: name, Title: body.Title, URL: "https://www.chess.com/member/" + name, Closed: strings.HasPrefix(body.Status, "closed")}

	// stats holds other things too (fide: a number, tactics, puzzle_rush…): only the four speeds are read
	var stats map[string]json.RawMessage
	if err := c.get(ctx, path+"/stats", &stats); err != nil && !errors.Is(err, ErrNoPlayer) {
		return Profile{}, err
	}
	for _, speed := range []string{"bullet", "blitz", "rapid", "daily"} {
		var s struct {
			Last struct {
				Rating int `json:"rating"`
			} `json:"last"`
			Record *struct {
				Win  int `json:"win"`
				Loss int `json:"loss"`
				Draw int `json:"draw"`
			} `json:"record"`
		}
		if raw, ok := stats["chess_"+speed]; ok && json.Unmarshal(raw, &s) == nil && s.Record != nil {
			if p.Ratings == nil {
				p.Ratings = map[string]Rating{}
			}
			p.Ratings[speed] = Rating{s.Last.Rating, s.Record.Win + s.Record.Loss + s.Record.Draw}
		}
	}
	return p, nil
}

var archiveURL = regexp.MustCompile(`/games/(\d{4})/(\d{2})$`)

// Archives is the months user has games in, oldest first.
func (c *Client) Archives(ctx context.Context, user string) ([]Month, error) {
	var body struct {
		Archives []string `json:"archives"`
	}
	if err := c.get(ctx, "/player/"+url.PathEscape(strings.ToLower(user))+"/games/archives", &body); err != nil {
		return nil, err
	}
	var out []Month
	for _, a := range body.Archives {
		if m := archiveURL.FindStringSubmatch(a); m != nil {
			y, _ := strconv.Atoi(m[1])
			mo, _ := strconv.Atoi(m[2])
			out = append(out, Month{y, mo})
		}
	}
	return out, nil
}

// Games is user's games in month m, in the order they ended.
func (c *Client) Games(ctx context.Context, user string, m Month) ([]Game, error) {
	var body struct {
		Games []Game `json:"games"`
	}
	path := fmt.Sprintf("/player/%s/games/%04d/%02d", url.PathEscape(strings.ToLower(user)), m.Year, m.Month)
	if err := c.get(ctx, path, &body); err != nil {
		return nil, err
	}
	return body.Games, nil
}

// EventName is the name of g's tournament or team match, asked of Chess.com once per event (a sync's games share
// a few), or "" for a game in neither.
func (c *Client) EventName(ctx context.Context, g Game) (string, error) {
	addr := g.Tournament
	if addr == "" {
		addr = g.Match
	}
	base := strings.TrimSuffix(c.base(), "/")
	if addr == "" || !strings.HasPrefix(addr, "https://api.chess.com/pub/") && !strings.HasPrefix(addr, base+"/") {
		return "", nil // not an address of this API: never followed
	}
	c.mu.Lock()
	name, ok := c.events[addr]
	c.mu.Unlock()
	if ok {
		return name, nil
	}
	var body struct {
		Name string `json:"name"`
	}
	path := strings.TrimPrefix(strings.TrimPrefix(addr, "https://api.chess.com/pub"), base)
	if err := c.get(ctx, path, &body); err != nil {
		return "", err
	}
	name = strings.Join(strings.Fields(body.Name), " ")
	c.mu.Lock()
	if c.events == nil {
		c.events = map[string]string{}
	}
	c.events[addr] = name
	c.mu.Unlock()
	return name, nil
}

func (c *Client) base() string {
	if c.Base != "" {
		return c.Base
	}
	return "https://api.chess.com/pub"
}

// get asks for path and reads its JSON into v, one request at a time, waiting out a 429 (Retry-After, or a doubling
// wait) up to Retries times.
func (c *Client) get(ctx context.Context, path string, v any) error {
	if c.UserAgent == "" {
		return errors.New("chesscom: a Client needs a UserAgent")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	hc := c.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 30 * time.Second}
	}
	retries, wait := c.Retries, c.Wait
	if retries == 0 {
		retries = 3
	}
	if wait == 0 {
		wait = 2 * time.Second
	}
	for try := 0; ; try++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base()+path, nil)
		if err != nil {
			return err
		}
		req.Header.Set("User-Agent", c.UserAgent)
		req.Header.Set("Accept", "application/json")
		res, err := hc.Do(req)
		if err != nil {
			return err
		}
		switch {
		case res.StatusCode == http.StatusOK:
			defer res.Body.Close()
			return json.NewDecoder(res.Body).Decode(v)
		case res.StatusCode == http.StatusNotFound:
			res.Body.Close()
			return ErrNoPlayer
		case res.StatusCode == http.StatusTooManyRequests && try < retries:
			res.Body.Close()
			d := wait << try
			if s, err := strconv.Atoi(res.Header.Get("Retry-After")); err == nil && s >= 0 {
				d = time.Duration(s) * time.Second
			}
			// a timer, not time.After, so the wait is released when the context ends first
			t := time.NewTimer(d)
			select {
			case <-ctx.Done():
				t.Stop()
				return ctx.Err()
			case <-t.C:
			}
		case res.StatusCode == http.StatusTooManyRequests:
			res.Body.Close()
			return ErrBusy
		default:
			res.Body.Close()
			return fmt.Errorf("chesscom: %s answered %s", path, res.Status)
		}
	}
}
