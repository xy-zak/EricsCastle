// Package engine runs Stockfish: it downloads and checks the pinned release
// into the data folder's engine/ folder, talks UCI to it, and keeps two
// engine processes (live and work). It knows UCI only: nothing about games,
// PGN, players or labels. Scores are as UCI gives them, from the side to
// move's point of view.
//
// Files: engine.go (the API and the Manager), uci.go (one engine process and
// the protocol), install.go (download, verify, extract, check), conf.go
// (engine.json), proc_*.go (per-OS process details).
package engine

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"ericscastle/internal/msg"
)

// The bot's strength range: Stockfish's UCI_Elo. The store keeps the same numbers for a game's bot (a server test
// holds the two together).
const (
	MinElo = 1320
	MaxElo = 3190
)

// The engine's errors are sentences for the user (msg, which the server says in the user's language); the package
// itself speaks no language but English.
var (
	// ErrNotInstalled: there is no engine yet (none downloaded, none chosen).
	ErrNotInstalled error = msg.New("server.engine.notInstalled", "The engine isn't installed yet.").With()
	// ErrBusy: an install is already running.
	ErrBusy error = msg.New("server.engine.busy", "The engine is being installed.").With()
	// ErrUnsupported: the release has no download for this computer; the user can still choose their own engine.
	ErrUnsupported error = msg.New("server.engine.unsupported", "There's no Stockfish download for this computer; choose an engine of your own in Settings.").With()
	// ErrReplaced: a live analysis stopped because a newer one took the live engine.
	ErrReplaced error = msg.New("server.engine.replaced", "Another analysis took over the engine.").With()
)

// Options set up a Manager.
type Options struct {
	Threads int // total threads for both processes; 0 = NumCPU-1 (at least 1)
	HashMB  int // the work engine's hash; the live engine gets a quarter (at least 16); 0 = 256
	// DownloadBase overrides engine.DownloadBase (tests, and ERICSCASTLE_DOWNLOAD_BASE in development).
	DownloadBase string
	// OnStatus is called (from any goroutine, not concurrently) whenever Status changes: install progress at most
	// about 4 times a second, and every change of state.
	OnStatus func(Status)
	// IdleStop is how long an unused process lives; 0 = 5 minutes.
	IdleStop time.Duration
}

// Status is what the app shows about the engine.
type Status struct {
	State     string    `json:"state"`              // "missing" | "installing" | "ready" | "broken"
	Name      string    `json:"name,omitempty"`     // as the engine says (id name), e.g. "Stockfish 19"
	Path      string    `json:"path,omitempty"`     // the executable, absolute
	Custom    bool      `json:"custom"`             // the user's own engine rather than the download
	Asset     *Asset    `json:"asset,omitempty"`    // this computer's download, if there is one
	Progress  *Progress `json:"progress,omitempty"` // while installing
	Error     string    `json:"error,omitempty"`    // why it's broken, or why the last install failed (a sentence)
	Err       error     `json:"-"`                  // the same as an error (a msg), to say in the user's language
	Threads   int       `json:"threads"`            // in use (after resolving 0)
	HashMB    int       `json:"hashMB"`             // in use
	Cores     int       `json:"cores"`              // runtime.NumCPU()
	Licence   string    `json:"licence"`            // LicenceURL
	Source    string    `json:"source"`             // SourceURL
	Supported bool      `json:"supported"`          // a download exists for this OS/arch
}

// Progress of an install.
type Progress struct {
	Stage string `json:"stage"` // "download" | "verify" | "extract" | "check"
	Done  int64  `json:"done"`  // bytes, during download
	Total int64  `json:"total"`
}

// Limits for one search. Zero fields are unset; with none set, the search runs until stopped.
type Limits struct {
	Nodes        int64
	Depth        int
	MoveTime     time.Duration
	WTime, BTime time.Duration
	WInc, BInc   time.Duration
}

