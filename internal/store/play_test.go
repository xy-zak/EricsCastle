package store

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func foolsMate() PlayState {
	return PlayState{
		White: "Eric", Black: "Zak", Opponent: "friend",
		TimeControl: &TimeControl{Base: 300000, Inc: 3000},
		Moves:       []string{"f2f3", "e7e5", "g2g4", "d8h4"},
		Clocks:      []int64{299000, 298000, 297000, 296000},
		Started:     "2026-12-03T15:04:05Z",
	}
}

func TestPlaySaveLoadClear(t *testing.T) {
	s, _ := Open(t.TempDir())
	if _, err := s.Play(); !errors.Is(err, ErrNotFound) || !strings.Contains(err.Error(), "No game in progress.") {
		t.Fatalf("no game: %v", err)
	}
	saved, err := s.SavePlay(PlayState{Moves: []string{"e2e4"}})
	if err != nil {
		t.Fatal(err)
	}
	if saved.White != "White" || saved.Black != "Black" || saved.Opponent != "friend" || saved.Started == "" || saved.Clocks == nil {
		t.Errorf("defaults not filled in: %+v", saved)
	}
	got, err := s.Play()
	if err != nil || got.Moves[0] != "e2e4" || got.Started != saved.Started {
		t.Fatalf("play = %+v, %v", got, err)
	}
	if err := s.ClearPlay(); err != nil {
		t.Fatal(err)
	}
	if err := s.ClearPlay(); err != nil {
		t.Fatalf("clearing twice: %v", err)
	}
	if _, err := s.Play(); !errors.Is(err, ErrNotFound) {
		t.Fatalf("after clear: %v", err)
	}
}

func TestPlayValidation(t *testing.T) {
	s, _ := Open(t.TempDir())
	cases := []struct {
		name   string
		change func(*PlayState)
		want   string
	}{
		{"illegal move", func(p *PlayState) { p.Moves[1] = "e7e4" }, "move 2"},
		{"not uci", func(p *PlayState) { p.Moves[0] = "f3" }, "UCI"},
		{"moves after mate", func(p *PlayState) { p.Moves = append(p.Moves, "e1f2"); p.Clocks = append(p.Clocks, 1) }, "move 5"},
		{"clock count", func(p *PlayState) { p.Clocks = p.Clocks[:3] }, "one clock reading per move"},
		{"clocks untimed", func(p *PlayState) { p.TimeControl = nil }, "untimed game can't have clocks"},
		{"negative clock", func(p *PlayState) { p.Clocks[0] = -1 }, "clock reading"},
		{"zero time control", func(p *PlayState) { p.TimeControl = &TimeControl{} }, "time control"},
		{"opponent", func(p *PlayState) { p.Opponent = "ghost" }, "opponent"},
		{"long name", func(p *PlayState) { p.White = strings.Repeat("é", 101) }, "100 characters"},
		{"bad start", func(p *PlayState) { p.Start = "8/8/8/8/8/8/8/8 w - - 0 1"; p.Moves, p.Clocks = nil, nil }, "start position"},
		{"bad time", func(p *PlayState) { p.Started = "yesterday" }, "started"},
	}
	for _, c := range cases {
		ps := foolsMate()
		c.change(&ps)
		_, err := s.SavePlay(ps)
		if !errors.Is(err, ErrInvalid) || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v, want ErrInvalid with %q", c.name, err, c.want)
		}
	}
	if _, err := s.SavePlay(foolsMate()); err != nil {
		t.Errorf("a good game was refused: %v", err)
	}
	ps := PlayState{Start: "4k3/8/8/8/8/8/4P3/4K3 b - - 0 12", Moves: []string{"e8d7", "e2e4"}}
	if _, err := s.SavePlay(ps); err != nil {
		t.Errorf("a game from a position was refused: %v", err)
	}
}

func TestBrokenPlayFileIsSetAside(t *testing.T) {
	s, _ := Open(t.TempDir())
	os.MkdirAll(s.path("play"), 0o755)
	os.WriteFile(s.path(playFile), []byte(`{"moves":["e2e5"]}`), 0o644)
	if _, err := s.Play(); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unplayable file: %v", err)
	}
	if _, err := os.Stat(s.path(playFile)); !os.IsNotExist(err) {
		t.Error("the unplayable file is still there")
	}
	// A second one in the same second gets its own name instead of overwriting the first.
	os.WriteFile(s.path(playFile), []byte(`{"moves":["e2e5"]}`), 0o644)
	if _, err := s.Play(); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second unplayable file: %v", err)
	}
	if aside, _ := filepath.Glob(s.path(playFile) + ".broken-*"); len(aside) != 2 {
		t.Errorf("set aside files: %v", aside)
	}
}

