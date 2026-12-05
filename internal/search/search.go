// Package search finds games of any Lichess or Chess.com player, or the opening explorer's top games from a
// position, to pick some and add them to the library (the Explorer's Other games): not a sync, no cursor, nothing
// saved until asked. One search at a time for the whole app; a new one stops the one before, whose results go.
// Results stay in memory until the next search.
//
// A player search goes back in time, newest first, and stops at MaxResults. Lichess narrows its one stream on its
// side (dates, speeds as perfType, rated, the opponent); the rest (opening, position, ratings) is checked here on
// each parsed game. Chess.com has no filters: the months in the date range are fetched newest first, one request at
// a time, and every filter is checked here. Each game is made exactly as a sync makes it (the same PGN, tags and id),
// so a game added from a search is the game a sync would have added.
//
// A top search asks the explorer for the games that reached a position, then fetches their PGNs (masters one at a
// time through the explorer's cache; Lichess's in one batch by id), in the order the explorer lists them. A masters
// game is kept as an import; a Lichess game as a sync would keep it, under "li-<id>".
//
// While a search runs it holds its site (syncer.Hold): a sync of that site pauses, and resumes when it ends.
package search

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"ericscastle/internal/chesscom"
	"ericscastle/internal/explorer"
	"ericscastle/internal/index"
	"ericscastle/internal/lichess"
	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
	"ericscastle/internal/syncer"
)

// Range is a rating range; 0 is no bound.
type Range struct {
	Min int `json:"min"`
	Max int `json:"max"`
}

// The kinds of search.
const (
	KindPlayer = ""    // a player's games (Site, User and the filters)
	KindTop    = "top" // the explorer's top games from a position (DB, FEN, Speeds and Ratings)
)

// Params are what a search looks for.
type Params struct {
	Kind      string   `json:"kind"`     // "" = a player's games; top = the explorer's games from a position
	DB        string   `json:"db"`       // masters | lichess, for top
	Ratings   []int    `json:"ratings"`  // the explorer's rating bands, for Lichess top; empty = all
	Site      string   `json:"site"`     // lichess | chesscom
	User      string   `json:"user"`     // required for a player search
	From      string   `json:"from"`     // YYYY-MM-DD, inclusive, UTC; "" = no bound
	To        string   `json:"to"`       // YYYY-MM-DD, inclusive, UTC; "" = no bound
	Speeds    []string `json:"speeds"`   // index.Speeds words (Chess.com daily = correspondence); empty = all
	Rated     string   `json:"rated"`    // "", rated, casual
	Opponent  string   `json:"opponent"` // only games against this player
	Opening   string   `json:"opening"`  // as the library's Opening filter: an ECO prefix, or words in the name
	FEN       string   `json:"fen"`      // games that reach this position at any ply (transpositions included); required for top
	Rating    Range    `json:"rating"`   // the searched player's rating in the game
	OppRating Range    `json:"oppRating"`
}

// MaxResults is how many games a search finds at most, newest first: at this many it stops, Capped.
const MaxResults = 1000

// Result is a game found: its library row (from its PGN, as the library would list it), and whether the library
// has it already. For a top search, Ref is the explorer's game id and List the list it came from.
type Result struct {
	index.Row
	InLibrary bool   `json:"inLibrary"`
	Ref       string `json:"ref,omitempty"`
	List      string `json:"list,omitempty"` // top | recent
}

// The states of a search.
const (
	StateRunning   = "running"
	StateWaiting   = "waiting" // a 429: the site asked us to slow down, until WaitUntil
	StateDone      = "done"
	StateError     = "error"
	StateCancelled = "cancelled"
)

// State is a search: what it looks for, where it got to. Err is the sentence for StateError, said by whoever sends
// the state on.
type State struct {
	ID        int       `json:"id"` // counts up per search since the app started
	Params    Params    `json:"params"`
	State     string    `json:"state"`
	Scanned   int       `json:"scanned"`          // games looked at
	Matched   int       `json:"matched"`          // games found: the results
	Reached   time.Time `json:"reached,omitzero"` // the oldest game's date looked at so far
	Months    [2]int    `json:"months,omitzero"`  // Chess.com: the months done, of how many in the range
	Capped    bool      `json:"capped,omitempty"` // stopped at MaxResults
	Paused    string    `json:"paused,omitempty"` // the name of a sync this search paused (it resumes after)
	WaitUntil time.Time `json:"waitUntil,omitzero"`
	Err       error     `json:"-"`
	Started   time.Time `json:"started,omitzero"`
	Finished  time.Time `json:"finished,omitzero"`
}

