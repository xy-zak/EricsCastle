package index

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"ericscastle/internal/analysis"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// library makes a store holding the pgn package's fixtures, one game per
// file, plus one local game, and an index loaded from it.
func library(t *testing.T) (*store.Store, *Index) {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"lichess.pgn", "rav.pgn"} {
		b, err := os.ReadFile(filepath.Join("..", "pgn", "testdata", f))
		if err != nil {
			t.Fatal(err)
		}
		games, _ := pgn.Parse(string(b))
		for _, g := range games {
			if err := st.AddGame(g.ID(), []byte(g.Raw+"\n")); err != nil {
				t.Fatal(err)
			}
		}
	}
	ps := store.PlayState{
		White: "Eric", Black: "ericthered", TimeControl: &store.TimeControl{Base: 300000, Inc: 3000},
		Moves: []string{"e2e4", "c7c5"}, Clocks: []int64{299000, 298000}, Started: "2026-12-03T10:00:00Z",
	}
	if _, err := st.FinishPlay(ps, "1-0", "resignation"); err != nil {
		t.Fatal(err)
	}
	x := New(st)
	if err := x.Load(); err != nil {
		t.Fatal(err)
	}
	return st, x
}

func query(t *testing.T, x *Index, params string) Page {
	t.Helper()
	v, _ := url.ParseQuery(params)
	q, err := ParseQuery(v)
	if err != nil {
		t.Fatalf("%s: %v", params, err)
	}
	return x.Query(q)
}

func ids(p Page) []string {
	var out []string
	for _, r := range p.Rows {
		out = append(out, r.ID)
	}
	return out
}

func TestRows(t *testing.T) {
	_, x := library(t)
	if x.Len() != 6 {
		t.Fatalf("len = %d, want 6", x.Len())
	}
	r, ok := x.Get("li-abcdEFGH")
	if !ok {
		t.Fatal("li-abcdEFGH missing")
	}
	want := Row{
		ID: "li-abcdEFGH", Date: "2026.11.30", White: "ericthered", Black: "knightowl", WhiteElo: 1712, BlackElo: 1688,
		Result: "1-0", Speed: "blitz", TimeControl: "180+2", Base: 180, Inc: 2, ECO: "C57", Opening: "Italian Game: Two Knights Defense, Fried Liver Attack",
		Source: "import", Plies: 25, Termination: "Normal", Event: "Rated Blitz game", Site: "https://lichess.org/abcdEFGH",
	}
	if r != want {
		t.Errorf("row =\n%+v\nwant\n%+v", r, want)
	}
	// No Opening tag: worked out from the moves.
	najdorf := query(t, x, "q=najdorf").Rows
	if len(najdorf) != 1 || najdorf[0].ECO != "B90" || najdorf[0].Speed != "untimed" || najdorf[0].TimeControl != "-" {
		t.Errorf("najdorf = %+v", najdorf)
	}
	if r, _ := x.Get("li-zzzzYYYY"); r.Speed != "correspondence" || r.ECO != "E32" || r.BlackElo != 0 {
		t.Errorf("correspondence game = %+v", r)
	}
	local := query(t, x, "source=local").Rows
	if len(local) != 1 || local[0].Speed != "blitz" || local[0].Date != "2026.12.03" || local[0].Opening != "Sicilian Defense" {
		t.Errorf("local = %+v", local)
	}
}

func TestQueryFilters(t *testing.T) {
	_, x := library(t)
	cases := []struct {
		params string
		want   int
	}{
		{"", 6},
		{"player=EricTheRed", 4},
		{"player=ericthered&colour=white", 2},
		{"player=ericthered&colour=black", 2},
		{"player=ericthered&result=win", 2},  // 1-0 as white, 0-1 as black
		{"player=ericthered&result=loss", 1}, // the local game, as black
		{"player=ericthered&result=draw", 1}, // the correspondence game
		{"result=win", 6},                    // no player: win/loss don't filter
		{"colour=white", 6},                  // nor does colour
		{"result=1-0", 2},
		{"result=1/2-1/2", 2},
		{"speed=blitz", 2},
		{"speed=bullet", 1},
		{"speed=correspondence", 1},
		{"speed=untimed", 2},
		{"source=import", 5},
		{"source=lichess", 0},
		{"eco=c5", 1},
		{"eco=B", 2},
		{"q=QUEEN tartakower", 1},
		{"q=leeds silver", 1},
		{"q=lichess.org", 3},
		{"q=nobody", 0},
		{"from=2026-12-01", 2},
		{"to=2026-11-30", 3}, // games without a date drop out
		{"from=2026-11-30&to=2026-11-30", 1},
	}
	for _, c := range cases {
		if p := query(t, x, c.params); p.Total != c.want || len(p.Rows) != c.want {
			t.Errorf("%q: total %d (rows %d), want %d: %v", c.params, p.Total, len(p.Rows), c.want, ids(p))
		}
	}
}

func TestQuerySortAndPage(t *testing.T) {
	_, x := library(t)
	p := query(t, x, "")
	if p.Rows[0].Date != "2026.12.03" || p.Rows[1].ID != "li-QwErTy12" {
		t.Errorf("default -date: %v", ids(p))
	}
	if last := p.Rows[len(p.Rows)-1]; last.Date != "" {
		t.Errorf("undated game should sort last newest-first, got %v", ids(p))
	}
	p = query(t, x, "sort=plies")
	for i := 1; i < len(p.Rows); i++ {
		if p.Rows[i-1].Plies > p.Rows[i].Plies {
			t.Errorf("plies not ascending: %v", ids(p))
		}
	}
	p = query(t, x, "sort=-speed")
	if p.Rows[0].Speed != "untimed" || p.Rows[len(p.Rows)-1].Speed != "bullet" {
		t.Errorf("-speed: %v", ids(p))
	}
	all := ids(query(t, x, "sort=white"))
	page := ids(query(t, x, "sort=white&offset=2&limit=2"))
	if !slices.Equal(page, all[2:4]) {
		t.Errorf("page %v, want %v", page, all[2:4])
	}
	if p := query(t, x, "offset=100"); p.Total != 6 || len(p.Rows) != 0 || p.Rows == nil {
		t.Errorf("past the end: %+v", p)
	}
}