func TestFinishPlay(t *testing.T) {
	s, _ := Open(t.TempDir())
	s.SavePlay(foolsMate())
	id, err := s.FinishPlay(foolsMate(), "0-1", "checkmate")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(id, "pl-20261203-") {
		t.Errorf("id = %s", id)
	}
	b, err := s.ReadGame(id)
	if err != nil {
		t.Fatal(err)
	}
	text := string(b)
	for _, want := range []string{
		`[Event "Casual game"]`, `[Site "Eric's Castle"]`, `[White "Eric"]`, `[Result "0-1"]`,
		`[TimeControl "300+3"]`, `[Termination "Normal"]`, `[EricsCastleSource "local"]`,
		"1. f3 {[%clk 0:04:59]} 1... e5 {[%clk 0:04:58]} 2. g4 {[%clk 0:04:57]} 2... Qh4# {[%clk 0:04:56]} 0-1",
	} {
		if !strings.Contains(strings.ReplaceAll(text, "\n", " "), want) {
			t.Errorf("PGN lacks %s:\n%s", want, text)
		}
	}
	if _, err := s.Play(); !errors.Is(err, ErrNotFound) {
		t.Error("finishing didn't clear the game in progress")
	}
}

func TestFinishPlayOnce(t *testing.T) {
	s, _ := Open(t.TempDir())
	s.SavePlay(foolsMate())
	ids := make([]string, 8)
	var wg sync.WaitGroup
	for i := range ids {
		wg.Go(func() {
			id, err := s.FinishPlay(foolsMate(), "0-1", "checkmate")
			if err != nil {
				t.Error(err)
			}
			ids[i] = id
		})
	}
	wg.Wait()
	for _, id := range ids[1:] {
		if id != ids[0] {
			t.Fatalf("one game finished under several ids: %v", ids)
		}
	}
	if games, _ := s.ListGames(); len(games) != 1 {
		t.Errorf("%d games saved, want 1", len(games))
	}
	// A different game is saved as a new one.
	other := foolsMate()
	other.Started = "2026-12-03T16:00:00Z"
	if id, _ := s.FinishPlay(other, "0-1", "checkmate"); id == ids[0] || id == "" {
		t.Errorf("a second game got id %q", id)
	}
	// Finishing the first game again, after another one, still gets its id back.
	if id, err := s.FinishPlay(foolsMate(), "0-1", "checkmate"); err != nil || id != ids[0] {
		t.Errorf("the first game again: %q, %v, want %q", id, err, ids[0])
	}
	if games, _ := s.ListGames(); len(games) != 2 {
		t.Errorf("%d games saved, want 2", len(games))
	}
}

func TestFinishPlayChecksTheEnding(t *testing.T) {
	s, _ := Open(t.TempDir())
	opening := PlayState{Moves: []string{"e2e4", "e7e5"}}
	timed := PlayState{Moves: []string{"e2e4", "e7e5"}, TimeControl: &TimeControl{Base: 60000}, Clocks: []int64{60000, 60000}}
	cases := []struct {
		ps                  PlayState
		result, termination string
		ok                  bool
	}{
		{foolsMate(), "1-0", "checkmate", false}, // wrong winner
		{foolsMate(), "0-1", "checkmate", true},
		{opening, "1-0", "checkmate", false}, // no mate on the board
		{opening, "1/2-1/2", "stalemate", false},
		{opening, "1-0", "resignation", true},
		{opening, "1/2-1/2", "resignation", false},
		{opening, "1/2-1/2", "agreement", true},
		{opening, "1-0", "agreement", false},
		{timed, "0-1", "time", true},
		{timed, "*", "time", false},
		{opening, "0-1", "time", false},            // no clocks to lose on
		{foolsMate(), "1-0", "resignation", false}, // the mated side can't win
		{foolsMate(), "1/2-1/2", "agreement", false},
		{opening, "1-0", "boredom", false},
		{PlayState{Start: "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"}, "1/2-1/2", "stalemate", true},
	}
	for i, c := range cases {
		id, err := s.FinishPlay(c.ps, c.result, c.termination)
		if (err == nil) != c.ok {
			t.Errorf("case %d (%s %s): %v", i, c.result, c.termination, err)
		}
		if err == nil && c.termination == "time" {
			if b, _ := s.ReadGame(id); !strings.Contains(string(b), `[Termination "Time forfeit"]`) {
				t.Errorf("a loss on time isn't a Time forfeit:\n%s", b)
			}
		}
	}
}

