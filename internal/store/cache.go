package store

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"ericscastle/internal/fsutil"
)

// The cache folder holds files the app can always rebuild (cache/<name>.json),
// such as the library index. Losing one costs time, never data.
const cacheDir = "cache"

func (s *Store) cachePath(name string) string {
	return filepath.Join(s.root, cacheDir, name+".json")
}

// ReadCache reads cache/<name>.json into v. A missing file is (false, nil);
// a broken one is set aside and also gives (false, nil).
func (s *Store) ReadCache(name string, v any) (bool, error) {
	return readJSON(s.cachePath(name), v)
}

// WriteCache saves v as cache/<name>.json, atomically and without
// indentation (these files can be large and nobody needs to read them).
func (s *Store) WriteCache(name string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return fsutil.WriteAtomic(s.cachePath(name), b)
}

// PruneExplorerCache removes the explorer's cached answers
// (cache/explorer/*.json) older than maxAge, and returns how many it removed.
// It runs once when the server starts: an old answer is a miss anyway, and the
// folder would otherwise grow for ever. A masters game's PGN (pgn-<id>.json) is
// kept: a past game never changes, so it never goes stale.
func (s *Store) PruneExplorerCache(maxAge time.Duration) (int, error) {
	dir := filepath.Join(s.root, cacheDir, "explorer")
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	cutoff := time.Now().Add(-maxAge)
	removed := 0
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") || strings.HasPrefix(e.Name(), "pgn-") {
			continue
		}
		info, err := e.Info()
		if err != nil || !info.ModTime().Before(cutoff) {
			continue
		}
		if err := os.Remove(filepath.Join(dir, e.Name())); err == nil {
			removed++
		}
	}
	if removed > 0 {
		fsutil.SyncDir(dir)
	}
	return removed, nil
}