func TestFacets(t *testing.T) {
	_, x := library(t)
	p := query(t, x, "speed=blitz")
	// A facet ignores its own filter, so the other speeds are still offered.
	if speeds := p.Facets["speed"]; len(speeds) != 4 || speeds[0] != (Facet{"blitz", 2}) {
		t.Errorf("speed facet = %v", speeds)
	}
	if src := p.Facets["source"]; len(src) != 2 {
		t.Errorf("source facet under speed=blitz = %v", src)
	}
	players := query(t, x, "").Facets["player"]
	if players[0] != (Facet{"ericthered", 4}) {
		t.Errorf("player facet = %v", players)
	}
	// Won is part of the player filter: the player facet still offers everyone.
	if won := query(t, x, "player=ericthered&result=win").Facets["player"]; !slices.Equal(won, players) {
		t.Errorf("player facet under result=win = %v, want %v", won, players)
	}
	for _, name := range []string{"player", "result", "speed", "source", "eco"} {
		if _, ok := p.Facets[name]; !ok {
			t.Errorf("facet %s missing", name)
		}
	}
}

// Favourites and Live sync come from library.json (LoadMeta), not from the files: the favourite filter and facet,
// Row.Favourite, and Row.Synced for a game whose account (EricsCastleSource) is a player now.
func TestFavouritesAndSynced(t *testing.T) {
	st, x := library(t)
	synced := "[Event \"Rated blitz game\"]\n[Site \"https://lichess.org/zzzzQQQQ\"]\n[White \"Z_sl\"]\n[Black \"x\"]\n[Result \"1-0\"]\n" +
		"[EricsCastleSource \"lichess:Z_SL\"]\n\n1. e4 e5 1-0\n"
	if err := st.AddGame("li-zzzzQQQQ", []byte(synced)); err != nil {
		t.Fatal(err)
	}
	x.Refresh("li-zzzzQQQQ")
	r, _ := x.Get("li-zzzzQQQQ")
	if r.Account != "lichess:z_sl" || r.Synced || r.Favourite {
		t.Fatalf("before: %+v", r)
	}
	all := query(t, x, "").Rows
	for _, r := range all {
		if r.ID != "li-zzzzQQQQ" && r.Account != "" {
			t.Errorf("%s: account %q", r.ID, r.Account)
		}
	}
	st.SetFavourite([]string{"li-zzzzQQQQ", all[0].ID}, true)
	st.AddPlayer(store.Player{Site: store.Lichess, Name: "Z_sl"})
	if r, _ := x.Get("li-zzzzQQQQ"); r.Favourite || r.Synced {
		t.Fatalf("before LoadMeta: %+v", r)
	}
	if err := x.LoadMeta(); err != nil {
		t.Fatal(err)
	}
	if r, _ := x.Get("li-zzzzQQQQ"); !r.Favourite || !r.Synced {
		t.Fatalf("after LoadMeta: %+v", r)
	}
	p := query(t, x, "favourite=yes")
	if p.Total != 2 || !p.Rows[0].Favourite || !p.Rows[1].Favourite {
		t.Fatalf("favourites: %+v", p.Rows)
	}
	if f := query(t, x, "speed=blitz").Facets["favourite"]; len(f) != 1 || f[0].Value != "yes" || f[0].Count < 1 {
		t.Errorf("favourite facet: %v", f)
	}
	if rows := x.Match(Query{Favourite: "yes", Sort: "-date"}); len(rows) != 2 {
		t.Errorf("Match: %d", len(rows))
	}
	st.RemovePlayer(store.Lichess, "z_sl")
	x.LoadMeta()
	if r, _ := x.Get("li-zzzzQQQQ"); r.Synced {
		t.Errorf("the player removed: still synced")
	}
}

func TestOpeningFilter(t *testing.T) {
	r := Row{ECO: "B90", Opening: "Sicilian Defense: Najdorf Variation"}
	for q, want := range map[string]bool{"": true, "b9": true, "B90": true, "C": false, "sicilian najdorf": true, "NAJDORF": true, "dragon": false} {
		if got := OpeningFilter(q)(r); got != want {
			t.Errorf("%q: %v", q, got)
		}
	}
}

func TestParseQueryErrors(t *testing.T) {
	for _, params := range []string{
		"colour=green", "result=won", "speed=hyper", "source=web", "from=2026/01/01", "to=yesterday",
		"sort=elo", "sort=--date", "offset=-1", "limit=lots", "favourite=no",
	} {
		v, _ := url.ParseQuery(params)
		if _, err := ParseQuery(v); err == nil {
			t.Errorf("%s: no error", params)
		}
	}
	q, _ := ParseQuery(url.Values{"limit": {"100000"}})
	if q.Limit != MaxLimit || q.Sort != "-date" {
		t.Errorf("limit %d sort %q", q.Limit, q.Sort)
	}
}

