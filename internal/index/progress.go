package index

import (
	"cmp"
	"net/url"
	"slices"
	"strings"
	"time"

	"ericscastle/internal/analysis"
	"ericscastle/internal/msg"
)

// The Progress tab: one player's games, counted every way it shows them, in one answer. The player is you (your
// names, and games played here), one account in Live sync, or only the games played here. Everything is worked out
// from the index's rows and their Facts (facts.go), without opening a game file, except the few positions the
// galleries draw (progressBoards).

// ProgressQuery is whose games Progress counts, and which of them.
type ProgressQuery struct {
	Account string // "" (you: your names, and games played here), "local" (only those), or "lichess:z_sl"
	Speed   string
	Rated   string // "", yes or no (a game that doesn't say counts as casual)
	Colour  string // "", white or black: the side the player had
	From    string // YYYY-MM-DD, inclusive
	To      string
	Names   []string       // your names, from the settings (the server fills it in)
	Loc     *time.Location // the browser's time zone, for days and hours (UTC when nil)
	Now     time.Time      // today, for "90 days ago" (the server's clock when zero)
}

var (
	errRated   = msg.New("server.index.rated", "rated must be yes or no")
	errAccount = msg.New("server.index.account", "account must be local, or a site and a name such as lichess:name")
)

// ParseProgressQuery reads a ProgressQuery from URL parameters; tz is an IANA zone name (Europe/Amsterdam), and one
// the server doesn't know is UTC. Its errors are sentences (msg) for the server to say.
func ParseProgressQuery(v url.Values) (ProgressQuery, error) {
	q := ProgressQuery{
		Account: strings.ToLower(strings.TrimSpace(v.Get("account"))),
		Speed:   v.Get("speed"),
		Rated:   v.Get("rated"),
		Colour:  v.Get("colour"),
		From:    v.Get("from"),
		To:      v.Get("to"),
		Loc:     time.UTC,
	}
	if tz := v.Get("tz"); tz != "" {
		if loc, err := time.LoadLocation(tz); err == nil {
			q.Loc = loc
		}
	}
	site, name, _ := strings.Cut(q.Account, ":")
	switch {
	case q.Account != "" && q.Account != "local" && (site != "lichess" && site != "chesscom" || strings.TrimSpace(name) == ""):
		return q, errAccount.With()
	case q.Speed != "" && !slices.Contains(Speeds, q.Speed):
		return q, errSpeed.With("list", strings.Join(Speeds, ", "))
	case q.Rated != "" && q.Rated != "yes" && q.Rated != "no":
		return q, errRated.With()
	case q.Colour != "" && q.Colour != "white" && q.Colour != "black":
		return q, errColour.With()
	case q.From != "" && !isoDate.MatchString(q.From), q.To != "" && !isoDate.MatchString(q.To):
		return q, errDate.With()
	}
	return q, nil
}

// ── the answer ──

// Progress is everything the Progress tab shows. Days are whole days since 1970-01-01 in the asked time zone
// (-1: unknown); a score is points (a win 1, a draw ½).
type Progress struct {
	Accounts []AccountChoice `json:"accounts"` // whose games the tab can show, with how many games each
	Today    int             `json:"today"`
	Games    int             `json:"games"`
	Wins     int             `json:"wins"`
	Draws    int             `json:"draws"`
	Losses   int             `json:"losses"`
	First    int             `json:"first"` // the first and last day with a game
	Last     int             `json:"last"`
	Coverage Coverage        `json:"coverage"`
	Streaks  Streaks         `json:"streaks"`

	Ratings    []Series    `json:"ratings"`
	Days       [][5]int    `json:"days"`  // [day, games, wins, draws, losses], oldest first
	Punch      [][]Tally   `json:"punch"` // [weekday, Monday first][hour]
	Sessions   Sessions    `json:"sessions"`
	Openings   Openings    `json:"openings"`
	Expect     []DiffBin   `json:"expect"`
	Scatter    Scatter     `json:"scatter"`
	Rivals     Rivals      `json:"rivals"`
	Upsets     Upsets      `json:"upsets"`
	Flow       Flow        `json:"flow"`
	Autopsy    Autopsy     `json:"autopsy"`
	Endings    EndingTally `json:"endings"`
	Lengths    [][3]int    `json:"lengths"` // per 10 moves (1–10, 11–20 … 101 on): [wins, draws, losses]
	Accuracy   []AccMonth  `json:"accuracy"`
	Heat       Heat        `json:"heat"`
	Labels     LabelSplit  `json:"labels"`
	Clock      Clock       `json:"clock"`
	Style      StyleSplit  `json:"style"`
	Habits     Habits      `json:"habits"`
	Brilliant  []BoardRef  `json:"brilliant"` // the newest Brilliant moves, with the position after each
	Mates      []BoardRef  `json:"mates"`     // the newest mates given, with the final position
	Milestones []Milestone `json:"milestones"`
	Bots       []BotTally  `json:"bots"`
}

// AccountChoice is one of the players the tab can show: "" (you), "local", or an account.
type AccountChoice struct {
	Key    string `json:"key"`
	Site   string `json:"site,omitempty"`
	Name   string `json:"name,omitempty"` // as the games spell it
	Games  int    `json:"games"`
	Synced bool   `json:"synced,omitempty"` // in Live sync now
	Mine   bool   `json:"mine,omitempty"`   // one of your names
}

// Coverage says how many of the games each kind of number rests on.
type Coverage struct {
	Analysed   int `json:"analysed"`   // a fresh analysis of our own: the accuracy, the labels
	Evals      int `json:"evals"`      // win % from ours or Lichess's evaluations: the flow, conversion, saves
	Lichess    int `json:"lichess"`    // of those, Lichess's
	Clocks     int `json:"clocks"`     // timed, with every clock
	Unanalysed int `json:"unanalysed"` // could be analysed, and isn't
}

// Tally is some games and the points scored in them.
type Tally struct {
	G int     `json:"g"`
	S float64 `json:"s"`
}

func (t *Tally) add(g *pgame) { t.G++; t.S += g.score() }

// Streaks: the run going on now, and the longest of wins and of games without a loss.
type Streaks struct {
	Current     Run `json:"current"` // kind "win", "draw" or "loss"
	Win         Run `json:"win"`
	Unbeaten    Run `json:"unbeaten"`
	LossLongest Run `json:"loss"`
}

// Run is some games in a row, from one day to another.
type Run struct {
	Kind string `json:"kind,omitempty"`
	N    int    `json:"n"`
	From int    `json:"from"`
	To   int    `json:"to"`
}

// Series is one rating: one site, one speed. Ratings on different sites, or at different speeds, are never mixed.
type Series struct {
	Key     string   `json:"key"` // "lichess:blitz"
	Site    string   `json:"site"`
	Speed   string   `json:"speed"`
	Games   int      `json:"games"`
	Points  [][2]int `json:"points"` // [day, rating after the day's last game], oldest first
	Current int      `json:"current"`
	Ago90   *int     `json:"ago90"` // the rating 90 days before today (nil: none that far back, or none since)
	Peak    RatingAt `json:"peak"`
	Drop    *Drop    `json:"drop"` // the deepest fall from a peak
	Eras    []Era    `json:"eras"`
}

// RatingAt is a rating on a day.
type RatingAt struct {
	Rating int `json:"rating"`
	Day    int `json:"day"`
}

// Drop is a fall from a peak to a low, and the day the peak was reached again (-1: not yet).
type Drop struct {
	From      RatingAt `json:"from"`
	To        RatingAt `json:"to"`
	Recovered int      `json:"recovered"`
}

// Era is a stretch of a rating's line: a climb, a plateau or a slump, found by eras().
type Era struct {
	Kind    string  `json:"kind"` // climb, plateau or slump
	From    int     `json:"from"`
	To      int     `json:"to"`
	Start   int     `json:"start"` // the rating at its start and end
	End     int     `json:"end"`
	Games   int     `json:"games"`
	Score   float64 `json:"score"`
	Opening string  `json:"opening"` // its most played opening family
	Speedup float64 `json:"perWeek"` // games a week
}

