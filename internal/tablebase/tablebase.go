// Package tablebase asks Lichess's Syzygy tablebase (https://tablebase.lichess.ovh/standard?fen=) for the exact
// result of a position of seven pieces or fewer, and keeps the answers (cache.go). It is the app's one place for
// that API; the server's route and the Study tab's endgame line are its users.
//
//	c := &tablebase.Cache{Store: st}
//	res, err := c.Get(ctx, fen, &tablebase.Client{UserAgent: ua})
//
// # What the real API does (checked on 2026-12-08, four requests)
//
// The answer is the position's category (win, draw, loss, and the 50-move-rule variants) with its distances, and
// every legal move with the same, best first. Both the position's and each move's values are from the point of
// view of the side that has the move *in that position*: the position's category is the side to move's, and a
// move's category and distances are the **opponent's**, since after the move it is the opponent's turn. A won
// position's moves therefore read "loss" with a negative dtz (KQ against K: the position says win, dtz 13; its
// best move Qc6 says loss, dtz -12).
//
// Our Result says everything from the **mover's** side, so the browser never has to flip a sign: a move's category
// is what the mover gets by playing it (the opponent's loss is the mover's win, a blessed loss a cursed win, a
// draw, an unknown and the rest stay), and its dtz and dtm are negated. They are the distances **remaining after
// the move**: the best move of a position at dtz 13 shows 12 (a move that zeroes the counter or mates shows 0).
// A distance is nil when the tablebase has none (it answers null). The position's own values are unchanged.
//
// Positions with castling rights are refused here, without asking: the tablebase has none, and what it answers for
// one is half an answer (checked: for R3K2R against k with KQ rights it gave the category win, but no dtz or dtm,
// and "unknown" for every rook move). Rights the pieces can't have (a king or rook off its home square) are not
// rights: the position is read as pgn.Position reads it, which drops them, so a Lichess chapter whose FEN carries
// some still works.
//
// The halfmove clock is part of the question: it is what separates a win from a cursed win (checked: KQ against K
// with clock 0 is "win", dtz 13; the same position with clock 90 is "cursed-win", dtz 13, its moves "blessed-loss",
// since 90 + 13 passes the 50-move rule). So the request, and the cache's key, keep it; the fullmove number never
// matters and is always sent as 1.
package tablebase

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"ericscastle/internal/pgn"
)

// The errors Get gives. They aren't sentences for a person yet: the server says them, through msg.
var (
	ErrBadFEN    = errors.New("tablebase: not a valid FEN")
	ErrTooMany   = errors.New("tablebase: more than 7 pieces")
	ErrCastling  = errors.New("tablebase: castling rights")
	ErrBusy      = errors.New("tablebase: too many requests (429)")
	errNoUA      = errors.New("tablebase: a request needs a User-Agent")
	errNoClient  = errors.New("tablebase: no client")
	errBadAnswer = errors.New("tablebase: an answer that isn't the tablebase's")
)

// DefaultBase is the tablebase's address (Client.Base "").
const DefaultBase = "https://tablebase.lichess.ovh"

// MaxPieces is the most pieces, kings included, the tablebase covers.
const MaxPieces = 7

// timeout is how long one request may take.
const timeout = 15 * time.Second

// maxBody bounds an answer: a position's is a few KB, one move per legal move
const maxBody = 1 << 20

// Client asks the tablebase. Base "" is the real site (tests and the e2e fake set it); UserAgent is required; there
// is no token.
type Client struct {
	Base      string       // "" = https://tablebase.lichess.ovh
	HTTP      *http.Client // nil = a client with a 15 s timeout
	UserAgent string       // useragent.String(...): every request carries it
}

// Result is the tablebase's answer for one position, from the point of view of the side to move (Moves are from
// that side's too: see the package comment).
type Result struct {
	Category     string `json:"category"` // win, syzygy-win, maybe-win, cursed-win, draw, blessed-loss, maybe-loss, syzygy-loss, loss, unknown
	DTZ          *int   `json:"dtz"`      // nil: none
	DTM          *int   `json:"dtm"`
	Checkmate    bool   `json:"checkmate"` // the side to move is mated
	Stalemate    bool   `json:"stalemate"`
	Insufficient bool   `json:"insufficient"` // neither side can mate
	Moves        []Move `json:"moves"`        // best first, as the tablebase orders them
}

// Move is a legal move and what it leads to for the side that makes it.
type Move struct {
	UCI      string `json:"uci"`
	SAN      string `json:"san"`
	Category string `json:"category"` // the mover's: a move to a lost position for the opponent is "win"
	DTZ      *int   `json:"dtz"`      // distance remaining after the move, nil: none
	DTM      *int   `json:"dtm"`
	Zeroing  bool   `json:"zeroing"` // a capture or a pawn move: the 50-move counter goes back to 0
}

