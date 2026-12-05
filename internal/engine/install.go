package engine

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"hash"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"ericscastle/internal/msg"
)

// Limits of the install; variables so tests can shorten them.
var (
	stallTimeout          = 60 * time.Second // a download that receives nothing for this long fails
	holdTimeout           = 30 * time.Second // how long an install waits for both engine processes to stop
	progressEvery         = 250 * time.Millisecond
	maxExecutable         = int64(1 << 30)
	maxCopying            = int64(4 << 20)
	errStalled      error = msg.New("server.engine.stalled", "The download stopped receiving data. Check your internet connection and try again.").With()
	errUnsafeName   error = msg.New("server.engine.unsafeName", "The download contains a file with an unsafe name, so it wasn't installed.").With()
	errNoExecutable error = msg.New("server.engine.noExecutable", "The download doesn't contain a Stockfish program.").With()
	errReinstalled  error = msg.New("server.engine.reinstalled", "The engine was replaced by the new download; ask it again.").With()
)

// maxDownload is the most the engine download may bring.
const maxDownload = int64(512 << 20)

// Why an install failed.
var (
	errMakeFolder   = msg.New("server.engine.makeFolder", "The engine folder couldn't be created in the data folder.")
	errSaveDownload = msg.New("server.engine.saveDownload", "The download couldn't be saved in the data folder.")
	errChecksum     = msg.New("server.engine.checksum", "The download was damaged (its checksum doesn't match), so it was deleted. Try again.")
	errUnpackHere   = msg.New("server.engine.unpackHere", "The engine couldn't be unpacked in the data folder.")
	errChmod        = msg.New("server.engine.chmod", "The engine couldn't be made executable.")
	errDidntStart   = msg.New("server.engine.didntStart", "The downloaded Stockfish didn't start. {why}")
	errReplaceOld   = msg.New("server.engine.replaceOld", "The old engine couldn't be replaced; close anything using it and try again.")
	errMoveInPlace  = msg.New("server.engine.moveInPlace", "The engine couldn't be moved into place in the data folder.")
	errBadURL       = msg.New("server.engine.badURL", "The download address isn't valid.")
	errDownload     = msg.New("server.engine.download", "Stockfish couldn't be downloaded. Check your internet connection and try again.")
	errHTTPStatus   = msg.New("server.engine.httpStatus", "The download failed: the server answered {status}.")
	errTooLarge     = msg.New("server.engine.tooLarge", "The download is much larger than expected, so it was stopped.")
	errDiskFull     = msg.New("server.engine.diskFull", "The download couldn't be saved in the data folder; is the disk full?")
	errDamaged      = msg.New("server.engine.damaged", "The download couldn't be unpacked; it may be damaged.")
	errHugeFile     = msg.New("server.engine.hugeFile", "The download contains a file that is far too large, so it wasn't installed.")
	errOpen         = msg.New("server.engine.open", "The download couldn't be opened.")
	errNotTarGz     = msg.New("server.engine.notTarGz", "The download isn't a valid .tar.gz archive.")
	errNotZip       = msg.New("server.engine.notZip", "The download isn't a valid .zip archive.")
)

