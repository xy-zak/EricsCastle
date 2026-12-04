// Package chesscom reads a player's games from Chess.com's public API (https://www.chess.com/news/view/published-data-api),
// and maps each game to what the library keeps, as Lichess's games are (internal/lichess).
//
// The API's limits shape how it's used:
//   - Games come a month at a time (Archives lists the months, Games fetches one): no stream, and no "games since".
//     A sync fetches the months it hasn't finished (ToFetch), always the newest again, and the ids dedupe.
//   - Answers are cached on Chess.com's side: it says its data refreshes "at most once every 24 hours", so a game
//     just played can show up a day late (the current month's archive was seconds old when tried); a later sync
//     finds it.
//   - Requests in parallel can be refused with 429, so a Client makes one at a time, and waits and tries again on a
//     429.
//   - A recognisable User-Agent (internal/useragent): the app, its version and its repository's address, plus the
//     contact email typed in Settings, if any, as Chess.com says it tries to reach an app's owner before blocking
//     it. Nothing else about the person (no username in a header) leaves the app.
//   - The PGN has clocks ([%clk]) but no engine evals.
package chesscom

import (
	"regexp"
	"strconv"
	"strings"
	"time"

	"ericscastle/internal/pgn"
)

// Game is one game of a monthly archive (GET /pub/player/{user}/games/{yyyy}/{mm}), as much of it as the library
// uses. Its PGN carries the players, ratings, date, time control, ECO, clocks and the Link.
type Game struct {
	URL          string  `json:"url"` // https://www.chess.com/game/live/123 or …/game/daily/123
	PGN          string  `json:"pgn"`
	TimeControl  string  `json:"time_control"` // "180+2", or "1/86400" for daily: a day a move
	TimeClass    string  `json:"time_class"`   // bullet, blitz, rapid, daily
	Rules        string  `json:"rules"`        // chess, chess960, kingofthehill, threecheck, crazyhouse, bughouse
	Rated        bool    `json:"rated"`
	InitialSetup string  `json:"initial_setup"` // the start position's FEN
	EndTime      int64   `json:"end_time"`      // Unix seconds
	White        Player  `json:"white"`
	Black        Player  `json:"black"`
	Tournament   string  `json:"tournament"` // the tournament's API address, https://api.chess.com/pub/tournament/<slug>
	Match        string  `json:"match"`      // a team match's API address, https://api.chess.com/pub/match/<id>
	Accuracies   *Scores `json:"accuracies"` // Chess.com's own accuracy, for a game someone had it review
}

// Player is one side of a Game.
type Player struct {
	Username string `json:"username"`
	Rating   int    `json:"rating"`
	Result   string `json:"result"` // win, or how this side didn't win (results)
}

// Scores are a game's accuracies, 0–100.
type Scores struct {
	White float64 `json:"white"`
	Black float64 `json:"black"`
}

// results are Chess.com's result codes for the side that didn't win, as the library's endings (index.Endings).
// "win" is the other side's; "lose" says nothing more.
var results = map[string]string{
	"checkmated":          "checkmate",
	"resigned":            "resignation",
	"timeout":             "time",
	"abandoned":           "abandoned",
	"agreed":              "agreement",
	"repetition":          "repetition",
	"stalemate":           "stalemate",
	"insufficient":        "insufficient",
	"50move":              "fifty",
	"timevsinsufficient":  "timeVsInsufficient", // a flag, but the other side can't mate: a draw
	"kingofthehill":       "variantEnd",
	"threecheck":          "variantEnd",
	"bughousepartnerlose": "variantEnd",
}

// Ending is how g ended, as the library says it, or "".
func Ending(g Game) string {
	code := g.White.Result
	if code == "win" {
		code = g.Black.Result
	}
	return results[code]
}

// variants are Chess.com's rules as the PGN's Variant tag names them (Lichess's names).
var variants = map[string]string{
	"chess960": "Chess960", "kingofthehill": "King of the Hill", "threecheck": "Three-check",
	"crazyhouse": "Crazyhouse", "bughouse": "Bughouse",
}

