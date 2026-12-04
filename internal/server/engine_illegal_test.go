package server

import (
	"bufio"
	"context"
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"

	"ericscastle/internal/engine/enginetest"
)

// envStubEngine makes this test binary run as a stub UCI engine (runStubEngine), for the tests that need an engine
// the fake in enginetest can't be: one that answers an illegal move.
const envStubEngine = "ERICSCASTLE_TEST_STUB_ENGINE"

// runStubEngine is this binary as a stub engine when envStubEngine is set ("illegal": it always answers e2e5,
// which is illegal from the start position). It reports whether it ran; TestMain returns at once when it did.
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
			fmt.Println("id name Stub Engine")
			fmt.Println("uciok")
		case "isready":
			fmt.Println("readyok")
		case "go":
			fmt.Println("info depth 1 score cp 10 pv e2e5")
			if mode == "illegal" {
				fmt.Println("bestmove e2e5")
			} else {
				fmt.Println("bestmove e2e4")
			}
		case "quit":
			return true
		}
	}
	return true
}

// Rule 34: an engine answer that isn't legal is a 500 with a sentence, never a move in a game or a hint.
func TestIllegalEngineMoveIs500(t *testing.T) {
	t.Setenv(envStubEngine, "illegal")
	s := newTestServer(t)
	if _, err := s.engine.UseCustom(context.Background(), enginetest.Path()); err != nil {
		t.Fatalf("UseCustom: %v", err)
	}
	for _, c := range []struct{ path, body string }{
		{"/api/play/bot-move", `{"start":"","moves":[],"elo":1500}`},
		{"/api/play/hint", `{"start":"","moves":[]}`},
	} {
		w := do(s, "POST", c.path, c.body, jsonHdr)
		if w.Code != http.StatusInternalServerError || !strings.Contains(errorOf(t, w.Body), `"e2e5"`) {
			t.Errorf("%s: %d %s, want 500 with the illegal move named", c.path, w.Code, w.Body)
		}
	}
}
