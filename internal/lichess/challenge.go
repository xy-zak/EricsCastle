package lichess

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"strconv"
	"sync"
	"time"
)

// Starting games (M6 Step 5): a seek in the lobby (POST /api/board/seek), a challenge to a player or the AI
// (POST /api/challenge/{username}, /api/challenge/ai), answering the challenges that come in
// (POST /api/challenge/{id}/{accept,decline,cancel}) and the account's challenges (GET /api/challenge). The games
// they start arrive on the event stream as gameStart. The forms are Lichess's: a clock in seconds, or days per turn.

// ErrNoChallenge is a 404 from a challenge's route: there is no such challenge (any more).
var ErrNoChallenge = errors.New("lichess: no such challenge")

// holdIdle is how long a held answer (a seek, a kept-alive challenge) may be silent before it is dropped: Lichess
// sends a keep-alive every few seconds. Client.idle shortens it in tests.
const holdIdle = 30 * time.Second

// ChallengeUser is a player in a challenge: their Lichess name and what the app shows of them.
type ChallengeUser struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Rating      int    `json:"rating"`
	Title       string `json:"title"` // Lichess sends null for most players: read as ""
	Provisional bool   `json:"provisional"`
	Online      bool   `json:"online"`
}

// ChallengeTime is a challenge's time control: clock (limit and increment in seconds), correspondence (days per
// turn), or unlimited.
type ChallengeTime struct {
	Type        string `json:"type"`
	Limit       int    `json:"limit"`
	Increment   int    `json:"increment"`
	DaysPerTurn int    `json:"daysPerTurn"`
}

// Challenge is a challenge, as Lichess sends it: in the event stream, as an answer, and in GET /api/challenge.
// Variant is an object on the wire (EventVariant reads its key). DeclineReason is set on a challengeDeclined: the
// text a person reads and the key it came from. Open is true for an open challenge ("Copy link"), whose "open" is
// an empty object on the wire (URLWhite and URLBlack are the two colours' links).
type Challenge struct {
	ID               string         `json:"id"`
	URL              string         `json:"url"`
	Status           string         `json:"status"`
	Challenger       ChallengeUser  `json:"challenger"`
	DestUser         *ChallengeUser `json:"destUser"`
	Variant          EventVariant   `json:"variant"`
	Rated            bool           `json:"rated"`
	Speed            string         `json:"speed"`
	TimeControl      ChallengeTime  `json:"timeControl"`
	Color            string         `json:"color"`
	FinalColor       string         `json:"finalColor"`
	Direction        string         `json:"direction"` // "in" or "out"
	InitialFEN       string         `json:"initialFen"`
	RematchOf        string         `json:"rematchOf"`
	DeclineReason    string         `json:"declineReason"`
	DeclineReasonKey string         `json:"declineReasonKey"`
	Open             bool           `json:"-"` // "open": {} on the wire; read by UnmarshalJSON
	URLWhite         string         `json:"urlWhite"`
	URLBlack         string         `json:"urlBlack"`
}

// UnmarshalJSON reads a challenge, taking "open": {} (an open challenge) as Open. The bool can't take an object,
// so it is read apart.
func (c *Challenge) UnmarshalJSON(b []byte) error {
	type challenge Challenge
	var ch challenge
	if err := json.Unmarshal(b, &ch); err != nil {
		return err
	}
	*c = Challenge(ch)
	var w struct {
		Open json.RawMessage `json:"open"`
	}
	if err := json.Unmarshal(b, &w); err != nil {
		return err
	}
	c.Open = len(w.Open) > 0 && string(w.Open) != "null" && string(w.Open) != "false"
	return nil
}

// Speed is Lichess's name for a game's pace, from its clock or days per turn: correspondence, ultraBullet,
// bullet, blitz, rapid or classical.
func Speed(limit, increment, days int) string {
	if days > 0 {
		return "correspondence"
	}
	est := Estimate(limit, increment)
	switch {
	case est < 30:
		return "ultraBullet"
	case est < 180:
		return "bullet"
	case est < 480:
		return "blitz"
	case est < 1500:
		return "rapid"
	}
	return "classical"
}

// Estimate is a clock's estimated length in seconds: the limit plus 40 seconds for each increment.
func Estimate(limit, increment int) int { return limit + 40*increment }

// ClockLimit is whether limit (seconds) is one of Lichess's clock bases: 0, 15, 30, 45, 90, or a multiple of 60
// from 60 to 10800.
func ClockLimit(limit int) bool {
	switch limit {
	case 0, 15, 30, 45, 90:
		return true
	}
	return limit >= 60 && limit <= 10800 && limit%60 == 0
}

