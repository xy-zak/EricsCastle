package index

import (
	"cmp"
	"net/url"
	"slices"
	"strings"
	"time"

	"ericscastle/internal/analysis"
	"ericscastle/internal/msg"
	"ericscastle/internal/openings"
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

// Span is the days the account's games cover, before any filter but the account itself (-1: no game with a day).
type Span struct {
	First int `json:"first"`
	Last  int `json:"last"`
}

// Progress is everything the Progress tab shows. Days are whole days since 1970-01-01 in the asked time zone
// (-1: unknown); a score is points (a win 1, a draw ½).
type Progress struct {
	Accounts []AccountChoice `json:"accounts"` // whose games the tab can show, with how many games each
	Today    int             `json:"today"`
	Games    int             `json:"games"`
	Wins     int             `json:"wins"`
	Draws    int             `json:"draws"`
	Losses   int             `json:"losses"`
	First    int             `json:"first"` // the first and last day with a game (within the asked dates and filters)
	Last     int             `json:"last"`
	Span     Span            `json:"span"` // the first and last day of all the account's games, whatever the filters: the date slider's domain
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

// Record is some games, and how many were won, drawn and lost.
type Record struct {
	G int `json:"g"`
	W int `json:"w"`
	D int `json:"d"`
	L int `json:"l"`
}

func (r *Record) add(g *pgame) {
	r.G++
	switch g.res {
	case 1:
		r.W++
	case 0:
		r.D++
	default:
		r.L++
	}
}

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
	Name   string `json:"name"`
	ECO    string `json:"eco"`
	Colour string `json:"colour"` // the side you had in most of its games
	Record
	Acc  *float64 `json:"acc"` // your mean accuracy (ours)
	AccN int      `json:"accN"`
	Out  *float64 `json:"out"` // your mean win % as the book was left (ours)
	OutN int      `json:"outN"`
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
	Record
	Last string `json:"last"`
	Day  int    `json:"day"` // the last game's
	last []byte // Last while counting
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
	Record
}

// ── the games ──

// pgame is one of the player's games, from their side.
type pgame struct {
	r      *Row // the entry's: published entries are never changed (a change makes a new one)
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
	p := &Progress{Today: dayNum(q.Now.In(q.Loc)), First: -1, Last: -1, Span: Span{First: -1, Last: -1}}

	var games []*pgame
	var slab []pgame // the games in blocks, not one allocation each
	entries, meta := x.snapshot()
	p.Accounts = accountChoices(m, entries, meta.accounts)
	for _, e := range entries {
		if e.Broken || e.Facts == nil {
			continue
		}
		r := &e.Row
		white, ok := q.side(m, r)
		if !ok || r.Result == "*" || r.Ending == "aborted" || r.Ending == "noStart" {
			continue
		}
		rated := r.Rated != nil && *r.Rated
		skip := q.Speed != "" && r.Speed != q.Speed ||
			q.Rated == "yes" && !rated || q.Rated == "no" && rated ||
			q.Colour == "white" && !white || q.Colour == "black" && white
		if skip { // not shown, but it still counts for the span (which doesn't move with the filters)
			p.Span.add(gameDay(e, r, q.Loc))
			continue
		}
		if len(slab) == cap(slab) {
			slab = make([]pgame, 0, 1024)
		}
		slab = slab[:len(slab)+1]
		g := &slab[len(slab)-1]
		x.fillGame(g, e, r, white, q.Loc)
		p.Span.add(g.day)
		if !inDays(g.day, from, to) { // the same local day the charts show
			slab = slab[:len(slab)-1]
			continue
		}
		games = append(games, g)
	}
	slices.SortFunc(games, func(a, b *pgame) int {
		// early returns: cmp.Or would compare both strings every time
		if c := cmp.Compare(a.day, b.day); c != 0 {
			return c
		}
		if c := a.at.Compare(b.at); c != 0 {
			return c
		}
		if c := cmp.Compare(a.time, b.time); c != 0 {
			return c
		}
		return cmp.Compare(a.r.ID, b.r.ID)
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
	p.Milestones = milestones(games)
	p.Bots = bots(games)
	p.Brilliant, p.Mates = x.boards(games)
	return p
}

// fillGame makes g e's game from the player's side (white or black).
func (x *Index) fillGame(g *pgame, e *entry, r *Row, white bool, loc *time.Location) {
	*g = pgame{r: r, f: e.Facts, time: e.Time, white: white, day: -1, family: openings.Family(r.Opening)}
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
}

// gameDay is the day (in loc) a game was played: the same day fillGame gives it, -1 when unknown.
func gameDay(e *entry, r *Row, loc *time.Location) int {
	if t, err := time.Parse(time.RFC3339, e.Facts.At); err == nil {
		return dayNum(t.In(loc))
	} else if t, err := time.Parse("2006.01.02", r.Date); err == nil {
		return dayNum(t)
	}
	return -1
}

// add widens the span to take in a day (-1: none).
func (s *Span) add(day int) {
	if day < 0 {
		return
	}
	if s.First < 0 || day < s.First {
		s.First = day
	}
	if day > s.Last {
		s.Last = day
	}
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