// Sessions: games played one after another (a gap of over half an hour after a game ends a session).
type Sessions struct {
	Count   int              `json:"count"`
	Fatigue []Tally          `json:"fatigue"` // the score by the game's place in its session: 1st, 2nd … (the last is "and on")
	After   map[string]Tally `json:"after"`   // the score just after a win, a draw, a loss, two losses or more, and first
}

// Openings: the moves you play as a tree for each side, which openings you play over time, and how each does.
type Openings struct {
	White  *Node        `json:"white"`
	Black  *Node        `json:"black"`
	Months []int        `json:"months"` // the months of the stream, as year×12 + month−1
	Stream []Family     `json:"stream"` // the most played families, then "" (every other one)
	Table  []OpeningRow `json:"table"`
	Exits  []int        `json:"exits"` // ours: games leaving the book on move 1, 2 … (the last is "and later")
}

// Node is a move in the openings' tree, with the games through it and the points scored.
type Node struct {
	SAN  string  `json:"san,omitempty"`
	G    int     `json:"g"`
	S    float64 `json:"s"`
	Kids []*Node `json:"kids,omitempty"`
}

// Family is an opening family's games in each month of the stream.
type Family struct {
	Name   string `json:"name"`
	Counts []int  `json:"counts"`
}

// OpeningRow is one opening family's record.
type OpeningRow struct {
	Name   string   `json:"name"`
	ECO    string   `json:"eco"`
	Colour string   `json:"colour"` // the side you had in most of its games
	G      int      `json:"g"`
	W      int      `json:"w"`
	D      int      `json:"d"`
	L      int      `json:"l"`
	Acc    *float64 `json:"acc"` // your mean accuracy (ours)
	AccN   int      `json:"accN"`
	Out    *float64 `json:"out"` // your mean win % as the book was left (ours)
	OutN   int      `json:"outN"`
}

// DiffBin is the games against opponents rated about D more than you (D a multiple of 50, ±400 at most).
type DiffBin struct {
	D int     `json:"d"`
	G int     `json:"g"`
	S float64 `json:"s"`
}

// Scatter is every game with both ratings: its day, the opponent's rating and your result (1, 0, −1).
type Scatter struct {
	Day []int `json:"day"`
	Opp []int `json:"opp"`
	Res []int `json:"res"`
}

// Rivals are the opponents you've played most, and the ones you do worst and best against (five games at least).
type Rivals struct {
	Top       []Rival `json:"top"`
	Nemesis   *Rival  `json:"nemesis"`
	Favourite *Rival  `json:"favourite"`
}

// Rival is one opponent's record against you; Last is your last results against them, oldest first ("wdl…").
type Rival struct {
	Name string `json:"name"`
	G    int    `json:"g"`
	W    int    `json:"w"`
	D    int    `json:"d"`
	L    int    `json:"l"`
	Last string `json:"last"`
	Day  int    `json:"day"` // the last game's
}

// Upsets: the wins against the strongest opponents for your rating, and the losses to the weakest.
type Upsets struct {
	Best  []GameRef `json:"best"`
	Worst []GameRef `json:"worst"`
}

// GameRef is one game, enough to name it and open it.
type GameRef struct {
	ID     string `json:"id"`
	Day    int    `json:"day"`
	Opp    string `json:"opp"`
	OppElo int    `json:"oppElo"`
	Elo    int    `json:"elo"`
	Res    int    `json:"res"`
	Colour string `json:"colour"`
	Speed  string `json:"speed"`
}

// Flow: games by how they stood after move 20 (winning, level, losing, by your win %) and how they ended; and how
// often a winning game was won, and a lost one saved.
type Flow struct {
	N         int               `json:"n"`
	At20      map[string][3]int `json:"at20"`      // winning / level / losing → [won, drawn, lost]
	Chances   int               `json:"chances"`   // games where your win % reached 80
	Converted int               `json:"converted"` // …and you won
	Trouble   int               `json:"trouble"`   // games where it fell to 20
	Saved     int               `json:"saved"`     // …and you didn't lose
}

// Autopsy is what decided each game you lost, among those with win % (so the shares are of like with like): the
// clock, resigning in a playable position, your costliest move's phase, or no single move (ground down); Unknown
// are the losses with no win % to tell.
type Autopsy struct {
	Time       int `json:"time"`
	Resigned   int `json:"resigned"`
	Opening    int `json:"opening"`
	Middlegame int `json:"middlegame"`
	Endgame    int `json:"endgame"`
	Ground     int `json:"ground"`
	Unknown    int `json:"unknown"`
}

// EndingTally: how your wins, draws and losses ended (checkmate, resignation, time…).
type EndingTally struct {
	Won   map[string]int `json:"won"`
	Drawn map[string]int `json:"drawn"`
	Lost  map[string]int `json:"lost"`
}

// AccMonth is your accuracy in one month: the quartiles of the game accuracy and of each phase's.
type AccMonth struct {
	Month  int                   `json:"month"` // year×12 + month−1
	N      int                   `json:"n"`
	Q      [3]float64            `json:"q"` // 25th, 50th and 75th percentiles
	Phases map[string]PhaseMonth `json:"phases"`
}

// PhaseMonth is one phase's quartiles in a month, over the games that reached it.
type PhaseMonth struct {
	N int        `json:"n"`
	Q [3]float64 `json:"q"`
}

// Heat: your moves and errors in each 10-move stretch of a game (MoveBins), period by period (months, quarters
// or years, whichever keeps the rows few).
type Heat struct {
	Unit string    `json:"unit"` // month, quarter or year
	Rows []HeatRow `json:"rows"`
}

// HeatRow is one period of the Heat. Period is year×12 + month−1, year×4 + quarter−1, or the year.
type HeatRow struct {
	Period int   `json:"period"`
	Games  int   `json:"games"`
	Moves  []int `json:"moves"`
	Errs   []int `json:"errs"`
}

// LabelSplit is your labels in the older and the newer half of the analysed games.
type LabelSplit struct {
	Then LabelTally `json:"then"`
	Now  LabelTally `json:"now"`
}

// LabelTally is moves, games and each notable label (and book) in some games.
type LabelTally struct {
	Games  int            `json:"games"`
	Moves  int            `json:"moves"`
	From   int            `json:"from"`
	To     int            `json:"to"`
	Counts map[string]int `json:"counts"`
}

// Clock: where your time goes (the share of the start used in each Stretch, you and your opponents, on average),
// your errors by the time you had left (ClockBins), and how often you're short of time.
type Clock struct {
	N        int       `json:"n"` // timed games with every clock
	Spent    []float64 `json:"spent"`
	OppSpent []float64 `json:"oppSpent"`
	Moves    []int     `json:"moves"` // ours, with clocks: your moves and errors per ClockBin
	Errs     []int     `json:"errs"`
	OppMoves []int     `json:"oppMoves"`
	OppErrs  []int     `json:"oppErrs"`
	Short    int       `json:"short"`    // games your clock went under a tenth of the start
	Flagged  int       `json:"flagged"`  // lost on time
	FlagWin  int       `json:"flagWin"`  // …from a position you were winning (win % 60 or more)
	FlagN    int       `json:"flagN"`    // games lost on time with win % to tell
	Flagging int       `json:"flagging"` // won on time
}

// StyleSplit is the style radar's axes for the older and the newer half of the games.
type StyleSplit struct {
	Then Style `json:"then"`
	Now  Style `json:"now"`
}

// Style is one half's axes, each 0–100 (nil: not enough to tell), with the games each rests on.
type Style struct {
	From  int                 `json:"from"`
	To    int                 `json:"to"`
	Games int                 `json:"games"`
	Axes  map[string]*float64 `json:"axes"`
	N     map[string]int      `json:"n"`
}