func TestCacheAndChanges(t *testing.T) {
	st, x := library(t)
	if err := x.Save(); err != nil {
		t.Fatal(err)
	}
	cache := filepath.Join(st.Root(), "cache", "index.json")
	if _, err := os.Stat(cache); err != nil {
		t.Fatal("no cache written")
	}

	// A file whose size and time match the cache isn't read again.
	path := filepath.Join(st.Root(), "games", "li-QwErTy12.pgn")
	info, _ := os.Stat(path)
	b, _ := os.ReadFile(path)
	os.WriteFile(path, []byte(strings.Replace(string(b), "knightowl", "KNIGHTOWL", 1)), 0o644)
	os.Chtimes(path, info.ModTime(), info.ModTime())
	y := New(st)
	if err := y.Load(); err != nil {
		t.Fatal(err)
	}
	if r, _ := y.Get("li-QwErTy12"); r.White != "knightowl" {
		t.Errorf("an unchanged fingerprint was re-read: %q", r.White)
	}
	// A new time means it changed.
	os.Chtimes(path, info.ModTime().Add(time.Second), info.ModTime().Add(time.Second))
	if changed, _ := y.Scan(); !changed {
		t.Error("a changed file wasn't noticed")
	}
	if r, _ := y.Get("li-QwErTy12"); r.White != "KNIGHTOWL" {
		t.Errorf("changed file not re-read: %q", r.White)
	}

	// Files added and removed by hand, and one that isn't PGN.
	os.WriteFile(filepath.Join(st.Root(), "games", "by-hand.pgn"), []byte("[White \"Hand\"]\n[Black \"Made\"]\n\n1. d4 d5 *\n"), 0o644)
	os.WriteFile(filepath.Join(st.Root(), "games", "junk.pgn"), []byte("1. e4 {never closed"), 0o644)
	os.Remove(filepath.Join(st.Root(), "games", "li-zzzzYYYY.pgn"))
	y.Scan()
	if _, ok := y.Get("by-hand"); !ok {
		t.Error("hand-added game not picked up")
	}
	if _, ok := y.Get("junk"); ok {
		t.Error("a broken file is listed")
	}
	if _, ok := y.Get("li-zzzzYYYY"); ok {
		t.Error("removed game still listed")
	}
	if y.Len() != 6 {
		t.Errorf("len = %d, want 6", y.Len())
	}
	if changed, _ := y.Scan(); changed {
		t.Error("a second scan with nothing new reported a change (the broken file was re-read?)")
	}

	// An old cache version is ignored.
	os.WriteFile(cache, []byte(`{"version":0,"entries":[{"row":{"id":"ghost"},"size":1,"mtime":1}]}`), 0o644)
	z := New(st)
	z.Load()
	if _, ok := z.Get("ghost"); ok {
		t.Error("an old cache was trusted")
	}
}

// A cache is data on disk: an entry whose lengths don't fit is dropped and read again from its game file.
func TestCacheValidation(t *testing.T) {
	st, _ := library(t)
	const id = "li-abcdEFGH"
	f, err := st.StatGame(id)
	if err != nil {
		t.Fatal(err)
	}
	bad := &entry{
		Row: Row{ID: id, Plies: -1}, Size: f.Size, MTime: f.ModTime.UnixNano(),
		Facts: &Facts{White: SideFacts{Spent: []float64{1}}, Black: SideFacts{Spent: []float64{1}}},
	}
	if err := st.WriteCache(cacheName, cacheFile{Version: cacheVersion, Entries: []*entry{bad}}); err != nil {
		t.Fatal(err)
	}
	y := New(st)
	if err := y.Load(); err != nil {
		t.Fatal(err)
	}
	if e := y.entries[id]; e == nil || e.Row.Plies < 0 {
		t.Fatalf("the invalid cache entry was kept: %+v", e)
	}
	y.Progress(ProgressQuery{Names: []string{"ericthered"}}) // must not panic on a short Spent
}

// RefreshGame builds the same entry Refresh does for a game the caller has already parsed.
func TestRefreshGame(t *testing.T) {
	st, x := library(t)
	const id = "li-abcdEFGH"
	a := freshAnalysis(t, st, id)
	w, bl := 80.0, 60.0
	a.Accuracy.White, a.Accuracy.Black = &w, &bl
	if err := st.WriteAnalysis(id, a); err != nil {
		t.Fatal(err)
	}
	b, err := st.ReadGame(id)
	if err != nil {
		t.Fatal(err)
	}
	games, _ := pgn.Parse(string(b))
	if err := x.RefreshGame(id, games[0]); err != nil {
		t.Fatal(err)
	}
	got := *x.entries[id]
	if err := x.Refresh(id); err != nil {
		t.Fatal(err)
	}
	if want := *x.entries[id]; !reflect.DeepEqual(got, want) {
		t.Errorf("RefreshGame\n%+v\nwant Refresh\n%+v", got, want)
	}

	// As-written SAN (0-0) stays as written, as Refresh reads it.
	const id2 = "im-cccccccccccc"
	text := "[White \"A\"]\n[Black \"B\"]\n[Result \"*\"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. 0-0 *\n"
	if err := st.AddGame(id2, []byte(text)); err != nil {
		t.Fatal(err)
	}
	games, _ = pgn.Parse(text)
	if err := x.RefreshGame(id2, games[0]); err != nil {
		t.Fatal(err)
	}
	got = *x.entries[id2]
	if err := x.Refresh(id2); err != nil {
		t.Fatal(err)
	}
	if want := *x.entries[id2]; !reflect.DeepEqual(got, want) {
		t.Errorf("RefreshGame with 0-0\n%+v\nwant Refresh\n%+v", got, want)
	}
}