// Request is one search.
type Request struct {
	FEN     string   // the start position ("" = the standard start)
	Moves   []string // UCI moves from FEN
	Limits  Limits
	MultiPV int  // 0 = 1
	Elo     int  // 0 = full strength; MinElo..MaxElo = UCI_LimitStrength with UCI_Elo
	NewGame bool // the first search of a new game: ucinewgame (and isready) before the position
}

// Line is one principal variation.
type Line struct {
	MultiPV int      `json:"multipv"` // 1-based
	Depth   int      `json:"depth"`
	PV      []string `json:"pv"`             // UCI moves
	CP      *int     `json:"cp,omitempty"`   // centipawns, side to move's view
	Mate    *int     `json:"mate,omitempty"` // moves to mate, side to move's view (negative: being mated)
}

// Info is a snapshot of a running search: the best line for each MultiPV slot, as of the latest report.
type Info struct {
	Depth    int    `json:"depth"`
	SelDepth int    `json:"seldepth"`
	Nodes    int64  `json:"nodes"`
	NPS      int64  `json:"nps"`
	TimeMS   int64  `json:"time"`
	Lines    []Line `json:"lines"` // sorted by MultiPV
}

// Result of a finished search.
type Result struct {
	Best   string // UCI bestmove ("(none)" when there is no legal move)
	Ponder string
	Info   Info // the last snapshot
}

var (
	errClosed      error = msg.New("server.engine.closed", "The engine has been shut down.").With()
	errBadPosition error = msg.New("server.engine.badPosition", "That position isn't a valid FEN.").With()
	errBadMoves    error = msg.New("server.engine.badMoves", "Those moves aren't in UCI form (such as e2e4 or e7e8q).").With()

	errConfUnreadable = msg.New("server.engine.confUnreadable", "The engine's settings ({path}) can't be read.")
	errCustomGone     = msg.New("server.engine.customGone", "Your engine is no longer at {path}; choose it again in Settings.")
	errDownloadGone   = msg.New("server.engine.downloadGone", "Stockfish's program is missing from the data folder; download it again.")
	errFullPath       = msg.New("server.engine.fullPath", "Give the full path to the engine's program.")
	errNoFile         = msg.New("server.engine.noFile", "There's no file at {path}.")
	errUnreadable     = msg.New("server.engine.unreadable", "{path} can't be read.")
	errFolder         = msg.New("server.engine.folder", "{path} is a folder, not a program.")
	errNotExecutable  = msg.New("server.engine.notExecutable", "{path} isn't executable.")
	errSaveConf       = msg.New("server.engine.saveConf", "The engine couldn't be saved in the data folder.")
)

// brokenError is why the engine can't be used: a sentence for the user (err, a msg). It counts as ErrNotInstalled
// (errors.Is), so callers that offer the download for a missing engine offer it here too.
type brokenError struct{ err error }

func (e *brokenError) Error() string        { return e.err.Error() }
func (e *brokenError) Unwrap() error        { return e.err }
func (e *brokenError) Is(target error) bool { return target == ErrNotInstalled }

// assetFor is this computer's download; tests replace it.
var assetFor = func() (Asset, bool) { return AssetFor(runtime.GOOS, runtime.GOARCH) }

// Manager owns the installed engine and its two processes:
//   - live: Analyse (the engine panel) and Hint;
//   - work: Search (the bot now; game analysis in M4).
//
// Processes start on first use, stop after IdleStop unused, and are restarted if they die.
type Manager struct {
	dir  string
	opts Options

	ctx    context.Context // done at Close: stops searches and the install
	cancel context.CancelFunc

	live, work *slot

	mu          sync.Mutex
	conf        *conf // the engine in use (engine.json); nil = missing
	broken      error // why conf's engine can't be used, or nil
	installErr  error // why the last install failed, or nil
	installing  bool
	swapping    bool // the install holds both slots and is replacing the engine's files
	progress    *Progress
	installDone chan struct{}
	threads     int // as configured; 0 = the default
	hashMB      int
	liveCancel  context.CancelCauseFunc // the Analyse holding (or waiting for) the live engine
	liveGen     int
	closed      bool

	notifyMu   sync.Mutex // OnStatus is never called concurrently
	lastNotify time.Time  // install progress throttle (install goroutine only)
}