// Habits: when and which way you castle, and the pieces that give your mates (and the ones that mate you).
type Habits struct {
	Short   int            `json:"short"`
	Long    int            `json:"long"`
	Never   int            `json:"never"`  // games of 20 moves or more without castling
	Median  int            `json:"median"` // the move you castle on, in the middle
	Moves   []int          `json:"moves"`  // games castling on move 1, 2 … (the last is "and later")
	Mates   map[string]int `json:"mates"`
	MatedBy map[string]int `json:"matedBy"`
}

// BoardRef is a position to draw from one of your games: after Ply (its SAN and squares), seen from your side.
type BoardRef struct {
	ID     string `json:"id"`
	Day    int    `json:"day"`
	Ply    int    `json:"ply"`
	SAN    string `json:"san"`
	UCI    string `json:"uci"`
	FEN    string `json:"fen"`
	Opp    string `json:"opp"`
	Colour string `json:"colour"`
	Piece  string `json:"piece,omitempty"` // a mate's piece
}

// Milestone is a first on your way: Kind is first, games (N: the count), firstWin, beat (N: the opponent's
// rating, in hundreds), rating (N: the rating, Key the series), brilliant or streak (N: its length).
type Milestone struct {
	Kind string `json:"kind"`
	N    int    `json:"n,omitempty"`
	Key  string `json:"key,omitempty"`
	Day  int    `json:"day"`
	ID   string `json:"id"`
	Opp  string `json:"opp,omitempty"`
}

// BotTally is your record against one engine at one strength (an Elo to the nearest 100, or a level).
type BotTally struct {
	Name  string `json:"name"`
	Elo   int    `json:"elo,omitempty"`
	Level int    `json:"level,omitempty"`
	G     int    `json:"g"`
	W     int    `json:"w"`
	D     int    `json:"d"`
	L     int    `json:"l"`
}

// ── the games ──

// pgame is one of the player's games, from their side.
type pgame struct {
	r      Row
	f      *Facts
	time   string // UTCTime, to order a day's games when there's no At
	white  bool
	day    int       // -1: unknown
	at     time.Time // local; zero when unknown
	res    int       // 1 win, 0 draw, −1 loss
	me, op *SideFacts
	elo    int
	oppElo int
	opp    string
	oppBot bool
	oppLvl int
	family string
	phase  *analysis.PhaseNumbers // the side's accuracy in each phase (ours)
}

func (g *pgame) score() float64 { return float64(g.res+1) / 2 }

// mine is a win % (White's) from the player's side.
func (g *pgame) mine(w float64) float64 {
	if g.white {
		return w
	}
	return 100 - w
}
func (g *pgame) colour() string {
	if g.white {
		return "white"
	}
	return "black"
}
func (g *pgame) acc() *float64 {
	if !g.r.Analysed || g.r.Accuracy == nil {
		return nil
	}
	if g.white {
		return g.r.Accuracy.White
	}
	return g.r.Accuracy.Black
}
func (g *pgame) counts() *Notable {
	if !g.r.Analysed || g.r.Counts == nil {
		return nil
	}
	if g.white {
		return &g.r.Counts.White
	}
	return &g.r.Counts.Black
}
func (g *pgame) myMoves() int {
	if g.white {
		return (g.r.Plies + 1) / 2
	}
	return g.r.Plies / 2
}

func dayNum(t time.Time) int {
	return int(time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC).Unix() / 86400)
}

func dayTime(d int) time.Time { return time.Unix(int64(d)*86400, 0).UTC() }

// dayOf turns an asked date (YYYY-MM-DD) into a day number, -1 when it's empty or not a date.
func dayOf(date string) int {
	t, err := time.Parse("2006-01-02", date)
	if err != nil {
		return -1
	}
	return dayNum(t)
}

// inDays reports whether day (a day in the browser's zone, -1 unknown) is within the asked range.
func inDays(day, from, to int) bool {
	if from < 0 && to < 0 {
		return true
	}
	return day >= 0 && (from < 0 || day >= from) && (to < 0 || day <= to)
}

func monthOf(d int) int {
	t := dayTime(d)
	return t.Year()*12 + int(t.Month()) - 1
}

// family is an opening's family: its name before the ":".
func family(name string) string {
	f, _, _ := strings.Cut(name, ":")
	return strings.TrimSpace(f)
}

// side is the side the asked player has in r: ok is false when r isn't theirs, or they're on both sides (a game
// against a friend here).
func (q *ProgressQuery) side(m *matcher, r *Row) (white, ok bool) {
	var w, b bool
	switch {
	case q.Account == "":
		if !m.mine(r) {
			return false, false
		}
		w, b = m.mySide(r)
	case q.Account == "local":
		if r.Source != "local" {
			return false, false
		}
		w, b = m.mySide(r)
	default:
		if r.Account != q.Account {
			return false, false
		}
		_, name, _ := strings.Cut(q.Account, ":")
		w, b = strings.EqualFold(r.White, name), strings.EqualFold(r.Black, name)
	}
	return w, w != b
}

// Progress counts the asked player's games every way the tab shows them.
func (x *Index) Progress(q ProgressQuery) *Progress {
	if q.Loc == nil {
		q.Loc = time.UTC
	}
	if q.Now.IsZero() {
		q.Now = time.Now()
	}
	m := newMatcher(Query{Names: q.Names})
	from, to := dayOf(q.From), dayOf(q.To)
	p := &Progress{Today: dayNum(q.Now.In(q.Loc)), First: -1, Last: -1}

	var games []*pgame
	entries, meta := x.snapshot()
	p.Accounts = accountChoices(m, entries, meta.accounts)
	for _, e := range entries {
		if e.Broken || e.Facts == nil {
			continue
		}
		r := e.Row
		white, ok := q.side(m, &r)
		if !ok || r.Result == "*" || r.Ending == "aborted" || r.Ending == "noStart" {
			continue
		}
		rated := r.Rated != nil && *r.Rated
		switch {
		case q.Speed != "" && r.Speed != q.Speed,
			q.Rated == "yes" && !rated, q.Rated == "no" && rated,
			q.Colour == "white" && !white, q.Colour == "black" && white:
			continue
		}
		g := x.pgameOf(e, r, white, q.Loc)
		if !inDays(g.day, from, to) { // the same local day the charts show
			continue
		}
		games = append(games, g)
	}
	slices.SortFunc(games, func(a, b *pgame) int {
		return cmp.Or(cmp.Compare(a.day, b.day), a.at.Compare(b.at), cmp.Compare(a.time, b.time), cmp.Compare(a.r.ID, b.r.ID))
	})

	p.count(games)
	p.Ratings = ratings(games, p.Today)
	p.calendar(games)
	p.Sessions = sessions(games)
	p.Openings = openingsOf(games)
	p.opponents(games)
	p.decided(games)
	p.accuracy(games)
	p.clock(games)
	p.Style = style(games)
	p.Habits = habits(games)
	p.Milestones = milestones(games, p.Ratings)
	p.Bots = bots(games)
	p.Brilliant, p.Mates = x.boards(games)
	return p
}