// Final is whether the search has ended.
func (s State) Final() bool {
	return s.State == StateDone || s.State == StateError || s.State == StateCancelled
}

// Options connect the searcher to the app.
type Options struct {
	Store   *store.Store
	Clients syncer.Clients // the sync's: the same sites, User-Agent and 429 waits
	// Hold and Paused are the syncer's (syncer.Syncer.Hold, Paused): the search's site is held while it runs.
	Hold   func(ctx context.Context, site string) (release func(), err error)
	Paused func(site string) string
	// Explorer asks the opening explorer for a position's games (a top search): the server's, with the sign-in, the
	// fair-play lock and the cache.
	Explorer func(ctx context.Context, q explorer.Query) (explorer.Result, error)
	// MastersPGN is a masters game's PGN by its explorer id (the server's: the explorer's cache).
	MastersPGN func(ctx context.Context, id string) (string, error)
	// OnState is told every change of the newest search's state, with the searcher's lock held (so states arrive in
	// order); it must not call the searcher.
	OnState func(State)
}

// Searcher runs the searches.
type Searcher struct {
	opt     Options
	startMu sync.Mutex // one Start at a time: each waits for the search before it to stop

	mu     sync.Mutex
	cur    *run // the newest search; nil before the first
	ids    int
	closed bool
}

// New makes the searcher. Nothing runs until a search is started.
func New(opt Options) *Searcher { return &Searcher{opt: opt} }

var (
	errKind      = msg.New("server.search.kind", "A search is a player's games or the top games from a position.")
	errTopOnly   = msg.New("server.search.top", "Top games are searched by database and position: leave out the player, dates, opponent, opening and rating ranges.")
	errDB        = msg.New("server.search.db", "The database must be masters or lichess.")
	errTopPos    = msg.New("server.search.topPosition", "Top games need a position to start from.")
	errTopSpeed  = msg.New("server.search.topSpeed", "Speeds must be some of {list}.")
	errTopRating = msg.New("server.search.topRating", "Ratings must be some of {list}.")
	errDate      = msg.New("server.search.date", "Dates must look like 2026-12-03.")
	errDates     = msg.New("server.search.dates", "The From date is after the To date.")
	errSpeed     = msg.New("server.search.speed", "Speeds must be some of {list}.")
	errRated     = msg.New("server.search.rated", "Rated must be rated, casual or nothing.")
	errOpponent  = msg.New("server.search.opponent", "An opponent's name has only letters, digits, _ and -.")
	errRange     = msg.New("server.search.range", "A rating range goes from the lower rating to the higher one, each 0 or more.")
	errFEN       = msg.New("server.search.fen", "That position can't be searched for: {why}")
	errClosed    = msg.New("server.search.closed", "Eric's Castle is shutting down.")
)

// explorerSpeed maps the library's speed word (index.Speeds) to the explorer's.
var explorerSpeed = map[string]string{
	"ultrabullet": "ultraBullet", "bullet": "bullet", "blitz": "blitz", "rapid": "rapid",
	"classical": "classical", "correspondence": "correspondence",
}

// topSpeeds are the speeds a top search takes, as the library spells them.
var topSpeeds = []string{"ultrabullet", "bullet", "blitz", "rapid", "classical", "correspondence"}

