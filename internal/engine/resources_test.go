package engine

import (
	"runtime"
	"testing"
)

// Rule 37: threads T (0 = all cores but one) split live max(1, T/3), work max(1, T-live); the work hash is H
// (default 256) and the live hash max(16, H/4). resources is what both processes and Status read.
func TestResources(t *testing.T) {
	cores := max(1, runtime.NumCPU()-1)
	defLive := max(1, cores/3)
	cases := []struct {
		name                              string
		threads, hashMB                   int
		total, liveT, workT, liveH, workH int
	}{
		{"defaults (all cores but one, 256 MB)", 0, 0, cores, defLive, max(1, cores-defLive), 64, 256},
		{"one thread", 1, 0, 1, 1, 1, 64, 256},
		{"two threads", 2, 0, 2, 1, 1, 64, 256},
		{"three threads", 3, 0, 3, 1, 2, 64, 256},
		{"four threads", 4, 0, 4, 1, 3, 64, 256},
		{"six threads", 6, 0, 6, 2, 4, 64, 256},
		{"seven threads", 7, 0, 7, 2, 5, 64, 256},
		{"nine threads", 9, 0, 9, 3, 6, 64, 256},
		{"twelve threads", 12, 0, 12, 4, 8, 64, 256},
		{"negative threads are the default", -4, 0, cores, defLive, max(1, cores-defLive), 64, 256},
		{"hash 16: the live engine keeps at least 16", 3, 16, 3, 1, 2, 16, 16},
		{"hash 32: a quarter rounds up to 16", 3, 32, 3, 1, 2, 16, 32},
		{"hash 64: a quarter is 16", 3, 64, 3, 1, 2, 16, 64},
		{"hash 128: a quarter is 32", 6, 128, 6, 2, 4, 32, 128},
		{"hash 512", 6, 512, 6, 2, 4, 128, 512},
		{"hash 1024", 9, 1024, 9, 3, 6, 256, 1024},
		{"negative hash is the default", 3, -5, 3, 1, 2, 64, 256},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			m := &Manager{threads: c.threads, hashMB: c.hashMB}
			total, liveT, workT, liveH, workH := m.resources()
			if total != c.total || liveT != c.liveT || workT != c.workT || liveH != c.liveH || workH != c.workH {
				t.Errorf("resources() = total %d, live %d, work %d, live hash %d, work hash %d; want %d, %d, %d, %d, %d",
					total, liveT, workT, liveH, workH, c.total, c.liveT, c.workT, c.liveH, c.workH)
			}
			if total >= 2 && liveT+workT != total {
				t.Errorf("live %d + work %d threads != total %d", liveT, workT, total)
			}
			if liveT < 1 || workT < 1 || liveH < 16 || workH < 1 {
				t.Errorf("a resource is below its floor: %d %d %d %d", liveT, workT, liveH, workH)
			}
		})
	}
}
