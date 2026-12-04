package engine

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"ericscastle/internal/msg"
)

// Timeouts of the protocol; variables so tests can shorten them.
var (
	checkTimeout = 10 * time.Second // start → uciok
	readyTimeout = 30 * time.Second // isready → readyok (a big Hash takes a moment to clear)
	stopTimeout  = 5 * time.Second  // stop → bestmove, after which the process is killed
	quitTimeout  = 1 * time.Second  // quit → exit, after which the process is killed
)

var (
	errDied    error = msg.New("server.engine.died", "The engine stopped unexpectedly.").With()
	errNoReply error = msg.New("server.engine.noReply", "The engine stopped answering.").With()
	errNotUCI  error = msg.New("server.engine.notUCI", "That program isn't a UCI chess engine.").With()

	errSlowUCI       = msg.New("server.engine.slowUCI", "That program didn't answer like a UCI chess engine within {seconds} seconds.")
	errNoEngine      = msg.New("server.engine.noEngine", "There's no engine at {path}.")
	errCantRun       = msg.New("server.engine.cantRun", "{path} can't be run: it isn't executable.")
	errWrongPlatform = msg.New("server.engine.wrongPlatform", "{path} isn't a program this computer can run.")
	errCantStart     = msg.New("server.engine.cantStart", "{path} couldn't be started.")
)

// startError is a sentence (err, a msg) about an engine that won't start. It makes the engine broken
// (Status.Error), unlike a crash during a search, after which the engine is simply restarted on next use.
type startError struct{ err error }

func (e *startError) Error() string { return e.err.Error() }
func (e *startError) Unwrap() error { return e.err }

// proc is one running engine. Only the holder of its slot uses it, so it needs no lock of its own; its reader
// goroutine hands lines over a channel.
type proc struct {
	path    string
	name    string // id name
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	lines   chan string   // closed when the engine's output ends
	exited  chan struct{} // closed after the process has been waited for
	gone    chan struct{} // closed when we stop listening: the reader then discards output
	goneOne sync.Once
	options map[string]uciOption // declared by the engine, by lower-case name
	set     map[string]string    // values sent, by lower-case name
	synced  bool                 // a first isready/readyok has been done
	dead    bool
}

type uciOption struct {
	name     string // as the engine spells it
	min, max int
	hasRange bool
}

// startProc runs path and does the uci → uciok handshake within checkTimeout.
func startProc(ctx context.Context, path string) (*proc, error) {
	cmd := exec.Command(path)
	cmd.Dir = filepath.Dir(path)
	hideWindow(cmd)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		stdin.Close() // the parent's end, or it leaks
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, &startError{startSentence(path, err)}
	}
	p := &proc{
		path:    path,
		cmd:     cmd,
		stdin:   stdin,
		lines:   make(chan string, 1024),
		exited:  make(chan struct{}),
		gone:    make(chan struct{}),
		options: map[string]uciOption{},
		set:     map[string]string{},
	}
	go p.read(stdout)
	if err := p.handshake(ctx); err != nil {
		p.kill()
		return nil, err
	}
	return p, nil
}

func startSentence(path string, err error) error {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return errNoEngine.With("path", path)
	case errors.Is(err, fs.ErrPermission):
		return errCantRun.With("path", path)
	case strings.Contains(err.Error(), "exec format error"), strings.Contains(err.Error(), "not a valid Win32"):
		return errWrongPlatform.With("path", path)
	}
	return errCantStart.With("path", path)
}

func (p *proc) read(r io.Reader) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 1<<20)
	listening := true
	for listening && sc.Scan() {
		select {
		case p.lines <- sc.Text():
		case <-p.gone:
			listening = false
		}
	}
	close(p.lines)
	io.Copy(io.Discard, r) // until the process closes its output
	p.cmd.Wait()
	close(p.exited)
}

func (p *proc) send(line string) error {
	if _, err := io.WriteString(p.stdin, line+"\n"); err != nil {
		p.dead = true
		return errDied
	}
	return nil
}

// next is the engine's next line. A closed output marks the process dead.
func (p *proc) next(ctx context.Context, timeout <-chan time.Time) (string, error) {
	select {
	case l, ok := <-p.lines:
		if !ok {
			p.dead = true
			return "", errDied
		}
		return l, nil
	case <-ctx.Done():
		return "", ctx.Err()
	case <-timeout:
		return "", errNoReply
	}
}

