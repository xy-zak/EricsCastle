package lichess

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// The Board API (M6): a game in progress as one long NDJSON stream, and the actions a player takes in it. GET
// /api/board/game/stream/{gameId} sends a gameFull (the game and its first state), then a gameState for every
// change (moves, clocks, status, draw and takeback offers), an opponentGone when the other player leaves, and
// chatLines (ignored). The actions are POSTs to /api/board/game/{id}/…; an accepted one answers {"ok":true}, a
// refused one 400 {"error":"…"}. Only games the event stream marks compat.board can be played this way.

// ErrNoGame is a 404 from a game's route: there is no such game (any more), or it isn't the account's.
var ErrNoGame = errors.New("lichess: no such game")

// gameIdle is how long a game stream may be silent before it is dropped and asked for again: Lichess sends an
// empty line every few seconds.
const gameIdle = 60 * time.Second

// GamePlayer is one side of a game: a person (ID, Name, Title, Rating, Provisional) or the computer (AILevel, and
// no id or name).
type GamePlayer struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Title       string `json:"title"`
	Rating      int    `json:"rating"`
	Provisional bool   `json:"provisional"`
	AILevel     int    `json:"aiLevel"`
}

// GameClock is a game's clock setting, in milliseconds (nil for correspondence).
type GameClock struct {
	Initial   int64 `json:"initial"`
	Increment int64 `json:"increment"`
}

// Expiration is how long a game that hasn't properly begun may stay idle: each side has MillisToMove for its first
// move, or Lichess aborts the game. IdleMillis is how long it has been idle (since the last move, or since the
// game started) as of the state it came with. Lichess sends it only while the game can expire: a real-time game
// not against the computer, until both sides have moved (lila's Game.expirable).
type Expiration struct {
	IdleMillis   int64 `json:"idleMillis"`
	MillisToMove int64 `json:"millisToMove"`
}

// GameState is a game as it stands: every move (UCI, space-separated), both clocks in milliseconds, the status
// ("started", "mate", "resign", "draw", "aborted"…), the winner, the draw and takeback offers each side has made,
// and the first-move Expiration (nil when the game can't expire now).
type GameState struct {
	Moves      string      `json:"moves"`
	WTime      int64       `json:"wtime"`
	BTime      int64       `json:"btime"`
	WInc       int64       `json:"winc"`
	BInc       int64       `json:"binc"`
	Status     string      `json:"status"`
	Winner     string      `json:"winner"`
	WDraw      bool        `json:"wdraw"`
	BDraw      bool        `json:"bdraw"`
	WTakeback  bool        `json:"wtakeback"`
	BTakeback  bool        `json:"btakeback"`
	Expiration *Expiration `json:"expiration"`
}

// GameFull is the first line of a game stream: the game itself (its variant, speed, players, clock) with its
// state. InitialFEN is "startpos" for the usual start.
type GameFull struct {
	ID      string `json:"id"`
	Variant struct {
		Key string `json:"key"`
	} `json:"variant"`
	Speed string `json:"speed"`
	Perf  struct {
		Name string `json:"name"`
	} `json:"perf"`
	Rated       bool       `json:"rated"`
	CreatedAt   int64      `json:"createdAt"`
	White       GamePlayer `json:"white"`
	Black       GamePlayer `json:"black"`
	InitialFEN  string     `json:"initialFen"`
	Clock       *GameClock `json:"clock"`
	DaysPerTurn int        `json:"daysPerTurn"`
	State       GameState  `json:"state"`
}

// OpponentGone says the other player left, and in how many seconds a win may be claimed.
type OpponentGone struct {
	Gone              bool `json:"gone"`
	ClaimWinInSeconds int  `json:"claimWinInSeconds"`
}

// GameEvent is one line of a game stream: Type says which of Full, State and Gone is set (gameFull, gameState or
// opponentGone; the others are passed over).
type GameEvent struct {
	Type  string
	Full  *GameFull
	State *GameState
	Gone  *OpponentGone
}

func (e *GameEvent) UnmarshalJSON(b []byte) error {
	var w struct {
		Type string `json:"type"`
		GameFull
		GameState
		OpponentGone
	}
	if err := json.Unmarshal(b, &w); err != nil {
		return err
	}
	e.Type = w.Type
	switch w.Type {
	case "gameFull":
		full := w.GameFull
		e.Full = &full
	case "gameState":
		state := w.GameState
		e.State = &state
	case "opponentGone":
		gone := w.OpponentGone
		e.Gone = &gone
	}
	return nil
}

// GameStream follows one game: GET /api/board/game/stream/{gameId}, Accept: application/x-ndjson, one fn call per
// gameFull, gameState and opponentGone as they arrive, until ctx ends, the stream closes, or nothing has come for
// gameIdle (Client.idle, when a test shortens it) → ErrIdle. Chat lines and unknown types are passed over. A 404 is
// ErrNoGame, a 401 with a token ErrUnauthorized, a 429 ErrBusy. fn returning an error stops it.
func (c *Client) GameStream(ctx context.Context, gameID string, fn func(GameEvent) error) error {
	if c.Token == "" {
		return errNeedsToken
	}
	idle := c.idle
	if idle == 0 {
		idle = gameIdle
	}
	path := "/api/board/game/stream/" + url.PathEscape(gameID)
	err := c.ndjson(ctx, path, idle, func(line []byte) error {
		var e GameEvent
		if jerr := json.Unmarshal(line, &e); jerr != nil {
			return fmt.Errorf("lichess: a game event can't be read: %w", jerr)
		}
		switch e.Type {
		case "gameFull", "gameState", "opponentGone":
			return fn(e)
		}
		return nil
	})
	if errors.Is(err, errNotFound) {
		return ErrNoGame
	}
	return err
}

