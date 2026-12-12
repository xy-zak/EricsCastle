package lichess

import (
	"bufio"
	"bytes"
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

	"ericscastle/internal/pgn"
)

// The errors a Client gives. They aren't sentences for a person yet: the sync says them, through msg.
var (
	ErrNoPlayer     = errors.New("lichess: no such player") // 404 from /api/user/{name}
	ErrBusy         = errors.New("lichess: too many requests (429), still after waiting")
	ErrUnauthorized = errors.New("lichess: the token is no longer accepted (401)") // sign in again
)

// Client asks Lichess's API, anonymously or with the sign-in's token (Token). Lichess asks for one request at a
// time; the syncer keeps to that (one stream for the whole app, and a player look-up holds the site, pausing the
// stream while it asks), so a Client doesn't lock itself.
type Client struct {
	BaseURL   string                                           // "" = https://lichess.org (tests and the e2e fake set this)
	HTTP      *http.Client                                     // nil = a client with no overall timeout (the games stream can run for minutes)
	UserAgent string                                           // required: useragent.String(...); a request without one is an error
	Token     string                                           // "" = anonymous; else the sign-in's bearer token
	Wait      func(ctx context.Context, d time.Duration) error // nil = sleep (ctx-aware); tests replace it
	OnWait    func(d time.Duration)                            // optional: told before a 429 is waited out

	idle time.Duration // a stream quiet for this long is dropped and asked for again; 0: 2 min (tests shorten it)
}

// Rating is one speed's rating on a Profile.
type Rating struct {
	Rating int  `json:"rating"`
	Games  int  `json:"games"`
	Prov   bool `json:"prov"` // provisional: too few games for the rating to settle
}

// Profile is what the library shows of a player.
type Profile struct {
	Name    string            // as Lichess spells it ("Z_sl")
	Title   string            // "GM", "BOT"… or ""
	URL     string            // https://lichess.org/@/Z_sl
	Flag    string            // the country flag's code ("DE", "GB-SCT", "_pirate"…) or ""; profile.flag, older accounts' profile.country
	Ratings map[string]Rating // ultraBullet, bullet, blitz, rapid, classical, correspondence: only with games > 0
	Closed  bool              // disabled or tosViolation
}

// GamesOptions narrow a Games stream. The zero value is every game, oldest first.
type GamesOptions struct {
	Since int64    // ms since epoch, inclusive (the caller passes cursor+1); 0 = from the start
	Until int64    // ms, inclusive; 0 = up to now
	Max   int      // 0 = all
	Desc  bool     // newest first (sort=dateDesc), for a search going back in time
	Vs    string   // only games against this player
	Rated *bool    // only rated (true) or casual (false) games; nil = both
	Perfs []string // perfType: ultraBullet, bullet, blitz, rapid, classical, correspondence; nil = all
}

// Synced is one game of the stream, in the order Lichess sends them (oldest first, or newest first with Desc).
type Synced struct {
	ID        string // Lichess's game id (8 chars); the library id is "li-" + ID
	CreatedAt int64  // ms; the caller's cursor
	PGN       string // Lichess's PGN with Tags(g) and [EricsCastleSource "lichess:<lower-case user>"] added; ends "\n"
	Skip      string // "" to save it; "variant" for a variant other than standard/fromPosition (PGN then "");
	// "pgn" for a record that came without its PGN (never seen: skipped, as stopping would stop every later sync)
}

// rateWait is Lichess's rule after a 429: wait a full minute before the next request.
const rateWait = time.Minute

// tries is how many requests in a row may bring no game (429s, broken streams) before Games gives up.
const tries = 5

// speeds are the Profile's ratings, as GET /api/user's perfs names them (ultraBullet in camelCase); the other
// perfs (variants, puzzles, storm…) aren't the library's.
var speeds = []string{"ultraBullet", "bullet", "blitz", "rapid", "classical", "correspondence"}

