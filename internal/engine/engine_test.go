package engine

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/engine/enginetest"

	"github.com/corentings/chess/v2"
)

func TestMain(m *testing.M) {
	if runStubEngine() {
		return
	}
	if enginetest.IsEngine() {
		enginetest.Run()
	}
	os.Exit(m.Run())
}

// fakeManager is a Manager whose engine is the fake, with small resources.
func fakeManager(t *testing.T, opts Options) *Manager {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "engine")
	enginetest.Install(t, dir)
	if opts.Threads == 0 {
		opts.Threads = 1
	}
	if opts.HashMB == 0 {
		opts.HashMB = 32
	}
	m := New(dir, opts)
	t.Cleanup(m.Close)
	return m
}

func ctxT(t *testing.T) context.Context {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	return ctx
}

// legal reports whether uci is a legal move after moves from the start (or fen).
func legal(t *testing.T, fen string, moves []string, uci string) bool {
	t.Helper()
	pos := chess.StartingPosition()
	if fen != "" {
		pos = &chess.Position{}
		if err := pos.UnmarshalText([]byte(fen)); err != nil {
			t.Fatal(err)
		}
	}
	find := func(u string) *chess.Move {
		for _, m := range pos.ValidMoves() {
			if (chess.UCINotation{}).Encode(pos, &m) == u {
				return &m
			}
		}
		return nil
	}
	for _, u := range moves {
		m := find(u)
		if m == nil {
			t.Fatalf("test move %s isn't legal", u)
		}
		pos = pos.Update(m)
	}
	return find(uci) != nil
}

func hasLine(lines []string, want string) bool { return slices.Contains(lines, want) }

func TestSnapshotParsing(t *testing.T) {
	s := newSnapshot(2)
	cases := []struct {
		line string
		ok   bool
	}{
		{"info string NNUE evaluation using nn-1.nnue", false},
		{"info depth 1 seldepth 1 multipv 1 score cp 18 nodes 20 nps 10000 hashfull 0 tbhits 0 time 2 pv e2e4", true},
		{"info depth 2 seldepth 2 multipv 1 score cp 35 lowerbound nodes 40 nps 1000 time 3 pv e2e4", false},
		{"info depth 2 seldepth 3 multipv 2 score mate -3 wdl 0 0 1000 nodes 60 nps 1000 time 4 pv d2d4 d7d5", true},
		{"info depth 2 multipv 3 score cp 1 pv c2c4", false}, // beyond MultiPV
		{"info depth 2 currmove e2e4 currmovenumber 1", false},
		{"info depth 2 score cp 10 nodes 5", false}, // no pv
		{"bestmove e2e4", false},
	}
	for _, c := range cases {
		if got := s.add(c.line); got != c.ok {
			t.Errorf("add(%q) = %v, want %v", c.line, got, c.ok)
		}
	}
	in := s.info()
	if len(in.Lines) != 2 || in.Depth != 2 || in.SelDepth != 3 || in.Nodes != 60 || in.TimeMS != 4 {
		t.Fatalf("info = %+v", in)
	}
	if l := in.Lines[0]; l.MultiPV != 1 || *l.CP != 18 || l.Mate != nil || l.PV[0] != "e2e4" {
		t.Errorf("line 1 = %+v", l)
	}
	if l := in.Lines[1]; l.MultiPV != 2 || l.CP != nil || *l.Mate != -3 || strings.Join(l.PV, " ") != "d2d4 d7d5" {
		t.Errorf("line 2 = %+v", l)
	}
	if b, p, ok := parseBestMove("bestmove e7e8q ponder a2a1"); !ok || b != "e7e8q" || p != "a2a1" {
		t.Errorf("bestmove = %q %q %v", b, p, ok)
	}
	if b, _, ok := parseBestMove("bestmove (none)"); !ok || b != "(none)" {
		t.Errorf("bestmove (none) = %q", b)
	}
}

