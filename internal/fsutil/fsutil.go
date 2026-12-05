// Package fsutil holds the file helpers shared by the store and the engine:
// atomic writes and setting a broken file aside. It uses only the standard
// library, so either package can import it.
package fsutil

import (
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// WriteAtomic writes data to path so that a crash leaves either the old file
// or the new one, never half of each: a temporary file in the same folder,
// fsync, rename over the old file, then fsync the folder. It keeps an existing
// file's mode (0644 for a new one), and fsyncs a newly made folder's parent so
// the folder itself survives a crash.
func WriteAtomic(path string, data []byte) error {
	mode := os.FileMode(0o644)
	if st, err := os.Stat(path); err == nil {
		mode = st.Mode().Perm()
	}
	return writeAtomic(path, data, mode)
}

// WriteAtomicPerm is WriteAtomic with an exact mode: it always sets perm, whatever the old file's mode was. The
// token file (auth.json) is written with 0600, so only its owner can read it.
func WriteAtomicPerm(path string, data []byte, perm os.FileMode) error {
	return writeAtomic(path, data, perm)
}

func writeAtomic(path string, data []byte, mode os.FileMode) error {
	dir := filepath.Dir(path)
	_, err := os.Stat(dir)
	created := os.IsNotExist(err)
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
	if err := f.Chmod(mode); err != nil {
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
	SyncDir(dir)
	if created {
		SyncDir(filepath.Dir(dir)) // the new folder's own entry
	}
	return nil
}

// SyncDir makes a rename durable. Windows can't open a folder for syncing,
// and doesn't need to, so errors are ignored.
func SyncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		d.Sync()
		d.Close()
	}
}

// SetAside renames a file that can't be read to <name>.broken-<local time>,
// adding -2, -3 … when that name is taken. It returns the new path.
func SetAside(path string) (string, error) {
	stamp := time.Now().Format("20060102-150405")
	aside := fmt.Sprintf("%s.broken-%s", path, stamp)
	for n := 2; ; n++ {
		if _, err := os.Stat(aside); err != nil {
			break
		}
		aside = fmt.Sprintf("%s.broken-%s-%d", path, stamp, n)
	}
	if err := os.Rename(path, aside); err != nil {
		return "", err
	}
	return aside, nil
}