// pgameOf is e's game from the player's side (white or black), with x.mu held.
func (x *Index) pgameOf(e *entry, r Row, white bool, loc *time.Location) *pgame {
	g := &pgame{r: r, f: e.Facts, time: e.Time, white: white, day: -1, family: family(r.Opening)}
	switch {
	case r.Result == "1/2-1/2":
		g.res = 0
	case (r.Result == "1-0") == white:
		g.res = 1
	default:
		g.res = -1
	}
	if e.PhaseAcc != nil {
		if white {
			g.phase = e.PhaseAcc.White
		} else {
			g.phase = e.PhaseAcc.Black
		}
	}
	if white {
		g.me, g.op = &g.f.White, &g.f.Black
		g.elo, g.oppElo, g.opp, g.oppBot, g.oppLvl = r.WhiteElo, r.BlackElo, r.Black, r.BlackBot, r.BlackLevel
	} else {
		g.me, g.op = &g.f.Black, &g.f.White
		g.elo, g.oppElo, g.opp, g.oppBot, g.oppLvl = r.BlackElo, r.WhiteElo, r.White, r.WhiteBot, r.WhiteLevel
	}
	if t, err := time.Parse(time.RFC3339, g.f.At); err == nil {
		g.at = t.In(loc)
		g.day = dayNum(g.at)
	} else if t, err := time.Parse("2006.01.02", r.Date); err == nil {
		g.day = dayNum(t)
	}
	return g
}

// accountChoices are the players the tab can show: you (when your names or games played here make any game yours),
// each account that has games or is in Live sync, and the games played here.
func accountChoices(m *matcher, entries []*entry, synced map[string]bool) []AccountChoice {
	mine, local := 0, 0
	accounts := map[string]*AccountChoice{}
	for key := range synced {
		site, name, _ := strings.Cut(key, ":")
		accounts[key] = &AccountChoice{Key: key, Site: site, Name: name, Synced: true, Mine: m.names[name]}
	}
	for _, e := range entries {
		r := &e.Row
		if e.Broken || r.Result == "*" || r.Ending == "aborted" || r.Ending == "noStart" {
			continue
		}
		// counted as the tab's answer counts them (side): a game where you play both sides is in neither
		if _, ok := (&ProgressQuery{}).side(m, r); ok {
			mine++
		}
		if _, ok := (&ProgressQuery{Account: "local"}).side(m, r); ok {
			local++
		}
		if r.Account == "" {
			continue
		}
		a := accounts[r.Account]
		if a == nil {
			site, name, _ := strings.Cut(r.Account, ":")
			a = &AccountChoice{Key: r.Account, Site: site, Name: name, Mine: m.names[name]}
			accounts[r.Account] = a
		}
		a.Games++
		// the account's own spelling, from its games
		if _, name, _ := strings.Cut(r.Account, ":"); strings.EqualFold(r.White, name) {
			a.Name = r.White
		} else if strings.EqualFold(r.Black, name) {
			a.Name = r.Black
		}
	}
	out := []AccountChoice{}
	if mine > 0 {
		out = append(out, AccountChoice{Key: "", Games: mine})
	}
	list := make([]AccountChoice, 0, len(accounts))
	for _, a := range accounts {
		list = append(list, *a)
	}
	slices.SortFunc(list, func(a, b AccountChoice) int {
		return cmp.Or(cmp.Compare(b.Games, a.Games), cmp.Compare(a.Key, b.Key))
	})
	out = append(out, list...)
	if local > 0 {
		out = append(out, AccountChoice{Key: "local", Games: local})
	}
	return out
}

// ── the numbers ──

func (p *Progress) count(games []*pgame) {
	p.Games = len(games)
	var cur, win, unb, loss Run
	for _, g := range games {
		switch g.res {
		case 1:
			p.Wins++
		case 0:
			p.Draws++
		default:
			p.Losses++
		}
		if g.day >= 0 {
			if p.First < 0 {
				p.First = g.day
			}
			p.Last = g.day
		}
		f := g.f
		if g.r.Analysed {
			p.Coverage.Analysed++
		} else if !g.r.Unanalysable && Analysable(g.r.Variant) {
			p.Coverage.Unanalysed++
		}
		if f.Evals != "" {
			p.Coverage.Evals++
			if f.Evals == "lichess" {
				p.Coverage.Lichess++
			}
		}
		if g.me.Spent != nil {
			p.Coverage.Clocks++
		}
		kind := map[int]string{1: "win", 0: "draw", -1: "loss"}[g.res]
		cur = extend(cur, kind, kind, g.day)
		win = longest(&p.Streaks.Win, extend(win, "win", kind, g.day))
		loss = longest(&p.Streaks.LossLongest, extend(loss, "loss", kind, g.day))
		ub := "unbeaten"
		if g.res < 0 {
			ub = "loss"
		}
		unb = longest(&p.Streaks.Unbeaten, extend(unb, "unbeaten", ub, g.day))
	}
	p.Streaks.Current = cur
}

// extend is run r after a game of kind got: one longer if it's r's kind, else a new run (or none).
func extend(r Run, want, got string, day int) Run {
	if got != want {
		return Run{}
	}
	if r.Kind != want || r.N == 0 {
		return Run{Kind: want, N: 1, From: day, To: day}
	}
	r.N++
	r.To = day
	return r
}

func longest(best *Run, r Run) Run {
	if r.N > best.N {
		*best = r
	}
	return r
}

// ratings are the player's ratings, one Series per site and speed, from the synced games' rating tags.
func ratings(games []*pgame, today int) []Series {
	type acc struct {
		s     *Series
		days  map[int]int
		order []int
		games []*pgame
	}
	by := map[string]*acc{}
	var keys []string
	for _, g := range games {
		site := g.r.Source
		if site != "lichess" && site != "chesscom" || g.elo <= 0 || g.day < 0 {
			continue
		}
		key := site + ":" + g.r.Speed
		a := by[key]
		if a == nil {
			a = &acc{s: &Series{Key: key, Site: site, Speed: g.r.Speed}, days: map[int]int{}}
			by[key] = a
			keys = append(keys, key)
		}
		after := g.elo
		if g.me.Diff != nil {
			after += *g.me.Diff
		}
		if _, ok := a.days[g.day]; !ok {
			a.order = append(a.order, g.day)
		}
		a.days[g.day] = after
		a.s.Games++
		a.games = append(a.games, g)
	}
	out := []Series{}
	for _, key := range keys {
		a := by[key]
		s := a.s
		for _, d := range a.order {
			s.Points = append(s.Points, [2]int{d, a.days[d]})
		}
		last := s.Points[len(s.Points)-1]
		s.Current = last[1]
		s.Peak = RatingAt{s.Points[0][1], s.Points[0][0]}
		var ago *int
		for _, pt := range s.Points {
			if pt[0] <= today-90 {
				ago = &pt[1]
			}
			if pt[1] > s.Peak.Rating {
				s.Peak = RatingAt{pt[1], pt[0]}
			}
		}
		if ago != nil {
			v := *ago
			s.Ago90 = &v
		}
		s.Drop = drop(s.Points)
		s.Eras = eras(s.Points, a.games)
		out = append(out, *s)
	}
	slices.SortFunc(out, func(a, b Series) int {
		return cmp.Or(cmp.Compare(b.Games, a.Games), cmp.Compare(a.Key, b.Key))
	})
	return out
}

// drop is the deepest fall from a peak in points, and when the peak was reached again; nil when it never fell.
func drop(points [][2]int) *Drop {
	var best *Drop
	peak := points[0]
	for i, pt := range points {
		if pt[1] > peak[1] {
			peak = pt
		}
		if fall := peak[1] - pt[1]; fall > 0 && (best == nil || fall > best.From.Rating-best.To.Rating) {
			best = &Drop{From: RatingAt{peak[1], peak[0]}, To: RatingAt{pt[1], pt[0]}, Recovered: -1}
			for _, later := range points[i+1:] {
				if later[1] >= peak[1] {
					best.Recovered = later[0]
					break
				}
			}
		}
	}
	return best
}

// Era detection: the rating's line split where it bends most (a straight line from one end to the other misses a
// day by more than a bend, eraBend points or more, with eraMinDays days at least on each side; of every bend, the one
// leaving the most eras, eraMost at most), each piece then called a climb or a
// slump when it gains or loses eraMove points, else a plateau, and neighbours of a kind joined.
const (
	eraBend    = 35
	eraMove    = 40
	eraMinDays = 6
	eraMost    = 9
)

