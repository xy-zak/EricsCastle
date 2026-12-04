package store

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/corentings/chess/v2"

	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
)

// PlayState is the local game in progress, saved after every move in
// play/current.json so a refresh or a crash loses nothing.
type PlayState struct {
	White       string       `json:"white"`
	Black       string       `json:"black"`
	Opponent    string       `json:"opponent"`    // friend (hotseat) or bot
	Bot         *Bot         `json:"bot"`         // the bot's strength and side; set exactly when Opponent is bot
	Start       string       `json:"start"`       // "" for the standard start, else a FEN
	TimeControl *TimeControl `json:"timeControl"` // nil when untimed
	Options     PlayOptions  `json:"options"`
	Moves       []string     `json:"moves"`  // UCI, e.g. "e2e4", "e7e8q"
	Clocks      []int64      `json:"clocks"` // ms left for the mover after each move; empty when untimed
	Takebacks   int          `json:"takebacks"`
	Hints       int          `json:"hints"`   // hints used (vs the bot)
	Started     string       `json:"started"` // RFC 3339
}

// Bot is the engine opponent of a game against the bot.
type Bot struct {
	Elo  int    `json:"elo"`  // MinElo..MaxElo
	Side string `json:"side"` // the bot's colour: white or black
}

// The bot plays at MinElo to MaxElo (Stockfish's UCI_Elo range).
const (
	MinElo = 1320
	MaxElo = 3190
)

// TimeControl is a clock setting in milliseconds.
type TimeControl struct {
	Base int64 `json:"base"`
	Inc  int64 `json:"inc"`
}

// PlayOptions are the choices made when the game began.
type PlayOptions struct {
	Takebacks bool `json:"takebacks"`
	AutoFlip  bool `json:"autoFlip"`
	Hints     bool `json:"hints"` // hints allowed (vs the bot)
}

var (
	Opponents    = []string{"friend", "bot"}
	Terminations = []string{"checkmate", "resignation", "time", "stalemate", "repetition", "insufficient", "fifty", "agreement"}
	uciMove      = regexp.MustCompile(`^[a-h][1-8][a-h][1-8][qrbn]?$`)
)

const playFile = "play/current.json"

// maxClock is a day: longer than any clock setting the app offers.
const maxClock = 24 * 60 * 60 * 1000

// check tidies ps (default names, empty lists rather than null, a start
// time) and refuses anything that isn't a game that could have been played.
// It returns the position after the last move.
// Why a game in progress, or its ending, is refused: the server capitalises them.
var (
	errNameLength      = msg.New("server.store.nameLength", "a player's name can be at most 100 characters.")
	errOpponent        = msg.New("server.store.opponent", "the opponent must be friend or bot.")
	errNoBot           = msg.New("server.store.noBot", "a game against the bot needs the bot's Elo and side.")
	errNotBot          = msg.New("server.store.notBot", "only a game against the bot has a bot.")
	errBotElo          = msg.New("server.store.botElo", "the bot's Elo must be between {min} and {max}.")
	errBotSide         = msg.New("server.store.botSide", "the bot's side must be white or black.")
	errStart           = msg.New("server.store.start", "the start position can't be used: {why}.")
	errTimeControl     = msg.New("server.store.timeControl", "the time control needs a base and increment between 0 and 24 hours, not both 0.")
	errWholeSeconds    = msg.New("server.store.wholeSeconds", "the time control must be in whole seconds.")
	errNotUCI          = msg.New("server.store.notUCI", `move {n} ("{move}") isn't written as UCI, e.g. e2e4 or e7e8q.`)
	errMoves           = msg.New("server.store.moves", "{why}.") // pgn's sentence about the first illegal move
	errUntimedClocks   = msg.New("server.store.untimedClocks", "an untimed game can't have clocks.")
	errClockCount      = msg.New("server.store.clockCount", "a timed game needs one clock reading per move ({moves} moves, {clocks} clocks).")
	errClock           = msg.New("server.store.clock", "a clock reading must be between 0 and 24 hours.")
	errStarted         = msg.New("server.store.started", "started must be a time like 2026-12-03T15:04:05Z.")
	errTermination     = msg.New("server.store.termination", "termination must be one of {list}.")
	errResult          = msg.New("server.store.result", "the result must be 1-0, 0-1 or 1/2-1/2.")
	errEndsInMate      = msg.New("server.store.endsInMate", "the moves end in checkmate, so the game ended by checkmate.")
	errEndsInStalemate = msg.New("server.store.endsInStalemate", "the moves end in stalemate, so the game ended by stalemate.")
	errNoFlag          = msg.New("server.store.noFlag", "a game without clocks can't be lost on time.")
	errNotMate         = msg.New("server.store.notMate", "the moves don't end in checkmate for the winner.")
	errNotStalemate    = msg.New("server.store.notStalemate", "the moves don't end in stalemate.")
	errResignDraw      = msg.New("server.store.resignDraw", "a resignation can't be a draw.")
	errIsDraw          = msg.New("server.store.isDraw", "a game ended by {termination} is a draw.")
)

