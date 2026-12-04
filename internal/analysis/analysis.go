// Package analysis is game analysis (M4): the engine pass over every position of a game, Lichess's win % and
// accuracy, the phases of a game (Lichess's Divider), move labels (Book … Blunder, with the Brilliant and Great
// heuristics), an estimated performance rating, annotated PGN, and the serial queue that runs passes on the work
// engine.
//
// It knows nothing about the data folder, the library or HTTP: it imports pgn and openings (and msg for its
// sentences), never store, index, server or engine. The engine reaches it through the small Engine interface, so its
// tests use a fake, and the server adapts engine.Manager to it. The store keeps the result (Analysis) as
// analysis/<id>.json.
//
// Files: analysis.go (the saved JSON and the moves hash), maths.go (win %, accuracy), divider.go (phases),
// classify.go (labels), perf.go (the performance estimate), pass.go (the pass and Build), annotate.go (annotated
// PGN), queue.go (the queue).
package analysis

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"

	"ericscastle/internal/pgn"
)

// Version is the saved analysis's format. A file with another version is treated as missing (analysed again).
const Version = 1

// Presets are the pass's depths: nodes per position (docs/PLAN.md: Quick 250k, Standard 1M, Deep 4M).
var Presets = map[string]int64{"quick": 250_000, "standard": 1_000_000, "deep": 4_000_000}

// PresetNames in order, fastest first.
var PresetNames = []string{"quick", "standard", "deep"}

// DefaultPreset is the preset used unless the settings say otherwise.
const DefaultPreset = "standard"

// Labels in the order of the table in docs/PLAN.md (and web/analysis/labels.js's ids).
const (
	Book       = "book"
	Brilliant  = "brilliant"
	Great      = "great"
	Miss       = "miss"
	Best       = "best"
	Excellent  = "excellent"
	Good       = "good"
	Inaccuracy = "inaccuracy"
	Mistake    = "mistake"
	Blunder    = "blunder"
)

// LabelNames are every label, as above.
var LabelNames = []string{Book, Brilliant, Great, Miss, Best, Excellent, Good, Inaccuracy, Mistake, Blunder}

// Notable are the labels the library counts and filters by (and the eval graph marks).
var Notable = []string{Brilliant, Great, Miss, Inaccuracy, Mistake, Blunder}

// Eval is a score from White's point of view: {"cp": n} or {"mate": n} (positive: White mates in n). The final
// position of a game that ended in mate is {"cp": ±10000} (it isn't searched: the eval is the result).
type Eval struct {
	CP   *int `json:"cp,omitempty"`
	Mate *int `json:"mate,omitempty"`
}

// Analysis is analysis/<id>.json.
type Analysis struct {
	Version       int                 `json:"version"`
	Engine        string              `json:"engine"` // as the engine names itself, e.g. "Stockfish 19"
	Preset        string              `json:"preset"`
	Nodes         int64               `json:"nodes"`
	Created       string              `json:"created"` // RFC 3339, UTC
	Moves         string              `json:"moves"`   // MovesHash of the game analysed: another mainline makes it stale
	Accuracy      Sides[float64]      `json:"accuracy"`
	Phases        Phases              `json:"phases"`
	PhaseAccuracy Sides[PhaseNumbers] `json:"phaseAccuracy"`
	Perf          Sides[int]          `json:"perf"`
	Counts        struct {
		White Counts `json:"white"`
		Black Counts `json:"black"`
	} `json:"counts"`
	Start Point `json:"start"`
	Plies []Ply `json:"plies"`
}

// Sides is a number per side; null for a side it doesn't apply to (no moves, or too few for a perf).
type Sides[T any] struct {
	White *T `json:"white"`
	Black *T `json:"black"`
}

// Phases are the plies where the middlegame and the endgame start (null when the game never gets there): the
// position after that many plies is the phase's first, so the move with ply number p belongs to the phase of
// position p-1 (the one it was played from).
type Phases struct {
	Middlegame *int `json:"middlegame"`
	Endgame    *int `json:"endgame"`
}