// slot is one of the two processes. Holding sem (a send) gives the right to use p.
type slot struct {
	sem      chan struct{}
	p        *proc
	lastUsed time.Time
	timer    *time.Timer
	cancel   context.CancelCauseFunc // the search using p, so an install can stop it (guarded by Manager.mu)
}

// New makes the manager for dir (the data folder's engine/ folder, created when needed) and reads engine.json.
func New(dir string, opts Options) *Manager {
	ctx, cancel := context.WithCancel(context.Background())
	m := &Manager{
		dir: dir, opts: opts, ctx: ctx, cancel: cancel,
		live:    &slot{sem: make(chan struct{}, 1)},
		work:    &slot{sem: make(chan struct{}, 1)},
		threads: opts.Threads,
		hashMB:  opts.HashMB,
	}
	os.MkdirAll(dir, 0o755)
	cleanTemp(dir)
	c, err := readConf(dir)
	if err != nil {
		m.installErr = errConfUnreadable.With("path", filepath.Join(dir, confFile))
	}
	m.conf = c
	if c != nil {
		if _, err := os.Stat(c.abs(dir)); err != nil {
			m.broken = missingSentence(c, c.abs(dir))
		}
	}
	return m
}

func missingSentence(c *conf, path string) error {
	if c.Custom {
		return errCustomGone.With("path", path)
	}
	return errDownloadGone.With()
}

// resources resolves threads and hash: total threads T (live max(1, T/3), work max(1, T-live)) and the work
// engine's hash H (live max(16, H/4)). Call with mu held.
func (m *Manager) resources() (total, liveThreads, workThreads, liveHash, workHash int) {
	total = m.threads
	if total <= 0 {
		total = max(1, runtime.NumCPU()-1)
	}
	liveThreads = max(1, total/3)
	workThreads = max(1, total-liveThreads)
	workHash = m.hashMB
	if workHash <= 0 {
		workHash = 256
	}
	liveHash = max(16, workHash/4)
	return
}

// Status reports the engine as it is now.
func (m *Manager) Status() Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	total, _, _, _, hash := m.resources()
	s := Status{
		Threads: total, HashMB: hash, Cores: runtime.NumCPU(),
		Licence: LicenceURL, Source: SourceURL,
	}
	if a, ok := assetFor(); ok {
		s.Asset, s.Supported = &a, true
	}
	switch {
	case m.installing:
		s.State = "installing"
	case m.conf == nil:
		s.State = "missing"
	case m.broken != nil:
		s.State = "broken"
	default:
		s.State = "ready"
	}
	if m.conf != nil {
		s.Name, s.Path, s.Custom = m.conf.Name, m.conf.abs(m.dir), m.conf.Custom
	}
	if m.progress != nil {
		p := *m.progress
		s.Progress = &p
	}
	s.Err = m.installErr
	if m.broken != nil && m.conf != nil {
		s.Err = m.broken
	}
	if s.Err != nil {
		s.Error = s.Err.Error()
	}
	return s
}

func (m *Manager) notify() {
	if m.opts.OnStatus == nil {
		return
	}
	m.notifyMu.Lock()
	defer m.notifyMu.Unlock()
	m.opts.OnStatus(m.Status()) // taken inside the lock, so the last call always has the latest status
}

