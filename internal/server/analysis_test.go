package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"ericscastle/internal/analysis"
	"ericscastle/internal/engine/enginetest"
	"ericscastle/internal/pgn"
)

// A 40-ply game for the queue to work on.
const longGame = `[White "Long"]
[Black "Game"]
[Date "2026.12.02"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7
11. c4 c6 12. cxb5 axb5 13. Nc3 Bb7 14. Bg5 b4 15. Nb1 h6 16. Bh4 c5 17. dxe5 Nxe4 18. Bxe7 Qxe7 19. exd6 Qf6
20. Nbd2 Nxd6 *
`

// autoOff turns auto-analyse off, so a test decides what's queued.
func autoOff(t *testing.T, s *Server) {
	t.Helper()
	if w := do(s, "PATCH", "/api/settings", `{"autoAnalyse": false}`, jsonHdr); w.Code != http.StatusOK {
		t.Fatalf("autoAnalyse off: %d %s", w.Code, w.Body)
	}
}

func importOne(t *testing.T, s *Server, text string) string {
	t.Helper()
	_, res := importPGN(t, s, text)
	if len(res.Added) != 1 {
		t.Fatalf("import: %+v", res)
	}
	return res.Added[0]
}

// until polls cond for a few seconds.
func until(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

type queueJSON struct {
	Running *struct {
		ID     string `json:"id"`
		Ply    int    `json:"ply"`
		Plies  int    `json:"plies"`
		Preset string `json:"preset"`
	} `json:"running"`
	Queued []string `json:"queued"`
	Auto   bool     `json:"auto"`
	Left   int      `json:"left"`
	ETA    int      `json:"eta"`
}

func queueOf(t *testing.T, s *Server) queueJSON {
	t.Helper()
	return decode[queueJSON](t, do(s, "GET", "/api/analysis/queue", "", nil).Body)
}

func idle(s *Server) bool {
	st := s.queue.State()
	return st.Running == nil && len(st.Queued) == 0
}

type gameJSON struct {
	Analysis      *analysis.Analysis `json:"analysis"`
	AnalysisStale bool               `json:"analysisStale"`
	Row           map[string]any     `json:"row"`
}

func gameOf(t *testing.T, s *Server, id string) gameJSON {
	t.Helper()
	return decode[gameJSON](t, do(s, "GET", "/api/games/"+id, "", nil).Body)
}

func TestAnalyseNeedsEngine(t *testing.T) {
	s := newTestServer(t)
	id := importOne(t, s, longGame)
	w := do(s, "POST", "/api/games/"+id+"/analyse", `{"preset":"quick"}`, jsonHdr)
	if w.Code != http.StatusConflict || errorOf(t, w.Body) != "The engine isn't installed yet." {
		t.Errorf("no engine: %d %s", w.Code, w.Body)
	}
	if w := do(s, "POST", "/api/analyse-all", `{"ids":["`+id+`"]}`, jsonHdr); w.Code != http.StatusConflict {
		t.Errorf("analyse all without an engine: %d %s", w.Code, w.Body)
	}
	// Auto-analyse never installs the engine: an import with it on leaves the engine missing and the queue empty.
	if !s.store.Settings().AutoAnalyse {
		t.Fatal("auto-analyse is off by default")
	}
	importOne(t, s, strings.Replace(longGame, "Long", "Other", 1))
	time.Sleep(50 * time.Millisecond)
	if st := s.engine.Status().State; st != "missing" || !idle(s) {
		t.Errorf("engine %s, queue %+v", st, s.queue.State())
	}
	s.AutoAnalyseAll()
	if !idle(s) {
		t.Error("start-up queued games without an engine")
	}
}

func TestAnalyseBadRequests(t *testing.T) {
	s := newEngineServer(t)
	autoOff(t, s)
	id := importOne(t, s, longGame)
	for _, c := range []struct {
		method, url, body string
		code              int
		msg               string
	}{
		{"POST", "/api/games/" + id + "/analyse", `{"preset":"huge"}`, 400, "The analysis depth must be quick, standard or deep."},
		{"POST", "/api/games/im-000000000000/analyse", `{}`, 404, "There's no game im-000000000000 in the library."},
		{"POST", "/api/games/" + id + "/analyse", `{"depth":1}`, 400, `Expected {"preset": "standard"}`},
		{"DELETE", "/api/games/a.b/analyse", ``, 400, `"a.b" isn't a valid game id.`},
		{"POST", "/api/analyse-all", `{"speed":"hyper"}`, 400, "Speed must be one of ultrabullet, bullet, blitz, rapid, classical, correspondence, untimed"},
		{"POST", "/api/analyse-all", `{"q":["x"]}`, 400, "Q must be a word or a number."},
		{"POST", "/api/analyse-all", `{"ids":"x"}`, 400, "The ticked games must be a list of game ids."},
		{"POST", "/api/analyse-all", `{"ids":[1]}`, 400, "The ticked games must be a list of game ids."},
		{"POST", "/api/analyse-all", `{}`, 400, "The ticked games must be a list of game ids."},
		{"POST", "/api/analyse-all", `{"ids":[]}`, 400, "The ticked games must be a list of game ids."},
		{"POST", "/api/analyse-all", `{"ids":null}`, 400, "The ticked games must be a list of game ids."},
		{"POST", "/api/analyse-all", `{"preset":"huge"}`, 400, "The analysis depth must be quick, standard or deep."},
		{"POST", "/api/analyse-all", `{"presett":"deep"}`, 400, "Presett must be a word or a number."},
		{"GET", "/api/games/" + id + "/pgn?annotated=1", ``, 404, "Game " + id + " hasn't been analysed yet."},
		{"GET", "/api/library?label=good", ``, 400, "Label must be one of brilliant, great, miss, inaccuracy, mistake, blunder"},
	} {
		w := do(s, c.method, c.url, c.body, jsonHdr)
		if w.Code != c.code || errorOf(t, w.Body) != c.msg {
			t.Errorf("%s %s %s: %d %s", c.method, c.url, c.body, w.Code, w.Body)
		}
	}
	if w := do(s, "POST", "/api/games/"+id+"/analyse", `{}`, map[string]string{"Content-Type": "text/plain"}); w.Code != http.StatusUnsupportedMediaType {
		t.Errorf("not JSON: %d", w.Code)
	}
}

// One game analysed from start to end: the payload, the library row, the WebSocket's messages, the annotated PGN,
// then the game changed by hand (stale).
func TestAnalyseGame(t *testing.T) {
	s := newEngineServer(t)
	autoOff(t, s)
	id := importOne(t, s, longGame)
	c, _ := dialWS(t, s)
	read(t, c, "hello")

	w := do(s, "POST", "/api/games/"+id+"/analyse", `{"preset":"quick"}`, jsonHdr)
	if w.Code != http.StatusAccepted || w.Body.String() != `{"position":0,"queued":true}`+"\n" {
		t.Fatalf("analyse: %d %s", w.Code, w.Body)
	}
	// The socket: queued, running (from ply 0), done, and the queue's state.
	type msgT struct {
		T       string `json:"t"`
		ID      string `json:"id"`
		State   string `json:"state"`
		Ply     int    `json:"ply"`
		Plies   int    `json:"plies"`
		Preset  string `json:"preset"`
		Queued  *int   `json:"queuedCount"`
		Running *struct {
			ID string `json:"id"`
		} `json:"running"`
	}
	var states []string
	sawQueue := false
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	for {
		var m msgT
		if err := wsjson.Read(ctx, c, &m); err != nil {
			t.Fatalf("socket: %v (states %v)", err, states)
		}
		if m.T == "queue" && m.Running != nil && m.Running.ID == id && m.Queued != nil {
			sawQueue = true
		}
		if m.T != "analysis" {
			continue
		}
		if m.ID != id || m.Preset != "quick" || m.State != "queued" && m.Plies != 40 {
			t.Errorf("analysis message %+v", m)
		}
		if len(states) == 0 || states[len(states)-1] != m.State {
			states = append(states, m.State)
		}
		if m.State == "done" {
			if m.Ply != 40 {
				t.Errorf("done at ply %d", m.Ply)
			}
			break
		}
	}
	if !slices.Equal(states, []string{"queued", "running", "done"}) || !sawQueue {
		t.Errorf("states %v, queue message %v", states, sawQueue)
	}

	g := gameOf(t, s, id)
	a := g.Analysis
	if a == nil || g.AnalysisStale || a.Engine != enginetest.Name || a.Preset != "quick" || a.Nodes != 250_000 || len(a.Plies) != 40 {
		t.Fatalf("payload analysis %+v", g)
	}
	if a.Plies[0].Label != analysis.Book || a.Plies[39].Best == nil || len(a.Plies[39].Best.SAN) == 0 || a.Accuracy.White == nil {
		t.Errorf("plies %+v", a.Plies[39])
	}
	if g.Row["analysed"] != true || g.Row["accuracy"] == nil {
		t.Errorf("row %v", g.Row)
	}
	// The library knows at once (the server tells the index).
	var page struct {
		Rows   []map[string]any            `json:"rows"`
		Facets map[string][]map[string]any `json:"facets"`
	}
	json.Unmarshal(do(s, "GET", "/api/library?analysed=yes", "", nil).Body.Bytes(), &page)
	if len(page.Rows) != 1 || page.Rows[0]["counts"] == nil || page.Rows[0]["perf"] == nil {
		t.Errorf("library %+v", page.Rows)
	}

	// The PGN as saved, and annotated.
	w = do(s, "GET", "/api/games/"+id+"/pgn", "", nil)
	if w.Code != 200 || w.Body.String() != longGame || w.Header().Get("Content-Disposition") != `attachment; filename="`+id+`.pgn"` ||
		w.Header().Get("Content-Type") != "text/plain; charset=utf-8" {
		t.Errorf("pgn: %d %q %v", w.Code, w.Body, w.Header())
	}
	w = do(s, "GET", "/api/games/"+id+"/pgn?annotated=1", "", nil)
	text := w.Body.String()
	if w.Code != 200 || !strings.Contains(text, `[Annotator "Eric's Castle, Fake Stockfish"]`) || !strings.Contains(text, "[%eval") || !strings.Contains(text, "{Accuracy: White") {
		t.Errorf("annotated: %d\n%s", w.Code, text)
	}
	if games, errs := pgn.Parse(text); len(games) != 1 || len(errs) > 0 || len(games[0].Plies) != 40 {
		t.Errorf("annotated PGN doesn't read back: %v", errs)
	}
	// In German.
	german(t, s)
	if text := do(s, "GET", "/api/games/"+id+"/pgn?annotated=1", "", nil).Body.String(); !strings.Contains(text, "{Genauigkeit: Weiß") {
		t.Errorf("German annotations:\n%.400s", text)
	}

	// The file changed by hand: the analysis is stale.
	os.WriteFile(filepath.Join(s.store.Root(), "games", id+".pgn"), []byte(strings.Replace(longGame, "20. Nbd2 Nxd6", "20. Nbd2", 1)), 0o644)
	s.index.Refresh(id) // the watcher would, within 2 s
	g = gameOf(t, s, id)
	if g.Analysis != nil || !g.AnalysisStale || g.Row["analysed"] != false {
		t.Errorf("stale: %+v", g)
	}
	if w := do(s, "GET", "/api/games/"+id+"/pgn?annotated=1", "", nil); w.Code != http.StatusConflict {
		t.Errorf("stale annotated: %d %s", w.Code, w.Body)
	}
	// Analyse all selected queues it again (it counts as not analysed).
	if w := do(s, "POST", "/api/analyse-all", `{"preset":"quick","ids":["`+id+`"]}`, jsonHdr); w.Body.String() != `{"queued":1}`+"\n" {
		t.Errorf("analyse all: %s", w.Body)
	}
	until(t, "analysed again", func() bool { return gameOf(t, s, id).Analysis != nil })
}

// The queue: a game asked for on its own starts at once (the running one waits behind it); Analyse all selected in
// the table's order; cancelling one and all.
func TestAnalysisQueueRoutes(t *testing.T) {
	t.Setenv(enginetest.EnvDelay, "15ms") // each position takes a while
	s := newEngineServer(t)
	autoOff(t, s)
	var ids []string
	for i, d := range []string{"2026.01.01", "2026.01.02", "2026.01.03", "2026.01.04"} {
		ids = append(ids, importOne(t, s, strings.Replace(strings.Replace(longGame, "2026.12.02", d, 1), "Long", "P"+string(rune('a'+i)), 1)))
	}
	// Analyse all selected, oldest first by the table's sort: a, b, c, d (ticked in any order).
	w := do(s, "POST", "/api/analyse-all", `{"sort":"date","preset":"quick","ids":["`+strings.Join([]string{ids[3], ids[1], ids[0], ids[2]}, `","`)+`"]}`, jsonHdr)
	if w.Body.String() != `{"queued":4}`+"\n" {
		t.Fatalf("analyse all: %s", w.Body)
	}
	until(t, "a running", func() bool { q := queueOf(t, s); return q.Running != nil && q.Running.ID == ids[0] })
	q := queueOf(t, s)
	if !slices.Equal(q.Queued, ids[1:]) || q.Auto || q.Running.Plies != 40 || q.Running.Preset != "quick" {
		t.Errorf("queue %+v", q)
	}
	// d asked for on its own: it starts now, and a, which was running, waits right behind it.
	w = do(s, "POST", "/api/games/"+ids[3]+"/analyse", `{"preset":"quick"}`, jsonHdr)
	if w.Code != 202 || w.Body.String() != `{"position":0,"queued":true}`+"\n" {
		t.Errorf("analyse d: %d %s", w.Code, w.Body)
	}
	until(t, "d running", func() bool { q := queueOf(t, s); return q.Running != nil && q.Running.ID == ids[3] })
	if q := queueOf(t, s); !slices.Equal(q.Queued, []string{ids[0], ids[1], ids[2]}) || q.Left != 4 {
		t.Errorf("after d: %+v", q)
	}
	// Asked again: nothing new.
	if w := do(s, "POST", "/api/games/"+ids[3]+"/analyse", `{"preset":"quick"}`, jsonHdr); w.Body.String() != `{"position":0,"queued":true}`+"\n" {
		t.Errorf("d again: %s", w.Body)
	}
	if q := queueOf(t, s); q.Running == nil || q.Running.ID != ids[3] || len(q.Queued) != 3 {
		t.Errorf("after d again: %+v", q)
	}
	// Cancel b and a (both queued).
	if w := do(s, "DELETE", "/api/games/"+ids[1]+"/analyse", "", nil); w.Code != 204 {
		t.Errorf("cancel b: %d", w.Code)
	}
	do(s, "DELETE", "/api/games/"+ids[0]+"/analyse", "", nil)
	if q := queueOf(t, s); !slices.Equal(q.Queued, []string{ids[2]}) {
		t.Errorf("after cancels: %+v", q)
	}
	// Cancel everything.
	if w := do(s, "DELETE", "/api/analysis/queue", "", nil); w.Code != 204 {
		t.Errorf("cancel all: %d", w.Code)
	}
	until(t, "idle", func() bool { return idle(s) })
	for _, id := range ids {
		if _, err := s.store.ReadAnalysis(id); err == nil {
			t.Errorf("%s was analysed though cancelled", id)
		}
	}
	// Analyse selected: only the ticked games, in the table's order (c ticked before a; oldest first: a, c).
	w = do(s, "POST", "/api/analyse-all", `{"sort":"date","preset":"quick","ids":["`+ids[2]+`","`+ids[0]+`","nope"]}`, jsonHdr)
	if w.Body.String() != `{"queued":2}`+"\n" {
		t.Fatalf("analyse selected: %s", w.Body)
	}
	until(t, "a running", func() bool { q := queueOf(t, s); return q.Running != nil && q.Running.ID == ids[0] })
	if q := queueOf(t, s); !slices.Equal(q.Queued, []string{ids[2]}) {
		t.Errorf("selected queue %+v", q)
	}
	do(s, "DELETE", "/api/analysis/queue", "", nil)
	until(t, "idle again", func() bool { return idle(s) })
}

// Analyse all selected takes 1 to 100 ticked games (400 over it, with the sentence; 400 without ids: nothing queues a
// whole filter at once).
func TestAnalyseAllLimit(t *testing.T) {
	s := newEngineServer(t)
	autoOff(t, s)
	list := func(n int) string {
		ids := make([]string, n)
		for i := range ids {
			ids[i] = fmt.Sprintf(`"g%d"`, i)
		}
		return `{"preset":"quick","ids":[` + strings.Join(ids, ",") + `]}`
	}
	w := do(s, "POST", "/api/analyse-all", list(101), jsonHdr)
	if w.Code != http.StatusBadRequest || errorOf(t, w.Body) != "Analyse at most 100 games at a time." {
		t.Errorf("101 ids: %d %s", w.Code, w.Body)
	}
	if w := do(s, "POST", "/api/analyse-all", list(100), jsonHdr); w.Code != http.StatusOK || w.Body.String() != `{"queued":0}`+"\n" {
		t.Errorf("100 ids: %d %s", w.Code, w.Body)
	}
	if w := do(s, "POST", "/api/analyse-all", `{"preset":"quick"}`, jsonHdr); w.Code != http.StatusBadRequest || errorOf(t, w.Body) != "The ticked games must be a list of game ids." {
		t.Errorf("no ids: %d %s", w.Code, w.Body)
	}
}

// Analyse game with another game running interrupts it: the asked game runs at once, the other starts over behind it
// and is analysed after it.
func TestAnalyseNowInterrupts(t *testing.T) {
	t.Setenv(enginetest.EnvDelay, "15ms")
	s := newEngineServer(t)
	autoOff(t, s)
	a := importOne(t, s, strings.Replace(longGame, "Long", "Aa", 1))
	b := importOne(t, s, strings.Replace(longGame, "Long", "Bb", 1))
	do(s, "POST", "/api/games/"+a+"/analyse", `{"preset":"quick"}`, jsonHdr)
	until(t, "a half done", func() bool { q := queueOf(t, s); return q.Running != nil && q.Running.ID == a && q.Running.Ply > 5 })
	do(s, "POST", "/api/games/"+b+"/analyse", `{"preset":"quick"}`, jsonHdr)
	until(t, "b running", func() bool { q := queueOf(t, s); return q.Running != nil && q.Running.ID == b })
	if q := queueOf(t, s); !slices.Equal(q.Queued, []string{a}) || q.Left != 2 {
		t.Errorf("queue %+v", q)
	}
	until(t, "idle", func() bool { return idle(s) })
	for _, id := range []string{a, b} {
		if an, err := s.store.ReadAnalysis(id); err != nil || len(an.Plies) != 40 {
			t.Errorf("%s: %v", id, err)
		}
	}
}

// A game deleted during its pass: the pass ends and nothing is saved, in analysis/ or anywhere.
func TestDeleteDuringPass(t *testing.T) {
	t.Setenv(enginetest.EnvDelay, "15ms")
	s := newEngineServer(t)
	autoOff(t, s)
	id := importOne(t, s, longGame)
	do(s, "POST", "/api/games/"+id+"/analyse", `{"preset":"quick"}`, jsonHdr)
	until(t, "running", func() bool { q := queueOf(t, s); return q.Running != nil && q.Running.Ply > 2 })
	if w := do(s, "DELETE", "/api/games/"+id, "", nil); w.Code != 204 {
		t.Fatalf("delete: %d", w.Code)
	}
	until(t, "idle", func() bool { return idle(s) })
	time.Sleep(50 * time.Millisecond)
	if files, _ := filepath.Glob(filepath.Join(s.store.Root(), "analysis", "*")); len(files) != 0 {
		t.Errorf("analysis written for a deleted game: %v", files)
	}
	// A finished analysis goes to the trash with its game.
	id = importOne(t, s, longGame)
	do(s, "POST", "/api/games/"+id+"/analyse", `{"preset":"quick"}`, jsonHdr)
	until(t, "analysed", func() bool { _, err := s.store.ReadAnalysis(id); return err == nil })
	do(s, "DELETE", "/api/games/"+id, "", nil)
	if files, _ := filepath.Glob(filepath.Join(s.store.Root(), "trash", "*", id+".json")); len(files) != 1 {
		t.Errorf("analysis not in the trash: %v", files)
	}
}

// Auto-analyse: games imported, finished in Play or found by the watcher go to the back of the queue, as auto jobs,
// at the settings' preset; at start-up every unanalysed game, newest first; turning it off drops them.
func TestAutoAnalyse(t *testing.T) {
	t.Setenv(enginetest.EnvDelay, "10ms")
	s := newEngineServer(t)
	if w := do(s, "PATCH", "/api/settings", `{"analysisPreset":"quick"}`, jsonHdr); w.Code != 200 || !strings.Contains(w.Body.String(), `"autoAnalyse":true,"analysisPreset":"quick"`) {
		t.Fatalf("settings: %s", w.Body)
	}
	id := importOne(t, s, longGame)
	until(t, "imported game running as an auto job", func() bool {
		st := s.queue.State()
		return st.Running != nil && st.Running.ID == id && st.Auto
	})
	// Finishing a game in Play queues it too.
	ps := `{"state":{"white":"Eric","black":"Zak","moves":["f2f3","e7e5","g2g4","d8h4"],"started":"2026-12-03T10:00:00Z"},"result":"0-1","termination":"checkmate"}`
	w := do(s, "POST", "/api/play/finish", ps, jsonHdr)
	played := decode[map[string]string](t, w.Body)["id"]
	if !s.queue.Has(played) {
		t.Errorf("finished game not queued: %+v", s.queue.State())
	}
	until(t, "both analysed", func() bool { return idle(s) })
	if a, err := s.store.ReadAnalysis(played); err != nil || a.Preset != "quick" || len(a.Plies) != 4 {
		t.Errorf("played game: %+v %v", a, err)
	}
	// Found by the watcher.
	os.WriteFile(filepath.Join(s.store.Root(), "games", "by-hand.pgn"), []byte("1. d4 d5 *\n"), 0o644)
	s.index.Scan()
	until(t, "hand-made game analysed", func() bool { _, err := s.store.ReadAnalysis("by-hand"); return err == nil })

	// Off: the auto jobs go; start-up queues nothing.
	autoOff(t, s)
	importOne(t, s, strings.Replace(longGame, "Long", "Later", 1))
	time.Sleep(30 * time.Millisecond)
	if !idle(s) {
		t.Errorf("queued with auto-analyse off: %+v", s.queue.State())
	}
	// On again: every unanalysed game is queued, newest first.
	older := importOne(t, s, strings.Replace(strings.Replace(longGame, "2026.12.02", "2020.01.01", 1), "Long", "Old", 1))
	newer := importOne(t, s, strings.Replace(strings.Replace(longGame, "2026.12.02", "2026.12.31", 1), "Long", "New", 1))
	t.Setenv(enginetest.EnvDelay, "10ms")
	if w := do(s, "PATCH", "/api/settings", `{"autoAnalyse":true}`, jsonHdr); w.Code != 200 {
		t.Fatal(w.Body)
	}
	st := s.queue.State()
	all := append([]string{}, st.Queued...)
	if st.Running != nil {
		all = append([]string{st.Running.ID}, all...)
	}
	if len(all) != 3 || all[0] != newer || all[2] != older {
		t.Errorf("start-up order %v (newer %s, older %s)", all, newer, older)
	}
	autoOff(t, s)
	until(t, "auto jobs dropped", func() bool { return idle(s) })
}

// The bot's move goes first: while a pass runs, a bot move waits at most about one position's search.
func TestBotMoveBeforeAnalysis(t *testing.T) {
	if testing.Short() {
		t.Skip("takes a few seconds")
	}
	t.Setenv(enginetest.EnvDelay, "25ms") // a position: 6 depths × 25 ms ≈ 150 ms at the quick preset
	log := enginetest.LogTo(t)
	s := newEngineServer(t)
	autoOff(t, s)
	id := importOne(t, s, longGame)
	do(s, "POST", "/api/games/"+id+"/analyse", `{"preset":"quick"}`, jsonHdr)
	until(t, "a few plies in", func() bool { q := queueOf(t, s); return q.Running != nil && q.Running.Ply >= 3 })

	start := time.Now()
	w := do(s, "POST", "/api/play/bot-move", `{"start":"","moves":["e2e4"],"elo":1320}`, jsonHdr) // 1 s to think
	elapsed := time.Since(start)
	if w.Code != 200 {
		t.Fatalf("bot move: %d %s", w.Code, w.Body)
	}
	plyTime := 6 * 25 * time.Millisecond
	if elapsed > time.Second+2*plyTime+400*time.Millisecond {
		t.Errorf("the bot waited: %v for a 1 s move (a position takes about %v)", elapsed, plyTime)
	}
	if q := queueOf(t, s); q.Running == nil || q.Running.ID != id {
		t.Fatal("the pass ended before the bot moved: the test proves nothing")
	}
	until(t, "the pass done", func() bool { return idle(s) })
	// In the engine's log the bot's search sits between two of the pass's, and nothing else ran during it.
	lines := log()
	bot := slices.IndexFunc(lines, func(l string) bool { return strings.HasPrefix(l, "go movetime") })
	if bot < 0 {
		t.Fatalf("no bot search in %v", lines)
	}
	before := 0
	for _, l := range lines[:bot] {
		if strings.HasPrefix(l, "go nodes") {
			before++
		}
	}
	after := 0
	for _, l := range lines[bot:] {
		if strings.HasPrefix(l, "go nodes") {
			after++
		}
	}
	// 41 positions, plus one searched again when the bot's move stopped it (stop sent before the bot's search).
	want := 41
	if last := lastPrefixed(lines[:bot], "go nodes"); last >= 0 && slices.Contains(lines[last:bot], "stop") {
		want = 42
	}
	if before < 3 || after < 3 || before+after != want {
		t.Errorf("pass searches: %d before the bot's, %d after (want %d in all)", before, after, want)
	}
	if a, err := s.store.ReadAnalysis(id); err != nil || len(a.Plies) != 40 {
		t.Errorf("the pass after the bot's move: %v", err)
	}
}

// Shutting down mid-pass ends the job cleanly: Close returns, nothing is saved.
func TestCloseDuringPass(t *testing.T) {
	t.Setenv(enginetest.EnvDelay, "15ms")
	s := newEngineServer(t)
	autoOff(t, s)
	id := importOne(t, s, longGame)
	do(s, "POST", "/api/games/"+id+"/analyse", `{"preset":"quick"}`, jsonHdr)
	until(t, "running", func() bool { q := queueOf(t, s); return q.Running != nil && q.Running.Ply > 1 })
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	// The window reads on while the app shuts down (it answers the close).
	after := make(chan []map[string]any, 1)
	closed := make(chan struct{})
	go func() {
		var msgs []map[string]any
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		for {
			var m map[string]any
			err := wsjson.Read(ctx, c, &m)
			if err != nil {
				if websocket.CloseStatus(err) != websocket.StatusGoingAway {
					t.Errorf("socket closed with %v", err)
				}
				break
			}
			select {
			case <-closed:
				msgs = append(msgs, m)
			default:
			}
		}
		after <- msgs
	}()
	done := make(chan struct{})
	go func() { s.Close(); close(done) }()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("Close hangs")
	}
	close(closed)
	if _, err := s.store.ReadAnalysis(id); err == nil {
		t.Error("saved after Close")
	}
	for _, m := range <-after {
		if m["t"] == "analysis" {
			t.Errorf("message after Close: %v", m)
		}
	}
}