func (ps *PlayState) check() (*chess.Position, error) {
	ps.White = strings.TrimSpace(ps.White)
	ps.Black = strings.TrimSpace(ps.Black)
	if ps.White == "" {
		ps.White = "White"
	}
	if ps.Black == "" {
		ps.Black = "Black"
	}
	if utf8.RuneCountInString(ps.White) > 100 || utf8.RuneCountInString(ps.Black) > 100 {
		return nil, invalid(errNameLength)
	}
	if ps.Opponent == "" {
		ps.Opponent = "friend"
	}
	if !slices.Contains(Opponents, ps.Opponent) {
		return nil, invalid(errOpponent)
	}
	switch b := ps.Bot; {
	case ps.Opponent == "bot" && b == nil:
		return nil, invalid(errNoBot)
	case ps.Opponent != "bot" && b != nil:
		return nil, invalid(errNotBot)
	case b != nil && (b.Elo < MinElo || b.Elo > MaxElo):
		return nil, invalid(errBotElo, "min", MinElo, "max", MaxElo)
	case b != nil && b.Side != "white" && b.Side != "black":
		return nil, invalid(errBotSide)
	}
	if strings.TrimSpace(ps.Start) != "" {
		pos, err := pgn.CheckFEN(ps.Start)
		if err != nil {
			return nil, invalid(errStart, "why", err)
		}
		// kept in one form: six fields, castling and en passant only as the pieces allow
		ps.Start = pgn.FEN(pos)
	}
	if ps.Start == pgn.StartFEN {
		ps.Start = ""
	}
	if tc := ps.TimeControl; tc != nil {
		if tc.Base < 0 || tc.Inc < 0 || tc.Base+tc.Inc == 0 || tc.Base > maxClock || tc.Inc > maxClock {
			return nil, invalid(errTimeControl)
		}
		if tc.Base%1000 != 0 || tc.Inc%1000 != 0 { // the PGN TimeControl tag counts whole seconds
			return nil, invalid(errWholeSeconds)
		}
	}
	if ps.Moves == nil {
		ps.Moves = []string{}
	}
	if ps.Clocks == nil {
		ps.Clocks = []int64{}
	}
	for i, m := range ps.Moves {
		if !uciMove.MatchString(m) {
			return nil, invalid(errNotUCI, "n", i+1, "move", m)
		}
	}
	positions, err := pgn.Replay(ps.Start, ps.Moves)
	if err != nil {
		return nil, invalid(errMoves, "why", err)
	}
	switch {
	case ps.TimeControl == nil && len(ps.Clocks) > 0:
		return nil, invalid(errUntimedClocks)
	case ps.TimeControl != nil && len(ps.Clocks) != len(ps.Moves):
		return nil, invalid(errClockCount, "moves", len(ps.Moves), "clocks", len(ps.Clocks))
	}
	for _, c := range ps.Clocks {
		if c < 0 || c > maxClock {
			return nil, invalid(errClock)
		}
	}
	if ps.Takebacks < 0 {
		ps.Takebacks = 0
	}
	if ps.Hints < 0 {
		ps.Hints = 0
	}
	if ps.Started == "" {
		ps.Started = time.Now().UTC().Format(time.RFC3339)
	} else if _, err := time.Parse(time.RFC3339, ps.Started); err != nil {
		return nil, invalid(errStarted)
	}
	if len(positions) == 0 {
		return pgn.Position(ps.Start)
	}
	return positions[len(positions)-1], nil
}

