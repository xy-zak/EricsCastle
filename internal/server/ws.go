package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/corentings/chess/v2"

	"ericscastle/internal/analysis"
	"ericscastle/internal/engine"
	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
)

// The WebSocket, /ws: one per open window, for what the server says when it likes (the engine's status, install
// progress) and for live analysis. JSON text messages, each with its type in "t".
//
//	client → server  {t:"live.start", fen, multipv}   start (or replace) this window's live analysis; multipv 1..5
//	                 {t:"live.stop"}
//	server → client  {t:"hello", engine}               on connect
//	                 {t:"engine", engine}              whenever the engine's status changes
//	                 {t:"live.info", fen, depth, lines: [{multipv, uci, san, cp?, mate?}]}
//	                 {t:"live.stopped", fen, reason: "replaced" | "missing" | "error", error}
//	                 {t:"analysis", …}, {t:"queue", …}   game analysis (analysis.go)
//	                 {t:"sync", …}                     a Lichess or Chess.com sync's state (sync.go)
//	                 {t:"account", …}                  the Lichess sign-in's state (auth.go)
//	                 {t:"update", …}                   the update check and install (update.go), on connect too
//	                 {t:"fairplay", …}                 the Lichess games in progress (live.go)
//	                 {t:"lgame", game}                 a live game, on every change (board.go)
//	                 {t:"lgame.gone", id}              a live game dropped
//	                 {t:"lgame.saved", gameId, id?, error?}   a finished game saved, or why not
//	                 {t:"challenges", challenges, seek}       the challenge lobby, on a reset (challenge.go)
//	                 {t:"challenge", challenge}                one challenge added or changed
//	                 {t:"challenge.gone", id, why, reason?, reasonKey?}   a challenge over
//	                 {t:"seek", seek, ended?, gameId?, error?}           a seek posted, or ended
//
// There is one live engine: the newest live.start from any window takes it, and the window that had it is told
// "replaced". A hint takes it too. Scores in live.info are from White's point of view, and SAN is made here. Each
// window gets at most liveRate snapshots a second, always the newest. The app works without the socket.
//
// Each connection has a writer goroutine that sends, in order: queued messages (hello, live.stopped), the newest
// engine status, then the newest live snapshot when the throttle allows. Slow windows only ever hold one pending
// status and one pending snapshot, so nothing piles up.

const (
	liveRate     = 10 // snapshots a second, per window
	writeTimeout = 5 * time.Second
)

var (
	errOtherWindow = msg.New("server.ws.otherWindow", "Another window is using the engine.").With()
	errNoAnalysis  = msg.New("server.ws.noAnalysis", "That position can't be analysed: {why}.")
)

type hub struct {
	eng    *engine.Manager
	words  func() msg.Words // the user's language now: every sentence is said as it's sent
	mu     sync.Mutex
	conns  map[*wsConn]struct{}
	closed bool
	wg     sync.WaitGroup // the connections' handlers
}

func newHub(eng *engine.Manager, words func() msg.Words) *hub {
	return &hub{eng: eng, words: words, conns: map[*wsConn]struct{}{}}
}

// wsConn is one window's socket.
type wsConn struct {
	hub    *hub
	ws     *websocket.Conn
	ctx    context.Context // ends when the connection does
	cancel context.CancelFunc
	wake   chan struct{} // the writer has something to send

	mu     sync.Mutex
	out    [][]byte       // queued messages, sent in order
	status *engine.Status // the newest engine status not yet sent
	queue  []byte         // the newest analysis queue message not yet sent
	info   *liveSnapshot  // the newest live snapshot not yet sent
	gen    int            // this window's live analysis: bumped by every live.start and live.stop
	stop   context.CancelFunc
	fen    string       // the position the live analysis is for (the last live.start)
	fair   func() error // why live analysis is refused (a Lichess game in progress), or nil
}

// liveSnapshot is a live analysis report waiting to be sent; it becomes JSON only when it's sent, so the many
// reports the engine makes between two sends cost nothing.
type liveSnapshot struct {
	gen  int
	fen  string // as the client gave it
	pos  *chess.Position
	info engine.Info
}

func (s *Server) serveWS(w http.ResponseWriter, r *http.Request) {
	// Accept refuses an Origin that isn't this host (403), so another website can't open the socket; guard has
	// already refused any Host that isn't loopback.
	ws, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	h := s.hub
	c := &wsConn{hub: h, ws: ws, wake: make(chan struct{}, 1), fair: s.fairPlay}
	c.ctx, c.cancel = context.WithCancel(context.Background())
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		ws.Close(websocket.StatusGoingAway, "Eric's Castle is shutting down.")
		return
	}
	h.conns[c] = struct{}{}
	h.wg.Add(1)
	h.mu.Unlock()
	defer h.wg.Done()

	c.send(map[string]any{"t": "hello", "engine": statusJSON(h.eng.Status(), h.words())})
	c.send(s.live.message()) // the fair-play state, as it is now
	for _, g := range s.boards.views() {
		c.send(map[string]any{"t": "lgame", "game": g}) // the live games, as they are now
	}
	c.send(s.challenges.message()) // the challenge lobby, as it is now
	c.send(s.updateMessage())      // the update check's state, as it is now (it says if this program was just updated)
	done := make(chan struct{})
	go func() { c.writeLoop(); close(done) }()
	c.readLoop()

	c.stopLive()
	c.cancel()
	<-done
	h.mu.Lock()
	delete(h.conns, c)
	goingAway := h.closed
	h.mu.Unlock()
	// The hub already closed it with 1001 when the app is shutting down; closing again here would race that.
	if goingAway {
		return
	}
	ws.Close(websocket.StatusNormalClosure, "")
}

