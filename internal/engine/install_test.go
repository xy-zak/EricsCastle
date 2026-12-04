package engine

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/engine/enginetest"
)

type entry struct {
	name string
	data []byte
	dir  bool
	link string // a symlink's target
	hard string // a hardlink's target
}

func tarGz(t *testing.T, entries []entry) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz, _ := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
	tw := tar.NewWriter(gz)
	for _, e := range entries {
		h := &tar.Header{Name: e.name, Mode: 0o755, Size: int64(len(e.data)), Typeflag: tar.TypeReg, ModTime: time.Now()}
		switch {
		case e.dir:
			h.Typeflag, h.Size = tar.TypeDir, 0
		case e.link != "":
			h.Typeflag, h.Linkname, h.Size = tar.TypeSymlink, e.link, 0
		case e.hard != "":
			h.Typeflag, h.Linkname, h.Size = tar.TypeLink, e.hard, 0
		}
		if err := tw.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		if h.Size > 0 {
			tw.Write(e.data)
		}
	}
	tw.Close()
	gz.Close()
	return buf.Bytes()
}

func zipped(t *testing.T, entries []entry) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, e := range entries {
		name := e.name
		if e.dir {
			name = strings.TrimSuffix(name, "/") + "/"
		}
		h := &zip.FileHeader{Name: name, Method: zip.Store}
		if !e.dir {
			h.SetMode(0o755)
		}
		w, err := zw.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		w.Write(e.data)
	}
	zw.Close()
	return buf.Bytes()
}

// release builds the entries of a release archive whose executable is this test binary (the fake engine).
func release(t *testing.T, exeName string) []entry {
	t.Helper()
	exe, err := os.ReadFile(enginetest.Path())
	if err != nil {
		t.Fatal(err)
	}
	return []entry{
		{name: "stockfish/", dir: true},
		{name: "stockfish/Copying.txt", data: []byte("GNU GENERAL PUBLIC LICENSE\n")},
		{name: "stockfish/README.md", data: bytes.Repeat([]byte("readme "), 1000)},
		{name: "stockfish/src/", dir: true},
		{name: "stockfish/src/stockfish-big.txt", data: make([]byte, len(exe)+10)}, // a big non-executable
		{name: "stockfish/stockfish-small", data: []byte("not the engine")},
		{name: "stockfish/" + exeName, data: exe},
		{name: "stockfish/CITATION.cff", data: []byte("cff")},
	}
}

// serve serves body as name and makes it this computer's asset; it returns the asset.
func serve(t *testing.T, name string, body []byte, handler http.HandlerFunc) (Asset, string) {
	t.Helper()
	sum := sha256.Sum256(body)
	a := Asset{Name: name, SHA256: hex.EncodeToString(sum[:]), Size: int64(len(body))}
	if handler == nil {
		handler = func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/"+name {
				http.NotFound(w, r)
				return
			}
			w.Write(body)
		}
	}
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	setAsset(t, a, true)
	return a, srv.URL + "/"
}

func setAsset(t *testing.T, a Asset, ok bool) {
	old := assetFor
	assetFor = func() (Asset, bool) { return a, ok }
	t.Cleanup(func() { assetFor = old })
}

// recorder collects OnStatus calls.
type recorder struct {
	mu   sync.Mutex
	seen []Status
}

func (r *recorder) on(s Status) {
	r.mu.Lock()
	r.seen = append(r.seen, s)
	r.mu.Unlock()
}

func (r *recorder) stages() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []string
	for _, s := range r.seen {
		st := s.State
		if s.Progress != nil {
			st += ":" + s.Progress.Stage
		}
		if len(out) == 0 || out[len(out)-1] != st {
			out = append(out, st)
		}
	}
	return out
}

// installAndWait runs Install and waits for it to end.
func installAndWait(t *testing.T, m *Manager) Status {
	t.Helper()
	if err := m.Install(); err != nil {
		t.Fatalf("Install: %v", err)
	}
	deadline := time.Now().Add(60 * time.Second)
	for m.Status().State == "installing" {
		if time.Now().After(deadline) {
			t.Fatal("install didn't finish")
		}
		time.Sleep(20 * time.Millisecond)
	}
	return m.Status()
}

func noTemp(t *testing.T, dir string) {
	t.Helper()
	for _, pat := range []string{".download-*", ".install-*", ".old-*"} {
		if m, _ := filepath.Glob(filepath.Join(dir, pat)); len(m) > 0 {
			t.Errorf("left behind: %q", m)
		}
	}
}

