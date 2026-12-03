package index

import (
	"regexp"
	"strconv"
	"strings"

	"ericscastle/internal/openings"
	"ericscastle/internal/pgn"
)

// Row is one game in the library list.
type Row struct {
	ID          string   `json:"id"`
	Date        string   `json:"date"` // "2026.12.03" ("2026.??.??" when partly known), "" when unknown
	White       string   `json:"white"`
	Black       string   `json:"black"`
	WhiteElo    int      `json:"whiteElo"` // 0 when unknown
	BlackElo    int      `json:"blackElo"`
	Result      string   `json:"result"`      // 1-0, 0-1, 1/2-1/2 or *
	Speed       string   `json:"speed"`       // one of Speeds
	TimeControl string   `json:"timeControl"` // "300+3" (seconds) or "-"
	ECO         string   `json:"eco"`
	Opening     string   `json:"opening"`
	Source      string   `json:"source"` // local, import or lichess
	Plies       int      `json:"plies"`
	Termination string   `json:"termination"`
	Event       string   `json:"event"`
	Site        string   `json:"site"`
	Analysed    bool     `json:"analysed"` // from M4
	Accuracy    *float64 `json:"accuracy"` // from M4
}

// Speeds, fastest first. This is also their sort order.
var Speeds = []string{"ultrabullet", "bullet", "blitz", "rapid", "classical", "correspondence", "untimed"}

// Sources are where games come from.
var Sources = []string{"local", "import", "lichess"}

// BuildRow makes the library row for game id from its parsed PGN (Parse or
// ParseHeaders). The opening comes from the ECO and Opening tags when the
// file has them, and is worked out from the moves otherwise.
func BuildRow(id string, g *pgn.Game) Row {
	t := g.Tags
	r := Row{
		ID:          id,
		Date:        date(t),
		White:       orUnknown(t.Get("White")),
		Black:       orUnknown(t.Get("Black")),
		WhiteElo:    elo(t.Get("WhiteElo")),
		BlackElo:    elo(t.Get("BlackElo")),
		Result:      g.Result,
		TimeControl: strings.TrimSpace(t.Get("TimeControl")),
		Source:      source(id, t.Get("EricsCastleSource")),
		Plies:       len(g.Plies),
		Termination: t.Get("Termination"),
		Event:       t.Get("Event"),
		Site:        t.Get("Site"),
	}
	if r.TimeControl == "" || r.TimeControl == "?" {
		r.TimeControl = "-"
	}
	lichess := r.Source == "lichess" || strings.Contains(r.Site, "lichess.org")
	r.Speed = Speed(r.TimeControl, lichess)

	if name := t.Get("Opening"); name != "" && name != "?" {
		r.ECO, r.Opening = t.Get("ECO"), name
	} else {
		sans := make([]string, 0, min(len(g.Plies), openings.MaxPly()))
		for _, p := range g.Plies[:min(len(g.Plies), openings.MaxPly())] {
			sans = append(sans, p.SAN)
		}
		if o, ok := openings.ForMoves(t.Get("FEN"), sans); ok {
			r.ECO, r.Opening = o.ECO, o.Name
		} else if eco := t.Get("ECO"); eco != "?" {
			r.ECO = eco
		}
	}
	return r
}

func orUnknown(s string) string {
	if s == "" {
		return "?"
	}
	return s
}

var fullyUnknownDate = regexp.MustCompile(`^[?.]*$`)

func date(t pgn.Tags) string {
	d := t.Get("Date")
	if fullyUnknownDate.MatchString(d) {
		d = t.Get("UTCDate")
	}
	if fullyUnknownDate.MatchString(d) {
		return ""
	}
	return d
}

func elo(s string) int {
	n, err := strconv.Atoi(strings.TrimSpace(s))
	if err != nil || n < 0 {
		return 0
	}
	return n
}

func source(id, tag string) string {
	switch {
	case tag == "local" || tag == "import":
		return tag
	case strings.HasPrefix(tag, "lichess"):
		return "lichess"
	case strings.HasPrefix(id, "pl-"):
		return "local"
	}
	return "import"
}

// Speed names a TimeControl tag the way Lichess does, from the estimated
// game length base + 40 × increment (in seconds): under 30 s ultrabullet,
// under 3 min bullet, under 8 min blitz, under 25 min rapid, else classical.
// "-" is correspondence for a Lichess game and untimed for anything else.
// For a multi-period control like "40/7200:3600" the first period counts.
func Speed(tc string, lichess bool) string {
	if tc == "-" || tc == "" || tc == "?" {
		if lichess && tc == "-" {
			return "correspondence"
		}
		return "untimed"
	}
	first, _, _ := strings.Cut(tc, ":")
	if _, after, ok := strings.Cut(first, "/"); ok {
		first = after // "40/7200": 40 moves in 7200 s
	}
	baseS, incS, _ := strings.Cut(first, "+")
	base, err := strconv.ParseFloat(baseS, 64)
	if err != nil || base < 0 {
		return "untimed"
	}
	inc := 0.0
	if incS != "" {
		if inc, err = strconv.ParseFloat(incS, 64); err != nil || inc < 0 {
			return "untimed"
		}
	}
	if base >= 86400 {
		return "correspondence" // a day or more per move
	}
	switch est := base + 40*inc; {
	case est < 30:
		return "ultrabullet"
	case est < 180:
		return "bullet"
	case est < 480:
		return "blitz"
	case est < 1500:
		return "rapid"
	}
	return "classical"
}