// Install starts downloading this computer's asset in the background and returns at once. Progress and the
// outcome come through Options.OnStatus (and Status). ErrBusy if already installing, ErrUnsupported if there's
// no download. A reinstall replaces a downloaded engine; a custom one stays chosen until ResetCustom.
func (m *Manager) Install() error {
	a, ok := assetFor()
	if !ok {
		return ErrUnsupported
	}
	m.mu.Lock()
	switch {
	case m.closed:
		m.mu.Unlock()
		return errClosed
	case m.installing:
		m.mu.Unlock()
		return ErrBusy
	}
	m.installing, m.installErr = true, nil
	m.progress = &Progress{Stage: "download", Total: a.Size}
	done := make(chan struct{})
	m.installDone = done
	m.mu.Unlock()
	m.notify()
	go func() {
		defer close(done)
		err := m.install(m.ctx, a)
		m.mu.Lock()
		m.installing, m.progress = false, nil
		if err != nil && m.ctx.Err() == nil {
			m.installErr = err
		}
		closed := m.closed
		m.mu.Unlock()
		if !closed {
			m.notify()
		}
	}()
	return nil
}

// UseCustom checks that path is a UCI engine (starts it, uci → uciok, within 10 s) and makes it the engine.
// The error is a sentence for the user.
func (m *Manager) UseCustom(ctx context.Context, path string) (Status, error) {
	m.mu.Lock()
	installing := m.installing
	m.mu.Unlock()
	if installing {
		return m.Status(), ErrBusy
	}
	path = strings.TrimSpace(path)
	if !filepath.IsAbs(path) {
		return m.Status(), errFullPath.With()
	}
	path = filepath.Clean(path)
	fi, err := os.Stat(path)
	switch {
	case err != nil && errors.Is(err, os.ErrNotExist):
		return m.Status(), errNoFile.With("path", path)
	case err != nil:
		return m.Status(), errUnreadable.With("path", path)
	case fi.IsDir():
		return m.Status(), errFolder.With("path", path)
	case !isExecutable(fi):
		return m.Status(), errNotExecutable.With("path", path)
	}
	ctx, done := m.merge(ctx)
	defer done()
	p, err := startProc(ctx, path)
	if err != nil {
		return m.Status(), m.ctxError(ctx, err)
	}
	name := p.name
	p.quit()
	c := &conf{Name: name, Path: path, Custom: true}
	m.mu.Lock()
	switch {
	case m.closed:
		m.mu.Unlock()
		return m.Status(), errClosed
	case m.installing:
		// an install started while this program was being checked: it owns engine/ until it ends
		m.mu.Unlock()
		return m.Status(), ErrBusy
	}
	if err := writeConf(m.dir, c); err != nil {
		m.mu.Unlock()
		return m.Status(), errSaveConf.With()
	}
	m.conf, m.broken, m.installErr = c, nil, nil
	m.mu.Unlock()
	m.retireIdle()
	m.notify()
	return m.Status(), nil
}

// ResetCustom goes back to the downloaded engine (missing if there is none).
func (m *Manager) ResetCustom() (Status, error) {
	m.mu.Lock()
	if m.installing {
		m.mu.Unlock()
		return m.Status(), ErrBusy
	}
	if m.conf == nil || !m.conf.Custom {
		m.mu.Unlock()
		return m.Status(), nil
	}
	if rel, ok := findDownloaded(m.dir); ok {
		c := &conf{Name: Version, Path: rel}
		if a, ok := assetFor(); ok {
			c.Asset, c.SHA256 = a.Name, a.SHA256
		}
		if err := writeConf(m.dir, c); err != nil {
			m.mu.Unlock()
			return m.Status(), errSaveConf.With()
		}
		m.conf = c
	} else {
		if err := os.Remove(filepath.Join(m.dir, confFile)); err != nil && !errors.Is(err, os.ErrNotExist) {
			m.mu.Unlock()
			return m.Status(), errSaveConf.With()
		}
		m.conf = nil
	}
	m.broken = nil
	m.mu.Unlock()
	m.retireIdle()
	m.notify()
	return m.Status(), nil
}

// Configure changes threads and hash (0 = the defaults, as in Options); running processes pick them up before
// their next search.
func (m *Manager) Configure(threads, hashMB int) {
	m.mu.Lock()
	m.threads, m.hashMB = threads, hashMB
	m.mu.Unlock()
	m.notify()
}