func eras(points [][2]int, games []*pgame) []Era {
	if len(points) < 2*eraMinDays {
		return nil
	}
	type piece struct{ a, b int }
	kind := func(pc piece) string {
		switch d := points[pc.b][1] - points[pc.a][1]; {
		case d >= eraMove:
			return "climb"
		case d <= -eraMove:
			return "slump"
		}
		return "plateau"
	}
	// the split with the most eras, eraMost at most, once neighbours of a kind are joined (the eras come and go as the
	// bend grows, so every bend up to a flat line is tried)
	var pieces []piece
	for bend := float64(eraBend); ; bend *= 1.15 {
		cuts := split(points, 0, len(points)-1, bend, nil)
		bounds := append(append([]int{0}, cuts...), len(points)-1)
		var ps []piece
		for i := 0; i+1 < len(bounds); i++ {
			pc := piece{bounds[i], bounds[i+1]}
			if n := len(ps); n > 0 && kind(ps[n-1]) == kind(pc) {
				ps[n-1].b = pc.b
				continue
			}
			ps = append(ps, pc)
		}
		if len(ps) <= eraMost && len(ps) > len(pieces) {
			pieces = ps
		}
		if len(cuts) == 0 {
			break
		}
	}
	out := make([]Era, 0, len(pieces))
	for i, pc := range pieces {
		e := Era{Kind: kind(pc), From: points[pc.a][0], To: points[pc.b][0], Start: points[pc.a][1], End: points[pc.b][1]}
		fams := map[string]int{}
		for _, g := range games {
			// a day on the boundary belongs to the era after it (but the last day to the last era)
			if g.day < e.From || g.day > e.To || g.day == e.To && i < len(pieces)-1 {
				continue
			}
			e.Games++
			e.Score += g.score()
			if g.family != "" {
				fams[g.family]++
			}
		}
		e.Opening = topKey(fams)
		if weeks := float64(e.To-e.From+1) / 7; weeks > 0 {
			e.Speedup = round1(float64(e.Games) / weeks)
		}
		out = append(out, e)
	}
	return out
}

// split finds where points[a..b] bends more than bend from the straight line between its ends, recursively.
func split(points [][2]int, a, b int, bend float64, cuts []int) []int {
	if b-a < 2*eraMinDays {
		return cuts
	}
	d0, v0, d1, v1 := float64(points[a][0]), float64(points[a][1]), float64(points[b][0]), float64(points[b][1])
	best, at := 0.0, -1
	for k := a + eraMinDays; k <= b-eraMinDays; k++ {
		line := v0
		if d1 > d0 {
			line = v0 + (v1-v0)*(float64(points[k][0])-d0)/(d1-d0)
		}
		if dev := abs(float64(points[k][1]) - line); dev > best {
			best, at = dev, k
		}
	}
	if at < 0 || best <= bend {
		return cuts
	}
	cuts = split(points, a, at, bend, cuts)
	cuts = append(cuts, at)
	return split(points, at, b, bend, cuts)
}

func abs(f float64) float64 {
	if f < 0 {
		return -f
	}
	return f
}

// topKey is the key with the highest count (the first in order on a tie); "" for none.
func topKey(c map[string]int) string {
	best, n := "", 0
	for k, v := range c {
		if v > n || v == n && k < best {
			best, n = k, v
		}
	}
	return best
}

// calendar: games and results by day, and by weekday and hour.
func (p *Progress) calendar(games []*pgame) {
	p.Days = [][5]int{}
	p.Punch = make([][]Tally, 7)
	for i := range p.Punch {
		p.Punch[i] = make([]Tally, 24)
	}
	for _, g := range games {
		if g.day < 0 {
			continue
		}
		if n := len(p.Days); n == 0 || p.Days[n-1][0] != g.day {
			p.Days = append(p.Days, [5]int{g.day})
		}
		d := &p.Days[len(p.Days)-1]
		d[1]++
		d[2+1-g.res]++ // wins, draws, losses
		if !g.at.IsZero() {
			wd := (int(g.at.Weekday()) + 6) % 7
			p.Punch[wd][g.at.Hour()].add(g)
		}
	}
}

// sessionGap is how long after a game ends the next may start and still be in its session.
const sessionGap = 30 * time.Minute

// FatigueGames is how far the fatigue curve counts places in a session (the last is that place and on).
const FatigueGames = 10

func sessions(games []*pgame) Sessions {
	s := Sessions{Fatigue: make([]Tally, FatigueGames), After: map[string]Tally{}}
	var prev *pgame
	place, losses := 0, 0
	add := func(k string, g *pgame) { t := s.After[k]; t.add(g); s.After[k] = t }
	for _, g := range games {
		if g.at.IsZero() || g.r.Speed == "correspondence" || g.r.Speed == "untimed" {
			prev = nil
			continue
		}
		if prev == nil || g.at.Sub(prev.at) > duration(prev)+sessionGap {
			s.Count++
			place, losses = 0, 0
			add("first", g)
		} else {
			switch {
			case losses >= 2:
				add("losses", g)
			case prev.res < 0:
				add("loss", g)
			case prev.res == 0:
				add("draw", g)
			default:
				add("win", g)
			}
		}
		s.Fatigue[min(place, FatigueGames-1)].add(g)
		place++
		if g.res < 0 {
			losses++
		} else {
			losses = 0
		}
		prev = g
	}
	return s
}

// duration is about how long g took: both clocks' time used, or with no clocks, most of both starting times.
func duration(g *pgame) time.Duration {
	if g.r.Base == 0 {
		return 0
	}
	base := float64(g.r.Base) * 1000
	used := 1.2
	if g.me.Spent != nil && g.op.Spent != nil {
		used = 0
		for i := range g.me.Spent {
			used += g.me.Spent[i] + g.op.Spent[i]
		}
	}
	return time.Duration(used * base * float64(time.Millisecond))
}

// The openings' tree: OpenDepth plies deep, a move kept when OpenMin games (and an OpenShare-th of the side's) went
// through it, OpenKids at most under each move.
const (
	OpenDepth = 6
	OpenMin   = 2
	OpenShare = 120
	OpenKids  = 8
	// StreamFamilies is how many families the stream names (the rest are one band); TableRows the table's rows.
	StreamFamilies = 6
	TableRows      = 12
	// ExitMoves: the book-exit histogram counts moves 1 to ExitMoves (the last is that move and later); CastleMoves
	// the same for castling.
	ExitMoves   = 25
	CastleMoves = 25
)