// Check tidies p (spaces, case) and checks it, with a sentence (wrapping store.ErrInvalid) for what's wrong.
func Check(p Params) (Params, error) {
	p.Kind = strings.ToLower(strings.TrimSpace(p.Kind))
	switch p.Kind {
	case KindPlayer:
	case KindTop:
		return checkTop(p)
	default:
		return p, errKind.Wrap(store.ErrInvalid)
	}
	p.User, p.Opponent = strings.TrimSpace(p.User), strings.TrimSpace(p.Opponent)
	p.Opening, p.FEN = strings.TrimSpace(p.Opening), strings.TrimSpace(p.FEN)
	if err := store.CheckPlayerName(p.Site, p.User); err != nil {
		return p, err
	}
	from, ferr := day(p.From)
	to, terr := day(p.To)
	switch {
	case ferr != nil || terr != nil:
		return p, errDate.Wrap(store.ErrInvalid)
	case !from.IsZero() && !to.IsZero() && from.After(to):
		return p, errDates.Wrap(store.ErrInvalid)
	case p.Rated != "" && p.Rated != "rated" && p.Rated != "casual":
		return p, errRated.Wrap(store.ErrInvalid)
	case p.Opponent != "" && store.CheckPlayerName(p.Site, p.Opponent) != nil:
		return p, errOpponent.Wrap(store.ErrInvalid)
	case badRange(p.Rating), badRange(p.OppRating):
		return p, errRange.Wrap(store.ErrInvalid)
	}
	speeds := []string{}
	for _, s := range p.Speeds {
		s = strings.ToLower(strings.TrimSpace(s))
		if !slices.Contains(index.Speeds, s) {
			return p, errSpeed.Wrap(store.ErrInvalid, "list", strings.Join(index.Speeds, ", "))
		}
		if !slices.Contains(speeds, s) {
			speeds = append(speeds, s)
		}
	}
	p.Speeds = speeds
	if p.FEN != "" {
		if _, err := pgn.CheckFEN(p.FEN); err != nil {
			return p, errFEN.Wrap(store.ErrInvalid, "why", err)
		}
	}
	return p, nil
}

// checkTop checks a top search: a database, a position (the start is a position) and, for Lichess, its speeds and
// rating bands. It has no player, dates, opponent, opening or rating ranges.
func checkTop(p Params) (Params, error) {
	p.FEN = strings.TrimSpace(p.FEN)
	switch {
	case p.User != "" || p.From != "" || p.To != "" || p.Opponent != "" || p.Opening != "" ||
		p.Rating != (Range{}) || p.OppRating != (Range{}):
		return p, errTopOnly.Wrap(store.ErrInvalid)
	case p.DB != "masters" && p.DB != "lichess":
		return p, errDB.Wrap(store.ErrInvalid)
	case p.FEN == "":
		return p, errTopPos.Wrap(store.ErrInvalid)
	}
	if _, err := pgn.CheckFEN(p.FEN); err != nil {
		return p, errFEN.Wrap(store.ErrInvalid, "why", err)
	}
	speeds := []string{}
	for _, s := range p.Speeds {
		s = strings.ToLower(strings.TrimSpace(s))
		if !slices.Contains(topSpeeds, s) {
			return p, errTopSpeed.Wrap(store.ErrInvalid, "list", strings.Join(topSpeeds, ", "))
		}
		if !slices.Contains(speeds, s) {
			speeds = append(speeds, s)
		}
	}
	p.Speeds = speeds
	ratings := []int{}
	for _, n := range p.Ratings {
		if !slices.Contains(explorer.Ratings, n) {
			list := make([]string, len(explorer.Ratings))
			for i, r := range explorer.Ratings {
				list[i] = strconv.Itoa(r)
			}
			return p, errTopRating.Wrap(store.ErrInvalid, "list", strings.Join(list, ", "))
		}
		if !slices.Contains(ratings, n) {
			ratings = append(ratings, n)
		}
	}
	p.Ratings = ratings
	return p, nil
}

func badRange(r Range) bool { return r.Min < 0 || r.Max < 0 || r.Max > 0 && r.Min > r.Max }

// day reads a YYYY-MM-DD date as the start of that day in UTC; "" is the zero time.
func day(s string) (time.Time, error) {
	if s == "" {
		return time.Time{}, nil
	}
	return time.Parse("2006-01-02", s)
}

