// Package index is the library's in-memory list of games: one Row per
// games/<id>.pgn, searched, filtered, sorted and counted for the library
// view without opening a file.
//
// At start it loads cache/index.json and re-reads only the games whose
// size or modification time changed, headers and moves only. A 2-second
// poll (Run) picks up files added, changed or removed by hand, and the
// server calls Refresh and Forget after its own changes so they show at
// once. All disk access goes through the store.
package index

import (
	"context"
	"math"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"ericscastle/internal/analysis"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

const (
	cacheName    = "index"
	cacheVersion = 7 // bump when Row or its meaning changes, to rebuild old caches
)

// entry is a game's row plus what's needed to tell whether its file (or its analysis file) changed.
type entry struct {
	Row    Row    `json:"row"`
	Time   string `json:"time,omitempty"` // UTCTime, to order games on the same day
	Size   int64  `json:"size"`
	MTime  int64  `json:"mtime"`            // nanoseconds
	Broken bool   `json:"broken,omitempty"` // the file can't be read as PGN: not listed
	// The analysis file as last read (both 0: none), and its phase accuracy (for the accuracy chart) when it
	// was fresh.
	ASize    int64                                  `json:"asize,omitempty"`
	AMTime   int64                                  `json:"amtime,omitempty"`
	PhaseAcc *analysis.Sides[analysis.PhaseNumbers] `json:"phaseAcc,omitempty"`
	Facts    *Facts                                 `json:"facts,omitempty"` // what Progress counts (facts.go)
	text     string                                 // lowercase search text (not cached)
}

func (e *entry) fresh(f store.GameFile, a *store.GameFile) bool {
	if a == nil {
		return e.Size == f.Size && e.MTime == f.ModTime.UnixNano() && e.ASize == 0 && e.AMTime == 0
	}
	return e.Size == f.Size && e.MTime == f.ModTime.UnixNano() && e.ASize == a.Size && e.AMTime == a.ModTime.UnixNano()
}

// valid reports whether e fits what the rest of the index indexes without a bounds check. Progress trusts the
// lengths of a cached entry's Facts, so a hand-edited (or older) cache with a short slice must not be loaded: the
// entry is dropped and read again from its game file.
func (e *entry) valid() bool {
	// Plies is non-negative, and Progress adds one to it: the largest int would wrap to a negative index.
	if e == nil || !store.ValidID(e.Row.ID) || e.Row.Plies < 0 || e.Row.Plies == math.MaxInt {
		return false
	}
	f := e.Facts
	if f == nil {
		return true
	}
	w, b := f.White, f.Black
	// the clock's stretches index both sides together, and duration sums them in step
	if !sameLen(w.Spent, b.Spent, Stretches) {
		return false
	}
	for _, s := range []*SideFacts{&w, &b} {
		if (s.Moves == nil) != (s.Errs == nil) || !optionalLen(s.Moves, MoveBins) || !optionalLen(s.Errs, MoveBins) {
			return false
		}
	}
	// the clock bins index both sides' slices, guarded by one side's
	nb := len(ClockBins) + 1
	if !sameLen(w.ClockMoves, b.ClockMoves, nb) || !sameLen(w.ClockErrs, b.ClockErrs, nb) ||
		(w.ClockMoves == nil) != (w.ClockErrs == nil) || (b.ClockMoves == nil) != (b.ClockErrs == nil) {
		return false
	}
	return true
}

// optionalLen reports whether xs is nil or has n entries.
func optionalLen[T any](xs []T, n int) bool { return xs == nil || len(xs) == n }

// sameLen reports whether a and b are both nil, or both have n entries.
func sameLen[T any](a, b []T, n int) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return len(a) == n && len(b) == n
}

type cacheFile struct {
	Version int      `json:"version"`
	Entries []*entry `json:"entries"`
}

// Index is the library index. Its methods are safe to call at once.
type Index struct {
	st *store.Store

	scanMu sync.Mutex // one Scan, Refresh or Forget at a time

	mu      sync.RWMutex // guards entries and the generations
	entries map[string]*entry
	gen     int // bumped on every change
	saved   int // the gen last written to the cache
	onAdd   func(ids []string)
	meta    meta
}

// meta is the library's metadata (library.json) that rows show: the favourites, and the accounts in Live sync.
type meta struct {
	favs     map[string]bool
	accounts map[string]bool // "lichess:z_sl", as Row.Account says it
}

// LoadMeta reads the favourites and the players in Live sync from library.json, for Row.Favourite and Row.Synced.
// Load calls it; the server calls it after changing either.
func (x *Index) LoadMeta() error {
	favs, err := x.st.Favourites()
	if err != nil {
		return err
	}
	players, err := x.st.Players()
	if err != nil {
		return err
	}
	accounts := make(map[string]bool, len(players))
	for _, p := range players {
		accounts[p.Site+":"+strings.ToLower(p.Name)] = true
	}
	x.mu.Lock()
	x.meta = meta{favs: favs, accounts: accounts}
	x.mu.Unlock()
	return nil
}

