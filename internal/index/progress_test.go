package index

import (
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"ericscastle/internal/analysis"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// tg is a test game, written as a PGN by pgnOf: the moves as SAN, each with its clock (seconds, -1: none) and its
// Lichess eval ("" none).
type tg struct {
	id, white, black, result, date, utc, tc string
	wElo, bElo, wDiff, bDiff                int
	ending, account, rated                  string
	sans                                    []string
	clocks                                  []int
	evals                                   []string
}

func pgnOf(g tg) string {
	var b strings.Builder
	tag := func(k, v string) {
		if v != "" {
			fmt.Fprintf(&b, "[%s %q]\n", k, v)
		}
	}
	tag("Event", "Rated game")
	tag("Site", "https://lichess.org/"+strings.TrimPrefix(g.id, "li-"))
	tag("Date", g.date)
	tag("White", g.white)
	tag("Black", g.black)
	tag("Result", g.result)
	tag("UTCDate", g.date)
	tag("UTCTime", g.utc)
	if g.wElo > 0 {
		tag("WhiteElo", fmt.Sprint(g.wElo))
		tag("BlackElo", fmt.Sprint(g.bElo))
		tag("WhiteRatingDiff", fmt.Sprintf("%+d", g.wDiff))
		tag("BlackRatingDiff", fmt.Sprintf("%+d", g.bDiff))
	}
	tag("TimeControl", g.tc)
	tag("Variant", "Standard")
	tag("EricsCastleRated", g.rated)
	tag("EricsCastleEnding", g.ending)
	tag("EricsCastleSource", g.account)
	b.WriteString("\n")
	for i, s := range g.sans {
		if i%2 == 0 {
			fmt.Fprintf(&b, "%d. ", i/2+1)
		}
		b.WriteString(s + " ")
		var cmd []string
		if i < len(g.evals) && g.evals[i] != "" {
			cmd = append(cmd, "[%eval "+g.evals[i]+"]")
		}
		if i < len(g.clocks) && g.clocks[i] >= 0 {
			c := g.clocks[i]
			cmd = append(cmd, fmt.Sprintf("[%%clk %d:%02d:%02d]", c/3600, c/60%60, c%60))
		}
		if len(cmd) > 0 {
			b.WriteString("{ " + strings.Join(cmd, " ") + " } ")
		}
	}
	b.WriteString(g.result + "\n")
	return b.String()
}

var scholar = []string{"e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"}
var castles = []string{"e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O", "Nf6", "d3", "O-O", "Nc3", "d6"}

func parsed(t *testing.T, text string) (*pgn.Game, *pgn.Game) {
	t.Helper()
	h, errs := pgn.ParseHeaders(text)
	if len(h) == 0 {
		t.Fatalf("headers: %v", errs)
	}
	full, errs := pgn.Parse(text)
	if len(full) == 0 {
		t.Fatalf("parse: %v", errs)
	}
	return h[0], full[0]
}

func near(a, b float64) bool { return math.Abs(a-b) < 0.05 }

// The mate's piece comes from the move, not its first letter.
func TestMatePiece(t *testing.T) {
	for san, want := range map[string]string{
		"Qxf7#": "Q", "exd8=Q#": "Q", "d8=N#": "N", "O-O#": "R", "O-O-O#": "R", "e4#": "P", "Rxe8#": "R",
	} {
		if got := matePiece(san); got != want {
			t.Errorf("matePiece(%q) = %q, want %q", san, got, want)
		}
	}
}

func TestFactsFromLichess(t *testing.T) {
	g := tg{id: "li-scholar1", white: "me", black: "you", result: "1-0", date: "2026.03.01", utc: "10:00:00", tc: "60+0",
		wElo: 1500, bElo: 1480, wDiff: 6, bDiff: -6, ending: "checkmate", account: "lichess:me", rated: "true",
		sans: scholar, clocks: []int{60, 59, 58, 57, 50, 55, 49}, evals: []string{"0.25", "0.3", "0.2", "0.35", "0.3", "#1", ""}}
	h, full := parsed(t, pgnOf(g))
	if !HasEvals(h) {
		t.Fatal("HasEvals: no")
	}
	f := buildFacts(h, full, nil)
	if !slices.Equal(f.Open, scholar) || f.Mate != "Q" || f.At != "2026-03-01T10:00:00Z" || f.Evals != "lichess" {
		t.Errorf("facts %+v", f)
	}
	if f.White.Diff == nil || *f.White.Diff != 6 || f.Black.Diff == nil || *f.Black.Diff != -6 {
		t.Errorf("diffs %v %v", f.White.Diff, f.Black.Diff)
	}
	// the clocks: White used 0, 2, 8 and 1 s of 60 in moves 1–10; its lowest was 49 s
	if len(f.White.Spent) != Stretches || !near(f.White.Spent[0], 11.0/60) || f.White.Spent[1] != 0 || !near(*f.White.Low, 49.0/60) {
		t.Errorf("white clock %v %v", f.White.Spent, *f.White.Low)
	}
	if !near(f.Black.Spent[0], 5.0/60) {
		t.Errorf("black clock %v", f.Black.Spent)
	}
	// Chess.com writes a control with no increment as "60", not "60+0": the same clock facts
	g.tc = "60"
	h, full = parsed(t, pgnOf(g))
	if f60 := buildFacts(h, full, nil); !slices.Equal(f60.White.Spent, f.White.Spent) || f60.White.Low == nil || *f60.White.Low != *f.White.Low {
		t.Errorf(`"60": white clock %v %v`, f60.White.Spent, f60.White.Low)
	}
	// the win %: the mate is White's 100; Black's costliest move is 3... Nf6, in the opening
	if *f.End != 100 || *f.Win20 != 100 || *f.White.Hi != 100 || *f.Black.Lo != 0 || *f.Black.Hi > 50 {
		t.Errorf("wins end %v win20 %v, white hi %v, black %v–%v", *f.End, *f.Win20, *f.White.Hi, *f.Black.Lo, *f.Black.Hi)
	}
	if f.Black.Turn == nil || f.Black.Turn.Ply != 6 || f.Black.Turn.Phase != "opening" || f.Black.Turn.Loss < 40 {
		t.Errorf("black's turn %+v", f.Black.Turn)
	}
	// no analysis of ours: no labels
	if f.White.Moves != nil || f.Book != 0 {
		t.Errorf("labels without an analysis: %+v", f.White)
	}

	// castling, and a game with an eval missing in the middle (no win %)
	g2 := tg{id: "li-castles1", white: "me", black: "you", result: "1/2-1/2", date: "2026.03.02", tc: "180+2", sans: castles,
		evals: []string{"0.2", "0.2", "", "0.2"}}
	h, full = parsed(t, pgnOf(g2))
	f = buildFacts(h, full, nil)
	if f.White.Castled != 4 || f.White.Long || f.Black.Castled != 5 || f.Evals != "" || f.White.Spent != nil {
		t.Errorf("castles %+v", f)
	}
	if HasEvals(h) {
		t.Error("HasEvals with an eval missing")
	}
}

func TestFactsFromAnalysis(t *testing.T) {
	g := tg{id: "li-scholar2", white: "me", black: "you", result: "1-0", date: "2026.03.01", tc: "60+0", sans: scholar,
		clocks: []int{60, 59, 58, 57, 50, 2, 49}}
	h, full := parsed(t, pgnOf(g))
	labels := []string{analysis.Book, analysis.Book, analysis.Book, analysis.Good, analysis.Brilliant, analysis.Blunder, analysis.Best}
	a := &analysis.Analysis{Start: analysis.Point{Win: 52}}
	for i, l := range labels {
		w := 55.0
		if i >= 5 {
			w = 99
		}
		a.Plies = append(a.Plies, analysis.Ply{Ply: i + 1, Label: l, Win: w})
	}
	a.Plies[5].Loss = 44
	f := buildFacts(h, full, a)
	if f.Evals != "ours" || f.Book != 4 || f.BookW == nil || *f.BookW != 55 {
		t.Errorf("book %d %v, evals %q", f.Book, f.BookW, f.Evals)
	}
	if !slices.Equal(f.White.Brilliant, []int{5}) || f.White.Moves[0] != 4 || f.Black.Moves[0] != 3 || f.Black.Errs[0] != 1 || f.White.Errs[0] != 0 {
		t.Errorf("labels %+v / %+v", f.White, f.Black)
	}
	// Black's blunder came with 55 s of 60 on its clock (the clock before the move): the top bin
	if f.Black.ClockErrs[0] != 1 || f.Black.ClockMoves[0] != 3 || f.Black.Turn.Loss != 44 {
		t.Errorf("clock bins %v %v, turn %+v", f.Black.ClockMoves, f.Black.ClockErrs, f.Black.Turn)
	}
}

func TestLichessEval(t *testing.T) {
	for in, want := range map[string]int{"0.32": 32, "-1.5": -150, "#3": 9970, "#-2": -9980, "0": 0} {
		if got, ok := lichessEval(in); !ok || got != want {
			t.Errorf("%q: %d %v, want %d", in, got, ok, want)
		}
	}
	for _, bad := range []string{"", "x", "#", "NaN"} {
		if _, ok := lichessEval(bad); ok {
			t.Errorf("%q read", bad)
		}
	}
}

// progressLibrary is a store and index with "me"'s games: five on Lichess (as the account lichess:me), one by
// "friend" on Lichess, and one against the bot here.
func progressLibrary(t *testing.T) (*store.Store, *Index) {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	add := func(g tg) {
		if err := st.AddGame(g.id, []byte(pgnOf(g))); err != nil {
			t.Fatal(err)
		}
	}
	lm := func(id, white, black, result, date, utc, tc string, wElo, bElo, wd, bd int, ending string, sans []string, evals []string) tg {
		return tg{id: id, white: white, black: black, result: result, date: date, utc: utc, tc: tc, wElo: wElo, bElo: bElo,
			wDiff: wd, bDiff: bd, ending: ending, account: "lichess:me", rated: "true", sans: sans, evals: evals}
	}
	ev := []string{"0.25", "0.3", "0.2", "0.35", "0.3", "#1", ""}
	// a session on 1 March (UTC 22:40, 22:50, 23:05: the last is 2 March in Amsterdam), then 10 and 11 March
	add(lm("li-g1aaaaaa", "me", "rival", "1-0", "2026.03.01", "22:40:00", "180+0", 1500, 1600, 8, -8, "checkmate", scholar, ev))
	add(lm("li-g2aaaaaa", "rival", "me", "1-0", "2026.03.01", "22:50:00", "180+0", 1592, 1508, 6, -6, "resignation", castles, nil))
	add(lm("li-g3aaaaaa", "me", "rival", "0-1", "2026.03.01", "23:05:00", "180+0", 1502, 1598, -5, 5, "time", castles, nil))
	add(lm("li-g4aaaaaa", "me", "other", "1/2-1/2", "2026.03.10", "12:00:00", "600+0", 1700, 1700, 0, 0, "repetition", castles, nil))
	cas := lm("li-g5aaaaaa", "other", "me", "0-1", "2026.03.11", "12:00:00", "600+0", 1800, 1697, -9, 9, "resignation", castles, nil)
	cas.rated = "false"
	add(cas)
	add(tg{id: "li-g6aaaaaa", white: "friend", black: "rival", result: "1-0", date: "2026.03.01", utc: "09:00:00", tc: "180+0",
		account: "lichess:friend", rated: "true", ending: "checkmate", sans: scholar, wElo: 1400, bElo: 1600})
	ps := store.PlayState{White: "me", Black: "Stockfish (1500)", Opponent: "bot", Bot: &store.Bot{Elo: 1500, Side: "black"},
		Moves: []string{"e2e4", "e7e5"}, Started: "2026-03-12T10:00:00Z"}
	if _, err := st.FinishPlayBy(ps, "0-1", "resignation", "Stockfish 19"); err != nil {
		t.Fatal(err)
	}
	if err := st.AddPlayer(store.Player{Site: "lichess", Name: "me", Auto: true}); err != nil {
		t.Fatal(err)
	}
	x := New(st)
	if err := x.Load(); err != nil {
		t.Fatal(err)
	}
	return st, x
}

func TestProgress(t *testing.T) {
	_, x := progressLibrary(t)
	ams, _ := time.LoadLocation("Europe/Amsterdam")
	now := time.Date(2026, 3, 20, 12, 0, 0, 0, time.UTC)
	q := ProgressQuery{Names: []string{"me"}, Loc: ams, Now: now}
	p := x.Progress(q)

	// whose games: you, the accounts (with games or in Live sync), the games played here
	var keys []string
	for _, a := range p.Accounts {
		keys = append(keys, fmt.Sprintf("%s:%d", a.Key, a.Games))
	}
	if !slices.Equal(keys, []string{":6", "lichess:me:5", "lichess:friend:1", "local:1"}) {
		t.Errorf("accounts %v", keys)
	}
	if p.Games != 6 || p.Wins != 2 || p.Draws != 1 || p.Losses != 3 {
		t.Errorf("results %d %d/%d/%d", p.Games, p.Wins, p.Draws, p.Losses)
	}
	// streaks: W L L D W L, oldest first
	if p.Streaks.Current.Kind != "loss" || p.Streaks.Current.N != 1 || p.Streaks.Win.N != 1 || p.Streaks.LossLongest.N != 2 || p.Streaks.Unbeaten.N != 2 {
		t.Errorf("streaks %+v", p.Streaks)
	}
	// days in Amsterdam: the session's last game is on 2 March there
	if len(p.Days) != 5 || p.Days[0][1] != 2 || p.Days[1][1] != 1 || p.Days[1][4] != 1 {
		t.Errorf("days %v", p.Days)
	}
	if c := p.Punch[6][23]; c.G != 2 || c.S != 1 { // Sunday 23:00 in Amsterdam (22:00 UTC): a win and a loss
		t.Errorf("punch Sunday 23h %+v", c)
	}
	// the session: three games, the second after a win (the tilt sentence reads only a win and two losses)
	if p.Sessions.After["win"].G != 1 || p.Sessions.After["losses"].G != 0 || len(p.Sessions.After) > 2 || p.Sessions.Fatigue[2].G != 1 {
		t.Errorf("sessions %+v", p.Sessions)
	}
	// the rating: blitz and rapid on Lichess, each its own series, the day's last rating after its game (1 March
	// ends on 1502 after a win and a loss)
	if len(p.Ratings) != 2 || p.Ratings[0].Key != "lichess:blitz" || p.Ratings[0].Games != 3 || p.Ratings[0].Current != 1497 ||
		p.Ratings[0].Peak.Rating != 1502 || p.Ratings[1].Current != 1706 {
		t.Errorf("ratings %+v", p.Ratings)
	}
	if p.Ratings[0].Drop == nil || p.Ratings[0].Drop.From.Rating != 1502 || p.Ratings[0].Drop.Recovered != -1 {
		t.Errorf("drop %+v", p.Ratings[0].Drop)
	}
	// openings: a tree per side (the game here is one of White's)
	if p.Openings.White.G != 4 || p.Openings.White.Kids[0].SAN != "e4" || p.Openings.Black.G != 2 {
		t.Errorf("tree %+v / %+v", p.Openings.White, p.Openings.Black)
	}
	// opponents: the expected score's bins, rivals (the bot isn't one), upsets
	if p.Rivals.Top[0].Name != "rival" || p.Rivals.Top[0].G != 3 || p.Rivals.Top[0].Last != "wll" {
		t.Errorf("rivals %+v", p.Rivals.Top)
	}
	if len(p.Upsets.Best) != 2 || p.Upsets.Best[0].ID != "li-g5aaaaaa" || len(p.Upsets.Worst) != 2 {
		t.Errorf("upsets %+v", p.Upsets)
	}
	// decided: one game with win % (Lichess's)
	if p.Flow.N != 1 || p.Flow.At20["winning"][0] != 1 || p.Coverage.Lichess != 1 || p.Autopsy.Unknown != 3 {
		t.Errorf("flow %+v, coverage %+v, autopsy %+v", p.Flow, p.Coverage, p.Autopsy)
	}
	if p.Habits.Short != 4 || p.Habits.Mates["Q"] != 1 {
		t.Errorf("habits %+v", p.Habits)
	}
	if p.Milestones[0].Kind != "first" || p.Milestones[1].Kind != "firstWin" {
		t.Errorf("milestones %+v", p.Milestones)
	}
	for _, m := range p.Milestones {
		if m.Kind == "bot" {
			t.Errorf("a bot milestone with no engine beaten: %+v", m)
		}
	}
	if len(p.Mates) != 1 || p.Mates[0].SAN != "Qxf7#" || p.Mates[0].Piece != "Q" || !strings.HasPrefix(p.Mates[0].FEN, "r1bqkb1r/pppp1Qpp") {
		t.Errorf("mates %+v", p.Mates)
	}

	// filters: an account (its player's side, whoever's names), a speed, rated, a side, dates
	for _, c := range []struct {
		q    ProgressQuery
		want int
	}{
		{ProgressQuery{Account: "lichess:me"}, 5},
		{ProgressQuery{Account: "lichess:friend"}, 1},
		{ProgressQuery{Account: "local", Names: []string{"me"}}, 1},
		{ProgressQuery{Names: []string{"me"}, Speed: "rapid"}, 2},
		{ProgressQuery{Names: []string{"me"}, Rated: "yes"}, 4},
		{ProgressQuery{Names: []string{"me"}, Rated: "no"}, 2}, // the casual one and the game here
		{ProgressQuery{Names: []string{"me"}, Colour: "black"}, 2},
		{ProgressQuery{Names: []string{"me"}, From: "2026-03-10", To: "2026-03-11"}, 2},
		// dates are the browser's days, as the charts show them: g3 is 1 March 23:05 UTC, 2 March in Amsterdam
		{ProgressQuery{Names: []string{"me"}, Loc: ams, From: "2026-03-01", To: "2026-03-01"}, 2},
		{ProgressQuery{Names: []string{"me"}, Loc: ams, From: "2026-03-02", To: "2026-03-02"}, 1},
		{ProgressQuery{Names: []string{"me"}, Loc: ams, To: "2026-03-01"}, 2},
		{ProgressQuery{Names: []string{"me"}, Loc: ams, From: "2026-03-02"}, 4},
		{ProgressQuery{}, 1}, // no names: only the game played here is yours
	} {
		if got := x.Progress(c.q).Games; got != c.want {
			t.Errorf("%+v: %d games, want %d", c.q, got, c.want)
		}
	}
	if p := x.Progress(ProgressQuery{Account: "lichess:friend"}); p.Wins != 1 || p.Openings.White.G != 1 {
		t.Errorf("friend's side %+v", p)
	}
}

// The span is the date slider's domain: the days of all the account's games, which the date filter and the other
// filters (speed, rated, side) must not move, or the slider's ends would jump to the chosen dates as it is dragged.
func TestProgressSpanIgnoresFilters(t *testing.T) {
	_, x := progressLibrary(t)
	ams, _ := time.LoadLocation("Europe/Amsterdam")
	now := time.Date(2026, 3, 20, 12, 0, 0, 0, time.UTC)
	day := func(s string) int { return dayOf(s) }
	base := ProgressQuery{Names: []string{"me"}, Loc: ams, Now: now}
	want := Span{First: day("2026-03-01"), Last: day("2026-03-12")}
	if p := x.Progress(base); p.Span != want {
		t.Fatalf("span %+v, want %+v", p.Span, want)
	}
	for name, q := range map[string]ProgressQuery{
		"from":                  {From: "2026-03-10"},
		"to":                    {To: "2026-03-02"},
		"window":                {From: "2026-03-10", To: "2026-03-11"},
		"nothing in the window": {From: "2030-01-01"},
		"speed":                 {Speed: "rapid"},
		"rated":                 {Rated: "no"},
		"colour":                {Colour: "black"},
		"all":                   {Speed: "blitz", Rated: "yes", Colour: "white", From: "2026-03-01", To: "2026-03-01"},
	} {
		q.Names, q.Loc, q.Now = base.Names, base.Loc, base.Now
		p := x.Progress(q)
		if p.Span != want {
			t.Errorf("%s: span %+v, want %+v", name, p.Span, want)
		}
		// First and Last still follow the filters (the charts' own range)
		if name == "window" && (p.First != day("2026-03-10") || p.Last != day("2026-03-11")) {
			t.Errorf("window: first/last %d/%d", p.First, p.Last)
		}
	}
	// another account has its own span; the filters still don't move it
	friend := x.Progress(ProgressQuery{Account: "lichess:friend", Speed: "rapid", Loc: ams, Now: now})
	if d := day("2026-03-01"); friend.Games != 0 || friend.Span != (Span{First: d, Last: d}) {
		t.Errorf("friend %d games, span %+v", friend.Games, friend.Span)
	}
	// no games at all: -1, not 0 (1970)
	if p := x.Progress(ProgressQuery{Account: "lichess:nobody", Loc: ams, Now: now}); p.Span != (Span{First: -1, Last: -1}) {
		t.Errorf("empty span %+v", p.Span)
	}
}

// A game between two people here: neither side is an engine, so with neither name yours mySide says both are
// (Rule 54's "both in a game for two"), and Progress leaves it out of "you" (Rule 60) with the account tabs' counts
// agreeing with the games they show.
func TestProgressTwoPlayerLocalGame(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ps := store.PlayState{White: "me", Black: "friend", Opponent: "friend",
		Moves: []string{"e2e4", "e7e5"}, Started: "2026-03-12T10:00:00Z"}
	if _, err := st.FinishPlay(ps, "1-0", "resignation"); err != nil {
		t.Fatal(err)
	}
	x := New(st)
	if err := x.Load(); err != nil {
		t.Fatal(err)
	}
	page := x.Query(Query{Limit: 100})
	if page.Total != 1 {
		t.Fatalf("library: %d games, want 1", page.Total)
	}
	if r := page.Rows[0]; !r.Mine || r.You != "both" {
		t.Fatalf("library row: mine %v, you %q", r.Mine, r.You)
	}
	m := newMatcher(Query{})
	if w, b := m.mySide(&page.Rows[0]); !w || !b {
		t.Errorf("mySide = %v %v, want both", w, b)
	}
	p := x.Progress(ProgressQuery{})
	if p.Games != 0 {
		t.Errorf("you: %d games, want 0 (a game for two is left out)", p.Games)
	}
	local := x.Progress(ProgressQuery{Account: "local"})
	if local.Games != 0 {
		t.Errorf("local: %d games, want 0", local.Games)
	}
	// the account choices are the tabs' counts, built from the same side rule as the answer (R2-03)
	for _, ans := range []*Progress{p, local} {
		for _, a := range ans.Accounts {
			if (a.Key == "" || a.Key == "local") && a.Games != 0 {
				t.Errorf("account %q counts %d games the tab doesn't show", a.Key, a.Games)
			}
		}
	}
}

func TestParseProgressQuery(t *testing.T) {
	for params, ok := range map[string]bool{
		"":                                      true,
		"account=local":                         true,
		"account=Lichess:Z_SL&speed=blitz":      true,
		"account=chesscom:erik&rated=no":        true,
		"colour=white&from=2025-01-01":          true,
		"account=elsewhere:x":                   false,
		"account=lichess:":                      false,
		"speed=fast":                            false,
		"rated=maybe":                           false,
		"colour=green":                          false,
		"to=yesterday":                          false,
		"tz=Not/AZone":                          true, // UTC
		"tz=Europe/Amsterdam&account=lichess:a": true,
	} {
		v, _ := url.ParseQuery(params)
		q, err := ParseProgressQuery(v)
		if (err == nil) != ok {
			t.Errorf("%q: %v", params, err)
		}
		if ok && q.Loc == nil {
			t.Errorf("%q: no zone", params)
		}
	}
	v, _ := url.ParseQuery("account=Lichess:Z_SL&tz=Europe/Amsterdam")
	if q, _ := ParseProgressQuery(v); q.Account != "lichess:z_sl" || q.Loc.String() != "Europe/Amsterdam" {
		t.Errorf("%+v", q)
	}
}

// The clock bins index both sides' slices: one side having them isn't enough.
func TestClockBinsNeedBothSides(t *testing.T) {
	nb := len(ClockBins) + 1
	g := &pgame{
		r:  &Row{ID: "g"},
		f:  &Facts{},
		me: &SideFacts{Spent: make([]float64, Stretches), ClockMoves: make([]int, nb), ClockErrs: make([]int, nb)},
		op: &SideFacts{Spent: make([]float64, Stretches)},
	}
	p := &Progress{}
	p.clock([]*pgame{g}) // must not panic on the opponent's missing bins
	if !slices.Equal(p.Clock.Moves, make([]int, nb)) {
		t.Errorf("moves %v", p.Clock.Moves)
	}
}

// The year in review indexes the openings' table: with no opening family it is [] in the JSON, never null.
func TestOpeningsTableIsEmptySlice(t *testing.T) {
	b, err := json.Marshal(openingsOf(nil))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"table":[]`) {
		t.Errorf("openings JSON %s", b)
	}
}

func TestEras(t *testing.T) {
	// a month's climb of 10 a day, then a month's slump, then a flat month
	var pts [][2]int
	r := 1500
	for d := range 90 {
		switch {
		case d < 30:
			r += 10
		case d < 60:
			r -= 10
		}
		pts = append(pts, [2]int{20000 + d, r})
	}
	es := eras(pts, nil)
	var kinds []string
	for _, e := range es {
		kinds = append(kinds, e.Kind)
	}
	if !slices.Equal(kinds, []string{"climb", "slump", "plateau"}) || es[0].From != 20000 || es[2].To != 20089 {
		t.Errorf("eras %+v", es)
	}
	if eras(pts[:5], nil) != nil {
		t.Error("eras of five days")
	}
	if d := drop(pts); d == nil || d.From.Rating != 1800 || d.To.Rating != 1500 || d.Recovered != -1 {
		t.Errorf("drop %+v", d)
	}
}

// The strongest engine you've beaten is one milestone: the first win against the strongest, by Elo or by level.
func TestBotMilestone(t *testing.T) {
	game := func(id string, day int, res int, elo, level int) *pgame {
		return &pgame{r: &Row{ID: id}, f: &Facts{}, me: &SideFacts{}, day: day, res: res, opp: "Stockfish", oppBot: true, oppElo: elo, oppLvl: level}
	}
	games := []*pgame{
		game("a", 1, 1, 1480, 0), // beaten at 1500
		game("b", 2, -1, 2000, 0),
		game("c", 3, 1, 1920, 0), // 1900: the strongest beaten
		game("d", 4, 1, 1880, 0), // 1900 again: the first win keeps it
		game("e", 5, 1, 0, 3),    // level 3 = 900
	}
	var got []Milestone
	for _, m := range milestones(games) {
		if m.Kind == "bot" {
			got = append(got, m)
		}
	}
	if len(got) != 1 || got[0].ID != "c" || got[0].N != 1900 || got[0].Level != 0 || got[0].Opp != "Stockfish" {
		t.Errorf("by Elo: %+v", got)
	}
	got = nil
	for _, m := range milestones([]*pgame{game("x", 1, 1, 0, 8), game("y", 2, 1, 2300, 0)}) {
		if m.Kind == "bot" {
			got = append(got, m)
		}
	}
	if len(got) != 1 || got[0].ID != "x" || got[0].Level != 8 || got[0].N != 0 {
		t.Errorf("by level: %+v", got) // level 8 is 2400 on the engines' scale: over 2300
	}
}