// User checks a player exists and reads their ratings: GET /api/user/{name}. 404 → ErrNoPlayer.
func (c *Client) User(ctx context.Context, name string) (Profile, error) {
	path := "/api/user/" + url.PathEscape(name)
	res, err := c.getPatiently(ctx, path, "application/json")
	if err != nil {
		return Profile{}, err
	}
	defer res.Body.Close()
	if err := c.status(res, path); err != nil {
		return Profile{}, err
	}
	var body struct {
		Username     string `json:"username"`
		Title        string `json:"title"`
		URL          string `json:"url"`
		Profile      struct{ Flag, Country string }
		Perfs        map[string]json.RawMessage `json:"perfs"`
		Count        struct{ All int }          `json:"count"`
		Disabled     bool                       `json:"disabled"`
		TosViolation bool                       `json:"tosViolation"`
	}
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		return Profile{}, fmt.Errorf("lichess: %s: %w", path, err)
	}
	if body.Username == "" {
		return Profile{}, fmt.Errorf("lichess: %s gave no username", path)
	}
	p := Profile{Name: body.Username, Title: body.Title, URL: body.URL, Flag: body.Profile.Flag, Closed: body.Disabled || body.TosViolation}
	if p.Flag == "" {
		p.Flag = body.Profile.Country
	}
	if p.URL == "" { // a closed account's record is bare
		p.URL = "https://lichess.org/@/" + body.Username
	}
	for _, s := range speeds {
		var r Rating
		if raw, ok := body.Perfs[s]; ok && json.Unmarshal(raw, &r) == nil && r.Games > 0 {
			if p.Ratings == nil {
				p.Ratings = map[string]Rating{}
			}
			p.Ratings[s] = r
		}
	}
	return p, nil
}

// record is one line of the games stream: a game's API record, as much as is used.
type record struct {
	Game
	CreatedAt int64  `json:"createdAt"`
	PGN       string `json:"pgn"`
}

// Games streams user's finished games: GET /api/games/user/{name}?since=&max=&sort=dateAsc&pgnInJson=true
// &clocks=true&evals=true&opening=true, Accept: application/x-ndjson, one fn call per line as it arrives.
// A 429 (at the start or mid-stream) is waited out — 60 s, Lichess's rule — via OnWait then Wait, and the stream
// resumes after the last game fn accepted. fn returning an error stops it and Games returns that error.
// 404 → ErrNoPlayer. ctx cancels it.
//
// A stream that breaks off (the connection drops, or nothing comes for a while) is asked for again the same way.
// It resumes from the last accepted game's createdAt itself, not one ms after it, and passes over the games
// already given: two games can share a millisecond (a simul's), and neither may be lost. Newest first (Desc), the
// stream asked for again ends at that createdAt (until) rather than starting there.
func (c *Client) Games(ctx context.Context, user string, opt GamesOptions, fn func(Synced) error) error {
	source := "lichess:" + strings.ToLower(user)
	done := 0                  // games fn accepted
	var last int64             // the createdAt of the last of them
	given := map[string]bool{} // the ids accepted at last
	fails := 0
	for {
		req := opt
		if done > 0 {
			if opt.Desc {
				req.Until = last
			} else {
				req.Since = last
			}
			if req.Max > 0 {
				req.Max = opt.Max - done + len(given)
			}
		}
		before := done
		err := c.stream(ctx, user, req, func(r record) error {
			if done > 0 && r.CreatedAt == last && given[r.ID] {
				return nil // given before the stream was asked for again
			}
			if opt.Max > 0 && done >= opt.Max {
				return errEnough // in case Lichess's since isn't inclusive after all, and more came than asked for
			}
			if err := fn(synced(r, source)); err != nil {
				return err
			}
			if r.CreatedAt != last {
				last = r.CreatedAt
				clear(given)
			}
			given[r.ID] = true
			done++
			return nil
		})
		if done > before {
			fails = 0
		} else {
			fails++
		}
		var busy errTooMany
		var broken errBroken
		isBusy, isBroken := errors.As(err, &busy), errors.As(err, &broken)
		switch {
		case err == nil, err == errEnough:
			return nil
		case (isBusy || isBroken) && opt.Max > 0 && done >= opt.Max:
			return nil // all that was asked for came before it broke
		case isBusy:
			if fails >= tries {
				return ErrBusy
			}
			if err := c.waitOut(ctx, busy.res); err != nil {
				return err
			}
		case isBroken:
			if fails >= tries {
				return broken.err
			}
			if err := c.wait(ctx, 5*time.Second); err != nil { // a moment before asking again, not a 429's minute
				return err
			}
		default:
			return err
		}
	}
}

// maxIDs is how many games one export asks for at most (Lichess's limit).
const maxIDs = 300

