package search

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/chesscom"
	"ericscastle/internal/explorer"
	"ericscastle/internal/lichess"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
	"ericscastle/internal/syncer"
)

// fakeLichess is Lichess with Z_sl's games in memory, newest first. It narrows by Since and Until only, so the
// search's own checks are what's tested; the options it was asked with are kept.
type fakeLichess struct {
	mu        sync.Mutex
	games     []lichess.Synced
	opts      []lichess.GamesOptions
	exports   [][]string // the id lists ExportIDs was asked for
	exportErr error
	onWait    func(time.Duration)
	wait429   bool
	block     chan struct{} // not nil: the stream holds after its first game until ctx ends
}

func (f *fakeLichess) ExportIDs(ctx context.Context, ids []string, fn func(lichess.Synced) error) error {
	f.mu.Lock()
	f.exports = append(f.exports, slices.Clone(ids))
	byID := map[string]lichess.Synced{}
	for _, g := range f.games {
		byID[g.ID] = g
	}
	err := f.exportErr
	f.mu.Unlock()
	if err != nil {
		return err
	}
	for _, id := range ids {
		if g, ok := byID[id]; ok {
			if err := fn(g); err != nil {
				return err
			}
		}
	}
	return nil
}

func (f *fakeLichess) User(ctx context.Context, name string) (lichess.Profile, error) {
	return lichess.Profile{Name: "Z_sl"}, nil
}

func (f *fakeLichess) Games(ctx context.Context, user string, opt lichess.GamesOptions, fn func(lichess.Synced) error) error {
	f.mu.Lock()
	f.opts = append(f.opts, opt)
	f.mu.Unlock()
	if !strings.EqualFold(user, "z_sl") {
		return lichess.ErrNoPlayer
	}
	if f.wait429 {
		f.onWait(time.Minute)
	}
	for _, g := range f.games {
		if opt.Since > 0 && g.CreatedAt < opt.Since || opt.Until > 0 && g.CreatedAt > opt.Until {
			continue
		}
		if err := fn(g); err != nil {
			return err
		}
		if f.block != nil {
			close(f.block)
			<-ctx.Done()
			return ctx.Err()
		}
	}
	return nil
}

// lichessGame is a game as the Lichess client gives it: id, createdAt (a day of December 2026), its PGN with the
// sync's tags.
func lichessGame(id string, day int, white, black string, welo, belo int, tc string, rated bool, moves string) lichess.Synced {
	at := time.Date(2026, 12, day, 12, 0, 0, 0, time.UTC)
	text := fmt.Sprintf("[Event \"Rated game\"]\n[Site \"https://lichess.org/%s\"]\n[Date \"%s\"]\n[White \"%s\"]\n[Black \"%s\"]\n"+
		"[Result \"1-0\"]\n[UTCDate \"%s\"]\n[WhiteElo \"%d\"]\n[BlackElo \"%d\"]\n[TimeControl \"%s\"]\n[EricsCastleRated \"%v\"]\n"+
		"[EricsCastleSource \"lichess:z_sl\"]\n\n%s 1-0\n", id, at.Format("2006.01.02"), white, black, at.Format("2006.01.02"), welo, belo, tc, rated, moves)
	return lichess.Synced{ID: id, CreatedAt: at.UnixMilli(), PGN: text}
}