func openingsOf(games []*pgame) Openings {
	o := Openings{White: &Node{}, Black: &Node{}, Table: []OpeningRow{}, Exits: make([]int, ExitMoves)}
	fams := map[string]int{}
	for _, g := range games {
		root := o.Black
		if g.white {
			root = o.White
		}
		root.G++
		root.S += g.score()
		n := root
		for _, san := range g.f.Open[:min(len(g.f.Open), OpenDepth)] {
			var kid *Node
			for _, k := range n.Kids {
				if k.SAN == san {
					kid = k
					break
				}
			}
			if kid == nil {
				kid = &Node{SAN: san}
				n.Kids = append(n.Kids, kid)
			}
			kid.G++
			kid.S += g.score()
			n = kid
		}
		if g.family != "" {
			fams[g.family]++
		}
		if g.f.Book > 0 {
			o.Exits[min((g.f.Book+1)/2, ExitMoves)-1]++
		}
	}
	for _, root := range []*Node{o.White, o.Black} {
		prune(root, max(OpenMin, root.G/OpenShare))
	}

	// the stream: the most played families, month by month
	top := topN(fams, StreamFamilies)
	if len(games) > 0 {
		first, last := -1, -1
		for _, g := range games {
			if g.day >= 0 {
				if first < 0 {
					first = monthOf(g.day)
				}
				last = monthOf(g.day)
			}
		}
		if first >= 0 {
			for mo := first; mo <= last; mo++ {
				o.Months = append(o.Months, mo)
			}
			idx := map[string]int{}
			for i, f := range top {
				idx[f] = i
				o.Stream = append(o.Stream, Family{Name: f, Counts: make([]int, len(o.Months))})
			}
			other := Family{Name: "", Counts: make([]int, len(o.Months))}
			for _, g := range games {
				if g.day < 0 {
					continue
				}
				if i, ok := idx[g.family]; ok && g.family != "" {
					o.Stream[i].Counts[monthOf(g.day)-first]++
				} else {
					other.Counts[monthOf(g.day)-first]++
				}
			}
			o.Stream = append(o.Stream, other)
		}
	}

	// the table: each family's record, your accuracy in it, and how you stood as you left the book
	type row struct {
		OpeningRow
		ecos           map[string]int
		white          int
		accSum, outSum float64
	}
	rows := map[string]*row{}
	for _, g := range games {
		if g.family == "" {
			continue
		}
		r := rows[g.family]
		if r == nil {
			r = &row{OpeningRow: OpeningRow{Name: g.family}, ecos: map[string]int{}}
			rows[g.family] = r
		}
		r.G++
		switch g.res {
		case 1:
			r.W++
		case 0:
			r.D++
		default:
			r.L++
		}
		if g.white {
			r.white++
		}
		if g.r.ECO != "" {
			r.ecos[g.r.ECO]++
		}
		if a := g.acc(); a != nil {
			r.accSum += *a
			r.AccN++
		}
		if g.f.BookW != nil {
			r.outSum += g.mine(*g.f.BookW)
			r.OutN++
		}
	}
	for _, name := range topN(fams, TableRows) {
		r := rows[name]
		r.ECO = topKey(r.ecos)
		r.Colour = "black"
		if r.white*2 >= r.G {
			r.Colour = "white"
		}
		if r.AccN > 0 {
			r.Acc = ptr(round1(r.accSum / float64(r.AccN)))
		}
		if r.OutN > 0 {
			r.Out = ptr(round1(r.outSum / float64(r.OutN)))
		}
		o.Table = append(o.Table, r.OpeningRow)
	}
	return o
}

func prune(n *Node, least int) {
	n.Kids = slices.DeleteFunc(n.Kids, func(k *Node) bool { return k.G < least })
	slices.SortFunc(n.Kids, func(a, b *Node) int { return cmp.Or(cmp.Compare(b.G, a.G), cmp.Compare(a.SAN, b.SAN)) })
	if len(n.Kids) > OpenKids {
		n.Kids = n.Kids[:OpenKids]
	}
	for _, k := range n.Kids {
		prune(k, least)
	}
}

// topN is c's keys with the highest counts, at most n ("" left out).
func topN(c map[string]int, n int) []string {
	keys := make([]string, 0, len(c))
	for k := range c {
		if k != "" {
			keys = append(keys, k)
		}
	}
	slices.SortFunc(keys, func(a, b string) int { return cmp.Or(cmp.Compare(c[b], c[a]), cmp.Compare(a, b)) })
	return keys[:min(n, len(keys))]
}

// Rivals need RivalMin games to be a nemesis or a favourite; the top list has RivalTop, each with its RivalLast
// last results. Upsets lists UpsetTop each way.
const (
	RivalMin  = 5
	RivalTop  = 6
	RivalLast = 10
	UpsetTop  = 5
	// DiffStep and DiffMost bin the expected-score chart's rating gaps.
	DiffStep = 50
	DiffMost = 400
)

func (p *Progress) opponents(games []*pgame) {
	bins := map[int]*DiffBin{}
	riv := map[string]*Rival{}
	var wins, losses []*pgame
	p.Scatter = Scatter{Day: []int{}, Opp: []int{}, Res: []int{}}
	for _, g := range games {
		if g.oppBot {
			continue
		}
		if g.elo > 0 && g.oppElo > 0 {
			d := g.oppElo - g.elo
			b := min(max(int(roundHalf(float64(d)/DiffStep))*DiffStep, -DiffMost), DiffMost)
			if bins[b] == nil {
				bins[b] = &DiffBin{D: b}
			}
			bins[b].G++
			bins[b].S += g.score()
			switch g.res {
			case 1:
				wins = append(wins, g)
			case -1:
				losses = append(losses, g)
			}
		}
		if g.oppElo > 0 && g.day >= 0 {
			p.Scatter.Day = append(p.Scatter.Day, g.day)
			p.Scatter.Opp = append(p.Scatter.Opp, g.oppElo)
			p.Scatter.Res = append(p.Scatter.Res, g.res)
		}
		k := strings.ToLower(g.opp)
		if k == "" || k == "?" {
			continue
		}
		r := riv[k]
		if r == nil {
			r = &Rival{Name: g.opp}
			riv[k] = r
		}
		r.G++
		switch g.res {
		case 1:
			r.W++
			r.Last += "w"
		case 0:
			r.D++
			r.Last += "d"
		default:
			r.L++
			r.Last += "l"
		}
		if len(r.Last) > RivalLast {
			r.Last = r.Last[len(r.Last)-RivalLast:]
		}
		r.Day = g.day
	}
	p.Expect = []DiffBin{}
	for d := -DiffMost; d <= DiffMost; d += DiffStep {
		if b := bins[d]; b != nil {
			p.Expect = append(p.Expect, *b)
		}
	}
	list := make([]*Rival, 0, len(riv))
	for _, r := range riv {
		list = append(list, r)
	}
	slices.SortFunc(list, func(a, b *Rival) int {
		return cmp.Or(cmp.Compare(b.G, a.G), cmp.Compare(b.Day, a.Day), cmp.Compare(a.Name, b.Name))
	})
	p.Rivals.Top = []Rival{}
	for _, r := range list[:min(RivalTop, len(list))] {
		p.Rivals.Top = append(p.Rivals.Top, *r)
	}
	score := func(r *Rival) float64 { return (float64(r.W) + float64(r.D)/2) / float64(r.G) }
	for _, r := range list {
		if r.G < RivalMin {
			continue
		}
		if s := score(r); s < 0.5 && (p.Rivals.Nemesis == nil || s < score(p.Rivals.Nemesis)) {
			p.Rivals.Nemesis = r
		}
		if s := score(r); s > 0.5 && (p.Rivals.Favourite == nil || s > score(p.Rivals.Favourite)) {
			p.Rivals.Favourite = r
		}
	}

	ref := func(g *pgame) GameRef {
		return GameRef{ID: g.r.ID, Day: g.day, Opp: g.opp, OppElo: g.oppElo, Elo: g.elo, Res: g.res, Colour: g.colour(), Speed: g.r.Speed}
	}
	slices.SortStableFunc(wins, func(a, b *pgame) int { return cmp.Compare(b.oppElo-b.elo, a.oppElo-a.elo) })
	slices.SortStableFunc(losses, func(a, b *pgame) int { return cmp.Compare(b.elo-b.oppElo, a.elo-a.oppElo) })
	p.Upsets = Upsets{Best: []GameRef{}, Worst: []GameRef{}}
	for _, g := range wins[:min(UpsetTop, len(wins))] {
		p.Upsets.Best = append(p.Upsets.Best, ref(g))
	}
	for _, g := range losses[:min(UpsetTop, len(losses))] {
		p.Upsets.Worst = append(p.Upsets.Worst, ref(g))
	}
}

func roundHalf(f float64) float64 {
	if f < 0 {
		return -float64(int(-f + 0.5))
	}
	return float64(int(f + 0.5))
}