// with is r with Favourite and Synced set, from the metadata captured under the read lock.
func (m meta) with(r Row) Row {
	r.Favourite = m.favs[r.ID]
	r.Synced = r.Account != "" && m.accounts[r.Account]
	return r
}

// snapshot copies the entry pointers and the metadata under the read lock. Entries and metadata are never changed
// in place once published (a change replaces them), so the copy is safe to use after the lock is released.
func (x *Index) snapshot() ([]*entry, meta) {
	x.mu.RLock()
	defer x.mu.RUnlock()
	entries := make([]*entry, 0, len(x.entries))
	for _, e := range x.entries {
		entries = append(entries, e)
	}
	return entries, x.meta
}

// New makes an empty index of st's games; call Load to fill it.
func New(st *store.Store) *Index {
	return &Index{st: st, entries: map[string]*entry{}}
}

// Load reads cache/index.json, then brings it up to date with the games on
// disk. A missing, broken or old cache just means more files to read.
func (x *Index) Load() error {
	var c cacheFile
	if ok, err := x.st.ReadCache(cacheName, &c); err == nil && ok && c.Version == cacheVersion {
		func() {
			x.mu.Lock()
			defer x.mu.Unlock()
			for _, e := range c.Entries {
				// the cache is a file people can edit by hand: an entry that doesn't fit is dropped and read again
				if e.valid() {
					e.text = searchText(e.Row)
					x.entries[e.Row.ID] = e
				}
			}
		}()
	} else {
		x.mu.Lock()
		x.gen++ // write a fresh cache after the scan
		x.mu.Unlock()
	}
	if err := x.LoadMeta(); err != nil {
		return err
	}
	_, err := x.Scan()
	return err
}

// Scan compares the index with games/ and re-reads what changed. It
// reports whether anything did.
func (x *Index) Scan() (bool, error) {
	x.scanMu.Lock()
	defer x.scanMu.Unlock()
	files, err := x.st.ListGames()
	if err != nil {
		return false, err
	}
	analysed := map[string]store.GameFile{}
	if afiles, err := x.st.ListAnalyses(); err == nil {
		for _, a := range afiles {
			analysed[a.ID] = a
		}
	} else {
		// The folder couldn't be listed: keep the analyses the cache knows rather than take every one for gone and
		// re-read every analysed game on this and every following 2 s tick. A removed analysis is seen once listing works.
		func() {
			x.mu.RLock()
			defer x.mu.RUnlock()
			for id, e := range x.entries {
				if e.ASize != 0 || e.AMTime != 0 {
					analysed[id] = store.GameFile{ID: id, Size: e.ASize, ModTime: time.Unix(0, e.AMTime)}
				}
			}
		}()
	}
	onDisk := make(map[string]bool, len(files))
	var stale []gameFiles
	var added, gone []string
	func() {
		x.mu.RLock()
		defer x.mu.RUnlock()
		for _, f := range files {
			onDisk[f.ID] = true
			var af *store.GameFile
			if a, ok := analysed[f.ID]; ok {
				af = &a
			}
			e, ok := x.entries[f.ID]
			if !ok || !e.fresh(f, af) {
				stale = append(stale, gameFiles{f, af})
			}
			if !ok {
				added = append(added, f.ID)
			}
		}
		for id := range x.entries {
			if !onDisk[id] {
				gone = append(gone, id)
			}
		}
	}()

	read := x.readAll(stale)
	if len(stale) == 0 && len(gone) == 0 {
		return false, nil
	}
	x.mu.Lock()
	for _, e := range read {
		if e != nil {
			e.keepMarks(x.entries[e.Row.ID])
			x.entries[e.Row.ID] = e
		}
	}
	for _, id := range gone {
		delete(x.entries, id)
	}
	x.gen++
	onAdd := x.onAdd
	x.mu.Unlock()
	if onAdd != nil && len(added) > 0 {
		onAdd(added)
	}
	return true, nil
}

// gameFiles are a game's file and its analysis file (nil: none).
type gameFiles struct {
	game     store.GameFile
	analysis *store.GameFile
}

// OnAdded sets fn to be told the ids of games a Scan finds that weren't in the index (added by hand, or by
// another program); the server queues them for auto-analyse. Set it after Load.
func (x *Index) OnAdded(fn func(ids []string)) {
	x.mu.Lock()
	x.onAdd = fn
	x.mu.Unlock()
}

