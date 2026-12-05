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
	"time"
)

// The event stream (M6): GET /api/stream/event, one long NDJSON answer of what happens to the signed-in account
// (games started and finished, challenges). An empty line is a keep-alive every 7 seconds; each other line is a JSON
// object with its type in "type". Opening it sends every game and challenge going on already; only one global stream
// may be open at a time (a second one closes the first). /api/account/playing is the authoritative list of games
// going on, for resynchronising after a gap.

// ErrIdle is a stream that has sent nothing (not even a keep-alive) for too long: it is dropped and asked for again.
var ErrIdle = errors.New("lichess: the event stream stopped sending")

// errNeedsToken is what the account's streams give without a sign-in.
var errNeedsToken = errors.New("lichess: this needs a Lichess sign-in")

// eventIdle is how long the event stream may be silent before it is dropped: four missed keep-alives.
const eventIdle = 30 * time.Second

// EventGame is a game in an event (or in /api/account/playing): as much as the app uses. In a gameStart it is the
// game begun; in a gameFinish, what it ended as. Checked against Lichess's own lines (TestEventRealShape): the
// variant is an object, the computer's opponent id is null, and /api/account/playing leaves out compat.
type EventGame struct {
	GameID   string        `json:"gameId"`
	FullID   string        `json:"fullId"` // gameId plus four more characters: the address of the game
	Color    string        `json:"color"`  // "white" or "black": ours
	Speed    string        `json:"speed"`  // ultraBullet, bullet, blitz, rapid, classical, correspondence
	Perf     string        `json:"perf"`
	Rated    bool          `json:"rated"`
	Source   string        `json:"source"`  // "ai", "friend", "api"…
	Variant  EventVariant  `json:"variant"` // its key: "standard", "fromPosition", "chess960"…
	FEN      string        `json:"fen"`
	Compat   EventCompat   `json:"compat"` // not in /api/account/playing: the zero value there means "not said"
	Opponent EventOpponent `json:"opponent"`
	Status   EventStatus   `json:"status"`
}

// EventVariant is a game's variant by its key. Lichess sends it as an object ({"key": "standard", "name": "Standard"})
// on the event stream and in /api/account/playing; a bare string is taken too.
type EventVariant string

func (v *EventVariant) UnmarshalJSON(b []byte) error {
	var key string
	if json.Unmarshal(b, &key) == nil {
		*v = EventVariant(key)
		return nil
	}
	var o struct {
		Key string `json:"key"`
	}
	if err := json.Unmarshal(b, &o); err != nil {
		return err
	}
	*v = EventVariant(o.Key)
	return nil
}

// EventCompat says what kind of game it is: a board API one (playable in the app), a game against a bot.
type EventCompat struct {
	Board bool `json:"board"`
	Bot   bool `json:"bot"`
}

// EventOpponent is the other player, or the computer (AI is its level then).
type EventOpponent struct {
	ID       string `json:"id"`
	Username string `json:"username"`
	Rating   int    `json:"rating"`
	AI       int    `json:"ai"`
}

// EventStatus is the game's state (Lichess's own numbers and names: "started", "mate", "resign"…).
type EventStatus struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
}

// Event is one line of the event stream. Game is set for gameStart and gameFinish; Challenge for the challenge
// types (with Compat, whether it is a board API game or a bot's).
type Event struct {
	Type      string
	Game      *EventGame
	Challenge *Challenge
	Compat    EventCompat
}

func (e *Event) UnmarshalJSON(b []byte) error {
	var w struct {
		Type      string      `json:"type"`
		Game      *EventGame  `json:"game"`
		Challenge *Challenge  `json:"challenge"`
		Compat    EventCompat `json:"compat"`
	}
	if err := json.Unmarshal(b, &w); err != nil {
		return err
	}
	e.Type, e.Game, e.Challenge, e.Compat = w.Type, w.Game, w.Challenge, w.Compat
	return nil
}