func TestInstall(t *testing.T) {
	exeName := "stockfish-fake-" + runtime.GOOS
	if runtime.GOOS == "windows" {
		exeName += ".exe"
	}
	for _, kind := range []string{"tar.gz", "zip"} {
		t.Run(kind, func(t *testing.T) {
			var body []byte
			if kind == "zip" {
				body = zipped(t, release(t, exeName))
			} else {
				body = tarGz(t, release(t, exeName))
			}
			a, base := serve(t, "stockfish-test."+kind, body, nil)
			dir := filepath.Join(t.TempDir(), "engine")
			rec := &recorder{}
			m := New(dir, Options{DownloadBase: base, OnStatus: rec.on, Threads: 1, HashMB: 16})
			defer m.Close()
			s := installAndWait(t, m)
			want := filepath.Join(dir, installDir, exeName)
			if s.State != "ready" || s.Custom || s.Path != want || s.Name != enginetest.Name || s.Error != "" || s.Progress != nil {
				t.Fatalf("status = %+v", s)
			}
			stages := rec.stages()
			if !slices.Equal(stages, []string{"installing:download", "installing:verify", "installing:extract", "installing:check", "ready"}) {
				t.Errorf("stages = %q", stages)
			}
			c, _ := readConf(dir)
			if c == nil || c.Path != installDir+"/"+exeName || c.Custom || c.Asset != a.Name || c.SHA256 != a.SHA256 || c.Name != enginetest.Name {
				t.Errorf("engine.json = %+v", c)
			}
			if b, err := os.ReadFile(filepath.Join(dir, installDir, "Copying.txt")); err != nil || !strings.HasPrefix(string(b), "GNU") {
				t.Errorf("Copying.txt: %v", err)
			}
			entries, _ := os.ReadDir(filepath.Join(dir, installDir))
			if len(entries) != 2 {
				t.Errorf("stockfish-19/ holds %d files", len(entries))
			}
			if fi, err := os.Stat(want); err != nil || runtime.GOOS != "windows" && fi.Mode()&0o111 == 0 {
				t.Errorf("executable: %v", err)
			}
			noTemp(t, dir)
			if res, err := m.Search(ctxT(t), Request{Limits: Limits{Nodes: 1}}); err != nil || res.Best == "" {
				t.Errorf("Search: %v", err)
			}

			// a reinstall replaces it (the running engine is stopped first)
			s = installAndWait(t, m)
			if s.State != "ready" || s.Path != want {
				t.Errorf("reinstall: %+v", s)
			}
			noTemp(t, dir)
			if res, err := m.Search(ctxT(t), Request{Limits: Limits{Nodes: 1}}); err != nil || res.Best == "" {
				t.Errorf("Search after reinstall: %v", err)
			}

			// a new Manager reads engine.json
			m.Close()
			m2 := New(dir, Options{})
			defer m2.Close()
			if s := m2.Status(); s.State != "ready" || s.Path != want || s.Name != enginetest.Name {
				t.Errorf("reopened: %+v", s)
			}
		})
	}
}

func TestInstallEnvBase(t *testing.T) {
	_, base := serve(t, "stockfish-env.tar.gz", tarGz(t, release(t, "stockfish-x")), nil)
	t.Setenv("ERICSCASTLE_DOWNLOAD_BASE", strings.TrimSuffix(base, "/"))
	m := New(filepath.Join(t.TempDir(), "engine"), Options{})
	defer m.Close()
	if s := installAndWait(t, m); s.State != "ready" {
		t.Errorf("status = %+v", s)
	}
}

func TestInstallKeepsCustom(t *testing.T) {
	_, base := serve(t, "stockfish-test.tar.gz", tarGz(t, release(t, "stockfish-x")), nil)
	dir := filepath.Join(t.TempDir(), "engine")
	enginetest.Install(t, dir)
	m := New(dir, Options{DownloadBase: base})
	defer m.Close()
	s := installAndWait(t, m)
	if s.State != "ready" || !s.Custom || s.Path != enginetest.Path() {
		t.Errorf("custom after install: %+v", s)
	}
	s, err := m.ResetCustom()
	if err != nil || s.Custom || s.Path != filepath.Join(dir, installDir, "stockfish-x") {
		t.Errorf("ResetCustom: %v %+v", err, s)
	}
}

