package server

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"
)

// wantRetryAfter checks a busy answer's Retry-After: whole seconds, at least 1, at most the minute a site is left alone.
func wantRetryAfter(t *testing.T, w *httptest.ResponseRecorder) {
	t.Helper()
	n, err := strconv.Atoi(w.Header().Get("Retry-After"))
	if err != nil || n < 1 || n > 60 {
		t.Errorf("Retry-After = %q, want 1..60 seconds", w.Header().Get("Retry-After"))
	}
}

// failBusy: 503, and Retry-After is the time left rounded up, never less than a second.
func TestFailBusyRoundsUp(t *testing.T) {
	s := newTestServer(t)
	for left, want := range map[time.Duration]string{
		0: "1", time.Millisecond: "1", time.Second: "1", time.Second + time.Millisecond: "2", 59500 * time.Millisecond: "60", time.Minute: "60",
	} {
		w := httptest.NewRecorder()
		s.failBusy(w, errors.New("busy"), left)
		if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") != want {
			t.Errorf("left %v: %d, Retry-After %q, want 503 and %q", left, w.Code, w.Header().Get("Retry-After"), want)
		}
	}
}
