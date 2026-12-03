// Package enginetest is a fake UCI engine for tests of the engine package and
// of anything that uses it, so they don't need Stockfish. A test binary runs
// itself as the engine:
//
//	func TestMain(m *testing.M) {
//		if enginetest.IsEngine() {
//			enginetest.Run() // speaks UCI on stdin/stdout, then exits
//		}
//		os.Exit(m.Run())
//	}
//
// and points a Manager at it with enginetest.Install(t, dir) (or passes
// enginetest.Path() to Manager.UseCustom).
//
// The fake plays legal moves for the position it is given, so a caller that
// replays its moves (the bot, hints) works as with Stockfish. Its "search" is
// deterministic: moves that mate at once come first, then captures, then the
// rest in UCI order; the first is the best move. Scores are made up.
//
// Hooks for tests, read from the environment when the fake starts (set them
// with t.Setenv before the Manager starts its process; it starts on first use):
//
//	ERICSCASTLE_FAKE_ENGINE_LOG=<file>    every command received is appended to the file (see LogTo)
//	ERICSCASTLE_FAKE_ENGINE_CRASH=<file>  if the file exists when "go" arrives, the fake deletes it, prints one
//	                                      info line and exits with status 3 (one crash per file)
//	ERICSCASTLE_FAKE_ENGINE_DELAY=<dur>   the time between depths (default 2ms), e.g. "200ms" for a slow engine
//	ERICSCASTLE_FAKE_ENGINE_MODE=notuci   answers "uci" with nonsense and exits (not a UCI engine)
//	ERICSCASTLE_FAKE_ENGINE_MODE=silent   reads its input but never answers (a hung engine)
package enginetest

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/corentings/chess/v2"
)

// Environment variables. EnvEngine marks a process started as the fake; the others are the hooks above.
const (
	EnvEngine = "ERICSCASTLE_FAKE_ENGINE"
	EnvLog    = "ERICSCASTLE_FAKE_ENGINE_LOG"
	EnvCrash  = "ERICSCASTLE_FAKE_ENGINE_CRASH"
	EnvDelay  = "ERICSCASTLE_FAKE_ENGINE_DELAY"
	EnvMode   = "ERICSCASTLE_FAKE_ENGINE_MODE"
)

// Name is what the fake answers to "uci" with ("id name Fake Stockfish").
const Name = "Fake Stockfish"

// IsEngine reports whether this process was started as the fake engine.
func IsEngine() bool { return os.Getenv(EnvEngine) == "1" }

// Path returns this test binary's absolute path, to use as an engine (for example with Manager.UseCustom), and
// marks the environment so that the processes it starts run as the fake engine. The mark only matters to
// processes started from this binary, whose TestMain checks IsEngine.
func Path() string {
	os.Setenv(EnvEngine, "1")
	p, err := filepath.Abs(os.Args[0])
	if err != nil {
		return os.Args[0]
	}
	return p
}

// Install makes dir (an engine/ folder) use this test binary as a custom engine, as Manager.UseCustom would:
// it writes dir/engine.json. Make the Manager after calling it.
func Install(t testing.TB, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	b, err := json.MarshalIndent(map[string]any{"name": Name, "path": Path(), "custom": true}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "engine.json"), append(b, '\n'), 0o644); err != nil {
		t.Fatal(err)
	}
}

// LogTo makes the fake engines started from now on (in this test) log the commands they receive, and returns a
// function that reads them back, one per line, in the order received.
func LogTo(t testing.TB) func() []string {
	t.Helper()
	file := filepath.Join(t.TempDir(), "uci.log")
	t.Setenv(EnvLog, file)
	return func() []string {
		b, err := os.ReadFile(file)
		if err != nil {
			return nil
		}
		return strings.Split(strings.TrimRight(string(b), "\n"), "\n")
	}
}

// Run speaks UCI until "quit" or end of input, then exits the process. It answers like Stockfish: "id name
// Fake Stockfish", options Threads/Hash/MultiPV/UCI_LimitStrength/UCI_Elo, isready → readyok, and for "go" it
// reports a few "info depth … multipv … score cp … pv …" lines with legal moves from the position, then
// "bestmove <a legal move>" ("bestmove (none)" when there is none). "go infinite" runs until "stop".
func Run() {
	e := &fake{
		out:   bufio.NewWriter(os.Stdout),
		pos:   chess.StartingPosition(),
		opts:  map[string]string{"MultiPV": "1"},
		delay: 2 * time.Millisecond,
		mode:  os.Getenv(EnvMode),
	}
	if d, err := time.ParseDuration(os.Getenv(EnvDelay)); err == nil && d >= 0 {
		e.delay = d
	}
	if f := os.Getenv(EnvLog); f != "" {
		if lf, err := os.OpenFile(f, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644); err == nil {
			e.log = lf
		}
	}
	e.loop(os.Stdin)
	e.stopSearch()
	os.Exit(0)
}

