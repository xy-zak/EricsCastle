package chesscom

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"ericscastle/internal/index"
	"ericscastle/internal/pgn"
)

// testdata/games.json is four real games from the API's monthly archives (cut to the fields Game reads): a daily
// game, a rapid one, a daily game in a team match, and a blitz game in Titled Tuesday.
func fixture(t *testing.T) []Game {
	t.Helper()
	b, _ := os.ReadFile("testdata/games.json")
	var body struct{ Games []Game }
	if err := json.Unmarshal(b, &body); err != nil || len(body.Games) != 4 {
		t.Fatalf("games.json: %v (%d games)", err, len(body.Games))
	}
	return body.Games
}

func row(t *testing.T, text string) (index.Row, *pgn.Game) {
	t.Helper()
	games, errs := pgn.Parse(text)
	if len(games) != 1 {
		t.Fatalf("%d games: %v", len(games), errs)
	}
	return index.BuildRow(games[0].ID(), games[0]), games[0]
}

func TestSyncedGames(t *testing.T) {
	type want struct{ id, speed, ending, tournament string }
	wants := []want{
		{"cc-daily-1034198172", "correspondence", "resignation", ""},
		{"cc-live-186857487618", "rapid", "resignation", ""},
		{"cc-daily-1054565864", "correspondence", "checkmate", "https://www.chess.com/club/matches/2013346"},
		{"cc-live-188463846084", "blitz", "resignation", "Titled Tuesday Blitz December 01 2026"},
	}
	for i, g := range fixture(t) {
		w := wants[i]
		r, pg := row(t, PGN(g, "Erik", ""))
		if r.ID != w.id || r.Source != "chesscom" || r.Speed != w.speed || r.Rated == nil || *r.Rated != g.Rated || r.Variant != "standard" || r.Ending != w.ending || r.Tournament != w.tournament {
			t.Errorf("game %d: id %s source %s speed %s rated %v variant %q ending %q tournament %q", i, r.ID, r.Source, r.Speed, r.Rated, r.Variant, r.Ending, r.Tournament)
		}
		if r.WhiteElo != g.White.Rating || r.BlackElo != g.Black.Rating || r.Opening == "" || r.Plies == 0 {
			t.Errorf("game %d: elo %d %d opening %q plies %d", i, r.WhiteElo, r.BlackElo, r.Opening, r.Plies)
		}
		// clocks, to the tenth of a second; no evals
		if pg.Plies[0].Clock == nil || slices.ContainsFunc(pg.Plies, func(p pgn.Ply) bool { return p.Eval != "" }) {
			t.Errorf("game %d: clock %v, or an eval", i, pg.Plies[0].Clock)
		}
		if pg.Tags.Get("EricsCastleSource") != "chesscom:erik" {
			t.Errorf("game %d: source tag %q", i, pg.Tags.Get("EricsCastleSource"))
		}
		// its PGN pasted in instead: the same id (a later sync finds it), an import, the four fields blank
		r, _ = row(t, g.PGN)
		if r.ID != w.id || r.Source != "import" || r.Rated != nil || r.Variant != "" || r.Ending != "" || r.Tournament != "" {
			t.Errorf("game %d imported: id %s source %s rated %v %q %q %q", i, r.ID, r.Source, r.Rated, r.Variant, r.Ending, r.Tournament)
		}
	}
	// a name asked of Chess.com wins over the one from the address
	g := fixture(t)[2]
	if r, _ := row(t, PGN(g, "erik", "WCGC 2026/2027 R3")); r.Tournament != "WCGC 2026/2027 R3" {
		t.Errorf("named match: %q", r.Tournament)
	}
}

func TestEndingsAndVariants(t *testing.T) {
	cases := []struct{ white, black, want string }{
		{"win", "checkmated", "checkmate"},
		{"timeout", "win", "time"},
		{"abandoned", "win", "abandoned"},
		{"agreed", "agreed", "agreement"},
		{"repetition", "repetition", "repetition"},
		{"50move", "50move", "fifty"},
		{"timevsinsufficient", "timevsinsufficient", "timeVsInsufficient"},
		{"win", "threecheck", "variantEnd"},
		{"win", "lose", ""},
	}
	for _, c := range cases {
		if got := Ending(Game{White: Player{Result: c.white}, Black: Player{Result: c.black}}); got != c.want {
			t.Errorf("%s/%s: %q, want %q", c.white, c.black, got, c.want)
		}
	}
	for _, e := range []string{"checkmate", "time", "abandoned", "agreement", "fifty", "timeVsInsufficient", "variantEnd"} {
		if !slices.Contains(index.Endings, e) {
			t.Errorf("%s isn't one of index.Endings", e)
		}
	}
	for _, c := range []struct{ rules, setup, want string }{
		{"chess", pgn.StartFEN, "Standard"}, {"chess", "", "Standard"}, {"chess", "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", "From Position"},
		{"chess960", "", "Chess960"}, {"threecheck", "", "Three-check"},
	} {
		if got := Variant(Game{Rules: c.rules, InitialSetup: c.setup}); got != c.want {
			t.Errorf("Variant(%s, %q) = %q, want %q", c.rules, c.setup, got, c.want)
		}
	}
}