// errNotFound is a 404 from a stream. It isn't ErrNoPlayer (status's meaning for the player routes): GameStream says
// ErrNoGame, and the event stream has no use for it beyond its being an error.
var errNotFound = errors.New("lichess: not found")

// ndjson reads one long NDJSON answer from path: fn gets every line that isn't blank, and blank lines are
// keep-alives. It is dropped after idle with nothing at all (Client.idle, when a test shortens it) → ErrIdle. A 401
// with a token is ErrUnauthorized; a 429 is ErrBusy; a 404 is errNotFound. fn returning an error stops it.
func (c *Client) ndjson(ctx context.Context, path string, idle time.Duration, fn func(line []byte) error) error {
	// a silent stream (the connection open, nothing coming) is cancelled, as the games stream is
	sctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	quiet := time.AfterFunc(idle, func() { cancel(ErrIdle) })
	defer quiet.Stop()

	res, err := c.get(sctx, path, "application/x-ndjson")
	if err != nil {
		if context.Cause(sctx) == ErrIdle && ctx.Err() == nil {
			return ErrIdle
		}
		return err
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusTooManyRequests:
		return ErrBusy
	case http.StatusNotFound:
		return errNotFound
	}
	if err := c.status(res, path); err != nil {
		return err
	}
	br := bufio.NewReaderSize(res.Body, 64<<10)
	for {
		line, err := br.ReadBytes('\n')
		if len(bytes.TrimSpace(line)) > 0 {
			quiet.Reset(idle)
			if ferr := fn(line); ferr != nil {
				return ferr
			}
		} else if err == nil {
			quiet.Reset(idle) // a keep-alive
		}
		switch {
		case err == io.EOF:
			return nil
		case err != nil && ctx.Err() != nil:
			return ctx.Err()
		case err != nil && context.Cause(sctx) == ErrIdle:
			return ErrIdle
		case err != nil:
			return err
		}
	}
}

// Events streams what happens to the signed-in account: GET /api/stream/event, Accept: application/x-ndjson, one fn
// call per event as it arrives, until ctx ends, the stream closes, or nothing has come for eventIdle (Client.idle,
// when a test shortens it) → ErrIdle. Keep-alive lines are not events. Unknown types are passed over. A 401 with a
// token is ErrUnauthorized; a 429 is ErrBusy (the caller waits a minute). fn returning an error stops it.
func (c *Client) Events(ctx context.Context, fn func(Event) error) error {
	if c.Token == "" {
		return errNeedsToken
	}
	idle := c.idle
	if idle == 0 {
		idle = eventIdle
	}
	err := c.ndjson(ctx, "/api/stream/event", idle, func(line []byte) error {
		var e Event
		if jerr := json.Unmarshal(line, &e); jerr != nil {
			return fmt.Errorf("lichess: an event in the stream can't be read: %w", jerr)
		}
		switch e.Type {
		case "gameStart", "gameFinish", "challenge", "challengeCanceled", "challengeDeclined":
			return fn(e)
		}
		return nil
	})
	return err
}

// Playing is the games going on for the signed-in account: GET /api/account/playing?nb=50. The authoritative set,
// for resynchronising after a gap. Its games have no compat: the event stream's gameStart says it. A 401 with a token is ErrUnauthorized; a 429 is ErrBusy.
func (c *Client) Playing(ctx context.Context) ([]EventGame, error) {
	if c.Token == "" {
		return nil, errNeedsToken
	}
	path := "/api/account/playing"
	res, err := c.get(ctx, path+"?nb=50", "application/json")
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusTooManyRequests {
		return nil, ErrBusy
	}
	if err := c.status(res, path); err != nil {
		return nil, err
	}
	var body struct {
		NowPlaying []EventGame `json:"nowPlaying"`
	}
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		return nil, fmt.Errorf("lichess: %s: %w", path, err)
	}
	return body.NowPlaying, nil
}