func TestTimeControlInWholeSeconds(t *testing.T) {
	s, _ := Open(t.TempDir())
	if _, err := s.SavePlay(PlayState{TimeControl: &TimeControl{Base: 1500}}); !errors.Is(err, ErrInvalid) {
		t.Errorf("1.5 s base: %v", err)
	}
	ps, err := s.SavePlay(PlayState{Start: "r3k2r/8/8/8/8/8/8/4K3 w KQkq -"})
	if err != nil || ps.Start != "r3k2r/8/8/8/8/8/8/4K3 w kq - 0 1" {
		t.Errorf("the start isn't kept in one form: %q %v", ps.Start, err)
	}
}

func botGame() PlayState {
	ps := foolsMate()
	ps.White, ps.Black, ps.Opponent = "Eric", "Stockfish (1800)", "bot"
	ps.Bot = &Bot{Elo: 1800, Side: "black"}
	ps.Options.Hints = true
	ps.Hints = 2
	return ps
}

func TestPlayBotValidation(t *testing.T) {
	s, _ := Open(t.TempDir())
	cases := []struct {
		name   string
		change func(*PlayState)
		want   string
	}{
		{"no bot", func(p *PlayState) { p.Bot = nil }, "needs the bot's Elo and side"},
		{"friend with a bot", func(p *PlayState) { p.Opponent = "friend" }, "only a game against the bot"},
		{"elo low", func(p *PlayState) { p.Bot.Elo = 1319 }, "between 1320 and 3190"},
		{"elo high", func(p *PlayState) { p.Bot.Elo = 3191 }, "between 1320 and 3190"},
		{"side", func(p *PlayState) { p.Bot.Side = "random" }, "white or black"},
	}
	for _, c := range cases {
		ps := botGame()
		c.change(&ps)
		if _, err := s.SavePlay(ps); !errors.Is(err, ErrInvalid) || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v, want ErrInvalid with %q", c.name, err, c.want)
		}
	}
	ps := botGame()
	ps.Hints = -3
	saved, err := s.SavePlay(ps)
	if err != nil || saved.Bot.Elo != 1800 || saved.Bot.Side != "black" || !saved.Options.Hints || saved.Hints != 0 {
		t.Fatalf("saved = %+v, %v", saved, err)
	}
	for _, elo := range []int{MinElo, MaxElo} {
		ps := botGame()
		ps.Bot.Elo = elo
		if _, err := s.SavePlay(ps); err != nil {
			t.Errorf("Elo %d: %v", elo, err)
		}
	}
}

func TestFinishBotGame(t *testing.T) {
	s, _ := Open(t.TempDir())
	id, err := s.FinishPlayBy(botGame(), "0-1", "checkmate", "Stockfish 19")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := s.ReadGame(id)
	text := string(b)
	for _, want := range []string{`[Black "Stockfish (1800)"]`, `[BlackElo "1800"]`, `[Bot "Stockfish 19, Elo 1800"]`, `[Hints "2"]`, `[Event "Casual game"]`} {
		if !strings.Contains(text, want) {
			t.Errorf("PGN lacks %s:\n%s", want, text)
		}
	}
	if strings.Contains(text, "WhiteElo") {
		t.Errorf("the person got an Elo:\n%s", text)
	}
	// The bot as White, no hints used.
	ps := botGame()
	ps.White, ps.Black, ps.Bot.Side, ps.Hints, ps.Started = "Stockfish (2400)", "Eric", "white", 0, "2026-12-03T16:00:00Z"
	ps.Bot.Elo = 2400
	id, err = s.FinishPlayBy(ps, "0-1", "checkmate", "Stockfish 19")
	if err != nil {
		t.Fatal(err)
	}
	b, _ = s.ReadGame(id)
	text = string(b)
	if !strings.Contains(text, `[WhiteElo "2400"]`) || strings.Contains(text, "BlackElo") || strings.Contains(text, "[Hints") || !strings.Contains(text, `[Bot "Stockfish 19, Elo 2400"]`) {
		t.Errorf("bot as White:\n%s", text)
	}
}