type harness struct {
	st       *store.Store
	s        *Searcher
	li       *fakeLichess
	cc       *fakeChessCom
	explorer func(ctx context.Context, q explorer.Query) (explorer.Result, error)
	masters  func(ctx context.Context, id string) (string, error)
	mu       sync.Mutex
	states   []State
	done     chan State
	held     []string
	released int
	paused   string
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	h := &harness{st: st, li: &fakeLichess{}, cc: &fakeChessCom{}, done: make(chan State, 10)}
	h.s = New(Options{
		Store: st,
		Clients: syncer.Clients{
			Lichess: func(w func(time.Duration)) syncer.Lichess {
				h.li.onWait = w
				return h.li
			},
			ChessCom: func(func(time.Duration)) syncer.ChessCom { return h.cc },
		},
		Hold: func(ctx context.Context, site string) (func(), error) {
			h.mu.Lock()
			h.held = append(h.held, site)
			h.mu.Unlock()
			return func() {
				h.mu.Lock()
				h.released++
				h.mu.Unlock()
			}, nil
		},
		Paused: func(site string) string { return h.paused },
		Explorer: func(ctx context.Context, q explorer.Query) (explorer.Result, error) {
			if h.explorer == nil {
				return explorer.Result{}, errors.New("no explorer")
			}
			return h.explorer(ctx, q)
		},
		MastersPGN: func(ctx context.Context, id string) (string, error) {
			if h.masters == nil {
				return "", errors.New("no masters PGN")
			}
			return h.masters(ctx, id)
		},
		OnState: func(s State) {
			h.states = append(h.states, s) // the searcher's lock is held
			if s.Final() {
				h.done <- s
			}
		},
	})
	t.Cleanup(h.s.Close)
	return h
}

func (h *harness) search(t *testing.T, p Params) (State, []Result) {
	t.Helper()
	if _, err := h.s.Start(p); err != nil {
		t.Fatal(err)
	}
	st := h.wait(t)
	_, res, _ := h.s.Get(0)
	return st, res
}

func (h *harness) wait(t *testing.T) State {
	t.Helper()
	select {
	case s := <-h.done:
		return s
	case <-time.After(10 * time.Second):
		t.Fatal("no final state")
		return State{}
	}
}

func ids(res []Result) []string {
	var out []string
	for _, r := range res {
		out = append(out, r.ID)
	}
	return out
}

func fenAfter(t *testing.T, moves string) string {
	t.Helper()
	pos, _ := pgn.Position("")
	for _, san := range strings.Fields(moves) {
		m, err := pgn.DecodeSAN(pos, san)
		if err != nil {
			t.Fatal(err)
		}
		pos = pos.Update(m)
	}
	return pgn.FEN(pos)
}

func lichessFixture(h *harness) {
	h.li.games = []lichess.Synced{ // newest first
		lichessGame("game0005", 20, "Z_sl", "Anna", 2010, 1800, "180+0", true, "1. Nf3 d6 2. e4 c5"), // the Sicilian by transposition
		lichessGame("game0004", 18, "Bob", "Z_sl", 2100, 1990, "600+0", false, "1. d4 d5 2. c4 e6"),
		{ID: "game0003", CreatedAt: time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC).UnixMilli(), Skip: "variant"},
		lichessGame("game0002", 10, "Z_sl", "Bob", 1940, 2050, "180+2", true, "1. e4 c5 2. Nf3 d6"),
		lichessGame("game0001", 2, "Anna", "z_sl", 1700, 1960, "60+0", true, "1. e4 e5"),
	}
}