func TestInstallFailures(t *testing.T) {
	exe := release(t, "stockfish-x")
	cases := []struct {
		name, asset string
		body        []byte
		badSum      bool
		status      int
		want        string
	}{
		{name: "bad sha", asset: "a.tar.gz", body: tarGz(t, exe), badSum: true, want: "checksum"},
		{name: "404", asset: "a.tar.gz", status: 404, want: "404"},
		{name: "not gzip", asset: "a.tar.gz", body: []byte("hello"), want: "valid .tar.gz"},
		{name: "not zip", asset: "a.zip", body: []byte("hello"), want: "valid .zip"},
		{name: "no executable tar", asset: "a.tar.gz", body: tarGz(t, exe[:5]), want: errNoExecutable.Error()},
		{name: "no executable zip", asset: "a.zip", body: zipped(t, exe[:5]), want: errNoExecutable.Error()},
		{name: "symlink executable", asset: "a.tar.gz", body: tarGz(t, []entry{{name: "stockfish/stockfish-x", link: "/bin/sh"}}), want: errNoExecutable.Error()},
		{name: "hardlink executable", asset: "a.tar.gz", body: tarGz(t, []entry{{name: "stockfish/stockfish-x", hard: "stockfish/stockfish-real"}}), want: errNoExecutable.Error()},
		{name: "zip-slip tar", asset: "a.tar.gz", body: tarGz(t, append(exe, entry{name: "stockfish/../../evil", data: []byte("x")})), want: errUnsafeName.Error()},
		{name: "zip-slip zip", asset: "a.zip", body: zipped(t, append([]entry{{name: "../evil", data: []byte("x")}}, exe...)), want: errUnsafeName.Error()},
		{name: "absolute tar", asset: "a.tar.gz", body: tarGz(t, append(exe, entry{name: "/tmp/evil", data: []byte("x")})), want: errUnsafeName.Error()},
		{name: "backslash zip", asset: "a.zip", body: zipped(t, append(exe, entry{name: `stockfish\..\..\evil`, data: []byte("x")})), want: errUnsafeName.Error()},
		{name: "not an engine", asset: "a.tar.gz", body: tarGz(t, []entry{{name: "stockfish/stockfish-x", data: []byte("#!/bin/sh\necho hello\n")}}), want: "didn't start"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if c.name == "not an engine" && runtime.GOOS == "windows" {
				t.Skip("needs a shell script")
			}
			var handler http.HandlerFunc
			if c.status != 0 {
				handler = func(w http.ResponseWriter, r *http.Request) { http.Error(w, "no", c.status) }
			}
			a, base := serve(t, c.asset, c.body, handler)
			if c.badSum {
				a.SHA256 = strings.Repeat("0", 64)
				setAsset(t, a, true)
			}
			root := t.TempDir()
			dir := filepath.Join(root, "engine")
			m := New(dir, Options{DownloadBase: base})
			defer m.Close()
			s := installAndWait(t, m)
			if s.State != "missing" || !strings.Contains(s.Error, c.want) {
				t.Errorf("status = %+v, want an error with %q", s, c.want)
			}
			noTemp(t, dir)
			if _, err := os.Stat(filepath.Join(dir, installDir)); !os.IsNotExist(err) {
				t.Errorf("%s exists after a failed install", installDir)
			}
			for _, evil := range []string{filepath.Join(root, "evil"), filepath.Join(dir, "evil")} {
				if _, err := os.Stat(evil); err == nil {
					t.Errorf("zip-slip wrote %s", evil)
				}
			}
		})
	}
}

func TestInstallBusyAndUnsupported(t *testing.T) {
	setAsset(t, Asset{}, false)
	m := New(filepath.Join(t.TempDir(), "engine"), Options{})
	if err := m.Install(); !errors.Is(err, ErrUnsupported) {
		t.Errorf("unsupported: %v", err)
	}
	if s := m.Status(); s.Supported || s.Asset != nil {
		t.Errorf("status = %+v", s)
	}
	m.Close()

	// a download that waits: a second Install is busy, Close stops the first
	gate := make(chan struct{})
	_, base := serve(t, "slow.tar.gz", nil, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "1000")
		w.Write([]byte("x"))
		w.(http.Flusher).Flush()
		select {
		case <-gate:
		case <-r.Context().Done():
		}
	})
	defer close(gate)
	dir := filepath.Join(t.TempDir(), "engine")
	m = New(dir, Options{DownloadBase: base})
	if err := m.Install(); err != nil {
		t.Fatal(err)
	}
	if err := m.Install(); !errors.Is(err, ErrBusy) {
		t.Errorf("second Install: %v", err)
	}
	waitFor(t, "download progress", func() bool {
		s := m.Status()
		return s.Progress != nil && s.Progress.Done == 1 && s.Progress.Total == 1000
	})
	start := time.Now()
	m.Close()
	if d := time.Since(start); d > 5*time.Second {
		t.Errorf("Close took %v", d)
	}
	noTemp(t, dir)
}

func TestInstallStalled(t *testing.T) {
	old := stallTimeout
	stallTimeout = 200 * time.Millisecond
	defer func() { stallTimeout = old }()
	gate := make(chan struct{})
	defer close(gate)
	_, base := serve(t, "stall.tar.gz", nil, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "1000")
		w.Write([]byte("x"))
		w.(http.Flusher).Flush()
		select {
		case <-gate:
		case <-r.Context().Done():
		}
	})
	m := New(filepath.Join(t.TempDir(), "engine"), Options{DownloadBase: base})
	defer m.Close()
	if s := installAndWait(t, m); s.State != "missing" || s.Error != errStalled.Error() {
		t.Errorf("status = %+v", s)
	}
}