// The watcher saves once the index has been quiet, not on every 2 s tick.
func TestRunDebouncesSave(t *testing.T) {
	old := saveQuiet
	saveQuiet = time.Hour
	defer func() { saveQuiet = old }()
	st, x := library(t)
	if err := x.Save(); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { x.Run(ctx, 5*time.Millisecond, nil); close(done) }()
	st.AddGame("im-bbbbbbbbbbbb", []byte("[White \"Late\"]\n\n1. e4 *\n"))
	time.Sleep(100 * time.Millisecond) // many ticks: scanned, but never quiet long enough to save
	var c cacheFile
	st.ReadCache(cacheName, &c)
	early := false
	for _, e := range c.Entries {
		if e.Row.ID == "im-bbbbbbbbbbbb" {
			early = true
		}
	}
	cancel()
	<-done
	if early {
		t.Error("saved before the index was quiet")
	}
	st.ReadCache(cacheName, &c)
	saved := false
	for _, e := range c.Entries {
		if e.Row.ID == "im-bbbbbbbbbbbb" {
			saved = true
		}
	}
	if !saved {
		t.Error("not saved when the watcher stopped")
	}
}

// When analysis/ can't be listed, the analyses the cache knows are kept: they are not all taken for gone.
func TestAnalysisListErrorKeepsCache(t *testing.T) {
	st, x := library(t)
	analyse(t, st, x, "li-abcdEFGH", 90, 70, nil, false)
	dir := filepath.Join(st.Root(), "analysis")
	if err := os.Rename(dir, dir+".bak"); err != nil {
		t.Fatal(err)
	}
	defer os.Rename(dir+".bak", dir)
	if err := os.WriteFile(dir, []byte("not a folder"), 0o644); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(dir)
	before := x.entries["li-abcdEFGH"]
	changed, err := x.Scan()
	if err != nil {
		t.Fatal(err)
	}
	if changed {
		t.Error("scan reported a change though the analyses couldn't be listed")
	}
	if x.entries["li-abcdEFGH"] != before {
		t.Error("an analysed game was re-read though the analyses couldn't be listed")
	}
}

