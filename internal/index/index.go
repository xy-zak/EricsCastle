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
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

const (
	cacheName    = "index"
	cacheVersion = 1 // bump when Row or its meaning changes, to rebuild old caches
)

// entry is a game's row plus what's needed to tell whether its file changed.
type entry struct {
	Row    Row    `json:"row"`
	Time   string `json:"time,omitempty"` // UTCTime, to order games on the same day
	Size   int64  `json:"size"`
	MTime  int64  `json:"mtime"`            // nanoseconds
	Broken bool   `json:"broken,omitempty"` // the file can't be read as PGN: not listed
	text   string // lowercase search text (not cached)
}

func (e *entry) fresh(f store.GameFile) bool {
	return e.Size == f.Size && e.MTime == f.ModTime.UnixNano()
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
		x.mu.Lock()
		for _, e := range c.Entries {
			if e != nil && store.ValidID(e.Row.ID) {
				e.text = searchText(e.Row)
				x.entries[e.Row.ID] = e
			}
		}
		x.mu.Unlock()
	} else {
		x.mu.Lock()
		x.gen++ // write a fresh cache after the scan
		x.mu.Unlock()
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
	onDisk := make(map[string]bool, len(files))
	var stale []store.GameFile
	x.mu.RLock()
	for _, f := range files {
		onDisk[f.ID] = true
		if e, ok := x.entries[f.ID]; !ok || !e.fresh(f) {
			stale = append(stale, f)
		}
	}
	var gone []string
	for id := range x.entries {
		if !onDisk[id] {
			gone = append(gone, id)
		}
	}
	x.mu.RUnlock()

	read := x.readAll(stale)
	if len(stale) == 0 && len(gone) == 0 {
		return false, nil
	}
	x.mu.Lock()
	for _, e := range read {
		if e != nil {
			x.entries[e.Row.ID] = e
		}
	}
	for _, id := range gone {
		delete(x.entries, id)
	}
	x.gen++
	x.mu.Unlock()
	return true, nil
}

// readAll reads files on a few goroutines (a first start may have thousands
// to read). A file that vanished in the meantime gives nil.
func (x *Index) readAll(files []store.GameFile) []*entry {
	out := make([]*entry, len(files))
	var next atomic.Int64
	var wg sync.WaitGroup
	for range min(runtime.NumCPU(), 4) {
		wg.Go(func() {
			for i := int(next.Add(1)) - 1; i < len(files); i = int(next.Add(1)) - 1 {
				out[i], _ = x.read(files[i])
			}
		})
	}
	wg.Wait()
	return out
}

// read parses one game file into an entry. A file that isn't PGN gives a
// Broken entry, so it isn't read again until it changes.
func (x *Index) read(f store.GameFile) (*entry, error) {
	b, err := x.st.ReadGame(f.ID)
	if err != nil {
		return nil, err // gone since the listing
	}
	e := &entry{Size: f.Size, MTime: f.ModTime.UnixNano()}
	games, _ := pgn.ParseHeaders(string(b))
	if len(games) == 0 {
		e.Broken, e.Row = true, Row{ID: f.ID}
		return e, nil
	}
	e.Row = BuildRow(f.ID, games[0]) // a hand-made file with several games shows its first
	e.Time = games[0].Tags.Get("UTCTime")
	e.text = searchText(e.Row)
	return e, nil
}

// Refresh re-reads game id now, after the server has written it.
func (x *Index) Refresh(id string) error {
	x.scanMu.Lock()
	defer x.scanMu.Unlock()
	f, err := x.st.StatGame(id)
	if err != nil {
		return err
	}
	e, err := x.read(f)
	if err != nil {
		return err
	}
	x.mu.Lock()
	x.entries[id] = e
	x.gen++
	x.mu.Unlock()
	return nil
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
	return e.Row, true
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
	x.mu.RLock()
	gen := x.gen
	if gen == x.saved {
		x.mu.RUnlock()
		return nil
	}
	c := cacheFile{Version: cacheVersion, Entries: make([]*entry, 0, len(x.entries))}
	for _, e := range x.entries {
		cp := *e
		c.Entries = append(c.Entries, &cp)
	}
	x.mu.RUnlock()
	sort.Slice(c.Entries, func(i, j int) bool { return c.Entries[i].Row.ID < c.Entries[j].Row.ID })
	if err := x.st.WriteCache(cacheName, c); err != nil {
		return err
	}
	x.mu.Lock()
	x.saved = max(x.saved, gen)
	x.mu.Unlock()
	return nil
}

// Run polls games/ every interval for changes made by hand and saves the
// cache soon after any change, until ctx ends; then it saves one last time.
// Errors are passed to logf, which may be nil.
func (x *Index) Run(ctx context.Context, interval time.Duration, logf func(format string, a ...any)) {
	if logf == nil {
		logf = func(string, ...any) {}
	}
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			if err := x.Save(); err != nil {
				logf("saving the library index: %v", err)
			}
			return
		case <-t.C:
			if _, err := x.Scan(); err != nil {
				logf("scanning the games folder: %v", err)
			}
			if err := x.Save(); err != nil {
				logf("saving the library index: %v", err)
			}
		}
	}
}

// searchText is what q matches: players, opening, ECO, event and site.
func searchText(r Row) string {
	return strings.ToLower(strings.Join([]string{r.White, r.Black, r.Opening, r.ECO, r.Event, r.Site}, "\x00"))
}