// httpClient times out connecting and waiting for headers, but not the whole download, which can be slow.
var httpClient = &http.Client{Transport: &http.Transport{
	Proxy:                 http.ProxyFromEnvironment,
	DialContext:           (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
	TLSHandshakeTimeout:   30 * time.Second,
	ResponseHeaderTimeout: 30 * time.Second,
	ForceAttemptHTTP2:     true,
}}

func (m *Manager) downloadBase() string {
	if m.opts.DownloadBase != "" {
		return m.opts.DownloadBase
	}
	if b := os.Getenv("ERICSCASTLE_DOWNLOAD_BASE"); b != "" {
		return b
	}
	return DownloadBase
}

// setProgress records the install's stage, telling OnStatus at most every progressEvery unless force.
func (m *Manager) setProgress(stage string, done, total int64, force bool) {
	m.mu.Lock()
	m.progress = &Progress{Stage: stage, Done: done, Total: total}
	m.mu.Unlock()
	if force || time.Since(m.lastNotify) >= progressEvery {
		m.lastNotify = time.Now()
		m.notify()
	}
}

// install downloads a, verifies it, extracts the executable into stockfish-19/, checks that it speaks UCI and
// makes it the engine (unless a custom one is chosen). Errors are sentences.
func (m *Manager) install(ctx context.Context, a Asset) error {
	if err := os.MkdirAll(m.dir, 0o755); err != nil {
		return errMakeFolder.With()
	}
	f, err := os.CreateTemp(m.dir, ".download-*.part")
	if err != nil {
		return errSaveDownload.With()
	}
	archive := f.Name()
	defer os.Remove(archive)
	h := sha256.New()
	err = m.download(ctx, a, f, h)
	if cerr := f.Close(); err == nil && cerr != nil {
		err = errSaveDownload.With()
	}
	if err != nil {
		return err
	}

	m.setProgress("verify", 0, 0, true)
	if got := hex.EncodeToString(h.Sum(nil)); !strings.EqualFold(got, a.SHA256) {
		return errChecksum.With()
	}

	m.setProgress("extract", 0, 0, true)
	tmp, err := os.MkdirTemp(m.dir, ".install-*")
	if err != nil {
		return errUnpackHere.With()
	}
	defer os.RemoveAll(tmp)
	var exe string
	if strings.HasSuffix(strings.ToLower(a.Name), ".zip") {
		exe, err = extractZip(archive, tmp)
	} else {
		exe, err = extractTarGz(archive, tmp)
	}
	if err != nil {
		return err
	}
	exePath := filepath.Join(tmp, exe)
	if err := os.Chmod(exePath, 0o755); err != nil {
		return errChmod.With()
	}

	m.setProgress("check", 0, 0, true)
	name, err := checkEngine(ctx, exePath)
	if err != nil && runtime.GOOS == "darwin" && ctx.Err() == nil {
		// an unsigned download may need an ad-hoc signature before macOS runs it
		if exec.CommandContext(ctx, "codesign", "-s", "-", "--force", exePath).Run() == nil {
			name, err = checkEngine(ctx, exePath)
		}
	}
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errDidntStart.With("why", err)
	}

	// Replace the old download. Its processes are stopped first: Windows can't replace a running program.
	release, ok := m.holdAll(holdTimeout, errReinstalled)
	defer release()
	if ctx.Err() != nil {
		return ctx.Err() // Close cancelled the install while it waited for the slots
	}
	if !ok {
		// A search wouldn't stop in time: keep the working engine and drop this download.
		return errReplaceOld.With()
	}
	m.mu.Lock()
	if m.closed {
		// decided under the lock Close sets closed with: either Close sees swapping and waits, or we don't swap
		m.mu.Unlock()
		return errClosed
	}
	m.swapping = true
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		m.swapping = false
		m.mu.Unlock()
	}()
	final := filepath.Join(m.dir, installDir)
	old := ""
	if _, err := os.Stat(final); err == nil {
		old = filepath.Join(m.dir, ".old-"+filepath.Base(tmp))
		if err := os.Rename(final, old); err != nil {
			return errReplaceOld.With()
		}
	}
	os.Chmod(tmp, 0o755) // MkdirTemp made it private
	if err := os.Rename(tmp, final); err != nil {
		if old != "" {
			os.Rename(old, final)
		}
		return errMoveInPlace.With()
	}
	if old != "" {
		os.RemoveAll(old)
	}
	c := &conf{Name: name, Path: installDir + "/" + exe, Asset: a.Name, SHA256: a.SHA256}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.conf != nil && m.conf.Custom {
		return nil // the user's own engine stays chosen; ResetCustom finds this one
	}
	if err := writeConf(m.dir, c); err != nil {
		return errSaveConf.With()
	}
	m.conf, m.broken = c, nil
	return nil
}

