package pgn

import (
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strings"
)

// Movetext is the mainline as SAN moves separated by single spaces, with no
// numbers, comments or variations: the same game always gives the same
// text, however it was written.
func (g *Game) Movetext() string {
	sans := make([]string, len(g.Plies))
	for i, p := range g.Plies {
		sans[i] = p.SAN
	}
	return strings.Join(sans, " ")
}

// ImportID is the id an imported game is stored under:
// "im-" + the first 12 hex digits of sha256(movetext|White|Black|Date).
// Importing the same game twice gives the same id, which is how duplicates
// are found. g must come from Parse (not ParseHeaders), so the SAN is
// normalised.
func (g *Game) ImportID() string {
	sum := sha256.Sum256([]byte(g.Movetext() + "|" + g.Tags.Get("White") + "|" + g.Tags.Get("Black") + "|" + g.Tags.Get("Date")))
	return "im-" + hex.EncodeToString(sum[:])[:12]
}

// Lichess's exports now say "https://lichess.org/game/abcdEFGH"; older ones "https://lichess.org/abcdEFGH".
var lichessSite = regexp.MustCompile(`^https?://(?:www\.)?lichess\.org/(?:game/)?([A-Za-z0-9]{8})(?:[/?#].*)?$`)

// lichessPages are Lichess addresses that look like a game id (eight
// letters) but aren't games: an analysis-board export has Site
// "https://lichess.org/analysis", and every such game would share one id.
var lichessPages = map[string]bool{
	"analysis": true, "training": true, "practice": true, "tutorial": true, "streamer": true,
	"insights": true, "calendar": true, "features": true, "download": true, "settings": true,
}

// LichessID is the Lichess game id from a Site tag like
// "https://lichess.org/abcdEFGH" or "https://lichess.org/game/abcdEFGH", or "".
func (g *Game) LichessID() string {
	if m := lichessSite.FindStringSubmatch(strings.TrimSpace(g.Tags.Get("Site"))); m != nil && !lichessPages[strings.ToLower(m[1])] {
		return m[1]
	}
	return ""
}

// Chess.com's games link to https://www.chess.com/game/live/<n> or …/game/daily/<n> (older ones: …/live/game/<n>,
// …/daily/game/<n>); live and daily games are numbered apart.
var chesscomLink = regexp.MustCompile(`^https?://(?:www\.)?chess\.com/(?:game/(live|daily)|(live|daily)/game)/(\d{1,30})(?:[/?#].*)?$`)

// ChessComID is the Chess.com game from a Link tag (or a Site tag with the address), as "live-<n>" or "daily-<n>",
// or "".
func (g *Game) ChessComID() string {
	for _, tag := range []string{"Link", "Site"} {
		if m := chesscomLink.FindStringSubmatch(strings.TrimSpace(g.Tags.Get(tag))); m != nil {
			return m[1] + m[2] + "-" + m[3]
		}
	}
	return ""
}

// ID is the id an imported game is stored under: "li-<lichess id>" for a
// Lichess game and "cc-live-<n>" or "cc-daily-<n>" for a Chess.com one, so a
// later sync finds it, else ImportID.
func (g *Game) ID() string {
	if id := g.LichessID(); id != "" {
		return "li-" + id
	}
	if id := g.ChessComID(); id != "" {
		return "cc-" + id
	}
	return g.ImportID()
}