type fake struct {
	mu    sync.Mutex // guards out
	out   *bufio.Writer
	log   *os.File
	pos   *chess.Position
	opts  map[string]string
	delay time.Duration
	mode  string
	srch  *search
}

type search struct {
	stop chan struct{}
	done chan struct{}
}

func (e *fake) send(format string, args ...any) {
	e.mu.Lock()
	defer e.mu.Unlock()
	fmt.Fprintf(e.out, format+"\n", args...)
	e.out.Flush()
}

func (e *fake) loop(in io.Reader) {
	sc := bufio.NewScanner(in)
	sc.Buffer(make([]byte, 64*1024), 1<<20)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if e.log != nil {
			fmt.Fprintln(e.log, line)
		}
		if e.mode == "silent" {
			continue
		}
		f := strings.Fields(line)
		if len(f) == 0 {
			continue
		}
		switch f[0] {
		case "uci":
			if e.mode == "notuci" {
				e.send("Hello! I'm not a chess engine.")
				return
			}
			e.send("id name %s", Name)
			e.send("id author enginetest")
			e.send("")
			e.send("option name Threads type spin default 1 min 1 max 1024")
			e.send("option name Hash type spin default 16 min 1 max 33554432")
			e.send("option name MultiPV type spin default 1 min 1 max 256")
			e.send("option name UCI_LimitStrength type check default false")
			e.send("option name UCI_Elo type spin default 1320 min 1320 max 3190")
			e.send("uciok")
		case "isready":
			e.send("readyok")
		case "setoption":
			name, value := parseSetOption(line)
			if name != "" {
				e.opts[name] = value
			}
		case "ucinewgame":
			e.stopSearch()
			e.pos = chess.StartingPosition()
		case "position":
			e.stopSearch()
			e.position(f[1:])
		case "go":
			e.stopSearch()
			e.goSearch(f[1:])
		case "stop":
			e.stopSearch()
		case "quit":
			return
		}
	}
}

func parseSetOption(line string) (name, value string) {
	rest, ok := strings.CutPrefix(line, "setoption name ")
	if !ok {
		return "", ""
	}
	name, value, _ = strings.Cut(rest, " value ")
	return strings.TrimSpace(name), strings.TrimSpace(value)
}

func (e *fake) position(f []string) {
	var pos *chess.Position
	i := 0
	switch {
	case len(f) > 0 && f[0] == "startpos":
		pos, i = chess.StartingPosition(), 1
	case len(f) > 0 && f[0] == "fen":
		j := 1
		for j < len(f) && f[j] != "moves" {
			j++
		}
		p := &chess.Position{}
		if err := p.UnmarshalText([]byte(strings.Join(f[1:j], " "))); err != nil {
			e.send("info string invalid fen")
			return
		}
		pos, i = p, j
	default:
		e.send("info string invalid position")
		return
	}
	if i < len(f) && f[i] == "moves" {
		for _, u := range f[i+1:] {
			m := find(pos, u)
			if m == nil {
				e.send("info string illegal move %s", u)
				break
			}
			pos = pos.Update(m)
		}
	}
	e.pos = pos
}

func uci(m *chess.Move) string { return chess.UCINotation{}.Encode(nil, m) }

func find(pos *chess.Position, u string) *chess.Move {
	for _, m := range pos.ValidMoves() {
		if uci(&m) == u {
			return &m
		}
	}
	return nil
}

// ranked is the fake's opinion of the position: mates first, then captures, then UCI order.
type ranked struct {
	move  chess.Move
	mates bool
}

func rank(pos *chess.Position) []ranked {
	var out []ranked
	for _, m := range pos.ValidMoves() {
		r := ranked{move: m}
		if m.HasTag(chess.Check) {
			r.mates = pos.Update(&m).Status() == chess.Checkmate
		}
		out = append(out, r)
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.mates != b.mates {
			return a.mates
		}
		ac, bc := a.move.HasTag(chess.Capture), b.move.HasTag(chess.Capture)
		if ac != bc {
			return ac
		}
		return uci(&a.move) < uci(&b.move)
	})
	return out
}