// Variant is g's variant for the Variant tag: Standard, From Position (chess from another start), Chess960…
func Variant(g Game) string {
	if v, ok := variants[g.Rules]; ok {
		return v
	}
	if g.InitialSetup != "" && g.InitialSetup != pgn.StartFEN {
		return "From Position"
	}
	return "Standard"
}

var (
	tournamentURL = regexp.MustCompile(`/pub/tournament/([A-Za-z0-9_-]+)$`)
	matchURL      = regexp.MustCompile(`/pub/match/(\d+)$`)
	slugNumber    = regexp.MustCompile(`-\d+$`)
)

// Event is g's tournament or team match in words, without asking Chess.com: a tournament's name from its address
// ("titled-tuesday-blitz-december-01-2026-31245474" → "Titled Tuesday Blitz December 01 2026"), a match's page
// (its name needs a request: Client.EventName). "" for a game in neither.
func Event(g Game) string {
	if m := tournamentURL.FindStringSubmatch(g.Tournament); m != nil {
		words := strings.Fields(strings.ReplaceAll(slugNumber.ReplaceAllString(m[1], ""), "-", " "))
		for i, w := range words {
			words[i] = strings.ToUpper(w[:1]) + w[1:]
		}
		return strings.Join(words, " ")
	}
	if m := matchURL.FindStringSubmatch(g.Match); m != nil {
		return "https://www.chess.com/club/matches/" + m[1]
	}
	return ""
}

// Tags are the library's own tags for g, to add to its PGN: rated, the variant, the ending and the tournament.
// event is the tournament's or match's name if it's been asked for (Client.EventName), else "" for Event's.
func Tags(g Game, event string) pgn.Tags {
	tags := pgn.Tags{{Name: "Variant", Value: Variant(g)}, {Name: "EricsCastleRated", Value: strconv.FormatBool(g.Rated)}}
	if e := Ending(g); e != "" {
		tags = append(tags, pgn.Tag{Name: "EricsCastleEnding", Value: e})
	}
	if event == "" {
		event = Event(g)
	}
	if event != "" {
		tags = append(tags, pgn.Tag{Name: "EricsCastleTournament", Value: event})
	}
	return tags
}

// PGN is g's PGN as the library saves a game synced for user: with Tags and [EricsCastleSource "chesscom:<user>"].
func PGN(g Game, user, event string) string {
	tags := append(Tags(g, event), pgn.Tag{Name: "EricsCastleSource", Value: "chesscom:" + strings.ToLower(user)})
	return pgn.WithTags(strings.TrimSpace(g.PGN), tags) + "\n"
}

// gameURL is a game's address, read as pgn's Game.ChessComID reads the PGN's Link: …/game/live/<n> or
// …/game/daily/<n> (older: …/live/game/<n>).
var gameURL = regexp.MustCompile(`^https?://(?:www\.)?chess\.com/(?:game/(live|daily)|(live|daily)/game)/(\d{1,30})(?:[/?#].*)?$`)

// ID is the library id of g from its URL: "cc-live-<n>" or "cc-daily-<n>", or "" (matches pgn.Game.ID()).
func ID(g Game) string {
	if m := gameURL.FindStringSubmatch(strings.TrimSpace(g.URL)); m != nil {
		return "cc-" + m[1] + m[2] + "-" + m[3]
	}
	return ""
}

// Month is one month of a player's games.
type Month struct{ Year, Month int }

func (m Month) before(o Month) bool { return m.Year < o.Year || m.Year == o.Year && m.Month < o.Month }

// ToFetch is which of a player's months (Archives) a sync fetches when it last finished synced (the zero Month: it
// never has): that month again, as it may have had games since, and every month after it.
func ToFetch(months []Month, synced Month) []Month {
	var out []Month
	for _, m := range months {
		if !m.before(synced) {
			out = append(out, m)
		}
	}
	return out
}

// MonthOf is the month a time falls in, in UTC (Chess.com's archives are by the month a game ended).
func MonthOf(t time.Time) Month {
	t = t.UTC()
	return Month{t.Year(), int(t.Month())}
}
