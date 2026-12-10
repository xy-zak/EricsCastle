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

// PruneCache removes the files in cache/<dir> (name.json) that were written
// more than maxAge ago, and returns how many it removed. A name that starts
// with one of keep is left alone. The caches of the public sites (explorer,
// tablebase, Wikibooks) run it once when the server starts: an old file is a
// miss anyway (or, for the tablebase, a position nobody asks about), and the
// folder would otherwise grow for ever. The age is the file's last write, not
// its last read.
func (s *Store) PruneCache(dir string, maxAge time.Duration, keep ...string) (int, error) {
	path := filepath.Join(s.root, cacheDir, dir)
	entries, err := os.ReadDir(path)
	if errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	cutoff := time.Now().Add(-maxAge)
	removed := 0
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") || hasPrefix(e.Name(), keep) {
			continue
		}
		info, err := e.Info()
		if err != nil || !info.ModTime().Before(cutoff) {
			continue
		}
		if err := os.Remove(filepath.Join(path, e.Name())); err == nil {
			removed++
		}
	}
	if removed > 0 {
		fsutil.SyncDir(path)
	}
	return removed, nil
}

func hasPrefix(name string, prefixes []string) bool {
	for _, p := range prefixes {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}