// ExportIDs asks Lichess for games by id: POST /api/games/export/_ids?pgnInJson=true&clocks=true&evals=true&opening=true,
// a plain-text body of comma-separated ids, Accept: application/x-ndjson. Lichess answers in its own order, so fn is
// called once per game in the order asked for, each as the games stream makes it (synced). Ids Lichess doesn't know
// are passed over. A 401 with a token is ErrUnauthorized; a 429 is ErrBusy. ctx cancels it.
func (c *Client) ExportIDs(ctx context.Context, ids []string, fn func(Synced) error) error {
	return c.exportIDs(ctx, ids, "lichess", fn)
}

// exportIDs is the id export, each game saved with source (the library's source tag).
func (c *Client) exportIDs(ctx context.Context, ids []string, source string, fn func(Synced) error) error {
	if len(ids) == 0 {
		return nil
	}
	if len(ids) > maxIDs {
		ids = ids[:maxIDs]
	}
	q := url.Values{"pgnInJson": {"true"}, "clocks": {"true"}, "evals": {"true"}, "opening": {"true"}}
	path := "/api/games/export/_ids"
	res, err := c.do(ctx, http.MethodPost, path+"?"+q.Encode(), strings.NewReader(strings.Join(ids, ",")), "text/plain", "application/x-ndjson")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusTooManyRequests {
		return ErrBusy
	}
	if err := c.status(res, path); err != nil {
		return err
	}
	got := map[string]Synced{}
	br := bufio.NewReaderSize(res.Body, 64<<10)
	for {
		line, err := br.ReadBytes('\n')
		if len(bytes.TrimSpace(line)) > 0 {
			var r record
			if jerr := json.Unmarshal(line, &r); jerr != nil {
				return fmt.Errorf("lichess: a game in the id export can't be read: %w", jerr)
			}
			got[r.ID] = synced(r, source)
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
	}
	seen := map[string]bool{}
	for _, id := range ids {
		g, ok := got[id]
		if !ok || seen[id] {
			continue
		}
		seen[id] = true
		if err := fn(g); err != nil {
			return err
		}
	}
	return nil
}

// synced is r as the library saves it.
func synced(r record, source string) Synced {
	s := Synced{ID: r.ID, CreatedAt: r.CreatedAt}
	switch {
	case r.Variant != "" && r.Variant != "standard" && r.Variant != "fromPosition":
		s.Skip = "variant"
	case strings.TrimSpace(r.PGN) == "":
		s.Skip = "pgn"
	default:
		tags := append(Tags(r.Game), pgn.Tag{Name: "EricsCastleSource", Value: source})
		s.PGN = pgn.WithTags(strings.TrimSpace(r.PGN), tags) + "\n"
	}
	return s
}

// errTooMany is a 429; errBroken a stream that stopped before its end. Games asks again after either.
type errTooMany struct{ res *http.Response }
type errBroken struct{ err error }

func (e errTooMany) Error() string { return "lichess: 429 Too Many Requests" }
func (e errBroken) Error() string  { return e.err.Error() }

var (
	errStalled = errors.New("lichess: the games stream stopped sending")
	errEnough  = errors.New("lichess: Max games given")
)

// stream asks for one games stream and hands each line to each, until the stream ends, breaks, or each fails.
func (c *Client) stream(ctx context.Context, user string, opt GamesOptions, each func(record) error) error {
	q := gamesQuery(opt)
	path := "/api/games/user/" + url.PathEscape(user)

	// a stalled stream (the connection open, nothing coming) is cancelled, so the sync isn't stuck for good
	sctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	idle := c.idle
	if idle == 0 {
		idle = 2 * time.Minute
	}
	quiet := time.AfterFunc(idle, func() { cancel(errStalled) })
	defer quiet.Stop()

	res, err := c.get(sctx, path+"?"+q.Encode(), "application/x-ndjson")
	if err != nil {
		if context.Cause(sctx) == errStalled && ctx.Err() == nil {
			return errBroken{errStalled}
		}
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusTooManyRequests {
		return errTooMany{res}
	}
	if err := c.status(res, path); err != nil {
		return err
	}
	br := bufio.NewReaderSize(res.Body, 64<<10) // a line is one game's PGN with clocks and evals: often 10 kB+
	for {
		line, err := br.ReadBytes('\n')
		if err == nil || err == io.EOF && len(bytes.TrimSpace(line)) > 0 {
			quiet.Reset(idle)
			if len(bytes.TrimSpace(line)) > 0 {
				var r record
				if jerr := json.Unmarshal(line, &r); jerr != nil {
					return fmt.Errorf("lichess: a game in %s's stream can't be read: %w", user, jerr)
				}
				if err := each(r); err != nil {
					return err
				}
			}
		}
		switch {
		case err == io.EOF:
			return nil
		case err != nil && ctx.Err() != nil:
			return ctx.Err()
		case err != nil && context.Cause(sctx) == errStalled:
			return errBroken{errStalled}
		case err != nil:
			return errBroken{err}
		}
	}
}

// get sends one GET to path (with its query) with the User-Agent, and nothing else about the person.
func (c *Client) get(ctx context.Context, path, accept string) (*http.Response, error) {
	return c.do(ctx, http.MethodGet, path, nil, "", accept)
}

// do sends one request to path with the User-Agent, the token when there is one, and nothing else about the person.
func (c *Client) do(ctx context.Context, method, path string, body io.Reader, contentType, accept string) (*http.Response, error) {
	if c.UserAgent == "" {
		return nil, errors.New("lichess: a Client needs a UserAgent")
	}
	base := c.BaseURL
	if base == "" {
		base = "https://lichess.org"
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimSuffix(base, "/")+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", c.UserAgent)
	if accept != "" {
		req.Header.Set("Accept", accept)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	hc := c.HTTP
	if hc == nil {
		hc = defaultHTTP
	}
	return hc.Do(req)
}

// gamesQuery is the games stream's address query for opt.
func gamesQuery(opt GamesOptions) url.Values {
	sort := "dateAsc"
	if opt.Desc {
		sort = "dateDesc"
	}
	q := url.Values{"sort": {sort}, "pgnInJson": {"true"}, "clocks": {"true"}, "evals": {"true"}, "opening": {"true"}}
	if opt.Since > 0 {
		q.Set("since", strconv.FormatInt(opt.Since, 10))
	}
	if opt.Until > 0 {
		q.Set("until", strconv.FormatInt(opt.Until, 10))
	}
	if opt.Max > 0 {
		q.Set("max", strconv.Itoa(opt.Max))
	}
	if opt.Vs != "" {
		q.Set("vs", opt.Vs)
	}
	if opt.Rated != nil {
		q.Set("rated", strconv.FormatBool(*opt.Rated))
	}
	if len(opt.Perfs) > 0 {
		q.Set("perfType", strings.Join(opt.Perfs, ","))
	}
	return q
}

// defaultHTTP has no overall timeout (a stream runs for minutes), but an answer must begin within a minute.
var defaultHTTP = func() *http.Client {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.ResponseHeaderTimeout = time.Minute
	return &http.Client{Transport: t}
}()

// status is nil for a 200 or a 204, else the error for res's status. A 401 with a token sent means the sign-in is no
// longer accepted (ErrUnauthorized).
func (c *Client) status(res *http.Response, path string) error {
	switch res.StatusCode {
	case http.StatusOK, http.StatusNoContent:
		return nil
	case http.StatusNotFound:
		return ErrNoPlayer
	case http.StatusTooManyRequests:
		return ErrBusy
	case http.StatusUnauthorized:
		if c.Token != "" {
			return ErrUnauthorized
		}
	}
	return fmt.Errorf("lichess: %s answered %s", path, res.Status)
}

// getPatiently is get, but a 429 is waited out once (waitOut) and the request made again: a person is waiting on
// these, so one wait is worth it. The answer of the second request is returned whatever it is, a 429 included, for
// status to call ErrBusy. The caller closes the body.
func (c *Client) getPatiently(ctx context.Context, path, accept string) (*http.Response, error) {
	res, err := c.get(ctx, path, accept)
	if err != nil || res.StatusCode != http.StatusTooManyRequests {
		return res, err
	}
	res.Body.Close()
	if err := c.waitOut(ctx, res); err != nil {
		return nil, err
	}
	return c.get(ctx, path, accept)
}

// waitOut waits out a 429: a minute, or longer if Lichess says so.
func (c *Client) waitOut(ctx context.Context, res *http.Response) error {
	d := rateWait
	if s, err := strconv.Atoi(res.Header.Get("Retry-After")); err == nil && time.Duration(s)*time.Second > d {
		d = time.Duration(s) * time.Second
	}
	if c.OnWait != nil {
		c.OnWait(d)
	}
	return c.wait(ctx, d)
}

func (c *Client) wait(ctx context.Context, d time.Duration) error {
	if c.Wait != nil {
		return c.Wait(ctx, d)
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}