// Normalise reads fen and says what to ask: the position as a FEN with the fullmove number 1, its impossible
// castling rights and en-passant square dropped. It is ErrBadFEN for a FEN that isn't a position a game can have,
// ErrTooMany for more than MaxPieces pieces and ErrCastling for a position that still has a castling right.
func Normalise(fen string) (string, error) {
	if strings.TrimSpace(fen) == "" { // pgn.Position reads "" as the start position; here it is no position
		return "", ErrBadFEN
	}
	pos, err := pgn.CheckFEN(fen)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrBadFEN, err)
	}
	f := strings.Fields(pos.String())
	if len(f) < 5 {
		return "", ErrBadFEN
	}
	pieces := 0
	for _, c := range f[0] {
		if c != '/' && (c < '1' || c > '8') {
			pieces++
		}
	}
	switch {
	case pieces > MaxPieces:
		return "", ErrTooMany
	case f[2] != "-":
		return "", ErrCastling
	}
	// pgn.Key's rule for the en-passant square: it stays only when a capture there is legal
	key := strings.Fields(pgn.Key(pos))
	return strings.Join([]string{f[0], f[1], "-", key[3], f[4], "1"}, " "), nil
}

var defaultHTTP = &http.Client{Timeout: timeout}

// rawResult is the tablebase's JSON, the fields we read.
type rawResult struct {
	Category          string    `json:"category"`
	DTZ               *int      `json:"dtz"`
	PreciseDTZ        *int      `json:"precise_dtz"`
	DTM               *int      `json:"dtm"`
	Checkmate         bool      `json:"checkmate"`
	Stalemate         bool      `json:"stalemate"`
	InsufficientMater bool      `json:"insufficient_material"`
	Moves             []rawMove `json:"moves"`
}

type rawMove struct {
	UCI        string `json:"uci"`
	SAN        string `json:"san"`
	Category   string `json:"category"`
	DTZ        *int   `json:"dtz"`
	PreciseDTZ *int   `json:"precise_dtz"`
	DTM        *int   `json:"dtm"`
	Zeroing    bool   `json:"zeroing"`
	Checkmate  bool   `json:"checkmate"`
	Stalemate  bool   `json:"stalemate"`
}

// Get asks the tablebase about fen, which Normalise has made (Cache.Get does that). A 429 is ErrBusy; any other
// status is an error with the status.
func (c *Client) Get(ctx context.Context, fen string) (Result, error) {
	if c.UserAgent == "" {
		return Result{}, errNoUA
	}
	base := c.Base
	if base == "" {
		base = DefaultBase
	}
	u := strings.TrimSuffix(base, "/") + "/standard?" + url.Values{"fen": {fen}}.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return Result{}, err
	}
	req.Header.Set("User-Agent", c.UserAgent)
	req.Header.Set("Accept", "application/json")
	h := c.HTTP
	if h == nil {
		h = defaultHTTP
	}
	res, err := h.Do(req)
	if err != nil {
		return Result{}, err
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
	case http.StatusTooManyRequests:
		return Result{}, ErrBusy
	default:
		return Result{}, fmt.Errorf("tablebase: %s", res.Status)
	}
	var raw rawResult
	if err := json.NewDecoder(io.LimitReader(res.Body, maxBody)).Decode(&raw); err != nil {
		return Result{}, fmt.Errorf("tablebase: %w", err)
	}
	if raw.Category == "" {
		return Result{}, errBadAnswer
	}
	return convert(raw), nil
}

// flip is a category seen from the other side: the opponent's loss is the mover's win. Categories that are the same
// from both sides (draw, unknown) and any the tablebase may add later stay as they are.
var flip = map[string]string{
	"win": "loss", "loss": "win",
	"syzygy-win": "syzygy-loss", "syzygy-loss": "syzygy-win",
	"maybe-win": "maybe-loss", "maybe-loss": "maybe-win",
	"cursed-win": "blessed-loss", "blessed-loss": "cursed-win",
}

func flipped(category string) string {
	if f, ok := flip[category]; ok {
		return f
	}
	return category
}

func negated(n *int) *int {
	if n == nil {
		return nil
	}
	v := -*n
	return &v
}

// convert makes the answer ours: the moves from the mover's side.
func convert(raw rawResult) Result {
	r := Result{
		Category: raw.Category, DTZ: raw.DTZ, DTM: raw.DTM, Checkmate: raw.Checkmate, Stalemate: raw.Stalemate,
		Insufficient: raw.InsufficientMater, Moves: make([]Move, 0, len(raw.Moves)),
	}
	for _, m := range raw.Moves {
		r.Moves = append(r.Moves, Move{
			UCI: m.UCI, SAN: m.SAN, Category: flipped(m.Category), DTZ: negated(m.DTZ), DTM: negated(m.DTM), Zeroing: m.Zeroing,
		})
	}
	return r
}