// Play returns the game in progress. It wraps ErrNotFound when there is
// none (or when play/current.json was broken and has been set aside).
func (s *Store) Play() (PlayState, error) {
	s.playMu.Lock()
	defer s.playMu.Unlock()
	var ps PlayState
	ok, err := readJSON(s.path(playFile), &ps)
	if err != nil {
		return PlayState{}, err
	}
	if !ok {
		return PlayState{}, errNoPlay
	}
	if _, err := ps.check(); err != nil {
		// Edited by hand into something that can't be played: set it aside.
		stamp := time.Now().Format("20060102-150405") // local time, as readJSON's set-aside names are
		aside := fmt.Sprintf("%s.broken-%s", s.path(playFile), stamp)
		for n := 2; ; n++ { // a second broken file in the same second gets its own name
			if _, err := os.Stat(aside); errors.Is(err, fs.ErrNotExist) {
				break
			}
			aside = fmt.Sprintf("%s.broken-%s-%d", s.path(playFile), stamp, n)
		}
		if err := os.Rename(s.path(playFile), aside); err != nil {
			return PlayState{}, err
		}
		syncDir(filepath.Dir(s.path(playFile)))
		return PlayState{}, errNoPlay
	}
	return ps, nil
}

var errNoPlay = msg.New("server.store.noPlay", "No game in progress.").Wrap(ErrNotFound)

// SavePlay checks ps and saves it as the game in progress, returning it as
// saved (with default names and a start time filled in).
func (s *Store) SavePlay(ps PlayState) (PlayState, error) {
	if _, err := ps.check(); err != nil {
		return PlayState{}, err
	}
	s.playMu.Lock()
	defer s.playMu.Unlock()
	if err := writeJSON(s.path(playFile), ps); err != nil {
		return PlayState{}, err
	}
	return ps, nil
}

// ClearPlay forgets the game in progress. Clearing when there is none is
// not an error.
func (s *Store) ClearPlay() error {
	s.playMu.Lock()
	defer s.playMu.Unlock()
	return s.clearPlay()
}

func (s *Store) clearPlay() error {
	if err := os.Remove(s.path(playFile)); err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	syncDir(filepath.Dir(s.path(playFile))) // a cleared game stays cleared after a crash
	return nil
}

// FinishPlay saves a finished game as games/pl-<yyyymmdd>-<random>.pgn,
// clears the game in progress and returns the new game's id. A checkmate
// or stalemate must be on the board, and the result must fit the ending.
// Finishing the same game again returns the id it was saved under.
func (s *Store) FinishPlay(ps PlayState, result, termination string) (string, error) {
	return s.FinishPlayBy(ps, result, termination, "")
}