func (p *proc) handshake(ctx context.Context) error {
	if err := p.send("uci"); err != nil {
		return &startError{errNotUCI}
	}
	timeout := time.After(checkTimeout)
	for {
		l, err := p.next(ctx, timeout)
		switch {
		case errors.Is(err, errNoReply):
			return &startError{errSlowUCI.With("seconds", int(checkTimeout.Seconds()))}
		case errors.Is(err, errDied):
			return &startError{errNotUCI}
		case err != nil:
			return err
		}
		l = strings.TrimSpace(l)
		switch {
		case l == "uciok":
			if p.name == "" {
				p.name = filepath.Base(p.path)
			}
			return nil
		case strings.HasPrefix(l, "id name "):
			p.name = strings.TrimSpace(strings.TrimPrefix(l, "id name "))
		case strings.HasPrefix(l, "option name "):
			if o, ok := parseOption(l); ok {
				p.options[strings.ToLower(o.name)] = o
			}
		}
	}
}

// parseOption reads "option name <name> type <type> [default x] [min a] [max b] …".
func parseOption(l string) (uciOption, bool) {
	rest := strings.TrimPrefix(l, "option name ")
	name, rest, ok := strings.Cut(rest, " type ")
	if !ok {
		return uciOption{}, false
	}
	o := uciOption{name: strings.TrimSpace(name)}
	f := strings.Fields(rest)
	lo, hi := -1, -1
	for i := 0; i+1 < len(f); i++ {
		switch f[i] {
		case "min":
			if n, err := strconv.Atoi(f[i+1]); err == nil {
				o.min, lo = n, 1
			}
		case "max":
			if n, err := strconv.Atoi(f[i+1]); err == nil {
				o.max, hi = n, 1
			}
		}
	}
	o.hasRange = lo > 0 && hi > 0
	return o, o.name != ""
}

// option is one setoption, in the order to send.
type option struct{ name, value string }

// prepare sends the options that changed (only those the engine declares) and waits for readyok. A spin
// value outside the engine's range is clamped to it.
func (p *proc) prepare(opts []option) error {
	changed := !p.synced // the first search always syncs with isready
	for _, o := range opts {
		key := strings.ToLower(o.name)
		decl, ok := p.options[key]
		if !ok {
			continue
		}
		v := o.value
		if n, err := strconv.Atoi(v); err == nil && decl.hasRange {
			v = strconv.Itoa(min(max(n, decl.min), decl.max))
		}
		if p.set[key] == v {
			continue
		}
		if err := p.send("setoption name " + decl.name + " value " + v); err != nil {
			return err
		}
		p.set[key] = v
		changed = true
	}
	if !changed {
		return nil
	}
	if err := p.ready(); err != nil {
		return err
	}
	p.synced = true
	return nil
}

// newGame tells the engine the next search is from another game (it clears its hash and history), and waits
// until it's ready.
func (p *proc) newGame() error {
	if err := p.send("ucinewgame"); err != nil {
		return err
	}
	return p.ready()
}

func (p *proc) ready() error {
	if err := p.send("isready"); err != nil {
		return err
	}
	timeout := time.After(readyTimeout)
	for {
		// not cancelled by ctx: the readyok must be read to keep the protocol in step
		l, err := p.next(context.Background(), timeout)
		if err != nil {
			p.dead = true
			return err
		}
		if strings.TrimSpace(l) == "readyok" {
			return nil
		}
	}
}

// search sends the position and go, reports snapshots to fn (when not nil) and returns at bestmove. When ctx
// is done it sends stop and still waits for bestmove (killing the process after stopTimeout), then returns
// ctx.Err().
func (p *proc) search(ctx context.Context, req Request, fn func(Info)) (Result, error) {
	pos := "position startpos"
	if req.FEN != "" {
		pos = "position fen " + strings.Join(strings.Fields(req.FEN), " ")
	}
	if len(req.Moves) > 0 {
		pos += " moves " + strings.Join(req.Moves, " ")
	}
	if err := p.send(pos); err != nil {
		return Result{}, err
	}
	if err := p.send(goCommand(req.Limits)); err != nil {
		return Result{}, err
	}
	snap := newSnapshot(max(1, req.MultiPV))
	done := ctx.Done()
	var stopWait <-chan time.Time
	for {
		select {
		case l, ok := <-p.lines:
			if !ok {
				p.dead = true
				return Result{Info: snap.info()}, errDied
			}
			if best, ponder, ok := parseBestMove(l); ok {
				res := Result{Best: best, Ponder: ponder, Info: snap.info()}
				// Cancellation wins even when bestmove was already buffered: a cancelled search is never a success.
				if stopWait != nil || ctx.Err() != nil {
					return res, ctx.Err()
				}
				return res, nil
			}
			if snap.add(l) && fn != nil {
				fn(snap.info())
			}
		case <-done:
			done = nil
			if err := p.send("stop"); err != nil {
				return Result{Info: snap.info()}, ctx.Err()
			}
			stopWait = time.After(stopTimeout)
		case <-stopWait:
			p.kill()
			return Result{Info: snap.info()}, ctx.Err()
		}
	}
}

