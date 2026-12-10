// Package openings names chess positions. It embeds the Lichess opening
// list (CC0; see data/README.md) and replays every line once, on first
// use, into a map from position (an EPD key, so transpositions are found)
// to its ECO code and name.
//
// A position is "book" when it lies on any line of the list, named or not:
// 1. Nh3 d5 isn't named itself, but it leads to the Amar Opening: Paris
// Gambit, so it is still theory.
package openings

import (
	"embed"
	"fmt"
	"regexp"
	"strings"
	"sync"

	"ericscastle/internal/pgn"

	"github.com/corentings/chess/v2"
)

//go:embed data/*.tsv
var data embed.FS

// Opening is a named position.
type Opening struct {
	ECO  string `json:"eco"`
	Name string `json:"name"`
}

// Family is an opening's family: its name before the ":" ("Sicilian Defense").
func Family(name string) string {
	f, _, _ := strings.Cut(name, ":")
	return strings.TrimSpace(f)
}

// ECOLike reports whether s is an ECO code or prefix ("B", "B9", "B90"), as the Opening filters read it.
func ECOLike(s string) bool { return ecoLike.MatchString(s) }

// Match reports whether every word of q (any case) appears in name (any case); an empty q matches.
func Match(name, q string) bool {
	return matchLower(strings.ToLower(name), strings.Fields(strings.ToLower(q)))
}

// matchLower is Match on a name and words already lowercased.
func matchLower(lower string, words []string) bool {
	for _, w := range words {
		if !strings.Contains(lower, w) {
			return false
		}
	}
	return true
}

// ecoLike is a query that is an ECO prefix ("B", "B9", "B90"), as the Opening filters read it.
var ecoLike = regexp.MustCompile(`^[A-Ea-e]\d{0,2}$`)

type entry struct {
	Opening
	named bool
}

// table is built once, on first use, and only read after that.
var table struct {
	once    sync.Once
	byKey   map[string]entry
	maxPly  int
	lines   []namedLine // every line of the list, for Suggest's moves
	loadErr error
}

// namedLine is a named line of the list: its name and its moves (SAN, no move numbers).
type namedLine struct {
	name string
	sans []string
}

func load() {
	table.once.Do(func() {
		table.byKey = make(map[string]entry, 16000)
		files, _ := data.ReadDir("data")
		for _, f := range files {
			if !strings.HasSuffix(f.Name(), ".tsv") {
				continue
			}
			b, _ := data.ReadFile("data/" + f.Name())
			if err := addFile(f.Name(), string(b)); err != nil && table.loadErr == nil {
				table.loadErr = err
			}
		}
	})
}

// addFile replays each line of one TSV file (eco, name, pgn) into the
// table. The lines are sorted, so each one shares most of its moves with the
// one before: those positions are reused rather than replayed.
func addFile(name, text string) error {
	type step struct {
		san string
		pos *chess.Position
	}
	start, _ := pgn.Position("")
	var prev []step
	for i, line := range strings.Split(text, "\n") {
		cols := strings.Split(strings.TrimRight(line, "\r"), "\t")
		if i == 0 || len(cols) != 3 {
			continue // the header, or a blank last line
		}
		var sans []string
		for _, word := range strings.Fields(cols[2]) {
			if !strings.HasSuffix(word, ".") { // not a move number
				sans = append(sans, word)
			}
		}
		same := 0
		for same < len(sans) && same < len(prev) && prev[same].san == sans[same] {
			same++
		}
		prev = prev[:same]
		pos := start
		if same > 0 {
			pos = prev[same-1].pos
		}
		for _, san := range sans[same:] {
			m, err := pgn.DecodeSAN(pos, san)
			if err != nil {
				return fmt.Errorf("openings: %s line %d: %v", name, i+1, err)
			}
			pos = pos.Update(m)
			prev = append(prev, step{san, pos})
			if key := pgn.Key(pos); !table.byKey[key].named {
				table.byKey[key] = entry{} // on the way to a named line: book
			}
		}
		table.byKey[pgn.Key(pos)] = entry{Opening{cols[0], cols[1]}, true}
		table.lines = append(table.lines, namedLine{cols[1], sans})
		table.maxPly = max(table.maxPly, len(sans))
	}
	return nil
}

// Warm builds the table now, so the first lookup doesn't wait for it.
func Warm() { load() }

// Err is a problem with the embedded list, found while building the table
// (for tests: lines that came before it are still used).
func Err() error { load(); return table.loadErr }

// MaxPly is the length, in plies, of the longest line in the list. No
// position later in a game than this can be named.
func MaxPly() int { load(); return table.maxPly }

// LookupKey finds a position given as an EPD key (pgn.Key). named is false
// for a book position that has no name of its own.
func LookupKey(key string) (o Opening, named, book bool) {
	load()
	e, ok := table.byKey[key]
	return e.Opening, e.named, ok
}

// ForMoves names a game from its start (a FEN, "" for the standard start)
// and its mainline in SAN: the deepest named position it reaches within
// MaxPly plies. It reports false when no position is named, and stops at
// the first move it can't read.
func ForMoves(start string, sans []string) (Opening, bool) {
	pos, err := pgn.Position(start)
	if err != nil {
		return Opening{}, false
	}
	var found Opening
	ok := false
	if o, named, _ := LookupKey(pgn.Key(pos)); named {
		found, ok = o, true
	}
	for i, san := range sans {
		if i >= MaxPly() {
			break
		}
		m, err := pgn.DecodeSAN(pos, san)
		if err != nil {
			break
		}
		pos = pos.Update(m)
		if o, named, _ := LookupKey(pgn.Key(pos)); named {
			found, ok = o, true
		}
	}
	return found, ok
}