func TestLichessSearch(t *testing.T) {
	h := newHarness(t)
	lichessFixture(h)
	h.paused = "Z_sl"
	h.st.AddGame("li-game0002", []byte(h.li.games[3].PGN))

	// everything: newest first, the variant looked at but not found
	st, res := h.search(t, Params{Site: store.Lichess, User: "z_sl"})
	if st.State != StateDone || st.Scanned != 5 || st.Matched != 4 || st.ID != 1 || st.Paused != "Z_sl" || st.Capped ||
		!slices.Equal(ids(res), []string{"li-game0005", "li-game0004", "li-game0002", "li-game0001"}) {
		t.Fatalf("all: %+v %v", st, ids(res))
	}
	if !st.Reached.Equal(time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)) || st.Finished.IsZero() || st.Started.IsZero() {
		t.Errorf("reached %v", st)
	}
	if res[2].InLibrary == false || res[0].InLibrary || res[0].Speed != "blitz" || res[0].ECO == "" || res[0].Source != "lichess" || res[0].Account != "lichess:z_sl" {
		t.Errorf("rows: %+v", res[:3])
	}
	if o := h.li.opts[0]; !o.Desc || o.Since != 0 || o.Until != 0 || o.Rated != nil || o.Perfs != nil || o.Vs != "" {
		t.Errorf("asked Lichess for %+v", o)
	}
	if !slices.Equal(h.held, []string{store.Lichess}) || h.released != 1 {
		t.Errorf("held %v, released %d", h.held, h.released)
	}
	if text, r, ok := h.s.Game("li-game0004"); !ok || text != h.li.games[1].PGN || r.Black != "Z_sl" {
		t.Errorf("Game: %v %q", ok, text)
	}
	if _, _, ok := h.s.Game("li-game0003"); ok {
		t.Error("the variant is a result")
	}

	// the position after 1. e4 c5 2. Nf3 d6, reached by either order
	_, res = h.search(t, Params{Site: store.Lichess, User: "Z_sl", FEN: fenAfter(t, "e4 c5 Nf3 d6")})
	if !slices.Equal(ids(res), []string{"li-game0005", "li-game0002"}) {
		t.Errorf("FEN: %v", ids(res))
	}
	// the opening as the library's filter: words, or an ECO prefix
	if _, res = h.search(t, Params{Site: store.Lichess, User: "Z_sl", Opening: "sicilian"}); !slices.Equal(ids(res), []string{"li-game0005", "li-game0002"}) {
		t.Errorf("opening sicilian: %v", ids(res))
	}
	if _, res = h.search(t, Params{Site: store.Lichess, User: "Z_sl", Opening: "d"}); !slices.Equal(ids(res), []string{"li-game0004"}) {
		t.Errorf("opening D: %v", ids(res))
	}
	// the player's rating, whichever side they had, and the opponent's
	if _, res = h.search(t, Params{Site: store.Lichess, User: "Z_sl", Rating: Range{Min: 1950, Max: 2000}}); !slices.Equal(ids(res), []string{"li-game0004", "li-game0001"}) {
		t.Errorf("rating 1950–2000: %v", ids(res))
	}
	if _, res = h.search(t, Params{Site: store.Lichess, User: "Z_sl", OppRating: Range{Min: 2000}}); !slices.Equal(ids(res), []string{"li-game0004", "li-game0002"}) {
		t.Errorf("opponent 2000+: %v", ids(res))
	}

	// speeds, rated, opponent and dates go to Lichess too, and are checked here
	h.li.opts = nil
	st, res = h.search(t, Params{Site: store.Lichess, User: "Z_sl", Speeds: []string{"blitz", "ultrabullet", "untimed"}, Rated: "rated",
		Opponent: "bob", From: "2026-12-03", To: "2026-12-18"})
	if !slices.Equal(ids(res), []string{"li-game0002"}) || st.Scanned != 3 {
		t.Errorf("narrowed: %v %+v", ids(res), st)
	}
	o := h.li.opts[0]
	if !o.Desc || o.Rated == nil || !*o.Rated || o.Vs != "bob" || !slices.Equal(o.Perfs, []string{"blitz", "ultraBullet"}) ||
		o.Since != time.Date(2026, 12, 3, 0, 0, 0, 0, time.UTC).UnixMilli() || o.Until != time.Date(2026, 12, 19, 0, 0, 0, 0, time.UTC).UnixMilli()-1 {
		t.Errorf("asked Lichess for %+v", o)
	}
	// untimed only: Lichess has none, so it isn't asked
	h.li.opts = nil
	if st, res = h.search(t, Params{Site: store.Lichess, User: "Z_sl", Speeds: []string{"untimed"}}); st.State != StateDone || len(res) != 0 || len(h.li.opts) != 0 {
		t.Errorf("untimed: %+v %v", st, h.li.opts)
	}
	if st.ID != 8 {
		t.Errorf("id %d", st.ID)
	}
}