func TestGoCommand(t *testing.T) {
	cases := map[string]Limits{
		"go infinite":      {},
		"go nodes 250000":  {Nodes: 250000},
		"go movetime 1500": {MoveTime: 1500 * time.Millisecond},
		"go depth 12":      {Depth: 12},
		"go wtime 60000 btime 59000 winc 2000 binc 2000": {WTime: time.Minute, BTime: 59 * time.Second, WInc: 2 * time.Second, BInc: 2 * time.Second},
	}
	for want, l := range cases {
		if got := goCommand(l); got != want {
			t.Errorf("goCommand(%+v) = %q, want %q", l, got, want)
		}
	}
}

func TestOptionParsing(t *testing.T) {
	o, ok := parseOption("option name UCI_Elo type spin default 1320 min 1320 max 3190")
	if !ok || o.name != "UCI_Elo" || !o.hasRange || o.min != 1320 || o.max != 3190 {
		t.Errorf("UCI_Elo = %+v", o)
	}
	o, ok = parseOption("option name Clear Hash type button")
	if !ok || o.name != "Clear Hash" || o.hasRange {
		t.Errorf("Clear Hash = %+v", o)
	}
}

func TestNotInstalled(t *testing.T) {
	m := New(filepath.Join(t.TempDir(), "engine"), Options{})
	defer m.Close()
	if s := m.Status(); s.State != "missing" || s.Licence != LicenceURL || s.Source != SourceURL || s.Cores < 1 || s.Threads < 1 || s.HashMB != 256 {
		t.Errorf("status = %+v", s)
	}
	if _, err := m.Search(ctxT(t), Request{Limits: Limits{Nodes: 1}}); !errors.Is(err, ErrNotInstalled) {
		t.Errorf("Search: %v", err)
	}
	if _, err := m.Hint(ctxT(t), Request{Limits: Limits{Nodes: 1}}); !errors.Is(err, ErrNotInstalled) {
		t.Errorf("Hint: %v", err)
	}
	if err := m.Analyse(ctxT(t), "", 3, func(Info) {}); !errors.Is(err, ErrNotInstalled) {
		t.Errorf("Analyse: %v", err)
	}
}

func TestSearch(t *testing.T) {
	log := enginetest.LogTo(t)
	m := fakeManager(t, Options{Threads: 6, HashMB: 512})
	if s := m.Status(); s.State != "ready" || s.Name != enginetest.Name || !s.Custom || s.Threads != 6 || s.HashMB != 512 {
		t.Fatalf("status = %+v", s)
	}
	moves := []string{"e2e4", "e7e5", "g1f3"}
	res, err := m.Search(ctxT(t), Request{Moves: moves, Limits: Limits{Nodes: 100000}})
	if err != nil {
		t.Fatal(err)
	}
	if !legal(t, "", moves, res.Best) || res.Ponder == "" {
		t.Errorf("best %q ponder %q", res.Best, res.Ponder)
	}
	if len(res.Info.Lines) != 1 || res.Info.Depth != 3 || res.Info.Lines[0].PV[0] != res.Best {
		t.Errorf("info = %+v", res.Info)
	}
	cmds := log()
	for _, want := range []string{
		"uci", "setoption name Threads value 4", "setoption name Hash value 512", "setoption name MultiPV value 1",
		"setoption name UCI_LimitStrength value false", "isready",
		"position startpos moves e2e4 e7e5 g1f3", "go nodes 100000",
	} {
		if !hasLine(cmds, want) {
			t.Errorf("engine didn't get %q: %q", want, cmds)
		}
	}

	// a FEN, and options aren't sent again when unchanged
	fen := "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3"
	res, err = m.Search(ctxT(t), Request{FEN: fen, Moves: []string{"f1b5"}, Limits: Limits{Depth: 2}})
	if err != nil || !legal(t, fen, []string{"f1b5"}, res.Best) {
		t.Fatalf("FEN search: %v %q", err, res.Best)
	}
	cmds = log()
	if !hasLine(cmds, "position fen "+fen+" moves f1b5") {
		t.Errorf("no position fen: %q", cmds)
	}
	n := 0
	for _, c := range cmds {
		if strings.HasPrefix(c, "setoption name Threads") {
			n++
		}
	}
	if n != 1 {
		t.Errorf("Threads sent %d times", n)
	}

	// the live engine gets a third of the threads and a quarter of the hash
	if _, err := m.Hint(ctxT(t), Request{Limits: Limits{Nodes: 1}}); err != nil {
		t.Fatal(err)
	}
	cmds = log()
	for _, want := range []string{"setoption name Threads value 2", "setoption name Hash value 128"} {
		if !hasLine(cmds, want) {
			t.Errorf("live engine didn't get %q", want)
		}
	}

	// Configure is picked up before the next search
	m.Configure(3, 64)
	if s := m.Status(); s.Threads != 3 || s.HashMB != 64 {
		t.Errorf("after Configure: %+v", s)
	}
	if _, err := m.Search(ctxT(t), Request{Limits: Limits{Nodes: 1}}); err != nil {
		t.Fatal(err)
	}
	cmds = log()
	for _, want := range []string{"setoption name Threads value 2", "setoption name Hash value 64"} {
		if !hasLine(cmds[len(cmds)-6:], want) {
			t.Errorf("after Configure, no %q in %q", want, cmds[len(cmds)-6:])
		}
	}
}

