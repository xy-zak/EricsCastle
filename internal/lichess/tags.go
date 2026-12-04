// Package lichess talks to lichess.org, anonymously. A Client checks a player (User) and streams their games
// (Games), each as JSON with its PGN inside (GET /api/games/user/{name}, Accept: application/x-ndjson). What the
// library keeps from a game's record beyond its PGN, rated or casual, how the game ended and its tournament, is
// written into the PGN as tags (EricsCastleRated, EricsCastleEnding, EricsCastleTournament) that the index reads
// for a synced game. The PGN's own Variant tag says the variant.
//
// Lichess's rules shape the client: one request at a time, a recognisable User-Agent (internal/useragent), and
// after a 429 a full minute's wait before the next request. Anonymous export streams about 20 games a second, so
// a first sync of a big account runs for minutes, and must be able to break off and resume.
package lichess

import (
	"strconv"

	"ericscastle/internal/pgn"
)

// Game is the part of a Lichess API game record these tags come from.
type Game struct {
	ID        string `json:"id"`
	Rated     bool   `json:"rated"`
	Variant   string `json:"variant"` // "standard", "chess960", "fromPosition"…
	Status    string `json:"status"`  // "mate", "resign", "outoftime"… (Ending)
	Winner    string `json:"winner"`  // "white", "black", or "" for a draw
	ArenaTour *struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"arenaTour"`
	Tournament string `json:"tournament"` // an arena's id, when there's no arenaTour
	Swiss      string `json:"swiss"`      // a Swiss tournament's id
}

// statuses are Lichess's game statuses as the library's Endings (index.Endings). created and started aren't
// endings; unknownFinish says nothing.
var statuses = map[string]string{
	"mate":                      "checkmate",
	"resign":                    "resignation",
	"outoftime":                 "time",
	"timeout":                   "abandoned", // the other player left, and the winner claimed it
	"stalemate":                 "stalemate",
	"draw":                      "draw", // agreed or claimed: Lichess doesn't say which
	"insufficientMaterialClaim": "insufficient",
	"aborted":                   "aborted",
	"noStart":                   "noStart",
	"cheat":                     "cheat",
	"variantEnd":                "variantEnd",
}

// Ending is a Lichess status as the library's ending, or "".
func Ending(status string) string { return statuses[status] }

// Tags are the library's own tags for g, to add to its PGN.
func Tags(g Game) pgn.Tags {
	tags := pgn.Tags{{Name: "EricsCastleRated", Value: strconv.FormatBool(g.Rated)}}
	if e := Ending(g.Status); e != "" {
		tags = append(tags, pgn.Tag{Name: "EricsCastleEnding", Value: e})
	}
	if t := tournament(g); t != "" {
		tags = append(tags, pgn.Tag{Name: "EricsCastleTournament", Value: t})
	}
	return tags
}

// tournament is the arena's name; failing that, a tournament's address on Lichess.
func tournament(g Game) string {
	switch {
	case g.ArenaTour != nil && g.ArenaTour.Name != "":
		return g.ArenaTour.Name
	case g.Tournament != "":
		return "https://lichess.org/tournament/" + g.Tournament
	case g.Swiss != "":
		return "https://lichess.org/swiss/" + g.Swiss
	}
	return ""
}