// readAll reads files on a few goroutines (a first start may have thousands
// to read). A file that vanished in the meantime gives nil.
func (x *Index) readAll(files []gameFiles) []*entry {
	out := make([]*entry, len(files))
	if len(files) == 0 {
		return out
	}
	var next atomic.Int64
	var wg sync.WaitGroup
	for range min(runtime.NumCPU(), 4) {
		wg.Go(func() {
			for i := int(next.Add(1)) - 1; i < len(files); i = int(next.Add(1)) - 1 {
				out[i], _ = x.read(files[i].game, files[i].analysis)
			}
		})
	}
	wg.Wait()
	return out
}

// read parses one game file into an entry, with its analysis file when it has one (af). A file that isn't PGN
// gives a Broken entry, so it isn't read again until it changes. The moves are replayed only for a game with an
// analysis, to tell whether the analysis is of the game as it is now (not stale).
func (x *Index) read(f store.GameFile, af *store.GameFile) (*entry, error) {
	b, err := x.st.ReadGame(f.ID)
	if err != nil {
		return nil, err // gone since the listing
	}
	e := &entry{Size: f.Size, MTime: f.ModTime.UnixNano()}
	if af != nil {
		e.ASize, e.AMTime = af.Size, af.ModTime.UnixNano()
	}
	games, _ := pgn.ParseHeaders(string(b))
	if len(games) == 0 {
		e.Broken, e.Row = true, Row{ID: f.ID}
		return e, nil
	}
	// the game is replayed in full only when that's needed: to tell whether its analysis is fresh, or for the phases
	// of a game Lichess analysed (its evals, for Progress)
	var full *pgn.Game
	replay := func() *pgn.Game {
		if full == nil {
			if all, _ := pgn.Parse(string(b)); len(all) > 0 {
				full = all[0]
			}
		}
		return full
	}
	return x.entryOf(f, af, games[0], replay), nil
}

// entryOf builds f's entry from its game as h (ParseHeaders: the row and the facts) and replay, which gives the
// same game replayed in full (pgn.Parse) when that's needed.
func (x *Index) entryOf(f store.GameFile, af *store.GameFile, h *pgn.Game, replay func() *pgn.Game) *entry {
	e := &entry{Size: f.Size, MTime: f.ModTime.UnixNano()}
	if af != nil {
		e.ASize, e.AMTime = af.Size, af.ModTime.UnixNano()
	}
	e.Row = BuildRow(f.ID, h) // a hand-made file with several games shows its first
	e.Time = h.Tags.Get("UTCTime")
	e.text = searchText(e.Row)
	var full *pgn.Game
	replayFull := func() *pgn.Game {
		if full == nil {
			full = replay()
		}
		return full
	}
	var fresh *analysis.Analysis
	if af != nil {
		if a, err := x.st.ReadAnalysis(f.ID); err == nil {
			// one ply per mainline move: a truncated or edited file is untrusted input, not an analysis
			if g := replayFull(); g != nil && a.Fresh(analysis.FromPGN(g)) && len(a.Plies) == len(g.Plies) {
				e.Row.WithAnalysis(a)
				pa := a.PhaseAccuracy
				e.PhaseAcc = &pa
				fresh = a
			}
		}
	}
	if fresh == nil && HasEvals(h) && Analysable(e.Row.Variant) {
		replayFull()
	}
	e.Facts = buildFacts(h, full, fresh)
	return e
}

// RefreshGame re-reads game id's file info and rebuilds its entry from g, the game the caller has just parsed and
// written, without reading the file again. Refresh stays for a game whose file changed on disk.
func (x *Index) RefreshGame(id string, g *pgn.Game) error {
	x.scanMu.Lock()
	defer x.scanMu.Unlock()
	f, err := x.st.StatGame(id)
	if err != nil {
		return err
	}
	var af *store.GameFile
	if a, err := x.st.StatAnalysis(id); err == nil {
		af = &a
	}
	// h is the game as ParseHeaders reads it (as-written SAN, clocks and evals), so the row and facts are exactly
	// what Refresh would build; g is only the full replay the facts need.
	h := g
	if games, _ := pgn.ParseHeaders(g.Raw); len(games) > 0 {
		h = games[0]
	}
	e := x.entryOf(f, af, h, func() *pgn.Game { return g })
	x.mu.Lock()
	e.keepMarks(x.entries[id])
	x.entries[id] = e
	x.gen++
	x.mu.Unlock()
	return nil
}

// Refresh re-reads game id (and its analysis) now, after the server has written either.
func (x *Index) Refresh(id string) error {
	x.scanMu.Lock()
	defer x.scanMu.Unlock()
	f, err := x.st.StatGame(id)
	if err != nil {
		return err
	}
	var af *store.GameFile
	if a, err := x.st.StatAnalysis(id); err == nil {
		af = &a
	}
	e, err := x.read(f, af)
	if err != nil {
		return err
	}
	x.mu.Lock()
	e.keepMarks(x.entries[id])
	x.entries[id] = e
	x.gen++
	x.mu.Unlock()
	return nil
}