// An install stops a running work search before replacing the engine, and that search reports an error, not a move.
func TestInstallStopsWorkSearch(t *testing.T) {
	_, base := serve(t, "stockfish-test.tar.gz", tarGz(t, release(t, "stockfish-x")), nil)
	m := fakeManager(t, Options{DownloadBase: base})
	errS := make(chan error, 1)
	go func() {
		_, err := m.Search(context.Background(), Request{})
		errS <- err
	}()
	waitFor(t, "the work search", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.work.p != nil && m.work.cancel != nil
	})
	if s := installAndWait(t, m); s.State != "ready" {
		t.Fatalf("install: %+v", s)
	}
	select {
	case err := <-errS:
		if err == nil {
			t.Error("the interrupted search reported success")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the interrupted search didn't end")
	}
}

// A slot that can't be had in time keeps the working engine and drops the new download.
func TestInstallKeepsEngineWhenBusy(t *testing.T) {
	old := holdTimeout
	holdTimeout = 100 * time.Millisecond
	defer func() { holdTimeout = old }()
	_, base := serve(t, "stockfish-test.tar.gz", tarGz(t, release(t, "stockfish-x")), nil)
	dir := filepath.Join(t.TempDir(), "engine")
	enginetest.Install(t, dir)
	m := New(dir, Options{DownloadBase: base})
	defer m.Close()
	m.work.sem <- struct{}{}
	defer func() { <-m.work.sem }()
	s := installAndWait(t, m)
	if s.State != "ready" || !s.Custom || !strings.Contains(s.Error, errReplaceOld.With().Error()) {
		t.Errorf("status = %+v", s)
	}
	if _, err := os.Stat(filepath.Join(dir, installDir)); !os.IsNotExist(err) {
		t.Errorf("%s was installed anyway", installDir)
	}
	noTemp(t, dir)
}

// UseCustom and ResetCustom refuse while an install owns engine/ (the server's documented 409).
func TestUseResetBusyDuringInstall(t *testing.T) {
	gate := make(chan struct{})
	defer close(gate)
	_, base := serve(t, "slow.tar.gz", nil, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "1000")
		w.Write([]byte("x"))
		w.(http.Flusher).Flush()
		select {
		case <-gate:
		case <-r.Context().Done():
		}
	})
	dir := filepath.Join(t.TempDir(), "engine")
	enginetest.Install(t, dir) // a custom engine, so ResetCustom has something to reset
	m := New(dir, Options{DownloadBase: base})
	defer m.Close()
	if err := m.Install(); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "download progress", func() bool {
		s := m.Status()
		return s.Progress != nil && s.Progress.Done == 1
	})
	if _, err := m.UseCustom(ctxT(t), enginetest.Path()); !errors.Is(err, ErrBusy) {
		t.Errorf("UseCustom during an install: %v", err)
	}
	if _, err := m.ResetCustom(); !errors.Is(err, ErrBusy) {
		t.Errorf("ResetCustom during an install: %v", err)
	}
}

// A crash between the two renames leaves the only engine in .old-*: it is put back, not deleted.
func TestCleanTempRestoresOldEngine(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "engine")
	os.MkdirAll(filepath.Join(dir, ".old-abc"), 0o755)
	os.WriteFile(filepath.Join(dir, ".old-abc", "stockfish-x"), []byte("engine"), 0o755)
	m := New(dir, Options{})
	m.Close()
	if b, err := os.ReadFile(filepath.Join(dir, installDir, "stockfish-x")); err != nil || string(b) != "engine" {
		t.Errorf("the old engine wasn't restored: %v", err)
	}
	if matches, _ := filepath.Glob(filepath.Join(dir, ".old-*")); len(matches) != 0 {
		t.Errorf("left behind: %q", matches)
	}
}

func TestSafeName(t *testing.T) {
	for name, want := range map[string]bool{
		"stockfish/stockfish-x": true, "stockfish/": true, "a/b/c.txt": true, "a..b": true,
		"../x": false, "a/../../x": false, "/etc/passwd": false, `..\x`: false, `C:\x`: false, `c:/x`: false, "": false,
	} {
		if got := safeName(name); got != want {
			t.Errorf("safeName(%q) = %v", name, got)
		}
	}
	for name, want := range map[string]string{
		"stockfish/stockfish-linux-arm64-universal": "exe", "stockfish/stockfish-windows-x86-64.exe": "exe",
		"stockfish/Copying.txt": "licence", "stockfish/src/stockfish-x": "", "stockfish/stockfish-x.md": "",
		"other/stockfish-x": "", "stockfish/CITATION.cff": "", "stockfish/AUTHORS": "",
	} {
		if got := entryKind(name); got != want {
			t.Errorf("entryKind(%q) = %q, want %q", name, got, want)
		}
	}
}