// Start stops the search running, if any (its results go), and starts one for p. Its error is Check's.
func (s *Searcher) Start(p Params) (State, error) {
	p, err := Check(p)
	if err != nil {
		return State{}, err
	}
	s.startMu.Lock()
	defer s.startMu.Unlock()
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return State{}, errClosed.With()
	}
	old := s.cur
	s.cur = nil // the old search says nothing more
	s.mu.Unlock()
	if old != nil {
		old.cancel()
		<-old.done
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return State{}, errClosed.With()
	}
	s.ids++
	r := newRun(s, p, s.ids)
	s.cur = r
	s.emit(r)
	go r.run()
	return r.st, nil
}

// Stop stops the search running and waits for it to end, cancelled: its results stay.
func (s *Searcher) Stop() {
	s.mu.Lock()
	r := s.cur
	s.mu.Unlock()
	if r != nil {
		r.cancel()
		<-r.done
	}
}

// Close stops the search running; nothing starts after it.
func (s *Searcher) Close() {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
	s.Stop()
}

// Get is the newest search's state (false: there's been none) and its results from offset on, newest first.
func (s *Searcher) Get(offset int) (State, []Result, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cur == nil {
		return State{}, []Result{}, false
	}
	r := s.cur
	out := []Result{}
	if offset >= 0 && offset < len(r.results) {
		out = slices.Clone(r.results[offset:])
	}
	return r.st, out, true
}

// Game is the PGN of a game among the newest search's results.
func (s *Searcher) Game(id string) (string, Result, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cur == nil {
		return "", Result{}, false
	}
	i, ok := s.cur.byID[id]
	if !ok {
		return "", Result{}, false
	}
	return s.cur.pgns[id], s.cur.results[i], true
}

// MarkInLibrary records that games ids among the results are in the library now.
func (s *Searcher) MarkInLibrary(ids []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cur == nil {
		return
	}
	for _, id := range ids {
		if i, ok := s.cur.byID[id]; ok {
			s.cur.results[i].InLibrary = true
		}
	}
}

// emit tells OnState about r's state, with s.mu held, if r is the newest search.
func (s *Searcher) emit(r *run) {
	if s.cur == r && s.opt.OnState != nil {
		s.opt.OnState(r.st)
	}
}

// run is one search.
type run struct {
	s      *Searcher
	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}

	// read and changed with s.mu held
	st      State
	results []Result
	byID    map[string]int
	pgns    map[string]string
	ended   bool // the final state is out: a late timer says nothing
	wake    *time.Timer

	// the run's own, only read: what it looks for
	p        Params
	from, to time.Time // to: the end of its day (exclusive); zero = no bound
	speeds   map[string]bool
	opening  func(index.Row) bool
	fen      string // the position's key (pgn.Key)
	events   map[string]string
}

func newRun(s *Searcher, p Params, id int) *run {
	r := &run{s: s, done: make(chan struct{}), byID: map[string]int{}, pgns: map[string]string{}, events: map[string]string{},
		st: State{ID: id, Params: p, State: StateRunning, Started: syncer.Now()}}
	r.ctx, r.cancel = context.WithCancel(context.Background())
	r.p = p
	r.from, _ = day(p.From)
	if to, _ := day(p.To); !to.IsZero() {
		r.to = to.AddDate(0, 0, 1)
	}
	r.speeds = map[string]bool{}
	for _, sp := range p.Speeds {
		r.speeds[sp] = true
	}
	r.opening = index.OpeningFilter(p.Opening)
	if p.FEN != "" {
		r.fen, _ = pgn.KeyFromFEN(p.FEN)
	}
	return r
}

// update changes the run's state with fn and tells OnState.
func (r *run) update(fn func(*State)) {
	r.s.mu.Lock()
	defer r.s.mu.Unlock()
	if r.ended {
		return
	}
	fn(&r.st)
	r.s.emit(r)
}

// errCapped stops a search at MaxResults.
var errCapped = errors.New("search: MaxResults found")