// RefusedError is an action Lichess refused (400), with its own words for why.
type RefusedError struct{ Why string }

func (e *RefusedError) Error() string { return "lichess: refused: " + e.Why }

// moveRE is a UCI move: from square, to square, and the piece a promotion makes.
var moveRE = regexp.MustCompile(`^[a-h][1-8][a-h][1-8][qrbn]?$`)

// ValidMove is whether uci is a move the board routes could send (e2e4, e7e8q).
func ValidMove(uci string) bool { return moveRE.MatchString(uci) }

// BoardMove plays uci in game id, offering a draw with it when offerDraw is set.
func (c *Client) BoardMove(ctx context.Context, id, uci string, offerDraw bool) error {
	if !ValidMove(uci) {
		return fmt.Errorf("lichess: %q isn't a move (like e2e4 or e7e8q)", uci)
	}
	path := "/api/board/game/" + url.PathEscape(id) + "/move/" + uci
	if offerDraw {
		path += "?offeringDraw=true"
	}
	return c.boardPost(ctx, path)
}

// BoardResign resigns game id.
func (c *Client) BoardResign(ctx context.Context, id string) error {
	return c.boardPost(ctx, "/api/board/game/"+url.PathEscape(id)+"/resign")
}

// BoardAbort aborts game id (only in its first moves).
func (c *Client) BoardAbort(ctx context.Context, id string) error {
	return c.boardPost(ctx, "/api/board/game/"+url.PathEscape(id)+"/abort")
}

// BoardDraw offers a draw in game id (yes), or accepts or declines the other side's offer (yes or no).
func (c *Client) BoardDraw(ctx context.Context, id string, yes bool) error {
	return c.boardPost(ctx, "/api/board/game/"+url.PathEscape(id)+"/draw/"+yesNo(yes))
}

// BoardTakeback offers a takeback in game id (yes), or accepts or declines the other side's offer (yes or no).
func (c *Client) BoardTakeback(ctx context.Context, id string, yes bool) error {
	return c.boardPost(ctx, "/api/board/game/"+url.PathEscape(id)+"/takeback/"+yesNo(yes))
}

// BoardClaimVictory claims the win when the other player is gone.
func (c *Client) BoardClaimVictory(ctx context.Context, id string) error {
	return c.boardPost(ctx, "/api/board/game/"+url.PathEscape(id)+"/claim-victory")
}

// BoardClaimDraw claims a draw.
func (c *Client) BoardClaimDraw(ctx context.Context, id string) error {
	return c.boardPost(ctx, "/api/board/game/"+url.PathEscape(id)+"/claim-draw")
}

func yesNo(yes bool) string {
	if yes {
		return "yes"
	}
	return "no"
}

// boardPost sends one action POST and reads its answer: nothing for an accepted one, a *RefusedError for a 400, a
// 401 with a token is ErrUnauthorized, a 429 ErrBusy, a 404 ErrNoGame.
func (c *Client) boardPost(ctx context.Context, path string) error {
	res, err := c.postForm(ctx, path, nil, "", ErrNoGame)
	if err != nil {
		return err
	}
	res.Body.Close()
	return nil
}

// postForm sends one POST to path, form as its urlencoded body (nil: no body), Accept: accept ("":
// application/json), and reads the answer: the open answer for a 2xx (the caller closes its body), a
// *RefusedError with Lichess's words for a 400, a 401 with a token is ErrUnauthorized, a 429 ErrBusy, a 404
// notFound.
func (c *Client) postForm(ctx context.Context, path string, form url.Values, accept string, notFound error) (*http.Response, error) {
	var body io.Reader
	contentType := ""
	if form != nil {
		body = strings.NewReader(form.Encode())
		contentType = "application/x-www-form-urlencoded"
	}
	if accept == "" {
		accept = "application/json"
	}
	res, err := c.do(ctx, http.MethodPost, path, body, contentType, accept)
	if err != nil {
		return nil, err
	}
	switch {
	case res.StatusCode >= 200 && res.StatusCode < 300:
		return res, nil
	case res.StatusCode == http.StatusBadRequest:
		defer res.Body.Close()
		var b struct {
			Error string `json:"error"`
		}
		_ = json.NewDecoder(res.Body).Decode(&b)
		why := b.Error
		if why == "" {
			why = res.Status
		}
		return nil, &RefusedError{Why: why}
	case res.StatusCode == http.StatusUnauthorized:
		if c.Token != "" {
			res.Body.Close()
			return nil, ErrUnauthorized
		}
	case res.StatusCode == http.StatusTooManyRequests:
		res.Body.Close()
		return nil, ErrBusy
	case res.StatusCode == http.StatusNotFound:
		res.Body.Close()
		return nil, notFound
	}
	res.Body.Close()
	return nil, fmt.Errorf("lichess: %s answered %s", path, res.Status)
}

// ExportGame asks Lichess for one game by id: POST /api/games/export/_ids, as ExportIDs does. The game is saved
// with source "lichess:<user>" (any case), so the library counts it as that account's; false when Lichess didn't
// return it (yet).
func (c *Client) ExportGame(ctx context.Context, id, user string) (Synced, bool, error) {
	var out Synced
	found := false
	err := c.exportIDs(ctx, []string{id}, "lichess:"+strings.ToLower(user), func(g Synced) error {
		if g.ID == id {
			out, found = g, true
		}
		return nil
	})
	return out, found, err
}