// broadcast gives every window the engine's new status (only the newest is kept for a window that's behind).
func (h *hub) broadcast(st engine.Status) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.conns {
		c.mu.Lock()
		c.status = &st
		c.mu.Unlock()
		c.poke()
	}
}

// broadcastJSON queues a message for every window, in order after the ones before it.
func (h *hub) broadcastJSON(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.conns {
		c.mu.Lock()
		c.out = append(c.out, b)
		c.mu.Unlock()
		c.poke()
	}
}

// broadcastQueue gives every window the analysis queue's new state (only the newest is kept for a window that's
// behind).
func (h *hub) broadcastQueue(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.conns {
		c.mu.Lock()
		c.queue = b
		c.mu.Unlock()
		c.poke()
	}
}

// close ends every connection (when the app stops) and waits for their handlers, at most a few seconds.
func (h *hub) close() {
	h.mu.Lock()
	h.closed = true
	conns := make([]*wsConn, 0, len(h.conns))
	for c := range h.conns {
		conns = append(conns, c)
	}
	h.mu.Unlock()
	for _, c := range conns {
		c.stopLive()
		go c.ws.Close(websocket.StatusGoingAway, "Eric's Castle is shutting down.")
	}
	done := make(chan struct{})
	go func() { h.wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		for _, c := range conns {
			c.ws.CloseNow()
		}
	}
}

func (c *wsConn) poke() {
	select {
	case c.wake <- struct{}{}:
	default:
	}
}

// send queues a message, sent in order after any queued before it.
func (c *wsConn) send(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	c.mu.Lock()
	c.out = append(c.out, b)
	c.mu.Unlock()
	c.poke()
}

func (c *wsConn) readLoop() {
	for {
		_, data, err := c.ws.Read(c.ctx)
		if err != nil {
			return
		}
		var msg struct {
			T       string `json:"t"`
			FEN     string `json:"fen"`
			MultiPV int    `json:"multipv"`
		}
		if json.Unmarshal(data, &msg) != nil {
			continue // not ours; the socket stays open
		}
		switch msg.T {
		case "live.start":
			c.startLive(msg.FEN, msg.MultiPV)
		case "live.stop":
			c.stopLive()
		}
	}
}

// startLive replaces this window's live analysis with one of fen.
func (c *wsConn) startLive(fen string, multipv int) {
	// no engine or book aid while a Lichess game is in progress: say why, and start nothing
	if c.fair != nil {
		if err := c.fair(); err != nil {
			c.mu.Lock()
			if c.stop != nil {
				c.stop()
			}
			c.gen++
			gen := c.gen
			c.info, c.stop, c.fen = nil, nil, fen
			c.mu.Unlock()
			c.stopped(gen, fen, "fairplay", err)
			return
		}
	}
	if multipv <= 0 {
		multipv = 3
	}
	multipv = min(multipv, 5)
	c.mu.Lock()
	if c.stop != nil {
		c.stop()
	}
	c.gen++
	gen := c.gen
	c.info = nil
	c.fen = fen
	ctx, stop := context.WithCancel(c.ctx)
	c.stop = stop
	c.mu.Unlock()

	// Only a position a game could reach goes to the engine: Stockfish may crash on one with, say, no king.
	pos, err := pgn.CheckFEN(fen)
	if err != nil {
		c.stopped(gen, fen, "error", errNoAnalysis.With("why", err))
		return
	}
	go func() {
		err := c.hub.eng.Analyse(ctx, pgn.FEN(pos), multipv, func(info engine.Info) {
			c.mu.Lock()
			if c.gen == gen {
				c.info = &liveSnapshot{gen: gen, fen: fen, pos: pos, info: info}
			}
			c.mu.Unlock()
			c.poke()
		})
		switch {
		case err == nil || ctx.Err() != nil:
			// stopped by this window (live.stop, a newer live.start, closing): nothing to say
		case errors.Is(err, engine.ErrReplaced):
			c.stopped(gen, fen, "replaced", errOtherWindow)
		case errors.Is(err, engine.ErrNotInstalled), errors.Is(err, engine.ErrBusy):
			c.stopped(gen, fen, "missing", err)
		default:
			c.stopped(gen, fen, "error", err)
		}
	}()
}