func TestSearchEndings(t *testing.T) {
	m := fakeManager(t, Options{})
	// mated: no legal move
	res, err := m.Search(ctxT(t), Request{FEN: "7k/6Q1/6K1/8/8/8/8/8 b - - 0 1", Limits: Limits{Nodes: 1}})
	if err != nil || res.Best != "(none)" {
		t.Errorf("mated: %v %q", err, res.Best)
	}
	// mate in one is found and scored as a mate
	res, err = m.Search(ctxT(t), Request{FEN: "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", Limits: Limits{Depth: 3}})
	if err != nil || res.Best != "a1a8" || len(res.Info.Lines) == 0 || res.Info.Lines[0].Mate == nil || *res.Info.Lines[0].Mate != 1 {
		t.Errorf("mate in one: %v %+v", err, res)
	}
}

func TestBadRequest(t *testing.T) {
	m := fakeManager(t, Options{})
	if _, err := m.Search(ctxT(t), Request{FEN: "8/8/8/8/8/8/8/8 w - - 0 1\nquit"}); !errors.Is(err, errBadPosition) {
		t.Errorf("FEN with a newline: %v", err)
	}
	if _, err := m.Search(ctxT(t), Request{Moves: []string{"e2e4 quit"}}); !errors.Is(err, errBadMoves) {
		t.Errorf("bad move: %v", err)
	}
	for _, fen := range []string{
		"8/8/8/8/8/8/8/8 w - - 0 1 moves e2e4", // a UCI clause smuggled after the FEN
		"8/8/8/8/8/8/8/8 w - - 0 1 x",          // seven fields
		"8/8/8/8/8/8/8/8 w - - 0",              // five fields
		"8/8/8/8/8/8/8/8 x - - 0 1",            // not a side to move
		"8/8/8/8/8/8/8/8 w - z9 0 1",           // not an en-passant square
	} {
		if _, err := m.Search(ctxT(t), Request{FEN: fen, Limits: Limits{Nodes: 1}}); !errors.Is(err, errBadPosition) {
			t.Errorf("FEN %q: %v", fen, err)
		}
	}
}

type nopWriteCloser struct{}

func (nopWriteCloser) Write(p []byte) (int, error) { return len(p), nil }
func (nopWriteCloser) Close() error                { return nil }

// A bestmove already buffered when the context is cancelled must not turn into a successful search.
func TestSearchCancelWins(t *testing.T) {
	for range 50 {
		lines := make(chan string, 1)
		lines <- "bestmove e2e4"
		p := &proc{stdin: nopWriteCloser{}, lines: lines}
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		if _, err := p.search(ctx, Request{}, nil); !errors.Is(err, context.Canceled) {
			t.Fatalf("a cancelled search returned %v", err)
		}
	}
}

