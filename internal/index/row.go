package index

import (
	"regexp"
	"slices"
	"strconv"
	"strings"

	"ericscastle/internal/analysis"
	"ericscastle/internal/openings"
	"ericscastle/internal/pgn"
)

// Row is one game in the library list.
type Row struct {
	ID          string `json:"id"`
	Date        string `json:"date"` // "2026.12.03" ("2026.??.??" when partly known), "" when unknown
	White       string `json:"white"`
	Black       string `json:"black"`
	WhiteElo    int    `json:"whiteElo"` // 0 when unknown
	BlackElo    int    `json:"blackElo"`
	WhiteBot    bool   `json:"whiteBot"` // an engine plays this side (its name is the engine's, without version or strength)
	BlackBot    bool   `json:"blackBot"`
	WhiteLevel  int    `json:"whiteLevel,omitempty"` // a bot's level when it has one instead of an Elo (Lichess AI level 1–8)
	BlackLevel  int    `json:"blackLevel,omitempty"`
	Result      string `json:"result"`         // 1-0, 0-1, 1/2-1/2 or *
	Speed       string `json:"speed"`          // one of Speeds
	TimeControl string `json:"timeControl"`    // "300+3" (seconds) or "-"
	Base        int    `json:"base,omitempty"` // the clock's start and increment in seconds, when TimeControl is one (ClockOf); 0 otherwise
	Inc         int    `json:"inc,omitempty"`
	ECO         string `json:"eco"`
	Opening     string `json:"opening"`
	Source      string `json:"source"` // local, import, lichess or chesscom
	Plies       int    `json:"plies"`
	Termination string `json:"termination"`
	// Played here or synced from Lichess or Chess.com (blank for a PGN import, whose file can't be trusted to say):
	Rated      *bool  `json:"rated"`      // rated or casual; synced games only (null otherwise)
	Variant    string `json:"variant"`    // one of Variants, or Lichess's own word for one it adds later
	Ending     string `json:"ending"`     // how the game ended: one of Endings
	Tournament string `json:"tournament"` // its tournament's (or team match's) name or address; "Eric's Castle" for a game played here
	Event      string `json:"event"`
	Site       string `json:"site"`
	// From the game's analysis (analysis/<id>.json), when it has one that isn't stale; null otherwise.
	Analysed bool                     `json:"analysed"`
	Accuracy *analysis.Sides[float64] `json:"accuracy"` // each side's game accuracy
	Perf     *analysis.Sides[int]     `json:"perf"`     // each side's performance estimate (null under 10 moves)
	Counts   *Counts                  `json:"counts"`   // each side's notable labels
	Mine     bool                     `json:"mine"`     // played here, or one of your names (the settings) plays in it: set by Query, not kept
	// You is which side you play in one of your games, by the one rule for it (matcher.mySide): "white", "black",
	// "both" (a game for two here, neither name yours) or "" (not your game). Set with Mine, not kept.
	You string `json:"you,omitempty"`
	// Account is the Lichess or Chess.com account the game was synced (or found by a search) for, as its
	// EricsCastleSource tag says it, lower case: "lichess:z_sl", "chesscom:erik"; "" for any other game.
	Account string `json:"account,omitempty"`
	// Synced: Account is a player in Live sync now (library.json), so the game can't be deleted; Favourite: marked
	// so in library.json. Both set from the library's metadata as rows are given out (Index.LoadMeta), not kept.
	Synced    bool `json:"synced"`
	Favourite bool `json:"favourite"`
	// Unanalysable: the game can't be analysed as its file is now: a variant other than standard chess, or moves
	// (or a start) the full PGN reader refuses, found when the queue tried (Index.MarkUnanalysable). Such a game
	// counts as neither analysed nor not analysed (the analysed filter and facet leave it out), and auto-analyse
	// and Analyse all selected skip it, until its file changes.
	Unanalysable bool `json:"unanalysable"`
}

// Counts are a game's notable labels per side, for the library's dots and filters.
type Counts struct {
	White Notable `json:"white"`
	Black Notable `json:"black"`
}

// Notable is how many moves of one side got each notable label (and book).
type Notable struct {
	Brilliant  int `json:"brilliant"`
	Great      int `json:"great"`
	Miss       int `json:"miss"`
	Inaccuracy int `json:"inaccuracy"`
	Mistake    int `json:"mistake"`
	Blunder    int `json:"blunder"`
	Book       int `json:"book"`
}

// Get is the count for a label.
func (n Notable) Get(label string) int {
	switch label {
	case analysis.Brilliant:
		return n.Brilliant
	case analysis.Great:
		return n.Great
	case analysis.Miss:
		return n.Miss
	case analysis.Inaccuracy:
		return n.Inaccuracy
	case analysis.Mistake:
		return n.Mistake
	case analysis.Blunder:
		return n.Blunder
	case analysis.Book:
		return n.Book
	}
	return 0
}

func notable(c analysis.Counts) Notable {
	return Notable{Brilliant: c.Brilliant, Great: c.Great, Miss: c.Miss, Inaccuracy: c.Inaccuracy, Mistake: c.Mistake,
		Blunder: c.Blunder, Book: c.Book}
}