// Analyse runs the live engine on fen with multipv lines, without a limit, calling fn with each new snapshot,
// until ctx is done (returns nil) or another Analyse or Hint takes the live engine (returns ErrReplaced).
func (m *Manager) Analyse(ctx context.Context, fen string, multipv int, fn func(Info)) error {
	mctx, done := m.merge(ctx)
	defer done()
	lctx, cancel := context.WithCancelCause(mctx)
	defer cancel(nil)
	m.mu.Lock()
	if lctx.Err() != nil {
		// Stopped before it began (a window's newer live.start can reach here first): it mustn't replace that one.
		m.mu.Unlock()
		if errors.Is(context.Cause(lctx), errClosed) {
			return errClosed
		}
		return nil
	}
	if m.liveCancel != nil {
		m.liveCancel(ErrReplaced)
	}
	m.liveGen++
	gen := m.liveGen
	m.liveCancel = cancel
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		if m.liveGen == gen {
			m.liveCancel = nil
		}
		m.mu.Unlock()
	}()

	_, err := m.use(lctx, m.live, Request{FEN: fen, MultiPV: multipv}, true, fn)
	if err == nil {
		<-lctx.Done() // the engine finished by itself (a mate on the board): wait to be stopped all the same
	}
	if lctx.Err() == nil {
		return err
	}
	switch cause := context.Cause(lctx); {
	case errors.Is(cause, ErrReplaced):
		return ErrReplaced
	case ctx.Err() != nil:
		return nil
	default:
		return cause // errClosed
	}
}

// Hint searches req on the live engine (stopping any live analysis, which returns ErrReplaced).
func (m *Manager) Hint(ctx context.Context, req Request) (Result, error) {
	m.mu.Lock()
	if m.liveCancel != nil {
		m.liveCancel(ErrReplaced)
		m.liveCancel = nil
	}
	m.liveGen++
	m.mu.Unlock()
	mctx, done := m.merge(ctx)
	defer done()
	res, err := m.use(mctx, m.live, req, true, nil)
	return res, m.ctxError(mctx, err)
}

// Search runs req on the work engine and waits for its bestmove. Cancelling ctx stops the search (the engine
// is still asked for its bestmove, as UCI requires) and returns ctx.Err(); an install that replaces the engine
// stops it the same way and returns errReinstalled.
func (m *Manager) Search(ctx context.Context, req Request) (Result, error) {
	mctx, done := m.merge(ctx)
	defer done()
	res, err := m.use(mctx, m.work, req, false, nil)
	return res, m.ctxError(mctx, err)
}

// merge adds Close to ctx: the result is cancelled with errClosed when the Manager closes.
func (m *Manager) merge(ctx context.Context) (context.Context, func()) {
	c, cancel := context.WithCancelCause(ctx)
	stop := context.AfterFunc(m.ctx, func() { cancel(errClosed) })
	return c, func() { stop(); cancel(nil) }
}

// ctxError turns a cancelled merged context's error into the caller's ctx.Err(), or errClosed.
func (m *Manager) ctxError(mctx context.Context, err error) error {
	if err == nil || mctx.Err() == nil || !errors.Is(err, mctx.Err()) {
		return err
	}
	switch cause := context.Cause(mctx); {
	case errors.Is(cause, errClosed):
		return errClosed
	case errors.Is(cause, errReinstalled):
		// an install stopped this search: it is a sentence the analysis queue can report, not a bare cancel
		return errReinstalled
	}
	return mctx.Err()
}