// keepMarks carries what was learnt about the game's file over from its old entry (nil: none) while the file is the
// same: that it can't be analysed.
func (e *entry) keepMarks(old *entry) {
	if old != nil && old.Row.Unanalysable && old.Size == e.Size && old.MTime == e.MTime {
		e.Row.Unanalysable = true
	}
}

// MarkUnanalysable records that game id can't be analysed while its file is f (as StatGame gave it before the file
// was read): the full PGN reader refuses its moves, or its start. The mark is kept in the cache, and goes when the
// file changes (an entry for another size or time is left alone, and the next Scan reads the file again).
func (x *Index) MarkUnanalysable(id string, f store.GameFile) {
	x.mu.Lock()
	defer x.mu.Unlock()
	e, ok := x.entries[id]
	if !ok || e.Broken || e.Row.Unanalysable || e.Size != f.Size || e.MTime != f.ModTime.UnixNano() {
		return
	}
	cp := *e
	cp.Row.Unanalysable = true
	x.entries[id] = &cp
	x.gen++
}

// Forget drops game id now, after the server has deleted it.
func (x *Index) Forget(id string) {
	x.scanMu.Lock()
	defer x.scanMu.Unlock()
	x.mu.Lock()
	if _, ok := x.entries[id]; ok {
		delete(x.entries, id)
		x.gen++
	}
	x.mu.Unlock()
}

// Get returns game id's row.
func (x *Index) Get(id string) (Row, bool) {
	x.mu.RLock()
	defer x.mu.RUnlock()
	e, ok := x.entries[id]
	if !ok || e.Broken {
		return Row{}, false
	}
	return x.meta.with(e.Row), true
}

// Len is the number of games listed.
func (x *Index) Len() int {
	x.mu.RLock()
	defer x.mu.RUnlock()
	n := 0
	for _, e := range x.entries {
		if !e.Broken {
			n++
		}
	}
	return n
}

// Save writes cache/index.json if anything changed since the last save.
func (x *Index) Save() error {
	var gen int
	var c cacheFile
	func() {
		x.mu.RLock()
		defer x.mu.RUnlock()
		gen = x.gen
		if gen == x.saved {
			return
		}
		c = cacheFile{Version: cacheVersion, Entries: make([]*entry, 0, len(x.entries))}
		for _, e := range x.entries {
			cp := *e
			c.Entries = append(c.Entries, &cp)
		}
	}()
	if c.Entries == nil {
		return nil
	}
	sort.Slice(c.Entries, func(i, j int) bool { return c.Entries[i].Row.ID < c.Entries[j].Row.ID })
	if err := x.st.WriteCache(cacheName, c); err != nil {
		return err
	}
	x.mu.Lock()
	x.saved = max(x.saved, gen)
	x.mu.Unlock()
	return nil
}

// saveQuiet is how long the index must go without a change before the watcher writes the cache: a sync or an import
// changes it every few seconds, and rewriting the whole cache on each 2 s tick would be wasteful. It is a var for the test.
var saveQuiet = 10 * time.Second

// Run polls games/ every interval for changes made by hand, and saves the cache once nothing has changed for
// saveQuiet, until ctx ends; then it saves one last time. Errors are passed to logf, which may be nil.
func (x *Index) Run(ctx context.Context, interval time.Duration, logf func(format string, a ...any)) {
	if logf == nil {
		logf = func(string, ...any) {}
	}
	t := time.NewTicker(interval)
	defer t.Stop()
	x.mu.RLock()
	gen, saved := x.gen, x.saved
	x.mu.RUnlock()
	var changed time.Time
	if gen != saved {
		changed = time.Now() // something is waiting to be written: save once it has been quiet
	}
	for {
		select {
		case <-ctx.Done():
			if err := x.Save(); err != nil {
				logf("saving the library index: %v", err)
			}
			return
		case now := <-t.C:
			if _, err := x.Scan(); err != nil {
				logf("scanning the games folder: %v", err)
			}
			x.mu.RLock()
			g := x.gen
			x.mu.RUnlock()
			if g != gen {
				gen, changed = g, now
			}
			if !changed.IsZero() && now.Sub(changed) >= saveQuiet {
				if err := x.Save(); err != nil {
					logf("saving the library index: %v", err)
				} else {
					changed = time.Time{}
				}
			}
		}
	}
}

// searchText is what q matches: players, opening, ECO, event and site.
func searchText(r Row) string {
	return strings.ToLower(strings.Join([]string{r.White, r.Black, r.Opening, r.ECO, r.Event, r.Site}, "\x00"))
}