// lastPrefixed is the index of the last line starting with prefix, or -1.
func lastPrefixed(lines []string, prefix string) int {
	for i := len(lines) - 1; i >= 0; i-- {
		if strings.HasPrefix(lines[i], prefix) {
			return i
		}
	}
	return -1
}

// A 4-ply game, for the slow (Deep) passes.
const shortGame = `[White "Short"]
[Black "Game"]
[Date "2026.12.01"]

1. e4 e5 2. Nf3 Nc6 *
`

// A bot move during a Deep pass doesn't wait for the analysis search in flight (millions of nodes): that search is
// stopped (UCI stop) and its position searched again from the start once the bot has moved, so the pass still
// analyses every ply, each to its full depth (nothing kept from the stopped search).
func TestBotMoveStopsAnalysisSearch(t *testing.T) {
	if testing.Short() {
		t.Skip("takes a few seconds")
	}
	t.Setenv(enginetest.EnvDelay, "60ms") // a Deep position: 20 depths × 60 ms ≈ 1.2 s
	log := enginetest.LogTo(t)
	s := newEngineServer(t)
	autoOff(t, s)
	id := importOne(t, s, shortGame)
	do(s, "POST", "/api/games/"+id+"/analyse", `{"preset":"deep"}`, jsonHdr)
	until(t, "two positions done", func() bool { q := queueOf(t, s); return q.Running != nil && q.Running.Ply >= 1 })
	time.Sleep(300 * time.Millisecond) // well into the next position's search (about 1.2 s long)

	start := time.Now()
	w := do(s, "POST", "/api/play/bot-move", `{"start":"","moves":["e2e4"],"elo":1320}`, jsonHdr) // 1 s to think
	elapsed := time.Since(start)
	if w.Code != 200 {
		t.Fatalf("bot move: %d %s", w.Code, w.Body)
	}
	if elapsed > time.Second+400*time.Millisecond {
		t.Errorf("the bot waited for the analysis: %v for a 1 s move", elapsed)
	}
	if q := queueOf(t, s); q.Running == nil || q.Running.ID != id {
		t.Fatal("the pass ended before the bot moved: the test proves nothing")
	}
	until(t, "the pass done", func() bool { return idle(s) })
	a, err := s.store.ReadAnalysis(id)
	if err != nil || len(a.Plies) != 4 || a.Preset != "deep" {
		t.Fatalf("the pass after the bot's move: %+v %v", a, err)
	}
	for _, p := range a.Plies {
		if p.Depth != 20 || p.Best == nil {
			t.Errorf("ply %d: depth %d, best %v (a stopped search's result kept?)", p.Ply, p.Depth, p.Best)
		}
	}
	// The log: the pass's search, stop, the bot's search, then the same position again; 5 positions + 1 again.
	lines := log()
	bot := slices.IndexFunc(lines, func(l string) bool { return strings.HasPrefix(l, "go movetime") })
	if bot < 0 {
		t.Fatalf("no bot search in %v", lines)
	}
	stopped := lastPrefixed(lines[:bot], "go nodes 4000000")
	if stopped < 0 || !slices.Contains(lines[stopped:bot], "stop") {
		t.Fatalf("the analysis search wasn't stopped for the bot:\n%s", strings.Join(lines, "\n"))
	}
	again := bot + slices.IndexFunc(lines[bot:], func(l string) bool { return strings.HasPrefix(l, "go nodes 4000000") })
	if again < bot {
		t.Fatal("no analysis search after the bot's")
	}
	if p1, p2 := lines[lastPrefixed(lines[:stopped], "position")], lines[lastPrefixed(lines[:again], "position")]; p1 != p2 {
		t.Errorf("searched again %q, stopped %q", p2, p1)
	}
	n := 0
	for _, l := range lines {
		if strings.HasPrefix(l, "go nodes") {
			n++
		}
	}
	if n != 6 {
		t.Errorf("%d analysis searches, want 5 positions + 1 again", n)
	}
}