// download fetches a into f and h, reporting progress. A read that waits longer than stallTimeout fails.
func (m *Manager) download(ctx context.Context, a Asset, f io.Writer, h hash.Hash) error {
	url := strings.TrimRight(m.downloadBase(), "/") + "/" + a.Name
	dctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	req, err := http.NewRequestWithContext(dctx, http.MethodGet, url, nil)
	if err != nil {
		return errBadURL.With()
	}
	stall := time.AfterFunc(stallTimeout, func() { cancel(errStalled) })
	defer stall.Stop()
	fail := func(err error) error {
		switch {
		case ctx.Err() != nil:
			return ctx.Err()
		case errors.Is(context.Cause(dctx), errStalled):
			return errStalled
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
	if total <= 0 {
		total = a.Size
	}
	m.setProgress("download", 0, total, true)
	buf := make([]byte, 64<<10)
	var done int64
	for {
		n, err := resp.Body.Read(buf)
		if n > 0 {
			stall.Reset(stallTimeout)
			if done += int64(n); done > maxDownload {
				return errTooLarge.With()
			}
			if _, werr := f.Write(buf[:n]); werr != nil {
				return errDiskFull.With()
			}
			h.Write(buf[:n])
			m.setProgress("download", done, max(total, done), false)
		}
		if err == io.EOF {
			m.setProgress("download", done, done, true)
			return nil
		}
		if err != nil {
			return fail(err)
		}
	}
}

// checkEngine starts path and returns its id name, or a sentence about why it isn't a UCI engine.
func checkEngine(ctx context.Context, path string) (string, error) {
	p, err := startProc(ctx, path)
	if err != nil {
		return "", err
	}
	name := p.name
	p.quit()
	return name, nil
}

// safeName refuses absolute paths and any ".." (zip-slip), with / or \ as separators.
func safeName(name string) bool {
	n := strings.ReplaceAll(name, `\`, "/")
	if n == "" || strings.HasPrefix(n, "/") || filepath.IsAbs(name) || filepath.VolumeName(name) != "" || len(n) > 1 && n[1] == ':' {
		return false
	}
	for _, part := range strings.Split(n, "/") {
		if part == ".." {
			return false
		}
	}
	return true
}

// entryKind is what an archive entry is to the install: the executable ("stockfish/stockfish-*", not a
// document), the licence ("stockfish/Copying.txt"), or nothing.
func entryKind(name string) string {
	dir, base := path.Split(path.Clean(strings.ReplaceAll(name, `\`, "/")))
	if dir != "stockfish/" {
		return ""
	}
	if strings.EqualFold(base, "Copying.txt") {
		return "licence"
	}
	switch strings.ToLower(path.Ext(base)) {
	case ".txt", ".md", ".cff", ".sh":
		return ""
	}
	if strings.HasPrefix(base, "stockfish-") {
		return "exe"
	}
	return ""
}

// writeEntry copies r into dir/name, refusing more than limit bytes.
func writeEntry(dir, name string, r io.Reader, limit int64) error {
	mode := os.FileMode(0o755)
	if name == "Copying.txt" {
		mode = 0o644
	}
	out, err := os.OpenFile(filepath.Join(dir, name), os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
	if err != nil {
		return errUnpackHere.With()
	}
	n, err := io.Copy(out, io.LimitReader(r, limit+1))
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	switch {
	case err != nil:
		return errDamaged.With()
	case n > limit:
		return errHugeFile.With()
	}
	return nil
}

// extractTarGz extracts the largest executable entry and Copying.txt from a .tar.gz into dir, returning the
// executable's file name.
func extractTarGz(archive, dir string) (string, error) {
	f, err := os.Open(archive)
	if err != nil {
		return "", errOpen.With()
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return "", errNotTarGz.With()
	}
	tr := tar.NewReader(gz)
	best, bestSize := "", int64(-1)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", errDamaged.With()
		}
		if !safeName(hdr.Name) {
			return "", errUnsafeName
		}
		// A hardlink's FileInfo is regular too, but it carries no data: only real files hold the executable.
		if hdr.Typeflag != tar.TypeReg && hdr.Typeflag != tar.TypeRegA {
			continue
		}
		base := path.Base(strings.ReplaceAll(hdr.Name, `\`, "/"))
		switch entryKind(hdr.Name) {
		case "exe":
			if hdr.Size <= bestSize {
				continue
			}
			if err := writeEntry(dir, base, tr, maxExecutable); err != nil {
				return "", err
			}
			if best != "" && best != base {
				os.Remove(filepath.Join(dir, best))
			}
			best, bestSize = base, hdr.Size
		case "licence":
			if err := writeEntry(dir, "Copying.txt", tr, maxCopying); err != nil {
				return "", err
			}
		}
	}
	if best == "" {
		return "", errNoExecutable
	}
	return best, nil
}

// extractZip is extractTarGz for a .zip.
func extractZip(archive, dir string) (string, error) {
	zr, err := zip.OpenReader(archive)
	if err != nil {
		return "", errNotZip.With()
	}
	defer zr.Close()
	var exe, licence *zip.File
	for _, zf := range zr.File {
		if !safeName(zf.Name) {
			return "", errUnsafeName
		}
		if !zf.Mode().IsRegular() {
			continue
		}
		switch entryKind(zf.Name) {
		case "exe":
			if exe == nil || zf.UncompressedSize64 > exe.UncompressedSize64 {
				exe = zf
			}
		case "licence":
			licence = zf
		}
	}
	if exe == nil {
		return "", errNoExecutable
	}
	copyOut := func(zf *zip.File, name string, limit int64) error {
		r, err := zf.Open()
		if err != nil {
			return errDamaged.With()
		}
		defer r.Close()
		return writeEntry(dir, name, r, limit)
	}
	name := path.Base(strings.ReplaceAll(exe.Name, `\`, "/"))
	if err := copyOut(exe, name, maxExecutable); err != nil {
		return "", err
	}
	if licence != nil {
		if err := copyOut(licence, "Copying.txt", maxCopying); err != nil {
			return "", err
		}
	}
	return name, nil
}