// WithAnalysis fills r's analysis fields from a (nil: not analysed).
func (r *Row) WithAnalysis(a *analysis.Analysis) {
	if a == nil {
		r.Analysed, r.Accuracy, r.Perf, r.Counts = false, nil, nil, nil
		return
	}
	acc, perf := a.Accuracy, a.Perf
	r.Analysed, r.Accuracy, r.Perf = true, &acc, &perf
	r.Counts = &Counts{White: notable(a.Counts.White), Black: notable(a.Counts.Black)}
}

// Analysable reports whether games of variant (a Row.Variant) can be analysed: standard chess, from the start or
// from another position ("" is a PGN that doesn't say, which pgn reads as standard chess).
func Analysable(variant string) bool {
	return variant == "" || variant == "standard" || variant == "fromPosition"
}

// Speeds, fastest first. This is also their sort order.
var Speeds = []string{"ultrabullet", "bullet", "blitz", "rapid", "classical", "correspondence", "untimed"}

// Variants are the ones Lichess has, by its API's names (the PGN's Variant tag: "From Position" is fromPosition).
// The library reads only standard chess so far (pgn refuses the rest), so a game's is standard or fromPosition.
var Variants = []string{"standard", "chess960", "fromPosition", "crazyhouse", "kingOfTheHill", "threeCheck", "antichess", "atomic", "horde", "racingKings"}

// Endings are how a game can end. The first eight are the ones a game played here can have (store.Terminations);
// the rest come from Lichess and Chess.com: a draw they don't say more about (agreed, or claimed), a player who left
// (abandoned), a game aborted or never started, a cheat detected, a variant's own win (variantEnd), and a flag
// against a side that couldn't have mated (timeVsInsufficient: a draw).
var Endings = []string{"checkmate", "resignation", "time", "stalemate", "repetition", "insufficient", "fifty", "agreement",
	"draw", "abandoned", "aborted", "noStart", "cheat", "variantEnd", "timeVsInsufficient"}

// AppName is the tournament a game played here is in.
const AppName = "Eric's Castle"

// Sources are where games come from.
var Sources = []string{"local", "import", "lichess", "chesscom"}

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
	if r.Source == "lichess" || r.Source == "chesscom" {
		if a := strings.ToLower(strings.TrimSpace(t.Get("EricsCastleSource"))); strings.HasPrefix(a, r.Source+":") {
			r.Account = a
		}
	}
	r.bots(t)
	r.details(t, g)
	r.Unanalysable = !Analysable(r.Variant)
	if r.TimeControl == "" || r.TimeControl == "?" {
		r.TimeControl = "-"
	}
	lichess := r.Source == "lichess" || strings.Contains(r.Site, "lichess.org")
	r.Speed = Speed(r.TimeControl, lichess)
	if base, inc, ok := ClockOf(r.TimeControl); ok {
		r.Base, r.Inc = base, inc
	}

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

// details fills in rated, variant, ending and tournament, from the tags the app writes: for a game played here
// (Variant, EricsCastleEnding) and for one synced from Lichess or Chess.com (those and EricsCastleRated,
// EricsCastleTournament, from their APIs: internal/lichess, internal/chesscom). An imported PGN leaves them blank.
func (r *Row) details(t pgn.Tags, g *pgn.Game) {
	if r.Source != "local" && r.Source != "lichess" && r.Source != "chesscom" {
		return
	}
	r.Variant = variantKey(t.Get("Variant"))
	if e := t.Get("EricsCastleEnding"); slices.Contains(Endings, e) {
		r.Ending = e
	}
	if r.Source != "local" {
		if v := t.Get("EricsCastleRated"); v == "true" || v == "false" {
			rated := v == "true"
			r.Rated = &rated
		}
		r.Tournament = t.Get("EricsCastleTournament")
		return
	}
	// played here: games saved before these tags have the variant from their start, and a mate or a flag from the
	// moves and the Termination tag
	r.Tournament = AppName
	if r.Variant == "" {
		r.Variant = "standard"
		if fen := t.Get("FEN"); fen != "" && fen != pgn.StartFEN {
			r.Variant = "fromPosition"
		}
	}
	if r.Ending == "" {
		switch {
		case len(g.Plies) > 0 && strings.HasSuffix(g.Plies[len(g.Plies)-1].SAN, "#"):
			r.Ending = "checkmate"
		case t.Get("Termination") == "Time forfeit":
			r.Ending = "time"
		}
	}
}

// variantKey is a Variant tag's variant as Variants names it: "From Position" → fromPosition, "Three-check" →
// threeCheck; "" when there's none.
func variantKey(tag string) string {
	tag = strings.TrimSpace(tag)
	if tag == "" || tag == "?" {
		return ""
	}
	words := strings.FieldsFunc(strings.ToLower(tag), func(c rune) bool { return c == ' ' || c == '-' || c == '_' })
	for i := 1; i < len(words); i++ {
		words[i] = strings.ToUpper(words[i][:1]) + words[i][1:]
	}
	k := strings.Join(words, "")
	for _, v := range Variants {
		if strings.EqualFold(v, k) {
			return v
		}
	}
	return k
}