func TestRefreshForgetAndRun(t *testing.T) {
	st, x := library(t)
	x.Save()
	st.AddGame("im-aaaaaaaaaaaa", []byte("[White \"New\"]\n\n1. e4 *\n"))
	if err := x.Refresh("im-aaaaaaaaaaaa"); err != nil {
		t.Fatal(err)
	}
	if r, ok := x.Get("im-aaaaaaaaaaaa"); !ok || r.White != "New" {
		t.Errorf("refresh: %+v", r)
	}
	st.DeleteGame("li-abcdEFGH")
	x.Forget("li-abcdEFGH")
	if _, ok := x.Get("li-abcdEFGH"); ok {
		t.Error("forgotten game still listed")
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { x.Run(ctx, time.Hour, nil); close(done) }()
	cancel()
	<-done
	y := New(st)
	var c cacheFile
	st.ReadCache(cacheName, &c)
	for _, e := range c.Entries {
		if e.Row.ID == "li-abcdEFGH" {
			t.Error("the cache saved on stop still has the deleted game")
		}
	}
	y.Load()
	if _, ok := y.Get("im-aaaaaaaaaaaa"); !ok {
		t.Error("the refreshed game wasn't saved")
	}
}

func TestSpeed(t *testing.T) {
	cases := []struct {
		tc      string
		lichess bool
		want    string
	}{
		{"15+0", false, "ultrabullet"},
		{"0+1", false, "bullet"},
		{"60+0", false, "bullet"},
		{"120+1", false, "bullet"}, // 2+1 is bullet on Lichess too
		{"180+0", false, "blitz"},
		{"180+2", false, "blitz"},
		{"300+3", false, "blitz"},
		{"480+0", false, "rapid"},
		{"600+5", false, "rapid"},
		{"900+10", false, "rapid"},
		{"1800+0", false, "classical"},
		{"40/7200:3600", false, "classical"},
		{"5400+30", false, "classical"},
		{"-", true, "correspondence"},
		{"-", false, "untimed"},
		{"?", true, "untimed"},
		{"1/259200", false, "correspondence"},
		{"abc", false, "untimed"},
	}
	for _, c := range cases {
		if got := Speed(c.tc, c.lichess); got != c.want {
			t.Errorf("Speed(%q, %v) = %s, want %s", c.tc, c.lichess, got, c.want)
		}
	}
}

func TestClockOf(t *testing.T) {
	cases := []struct {
		tc        string
		base, inc int
		ok        bool
	}{
		{"300+3", 300, 3, true},
		{" 600+0 ", 600, 0, true},
		{"600", 600, 0, true}, // Chess.com's 10+0
		{"-", 0, 0, false},
		{"?", 0, 0, false},
		{"", 0, 0, false},
		{"0+1", 0, 0, false},          // no start to share out
		{"40/7200:3600", 0, 0, false}, // moves per period
		{"1/86400", 0, 0, false},      // daily
		{"86400", 0, 0, false},        // a day or more: correspondence
		{"300+-1", 0, 0, false},
		{"300.5+2", 0, 0, false},
	}
	for _, c := range cases {
		if base, inc, ok := ClockOf(c.tc); base != c.base || inc != c.inc || ok != c.ok {
			t.Errorf("ClockOf(%q) = %d, %d, %v, want %d, %d, %v", c.tc, base, inc, ok, c.base, c.inc, c.ok)
		}
	}
	// the row carries it for the browser
	if r := BuildRow("x", &pgn.Game{Tags: pgn.Tags{{Name: "TimeControl", Value: "600"}}, Result: "*"}); r.Base != 600 || r.Inc != 0 || r.Speed != "rapid" {
		t.Errorf("row %d+%d %s", r.Base, r.Inc, r.Speed)
	}
}

func BenchmarkQuery(b *testing.B) {
	st, _ := store.Open(b.TempDir())
	x := New(st)
	for i := range 20000 {
		r := Row{ID: fmt.Sprintf("g%05d", i), White: fmt.Sprintf("player%c", 'a'+i%26), Black: "other", Result: "1-0", Speed: Speeds[i%7], Date: "2026.01.01", Source: "import"}
		x.entries[r.ID] = &entry{Row: r, text: searchText(r)}
	}
	q, _ := ParseQuery(url.Values{"q": {"playerc"}, "speed": {"blitz"}})
	b.ResetTimer()
	for range b.N {
		x.Query(q)
	}
}

// Engines are listed under one name, with their strength as the rating.
func TestBots(t *testing.T) {
	game := func(tags string) *pgn.Game {
		gs, errs := pgn.Parse(tags + "\n1. e4 e5 *\n")
		if len(gs) != 1 {
			t.Fatalf("%s: %v", tags, errs)
		}
		return gs[0]
	}
	cases := []struct {
		tags              string
		white, black      string
		wBot, bBot        bool
		wElo, bElo, level int
	}{
		// played here against the bot
		{`[White "Zak"] [Black "Stockfish (1800)"] [BlackElo "1800"] [Bot "Stockfish 19, Elo 1800"]`, "Zak", "Stockfish", false, true, 0, 1800, 0},
		{`[White "Stockfish (2400)"] [Black "Zak"] [WhiteElo "2400"] [Bot "Stockfish 19, Elo 2400"]`, "Stockfish", "Zak", true, false, 2400, 0, 0},
		// imported
		{`[White "Stockfish 16 (2100)"] [Black "eric"]`, "Stockfish", "eric", true, false, 2100, 0, 0},
		{`[White "eric"] [Black "lichess AI level 6"]`, "eric", "Lichess AI", false, true, 0, 0, 6},
		{`[White "maia1"] [WhiteTitle "BOT"] [Black "eric"] [WhiteElo "1500"]`, "maia1", "eric", true, false, 1500, 0, 0},
		{`[White "Stockfishy"] [Black "eric"]`, "Stockfishy", "eric", false, false, 0, 0, 0},
	}
	for _, c := range cases {
		r := BuildRow("x", game(c.tags))
		level := r.WhiteLevel + r.BlackLevel
		if r.White != c.white || r.Black != c.black || r.WhiteBot != c.wBot || r.BlackBot != c.bBot || r.WhiteElo != c.wElo || r.BlackElo != c.bElo || level != c.level {
			t.Errorf("%s:\n got %q %q bot %v %v elo %d %d level %d", c.tags, r.White, r.Black, r.WhiteBot, r.BlackBot, r.WhiteElo, r.BlackElo, level)
		}
	}
}

func TestOwnerAndOpening(t *testing.T) {
	_, x := library(t)
	q := func(params string, names ...string) Page {
		t.Helper()
		v, _ := url.ParseQuery(params)
		qq, err := ParseQuery(v)
		if err != nil {
			t.Fatalf("%s: %v", params, err)
		}
		qq.Names = names
		return x.Query(qq)
	}
	// with no names, only the game played here is yours
	if p := q("owner=mine"); p.Total != 1 || !p.Rows[0].Mine || p.Rows[0].Source != "local" {
		t.Errorf("owner=mine, no names: %v", ids(p))
	}
	if p := q("owner=mine", "EricTheRed"); p.Total != 4 {
		t.Errorf("owner=mine as ericthered: %d, want 4", p.Total)
	}
	p := q("owner=others", "ericthered")
	if p.Total != 2 || slices.ContainsFunc(p.Rows, func(r Row) bool { return r.Mine }) {
		t.Errorf("owner=others: %v", ids(p))
	}
	if f := p.Facets["owner"]; len(f) != 2 {
		t.Errorf("owner facet = %v", f)
	}
	for params, want := range map[string]int{"opening=italian": 1, "opening=sicilian najdorf": 1, "opening=Sicilian": 2, "opening=b9": 1, "opening=B": 2, "opening=zzz": 0} {
		if p := q(params); p.Total != want {
			t.Errorf("%s: %d, want %d", params, p.Total, want)
		}
	}
	if _, err := ParseQuery(url.Values{"owner": {"theirs"}}); err == nil {
		t.Error("owner=theirs: no error")
	}
	// ratings sort with the unknown ones last, either way
	for _, s := range []string{"whiteElo", "-whiteElo"} {
		rows := query(t, x, "sort="+s).Rows
		if rows[len(rows)-1].WhiteElo != 0 || rows[0].WhiteElo == 0 {
			t.Errorf("sort=%s: first %d, last %d", s, rows[0].WhiteElo, rows[len(rows)-1].WhiteElo)
		}
	}
}

func TestSuggest(t *testing.T) {
	_, x := library(t)
	ps := x.SuggestPlayers("eric", []string{"ericthered"}, 5)
	if len(ps) < 2 || ps[0].Value != "ericthered" || !ps[0].Mine || ps[0].Count != 4 {
		t.Errorf("players eric = %+v", ps)
	}
	if all := x.SuggestPlayers("", nil, MaxSuggestions); len(all) == 0 || all[0].Value != "ericthered" {
		t.Errorf("players, nothing typed = %+v", all)
	}
	fams := x.SuggestOpenings("", MaxSuggestions)
	if len(fams) == 0 || slices.ContainsFunc(fams, func(s Suggestion) bool { return !s.Family || strings.Contains(s.Value, ":") }) {
		t.Errorf("openings, nothing typed: families only = %+v", fams)
	}
	sic := x.SuggestOpenings("sicil", MaxSuggestions)
	if len(sic) < 2 || sic[0].Value != "Sicilian Defense" || !sic[0].Family || sic[0].Count != 2 || sic[1].Family {
		t.Errorf("openings sicil = %+v", sic)
	}
}

// Rated, variant, ending and tournament: filled in for a game played here (and one synced from Lichess:
// internal/lichess), blank for an import.
func TestDetails(t *testing.T) {
	_, x := library(t)
	local := query(t, x, "source=local").Rows[0]
	if local.Rated != nil || local.Variant != "standard" || local.Ending != "resignation" || local.Tournament != AppName {
		t.Errorf("played here: rated %v variant %q ending %q tournament %q", local.Rated, local.Variant, local.Ending, local.Tournament)
	}
	for _, r := range query(t, x, "source=import&limit=1000").Rows {
		if r.Rated != nil || r.Variant != "" || r.Ending != "" || r.Tournament != "" {
			t.Errorf("import %s: rated %v variant %q ending %q tournament %q", r.ID, r.Rated, r.Variant, r.Ending, r.Tournament)
		}
	}
	// a game played here before these tags: the variant from its start, a mate from its moves, a flag from Termination
	old := func(tags, moves string) Row {
		gs, _ := pgn.Parse(`[EricsCastleSource "local"] ` + tags + "\n" + moves + "\n")
		return BuildRow("pl-20260101-aaaaaa", gs[0])
	}
	if r := old(`[Result "0-1"]`, "1. f3 e5 2. g4 Qh4# 0-1"); r.Variant != "standard" || r.Ending != "checkmate" {
		t.Errorf("old mate: %q %q", r.Variant, r.Ending)
	}
	if r := old(`[Result "1-0"] [Termination "Time forfeit"] [SetUp "1"] [FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]`, "1. e4 1-0"); r.Variant != "fromPosition" || r.Ending != "time" {
		t.Errorf("old flag from a position: %q %q", r.Variant, r.Ending)
	}
	if r := old(`[Variant "From Position"] [SetUp "1"] [FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"] [EricsCastleEnding "nonsense"]`, "1. e4 *"); r.Variant != "fromPosition" || r.Ending != "" {
		t.Errorf("variant tag and a bad ending: %q %q", r.Variant, r.Ending)
	}
	for tag, want := range map[string]string{"Standard": "standard", "From Position": "fromPosition", "Three-check": "threeCheck", "King of the Hill": "kingOfTheHill", "Chess960": "chess960", "?": ""} {
		if got := variantKey(tag); got != want {
			t.Errorf("variantKey(%q) = %q, want %q", tag, got, want)
		}
	}
}

// freshAnalysis is an empty analysis of game id's mainline, with one ply per move, as a real one has.
func freshAnalysis(t *testing.T, st *store.Store, id string) *analysis.Analysis {
	t.Helper()
	b, err := st.ReadGame(id)
	if err != nil {
		t.Fatal(err)
	}
	games, _ := pgn.Parse(string(b))
	a := &analysis.Analysis{Version: analysis.Version, Moves: analysis.MovesHash(analysis.FromPGN(games[0]))}
	for range games[0].Plies {
		a.Plies = append(a.Plies, analysis.Ply{})
	}
	return a
}

// analyse saves a made-up analysis of game id: of its mainline (fresh) unless stale.
func analyse(t *testing.T, st *store.Store, x *Index, id string, white, black float64, counts func(w, b *analysis.Counts), stale bool) {
	t.Helper()
	a := freshAnalysis(t, st, id)
	if stale {
		a.Moves = "another mainline"
	}
	a.Accuracy.White, a.Accuracy.Black = &white, &black
	pw, pb := analysis.Perf(white), analysis.Perf(black)
	a.Perf.White, a.Perf.Black = &pw, &pb
	op := white - 5
	a.PhaseAccuracy.White = &analysis.PhaseNumbers{Opening: &op}
	a.PhaseAccuracy.Black = &analysis.PhaseNumbers{Middlegame: &black}
	if counts != nil {
		counts(&a.Counts.White, &a.Counts.Black)
	}
	if err := st.WriteAnalysis(id, a); err != nil {
		t.Fatal(err)
	}
	if err := x.Refresh(id); err != nil {
		t.Fatal(err)
	}
}

func TestAnalysedRows(t *testing.T) {
	st, x := library(t)
	analyse(t, st, x, "li-abcdEFGH", 90, 70, func(w, b *analysis.Counts) { w.Brilliant, b.Blunder, w.Book = 1, 2, 4 }, false)
	analyse(t, st, x, "li-QwErTy12", 60, 95, func(w, b *analysis.Counts) { b.Mistake = 1 }, false)
	analyse(t, st, x, "li-zzzzYYYY", 99, 99, nil, true) // of another mainline: stale, so not analysed

	r, _ := x.Get("li-abcdEFGH")
	if !r.Analysed || *r.Accuracy.White != 90 || *r.Accuracy.Black != 70 || *r.Perf.White != analysis.Perf(90) ||
		r.Counts.White.Brilliant != 1 || r.Counts.Black.Blunder != 2 || r.Counts.White.Book != 4 {
		t.Errorf("row %+v", r)
	}
	if r, _ := x.Get("li-zzzzYYYY"); r.Analysed || r.Accuracy != nil || r.Counts != nil {
		t.Errorf("stale row %+v", r)
	}
	for params, want := range map[string][]string{
		"analysed=yes&sort=date":                       {"li-abcdEFGH", "li-QwErTy12"},
		"label=brilliant":                              {"li-abcdEFGH"},
		"label=blunder&player=knightowl":               {"li-abcdEFGH"}, // knightowl's side has the blunders
		"label=blunder&player=ericthered":              nil,
		"label=mistake&player=ericthered":              {"li-QwErTy12"},
		"label=mistake&player=ericthered&colour=white": nil,
		"label=miss":                                   nil,
		// the accuracy sort, on the player's side: 90 as White, 95 as Black, the rest unanalysed last either way
		"player=ericthered&sort=accuracy&limit=2":  {"li-abcdEFGH", "li-QwErTy12"},
		"player=ericthered&sort=-accuracy&limit=2": {"li-QwErTy12", "li-abcdEFGH"},
	} {
		if got := ids(query(t, x, params)); !slices.Equal(got, want) {
			t.Errorf("%s: %v, want %v", params, got, want)
		}
	}
	if p := query(t, x, "analysed=no"); p.Total != 4 {
		t.Errorf("analysed=no: %v", ids(p))
	}
	for _, sort := range []string{"sort=accuracy", "sort=-accuracy"} {
		p := query(t, x, sort)
		if p.Rows[0].Analysed != true || p.Rows[1].Analysed != true || p.Rows[2].Analysed {
			t.Errorf("%s: unanalysed games not last: %v", sort, ids(p))
		}
	}
	// No player: the mean of both sides (80 vs 77.5).
	if got := ids(query(t, x, "sort=-accuracy&limit=2")); !slices.Equal(got, []string{"li-abcdEFGH", "li-QwErTy12"}) {
		t.Errorf("-accuracy, both sides: %v", got)
	}
	// Your games: your side. ericthered played White (no blunders) in abcd.
	v, _ := url.ParseQuery("label=blunder")
	q, _ := ParseQuery(v)
	q.Names = []string{"EricTheRed"}
	if got := ids(x.Query(q)); len(got) != 0 {
		t.Errorf("your blunders: %v", got)
	}
	q.Names = []string{"knightowl"}
	if got := ids(x.Query(q)); !slices.Equal(got, []string{"li-abcdEFGH"}) {
		t.Errorf("knightowl's blunders: %v", got)
	}
	// Facets: analysed, and the labels (each ignoring its own filter).
	f := query(t, x, "analysed=yes&label=brilliant").Facets
	if !slices.Equal(f["analysed"], []Facet{{"yes", 1}}) {
		t.Errorf("analysed facet %v", f["analysed"]) // under label=brilliant only abcd is left
	}
	if !slices.Equal(f["label"], []Facet{{"blunder", 1}, {"brilliant", 1}, {"mistake", 1}}) {
		t.Errorf("label facet %v", f["label"])
	}
	if f := query(t, x, "").Facets["analysed"]; !slices.Equal(f, []Facet{{"no", 4}, {"yes", 2}}) {
		t.Errorf("analysed facet %v", f)
	}
	// Match: every row (no paging), in order.
	if rows := x.Match(Query{Analysed: "no", Sort: "-date"}); len(rows) != 4 || rows[0].Date != "2026.12.03" {
		t.Errorf("match %v", rows)
	}
}

// An analysis with fewer plies than the game is not an analysis of it, however fresh its moves hash.
func TestAnalysisPlyCountIsChecked(t *testing.T) {
	st, x := library(t)
	a := freshAnalysis(t, st, "li-abcdEFGH")
	a.Plies = a.Plies[:len(a.Plies)-1] // one short
	acc := 90.0
	a.Accuracy.White = &acc
	if err := st.WriteAnalysis("li-abcdEFGH", a); err != nil {
		t.Fatal(err)
	}
	if err := x.Refresh("li-abcdEFGH"); err != nil {
		t.Fatal(err)
	}
	if r, _ := x.Get("li-abcdEFGH"); r.Analysed || r.Accuracy != nil {
		t.Errorf("a short analysis was used: analysed %v, accuracy %v", r.Analysed, r.Accuracy)
	}
}

func TestAccuracyPoints(t *testing.T) {
	st, x := library(t)
	analyse(t, st, x, "li-QwErTy12", 60, 95, nil, false)
	analyse(t, st, x, "li-abcdEFGH", 90, 70, nil, false)
	pts := x.AccuracyPoints(Query{Player: "ericthered"})
	if len(pts) != 2 {
		t.Fatalf("points %+v", pts)
	}
	a, b := pts[0], pts[1]
	if a.ID != "li-abcdEFGH" || a.Side != "white" || *a.Accuracy != 90 || a.Opponent != "knightowl" || a.Date != "2026.11.30" ||
		a.Result != "1-0" || a.Speed == "" || *a.Perf != analysis.Perf(90) || a.Phases.Opening == nil || *a.Phases.Opening != 85 {
		t.Errorf("first point %+v", a)
	}
	if b.ID != "li-QwErTy12" || b.Side != "black" || *b.Accuracy != 95 || b.Opponent != "knightowl" || *b.Phases.Middlegame != 95 {
		t.Errorf("second point %+v", b)
	}
	// Your side, by your names; nothing for games that aren't yours.
	if pts := x.AccuracyPoints(Query{}); len(pts) != 0 {
		t.Errorf("no names: %+v", pts)
	}
	if pts := x.AccuracyPoints(Query{Names: []string{"knightowl"}}); len(pts) != 2 || pts[0].Side != "black" || pts[1].Side != "white" {
		t.Errorf("knightowl: %+v", pts)
	}
}

// Analysis files added, changed or removed by hand are found by the watcher, as games are; new games are told to
// OnAdded.
func TestAnalysisWatched(t *testing.T) {
	st, x := library(t)
	analyse(t, st, x, "li-abcdEFGH", 90, 70, nil, false)
	var added []string
	x.OnAdded(func(ids []string) { added = append(added, ids...) })
	os.Remove(filepath.Join(st.Root(), "analysis", "li-abcdEFGH.json"))
	if changed, err := x.Scan(); err != nil || !changed {
		t.Fatalf("scan: %v %v", changed, err)
	}
	if r, _ := x.Get("li-abcdEFGH"); r.Analysed {
		t.Error("removed analysis still shown")
	}
	a := freshAnalysis(t, st, "li-abcdEFGH")
	st.WriteAnalysis("li-abcdEFGH", a)
	if changed, _ := x.Scan(); !changed {
		t.Error("added analysis not seen")
	}
	if r, _ := x.Get("li-abcdEFGH"); !r.Analysed {
		t.Error("added analysis not shown")
	}
	st.AddGame("im-aaaaaaaaaaaa", []byte("[White \"X\"]\n\n1. d4 *\n"))
	x.Scan()
	if !slices.Equal(added, []string{"im-aaaaaaaaaaaa"}) {
		t.Errorf("added %v", added)
	}
	// The cache keeps analysed rows.
	x.Save()
	y := New(st)
	y.Load()
	if r, _ := y.Get("li-abcdEFGH"); !r.Analysed {
		t.Error("analysis lost through the cache")
	}
}

func TestAnalysisQueryErrors(t *testing.T) {
	for _, params := range []string{"analysed=maybe", "label=good", "label=book", "sort=acc"} {
		v, _ := url.ParseQuery(params)
		if _, err := ParseQuery(v); err == nil {
			t.Errorf("%s accepted", params)
		}
	}
}

// A game that can't be analysed: marked while its file stays the same (kept across a Refresh and in the cache), left
// out of both sides of the analysed filter and facet, and unmarked when the file changes. A variant is never
// analysable.
func TestUnanalysable(t *testing.T) {
	st, x := library(t)
	const id = "li-QwErTy12"
	f, err := st.StatGame(id)
	if err != nil {
		t.Fatal(err)
	}
	before := query(t, x, "").Facets["analysed"]
	x.MarkUnanalysable(id, store.GameFile{ID: id, Size: f.Size + 1, ModTime: f.ModTime}) // another version: ignored
	if r, _ := x.Get(id); r.Unanalysable {
		t.Fatal("marked for another version of the file")
	}
	x.MarkUnanalysable(id, f)
	if r, _ := x.Get(id); !r.Unanalysable {
		t.Fatal("not marked")
	}
	x.Refresh(id)
	if r, _ := x.Get(id); !r.Unanalysable {
		t.Error("the mark went with a Refresh of the same file")
	}
	if p := query(t, x, "analysed=no"); slices.Contains(ids(p), id) {
		t.Errorf("analysed=no lists it: %v", ids(p))
	}
	if p := query(t, x, "analysed=yes"); slices.Contains(ids(p), id) {
		t.Errorf("analysed=yes lists it: %v", ids(p))
	}
	if p := query(t, x, ""); !slices.Contains(ids(p), id) {
		t.Errorf("not listed at all: %v", ids(p))
	}
	after := query(t, x, "").Facets["analysed"]
	if len(before) != 1 || len(after) != 1 || after[0].Value != "no" || after[0].Count != before[0].Count-1 {
		t.Errorf("analysed facet %v, before %v", after, before)
	}
	// Kept in the cache.
	if err := x.Save(); err != nil {
		t.Fatal(err)
	}
	y := New(st)
	if err := y.Load(); err != nil {
		t.Fatal(err)
	}
	if r, _ := y.Get(id); !r.Unanalysable {
		t.Error("the mark wasn't cached")
	}
	// The file changes: the mark goes.
	b, _ := st.ReadGame(id)
	later := time.Now().Add(time.Second)
	path := filepath.Join(st.Root(), "games", id+".pgn")
	os.WriteFile(path, append(b, '\n'), 0o644)
	os.Chtimes(path, later, later)
	y.Scan()
	if r, _ := y.Get(id); r.Unanalysable {
		t.Error("still marked after the file changed")
	}
	// Variants.
	for v, want := range map[string]bool{"": true, "standard": true, "fromPosition": true, "chess960": false, "atomic": false} {
		if Analysable(v) != want {
			t.Errorf("Analysable(%q) = %v", v, !want)
		}
	}
	g := &pgn.Game{Tags: pgn.Tags{{Name: "Variant", Value: "Chess960"}, {Name: "EricsCastleSource", Value: "lichess"}}, Result: "*"}
	if r := BuildRow("li-x", g); r.Variant != "chess960" || !r.Unanalysable {
		t.Errorf("chess960 row: variant %q, unanalysable %v", r.Variant, r.Unanalysable)
	}
}

// TestYou: the one rule for your side, as Row.You carries it to the library.
func TestYou(t *testing.T) {
	cases := []struct {
		name string
		r    Row
		mine bool
		you  string
	}{
		{"against the bot here", Row{Source: "local", White: "Guest", Black: "Stockfish", BlackBot: true}, true, "white"},
		{"for two here, one of them you", Row{Source: "local", White: "friend", Black: "Me"}, true, "black"},
		{"for two here, neither name yours", Row{Source: "local", White: "Anna", Black: "Ben"}, true, "both"},
		{"synced, you as White", Row{Source: "lichess", White: "me", Black: "rival"}, true, "white"},
		{"synced, someone else's", Row{Source: "lichess", White: "friend", Black: "rival"}, false, ""},
		{"your name on an engine's side", Row{Source: "import", White: "me", WhiteBot: true, Black: "x"}, false, ""},
	}
	for _, c := range cases {
		r := c.r
		Mark(&r, []string{"me"})
		if r.Mine != c.mine || r.You != c.you {
			t.Errorf("%s: mine %v you %q, want %v %q", c.name, r.Mine, r.You, c.mine, c.you)
		}
	}
}
