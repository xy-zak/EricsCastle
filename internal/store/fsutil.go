package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"time"
)

// writeAtomic writes data to path so that a crash leaves either the old file
// or the new one, never half of each: a temporary file in the same folder,
// fsync, rename over the old file, then fsync the folder.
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

// syncDir makes a rename durable. Windows can't open a folder for syncing,
// and doesn't need to, so errors are ignored.
func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		d.Sync()
		d.Close()
	}
}

func writeJSON(path string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(path, append(b, '\n'))
}

// readJSON reads path into v (a pointer; fields the file doesn't name keep
// their values). A missing file is (false, nil). A file that isn't valid
// JSON, or doesn't fit v, is renamed to <name>.broken-<time> so nothing is
// lost, and v is left as it was, so the caller carries on with its defaults;
// that also returns (false, nil).
func readJSON(path string, v any) (bool, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	// decode into a copy: Unmarshal fills fields before it meets a bad one
	tmp := reflect.New(reflect.TypeOf(v).Elem())
	tmp.Elem().Set(reflect.ValueOf(v).Elem())
	if err := json.Unmarshal(b, tmp.Interface()); err == nil {
		reflect.ValueOf(v).Elem().Set(tmp.Elem())
	} else {
		aside := fmt.Sprintf("%s.broken-%s", path, time.Now().Format("20060102-150405"))
		if rerr := os.Rename(path, aside); rerr != nil {
			return false, fmt.Errorf("%s is broken (%v) and couldn't be set aside: %w", filepath.Base(path), err, rerr)
		}
		return false, nil
	}
	return true, nil
}