// Win % bounds: a game stands winning from WinningAt, losing under LosingAt; a chance is reaching ChanceAt, trouble
// falling to TroubleAt; resigning at PlayableAt or better gave up a playable game; a flag from FlagWinAt or better
// lost a winning one; a costly move gives away TurnAt or more.
const (
	WinningAt  = 66.7
	LosingAt   = 33.3
	ChanceAt   = 80
	TroubleAt  = 20
	PlayableAt = 40
	FlagWinAt  = 60
	TurnAt     = 20
	// LengthBins: game lengths in tens of moves (the last is 101 and on).
	LengthBins = 11
)

// decided: how the games stood after move 20 and how they ended, conversion and saves, what lost the losses, how
// every game ended and how long it was.
func (p *Progress) decided(games []*pgame) {
	p.Flow.At20 = map[string][3]int{"winning": {}, "level": {}, "losing": {}}
	p.Endings = EndingTally{Won: map[string]int{}, Drawn: map[string]int{}, Lost: map[string]int{}}
	p.Lengths = make([][3]int, LengthBins)
	for _, g := range games {
		f := g.f
		col := 1 - g.res // won 0, drawn 1, lost 2
		p.Lengths[min((g.r.Plies+1)/2/10, LengthBins-1)][col]++
		end := ending(g)
		switch g.res {
		case 1:
			p.Endings.Won[end]++
		case 0:
			p.Endings.Drawn[end]++
		default:
			p.Endings.Lost[end]++
		}
		if f.Evals == "" || f.Win20 == nil {
			if g.res < 0 {
				p.Autopsy.Unknown++ // even a loss on time: the causes are shares of the losses that can tell them all
			}
			continue
		}
		p.Flow.N++
		at := "level"
		switch w := g.mine(*f.Win20); {
		case w >= WinningAt:
			at = "winning"
		case w <= LosingAt:
			at = "losing"
		}
		v := p.Flow.At20[at]
		v[col]++
		p.Flow.At20[at] = v
		if g.me.Hi != nil && *g.me.Hi >= ChanceAt {
			p.Flow.Chances++
			if g.res > 0 {
				p.Flow.Converted++
			}
		}
		if g.me.Lo != nil && *g.me.Lo <= TroubleAt {
			p.Flow.Trouble++
			if g.res >= 0 {
				p.Flow.Saved++
			}
		}
		if g.res >= 0 {
			continue
		}
		switch {
		case end == "time":
			p.Autopsy.Time++
		case end == "resignation" && f.End != nil && g.mine(*f.End) >= PlayableAt:
			p.Autopsy.Resigned++
		case g.me.Turn != nil && g.me.Turn.Loss >= TurnAt:
			switch g.me.Turn.Phase {
			case "endgame":
				p.Autopsy.Endgame++
			case "middlegame":
				p.Autopsy.Middlegame++
			default:
				p.Autopsy.Opening++
			}
		default:
			p.Autopsy.Ground++
		}
	}
}

// ending is how g ended, in Endings' words, from its ending tag, else its Termination and its last move.
func ending(g *pgame) string {
	e := g.r.Ending
	switch {
	case e == "timeVsInsufficient":
		return "time"
	case e != "":
		return e
	case g.r.Termination == "Time forfeit":
		return "time"
	case g.f.Mate != "":
		return "checkmate"
	case g.r.Termination == "Abandoned":
		return "abandoned"
	case g.res == 0:
		return "draw"
	case strings.EqualFold(g.r.Termination, "Normal"):
		return "resignation"
	}
	return "other"
}

// accuracy: your accuracy month by month, the errors' heat, and your labels then and now.
func (p *Progress) accuracy(games []*pgame) {
	var analysed []*pgame
	for _, g := range games {
		if g.acc() != nil && g.day >= 0 {
			analysed = append(analysed, g)
		}
	}
	// month by month
	p.Accuracy = []AccMonth{}
	for i := 0; i < len(analysed); {
		mo := monthOf(analysed[i].day)
		j := i
		var all []float64
		ph := map[string][]float64{}
		for ; j < len(analysed) && monthOf(analysed[j].day) == mo; j++ {
			g := analysed[j]
			all = append(all, *g.acc())
			for k, v := range g.phases() {
				ph[k] = append(ph[k], v)
			}
		}
		am := AccMonth{Month: mo, N: len(all), Q: quartiles(all), Phases: map[string]PhaseMonth{}}
		for k, vs := range ph {
			am.Phases[k] = PhaseMonth{N: len(vs), Q: quartiles(vs)}
		}
		p.Accuracy = append(p.Accuracy, am)
		i = j
	}

	// the heat: months while there are few, else quarters, else years
	p.Heat = Heat{Unit: "month", Rows: []HeatRow{}}
	var withMoves []*pgame
	for _, g := range analysed {
		if g.me.Moves != nil {
			withMoves = append(withMoves, g)
		}
	}
	if n := len(withMoves); n > 0 {
		span := monthOf(withMoves[n-1].day) - monthOf(withMoves[0].day) + 1
		period := func(d int) int { return monthOf(d) }
		switch {
		case span > 72:
			p.Heat.Unit = "year"
			period = func(d int) int { return dayTime(d).Year() }
		case span > 18:
			p.Heat.Unit = "quarter"
			period = func(d int) int { return monthOf(d) / 3 }
		}
		for _, g := range withMoves {
			pr := period(g.day)
			rows := p.Heat.Rows
			if len(rows) == 0 || rows[len(rows)-1].Period != pr {
				p.Heat.Rows = append(p.Heat.Rows, HeatRow{Period: pr, Moves: make([]int, MoveBins), Errs: make([]int, MoveBins)})
			}
			r := &p.Heat.Rows[len(p.Heat.Rows)-1]
			r.Games++
			for i := range MoveBins {
				r.Moves[i] += g.me.Moves[i]
				r.Errs[i] += g.me.Errs[i]
			}
		}
	}

	// the labels, then and now
	half := len(analysed) / 2
	p.Labels = LabelSplit{Then: labelTally(analysed[:half]), Now: labelTally(analysed[half:])}
}

func (g *pgame) phases() map[string]float64 {
	out := map[string]float64{}
	pa := g.phase
	if pa == nil || !g.r.Analysed {
		return out
	}
	for k, v := range map[string]*float64{"opening": pa.Opening, "middlegame": pa.Middlegame, "endgame": pa.Endgame} {
		if v != nil {
			out[k] = *v
		}
	}
	return out
}

func labelTally(games []*pgame) LabelTally {
	t := LabelTally{Counts: map[string]int{}, From: -1, To: -1}
	for _, g := range games {
		c := g.counts()
		if c == nil {
			continue
		}
		if t.From < 0 {
			t.From = g.day
		}
		t.To = g.day
		t.Games++
		t.Moves += g.myMoves()
		for _, l := range append(slices.Clone(analysis.Notable), analysis.Book) {
			t.Counts[l] += c.Get(l)
		}
	}
	return t
}

// quartiles are the 25th, 50th and 75th percentiles of vs (linear between neighbours), to one decimal.
func quartiles(vs []float64) [3]float64 {
	s := slices.Clone(vs)
	slices.Sort(s)
	q := func(p float64) float64 {
		if len(s) == 0 {
			return 0
		}
		x := p * float64(len(s)-1)
		i := int(x)
		if i+1 >= len(s) {
			return s[len(s)-1]
		}
		return s[i] + (s[i+1]-s[i])*(x-float64(i))
	}
	return [3]float64{round1(q(.25)), round1(q(.5)), round1(q(.75))}
}

// ShortAt is a clock short of time: under a tenth of the start.
const ShortAt = 0.1