func goCommand(l Limits) string {
	var b strings.Builder
	b.WriteString("go")
	ms := func(key string, d time.Duration) {
		if d > 0 {
			fmt.Fprintf(&b, " %s %d", key, max(1, d.Milliseconds()))
		}
	}
	ms("wtime", l.WTime)
	ms("btime", l.BTime)
	ms("winc", l.WInc)
	ms("binc", l.BInc)
	ms("movetime", l.MoveTime)
	if l.Depth > 0 {
		fmt.Fprintf(&b, " depth %d", l.Depth)
	}
	if l.Nodes > 0 {
		fmt.Fprintf(&b, " nodes %d", l.Nodes)
	}
	if b.Len() == 2 {
		b.WriteString(" infinite")
	}
	return b.String()
}

func parseBestMove(l string) (best, ponder string, ok bool) {
	f := strings.Fields(l)
	if len(f) < 2 || f[0] != "bestmove" {
		return "", "", false
	}
	if len(f) >= 4 && f[2] == "ponder" {
		ponder = f[3]
	}
	return f[1], ponder, true
}

// snapshot collects a search's info lines into Info.
type snapshot struct {
	multipv int
	cur     Info
	lines   []*Line // by MultiPV-1
}

func newSnapshot(multipv int) *snapshot {
	return &snapshot{multipv: multipv, lines: make([]*Line, multipv)}
}

// add reads one engine line and reports whether the snapshot changed. Only lines with a score and a PV count;
// lowerbound/upperbound lines (aspiration windows) are skipped, as are currmove and string lines.
func (s *snapshot) add(l string) bool {
	f := strings.Fields(l)
	if len(f) == 0 || f[0] != "info" {
		return false
	}
	var line Line
	var seldepth int
	var nodes, nps, ms int64
	scored, bound := false, false
	line.MultiPV = 1
	num := func(i int) int64 {
		if i < len(f) {
			n, _ := strconv.ParseInt(f[i], 10, 64)
			return n
		}
		return 0
	}
	for i := 1; i < len(f); i++ {
		switch f[i] {
		case "string":
			return false
		case "depth":
			line.Depth = int(num(i + 1))
			i++
		case "seldepth":
			seldepth = int(num(i + 1))
			i++
		case "multipv":
			line.MultiPV = int(num(i + 1))
			i++
		case "nodes":
			nodes = num(i + 1)
			i++
		case "nps":
			nps = num(i + 1)
			i++
		case "time":
			ms = num(i + 1)
			i++
		case "score":
			if i+2 < len(f) {
				n := int(num(i + 2))
				switch f[i+1] {
				case "cp":
					line.CP, scored = &n, true
				case "mate":
					line.Mate, scored = &n, true
				}
				i += 2
			}
		case "lowerbound", "upperbound":
			bound = true
		case "wdl":
			i += 3
		case "pv":
			line.PV = append([]string(nil), f[i+1:]...)
			i = len(f)
		case "currmove", "currmovenumber", "hashfull", "tbhits", "cpuload", "sbhits":
			i++
		case "refutation", "currline":
			return false
		}
	}
	if !scored || bound || len(line.PV) == 0 || line.MultiPV < 1 || line.MultiPV > s.multipv {
		return false
	}
	s.lines[line.MultiPV-1] = &line
	s.cur.Depth, s.cur.SelDepth, s.cur.Nodes, s.cur.NPS, s.cur.TimeMS = line.Depth, seldepth, nodes, nps, ms
	return true
}

// info is a copy of the snapshot, safe to hand on.
func (s *snapshot) info() Info {
	in := s.cur
	in.Lines = []Line{}
	for _, l := range s.lines {
		if l != nil {
			in.Lines = append(in.Lines, *l)
		}
	}
	return in
}

func (p *proc) stopListening() { p.goneOne.Do(func() { close(p.gone) }) }

// quit asks the engine to quit and kills it if it hasn't after quitTimeout.
func (p *proc) quit() {
	p.stopListening()
	p.send("quit")
	p.stdin.Close()
	select {
	case <-p.exited:
	case <-time.After(quitTimeout):
		p.kill()
	}
}

func (p *proc) kill() {
	p.dead = true
	p.stopListening()
	p.stdin.Close()
	if p.cmd.Process != nil {
		p.cmd.Process.Kill()
	}
	select {
	case <-p.exited:
	case <-time.After(5 * time.Second):
	}
}

// hasExited reports whether the process is gone (it crashed or was killed while idle).
func (p *proc) hasExited() bool {
	select {
	case <-p.exited:
		return true
	default:
		return p.dead
	}
}
