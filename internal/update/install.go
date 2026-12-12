package update

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"hash"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"ericscastle/internal/useragent"
)

// swapped is what an install changed: the running program's file now holds the new version and its old self is at old.
type swapped struct{ exe, old string }

// tempPrefix starts the name of a download in progress, next to the program (so the rename that puts it in place stays on one disk).
const tempPrefix = ".ericscastle-update-"

// Install downloads the update, checks it, and puts it in place of the running program: the steps of docs/UPDATES.md.
// It returns when the file is in place (State.Stage is StageRestart: the caller then closes the app and calls
// Restart) or with why it wasn't (also State.Failed); nothing but the download's temporary file is touched until
// the checks have passed, and that is removed on any failure. ready, when given, is asked just before the swap: an
// error from it (a Lichess game began meanwhile) stops the install.
func (u *Updater) Install(ctx context.Context, ready func() error) (err error) {
	u.mu.Lock()
	if err := u.canInstall(); err != nil {
		u.mu.Unlock()
		return err
	}
	rel := u.rel
	u.st.Stage, u.st.Done, u.st.Total, u.st.Failed = StageDownload, 0, 0, nil
	u.mu.Unlock()
	u.changed()
	defer func() {
		if err != nil {
			u.mu.Lock()
			u.st.Stage, u.st.Failed = "", err
			u.mu.Unlock()
			u.changed()
		}
	}()

	exe, err := u.exePath()
	if err != nil {
		return err
	}
	if !u.writable() {
		u.mu.Lock()
		u.st.CanWrite = false
		u.mu.Unlock()
		return errCantWrite.With()
	}

	// the two small files first: a signature that isn't the release key's ends it before the program is downloaded
	var sums, sig bytes.Buffer
	if err := u.get(ctx, rel.sums.URL, &sums, nil, maxSmall, false); err != nil {
		return err
	}
	if err := u.get(ctx, rel.sig.URL, &sig, nil, maxSmall, false); err != nil {
		return err
	}
	u.stage(StageVerify, 0, 0)
	if err := verifySig(u.key, sums.Bytes(), sig.Bytes()); err != nil {
		return err
	}
	want, ok := sumFor(sums.Bytes(), rel.file.Name)
	if !ok {
		return errNotListed.With()
	}

	f, err := os.CreateTemp(filepath.Dir(exe), tempPrefix+"*")
	if err != nil {
		return errDiskFull.With()
	}
	tmp := f.Name()
	defer func() {
		if err != nil {
			os.Remove(tmp)
		}
	}()
	h := sha256.New()
	u.stage(StageDownload, 0, 0)
	err = u.get(ctx, rel.file.URL, f, h, maxProgram, true)
	if cerr := f.Close(); err == nil && cerr != nil {
		err = errDiskFull.With()
	}
	if err != nil {
		return err
	}

	u.stage(StageVerify, 0, 0)
	if !bytes.Equal(h.Sum(nil), want) {
		return errChecksum.With()
	}
	if ready != nil {
		if err := ready(); err != nil {
			return err
		}
	}
	u.stage(StageInstall, 0, 0)
	old, err := swap(exe, tmp)
	if err != nil {
		return err
	}
	u.mu.Lock()
	u.swapped = &swapped{exe, old}
	u.st.Stage = StageRestart
	u.mu.Unlock()
	u.changed()
	return nil
}

// CanInstall is nil when Install would start now, else the sentence for why it wouldn't: no release version to update,
// a packaged program, no update found, or an install (or a check) already under way.
func (u *Updater) CanInstall() error {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.canInstall()
}

func (u *Updater) canInstall() error {
	switch {
	case !u.st.Release:
		return errDevBuild.With()
	case u.st.Packaged:
		return errPackaged.With()
	case u.st.Stage != "" || u.inflight != nil:
		return errBusy.With()
	case !u.st.Available || u.rel == nil:
		return errNoUpdate.With()
	}
	return nil
}

func (u *Updater) stage(stage string, done, total int64) {
	u.mu.Lock()
	u.st.Stage, u.st.Done, u.st.Total = stage, done, total
	u.mu.Unlock()
	u.changed()
}

// progress records the download's progress, telling OnChange at most every progressEvery unless force.
func (u *Updater) progress(done, total int64, force bool) {
	u.mu.Lock()
	u.st.Done, u.st.Total = done, total
	notify := force || time.Since(u.lastNote) >= progressEvery
	if notify {
		u.lastNote = time.Now()
	}
	u.mu.Unlock()
	if notify {
		u.changed()
	}
}