// A game that can't be analysed (a hand-made file whose moves the full reader refuses) fails once, then is left
// alone: auto-analyse and Analyse all selected skip it and the analysed filter counts it on neither side, until its file
// changes.
func TestUnanalysableGame(t *testing.T) {
	s := newEngineServer(t)
	do(s, "PATCH", "/api/settings", `{"analysisPreset":"quick"}`, jsonHdr)
	path := filepath.Join(s.store.Root(), "games", "bad-moves.pgn")
	os.MkdirAll(filepath.Dir(path), 0o755)
	os.WriteFile(path, []byte("[White \"Bad\"]\n[Black \"Moves\"]\n\n1. e4 e5 2. Ke3 *\n"), 0o644) // Ke3 isn't legal
	s.index.Scan()                                                                                 // the watcher finds it: auto-analyse queues it
	until(t, "marked", func() bool { r, ok := s.index.Get("bad-moves"); return ok && r.Unanalysable })
	until(t, "idle", func() bool { return idle(s) })
	s.AutoAnalyseAll() // start-up
	if !idle(s) {
		t.Errorf("start-up queued it again: %+v", s.queue.State())
	}
	if w := do(s, "POST", "/api/analyse-all", `{"ids":["bad-moves"]}`, jsonHdr); w.Body.String() != `{"queued":0}`+"\n" {
		t.Errorf("analyse all: %s", w.Body)
	}
	var page struct {
		Total  int                         `json:"total"`
		Rows   []map[string]any            `json:"rows"`
		Facets map[string][]map[string]any `json:"facets"`
	}
	json.Unmarshal(do(s, "GET", "/api/library?analysed=no", "", nil).Body.Bytes(), &page)
	if page.Total != 0 {
		t.Errorf("analysed=no: %+v", page.Rows)
	}
	json.Unmarshal(do(s, "GET", "/api/library", "", nil).Body.Bytes(), &page)
	if page.Total != 1 || page.Rows[0]["unanalysable"] != true || len(page.Facets["analysed"]) != 0 {
		t.Errorf("library: %+v, facets %v", page.Rows, page.Facets["analysed"])
	}
	// Asked for on its own, it's tried (and says why it can't be).
	if w := do(s, "POST", "/api/games/bad-moves/analyse", `{}`, jsonHdr); w.Code != http.StatusAccepted {
		t.Errorf("analyse: %d %s", w.Code, w.Body)
	}
	until(t, "idle", func() bool { return idle(s) })
	// Mended by hand: the mark goes and Analyse all selected queues it.
	os.WriteFile(path, []byte("[White \"Bad\"]\n[Black \"Moves\"]\n\n1. e4 e5 2. Ke2 *\n"), 0o644)
	later := time.Now().Add(time.Second)
	os.Chtimes(path, later, later)
	s.index.Scan()
	if r, _ := s.index.Get("bad-moves"); r.Unanalysable {
		t.Error("still marked after the file changed")
	}
	if w := do(s, "POST", "/api/analyse-all", `{"ids":["bad-moves"]}`, jsonHdr); w.Body.String() != `{"queued":1}`+"\n" {
		t.Errorf("analyse all after mending: %s", w.Body)
	}
	until(t, "analysed", func() bool { _, err := s.store.ReadAnalysis("bad-moves"); return err == nil })
}