// DaysPerTurn is whether days is one of Lichess's correspondence ones: 1, 2, 3, 5, 7, 10 or 14.
func DaysPerTurn(days int) bool {
	switch days {
	case 1, 2, 3, 5, 7, 10, 14:
		return true
	}
	return false
}

// SeekOptions is a seek: a clock (Limit and Increment in seconds) or Days per turn, rated or not, a colour and an
// optional rating range ("1500-1800").
type SeekOptions struct {
	Limit       int
	Increment   int
	Days        int
	Rated       bool
	Color       string
	RatingRange string
}

// ChallengeOptions is a challenge or an AI game: a clock (seconds) or days per turn, rated (not for the AI) and a
// colour.
type ChallengeOptions struct {
	Limit     int
	Increment int
	Days      int
	Rated     bool
	Color     string
}

// Seek posts a seek: POST /api/board/seek. A real-time seek is answered by a stream that stays open for as long as
// the seek is wanted: the Hold is that stream (Close cancels the seek), and the game that takes it comes on the
// event stream. A correspondence seek is answered at once with its id (no Hold: Lichess has no way to cancel it).
// A 400 is a *RefusedError with Lichess's words, a 401 with a token ErrUnauthorized, a 429 ErrBusy.
func (c *Client) Seek(ctx context.Context, o SeekOptions) (hold *Hold, postedID string, err error) {
	if c.Token == "" {
		return nil, "", errNeedsToken
	}
	form := url.Values{"rated": {strconv.FormatBool(o.Rated)}}
	if o.Color != "" {
		form.Set("color", o.Color)
	}
	if o.RatingRange != "" {
		form.Set("ratingRange", o.RatingRange)
	}
	path := "/api/board/seek"
	if o.Days > 0 {
		form.Set("days", strconv.Itoa(o.Days))
		res, err := c.postForm(ctx, path, form, "", errNotFound)
		if err != nil {
			return nil, "", err
		}
		defer res.Body.Close()
		var body struct {
			ID string `json:"id"`
		}
		if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
			return nil, "", fmt.Errorf("lichess: %s: %w", path, err)
		}
		return nil, body.ID, nil
	}
	form.Set("time", Minutes(o.Limit))
	form.Set("increment", strconv.Itoa(o.Increment))
	res, err := c.postForm(ctx, path, form, "application/x-ndjson", errNotFound)
	if err != nil {
		return nil, "", err
	}
	return c.hold(res.Body), "", nil
}

// Minutes is a clock limit in minutes, as Lichess's seek form wants it and a sentence says it: "10", "0.5", "0.75".
func Minutes(seconds int) string {
	return strconv.FormatFloat(float64(seconds)/60, 'f', -1, 64)
}

// Challenge challenges username: POST /api/challenge/{username}. A real-time challenge is kept alive by its answer's
// stream (keepAliveStream=true): the first line is the challenge, and the Hold holds the rest (Close cancels it).
// A correspondence challenge is answered once, with no Hold. The challenge is refused for 20 seconds unless it is
// held. A 400 is a *RefusedError, a 401 with a token ErrUnauthorized, a 429 ErrBusy.
func (c *Client) Challenge(ctx context.Context, username string, o ChallengeOptions) (Challenge, *Hold, error) {
	if c.Token == "" {
		return Challenge{}, nil, errNeedsToken
	}
	form := url.Values{"rated": {strconv.FormatBool(o.Rated)}}
	if o.Color != "" {
		form.Set("color", o.Color)
	}
	path := "/api/challenge/" + url.PathEscape(username)
	if o.Days > 0 {
		form.Set("days", strconv.Itoa(o.Days))
		res, err := c.postForm(ctx, path, form, "", ErrNoChallenge)
		if err != nil {
			return Challenge{}, nil, err
		}
		defer res.Body.Close()
		var ch Challenge
		if err := json.NewDecoder(res.Body).Decode(&ch); err != nil {
			return Challenge{}, nil, fmt.Errorf("lichess: %s: %w", path, err)
		}
		return ch, nil, nil
	}
	form.Set("clock.limit", strconv.Itoa(o.Limit))
	form.Set("clock.increment", strconv.Itoa(o.Increment))
	form.Set("keepAliveStream", "true")
	res, err := c.postForm(ctx, path, form, "application/x-ndjson", ErrNoChallenge)
	if err != nil {
		return Challenge{}, nil, err
	}
	br := bufio.NewReaderSize(res.Body, 64<<10)
	ch, err := firstChallenge(br)
	if err != nil {
		res.Body.Close()
		return Challenge{}, nil, err
	}
	return ch, newHold(res.Body, br, c.holdIdle()), nil
}

