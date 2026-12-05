package server

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/corentings/chess/v2"

	"ericscastle/internal/engine"
	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// The engine's routes: its status, installing it, choosing one of the user's own, and the two searches Play asks
// for (the bot's move and a hint). Positions are checked here with pgn before the engine sees them, so an
// impossible position never reaches Stockfish, and moves come back as SAN made by pgn.

// engineStatus is engine.Status as JSON, with the asset's fields in lowerCamel like everything else, its error said
// in the user's language, and the release the app downloads ("Stockfish 19"), which the UI names before there is an
// engine to ask.
type engineStatus struct {
	engine.Status
	Asset   *engine.Asset `json:"asset,omitempty"`
	Version string        `json:"version"`
}

// statusJSON is st to send now: its error (Status.Err) said in words, the language at the moment it's sent.
func statusJSON(st engine.Status, words msg.Words) engineStatus {
	if st.Err != nil {
		st.Error = msg.Say(st.Err, words)
	}
	out := engineStatus{Status: st, Version: engine.Version}
	out.Asset = st.Asset
	return out
}

var (
	errNoPath        = msg.New("server.engine.noPath", "Give the full path of the engine's program.")
	errRelative      = msg.New("server.engine.relative", "The engine's path must be a full path, starting from the top of the disk.")
	errCantStart     = msg.New("server.engine.cantBeStarted", "The engine can't be started.")
	errStart         = msg.New("server.play.start", "The start position can't be used: {why}.")
	errTooManyMoves  = msg.New("server.play.tooManyMoves", "That's more moves than a game has.")
	errMoves         = msg.New("server.play.moves", "{why}.") // pgn's sentence about the first illegal move, capitalised
	errOver          = msg.New("server.play.over", "The game is already over.")
	errBotElo        = msg.New("server.play.botElo", "The bot's Elo must be between {min} and {max}.")
	errNegativeClock = msg.New("server.play.negativeClock", "The clocks can't be negative.")
	errEngineIllegal = msg.New("server.play.engineIllegal", `The engine answered "{move}", which isn't a legal move here.`)
	errCancelled     = msg.New("server.play.cancelled", "The search was cancelled.")
	errTooSlow       = msg.New("server.play.tooSlow", "The engine took too long to answer.")
)

// engineName is what a finished game against the bot calls the engine: as it names itself, else the release.
func (s *Server) engineName() string {
	if n := s.engine.Status().Name; n != "" {
		return n
	}
	return engine.Version
}

func (s *Server) apiEngine(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, statusJSON(s.engine.Status(), s.words()))
}

// apiEngineInstall starts the download and answers at once; progress comes over the WebSocket (and GET /api/engine).
func (s *Server) apiEngineInstall(w http.ResponseWriter, r *http.Request) {
	if err := s.engine.Install(); err != nil {
		s.engineError(w, err)
		return
	}
	writeJSON(w, http.StatusAccepted, statusJSON(s.engine.Status(), s.words()))
}