// use runs one search on slot s: starting (or restarting) its process, setting its options and waiting for
// bestmove.
func (m *Manager) use(ctx context.Context, s *slot, req Request, live bool, fn func(Info)) (Result, error) {
	if err := validate(req); err != nil {
		return Result{}, err
	}
	select {
	case s.sem <- struct{}{}:
	case <-ctx.Done():
		return Result{}, ctx.Err()
	}
	defer m.release(s)
	// The install may have replaced the engine while this search waited for the slot: the path is read after it.
	path, err := m.enginePath()
	if err != nil {
		return Result{}, err
	}
	sctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	m.mu.Lock()
	s.cancel = cancel
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		s.cancel = nil
		m.mu.Unlock()
	}()
	if err := sctx.Err(); err != nil {
		return Result{}, err
	}
	if s.p != nil && (s.p.hasExited() || s.p.path != path) {
		s.p.quit()
		s.p = nil
	}
	if s.p == nil {
		p, err := startProc(sctx, path)
		if err != nil {
			var se *startError
			if errors.As(err, &se) {
				m.setBroken(se.err)
				return Result{}, &brokenError{se.err}
			}
			return Result{}, err
		}
		s.p = p
		m.setBroken(nil)
	}
	res, err := m.searchOn(sctx, s.p, req, live, fn)
	if s.p.dead {
		s.p.kill()
		s.p = nil
	}
	return res, m.ctxError(sctx, err)
}

func (m *Manager) searchOn(ctx context.Context, p *proc, req Request, live bool, fn func(Info)) (Result, error) {
	m.mu.Lock()
	_, lt, wt, lh, wh := m.resources()
	m.mu.Unlock()
	threads, hash := wt, wh
	if live {
		threads, hash = lt, lh
	}
	opts := []option{
		{"Threads", strconv.Itoa(threads)},
		{"Hash", strconv.Itoa(hash)},
		{"MultiPV", strconv.Itoa(max(1, req.MultiPV))},
	}
	if req.Elo == 0 {
		opts = append(opts, option{"UCI_LimitStrength", "false"})
	} else {
		opts = append(opts, option{"UCI_LimitStrength", "true"}, option{"UCI_Elo", strconv.Itoa(min(max(req.Elo, MinElo), MaxElo))})
	}
	if err := p.prepare(opts); err != nil {
		return Result{}, err
	}
	if req.NewGame {
		if err := p.newGame(); err != nil {
			return Result{}, err
		}
	}
	return p.search(ctx, req, fn)
}

func (m *Manager) enginePath() (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	switch {
	case m.closed:
		return "", errClosed
	case m.conf == nil:
		return "", ErrNotInstalled
	}
	return m.conf.abs(m.dir), nil
}

// setBroken records why the engine won't start (nil when it started), telling OnStatus when that changes.
func (m *Manager) setBroken(why error) {
	m.mu.Lock()
	changed := errText(m.broken) != errText(why)
	m.broken = why
	m.mu.Unlock()
	if changed {
		m.notify()
	}
}

func errText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

// release lets go of s, arming its idle stop.
func (m *Manager) release(s *slot) {
	if s.p != nil {
		s.lastUsed = time.Now()
		if s.timer != nil {
			s.timer.Stop()
		}
		idle := m.opts.IdleStop
		if idle <= 0 {
			idle = 5 * time.Minute
		}
		s.timer = time.AfterFunc(idle, func() { m.idleCheck(s, idle) })
	}
	<-s.sem
}

// idleCheck quits a process that has been idle for idle. It waits for the slot rather than giving up: the timer may
// fire while another holder (a search, an install, retireIdle) has it, and nobody would re-arm the timer afterwards.
func (m *Manager) idleCheck(s *slot, idle time.Duration) {
	select {
	case s.sem <- struct{}{}:
	case <-m.ctx.Done():
		return
	}
	if s.p != nil && time.Since(s.lastUsed) >= idle {
		s.p.quit()
		s.p = nil
	}
	<-s.sem
}

// retireIdle quits idle processes that run another engine than the one now chosen. Busy ones are replaced
// when next used.
func (m *Manager) retireIdle() {
	m.mu.Lock()
	path := ""
	if m.conf != nil {
		path = m.conf.abs(m.dir)
	}
	m.mu.Unlock()
	for _, s := range []*slot{m.live, m.work} {
		select {
		case s.sem <- struct{}{}:
		default:
			continue
		}
		if s.p != nil && s.p.path != path {
			s.p.quit()
			s.p = nil
		}
		<-s.sem
	}
}

