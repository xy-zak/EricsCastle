package pgn

import (
	"cmp"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

func readFixture(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func parseOK(t *testing.T, text string) []*Game {
	t.Helper()
	games, errs := Parse(text)
	for _, e := range errs {
		t.Errorf("unexpected error: %v", e)
	}
	return games
}

func sans(g *Game) []string {
	var out []string
	for _, p := range g.Plies {
		out = append(out, p.SAN)
	}
	return out
}

func TestParseLichessExport(t *testing.T) {
	games := parseOK(t, readFixture(t, "lichess.pgn"))
	if len(games) != 3 {
		t.Fatalf("got %d games, want 3", len(games))
	}
	g := games[0]
	if g.Number != 1 || g.Line != 1 || g.Result != "1-0" || len(g.Plies) != 25 {
		t.Fatalf("game 1: number %d line %d result %s plies %d", g.Number, g.Line, g.Result, len(g.Plies))
	}
	if g.Tags[0] != (Tag{"Event", "Rated Blitz game"}) || g.Tags[len(g.Tags)-1].Name != "Annotator" || len(g.Tags) != 18 {
		t.Errorf("tags not in file order: %v", g.Tags)
	}
	if g.ID() != "li-abcdEFGH" {
		t.Errorf("id = %s", g.ID())
	}
	first := g.Plies[0]
	if first.SAN != "e4" || first.UCI != "e2e4" || *first.Clock != 180000 || first.Eval != "0.18" || first.Comment != "" {
		t.Errorf("ply 1 = %+v", first)
	}
	if first.FEN != "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1" {
		t.Errorf("ply 1 FEN = %s", first.FEN)
	}
	if p := g.Plies[9]; p.SAN != "Nxd5" || p.Comment != "(0.00 → 0.85) Inaccuracy. Na5 was best." || p.Eval != "0.85" || *p.Clock != 171000 {
		t.Errorf("ply 10 = %+v", p)
	}
	if p := g.Plies[19]; p.Eval != "#3" {
		t.Errorf("ply 20 eval = %q, want #3", p.Eval)
	}
	if p := g.Plies[24]; p.SAN != "Qxc7+" || p.Eval != "" || *p.Clock != 117000 {
		t.Errorf("last ply = %+v", p)
	}
	if p := games[1].Plies[18]; *p.Clock != 1400 {
		t.Errorf("game 2 ply 19 clock = %d, want 1400 (0:00:01.4)", *p.Clock)
	}
	if games[1].Line != 22 || games[2].Line != 40 {
		t.Errorf("start lines = %d, %d", games[1].Line, games[2].Line)
	}
	if p := games[2].Plies[0]; p.Clock != nil || p.Eval != "" {
		t.Errorf("game 3 has no clocks or evals, got %+v", p)
	}
}

func TestParseVariationsCommentsAndLineEndings(t *testing.T) {
	text := readFixture(t, "rav.pgn") // BOM, CRLF, an escape line, nested RAVs, NAGs, ;comment
	games := parseOK(t, text)
	if len(games) != 2 {
		t.Fatalf("got %d games, want 2", len(games))
	}
	g := games[0]
	want := "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3 Be6 f3"
	if got := g.Movetext(); got != want {
		t.Errorf("mainline = %s", got)
	}
	if g.Line != 2 || g.Comment != "Annotated by hand." {
		t.Errorf("line %d, comment %q", g.Line, g.Comment)
	}
	if g.Plies[9].Comment != "The Najdorf." || g.Plies[11].Comment != "English Attack" {
		t.Errorf("comments: %q, %q", g.Plies[9].Comment, g.Plies[11].Comment)
	}
	if g.Tags.Get("Annotator") != `Eric "the red" Castle` {
		t.Errorf("escaped tag = %q", g.Tags.Get("Annotator"))
	}
	if !strings.Contains(g.Raw, "(2. c3 {Alapin} d5 (2... Nf6 3. e5\nNd5) 3. exd5)") || strings.ContainsAny(g.Raw, "\r\ufeff") {
		t.Errorf("raw text lost the variations or kept CRs:\n%s", g.Raw)
	}
	if !strings.HasPrefix(g.Raw, `[Event "Club championship"]`) || !strings.HasSuffix(g.Raw, "8. f3 1/2-1/2") {
		t.Errorf("raw text boundaries:\n%s", g.Raw)
	}
	if h := games[1]; h.Result != "*" || h.Movetext() != "e4 e5 Nf3" || h.Number != 2 {
		t.Errorf("game 2: %+v", h)
	}
}

func TestMalformedGameIsSkipped(t *testing.T) {
	games, errs := Parse(readFixture(t, "malformed.pgn"))
	if len(games) != 2 || games[0].Number != 1 || games[1].Number != 3 {
		t.Fatalf("games = %d", len(games))
	}
	if len(errs) != 1 {
		t.Fatalf("errors = %v", errs)
	}
	e := errs[0]
	if e.Game != 2 || e.Line != 14 || e.Message != "4. Qxh7 isn't a legal move here" {
		t.Errorf("error = %+v", e)
	}
}

func TestParseErrors(t *testing.T) {
	cases := []struct {
		name, text string
		line       int
		want       string
	}{
		{"unclosed comment", "[White \"A\"]\n\n1. e4 {oops\ne5 *", 3, "never closed"},
		{"unclosed variation", "1. e4 (1. d4 d5\n2. c4", 2, "variation opened with ( is never closed"},
		{"stray close", "1. e4 e5 ) 2. Nf3 *", 1, "without a matching ("},
		{"variation first", "( 1. d4 ) 1. e4 *", 1, "before the first move"},
		{"unquoted tag", "[Event \"x\"]\n[White Bob]\n\n1. e4 *", 2, "double quotes"},
		{"unclosed tag", "[White \"Bob\"\n1. e4 *", 1, "closing ]"},
		{"illegal", "1. e4 e5\n2. Ke3 *", 2, "2. Ke3 isn't a legal move here"},
		{"black illegal", "1. e4 e5 2. Nf3 Ke6 *", 1, "2... Ke6 isn't a legal move here"},
		{"not a move", "1. e4 hello *", 1, `1... "hello" isn't a move`},
		{"ambiguous", "1. d4 d5 2. Nf3 Nf6 3. Nd2 *", 1, "ambiguous"},
		{"no promotion piece", "[FEN \"8/P7/8/8/8/8/8/k6K w - - 0 1\"]\n\n1. a8 *", 3, "needs a promotion piece"},
		{"null move", "1. e4 -- *", 1, "null moves"},
		{"variant", "[Variant \"Crazyhouse\"]\n\n1. e4 *", 1, "isn't supported"},
		{"bad fen", "[SetUp \"1\"]\n[FEN \"nonsense\"]\n\n1. e4 *", 2, "FEN tag"},
		{"bad nag", "1. e4 $ e5 *", 1, "NAG"},
	}
	for _, c := range cases {
		games, errs := Parse(c.text)
		if len(errs) != 1 || len(games) != 0 {
			t.Errorf("%s: games %d, errors %v", c.name, len(games), errs)
			continue
		}
		if e := errs[0]; e.Game != 1 || e.Line != c.line || !strings.Contains(e.Message, c.want) {
			t.Errorf("%s: got %q at line %d, want %q at line %d", c.name, e.Message, e.Line, c.want, c.line)
		}
	}
}

func TestLenientMoves(t *testing.T) {
	g := parseOK(t, "1.e2e4 e7e5 2.Ng1-f3 Nb8c6 3. Bc4! Bc5?! 4. 0-0 Nf6 5. d4 exd4 6. e5 d5 7. exd6e.p. Qxd6 $2 8. Re1+ Kf8 *")[0]
	want := "e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6 d4 exd4 e5 d5 exd6 Qxd6 Re1+ Kf8"
	if got := g.Movetext(); got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
	p := parseOK(t, "[FEN \"8/P7/8/8/8/8/8/k6K w - - 0 1\"]\n\n1. a8Q+ *")[0].Plies[0]
	if p.SAN != "a8=Q+" || p.UCI != "a7a8q" {
		t.Errorf("promotion = %+v", p)
	}
}

func TestSetUpStart(t *testing.T) {
	fen := "4k3/8/8/8/8/8/4P3/4K3 b - - 0 12"
	g := parseOK(t, "[SetUp \"1\"]\n[FEN \""+fen+"\"]\n\n12... Kd7 13. e4 *")[0]
	if g.Start != fen || g.Movetext() != "Kd7 e4" {
		t.Errorf("start %q, moves %q", g.Start, g.Movetext())
	}
	if g.Plies[1].FEN != "8/3k4/8/8/4P3/8/8/4K3 b - - 0 13" {
		t.Errorf("FEN after 13. e4 = %s (no en-passant square: nothing can take)", g.Plies[1].FEN)
	}
	// Hand-written exports often leave space around the Variant value.
	for _, variant := range []string{" Standard ", "FROM POSITION", " fromposition "} {
		if got := parseOK(t, "[Variant \""+variant+"\"]\n\n1. e4 *"); len(got) != 1 || len(got[0].Plies) != 1 {
			t.Errorf("Variant %q: %d games", variant, len(got))
		}
	}
}

func TestGameBoundaries(t *testing.T) {
	// No results, no blank lines: a tag after moves starts the next game.
	text := "[White \"A\"]\n1. e4 e5\n[White \"B\"]\n1. d4\n\n\n\n[White \"C\"]\n[Result \"1-0\"]\n"
	games := parseOK(t, text)
	if len(games) != 3 {
		t.Fatalf("got %d games", len(games))
	}
	if games[0].Result != "*" || games[2].Result != "1-0" || len(games[2].Plies) != 0 {
		t.Errorf("results %s %s, plies %d", games[0].Result, games[2].Result, len(games[2].Plies))
	}
	if games[1].Raw != "[White \"B\"]\n1. d4" {
		t.Errorf("raw = %q", games[1].Raw)
	}
	if g, e := Parse("  \n\n"); len(g) != 0 || len(e) != 0 {
		t.Error("blank text should have no games and no errors")
	}
}

func TestResultTagAndMovetext(t *testing.T) {
	cases := []struct{ text, want string }{
		{"[Result \"*\"]\n\n1. e4 e5 1-0", "1-0"},
		{"[Result \"*\"]\n\n1. e4 e5 1/2-1/2", "1/2-1/2"},
		{"[Result \"*\"]\n\n1. e4 e5 *", "*"},
		{"[Result \"0-1\"]\n\n1. e4 e5 1-0", "0-1"}, // a decisive tag still wins
		{"1. e4 e5 0-1", "0-1"},
	}
	for _, c := range cases {
		if g := parseOK(t, c.text)[0]; g.Result != c.want {
			t.Errorf("Parse(%q).Result = %q, want %q", c.text, g.Result, c.want)
		}
	}
}

func TestStrayResultIsNotAGame(t *testing.T) {
	// A result with nothing before it (or a repeated one) isn't a zero-move game.
	if games := parseOK(t, "1-0\n1-0\n"); len(games) != 0 {
		t.Errorf("stray results made %d games", len(games))
	}
	games := parseOK(t, "[Event \"a\"]\n\n1. e4 e5 1-0\n\n1-0\n[Event \"b\"]\n\n1. d4 *")
	if len(games) != 2 || games[0].Result != "1-0" || games[1].Number != 2 {
		t.Errorf("after a game: %d games, %+v", len(games), games)
	}
	// A game with no tags but with moves is still a game.
	g := parseOK(t, "1. e4 e5 2. Nf3 0-1")[0]
	if len(g.Plies) != 3 || g.Result != "0-1" {
		t.Errorf("movetext only: %d plies, result %q", len(g.Plies), g.Result)
	}
}

func TestParseHeadersSkipsReplay(t *testing.T) {
	full := parseOK(t, readFixture(t, "lichess.pgn"))
	fast, errs := ParseHeaders(readFixture(t, "lichess.pgn"))
	if len(errs) != 0 || len(fast) != len(full) {
		t.Fatalf("games %d, errors %v", len(fast), errs)
	}
	for i := range fast {
		if len(fast[i].Plies) != len(full[i].Plies) || fast[i].Result != full[i].Result {
			t.Errorf("game %d: %d plies, want %d", i+1, len(fast[i].Plies), len(full[i].Plies))
		}
	}
	if p := fast[0].Plies[24]; p.SAN != "Qxc7+" || p.UCI != "" || p.FEN != "" || *p.Clock != 117000 {
		t.Errorf("headers-only ply = %+v", p)
	}
}

func TestImportIDIgnoresFormatting(t *testing.T) {
	a := parseOK(t, "[White \"A\"]\n[Black \"B\"]\n[Date \"2026.01.02\"]\n\n1. e4 {hi} e5 (1... c5) 2. Nf3 $1 *")[0]
	b := parseOK(t, "[Date \"2026.01.02\"]\n[Black \"B\"]\n[White \"A\"]\n[Event \"x\"]\n1.e2e4 e7e5 2.Ng1f3 1-0")[0]
	c := parseOK(t, "[White \"A\"]\n[Black \"B\"]\n[Date \"2026.01.03\"]\n\n1. e4 e5 2. Nf3 *")[0]
	if a.ID() != b.ID() || a.ID() == c.ID() || !strings.HasPrefix(a.ID(), "im-") || len(a.ID()) != 15 {
		t.Errorf("ids: %s %s %s", a.ID(), b.ID(), c.ID())
	}
}

func TestLichessID(t *testing.T) {
	for site, want := range map[string]string{
		"https://lichess.org/abcdEFGH":       "abcdEFGH",
		"https://lichess.org/abcdEFGH/black": "abcdEFGH",
		"https://lichess.org/game/L07dBpjM":  "L07dBpjM", // the export's newer form
		"http://lichess.org/abcd1234":        "abcd1234",
		"https://lichess.org/study/abcdEFGH": "",
		"https://lichess.org/abcdEFG":        "",
		"https://example.org/abcdEFGH":       "",
	} {
		g := &Game{Tags: Tags{{"Site", site}}}
		if got := g.LichessID(); got != want {
			t.Errorf("%s: %q, want %q", site, got, want)
		}
	}
}

func TestWriteLocalRoundTrip(t *testing.T) {
	moves := []string{"e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "g8f6", "f3g5", "d7d5", "e4d5", "f6d5", "g5f7", "e8f7", "d1f3", "f7e6", "b1c3", "c6b4", "a2a3", "b4c2"}
	clocks := make([]int64, len(moves))
	for i := range clocks {
		clocks[i] = 300000 - int64(i)*4000
	}
	clocks[len(clocks)-1] = 9400
	started := time.Date(2026, 12, 3, 15, 4, 5, 0, time.UTC)
	b, err := WriteLocal(Local{
		White: `Eric "the red"`, Black: "Zak", Moves: moves, Clocks: clocks,
		Timed: true, Base: 300000, Inc: 3000, Result: "1-0", Termination: "Normal",
		Started: started, Takebacks: 2,
	})
	if err != nil {
		t.Fatal(err)
	}
	text := string(b)
	for _, line := range strings.Split(text, "\n") {
		if len(line) > 80 {
			t.Errorf("line longer than 80: %q", line)
		}
	}
	if !strings.Contains(text, "1. e4 {[%clk 0:05:00]} 1... e5 {[%clk 0:04:56]}") || !strings.Contains(text, "{[%clk 0:00:09.4]} 1-0") {
		t.Errorf("movetext:\n%s", text)
	}
	g := parseOK(t, text)[0]
	var names []string
	for _, tag := range g.Tags {
		names = append(names, tag.Name)
	}
	wantTags := []string{"Event", "Site", "Date", "Round", "White", "Black", "Result", "UTCDate", "UTCTime", "Variant", "TimeControl", "Termination", "EricsCastleSource", "Takebacks"}
	if !slices.Equal(names, wantTags) {
		t.Errorf("tags = %v", names)
	}
	if g.Tags.Get("White") != `Eric "the red"` || g.Tags.Get("TimeControl") != "300+3" || g.Tags.Get("Date") != "2026.12.03" || g.Tags.Get("UTCTime") != "15:04:05" {
		t.Errorf("tags = %v", g.Tags)
	}
	for i, p := range g.Plies {
		if p.UCI != moves[i] || *p.Clock != clocks[i] {
			t.Errorf("ply %d = %s %d, want %s %d", i+1, p.UCI, *p.Clock, moves[i], clocks[i])
		}
	}
}

func TestWriteLocalBotGame(t *testing.T) {
	b, err := WriteLocal(Local{
		White: "Eric", Black: "Stockfish (1800)", Moves: []string{"f2f3", "e7e5", "g2g4", "d8h4"},
		Result: "0-1", Termination: "Normal", Ending: "checkmate", Started: time.Date(2026, 12, 3, 15, 4, 5, 0, time.UTC),
		BlackElo: 1800, Bot: "Stockfish 19, Elo 1800", Hints: 3, Takebacks: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	g := parseOK(t, string(b))[0]
	var names []string
	for _, tag := range g.Tags {
		names = append(names, tag.Name)
	}
	want := []string{"Event", "Site", "Date", "Round", "White", "Black", "Result", "UTCDate", "UTCTime", "BlackElo", "Variant", "TimeControl", "Termination", "EricsCastleSource", "EricsCastleEnding", "Bot", "Hints", "Takebacks"}
	if !slices.Equal(names, want) {
		t.Errorf("tags = %v", names)
	}
	if g.Tags.Get("Variant") != "Standard" || g.Tags.Get("EricsCastleEnding") != "checkmate" || g.Tags.Get("BlackElo") != "1800" || g.Tags.Get("Bot") != "Stockfish 19, Elo 1800" || g.Tags.Get("Hints") != "3" || len(g.Plies) != 4 {
		t.Errorf("tags = %v", g.Tags)
	}
	// A game between people has none of them.
	b, _ = WriteLocal(Local{White: "A", Black: "B", Result: "*", Started: time.Now()})
	for _, tag := range []string{"WhiteElo", "BlackElo", "Bot", "Hints"} {
		if strings.Contains(string(b), "["+tag+" ") {
			t.Errorf("a game between people has %s:\n%s", tag, b)
		}
	}
}

func TestWriteLocalFromPositionUntimed(t *testing.T) {
	fen := "4k3/8/8/8/8/8/4P3/4K3 b - - 0 12"
	b, err := WriteLocal(Local{White: "A", Black: "B", Start: fen, Moves: []string{"e8d7", "e2e4"}, Result: "*", Termination: "Normal", Started: time.Now()})
	if err != nil {
		t.Fatal(err)
	}
	text := string(b)
	if !strings.Contains(text, "[SetUp \"1\"]\n[FEN \""+fen+"\"]") || !strings.Contains(text, "[Variant \"From Position\"]") || !strings.Contains(text, "[TimeControl \"-\"]") || !strings.Contains(text, "\n12... Kd7 13. e4 *\n") {
		t.Errorf("got:\n%s", text)
	}
	if _, err := WriteLocal(Local{Moves: []string{"e2e5"}, Result: "*"}); err == nil {
		t.Error("an illegal move was written")
	}
	if _, err := WriteLocal(Local{Result: "2-0"}); err == nil {
		t.Error("a bad result was written")
	}
}

func TestFormatAndParseClock(t *testing.T) {
	for ms, want := range map[int64]string{0: "0:00:00", 298000: "0:04:58", 3723000: "1:02:03", 9400: "0:00:09.4", 19400: "0:00:19", -5: "0:00:00"} {
		if got := FormatClock(ms); got != want {
			t.Errorf("FormatClock(%d) = %s, want %s", ms, got, want)
		}
	}
	for s, want := range map[string]int64{"0:04:58": 298000, "1:02:03": 3723000, "0:00:01.4": 1400, "04:58": 298000} {
		if got, ok := parseClock(s); !ok || got != want {
			t.Errorf("parseClock(%s) = %d %v", s, got, ok)
		}
	}
	for _, s := range []string{"", "5", "a:b:c", "1:2:3:4", "-1:00"} {
		if _, ok := parseClock(s); ok {
			t.Errorf("parseClock(%q) should fail", s)
		}
	}
}

func TestCheckFEN(t *testing.T) {
	cases := map[string]bool{
		StartFEN:                             true,
		"4k3/8/8/8/8/8/8/4K3 w - - 0 1":      true,
		"4k3/8/8/8/8/8/8/4K3 w - -":          true, // EPD
		"8/8/8/8/8/8/8/4K3 w - - 0 1":        false,
		"4k3/8/8/8/8/8/8/3KK3 w - - 0 1":     false,
		"P3k3/8/8/8/8/8/8/4K3 w - - 0 1":     false,
		"4k3/4Q3/8/8/8/8/8/4K3 w - - 0 1":    false, // black, not to move, is in check
		"2r5/8/8/8/8/4k3/2N5/2K5 w - - 0 1":  false, // the knight is pinned, but still checks
		"4k3/8/8/7B/8/8/8/4K3 w - - 0 1":     false, // bishop check
		"4k3/8/8/8/8/8/4R3/4K3 w - - 0 1":    false, // rook check
		"8/8/8/4k3/3P4/8/8/4K3 w - - 0 1":    false, // pawn check
		"4k3/8/8/8/8/8/4P3/K3R3 w - - 0 1":   true,  // the pawn blocks the rook
		"4k3/8/8/8/8/8/8/4K3 x - - 0 1":      false,
		"rubbish":                            false,
		"4k3/8/8/8/8/8/8/4K3  w  -  -  0  1": true,
	}
	for fen, ok := range cases {
		if _, err := CheckFEN(fen); (err == nil) != ok {
			t.Errorf("CheckFEN(%q) = %v, want ok=%v", fen, err, ok)
		}
	}
}

func TestNumberedAndStartOrEmpty(t *testing.T) {
	for _, c := range []struct {
		ply  int
		sans []string
		want string
	}{
		{0, []string{"e4", "e5", "Nf3"}, "1. e4 e5 2. Nf3"},
		{4, []string{"Bb5", "a6", "Ba4"}, "3. Bb5 a6 4. Ba4"},
		{5, []string{"a6", "Ba4", "Nf6", "O-O"}, "3...a6 4. Ba4 Nf6 5. O-O"},
		{1, []string{"e5"}, "1...e5"},
		{0, nil, ""},
	} {
		if got := Numbered(c.ply, c.sans); got != c.want {
			t.Errorf("Numbered(%d, %v) = %q, want %q", c.ply, c.sans, got, c.want)
		}
	}
	for _, c := range []struct{ start, want string }{
		{"", ""},
		{StartFEN, ""},
		{" " + StartFEN + "\n", ""},
		{"4k3/8/8/8/8/8/8/4K3 w - - 0 1", "4k3/8/8/8/8/8/8/4K3 w - - 0 1"},
		{strings.TrimSuffix(StartFEN, "1") + "5", strings.TrimSuffix(StartFEN, "1") + "5"}, // the counters aren't forgiven
	} {
		if got := StartOrEmpty(c.start); got != c.want {
			t.Errorf("StartOrEmpty(%q) = %q, want %q", c.start, got, c.want)
		}
	}
}

func TestReplayAndKey(t *testing.T) {
	pos, err := Replay("", []string{"e2e4", "e7e5", "e1e2"})
	if err != nil || len(pos) != 3 {
		t.Fatalf("replay: %v", err)
	}
	if _, err := Replay("", []string{"e2e4", "e2e4"}); err == nil || !strings.Contains(err.Error(), "move 2") {
		t.Errorf("err = %v", err)
	}
	// Castling as chess.js writes it.
	if _, err := Replay("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", []string{"e1g1", "e8c8"}); err != nil {
		t.Errorf("castling: %v", err)
	}
	// The en-passant square only counts when the capture is possible.
	a, _ := KeyFromFEN("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1")
	b, _ := KeyFromFEN("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")
	if a != b || a != "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -" {
		t.Errorf("keys %q %q", a, b)
	}
	c, _ := KeyFromFEN("rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1")
	if !strings.HasSuffix(c, " e3") {
		t.Errorf("a possible en-passant capture was dropped: %q", c)
	}
}

func TestErrorInsideVariationRecovers(t *testing.T) {
	games, errs := Parse("1. e4 (1. d4 Kxh8) e5 1-0\n1. d4 d5 *")
	// The illegal move inside a variation isn't checked (variations aren't
	// replayed), so both games are read.
	if len(games) != 2 || len(errs) != 0 {
		t.Fatalf("games %d, errors %v", len(games), errs)
	}
	// An unclosed variation is found where the next game's tags begin.
	games, errs = Parse("1. e4 e5 (1... c5 2. Nf3 ( 2. Kxh8 1-0\n\n[White \"B\"]\n1. d4 d5 *")
	if len(errs) != 1 || errs[0].Line != 3 || len(games) != 1 || games[0].Movetext() != "d4 d5" {
		t.Fatalf("games %d, errors %v", len(games), errs)
	}
}

// Found in review: text around the games that isn't a game, and boundaries
// that used to cost a game.
func TestNotAGame(t *testing.T) {
	cases := []struct {
		name, text string
		games      int
	}{
		{"a comment before the first tag", "; exported by X\n[Event \"a\"]\n\n1. e4 *\n", 1},
		{"a comment after a result", "[Event \"a\"]\n\n1. e4 e5 1-0 {White wins}\n\n[Event \"b\"]\n\n1. d4 *\n", 2},
		{"a byte-order mark in the middle", "\ufeff[Event \"a\"]\r\n\r\n1. e4 *\r\n\ufeff[Event \"b\"]\r\n\r\n1. d4 *\r\n", 2},
		{"e.p. as a word of its own", "[Event \"a\"]\n\n1. e4 Nf6 2. e5 d5 3. exd6 e.p. *\n", 1},
	}
	for _, c := range cases {
		games := parseOK(t, c.text)
		if len(games) != c.games {
			t.Errorf("%s: %d games, want %d", c.name, len(games), c.games)
		}
		for i, g := range games {
			if g.Number != i+1 {
				t.Errorf("%s: game %d is numbered %d", c.name, i+1, g.Number)
			}
		}
	}
	// A broken tag starts the next game (which it spoils) and leaves the
	// game before it, which had no result, alone.
	games, errs := Parse("[Event \"a\"]\n\n1. e4 e5\n\n[Event \"b]\n[White \"x\"]\n\n1. d4 *\n")
	if len(games) != 1 || games[0].Tags.Get("Event") != "a" || len(errs) != 1 || errs[0].Game != 2 || errs[0].Line != 5 {
		t.Errorf("broken tag: games %v, errors %v", games, errs)
	}
}

func TestLichessPagesAreNotGameIDs(t *testing.T) {
	g := &Game{Tags: Tags{{"Site", "https://lichess.org/analysis"}}}
	if id := g.LichessID(); id != "" {
		t.Errorf("an analysis-board export got the Lichess id %q", id)
	}
}

func TestClockOnlyDigits(t *testing.T) {
	for _, s := range []string{"Inf:00", "NaN:00", "1e3:00", "0x1p2:00", "-1:00"} {
		if _, ok := parseClock(s); ok {
			t.Errorf("parseClock(%q) was accepted", s)
		}
	}
}

// Castling rights the pieces don't allow, and an en-passant square with no
// pawn that could have passed it, are dropped: the chess library would
// otherwise castle a missing king or take onto an empty square.
func TestImpossibleRightsAreDropped(t *testing.T) {
	if _, err := Replay("4k3/8/8/8/8/8/8/K7 w K - 0 1", []string{"e1g1"}); err == nil {
		t.Error("castled without a king on e1")
	}
	if _, err := Replay("4k3/8/8/8/8/8/8/4K3 w K - 0 1", []string{"e1g1"}); err == nil {
		t.Error("castled without a rook on h1")
	}
	if _, err := Replay("4k3/8/8/8/8/8/3P4/4K3 w - e3 0 1", []string{"d2e3"}); err == nil {
		t.Error("took en passant onto an empty square")
	}
	pos, err := CheckFEN("r3k2r/8/8/8/8/8/8/4K3 w KQkq - 0 1")
	if err != nil || !strings.Contains(FEN(pos), " w kq ") {
		t.Errorf("rights not tidied: %v %v", pos, err)
	}
}

func TestEachMatchesParse(t *testing.T) {
	text := readFixture(t, "malformed.pgn")
	games, errs := Parse(text)
	var seen []*Game
	eachErrs := Each(text, func(g *Game) { seen = append(seen, g) })
	if len(seen) != len(games) || len(eachErrs) != len(errs) {
		t.Fatalf("Each gave %d games and %d errors, Parse %d and %d", len(seen), len(eachErrs), len(games), len(errs))
	}
	for i := range games {
		if seen[i].Number != games[i].Number || seen[i].Raw != games[i].Raw {
			t.Errorf("game %d differs: %d vs %d", i, seen[i].Number, games[i].Number)
		}
	}
}

func TestChessComID(t *testing.T) {
	for tags, want := range map[string]string{
		`[Link "https://www.chess.com/game/live/186857487618"]`:   "cc-live-186857487618",
		`[Link "https://www.chess.com/game/daily/1034198172"]`:    "cc-daily-1034198172",
		`[Site "https://www.chess.com/live/game/123456"]`:         "cc-live-123456", // the older form
		`[Link "https://www.chess.com/daily/game/77?tab=review"]`: "cc-daily-77",
		`[Site "Chess.com"]`: "",
		`[Link "https://www.chess.com/analysis/game/live/1"]`: "",
	} {
		games, errs := Parse(tags + "\n1. e4 *\n")
		if len(games) != 1 {
			t.Fatalf("%s: %v", tags, errs)
		}
		id := games[0].ID()
		if want == "" && !strings.HasPrefix(id, "im-") || want != "" && id != want {
			t.Errorf("%s: id %s, want %s", tags, id, cmp.Or(want, "im-…"))
		}
	}
}

// GameAt reads one game of a file by Parse's number, with the file's number and line, and leaves the rest unread.
func TestGameAt(t *testing.T) {
	text := "[Event \"one\"]\n\n1. e4 e5 *\n\n[Event \"two\"]\n\n1. e4 Qxh7 *\n\n[Event \"three\"]\n\n1. d4 d5 2. c4 *\n"
	g := GameAt(text, 3)
	if g == nil || g.Number != 3 || g.Line != 9 || len(g.Plies) != 3 || g.Tags.Get("Event") != "three" || g.Plies[2].UCI != "c2c4" {
		t.Fatalf("game 3 = %+v", g)
	}
	if GameAt(text, 2) != nil { // its mainline doesn't replay: Parse refuses it too
		t.Error("game 2, which can't be read, came back")
	}
	if GameAt(text, 4) != nil || GameAt(text, 0) != nil {
		t.Error("a game the text doesn't have came back")
	}
	all, _ := Parse(text)
	if len(all) != 2 || all[1].Number != g.Number || all[1].Line != g.Line {
		t.Errorf("Parse numbers them otherwise: %+v", all)
	}
}