// get fetches url into w (and h, if given), at most limit bytes. A read that waits longer than stallTimeout fails.
// With report it tells the progress (the download of the program; the small files go by unannounced).
func (u *Updater) get(ctx context.Context, url string, w io.Writer, h hash.Hash, limit int64, report bool) error {
	dctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	req, err := http.NewRequestWithContext(dctx, http.MethodGet, url, nil)
	if err != nil {
		return errBadURL.With()
	}
	req.Header.Set("User-Agent", useragent.String(u.opts.Version, ""))
	stall := time.AfterFunc(stallTimeout, func() { cancel(errStalledCause) })
	defer stall.Stop()
	fail := func(error) error {
		switch {
		case ctx.Err() != nil:
			return ctx.Err()
		case errors.Is(context.Cause(dctx), errStalledCause):
			return errStalled.With()
		}
		return errDownload.With()
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return fail(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return errHTTPStatus.With("status", resp.Status)
	}
	total := resp.ContentLength
	if total > limit {
		return errTooLarge.With()
	}
	if report {
		u.progress(0, max(total, 0), true)
	}
	buf := make([]byte, 64<<10)
	var done int64
	for {
		n, err := resp.Body.Read(buf)
		if n > 0 {
			stall.Reset(stallTimeout)
			if done += int64(n); done > limit {
				return errTooLarge.With()
			}
			if _, werr := w.Write(buf[:n]); werr != nil {
				return errDiskFull.With()
			}
			if h != nil {
				h.Write(buf[:n])
			}
			if report {
				u.progress(done, max(total, done), false)
			}
		}
		if err == io.EOF {
			if report {
				u.progress(done, done, true)
			}
			return nil
		}
		if err != nil {
			return fail(err)
		}
	}
}

var errStalledCause = errors.New("update: the download stalled")

// swap puts the file at newPath in place of exe, which may be running: exe is renamed to its .old name (a running
// program's file can be renamed on every system, not overwritten on Windows, and overwriting it in place would get it
// killed by the Mac), then newPath is renamed to exe. If the second rename fails the first is undone. It returns
// the .old file's path.
func swap(exe, newPath string) (old string, err error) {
	if runtime.GOOS != "windows" {
		if err := os.Chmod(newPath, 0o755); err != nil {
			return "", errSwap.With()
		}
	}
	old = OldName(exe)
	os.Remove(old) // the leftover of an earlier update
	if err := renameRetry(exe, old); err != nil {
		return "", errSwap.With()
	}
	if err := renameRetry(newPath, exe); err != nil {
		if renameRetry(old, exe) != nil {
			return "", errSwapStuck.With("path", old)
		}
		return "", errSwap.With()
	}
	return old, nil
}

// OldName is where the running program's file goes when it is replaced: its name plus ".old" ("name.old.exe" on Windows,
// which starts programs by that extension).
func OldName(exe string) string {
	if strings.EqualFold(filepath.Ext(exe), ".exe") {
		return strings.TrimSuffix(exe, filepath.Ext(exe)) + ".old.exe"
	}
	return exe + ".old"
}

// renameAttempts is how often a rename is tried: on Windows an antivirus may hold a new file for a moment.
var renameAttempts = map[bool]int{true: 10, false: 1}[runtime.GOOS == "windows"]

// rename is os.Rename; a variable so a test can make one fail.
var rename = os.Rename

func renameRetry(from, to string) (err error) {
	for i := 0; i < renameAttempts; i++ {
		if i > 0 {
			time.Sleep(200 * time.Millisecond)
		}
		if err = rename(from, to); err == nil {
			return nil
		}
	}
	return err
}

// CleanLeftovers removes what an update that didn't finish left next to the program: a half-downloaded file. Called
// at every start.
func (u *Updater) CleanLeftovers() {
	exe, err := u.exePath()
	if err != nil {
		return
	}
	if names, _ := filepath.Glob(filepath.Join(filepath.Dir(exe), tempPrefix+"*")); len(names) > 0 {
		for _, n := range names {
			os.Remove(n)
		}
	}
}

// RemoveOld removes the .old file beside the program: at a normal start (the leftover of an update that never
// finished) and once the updated program is serving (the old version it replaced). On Windows the old program may take
// a moment to let go of its file, so it tries for a few seconds.
func (u *Updater) RemoveOld() {
	exe, err := u.exePath()
	if err != nil {
		return
	}
	old := OldName(exe)
	for i := 0; i < renameAttempts*3; i++ {
		if i > 0 {
			time.Sleep(500 * time.Millisecond)
		}
		if err := os.Remove(old); err == nil || os.IsNotExist(err) {
			return
		}
	}
}
