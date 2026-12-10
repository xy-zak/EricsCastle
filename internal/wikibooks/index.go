package wikibooks

import (
	"bufio"
	"bytes"
	"compress/gzip"
	_ "embed"
	"io"
	"sort"
	"strings"
	"sync"

	"github.com/corentings/chess/v2"

	"ericscastle/internal/pgn"
)

// index.txt.gz is every page's title, without the leading "Chess Opening Theory/", one per line, sorted: gzip, about
// 20 KB. Made by `go run ./scripts/wikibooks-index` (it lists the wiki's pages, keeps the ones whose titles replay
// as legal moves from the start position, and says what it skipped). The root page is implied.
//
//go:embed index.txt.gz
var embedded []byte

// Index says which pages the book has and which position each is for. A title is its moves, so the position comes
// from replaying them (done once, on first use: about 2,700 titles sharing their prefixes) and the pages that reach one
// position by different move orders, transpositions, are all kept, shortest first.
type Index struct {
	titles []string // full titles, root first, then by moves (breadth first: fewer moves first, then alphabetical)

	once  sync.Once
	byKey map[string][]string
}

// NewIndex is an index of the given full titles (the root is always in it). A title that doesn't replay has no
// position, so Lookup never finds it.
func NewIndex(titles []string) *Index {
	seen := map[string]bool{Root: true}
	list := []string{Root}
	for _, t := range titles {
		if !seen[t] {
			seen[t] = true
			list = append(list, t)
		}
	}
	sort.SliceStable(list, func(i, j int) bool { return less(list[i], list[j]) })
	return &Index{titles: list}
}

// less orders titles by the number of moves, then by the moves as the wiki spells them.
func less(a, b string) bool {
	na, nb := strings.Count(a, "/"), strings.Count(b, "/")
	if na != nb {
		return na < nb
	}
	return a < b
}

// ReadIndex reads the index file's format (gzip, one title per line, without the root prefix).
func ReadIndex(r io.Reader) (*Index, error) {
	zr, err := gzip.NewReader(r)
	if err != nil {
		if err == io.EOF { // an empty file is an empty index
			return NewIndex(nil), nil
		}
		return nil, err
	}
	defer zr.Close()
	var titles []string
	sc := bufio.NewScanner(zr)
	for sc.Scan() {
		if line := strings.TrimSpace(sc.Text()); line != "" {
			titles = append(titles, Root+"/"+line)
		}
	}
	return NewIndex(titles), sc.Err()
}

// WriteIndex writes the index file's format for titles (full titles; the root and duplicates are left out). The
// gzip header has no time, so the same titles are the same bytes.
func WriteIndex(w io.Writer, titles []string) error {
	list := []string{}
	for _, t := range NewIndex(titles).titles {
		if t != Root {
			list = append(list, strings.TrimPrefix(t, Root+"/"))
		}
	}
	zw, err := gzip.NewWriterLevel(w, gzip.BestCompression)
	if err != nil {
		return err
	}
	if _, err := io.WriteString(zw, strings.Join(list, "\n")+"\n"); err != nil {
		return err
	}
	return zw.Close()
}

var (
	defaultOnce  sync.Once
	defaultIndex *Index
)

// Default is the embedded index.
func Default() *Index {
	defaultOnce.Do(func() {
		idx, err := ReadIndex(bytes.NewReader(embedded))
		if err != nil { // the file is ours and a test reads it; an unreadable one is an empty index
			idx = NewIndex(nil)
		}
		defaultIndex = idx
	})
	return defaultIndex
}

// Lookup is the titles of the pages for the position with this key (pgn.Key), shortest first, in the embedded
// index. nil when the book has none.
func Lookup(key string) []string { return Default().Lookup(key) }

// Titles is every title in the index, root first (a copy).
func (x *Index) Titles() []string { return append([]string(nil), x.titles...) }

// Len is the number of pages.
func (x *Index) Len() int { return len(x.titles) }

// Keys is the number of positions the pages are for.
func (x *Index) Keys() int { x.build(); return len(x.byKey) }

// Has is whether title is a page in the index.
func (x *Index) Has(title string) bool {
	i := sort.Search(len(x.titles), func(i int) bool { return !less(x.titles[i], title) })
	return i < len(x.titles) && x.titles[i] == title
}

// Lookup is the titles of the pages for the position with key, shortest first.
func (x *Index) Lookup(key string) []string {
	x.build()
	return append([]string(nil), x.byKey[key]...)
}

// Under is the pages whose titles extend title by at most depth more moves, fewest moves first, then in the wiki's
// order. title itself isn't in it.
func (x *Index) Under(title string, depth int) []string {
	var out []string
	base := strings.Count(title, "/")
	prefix := title + "/"
	for _, t := range x.titles {
		if n := strings.Count(t, "/") - base; n > depth {
			break // sorted by length
		} else if n > 0 && strings.HasPrefix(t, prefix) {
			out = append(out, t)
		}
	}
	return out
}

// build replays every title once. Prefixes are shared: a title's position is its parent's plus one move.
func (x *Index) build() {
	x.once.Do(func() {
		x.byKey = map[string][]string{}
		start, err := pgn.Position("")
		if err != nil {
			return
		}
		known := map[string]*chess.Position{Root: start}
		for _, t := range x.titles { // shortest first, so a parent is already known when it exists
			pos := x.position(t, known)
			if pos == nil {
				continue
			}
			known[t] = pos
			k := pgn.Key(pos)
			x.byKey[k] = append(x.byKey[k], t)
		}
	})
}

// position is the position title reaches, from its parent's when that is known, else by replaying all of it. nil
// when it doesn't replay.
func (x *Index) position(t string, known map[string]*chess.Position) *chess.Position {
	if t == Root {
		return known[Root]
	}
	i := strings.LastIndexByte(t, '/')
	if parent := known[t[:i]]; parent != nil {
		sans, err := Moves(t)
		if err != nil {
			return nil
		}
		m, err := pgn.DecodeSAN(parent, sans[len(sans)-1])
		if err != nil {
			return nil
		}
		return parent.Update(m)
	}
	pos, _, err := Replay(t)
	if err != nil {
		return nil
	}
	return pos
}