// holdAll stops the searches using both slots (with cause) and takes the slots, waiting at most timeout, quitting
// their processes, so files can be replaced. ok is false when a slot couldn't be had by then: the returned function
// still gives back whatever was held, and nothing may be replaced.
func (m *Manager) holdAll(timeout time.Duration, cause error) (release func(), ok bool) {
	m.mu.Lock()
	if m.liveCancel != nil {
		m.liveCancel(cause)
		m.liveCancel = nil
	}
	m.liveGen++
	for _, s := range []*slot{m.live, m.work} {
		if s.cancel != nil {
			s.cancel(cause) // the work search too: a Deep pass must not keep running on replaced files
		}
	}
	m.mu.Unlock()
	deadline, stop := context.WithTimeout(context.Background(), timeout) // one deadline for both slots; stays done
	defer stop()
	var held []*slot
	release = func() {
		for _, s := range held {
			<-s.sem
		}
	}
	for _, s := range []*slot{m.live, m.work} {
		select {
		case s.sem <- struct{}{}:
			held = append(held, s)
			if s.timer != nil {
				s.timer.Stop()
			}
			if s.p != nil {
				s.p.quit()
				s.p = nil
			}
		case <-deadline.Done():
			return release, false
		}
	}
	return release, true
}

// Close quits both processes (quit, then kill after 1 s) and stops a running install.
func (m *Manager) Close() {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.closed = true
	installDone := m.installDone
	m.mu.Unlock()
	m.cancel()
	release, _ := m.holdAll(stopTimeout+5*time.Second, errClosed) // searches see the cancel, stop, and give their slots back
	release()
	if installDone != nil {
		select {
		case <-installDone:
		case <-time.After(10 * time.Second):
			// An install in the middle of the swap owns engine/: leaving now could leave it half replaced.
			m.mu.Lock()
			swapping := m.swapping
			m.mu.Unlock()
			if swapping {
				<-installDone
			}
		}
	}
}

// validate keeps what goes to the engine to a FEN's six fields and UCI moves, so nothing can add a command
// (no "moves e2e4" can ride along in the FEN text).
func validate(req Request) error {
	if req.FEN != "" && !validFEN(req.FEN) {
		return errBadPosition
	}
	for _, mv := range req.Moves {
		if !isUCIMove(mv) {
			return errBadMoves
		}
	}
	return nil
}

// validFEN reports whether fen is exactly six fields, each with only the characters that field can hold.
func validFEN(fen string) bool {
	f := strings.Fields(fen)
	if len(f) != 6 {
		return false
	}
	digits := func(s string) bool {
		if s == "" {
			return false
		}
		for i := 0; i < len(s); i++ {
			if s[i] < '0' || s[i] > '9' {
				return false
			}
		}
		return true
	}
	for _, r := range f[0] {
		if !strings.ContainsRune("pnbrqkPNBRQK12345678/", r) {
			return false
		}
	}
	if f[1] != "w" && f[1] != "b" {
		return false
	}
	if f[2] != "-" {
		for _, r := range f[2] {
			if !strings.ContainsRune("KQkq", r) {
				return false
			}
		}
	}
	if f[3] != "-" {
		if len(f[3]) != 2 || f[3][0] < 'a' || f[3][0] > 'h' || f[3][1] != '3' && f[3][1] != '6' {
			return false
		}
	}
	return digits(f[4]) && digits(f[5])
}

func isUCIMove(s string) bool {
	if len(s) != 4 && len(s) != 5 {
		return false
	}
	sq := func(f, r byte) bool { return f >= 'a' && f <= 'h' && r >= '1' && r <= '8' }
	if !sq(s[0], s[1]) || !sq(s[2], s[3]) {
		return false
	}
	return len(s) == 4 || strings.IndexByte("qrbn", s[4]) >= 0
}
