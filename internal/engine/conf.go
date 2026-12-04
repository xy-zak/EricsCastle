package engine

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// confFile is the engine in use, in the engine/ folder:
//
//	{"name": "Stockfish 19", "path": "stockfish-19/stockfish-linux-arm64-universal", "custom": false,
//	 "asset": "stockfish-linux-arm64-universal.tar.gz", "sha256": "<hex>"}
//
// path is relative to engine/ for the download and absolute for a custom engine.
const confFile = "engine.json"

// installDir is where the download's executable and Copying.txt go: stockfish-19/.
var installDir = "stockfish-" + strings.TrimPrefix(Release, "sf_")

type conf struct {
	Name   string `json:"name"`
	Path   string `json:"path"`
	Custom bool   `json:"custom"`
	Asset  string `json:"asset,omitempty"`
	SHA256 string `json:"sha256,omitempty"`
}

// abs is the executable's absolute path.
func (c *conf) abs(dir string) string {
	if filepath.IsAbs(c.Path) {
		return c.Path
	}
	return filepath.Join(dir, filepath.FromSlash(c.Path))
}

// readConf reads engine.json. No file is (nil, nil). A file that won't parse or has no path is set aside as
// engine.json.broken-<time> and is also (nil, nil), so the engine is simply missing.
func readConf(dir string) (*conf, error) {
	path := filepath.Join(dir, confFile)
	b, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var c conf
	if err := json.Unmarshal(b, &c); err != nil || c.Path == "" {
		aside := fmt.Sprintf("%s.broken-%s", path, time.Now().Format("20060102-150405"))
		if err := os.Rename(path, aside); err != nil {
			return nil, fmt.Errorf("%s is broken and couldn't be set aside: %w", confFile, err)
		}
		return nil, nil
	}
	return &c, nil
}

func writeConf(dir string, c *conf) error {
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(filepath.Join(dir, confFile), append(b, '\n'))
}

// writeAtomic writes a temporary file beside path, syncs it and renames it over path, so a reader sees the old
// file or the new one, never half of one.
func writeAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, "."+filepath.Base(path)+".*.tmp")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp) // no-op once renamed
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		return err
	}
	syncDir(dir)
	return nil
}

// syncDir makes a rename durable. Windows can't open a folder for syncing, and doesn't need to.
func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		d.Sync()
		d.Close()
	}
}

// findDownloaded is the executable in stockfish-19/, if one was installed: the file there that isn't
// Copying.txt.
func findDownloaded(dir string) (string, bool) {
	entries, err := os.ReadDir(filepath.Join(dir, installDir))
	if err != nil {
		return "", false
	}
	for _, e := range entries {
		if e.Type().IsRegular() && strings.HasPrefix(strings.ToLower(e.Name()), "stockfish") {
			return installDir + "/" + e.Name(), true
		}
	}
	return "", false
}

// cleanTemp removes what an interrupted install left in engine/. An .old-* with no stockfish-19/ is the only good
// engine (the app died mid-swap), so it is put back rather than deleted.
func cleanTemp(dir string) {
	final := filepath.Join(dir, installDir)
	if _, err := os.Stat(final); errors.Is(err, fs.ErrNotExist) {
		if olds, _ := filepath.Glob(filepath.Join(dir, ".old-*")); len(olds) > 0 {
			newest, newestTime := olds[0], time.Time{}
			for _, old := range olds {
				if fi, err := os.Stat(old); err == nil && fi.ModTime().After(newestTime) {
					newest, newestTime = old, fi.ModTime()
				}
			}
			os.Rename(newest, final)
		}
	}
	for _, pat := range []string{".download-*", ".install-*", ".old-*"} {
		if pat == ".old-*" {
			if _, err := os.Stat(final); err != nil {
				continue // an .old-* is still the only engine
			}
		}
		matches, _ := filepath.Glob(filepath.Join(dir, pat))
		for _, m := range matches {
			os.RemoveAll(m)
		}
	}
}