func TestEloOptions(t *testing.T) {
	log := enginetest.LogTo(t)
	m := fakeManager(t, Options{})
	for _, elo := range []int{1500, 5000, 0} {
		if _, err := m.Search(ctxT(t), Request{Elo: elo, Limits: Limits{Nodes: 1}}); err != nil {
			t.Fatal(err)
		}
	}
	got := []string{}
	for _, c := range log() {
		if strings.Contains(c, "UCI_") {
			got = append(got, c)
		}
	}
	exp := []string{
		"setoption name UCI_LimitStrength value true", "setoption name UCI_Elo value 1500",
		"setoption name UCI_Elo value 3190",
		"setoption name UCI_LimitStrength value false",
	}
	if !slices.Equal(got, exp) {
		t.Errorf("Elo options = %q, want %q", got, exp)
	}
}

func TestAnalyse(t *testing.T) {
	log := enginetest.LogTo(t)
	m := fakeManager(t, Options{})
	ctx, cancel := context.WithCancel(ctxT(t))
	var snaps []Info
	err := m.Analyse(ctx, "", 3, func(in Info) {
		snaps = append(snaps, in)
		if len(in.Lines) == 3 && in.Depth >= 4 {
			cancel()
		}
	})
	if err != nil {
		t.Fatalf("Analyse: %v", err)
	}
	last := snaps[len(snaps)-1]
	if len(last.Lines) != 3 {
		t.Fatalf("last snapshot: %+v", last)
	}
	for i, l := range last.Lines {
		if l.MultiPV != i+1 || l.CP == nil || len(l.PV) == 0 || !legal(t, "", nil, l.PV[0]) {
			t.Errorf("line %d = %+v", i, l)
		}
	}
	cmds := log()
	if !hasLine(cmds, "go infinite") || !hasLine(cmds, "stop") || !hasLine(cmds, "setoption name MultiPV value 3") {
		t.Errorf("commands: %q", cmds)
	}
	// the engine is in step afterwards
	if res, err := m.Hint(ctxT(t), Request{Limits: Limits{Nodes: 1}}); err != nil || res.Best == "" {
		t.Errorf("Hint after Analyse: %v %+v", err, res)
	}
}

func TestAnalyseReplaced(t *testing.T) {
	m := fakeManager(t, Options{})
	first := make(chan struct{})
	errA := make(chan error, 1)
	var once sync.Once
	go func() {
		errA <- m.Analyse(ctxT(t), "", 1, func(Info) { once.Do(func() { close(first) }) })
	}()
	<-first

	// a second Analyse takes the live engine
	ctxB, cancelB := context.WithCancel(ctxT(t))
	gotB := make(chan struct{})
	var onceB sync.Once
	errB := make(chan error, 1)
	go func() {
		errB <- m.Analyse(ctxB, "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", 2, func(in Info) {
			onceB.Do(func() { close(gotB) })
		})
	}()
	if err := <-errA; !errors.Is(err, ErrReplaced) {
		t.Errorf("first Analyse: %v", err)
	}
	<-gotB

	// a Hint stops it too, and answers
	res, err := m.Hint(ctxT(t), Request{Moves: []string{"e2e4"}, Limits: Limits{MoveTime: 50 * time.Millisecond}})
	if err != nil || !legal(t, "", []string{"e2e4"}, res.Best) {
		t.Errorf("Hint: %v %+v", err, res)
	}
	if err := <-errB; !errors.Is(err, ErrReplaced) {
		t.Errorf("second Analyse: %v", err)
	}
	cancelB()

	// the work engine isn't the live one: a Search runs while an Analyse does
	ctxC, cancelC := context.WithCancel(ctxT(t))
	errC := make(chan error, 1)
	started := make(chan struct{})
	var onceC sync.Once
	go func() { errC <- m.Analyse(ctxC, "", 1, func(Info) { onceC.Do(func() { close(started) }) }) }()
	<-started
	if _, err := m.Search(ctxT(t), Request{Limits: Limits{Nodes: 1}}); err != nil {
		t.Errorf("Search during Analyse: %v", err)
	}
	cancelC()
	if err := <-errC; err != nil {
		t.Errorf("cancelled Analyse: %v", err)
	}
}

