package lichess

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"strings"
)

// Record is how games between two players ended, from one of them: wins, draws and losses. Games that aren't over
// (or never began) aren't in it.
type Record struct {
	Win   int `json:"win"`
	Draw  int `json:"draw"`
	Loss  int `json:"loss"`
	Games int `json:"games"` // Win + Draw + Loss
}

// notOver are the statuses of a game that has no result: not begun, going on, aborted, or ended in no known way.
var notOver = map[string]bool{"created": true, "started": true, "aborted": true, "noStart": true, "unknownTermination": true}

// Record counts the finished games of user against vs, from user's side: GET /api/games/user/{user}?vs={vs}, the
// bare minimum of each game (no moves, clocks or opening), Accept: application/x-ndjson. All variants count, rated
// and casual. It is one request, and a 429 is ErrBusy at once: a person is waiting on it, not a sync. 404 →
// ErrNoPlayer, a 401 with a token → ErrUnauthorized. ctx cancels it.
func (c *Client) Record(ctx context.Context, user, vs string) (Record, error) {
	q := url.Values{"vs": {vs}, "moves": {"false"}, "tags": {"false"}, "clocks": {"false"}, "evals": {"false"},
		"opening": {"false"}, "literate": {"false"}}
	path := "/api/games/user/" + url.PathEscape(user)
	res, err := c.get(ctx, path+"?"+q.Encode(), "application/x-ndjson")
	if err != nil {
		return Record{}, err
	}
	defer res.Body.Close()
	if err := c.status(res, path); err != nil { // a 429 is ErrBusy here: no waiting
		return Record{}, err
	}
	var rec Record
	me := strings.ToLower(user)
	br := bufio.NewReaderSize(res.Body, 16<<10)
	for {
		line, err := br.ReadBytes('\n')
		if len(bytes.TrimSpace(line)) > 0 {
			var g struct {
				Status  string `json:"status"`
				Winner  string `json:"winner"`
				Players map[string]struct {
					User struct {
						ID string `json:"id"`
					} `json:"user"`
				} `json:"players"`
			}
			if jerr := json.Unmarshal(line, &g); jerr != nil {
				return Record{}, fmt.Errorf("lichess: a game in %s's record can't be read: %w", user, jerr)
			}
			rec.add(me, g.Status, g.Winner, g.Players["white"].User.ID, g.Players["black"].User.ID)
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return Record{}, err
		}
	}
	rec.Games = rec.Win + rec.Draw + rec.Loss
	return rec, nil
}

// add counts one game for me (a lower-case id), who was white or black. A game me wasn't in can't be counted.
func (r *Record) add(me, status, winner, white, black string) {
	colour := ""
	switch me {
	case "":
	case strings.ToLower(white):
		colour = "white"
	case strings.ToLower(black):
		colour = "black"
	}
	switch {
	case colour == "" || notOver[status]:
	case winner == colour:
		r.Win++
	case winner != "":
		r.Loss++
	default:
		r.Draw++
	}
}