func (r *run) run() {
	defer close(r.done)
	defer r.cancel()
	ctx, top := r.ctx, r.p.Kind == KindTop
	site := r.p.Site
	if top { // only Lichess's games are fetched from the site; the explorer is the cache's to keep polite
		site = ""
		if r.p.DB == "lichess" {
			site = store.Lichess
		}
	}
	var err error
	if site != "" {
		var release func()
		release, err = r.s.opt.Hold(ctx, site)
		if err == nil {
			defer release() // after the final state: a sync resumed doesn't wait on this one's words
			if name := r.s.opt.Paused(site); name != "" {
				r.update(func(st *State) { st.Paused = name })
			}
		}
	}
	if err == nil {
		switch {
		case top:
			err = r.top(ctx)
		case site == store.Lichess:
			err = r.lichess(ctx)
		case site == store.ChessCom:
			err = r.chesscom(ctx)
		}
		if !top && err != nil && err != errCapped {
			err = syncer.SiteError(ctx, err, site, r.p.User)
		}
	}
	r.s.mu.Lock()
	defer r.s.mu.Unlock()
	if r.wake != nil {
		r.wake.Stop()
	}
	st := &r.st
	st.WaitUntil, st.Finished = time.Time{}, syncer.Now()
	switch {
	case err == errCapped:
		st.State, st.Capped = StateDone, true
	case ctx.Err() != nil:
		st.State = StateCancelled
	case err != nil:
		st.State, st.Err = StateError, err
	default:
		st.State = StateDone
	}
	r.s.emit(r)
	r.ended = true
}

// waiting is the Lichess client's onWait: the site asked us to slow down (429), so the state says until when. It
// goes back to running when the wait is over, or as soon as a game comes.
func (r *run) waiting(d time.Duration) {
	until := time.Now().Add(d).UTC().Truncate(time.Second)
	r.s.mu.Lock()
	defer r.s.mu.Unlock()
	if r.ended {
		return
	}
	r.st.State, r.st.WaitUntil = StateWaiting, until
	r.s.emit(r)
	syncer.WakeAfter(&r.wake, d, func() {
		r.update(func(st *State) {
			if st.State == StateWaiting {
				st.State, st.WaitUntil = StateRunning, time.Time{}
			}
		})
	})
}

// looked counts a game looked at, played (or ended) at t, found or not.
func (r *run) looked(t time.Time, found *Result, text string) error {
	capped := false
	r.update(func(st *State) {
		st.Scanned++
		if !t.IsZero() && (st.Reached.IsZero() || t.Before(st.Reached)) {
			st.Reached = t.UTC().Truncate(time.Second)
		}
		if st.State == StateWaiting {
			st.State, st.WaitUntil = StateRunning, time.Time{}
		}
		if found != nil {
			r.byID[found.ID] = len(r.results)
			r.results = append(r.results, *found)
			r.pgns[found.ID] = text
			st.Matched = len(r.results)
			capped = st.Matched >= MaxResults
		}
	})
	if capped {
		return errCapped
	}
	return nil
}

// check parses a game's PGN and checks it against the search: its row when it's one to find.
func (r *run) check(id, text string) (index.Row, bool) {
	games, _ := pgn.Parse(text)
	if len(games) == 0 {
		return index.Row{}, false
	}
	g := games[0]
	row := index.BuildRow(id, g)
	p := &r.p
	if len(r.speeds) > 0 && !r.speeds[row.Speed] {
		return row, false
	}
	if p.Rated != "" && (row.Rated == nil || *row.Rated != (p.Rated == "rated")) {
		return row, false
	}
	var me, opp string
	var myElo, oppElo int
	switch {
	case strings.EqualFold(row.White, p.User):
		me, opp, myElo, oppElo = row.White, row.Black, row.WhiteElo, row.BlackElo
	case strings.EqualFold(row.Black, p.User):
		me, opp, myElo, oppElo = row.Black, row.White, row.BlackElo, row.WhiteElo
	}
	if p.Opponent != "" && (me == "" || !strings.EqualFold(opp, p.Opponent)) {
		return row, false
	}
	if !inRange(myElo, p.Rating, me != "") || !inRange(oppElo, p.OppRating, me != "") {
		return row, false
	}
	if !r.opening(row) {
		return row, false
	}
	if r.fen != "" && !reaches(g, r.fen) {
		return row, false
	}
	return row, true
}