// An Analyse that was stopped before it began (a window's older live.start, overtaken by its newer one) returns at
// once and doesn't replace the analysis already running.
func TestAnalyseStoppedFirst(t *testing.T) {
	m := fakeManager(t, Options{})
	ctxA, cancelA := context.WithCancel(ctxT(t))
	first := make(chan struct{})
	errA := make(chan error, 1)
	var once sync.Once
	go func() { errA <- m.Analyse(ctxA, "", 1, func(Info) { once.Do(func() { close(first) }) }) }()
	<-first
	stale, cancel := context.WithCancel(ctxT(t))
	cancel()
	if err := m.Analyse(stale, "", 1, func(Info) {}); err != nil {
		t.Errorf("stale Analyse: %v", err)
	}
	select {
	case err := <-errA:
		t.Fatalf("the running Analyse ended: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	cancelA()
	if err := <-errA; err != nil {
		t.Errorf("Analyse: %v", err)
	}
}

// A new game starts with ucinewgame and isready before the position; other searches don't send it.
func TestNewGame(t *testing.T) {
	log := enginetest.LogTo(t)
	m := fakeManager(t, Options{})
	for _, ng := range []bool{true, false, true} {
		if _, err := m.Search(ctxT(t), Request{Moves: []string{"e2e4"}, Limits: Limits{Nodes: 1}, NewGame: ng}); err != nil {
			t.Fatal(err)
		}
	}
	cmds := log()
	n := 0
	for i, c := range cmds {
		if c != "ucinewgame" {
			continue
		}
		n++
		if i+2 >= len(cmds) || cmds[i+1] != "isready" || !strings.HasPrefix(cmds[i+2], "position ") {
			t.Errorf("ucinewgame isn't followed by isready and the position: %q", cmds)
		}
	}
	if n != 2 {
		t.Errorf("ucinewgame sent %d times, want 2: %q", n, cmds)
	}
}

func TestSearchCancel(t *testing.T) {
	t.Setenv(enginetest.EnvDelay, "100ms")
	log := enginetest.LogTo(t)
	m := fakeManager(t, Options{})
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := m.Search(ctx, Request{}) // no limits: until stopped
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Search: %v", err)
	}
	if d := time.Since(start); d > 3*time.Second {
		t.Errorf("cancel took %v", d)
	}
	if !hasLine(log(), "stop") {
		t.Errorf("no stop sent")
	}
	// the same process answers the next search
	res, err := m.Search(ctxT(t), Request{Limits: Limits{Depth: 1}})
	if err != nil || res.Best == "" {
		t.Errorf("next Search: %v %+v", err, res)
	}
	if n := count(log(), "uci"); n != 1 {
		t.Errorf("engine started %d times", n)
	}
}

func count(lines []string, s string) int {
	n := 0
	for _, l := range lines {
		if l == s {
			n++
		}
	}
	return n
}

// waitFor polls cond for up to 5 s.
func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		if cond() {
			return
		}
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestCrashRestart(t *testing.T) {
	crash := filepath.Join(t.TempDir(), "crash")
	os.WriteFile(crash, nil, 0o644)
	t.Setenv(enginetest.EnvCrash, crash)
	m := fakeManager(t, Options{})
	_, err := m.Search(ctxT(t), Request{Limits: Limits{Depth: 5}})
	if !errors.Is(err, errDied) {
		t.Fatalf("crashed Search: %v", err)
	}
	if s := m.Status(); s.State != "ready" {
		t.Errorf("after a crash: %+v", s)
	}
	res, err := m.Search(ctxT(t), Request{Limits: Limits{Depth: 2}})
	if err != nil || res.Best == "" {
		t.Errorf("after restart: %v %+v", err, res)
	}
}

func TestIdleStop(t *testing.T) {
	m := fakeManager(t, Options{IdleStop: 100 * time.Millisecond})
	if _, err := m.Search(ctxT(t), Request{Limits: Limits{Nodes: 1}}); err != nil {
		t.Fatal(err)
	}
	m.work.sem <- struct{}{}
	p := m.work.p
	<-m.work.sem
	if p == nil {
		t.Fatal("no process after a search")
	}
	select {
	case <-p.exited:
	case <-time.After(3 * time.Second):
		t.Fatal("the idle process didn't stop")
	}
	m.work.sem <- struct{}{}
	if m.work.p != nil {
		t.Error("slot still holds the process")
	}
	<-m.work.sem
	if _, err := m.Search(ctxT(t), Request{Limits: Limits{Nodes: 1}}); err != nil {
		t.Errorf("after idle stop: %v", err)
	}
}

// A timer that fires while the slot is held still stops the process once the holder lets go.
func TestIdleStopAfterBusyTimer(t *testing.T) {
	m := fakeManager(t, Options{IdleStop: 100 * time.Millisecond})
	if _, err := m.Search(ctxT(t), Request{Limits: Limits{Nodes: 1}}); err != nil {
		t.Fatal(err)
	}
	m.work.sem <- struct{}{}
	p := m.work.p
	if p == nil {
		t.Fatal("no process after a search")
	}
	time.Sleep(250 * time.Millisecond) // the timer fires while we hold the slot
	<-m.work.sem                       // let go without release re-arming it
	select {
	case <-p.exited:
	case <-time.After(3 * time.Second):
		t.Fatal("the idle process didn't stop after the timer fired while busy")
	}
}

// A broken engine.json that can't be set aside is an error (the engine is not silently missing), and the broken
// file stays where it is.
func TestBrokenConfThatCantBeSetAside(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root can rename in a folder it can't write")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, confFile)
	os.WriteFile(path, []byte("{broken"), 0o644)
	os.Chmod(dir, 0o555)
	defer os.Chmod(dir, 0o755)
	if _, err := readConf(dir); err == nil {
		t.Fatal("the rename failure was ignored")
	}
	if _, err := os.Stat(path); err != nil {
		t.Errorf("broken engine.json lost: %v", err)
	}
}

func TestClose(t *testing.T) {
	t.Setenv(enginetest.EnvDelay, "50ms")
	log := enginetest.LogTo(t)
	m := fakeManager(t, Options{})
	started := make(chan struct{})
	var once sync.Once
	errA := make(chan error, 1)
	go func() {
		errA <- m.Analyse(context.Background(), "", 1, func(Info) { once.Do(func() { close(started) }) })
	}()
	<-started
	errS := make(chan error, 1)
	go func() { _, err := m.Search(context.Background(), Request{}); errS <- err }()
	waitFor(t, "two searches", func() bool { return count(log(), "go infinite") == 2 })
	live, work := m.live.p, m.work.p
	m.Close()
	if err := <-errA; !errors.Is(err, errClosed) {
		t.Errorf("Analyse after Close: %v", err)
	}
	if err := <-errS; !errors.Is(err, errClosed) {
		t.Errorf("Search after Close: %v", err)
	}
	for _, p := range []*proc{live, work} {
		if p == nil {
			t.Fatal("process missing")
		}
		select {
		case <-p.exited:
		default:
			t.Error("a process is still running after Close")
		}
	}
	if _, err := m.Search(ctxT(t), Request{Limits: Limits{Nodes: 1}}); !errors.Is(err, errClosed) {
		t.Errorf("Search after Close: %v", err)
	}
}

func TestUseCustom(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "engine")
	var mu sync.Mutex
	var states []string
	m := New(dir, Options{Threads: 1, HashMB: 16, OnStatus: func(s Status) {
		mu.Lock()
		states = append(states, s.State)
		mu.Unlock()
	}})
	defer m.Close()
	tmp := t.TempDir()
	plain := filepath.Join(tmp, "plain.txt")
	os.WriteFile(plain, []byte("hi"), 0o644)
	for path, want := range map[string]string{
		"stockfish":                   "full path",
		filepath.Join(tmp, "missing"): "no file",
		tmp:                           "is a folder",
		plain:                         "isn't executable",
	} {
		if _, err := m.UseCustom(ctxT(t), path); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("UseCustom(%q) = %v, want %q", path, err, want)
		}
	}
	exe := enginetest.Path()

	t.Run("notuci", func(t *testing.T) {
		t.Setenv(enginetest.EnvMode, "notuci")
		if _, err := m.UseCustom(ctxT(t), exe); err == nil || err.Error() != errNotUCI.Error() {
			t.Errorf("not UCI: %v", err)
		}
	})
	t.Run("silent", func(t *testing.T) {
		t.Setenv(enginetest.EnvMode, "silent")
		old := checkTimeout
		checkTimeout = 300 * time.Millisecond
		defer func() { checkTimeout = old }()
		if _, err := m.UseCustom(ctxT(t), exe); err == nil || !strings.Contains(err.Error(), "didn't answer") {
			t.Errorf("silent: %v", err)
		}
	})
	if s := m.Status(); s.State != "missing" {
		t.Fatalf("after failures: %+v", s)
	}

	s, err := m.UseCustom(ctxT(t), exe)
	if err != nil || s.State != "ready" || !s.Custom || s.Name != enginetest.Name || s.Path != exe {
		t.Fatalf("UseCustom: %v %+v", err, s)
	}
	c, _ := readConf(dir)
	if c == nil || !c.Custom || c.Path != exe || c.Name != enginetest.Name {
		t.Errorf("engine.json = %+v", c)
	}
	mu.Lock()
	if len(states) == 0 || states[len(states)-1] != "ready" {
		t.Errorf("OnStatus states %q", states)
	}
	mu.Unlock()

	// back to the download: there is none
	s, err = m.ResetCustom()
	if err != nil || s.State != "missing" {
		t.Errorf("ResetCustom without a download: %v %+v", err, s)
	}
	if _, err := os.Stat(filepath.Join(dir, confFile)); !os.IsNotExist(err) {
		t.Errorf("engine.json still there: %v", err)
	}

	// with a download in stockfish-19/
	os.MkdirAll(filepath.Join(dir, installDir), 0o755)
	data, _ := os.ReadFile(exe)
	os.WriteFile(filepath.Join(dir, installDir, "stockfish-test"), data, 0o755)
	os.WriteFile(filepath.Join(dir, installDir, "Copying.txt"), []byte("GPL"), 0o644)
	m.UseCustom(ctxT(t), exe)
	s, err = m.ResetCustom()
	if err != nil || s.State != "ready" || s.Custom || s.Path != filepath.Join(dir, installDir, "stockfish-test") || s.Name != Version {
		t.Errorf("ResetCustom with a download: %v %+v", err, s)
	}
	if res, err := m.Search(ctxT(t), Request{Limits: Limits{Nodes: 1}}); err != nil || res.Best == "" {
		t.Errorf("Search on the download: %v", err)
	}
}