func TestLichessSearchErrorsAndWaits(t *testing.T) {
	h := newHarness(t)
	lichessFixture(h)
	st, _ := h.search(t, Params{Site: store.Lichess, User: "nobody"})
	if st.State != StateError || st.Err == nil || st.Err.Error() != "There's no Lichess player called “nobody”." {
		t.Fatalf("no player: %+v %v", st, st.Err)
	}
	h.li.wait429 = true
	st, _ = h.search(t, Params{Site: store.Lichess, User: "Z_sl"})
	if st.State != StateDone || st.Matched != 4 || !st.WaitUntil.IsZero() {
		t.Fatalf("after a wait: %+v", st)
	}
	waited := slices.IndexFunc(h.states, func(s State) bool { return s.ID == 2 && s.State == StateWaiting && !s.WaitUntil.IsZero() })
	ran := slices.IndexFunc(h.states, func(s State) bool { return s.ID == 2 && s.State == StateRunning && s.Scanned == 1 })
	if waited < 0 || ran < waited {
		t.Errorf("states: %+v", h.states)
	}
}

// A new search stops the one running (its results go); Stop keeps the results, cancelled.
func TestStartStopsTheOneBefore(t *testing.T) {
	h := newHarness(t)
	lichessFixture(h)
	h.li.block = make(chan struct{})
	if _, err := h.s.Start(Params{Site: store.Lichess, User: "Z_sl"}); err != nil {
		t.Fatal(err)
	}
	<-h.li.block
	h.li.block = nil
	st, res := h.search(t, Params{Site: store.Lichess, User: "Z_sl", Opening: "sicilian"})
	if st.ID != 2 || !slices.Equal(ids(res), []string{"li-game0005", "li-game0002"}) {
		t.Fatalf("second: %+v %v", st, ids(res))
	}
	for _, s := range h.states {
		if s.ID == 1 && s.Final() {
			t.Errorf("the replaced search said %+v", s)
		}
	}
	if h.released != 2 {
		t.Errorf("released %d holds", h.released)
	}

	h.li.block = make(chan struct{})
	h.s.Start(Params{Site: store.Lichess, User: "Z_sl"})
	<-h.li.block
	h.s.Stop()
	st = h.wait(t)
	cur, res, ok := h.s.Get(0)
	if st.State != StateCancelled || !ok || cur.State != StateCancelled || len(res) != 1 || res[0].ID != "li-game0005" {
		t.Fatalf("stopped: %+v %v", cur, ids(res))
	}
	if _, more, _ := h.s.Get(1); len(more) != 0 || more == nil {
		t.Errorf("offset 1: %v", more)
	}
	h.s.MarkInLibrary([]string{"li-game0005"})
	if _, res, _ := h.s.Get(0); !res[0].InLibrary {
		t.Error("MarkInLibrary")
	}
}

func TestCapped(t *testing.T) {
	h := newHarness(t)
	for i := range MaxResults + 5 {
		g := lichessGame(fmt.Sprintf("g%07d", i), 1, "Z_sl", "x", 1500, 1500, "180+0", true, "1. e4 e5")
		g.CreatedAt -= int64(i) // newest first
		h.li.games = append(h.li.games, g)
	}
	st, res := h.search(t, Params{Site: store.Lichess, User: "Z_sl"})
	if st.State != StateDone || !st.Capped || st.Matched != MaxResults || len(res) != MaxResults || st.Scanned != MaxResults {
		t.Fatalf("capped: %+v %d", st, len(res))
	}
}