// stopped tells the window its analysis gen has ended, and why (said in the user's language), unless the window
// has moved on since. A snapshot still waiting is dropped, so nothing about the old position arrives after the
// message.
func (c *wsConn) stopped(gen int, fen, reason string, why error) {
	c.mu.Lock()
	if c.gen != gen {
		c.mu.Unlock()
		return
	}
	c.info = nil
	if c.stop != nil {
		c.stop()
		c.stop = nil
	}
	c.mu.Unlock()
	c.send(map[string]any{"t": "live.stopped", "fen": fen, "reason": reason, "error": sentence(msg.Say(why, c.hub.words()))})
}

func (c *wsConn) stopLive() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.gen++
	c.info = nil
	if c.stop != nil {
		c.stop()
		c.stop = nil
	}
}

// stopFairPlay stops this window's live analysis, if it has one, saying that a Lichess game in progress is why.
func (c *wsConn) stopFairPlay(why error) {
	c.mu.Lock()
	gen, fen, active := c.gen, c.fen, c.stop != nil
	c.mu.Unlock()
	if active {
		c.stopped(gen, fen, "fairplay", why)
	}
}

// stopFairPlay stops every window's live analysis (the fair-play lock has engaged). The one live engine runs for
// one window at a time, so at most one has an analysis to stop.
func (h *hub) stopFairPlay(why error) {
	h.mu.Lock()
	conns := make([]*wsConn, 0, len(h.conns))
	for c := range h.conns {
		conns = append(conns, c)
	}
	h.mu.Unlock()
	for _, c := range conns {
		c.stopFairPlay(why)
	}
}

func (c *wsConn) writeLoop() {
	var last time.Time // when the last snapshot went
	timer := time.NewTimer(time.Hour)
	timer.Stop()
	for {
		select {
		case <-c.ctx.Done():
			return
		case <-c.wake:
		case <-timer.C:
		}
		for {
			msg, wait := c.next(last)
			if msg == nil {
				if wait > 0 {
					timer.Reset(wait)
				}
				break
			}
			ctx, cancel := context.WithTimeout(c.ctx, writeTimeout)
			err := c.ws.Write(ctx, websocket.MessageText, msg.data)
			cancel()
			if err != nil {
				c.cancel() // the read loop ends too
				return
			}
			if msg.live {
				last = time.Now()
			}
		}
	}
}

type outMsg struct {
	data []byte
	live bool
}

// next is the next message to send, or nil and how long until the throttle lets a waiting snapshot go.
func (c *wsConn) next(last time.Time) (*outMsg, time.Duration) {
	c.mu.Lock()
	if len(c.out) > 0 {
		b := c.out[0]
		c.out = c.out[1:]
		c.mu.Unlock()
		return &outMsg{data: b}, 0
	}
	if st := c.status; st != nil {
		c.status = nil
		c.mu.Unlock()
		b, _ := json.Marshal(map[string]any{"t": "engine", "engine": statusJSON(*st, c.hub.words())})
		return &outMsg{data: b}, 0
	}
	if b := c.queue; b != nil {
		c.queue = nil
		c.mu.Unlock()
		return &outMsg{data: b}, 0
	}
	snap := c.info
	if snap == nil {
		c.mu.Unlock()
		return nil, 0
	}
	if wait := time.Second/liveRate - time.Since(last); wait > 0 {
		c.mu.Unlock()
		return nil, wait
	}
	c.info = nil
	c.mu.Unlock()
	b, _ := json.Marshal(liveInfo(snap))
	return &outMsg{data: b, live: true}, 0
}

// liveLine is one line of live.info: scores from White's point of view, the moves as UCI and as SAN.
type liveLine struct {
	MultiPV int      `json:"multipv"`
	UCI     []string `json:"uci"`
	SAN     []string `json:"san"`
	CP      *int     `json:"cp,omitempty"`
	Mate    *int     `json:"mate,omitempty"`
}

func liveInfo(s *liveSnapshot) map[string]any {
	black := s.pos.Turn() == chess.Black
	lines := make([]liveLine, 0, len(s.info.Lines))
	for _, l := range s.info.Lines {
		san := analysis.SANLine(s.pos, l.PV)
		ll := liveLine{MultiPV: l.MultiPV, UCI: l.PV[:len(san)], SAN: san, CP: whiteView(l.CP, black), Mate: whiteView(l.Mate, black)}
		if ll.UCI == nil {
			ll.UCI = []string{}
		}
		lines = append(lines, ll)
	}
	return map[string]any{
		"t": "live.info", "fen": s.fen, "depth": s.info.Depth, "lines": lines,
	}
}

// whiteView turns a score from the side to move's point of view into White's.
func whiteView(v *int, black bool) *int {
	if v == nil {
		return nil
	}
	n := analysis.Flip(*v, black)
	return &n
}