func (p *Progress) clock(games []*pgame) {
	c := Clock{Spent: make([]float64, Stretches), OppSpent: make([]float64, Stretches)}
	nb := len(ClockBins) + 1
	c.Moves, c.Errs, c.OppMoves, c.OppErrs = make([]int, nb), make([]int, nb), make([]int, nb), make([]int, nb)
	for _, g := range games {
		end := ending(g)
		if end == "time" {
			if g.res < 0 {
				c.Flagged++
				if g.f.End != nil {
					c.FlagN++
					if g.mine(*g.f.End) >= FlagWinAt {
						c.FlagWin++
					}
				}
			} else if g.res > 0 {
				c.Flagging++
			}
		}
		if g.me.Spent == nil || g.op.Spent == nil {
			continue
		}
		c.N++
		for i := range Stretches {
			c.Spent[i] += g.me.Spent[i]
			c.OppSpent[i] += g.op.Spent[i]
		}
		if g.me.Low != nil && *g.me.Low < ShortAt {
			c.Short++
		}
		// the bins index both sides' slices, so both must have them (a cache is untrusted input)
		if len(g.me.ClockMoves) == nb && len(g.me.ClockErrs) == nb && len(g.op.ClockMoves) == nb && len(g.op.ClockErrs) == nb {
			for i := range nb {
				c.Moves[i] += g.me.ClockMoves[i]
				c.Errs[i] += g.me.ClockErrs[i]
				c.OppMoves[i] += g.op.ClockMoves[i]
				c.OppErrs[i] += g.op.ClockErrs[i]
			}
		}
	}
	if c.N > 0 {
		for i := range Stretches {
			c.Spent[i] = round3(c.Spent[i] / float64(c.N))
			c.OppSpent[i] = round3(c.OppSpent[i] / float64(c.N))
		}
	}
	p.Clock = c
}

// The style radar's axes, each 0–100: your accuracy in each phase, conversion and saves (from win %), clock
// handling (games not short of time) and clean games (no blunder).
var StyleAxes = []string{"opening", "middlegame", "endgame", "conversion", "defence", "clock", "clean"}

func style(games []*pgame) StyleSplit {
	half := len(games) / 2
	return StyleSplit{Then: styleOf(games[:half]), Now: styleOf(games[half:])}
}

func styleOf(games []*pgame) Style {
	s := Style{Axes: map[string]*float64{}, N: map[string]int{}, From: -1, To: -1, Games: len(games)}
	sum := map[string]float64{}
	add := func(axis string, v float64) { sum[axis] += v; s.N[axis]++ }
	for _, g := range games {
		if g.day >= 0 {
			if s.From < 0 {
				s.From = g.day
			}
			s.To = g.day
		}
		for k, v := range g.phases() {
			add(k, v)
		}
		if g.f.Evals != "" {
			if g.me.Hi != nil && *g.me.Hi >= ChanceAt {
				add("conversion", map[bool]float64{true: 100}[g.res > 0])
			}
			if g.me.Lo != nil && *g.me.Lo <= TroubleAt {
				add("defence", map[bool]float64{true: 100}[g.res >= 0])
			}
		}
		if g.me.Low != nil {
			add("clock", map[bool]float64{true: 100}[*g.me.Low >= ShortAt])
		}
		if c := g.counts(); c != nil {
			add("clean", map[bool]float64{true: 100}[c.Blunder == 0])
		}
	}
	for _, a := range StyleAxes {
		if n := s.N[a]; n >= 3 {
			s.Axes[a] = ptr(round1(sum[a] / float64(n)))
		} else {
			s.Axes[a] = nil
		}
	}
	return s
}

func habits(games []*pgame) Habits {
	h := Habits{Moves: make([]int, CastleMoves), Mates: map[string]int{}, MatedBy: map[string]int{}}
	var when []int
	for _, g := range games {
		switch {
		case g.me.Castled > 0:
			if g.me.Long {
				h.Long++
			} else {
				h.Short++
			}
			when = append(when, g.me.Castled)
			h.Moves[min(g.me.Castled, CastleMoves)-1]++
		case g.r.Plies >= 40 && len(g.f.Open) > 0:
			h.Never++
		}
		if g.f.Mate != "" {
			if g.res > 0 {
				h.Mates[g.f.Mate]++
			} else if g.res < 0 {
				h.MatedBy[g.f.Mate]++
			}
		}
	}
	if len(when) > 0 {
		slices.Sort(when)
		h.Median = when[len(when)/2]
	}
	return h
}

// Milestones: games counted at these, and ratings in steps of RatingStep (from MilestoneFloor up).
var gameCounts = []int{100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000}

const (
	RatingStep     = 100
	MilestoneFloor = 1000
	// RatingSettle is how many games a rating has before its new highs count (a new rating swings wildly).
	RatingSettle = 20
	// MilestoneMost is how many of the newest milestones are sent.
	MilestoneMost = 80
)

func milestones(games []*pgame, series []Series) []Milestone {
	out := []Milestone{}
	ms := func(kind string, n int, g *pgame) Milestone {
		return Milestone{Kind: kind, N: n, Day: g.day, ID: g.r.ID, Opp: g.opp}
	}
	beat := MilestoneFloor/RatingStep - 1
	firstWin, firstBrill := false, false
	peaks := map[string]int{}  // series → the highest step reached
	played := map[string]int{} // series → its games so far
	run, best := 0, 0
	var bestEnd *pgame
	ci := 0
	for i, g := range games {
		if i == 0 {
			out = append(out, ms("first", 0, g))
		}
		for ci < len(gameCounts) && i+1 == gameCounts[ci] {
			out = append(out, ms("games", gameCounts[ci], g))
			ci++
		}
		if g.res > 0 {
			if !firstWin {
				firstWin = true
				out = append(out, ms("firstWin", 0, g))
			}
			if !g.oppBot && g.oppElo > 0 && g.oppElo/RatingStep > beat {
				beat = g.oppElo / RatingStep
				out = append(out, ms("beat", beat*RatingStep, g))
			}
			run++
			if run > best {
				best, bestEnd = run, g
			}
		} else {
			run = 0
		}
		if !firstBrill && len(g.me.Brilliant) > 0 {
			firstBrill = true
			out = append(out, ms("brilliant", 0, g))
		}
		if site := g.r.Source; (site == "lichess" || site == "chesscom") && g.elo > 0 {
			key := site + ":" + g.r.Speed
			after := g.elo
			if g.me.Diff != nil {
				after += *g.me.Diff
			}
			step := after / RatingStep
			played[key]++
			if played[key] <= RatingSettle {
				// a new rating swings while it settles: its peak so far only sets the bar
				peaks[key] = max(peaks[key], step, MilestoneFloor/RatingStep-1)
			} else if step > peaks[key] && after >= MilestoneFloor {
				peaks[key] = step
				m := ms("rating", step*RatingStep, g)
				m.Key = key
				out = append(out, m)
			}
		}
	}
	if best >= 5 && bestEnd != nil {
		out = append(out, ms("streak", best, bestEnd))
	}
	slices.SortStableFunc(out, func(a, b Milestone) int { return cmp.Compare(a.Day, b.Day) })
	if len(out) > MilestoneMost {
		out = append(out[:1], out[len(out)-MilestoneMost+1:]...) // the first game, and the newest
	}
	return out
}

func bots(games []*pgame) []BotTally {
	by := map[string]*BotTally{}
	for _, g := range games {
		if !g.oppBot {
			continue
		}
		t := BotTally{Name: g.opp, Level: g.oppLvl}
		if g.oppLvl == 0 && g.oppElo > 0 {
			t.Elo = (g.oppElo + RatingStep/2) / RatingStep * RatingStep
		}
		key := t.Name + "\x00" + string(rune(t.Elo)) + "\x00" + string(rune(t.Level))
		b := by[key]
		if b == nil {
			b = &t
			by[key] = b
		}
		b.G++
		switch g.res {
		case 1:
			b.W++
		case 0:
			b.D++
		default:
			b.L++
		}
	}
	out := make([]BotTally, 0, len(by))
	for _, b := range by {
		out = append(out, *b)
	}
	slices.SortFunc(out, func(a, b BotTally) int {
		return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.Level, b.Level), cmp.Compare(a.Elo, b.Elo))
	})
	return out
}
