package lichess

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
)

// GameInfo is a game's settings as its export gives them: its clock in seconds (the initial time and the increment
// only), or its days per turn for a correspondence game. The export works for a game going on.
type GameInfo struct {
	Clock struct {
		Initial   int `json:"initial"`
		Increment int `json:"increment"`
	} `json:"clock"`
	DaysPerTurn int `json:"daysPerTurn"`
}

// GameInfo asks Lichess for one game's settings: GET /game/export/{id} as JSON, without its moves, clocks, evals,
// opening or commentary. A 404 is ErrNoGame, a 429 ErrBusy, and a 401 with a token ErrUnauthorized.
func (c *Client) GameInfo(ctx context.Context, id string) (GameInfo, error) {
	q := url.Values{
		"moves": {"false"}, "clocks": {"false"}, "evals": {"false"}, "opening": {"false"}, "literate": {"false"},
	}
	path := "/game/export/" + url.PathEscape(id) + "?" + q.Encode()
	res, err := c.get(ctx, path, "application/json")
	if err != nil {
		return GameInfo{}, err
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusNotFound:
		return GameInfo{}, ErrNoGame
	case http.StatusTooManyRequests:
		return GameInfo{}, ErrBusy
	}
	if err := c.status(res, path); err != nil {
		return GameInfo{}, err
	}
	var g GameInfo
	if err := json.NewDecoder(res.Body).Decode(&g); err != nil {
		return GameInfo{}, fmt.Errorf("lichess: %s: %w", path, err)
	}
	return g, nil
}