// apiEngineCustom makes the program at a full path the engine, after starting it once to see that it speaks UCI. It
// runs a program the user names, so it is reachable only as every write is: guard's loopback Host check,
// CrossOriginProtection (no cross-site POST) and decodeBody's Content-Type: application/json (which no plain HTML
// form can send). The program is started with no arguments, in its own folder.
func (s *Server) apiEngineCustom(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path string `json:"path"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errExpected.With("example", `{"path": "/full/path/to/engine"}`))
		return
	}
	// "Copy as path" on Windows puts quotes around it.
	p := strings.Trim(strings.TrimSpace(body.Path), `"'`)
	if p == "" {
		s.fail(w, http.StatusBadRequest, errNoPath.With())
		return
	}
	if !filepath.IsAbs(p) {
		s.fail(w, http.StatusBadRequest, errRelative.With())
		return
	}
	st, err := s.engine.UseCustom(r.Context(), p)
	if err != nil {
		if errors.Is(err, engine.ErrBusy) {
			s.engineError(w, err)
			return
		}
		s.fail(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, statusJSON(st, s.words()))
}

func (s *Server) apiEngineReset(w http.ResponseWriter, r *http.Request) {
	st, err := s.engine.ResetCustom()
	if err != nil {
		s.engineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, statusJSON(st, s.words()))
}

// engineError answers with the engine's sentence: 409 when there's no engine to use yet (the UI then offers to
// install it) or a newer analysis took the live engine from a hint, 400 when this computer has no download, 500
// for anything else (the engine crashed, say).
func (s *Server) engineError(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	switch {
	case errors.Is(err, engine.ErrNotInstalled), errors.Is(err, engine.ErrBusy), errors.Is(err, engine.ErrReplaced):
		status = http.StatusConflict
	case errors.Is(err, engine.ErrUnsupported):
		status = http.StatusBadRequest
	}
	s.fail(w, status, err)
}

// engineReady answers 409 (and returns false) unless the engine can be used now.
func (s *Server) engineReady(w http.ResponseWriter) bool {
	switch st := s.engine.Status(); st.State {
	case "ready":
		return true
	case "installing":
		s.engineError(w, engine.ErrBusy)
	case "broken":
		why := st.Err
		if why == nil {
			why = errCantStart.With()
		}
		s.fail(w, http.StatusConflict, why)
	default:
		s.engineError(w, engine.ErrNotInstalled)
	}
	return false
}

// playPosition replays a game for the engine: the start (checked as a position a game can start from) and the
// moves, which must be legal and leave the game unfinished. It returns the start in one form and the position now.
func (s *Server) playPosition(w http.ResponseWriter, start string, moves []string) (string, *chess.Position, bool) {
	if strings.TrimSpace(start) != "" {
		pos, err := pgn.CheckFEN(start)
		if err != nil {
			s.fail(w, http.StatusBadRequest, errStart.With("why", err))
			return "", nil, false
		}
		start = pgn.FEN(pos)
	} else {
		start = ""
	}
	if len(moves) > 1000 {
		s.fail(w, http.StatusBadRequest, errTooManyMoves.With())
		return "", nil, false
	}
	positions, err := pgn.Replay(start, moves)
	if err != nil {
		s.fail(w, http.StatusBadRequest, errMoves.With("why", err))
		return "", nil, false
	}
	pos, _ := pgn.Position(start)
	if len(positions) > 0 {
		pos = positions[len(positions)-1]
	}
	if st := pos.Status(); st == chess.Checkmate || st == chess.Stalemate {
		s.fail(w, http.StatusBadRequest, errOver.With())
		return "", nil, false
	}
	return start, pos, true
}

// The bot's thinking time. Untimed it grows with its strength, from 1 s at the bottom to 2 s at the top. With
// clocks it is a share of the bot's own time: a 50th of what's left plus most of the increment, never more than a
// quarter of what's left, and never more than three times its untimed time (3 s at the bottom, 6 s at the top), so
// a long time control doesn't make a weak bot slow. It's sent as movetime only: UCI's movetime overrides
// wtime/btime, so sending both would make every move take the cap. maxBotTime bounds every case.
const maxBotTime = 15 * time.Second

// The bot's feel in the UI: the shortest and longest wait before its move shows, and the share of its clock that
// wait is capped at (the same 50th the short-clock thinking time starts from). /api/info sends them, so the browser
// doesn't copy the numbers.
const (
	botWaitMin    = 600 * time.Millisecond
	botWaitMax    = 1200 * time.Millisecond
	botClockShare = 50
)

func botMoveTime(elo int) time.Duration {
	return time.Duration(1000+(elo-store.MinElo)*1000/(store.MaxElo-store.MinElo)) * time.Millisecond
}

func botClockTime(left, inc time.Duration, elo int) time.Duration {
	t := left/botClockShare + inc*3/4
	t = min(t, left/4, 3*botMoveTime(elo), maxBotTime)
	return max(t, 50*time.Millisecond)
}

type botMoveBody struct {
	Start string   `json:"start"`
	Moves []string `json:"moves"`
	Elo   int      `json:"elo"`
	WTime int64    `json:"wtime"` // ms; all four 0 (or absent) for an untimed game
	BTime int64    `json:"btime"`
	WInc  int64    `json:"winc"`
	BInc  int64    `json:"binc"`
}

func (s *Server) apiBotMove(w http.ResponseWriter, r *http.Request) {
	var body botMoveBody
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errExpected.With("example", `{"start": "", "moves": ["e2e4"], "elo": 1800}`))
		return
	}
	if body.Elo < store.MinElo || body.Elo > store.MaxElo {
		s.fail(w, http.StatusBadRequest, errBotElo.With("min", store.MinElo, "max", store.MaxElo))
		return
	}
	if body.WTime < 0 || body.BTime < 0 || body.WInc < 0 || body.BInc < 0 {
		s.fail(w, http.StatusBadRequest, errNegativeClock.With())
		return
	}
	if err := s.fairPlay(); err != nil { // no engine move while a Lichess game is in progress
		s.fail(w, http.StatusForbidden, err)
		return
	}
	start, pos, ok := s.playPosition(w, body.Start, body.Moves)
	if !ok || !s.engineReady(w) {
		return
	}
	limits := engine.Limits{MoveTime: botMoveTime(body.Elo)}
	if body.WTime+body.BTime+body.WInc+body.BInc > 0 {
		left, inc := body.WTime, body.WInc
		if pos.Turn() == chess.Black {
			left, inc = body.BTime, body.BInc
		}
		limits = engine.Limits{MoveTime: botClockTime(time.Duration(left)*time.Millisecond, time.Duration(inc)*time.Millisecond, body.Elo)}
	}
	ctx, cancel := context.WithTimeout(r.Context(), maxBotTime+15*time.Second) // a stuck engine doesn't hold the request
	defer cancel()
	// The bot's first move of a game (as White, or its reply to White's first) starts the engine on a new game.
	newGame := len(body.Moves) < 2
	s.bot.enter() // the analysis queue waits until the bot has its move
	defer s.bot.exit()
	res, err := s.engine.Search(ctx, engine.Request{FEN: start, Moves: body.Moves, Limits: limits, Elo: body.Elo, NewGame: newGame})
	if err != nil {
		s.searchError(w, r, err)
		return
	}
	m, ok := s.bestMove(w, pos, res.Best)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"uci": res.Best, "san": pgn.SAN(pos, m)})
}