// inRange is whether a rating (0: unknown) is in rg; known is false when the side isn't known at all.
func inRange(elo int, rg Range, known bool) bool {
	if rg.Min == 0 && rg.Max == 0 {
		return true
	}
	return known && elo > 0 && elo >= rg.Min && (rg.Max == 0 || elo <= rg.Max)
}

// reaches is whether g's mainline reaches the position key, from its start on.
func reaches(g *pgn.Game, key string) bool {
	if k, err := pgn.KeyFromFEN(g.Start); err == nil && k == key {
		return true
	}
	return slices.ContainsFunc(g.Plies, func(p pgn.Ply) bool { return p.Key == key })
}

// inLibrary is whether the library has game id.
func (r *run) inLibrary(id string) bool {
	_, err := r.s.opt.Store.StatGame(id)
	return err == nil
}

// top searches the explorer's games from a position: the games it lists, in its order (masters top games;
// Lichess top then recent, a game in both only once), each made as an import would make it.
func (r *run) top(ctx context.Context) error {
	p := r.p
	q := explorer.Query{DB: p.DB, FEN: p.FEN}
	if p.DB == "masters" {
		q.TopGames = 15
	} else {
		q.Speeds, q.Ratings = explorerSpeedsOf(p.Speeds), p.Ratings
		q.TopGames, q.RecentGames = 4, 4
	}
	res, err := r.s.opt.Explorer(ctx, q)
	if err != nil {
		return err
	}
	type ref struct{ id, list string }
	var refs []ref
	seen := map[string]bool{}
	add := func(games []explorer.Game, list string) {
		for _, g := range games {
			if g.ID == "" || seen[g.ID] {
				continue
			}
			seen[g.ID] = true
			refs = append(refs, ref{g.ID, list})
		}
	}
	add(res.TopGames, "top")
	if p.DB == "lichess" {
		add(res.RecentGames, "recent")
	}
	if p.DB == "masters" {
		for _, rf := range refs {
			if err := ctx.Err(); err != nil {
				return err
			}
			text, err := r.s.opt.MastersPGN(ctx, rf.id)
			if err != nil && (ctx.Err() != nil || errors.Is(err, explorer.ErrBusy)) {
				return err // cancelled, or the explorer asked us to wait: the rest would fail too
			}
			games, _ := pgn.Parse(text) // a game the explorer couldn't give (err) parses as none: passed over
			if err != nil || len(games) == 0 {
				if err := r.looked(time.Time{}, nil, ""); err != nil {
					return err
				}
				continue
			}
			id := games[0].ID()
			row := index.BuildRow(id, games[0])
			if err := r.looked(time.Time{}, &Result{Row: row, InLibrary: r.inLibrary(id), Ref: rf.id, List: rf.list}, text); err != nil {
				return err
			}
		}
		return nil
	}
	ids := make([]string, len(refs))
	for i, rf := range refs {
		ids[i] = rf.id
	}
	byID := map[string]lichess.Synced{}
	cl := r.s.opt.Clients.Lichess(r.waiting)
	if err := cl.ExportIDs(ctx, ids, func(g lichess.Synced) error {
		byID[g.ID] = g
		return nil
	}); err != nil {
		return syncer.SiteError(ctx, err, store.Lichess, "")
	}
	for _, rf := range refs {
		if err := ctx.Err(); err != nil {
			return err
		}
		g, ok := byID[rf.id]
		if !ok || g.Skip != "" {
			if err := r.looked(time.Time{}, nil, ""); err != nil {
				return err
			}
			continue
		}
		id := "li-" + g.ID
		games, _ := pgn.Parse(g.PGN)
		if len(games) == 0 {
			if err := r.looked(time.Time{}, nil, ""); err != nil {
				return err
			}
			continue
		}
		row := index.BuildRow(id, games[0])
		if err := r.looked(time.Time{}, &Result{Row: row, InLibrary: r.inLibrary(id), Ref: rf.id, List: rf.list}, g.PGN); err != nil {
			return err
		}
	}
	return nil
}

// explorerSpeedsOf maps the library's speed words to the explorer's.
func explorerSpeedsOf(words []string) []string {
	var out []string
	for _, s := range words {
		if e, ok := explorerSpeed[s]; ok {
			out = append(out, e)
		}
	}
	return out
}