// pv is m followed by the first legal reply, and so on, up to n plies.
func pv(pos *chess.Position, m chess.Move, n int) []string {
	line := []string{uci(&m)}
	p := pos.Update(&m)
	for len(line) < n {
		next := p.ValidMoves()
		if len(next) == 0 {
			break
		}
		sort.Slice(next, func(i, j int) bool { return uci(&next[i]) < uci(&next[j]) })
		line = append(line, uci(&next[0]))
		p = p.Update(&next[0])
	}
	return line
}

type goArgs struct {
	infinite bool
	depth    int
	nodes    int64
	limit    time.Duration // movetime, or a share of the clock
}

func parseGo(f []string, white bool) goArgs {
	var g goArgs
	num := map[string]int64{}
	for i := 0; i < len(f); i++ {
		switch f[i] {
		case "infinite":
			g.infinite = true
		case "ponder":
		case "searchmoves":
			i = len(f)
		default:
			if i+1 < len(f) {
				if n, err := strconv.ParseInt(f[i+1], 10, 64); err == nil {
					num[f[i]] = n
					i++
				}
			}
		}
	}
	g.depth = int(num["depth"])
	g.nodes = num["nodes"]
	if mt := num["movetime"]; mt > 0 {
		g.limit = time.Duration(mt) * time.Millisecond
	}
	clock, inc := num["wtime"], num["winc"]
	if !white {
		clock, inc = num["btime"], num["binc"]
	}
	if clock > 0 && g.limit == 0 {
		g.limit = min(time.Duration(clock/40+inc/2)*time.Millisecond, 200*time.Millisecond)
	}
	if !g.infinite && g.depth == 0 && g.nodes == 0 && g.limit == 0 {
		g.infinite = true // a bare "go" searches until "stop"
	}
	return g
}

func (e *fake) goSearch(f []string) {
	g := parseGo(f, e.pos.Turn() == chess.White)
	s := &search{stop: make(chan struct{}), done: make(chan struct{})}
	e.srch = s
	multipv, _ := strconv.Atoi(e.opts["MultiPV"])
	crash := false
	if cf := os.Getenv(EnvCrash); cf != "" {
		if os.Remove(cf) == nil {
			crash = true
		}
	}
	go e.think(s, e.pos, g, max(1, multipv), crash)
}

func (e *fake) stopSearch() {
	if e.srch == nil {
		return
	}
	close(e.srch.stop)
	<-e.srch.done
	e.srch = nil
}

func (e *fake) think(s *search, pos *chess.Position, g goArgs, multipv int, crash bool) {
	defer close(s.done)
	start := time.Now()
	moves := rank(pos)
	wait := func() { // until "stop", for "go infinite"
		if g.infinite {
			<-s.stop
		}
	}
	if len(moves) == 0 {
		if pos.Status() == chess.Checkmate {
			e.send("info depth 0 score mate 0")
		} else {
			e.send("info depth 0 score cp 0")
		}
		wait()
		e.send("bestmove (none)")
		return
	}
	multipv = min(multipv, len(moves))
	maxDepth := 99
	switch {
	case g.depth > 0:
		maxDepth = g.depth
	case g.nodes > 0:
		maxDepth = int(min(20, 1+g.nodes/50000))
	}
	var nodes int64
	var best []string
	stopped := false
	for depth := 1; ; depth++ {
		for i := range multipv {
			r := moves[i]
			line := pv(pos, r.move, min(depth+1, 6))
			nodes += int64(100 * depth)
			ms := max(1, time.Since(start).Milliseconds())
			score := fmt.Sprintf("cp %d", 25-15*i+depth%3)
			if r.mates {
				score = "mate 1"
			}
			if depth == 2 && i == 0 {
				// an aspiration-window line, which a client must skip
				e.send("info depth 2 seldepth 2 multipv 1 score cp 9999 lowerbound nodes %d nps 1000 time %d pv %s", nodes, ms, line[0])
			}
			e.send("info depth %d seldepth %d multipv %d score %s nodes %d nps %d time %d hashfull 0 pv %s",
				depth, depth+2, i+1, score, nodes, nodes*1000/ms, ms, strings.Join(line, " "))
			if i == 0 {
				best = line
			}
		}
		if crash {
			os.Exit(3)
		}
		if depth == 1 {
			e.send("info string fake search")
		}
		// "go infinite" that reaches the last depth waits for "stop" below, as an engine must
		if depth >= maxDepth || g.limit > 0 && time.Since(start) >= g.limit {
			break
		}
		select {
		case <-s.stop:
			stopped = true
		case <-time.After(e.delay):
		}
		if stopped {
			break
		}
	}
	if !stopped {
		wait()
	}
	if len(best) > 1 {
		e.send("bestmove %s ponder %s", best[0], best[1])
	} else {
		e.send("bestmove %s", best[0])
	}
}