// firstChallenge reads the first line of a kept-alive challenge answer that isn't blank: the challenge, bare or
// inside {"challenge": …}.
func firstChallenge(br *bufio.Reader) (Challenge, error) {
	for {
		line, err := br.ReadBytes('\n')
		if len(bytes.TrimSpace(line)) > 0 {
			var w struct {
				Challenge *Challenge `json:"challenge"`
			}
			if jerr := json.Unmarshal(line, &w); jerr != nil {
				return Challenge{}, fmt.Errorf("lichess: a challenge can't be read: %w", jerr)
			}
			if w.Challenge != nil {
				return *w.Challenge, nil
			}
			var bare Challenge
			if jerr := json.Unmarshal(line, &bare); jerr != nil {
				return Challenge{}, fmt.Errorf("lichess: a challenge can't be read: %w", jerr)
			}
			return bare, nil
		}
		if err != nil {
			if err == io.EOF {
				return Challenge{}, errors.New("lichess: the challenge stream ended without a challenge")
			}
			return Challenge{}, err
		}
	}
}

// ChallengeAI starts a game against the computer: POST /api/challenge/ai (level 1–8). Its id is the game's (the
// event stream's gameStart says so too). AI games are never rated.
func (c *Client) ChallengeAI(ctx context.Context, level int, o ChallengeOptions) (gameID string, err error) {
	if c.Token == "" {
		return "", errNeedsToken
	}
	form := url.Values{"level": {strconv.Itoa(level)}}
	if o.Color != "" {
		form.Set("color", o.Color)
	}
	if o.Days > 0 {
		form.Set("days", strconv.Itoa(o.Days))
	} else {
		form.Set("clock.limit", strconv.Itoa(o.Limit))
		form.Set("clock.increment", strconv.Itoa(o.Increment))
	}
	path := "/api/challenge/ai"
	res, err := c.postForm(ctx, path, form, "", errNotFound)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	var body struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		return "", fmt.Errorf("lichess: %s: %w", path, err)
	}
	return body.ID, nil
}

// AcceptChallenge accepts an incoming challenge: POST /api/challenge/{id}/accept. The game it starts has the
// challenge's id. A 404 is ErrNoChallenge; the rest as the actions.
func (c *Client) AcceptChallenge(ctx context.Context, id string) error {
	return c.AcceptChallengeAs(ctx, id, "")
}

// AcceptChallengeAs accepts a challenge taking color ("white" or "black"; "" leaves it to Lichess's random): the
// colour a query asks for is how the account takes its seat in an open challenge. POST /api/challenge/{id}/accept.
func (c *Client) AcceptChallengeAs(ctx context.Context, id, color string) error {
	path := "/api/challenge/" + url.PathEscape(id) + "/accept"
	if color != "" {
		path += "?color=" + url.QueryEscape(color)
	}
	res, err := c.postForm(ctx, path, url.Values{}, "", ErrNoChallenge)
	if err != nil {
		return err
	}
	res.Body.Close()
	return nil
}

// CreateOpen makes an open challenge ("Copy link"): POST /api/challenge/open, which anyone can join by one of its
// two links (URLWhite and URLBlack). The answer has its id, time control and the colour the challenger would take
// (FinalColor). It lives for 24 hours unless Lichess is told otherwise; the account takes its seat with
// AcceptChallengeAs.
func (c *Client) CreateOpen(ctx context.Context, o ChallengeOptions) (Challenge, error) {
	if c.Token == "" {
		return Challenge{}, errNeedsToken
	}
	form := url.Values{"rated": {strconv.FormatBool(o.Rated)}}
	if o.Days > 0 {
		form.Set("days", strconv.Itoa(o.Days))
	} else {
		form.Set("clock.limit", strconv.Itoa(o.Limit))
		form.Set("clock.increment", strconv.Itoa(o.Increment))
	}
	path := "/api/challenge/open"
	res, err := c.postForm(ctx, path, form, "", ErrNoChallenge)
	if err != nil {
		return Challenge{}, err
	}
	defer res.Body.Close()
	var ch Challenge
	if err := json.NewDecoder(res.Body).Decode(&ch); err != nil {
		return Challenge{}, fmt.Errorf("lichess: %s: %w", path, err)
	}
	return ch, nil
}