const hintTime = 1500 * time.Millisecond

func (s *Server) apiHint(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Start string   `json:"start"`
		Moves []string `json:"moves"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errExpected.With("example", `{"start": "", "moves": ["e2e4"]}`))
		return
	}
	if err := s.fairPlay(); err != nil { // no hint while a Lichess game is in progress
		s.fail(w, http.StatusForbidden, err)
		return
	}
	start, pos, ok := s.playPosition(w, body.Start, body.Moves)
	if !ok || !s.engineReady(w) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), hintTime+15*time.Second)
	defer cancel()
	res, err := s.engine.Hint(ctx, engine.Request{FEN: start, Moves: body.Moves, Limits: engine.Limits{MoveTime: hintTime}})
	if err != nil {
		s.searchError(w, r, err)
		return
	}
	m, ok := s.bestMove(w, pos, res.Best)
	if !ok {
		return
	}
	// The line after the move, as far as it makes sense (it starts with the best move as a rule).
	var pv []string
	for _, l := range res.Info.Lines {
		if l.MultiPV == 1 || len(res.Info.Lines) == 1 {
			pv = l.PV
			break
		}
	}
	if len(pv) == 0 || pv[0] != res.Best {
		pv = []string{res.Best}
	}
	sans := sanLine(pos, pv)
	if len(sans) > 6 {
		sans = sans[:6]
	}
	writeJSON(w, http.StatusOK, map[string]any{"uci": res.Best, "san": pgn.SAN(pos, m), "pv": sans})
}

// bestMove checks the engine's move against the position: a broken engine mustn't put an illegal move in a game.
func (s *Server) bestMove(w http.ResponseWriter, pos *chess.Position, best string) (*chess.Move, bool) {
	m, err := pgn.DecodeUCI(pos, best)
	if err != nil {
		s.fail(w, http.StatusInternalServerError, errEngineIllegal.With("move", best))
		return nil, false
	}
	return m, true
}

func (s *Server) searchError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case r.Context().Err() != nil:
		// The page stopped waiting (a takeback, a resignation, leaving Play): nobody reads the answer.
		s.fail(w, http.StatusServiceUnavailable, errCancelled.With())
	case errors.Is(err, context.DeadlineExceeded):
		s.fail(w, http.StatusGatewayTimeout, errTooSlow.With())
	default:
		s.engineError(w, err)
	}
}

// sanLine writes a line of UCI moves from pos as SAN, stopping at the first move that isn't legal.
func sanLine(pos *chess.Position, uci []string) []string {
	out := make([]string, 0, len(uci))
	for _, u := range uci {
		m, err := pgn.DecodeUCI(pos, u)
		if err != nil {
			break
		}
		out = append(out, pgn.SAN(pos, m))
		pos = pos.Update(m)
	}
	return out
}