func TestCheck(t *testing.T) {
	ok := Params{Site: store.Lichess, User: " Z_sl ", Speeds: []string{"Blitz", "blitz"}, From: "2026-01-01", To: "2026-01-01", FEN: pgn.StartFEN}
	p, err := Check(ok)
	if err != nil || p.User != "Z_sl" || !slices.Equal(p.Speeds, []string{"blitz"}) {
		t.Fatalf("ok: %+v %v", p, err)
	}
	if p, _ := Check(Params{Site: store.ChessCom, User: "eric"}); p.Speeds == nil {
		t.Error("speeds null")
	}
	for name, p := range map[string]Params{
		"no user":      {Site: store.Lichess},
		"bad user":     {Site: store.Lichess, User: "a b"},
		"bad site":     {Site: "fics", User: "x"},
		"bad date":     {Site: store.Lichess, User: "x", From: "2026/01/01"},
		"from > to":    {Site: store.Lichess, User: "x", From: "2026-02-01", To: "2026-01-31"},
		"bad speed":    {Site: store.Lichess, User: "x", Speeds: []string{"hyper"}},
		"bad rated":    {Site: store.Lichess, User: "x", Rated: "yes"},
		"bad opponent": {Site: store.Lichess, User: "x", Opponent: "../x"},
		"min > max":    {Site: store.Lichess, User: "x", Rating: Range{Min: 2000, Max: 1000}},
		"negative":     {Site: store.Lichess, User: "x", OppRating: Range{Min: -1}},
		"bad FEN":      {Site: store.Lichess, User: "x", FEN: "8/8/8/8/8/8/8/8 w - - 0 1"},
	} {
		if _, err := Check(p); !errors.Is(err, store.ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	h := newHarness(t)
	if _, err := h.s.Start(Params{Site: store.Lichess}); err == nil {
		t.Error("Start without a user")
	}
	if _, _, ok := h.s.Get(0); ok {
		t.Error("a search before any")
	}
}

// fakeChessCom is Chess.com with eric's months in memory.
type fakeChessCom struct {
	mu      sync.Mutex
	months  map[chesscom.Month][]chesscom.Game
	fetched []chesscom.Month
	events  []string
}

func (f *fakeChessCom) Profile(ctx context.Context, user string) (chesscom.Profile, error) {
	return chesscom.Profile{Name: "eric"}, nil
}

func (f *fakeChessCom) Archives(ctx context.Context, user string) ([]chesscom.Month, error) {
	if user != "eric" {
		return nil, chesscom.ErrNoPlayer
	}
	var out []chesscom.Month
	for m := range f.months {
		out = append(out, m)
	}
	slices.SortFunc(out, func(a, b chesscom.Month) int { return monthNo(a) - monthNo(b) })
	return out, nil
}

func (f *fakeChessCom) Games(ctx context.Context, user string, m chesscom.Month) ([]chesscom.Game, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.fetched = append(f.fetched, m)
	return f.months[m], nil
}

func (f *fakeChessCom) EventName(ctx context.Context, g chesscom.Game) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.events = append(f.events, g.Tournament)
	return "Titled Tuesday", nil
}

func ccGame(n int, m chesscom.Month, day int, tc string, rated bool, opp, tournament string) chesscom.Game {
	end := time.Date(m.Year, time.Month(m.Month), day, 12, 0, n, 0, time.UTC)
	return chesscom.Game{
		URL: fmt.Sprintf("https://www.chess.com/game/live/%d", n), Rules: "chess", TimeControl: tc, Rated: rated,
		EndTime: end.Unix(),
		PGN: fmt.Sprintf("[Event \"Live Chess\"]\n[Date \"%s\"]\n[White \"eric\"]\n[Black \"%s\"]\n[WhiteElo \"1500\"]\n[BlackElo \"1600\"]\n"+
			"[TimeControl \"%s\"]\n[Link \"https://www.chess.com/game/live/%d\"]\n[Result \"1-0\"]\n\n1. d4 d5 1-0", end.Format("2006.01.02"), opp, tc, n),
		White:      chesscom.Player{Username: "eric", Result: "win"},
		Black:      chesscom.Player{Username: opp, Result: "resigned"},
		Tournament: tournament,
	}
}

func TestChessComSearch(t *testing.T) {
	h := newHarness(t)
	aug, sep, oct, nov := chesscom.Month{Year: 2026, Month: 8}, chesscom.Month{Year: 2026, Month: 9}, chesscom.Month{Year: 2026, Month: 10}, chesscom.Month{Year: 2026, Month: 11}
	tt := "https://api.chess.com/pub/tournament/titled-tuesday-1"
	h.cc.months = map[chesscom.Month][]chesscom.Game{ // each in the order it ended
		aug: {ccGame(1, aug, 20, "180", true, "anna", "")},
		sep: {ccGame(2, sep, 10, "180", true, "anna", ""), ccGame(3, sep, 20, "180+2", true, "bob", tt)},
		oct: {ccGame(4, oct, 5, "1/86400", true, "anna", ""), ccGame(5, oct, 6, "300", false, "anna", ""),
			ccGame(6, oct, 7, "180", true, "anna", tt), ccGame(7, oct, 8, "60", true, "bob", "")},
		nov: {ccGame(8, nov, 1, "180", true, "anna", "")},
	}
	h.cc.months[oct] = append(h.cc.months[oct], func() chesscom.Game {
		g := ccGame(9, oct, 9, "180", true, "anna", "")
		g.Rules = "chess960"
		return g
	}())

	st, res := h.search(t, Params{Site: store.ChessCom, User: "eric", From: "2026-09-15", To: "2026-10-31"})
	if !slices.Equal(h.cc.fetched, []chesscom.Month{oct, sep}) || st.Months != [2]int{2, 2} {
		t.Fatalf("months: %v %+v", h.cc.fetched, st)
	}
	// newest first; game 2 (September 10th) and the Chess960 game looked at, not found
	if st.State != StateDone || st.Scanned != 7 || !slices.Equal(ids(res), []string{"cc-live-7", "cc-live-6", "cc-live-5", "cc-live-4", "cc-live-3"}) {
		t.Fatalf("found %v %+v", ids(res), st)
	}
	if !st.Reached.Equal(time.Date(2026, 9, 10, 12, 0, 2, 0, time.UTC)) {
		t.Errorf("reached %v", st.Reached)
	}
	// the tournament asked for once, and the game made as the sync makes it
	if len(h.cc.events) != 1 || res[1].Tournament != "Titled Tuesday" || res[3].Speed != "correspondence" {
		t.Errorf("events %v, rows %+v", h.cc.events, res[1])
	}
	text, _, _ := h.s.Game("cc-live-3")
	if want := chesscom.PGN(h.cc.months[sep][1], "eric", "Titled Tuesday"); text != want {
		t.Errorf("PGN:\n%s\nwant\n%s", text, want)
	}

	// speed (daily is correspondence), rated and the opponent are checked here
	cases := []struct {
		p    Params
		want []string
	}{
		{Params{Speeds: []string{"correspondence"}}, []string{"cc-live-4"}},
		{Params{Speeds: []string{"bullet", "blitz"}, Rated: "rated"}, []string{"cc-live-8", "cc-live-7", "cc-live-6", "cc-live-3", "cc-live-2", "cc-live-1"}},
		{Params{Rated: "casual"}, []string{"cc-live-5"}},
		{Params{Opponent: "BOB"}, []string{"cc-live-7", "cc-live-3"}},
		{Params{OppRating: Range{Max: 1500}}, nil},
	}
	for _, c := range cases {
		c.p.Site, c.p.User = store.ChessCom, "eric"
		if _, res := h.search(t, c.p); !slices.Equal(ids(res), c.want) {
			t.Errorf("%+v: %v", c.p, ids(res))
		}
	}
	if st, _ := h.search(t, Params{Site: store.ChessCom, User: "nobody"}); st.Err == nil || st.Err.Error() != "There's no Chess.com player called “nobody”." {
		t.Errorf("no player: %+v", st)
	}
}

// two masters games, as the explorer gives their PGNs: the Site is a place, so each is an import.
const (
	mastersOne = "[Event \"Test\"]\n[Site \"Saint Louis USA\"]\n[Date \"2024.05.01\"]\n[Round \"1\"]\n[White \"Alpha\"]\n[Black \"Beta\"]\n" +
		"[Result \"1-0\"]\n[WhiteElo \"2700\"]\n[BlackElo \"2650\"]\n[LichessId \"master01\"]\n\n1. e4 e5 2. Nf3 Nc6 1-0\n"
	mastersTwo = "[Event \"Test\"]\n[Site \"Saint Louis USA\"]\n[Date \"2024.05.02\"]\n[Round \"2\"]\n[White \"Gamma\"]\n[Black \"Delta\"]\n" +
		"[Result \"0-1\"]\n[WhiteElo \"2600\"]\n[BlackElo \"2750\"]\n[LichessId \"master02\"]\n\n1. d4 d5 2. c4 e6 0-1\n"
)

func TestTopMasters(t *testing.T) {
	h := newHarness(t)
	pgns := map[string]string{"master01": mastersOne, "master02": mastersTwo}
	var asked explorer.Query
	h.explorer = func(ctx context.Context, q explorer.Query) (explorer.Result, error) {
		asked = q
		return explorer.Result{TopGames: []explorer.Game{{ID: "master01"}, {ID: "master02"}}}, nil
	}
	h.masters = func(ctx context.Context, id string) (string, error) { return pgns[id], nil }
	st, res := h.search(t, Params{Kind: KindTop, DB: "masters", FEN: pgn.StartFEN})
	if asked.DB != "masters" || asked.FEN != pgn.StartFEN || asked.TopGames != 15 || asked.RecentGames != 0 || len(asked.Speeds) != 0 {
		t.Errorf("asked the explorer for %+v", asked)
	}
	g1, _ := pgn.Parse(mastersOne)
	g2, _ := pgn.Parse(mastersTwo)
	if st.State != StateDone || st.Scanned != 2 || st.Matched != 2 || st.Capped ||
		!slices.Equal(ids(res), []string{g1[0].ID(), g2[0].ID()}) {
		t.Fatalf("masters top: %+v %v", st, ids(res))
	}
	if res[0].Ref != "master01" || res[0].List != "top" || res[1].Ref != "master02" || !strings.HasPrefix(res[0].ID, "im-") {
		t.Errorf("refs and lists: %+v", res)
	}
	// adding one, then importing the same PGN, is a duplicate
	if err := h.st.AddGame(res[0].ID, []byte(mastersOne)); err != nil {
		t.Fatal(err)
	}
	if err := h.st.AddGame(g1[0].ID(), []byte(mastersOne)); !errors.Is(err, store.ErrExists) {
		t.Errorf("importing the PGN again: %v, want ErrExists", err)
	}
}

func TestTopLichess(t *testing.T) {
	h := newHarness(t)
	top1 := lichessGame("top10000", 5, "Anna", "Bob", 2000, 1900, "180+0", true, "1. e4 e5")
	top2 := lichessGame("top20000", 4, "Cara", "Dan", 1950, 2010, "300+0", true, "1. d4 d5")
	recent := lichessGame("rec10000", 3, "Eve", "Finn", 1800, 1810, "600+0", false, "1. c4 e5")
	h.li.games = []lichess.Synced{top1, top2, recent}
	h.explorer = func(ctx context.Context, q explorer.Query) (explorer.Result, error) {
		if q.DB != "lichess" || !slices.Equal(q.Speeds, []string{"ultraBullet", "blitz"}) || !slices.Equal(q.Ratings, []int{1600}) ||
			q.TopGames != 4 || q.RecentGames != 4 {
			t.Errorf("asked the explorer for %+v", q)
		}
		// top1 is in both lists: it is kept once
		return explorer.Result{TopGames: []explorer.Game{{ID: top1.ID}, {ID: top2.ID}}, RecentGames: []explorer.Game{{ID: recent.ID}, {ID: top1.ID}}}, nil
	}
	st, res := h.search(t, Params{Kind: KindTop, DB: "lichess", FEN: pgn.StartFEN, Speeds: []string{"ultrabullet", "blitz"}, Ratings: []int{1600}})
	if st.State != StateDone || st.Matched != 3 || !slices.Equal(ids(res), []string{"li-top10000", "li-top20000", "li-rec10000"}) {
		t.Fatalf("lichess top: %+v %v", st, ids(res))
	}
	if res[0].List != "top" || res[1].List != "top" || res[2].List != "recent" || res[0].Ref != top1.ID {
		t.Errorf("lists and refs: %+v", res)
	}
	if len(h.li.exports) != 1 || !slices.Equal(h.li.exports[0], []string{top1.ID, top2.ID, recent.ID}) {
		t.Errorf("the id exports: %v", h.li.exports)
	}
	if !slices.Equal(h.held, []string{store.Lichess}) || h.released != 1 {
		t.Errorf("held %v, released %d", h.held, h.released)
	}
}

func TestTopLichessSignedOut(t *testing.T) {
	h := newHarness(t)
	h.explorer = func(ctx context.Context, q explorer.Query) (explorer.Result, error) {
		return explorer.Result{}, errors.New("Sign in to Lichess to see its games' statistics.")
	}
	st, res := h.search(t, Params{Kind: KindTop, DB: "lichess", FEN: pgn.StartFEN})
	if st.State != StateError || st.Err == nil || st.Err.Error() != "Sign in to Lichess to see its games' statistics." || len(res) != 0 {
		t.Fatalf("signed out: %+v %v", st, res)
	}
}

func TestStartStopsTop(t *testing.T) {
	h := newHarness(t)
	block := make(chan struct{})
	var mu sync.Mutex
	n := 0
	h.explorer = func(ctx context.Context, q explorer.Query) (explorer.Result, error) {
		mu.Lock()
		n++
		first := n == 1
		mu.Unlock()
		if first {
			close(block)
			<-ctx.Done()
			return explorer.Result{}, ctx.Err()
		}
		return explorer.Result{}, nil
	}
	if _, err := h.s.Start(Params{Kind: KindTop, DB: "masters", FEN: pgn.StartFEN}); err != nil {
		t.Fatal(err)
	}
	<-block
	st, _ := h.search(t, Params{Kind: KindTop, DB: "masters", FEN: pgn.StartFEN})
	if st.ID != 2 || st.State != StateDone {
		t.Fatalf("second: %+v", st)
	}
	for _, s := range h.states {
		if s.ID == 1 && s.Final() {
			t.Errorf("the replaced search said %+v", s)
		}
	}
}

func TestCheckTop(t *testing.T) {
	p, err := Check(Params{Kind: " TOP ", DB: "lichess", FEN: pgn.StartFEN, Speeds: []string{"Blitz", "blitz"}, Ratings: []int{1600, 1600}})
	if err != nil || p.Kind != KindTop || !slices.Equal(p.Speeds, []string{"blitz"}) || !slices.Equal(p.Ratings, []int{1600}) {
		t.Fatalf("ok: %+v %v", p, err)
	}
	if p, err := Check(Params{Kind: KindTop, DB: "masters", FEN: pgn.StartFEN}); err != nil || p.Speeds == nil || p.Ratings == nil {
		t.Errorf("empty filters: %+v %v", p, err)
	}
	for name, p := range map[string]Params{
		"kind":        {Kind: "sideways", Site: store.Lichess, User: "x"},
		"no db":       {Kind: KindTop, FEN: pgn.StartFEN},
		"bad db":      {Kind: KindTop, DB: "chesscom", FEN: pgn.StartFEN},
		"no fen":      {Kind: KindTop, DB: "masters"},
		"bad fen":     {Kind: KindTop, DB: "masters", FEN: "8/8/8/8/8/8/8/8 w - - 0 1"},
		"user":        {Kind: KindTop, DB: "masters", FEN: pgn.StartFEN, User: "x"},
		"dates":       {Kind: KindTop, DB: "masters", FEN: pgn.StartFEN, From: "2026-01-01"},
		"opponent":    {Kind: KindTop, DB: "masters", FEN: pgn.StartFEN, Opponent: "x"},
		"opening":     {Kind: KindTop, DB: "masters", FEN: pgn.StartFEN, Opening: "sicilian"},
		"rating":      {Kind: KindTop, DB: "masters", FEN: pgn.StartFEN, Rating: Range{Min: 1}},
		"oppRating":   {Kind: KindTop, DB: "masters", FEN: pgn.StartFEN, OppRating: Range{Max: 1}},
		"speed":       {Kind: KindTop, DB: "masters", FEN: pgn.StartFEN, Speeds: []string{"untimed"}},
		"rating band": {Kind: KindTop, DB: "lichess", FEN: pgn.StartFEN, Ratings: []int{1500}},
	} {
		if _, err := Check(p); !errors.Is(err, store.ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
}