// FinishPlayBy is FinishPlay naming the engine that played a game against
// the bot, e.g. "Stockfish 19", for its Bot tag (the store doesn't ask the
// engine itself; "" is "Stockfish").
func (s *Store) FinishPlayBy(ps PlayState, result, termination, engine string) (string, error) {
	known := ps.Started != "" // a game the app began has a start time; check() makes one up otherwise
	last, err := ps.check()
	if err != nil {
		return "", err
	}
	if err := checkEnding(last, ps.TimeControl != nil, result, termination); err != nil {
		return "", err
	}
	s.playMu.Lock()
	defer s.playMu.Unlock()
	key := ""
	if known {
		key = ps.Started + "|" + ps.Start + "|" + strings.Join(ps.Moves, " ")
		if id, ok := s.finished[key]; ok {
			return id, nil
		}
	}
	started, _ := time.Parse(time.RFC3339, ps.Started)
	l := pgn.Local{
		White: ps.White, Black: ps.Black, Start: ps.Start,
		Moves: ps.Moves, Clocks: ps.Clocks,
		Result: result, Termination: "Normal", Ending: termination,
		Started: started, Takebacks: ps.Takebacks, Hints: ps.Hints,
	}
	if b := ps.Bot; b != nil {
		if engine == "" {
			engine = "Stockfish"
		}
		l.Bot = fmt.Sprintf("%s, Elo %d", engine, b.Elo)
		if b.Side == "white" {
			l.WhiteElo = b.Elo
		} else {
			l.BlackElo = b.Elo
		}
	}
	if termination == "time" {
		l.Termination = "Time forfeit"
	}
	if tc := ps.TimeControl; tc != nil {
		l.Timed, l.Base, l.Inc = true, tc.Base, tc.Inc
	}
	data, err := pgn.WriteLocal(l)
	if err != nil {
		return "", err
	}
	for range 5 { // a clash of 6 random characters on the same day is unlikely, but cheap to survive
		id := NewLocalID(started)
		err = s.AddGame(id, data)
		if errors.Is(err, ErrExists) {
			continue
		}
		if err != nil {
			return "", err
		}
		if known {
			s.rememberFinish(key, id)
		}
		return id, s.clearPlay()
	}
	return "", err
}

// finishedKept is how many finished games FinishPlay remembers, for a repeat finish.
const finishedKept = 32

// rememberFinish records key's id, forgetting the oldest once there are more than finishedKept.
func (s *Store) rememberFinish(key, id string) {
	if s.finished == nil {
		s.finished = map[string]string{}
	}
	if _, ok := s.finished[key]; !ok {
		s.finishedOrder = append(s.finishedOrder, key)
		if len(s.finishedOrder) > finishedKept {
			delete(s.finished, s.finishedOrder[0])
			s.finishedOrder = s.finishedOrder[1:]
		}
	}
	s.finished[key] = id
}

// checkEnding refuses a result that doesn't fit how the game ended. A
// checkmate or stalemate on the board is the ending, whatever else is
// claimed; a flag needs clocks.
func checkEnding(last *chess.Position, timed bool, result, termination string) error {
	if !slices.Contains(Terminations, termination) {
		return invalid(errTermination, "list", strings.Join(Terminations, ", "))
	}
	if !slices.Contains(pgn.Results[:3], result) {
		return invalid(errResult)
	}
	switch last.Status() {
	case chess.Checkmate:
		if termination != "checkmate" {
			return invalid(errEndsInMate)
		}
	case chess.Stalemate:
		if termination != "stalemate" {
			return invalid(errEndsInStalemate)
		}
	}
	draw := result == "1/2-1/2"
	switch termination {
	case "time":
		if !timed {
			return invalid(errNoFlag)
		}
	case "checkmate":
		winner := "1-0"
		if last.Turn() == chess.White {
			winner = "0-1"
		}
		if last.Status() != chess.Checkmate || result != winner {
			return invalid(errNotMate)
		}
	case "stalemate":
		if last.Status() != chess.Stalemate || !draw {
			return invalid(errNotStalemate)
		}
	case "resignation":
		if draw {
			return invalid(errResignDraw)
		}
	case "repetition", "insufficient", "fifty", "agreement":
		if !draw {
			return invalid(errIsDraw, "termination", termination)
		}
	}
	return nil
}
