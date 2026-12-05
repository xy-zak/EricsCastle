package store

import (
	"encoding/json"
	"path/filepath"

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