// lichessPerfs are the speeds as Lichess's perfTypes; untimed has none.
var lichessPerfs = map[string]string{"ultrabullet": "ultraBullet", "bullet": "bullet", "blitz": "blitz", "rapid": "rapid",
	"classical": "classical", "correspondence": "correspondence"}

// lichess streams the player's games newest first, narrowed on Lichess's side as far as it can be.
func (r *run) lichess(ctx context.Context) error {
	p := r.p
	opt := lichess.GamesOptions{Desc: true, Vs: p.Opponent}
	if !r.from.IsZero() {
		opt.Since = r.from.UnixMilli()
	}
	if !r.to.IsZero() {
		opt.Until = r.to.UnixMilli() - 1
	}
	if p.Rated != "" {
		rated := p.Rated == "rated"
		opt.Rated = &rated
	}
	for _, sp := range p.Speeds {
		if perf, ok := lichessPerfs[sp]; ok {
			opt.Perfs = append(opt.Perfs, perf)
		}
	}
	if len(p.Speeds) > 0 && len(opt.Perfs) == 0 {
		return nil // only untimed, which Lichess has none of
	}
	cl := r.s.opt.Clients.Lichess(r.waiting)
	return cl.Games(ctx, p.User, opt, func(g lichess.Synced) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		t := time.UnixMilli(g.CreatedAt)
		if g.Skip != "" {
			return r.looked(t, nil, "")
		}
		id := "li-" + g.ID
		row, ok := r.check(id, g.PGN)
		if !ok {
			return r.looked(t, nil, "")
		}
		return r.looked(t, &Result{Row: row, InLibrary: r.inLibrary(id)}, g.PGN)
	})
}

// chesscom fetches the player's months in the date range, newest first, and looks at each month's games newest
// first.
func (r *run) chesscom(ctx context.Context) error {
	p := r.p
	cl := r.s.opt.Clients.ChessCom(nil)
	all, err := cl.Archives(ctx, p.User)
	if err != nil {
		return err
	}
	var months []chesscom.Month
	for _, m := range slices.Backward(all) {
		if !r.from.IsZero() && monthNo(m) < monthNo(chesscom.MonthOf(r.from)) ||
			!r.to.IsZero() && monthNo(m) > monthNo(chesscom.MonthOf(r.to.Add(-time.Millisecond))) {
			continue
		}
		months = append(months, m)
	}
	r.update(func(st *State) { st.Months = [2]int{0, len(months)} })
	for i, mo := range months {
		games, err := cl.Games(ctx, p.User, mo)
		if err != nil {
			return err
		}
		for _, g := range slices.Backward(games) {
			if err := ctx.Err(); err != nil {
				return err
			}
			if err := r.chesscomGame(ctx, cl, g); err != nil {
				return err
			}
		}
		r.update(func(st *State) { st.Months[0] = i + 1 })
	}
	return nil
}

func monthNo(m chesscom.Month) int { return m.Year*12 + m.Month - 1 }

// chesscomGame looks at one game of a month: a variant, or a game outside the dates, isn't one to find.
func (r *run) chesscomGame(ctx context.Context, cl syncer.ChessCom, g chesscom.Game) error {
	t := time.Unix(g.EndTime, 0).UTC()
	id := chesscom.LibraryID(g)
	if id == "" || !r.from.IsZero() && t.Before(r.from) || !r.to.IsZero() && !t.Before(r.to) {
		return r.looked(t, nil, "")
	}
	user := r.p.User
	row, ok := r.check(id, chesscom.PGN(g, user, ""))
	if !ok {
		return r.looked(t, nil, "")
	}
	// as the sync makes it: with its tournament's or match's name, asked for once a search
	addr := g.Tournament + " " + g.Match
	event, asked := r.events[addr]
	if !asked && addr != " " {
		name, err := cl.EventName(ctx, g)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err == nil { // else the name made from its address (chesscom.Event), as the sync does
			event = name
		}
		r.events[addr] = event
	}
	if event != "" {
		row.Tournament = event
	}
	return r.looked(t, &Result{Row: row, InLibrary: r.inLibrary(id)}, chesscom.PGN(g, user, event))
}
