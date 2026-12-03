package index

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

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
		Result: "1-0", Speed: "blitz", TimeControl: "180+2", ECO: "C57", Opening: "Italian Game: Two Knights Defense, Fried Liver Attack",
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

func TestParseQueryErrors(t *testing.T) {
	for _, params := range []string{
		"colour=green", "result=won", "speed=hyper", "source=web", "from=2026/01/01", "to=yesterday",
		"sort=elo", "sort=--date", "offset=-1", "limit=lots",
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