// Synced games aren't auto-analysed in bulk: neither at start-up nor when the watcher finds one (a sync queues its
// own newest few). A game dropped in by hand still is.
func TestAutoAnalyseLeavesSyncedOut(t *testing.T) {
	s := newEngineServer(t)
	do(s, "PATCH", "/api/settings", `{"analysisPreset":"quick"}`, jsonHdr)
	dir := filepath.Join(s.store.Root(), "games")
	os.MkdirAll(dir, 0o755)
	os.WriteFile(filepath.Join(dir, "li-abcdefgh.pgn"), []byte("[White \"z_sl\"]\n[Black \"B\"]\n[Site \"https://lichess.org/abcdefgh\"]\n[EricsCastleSource \"lichess:z_sl\"]\n\n1. e4 e5 *\n"), 0o644)
	os.WriteFile(filepath.Join(dir, "by-hand.pgn"), []byte("[White \"A\"]\n[Black \"B\"]\n\n1. d4 d5 *\n"), 0o644)
	s.index.Scan() // the watcher finds both
	until(t, "the hand-made game analysed", func() bool { _, err := s.store.ReadAnalysis("by-hand"); return err == nil })
	until(t, "idle", func() bool { return idle(s) })
	s.AutoAnalyseAll() // start-up
	if !idle(s) {
		t.Errorf("start-up queued the synced game: %+v", s.queue.State())
	}
	if _, err := s.store.ReadAnalysis("li-abcdefgh"); err == nil {
		t.Error("the synced game was analysed")
	}
	if r, ok := s.index.Get("li-abcdefgh"); !ok || r.Source != "lichess" {
		t.Errorf("synced row: %+v", r)
	}
}
