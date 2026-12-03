// Package lichess talks to lichess.org. So far it holds what the library keeps from a game's API record beyond its
// PGN: rated or casual, how the game ended and its tournament, written as tags (EricsCastleRated,
// EricsCastleEnding, EricsCastleTournament) that the index reads for a synced game. The sync (M5) asks for each
// game as JSON (GET /api/games/user/{name} or /game/export/{id} with Accept: application/x-ndjson) and writes the
// PGN Lichess gives with these tags added. The PGN's own Variant tag says the variant.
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