// bots finds the engines among the players, and lists each under one name: "Stockfish (1800)", "Stockfish 19" and
// "Stockfish level 5" are all Stockfish, with the strength in the rating (the Elo, or the level). An engine is
//   - the side the Bot tag names, in a game against the bot played here ([Bot "Stockfish 19, Elo 1800"], with
//     that side's Elo tag);
//   - a Lichess BOT account ([WhiteTitle "BOT"]), which keeps its own name;
//   - Lichess's computer ("lichess AI level 8");
//   - any player named Stockfish…
func (r *Row) bots(t pgn.Tags) {
	type side struct {
		name       *string
		bot        *bool
		elo, level *int
		title      string
	}
	sides := [2]side{
		{&r.White, &r.WhiteBot, &r.WhiteElo, &r.WhiteLevel, t.Get("WhiteTitle")},
		{&r.Black, &r.BlackBot, &r.BlackElo, &r.BlackLevel, t.Get("BlackTitle")},
	}
	if tag := t.Get("Bot"); tag != "" {
		engine, _, _ := strings.Cut(tag, ",")
		engine = versionRe.ReplaceAllString(strings.TrimSpace(engine), "")
		if engine == "" {
			engine = "Stockfish"
		}
		// the bot's side has the Elo tag, and the person's none; failing that, the side named after the engine
		i := -1
		switch {
		case r.WhiteElo > 0 && r.BlackElo == 0:
			i = 0
		case r.BlackElo > 0 && r.WhiteElo == 0:
			i = 1
		case hasPrefixFold(r.White, engine) && !hasPrefixFold(r.Black, engine):
			i = 0
		case hasPrefixFold(r.Black, engine):
			i = 1
		}
		if i >= 0 {
			*sides[i].name, *sides[i].bot = engine, true
			if *sides[i].elo == 0 {
				*sides[i].elo = eloIn(*sides[i].name)
			}
		}
	}
	for _, s := range sides {
		if *s.bot {
			continue
		}
		switch {
		case strings.EqualFold(s.title, "BOT"):
			*s.bot = true
		case lichessAI.MatchString(*s.name):
			*s.level, _ = strconv.Atoi(lichessAI.FindStringSubmatch(*s.name)[1])
			*s.name, *s.bot = "Lichess AI", true
		case stockfishRe.MatchString(*s.name):
			if *s.elo == 0 {
				*s.elo = eloIn(*s.name)
			}
			if m := levelRe.FindStringSubmatch(*s.name); m != nil && *s.elo == 0 {
				*s.level, _ = strconv.Atoi(m[1])
			}
			*s.name, *s.bot = "Stockfish", true
		}
	}
}

var (
	versionRe   = regexp.MustCompile(`\s+v?\d[\w.]*$`)               // "Stockfish 19" → "Stockfish"
	lichessAI   = regexp.MustCompile(`(?i)^lichess ai level (\d+)$`) // Lichess's computer
	stockfishRe = regexp.MustCompile(`(?i)^stockfish\b`)
	eloRe       = regexp.MustCompile(`\((\d{3,4})\)|\belo\s*(\d{3,4})\b`) // "Stockfish (1800)", "Stockfish Elo 1800"
	levelRe     = regexp.MustCompile(`(?i)\b(?:level|lvl|lv)\s*(\d{1,2})\b`)
)

// eloIn is the Elo a bot's name gives, "Stockfish (1800)" → 1800, or 0.
func eloIn(name string) int {
	m := eloRe.FindStringSubmatch(strings.ToLower(name))
	if m == nil {
		return 0
	}
	return elo(m[1] + m[2])
}

func hasPrefixFold(s, prefix string) bool {
	return len(s) >= len(prefix) && strings.EqualFold(s[:len(prefix)], prefix)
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
	case strings.HasPrefix(tag, "chesscom"):
		return "chesscom"
	case strings.HasPrefix(id, "pl-"):
		return "local"
	}
	return "import"
}

// ClockOf reads a TimeControl tag as a clock that runs down: its start and increment in seconds, for one sudden-death
// period of under a day ("300+3", or Chess.com's "600" with no increment). ok is false for anything else: "-", a
// period of so many moves ("40/7200:3600"), a daily game ("1/86400"). Every clock fact, and the browser (through
// Row.Base and Row.Inc), reads the tag through ClockOf, so they agree on which games have a clock.
func ClockOf(tc string) (base, inc int, ok bool) {
	b, i, hasInc := strings.Cut(strings.TrimSpace(tc), "+")
	base, err := strconv.Atoi(b)
	if err != nil || base <= 0 || base >= 86400 {
		return 0, 0, false
	}
	if hasInc {
		if inc, err = strconv.Atoi(i); err != nil || inc < 0 {
			return 0, 0, false
		}
	}
	return base, inc, true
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
