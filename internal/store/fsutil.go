package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"

	"ericscastle/internal/fsutil"
)

func writeJSON(path string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return fsutil.WriteAtomic(path, append(b, '\n'))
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
		if _, rerr := fsutil.SetAside(path); rerr != nil {
			return false, fmt.Errorf("%s is broken (%v) and couldn't be set aside: %w", filepath.Base(path), err, rerr)
		}
		return false, nil
	}
	return true, nil
}