func TestToFetch(t *testing.T) {
	months := []Month{{2026, 9}, {2026, 10}, {2026, 11}, {2026, 12}}
	if got := ToFetch(months, Month{2026, 11}); !slices.Equal(got, []Month{{2026, 11}, {2026, 12}}) {
		t.Errorf("synced to November: %v", got)
	}
	if got := ToFetch(months, Month{}); !slices.Equal(got, months) {
		t.Errorf("never synced: %v", got)
	}
	if got := MonthOf(time.Date(2026, 12, 31, 23, 30, 0, 0, time.FixedZone("", -3600))); got != (Month{2027, 1}) {
		t.Errorf("MonthOf = %v, want January 2027 (UTC)", got)
	}
}

// The client: a User-Agent on every request, one request at a time, 429 waited out, 404 a missing player, and an
// event's name asked once.
func TestClient(t *testing.T) {
	var inFlight, most, n429, eventAsks atomic.Int32
	var uas sync.Map
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// counted until the answer starts, not until the handler returns: once the answer is written the client may
		// send its next request before a deferred decrement runs, which would look like two at once
		now := inFlight.Add(1)
		for m := most.Load(); now > m && !most.CompareAndSwap(m, now); m = most.Load() {
		}
		uas.Store(r.Header.Get("User-Agent"), true)
		time.Sleep(5 * time.Millisecond)
		inFlight.Add(-1)
		switch {
		case r.URL.Path == "/player/erik/games/archives":
			if n429.Add(1) == 1 {
				w.Header().Set("Retry-After", "0")
				w.WriteHeader(http.StatusTooManyRequests)
				return
			}
			w.Write([]byte(`{"archives":["https://api.chess.com/pub/player/erik/games/2026/11","https://api.chess.com/pub/player/erik/games/2026/12"]}`))
		case strings.HasPrefix(r.URL.Path, "/player/erik/games/2026/"):
			b, _ := os.ReadFile("testdata/games.json")
			w.Write(b)
		case r.URL.Path == "/match/2013346":
			eventAsks.Add(1)
			w.Write([]byte(`{"name":"WCGC 2026/2027 R3:  Team Italia contro Team  USA"}`))
		case r.URL.Path == "/player/busy/games/archives":
			w.WriteHeader(http.StatusTooManyRequests)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	c := &Client{UserAgent: UserAgent("test"), Base: srv.URL, Wait: time.Millisecond, Retries: 2}
	ctx := context.Background()

	months, err := c.Archives(ctx, "Erik")
	if err != nil || !slices.Equal(months, []Month{{2026, 11}, {2026, 12}}) {
		t.Fatalf("Archives: %v %v", months, err)
	}
	// a sync asking for several months at once still sends them one after another
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			if games, err := c.Games(ctx, "erik", Month{2026, 12}); err != nil || len(games) != 4 {
				t.Errorf("Games: %d %v", len(games), err)
			}
		})
	}
	wg.Wait()
	if most.Load() != 1 {
		t.Errorf("%d requests at once, want 1", most.Load())
	}
	uas.Range(func(k, _ any) bool {
		if k != "EricsCastle/test (personal chess library)" {
			t.Errorf("User-Agent %q", k)
		}
		return true
	})
	g := fixture(t)[2]
	g.Match = srv.URL + "/match/2013346"
	for range 2 {
		if name, err := c.EventName(ctx, g); err != nil || name != "WCGC 2026/2027 R3: Team Italia contro Team USA" {
			t.Errorf("EventName: %q %v", name, err)
		}
	}
	if eventAsks.Load() != 1 {
		t.Errorf("the match was asked for %d times, want once", eventAsks.Load())
	}
	if name, err := c.EventName(ctx, Game{Match: "https://example.com/pub/match/1"}); name != "" || err != nil {
		t.Errorf("an address elsewhere was followed: %q %v", name, err)
	}
	if _, err := c.Archives(ctx, "nobody"); !errors.Is(err, ErrNoPlayer) {
		t.Errorf("a missing player: %v", err)
	}
	if _, err := c.Archives(ctx, "busy"); !errors.Is(err, ErrBusy) {
		t.Errorf("429 every time: %v", err)
	}
	if _, err := (&Client{Base: srv.URL}).Archives(ctx, "erik"); err == nil {
		t.Error("no User-Agent: no error")
	}
	if ua := UserAgent("2026.12.03"); ua != "EricsCastle/2026.12.03 (personal chess library)" {
		t.Errorf("UserAgent = %q: the app and its version, nothing about the person", ua)
	}
}