// CancelChallenge withdraws an outgoing challenge: POST /api/challenge/{id}/cancel.
func (c *Client) CancelChallenge(ctx context.Context, id string) error {
	return c.challengePost(ctx, id, "cancel", nil)
}

// DeclineChallenge declines an incoming challenge with a Lichess reason (generic when empty):
// POST /api/challenge/{id}/decline.
func (c *Client) DeclineChallenge(ctx context.Context, id, reason string) error {
	form := url.Values{}
	if reason != "" {
		form.Set("reason", reason)
	}
	return c.challengePost(ctx, id, "decline", form)
}

// challengePost sends one challenge action and reads its answer.
func (c *Client) challengePost(ctx context.Context, id, action string, form url.Values) error {
	if c.Token == "" {
		return errNeedsToken
	}
	if form == nil {
		form = url.Values{}
	}
	res, err := c.postForm(ctx, "/api/challenge/"+url.PathEscape(id)+"/"+action, form, "", ErrNoChallenge)
	if err != nil {
		return err
	}
	res.Body.Close()
	return nil
}

// Challenges is the account's challenges now: GET /api/challenge, the ones coming in and the ones going out. The
// authoritative list, for resynchronising the lobby after a gap. A 401 with a token is ErrUnauthorized; a 429
// ErrBusy.
func (c *Client) Challenges(ctx context.Context) (in, out []Challenge, err error) {
	if c.Token == "" {
		return nil, nil, errNeedsToken
	}
	path := "/api/challenge"
	res, err := c.get(ctx, path, "application/json")
	if err != nil {
		return nil, nil, err
	}
	defer res.Body.Close()
	if res.StatusCode == 429 {
		return nil, nil, ErrBusy
	}
	if err := c.status(res, path); err != nil {
		return nil, nil, err
	}
	var body struct {
		In  []Challenge `json:"in"`
		Out []Challenge `json:"out"`
	}
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		return nil, nil, fmt.Errorf("lichess: %s: %w", path, err)
	}
	return body.In, body.Out, nil
}

// Hold is a held NDJSON answer: a seek's or a challenge's stream, whose staying open is what keeps the seek or the
// challenge alive. Wait reads it on; Close cancels it (the body closed).
type Hold struct {
	body io.ReadCloser
	br   *bufio.Reader
	idle time.Duration

	mu       sync.Mutex
	timedOut bool
	quiet    *time.Timer
}

// hold is a Hold of body, dropped after idle with nothing.
func (c *Client) hold(body io.ReadCloser) *Hold {
	return newHold(body, bufio.NewReaderSize(body, 64<<10), c.holdIdle())
}

// holdIdle is the idle time: holdIdle, or the test's.
func (c *Client) holdIdle() time.Duration {
	if c.idle > 0 {
		return c.idle
	}
	return holdIdle
}

func newHold(body io.ReadCloser, br *bufio.Reader, idle time.Duration) *Hold {
	h := &Hold{body: body, br: br, idle: idle}
	if idle > 0 {
		h.quiet = time.AfterFunc(idle, h.drop)
	}
	return h
}

// drop is the idle timer: the stream has been silent too long, so it is closed and Wait says ErrIdle.
func (h *Hold) drop() {
	h.mu.Lock()
	h.timedOut = true
	h.mu.Unlock()
	h.body.Close()
}

// Close cancels the held seek or challenge: Lichess ends it when the connection closes.
func (h *Hold) Close() error {
	if h.quiet != nil {
		h.quiet.Stop()
	}
	return h.body.Close()
}

// Wait reads the held answer until it ends: a {"done": …} line gives its value (a challenge accepted, declined or
// canceled), the stream closing by itself gives "" and no error, and an error (or nothing for the idle time →
// ErrIdle) is returned.
func (h *Hold) Wait() (done string, err error) {
	for {
		line, err := h.br.ReadBytes('\n')
		if len(bytes.TrimSpace(line)) > 0 {
			if h.quiet != nil {
				h.quiet.Reset(h.idle)
			}
			var w struct {
				Done string `json:"done"`
			}
			if json.Unmarshal(line, &w) == nil && w.Done != "" {
				return w.Done, nil
			}
		} else if err == nil {
			if h.quiet != nil {
				h.quiet.Reset(h.idle) // a keep-alive
			}
		}
		switch {
		case err == io.EOF:
			return "", nil
		case err != nil:
			h.mu.Lock()
			timed := h.timedOut
			h.mu.Unlock()
			if timed {
				return "", ErrIdle
			}
			return "", err
		}
	}
}