func TestBrokenConf(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "engine")
	os.MkdirAll(dir, 0o755)
	os.WriteFile(filepath.Join(dir, confFile), []byte("{not json"), 0o644)
	m := New(dir, Options{})
	if s := m.Status(); s.State != "missing" {
		t.Errorf("broken engine.json: %+v", s)
	}
	m.Close()
	matches, _ := filepath.Glob(filepath.Join(dir, confFile+".broken-*"))
	if len(matches) != 1 {
		t.Errorf("set aside: %q", matches)
	}

	// an engine that has gone
	gone := filepath.Join(t.TempDir(), "gone")
	writeConf(dir, &conf{Name: "X", Path: gone, Custom: true})
	m = New(dir, Options{})
	defer m.Close()
	s := m.Status()
	if s.State != "broken" || !strings.Contains(s.Error, gone) || s.Name != "X" {
		t.Errorf("gone engine: %+v", s)
	}
	_, err := m.Search(ctxT(t), Request{Limits: Limits{Nodes: 1}})
	if !errors.Is(err, ErrNotInstalled) || !strings.Contains(err.Error(), gone) {
		t.Errorf("Search on a gone engine: %v", err)
	}

	// the download missing from engine/
	writeConf(dir, &conf{Name: "Stockfish 19", Path: installDir + "/stockfish-x"})
	m2 := New(dir, Options{})
	defer m2.Close()
	if s := m2.Status(); s.State != "broken" || !strings.Contains(s.Error, "download it again") {
		t.Errorf("missing download: %+v", s)
	}
}
