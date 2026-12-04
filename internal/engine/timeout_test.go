package engine

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"ericscastle/internal/engine/enginetest"
)

// envStubEngine makes this test binary run as a stub UCI engine (runStubEngine), for the tests that need an engine
// the fake in enginetest can't be: one that ignores "stop" and never answers bestmove.
const envStubEngine = "ERICSCASTLE_TEST_STUB_ENGINE"

// runStubEngine is this binary as a stub engine when envStubEngine is set ("stubborn": it ignores stop). It reports
// whether it ran; TestMain returns at once when it did.
func runStubEngine() bool {
	mode := os.Getenv(envStubEngine)
	if mode == "" {
		return false
	}
	sc := bufio.NewScanner(os.Stdin)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 0 {
			continue
		}
		switch f[0] {
		case "uci":
			fmt.Println("id name Stubborn Engine")
			fmt.Println("uciok")
		case "isready":
			fmt.Println("readyok")
		case "go":
			fmt.Println("info depth 1 score cp 10 pv e2e4")
			if mode == "stubborn" {
				continue // ignore "stop" (and never send bestmove)
			}
			fmt.Println("bestmove e2e4")
		case "quit":
			return true
		}
	}
	return true
}

func stubPath(t *testing.T) string {
	t.Helper()
	p, err := filepath.Abs(os.Args[0])
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// Rule 33: a process that ignores stop is killed after stopTimeout, and the search returns its context's error.
func TestStopTimeoutKills(t *testing.T) {
	t.Setenv(envStubEngine, "stubborn")
	old := stopTimeout
	stopTimeout = 150 * time.Millisecond
	defer func() { stopTimeout = old }()

	p, err := startProc(context.Background(), stubPath(t))
	if err != nil {
		t.Fatal(err)
	}
	defer p.kill()
	ctx, cancel := context.WithCancel(context.Background())
	started := make(chan struct{})
	var once sync.Once
	done := make(chan error, 1)
	go func() {
		_, err := p.search(ctx, Request{}, func(Info) { once.Do(func() { close(started) }) })
		done <- err
	}()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("the search didn't start")
	}
	start := time.Now()
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("a killed search returned %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("a process that ignores stop wasn't killed")
	}
	if d := time.Since(start); d < stopTimeout-20*time.Millisecond {
		t.Errorf("the search ended after %v, before stopTimeout %v: it wasn't given the chance to stop", d, stopTimeout)
	}
	if !p.hasExited() {
		t.Error("the process is still running after the kill")
	}
}

// Rule 39: an install gives up if a search can't be stopped in time: it fails with errReplaceOld and the working
// engine stays (nothing is replaced).
func TestInstallHoldTimeoutWhenSearchWontStop(t *testing.T) {
	t.Setenv(envStubEngine, "stubborn")
	oldHold, oldStop := holdTimeout, stopTimeout
	holdTimeout, stopTimeout = 100*time.Millisecond, 300*time.Millisecond
	defer func() { holdTimeout, stopTimeout = oldHold, oldStop }()

	_, base := serve(t, "stockfish-test.tar.gz", tarGz(t, release(t, "stockfish-x")), nil)
	dir := filepath.Join(t.TempDir(), "engine")
	enginetest.Install(t, dir) // a working custom engine, so "the old engine stays" can be seen
	m := New(dir, Options{DownloadBase: base})
	defer m.Close()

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

	s := installAndWait(t, m)
	if s.State != "ready" || !s.Custom || !strings.Contains(s.Error, errReplaceOld.With().Error()) {
		t.Errorf("status = %+v, want ready with %q", s, errReplaceOld.With().Error())
	}
	if _, err := os.Stat(filepath.Join(dir, installDir)); !os.IsNotExist(err) {
		t.Errorf("%s was installed although the search wouldn't stop", installDir)
	}
	if c, _ := readConf(dir); c == nil || !c.Custom || c.Path != enginetest.Path() {
		t.Errorf("engine.json = %+v, want the custom engine still chosen", c)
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