// PhaseNumbers are one side's accuracy in each phase (null when the side made no move in it).
type PhaseNumbers struct {
	Opening    *float64 `json:"opening"`
	Middlegame *float64 `json:"middlegame"`
	Endgame    *float64 `json:"endgame"`
}

// Counts are how many of one side's moves got each label.
type Counts struct {
	Brilliant  int `json:"brilliant"`
	Great      int `json:"great"`
	Best       int `json:"best"`
	Excellent  int `json:"excellent"`
	Good       int `json:"good"`
	Book       int `json:"book"`
	Inaccuracy int `json:"inaccuracy"`
	Mistake    int `json:"mistake"`
	Miss       int `json:"miss"`
	Blunder    int `json:"blunder"`
}

// Get is the count for a label.
func (c *Counts) Get(label string) int {
	if p := c.field(label); p != nil {
		return *p
	}
	return 0
}

func (c *Counts) add(label string) {
	if p := c.field(label); p != nil {
		*p++
	}
}

func (c *Counts) field(label string) *int {
	switch label {
	case Brilliant:
		return &c.Brilliant
	case Great:
		return &c.Great
	case Best:
		return &c.Best
	case Excellent:
		return &c.Excellent
	case Good:
		return &c.Good
	case Book:
		return &c.Book
	case Inaccuracy:
		return &c.Inaccuracy
	case Mistake:
		return &c.Mistake
	case Miss:
		return &c.Miss
	case Blunder:
		return &c.Blunder
	}
	return nil
}

// Point is a position's eval and White's win %.
type Point struct {
	Eval Eval    `json:"eval"`
	Win  float64 `json:"win"`
}

// Ply is one half-move: Analysis.Plies[k-1] is the k-th. Eval, Win and Depth are of the position after the move
// (White's point of view); Loss and Acc are the mover's; Best and Second are the engine's two lines from the
// position before it (what could have been played; Second is null when there was only one legal move).
type Ply struct {
	Ply    int     `json:"ply"`
	Eval   Eval    `json:"eval"`
	Win    float64 `json:"win"`
	Label  string  `json:"label"`
	Loss   float64 `json:"loss"`
	Acc    float64 `json:"acc"`
	Depth  int     `json:"depth"`
	Best   *Line   `json:"best"`
	Second *Line   `json:"second"`
}

// Line is an engine line: up to MaxLine plies, as UCI and SAN, and its eval (White's point of view).
type Line struct {
	UCI  []string `json:"uci"`
	SAN  []string `json:"san"`
	Eval Eval     `json:"eval"`
}

// MaxLine is how many plies of a best or second line are kept.
const MaxLine = 8

// Game is what a pass analyses: the start position (pgn.Game.Start; "" for the standard start) and the mainline's
// moves as UCI.
type Game struct {
	Start string
	Moves []string
}

// FromPGN is a parsed game's start and mainline (pgn.Parse, which fills in UCI).
func FromPGN(g *pgn.Game) Game {
	moves := make([]string, len(g.Plies))
	for i, p := range g.Plies {
		moves[i] = p.UCI
	}
	return Game{Start: g.Start, Moves: moves}
}

// MovesHash identifies a mainline: sha256 of the start FEN (the standard start when empty), a newline and the UCI
// moves joined by spaces. An analysis whose Moves isn't the game's MovesHash is stale.
func MovesHash(g Game) string {
	start := g.Start
	if strings.TrimSpace(start) == "" {
		start = pgn.StartFEN
	}
	sum := sha256.Sum256([]byte(start + "\n" + strings.Join(g.Moves, " ")))
	return hex.EncodeToString(sum[:])
}

// Fresh reports whether a is an analysis of g as it is now (same format, same mainline).
func (a *Analysis) Fresh(g Game) bool {
	return a != nil && a.Version == Version && a.Moves == MovesHash(g)
}

func ptr[T any](v T) *T { return &v }
