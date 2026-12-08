package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"sync"

	"ericscastle/internal/analysis"
	"ericscastle/internal/engine"
	"ericscastle/internal/index"
	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// Game analysis (M4): the queue (analysis.Queue) on the work engine, its routes, its WebSocket messages, auto-analyse
// and the bot's priority. The queue reads games and writes analyses through the store, then tells the index.
//
//	server → client  {t:"analysis", id, state: queued|running|done|error|cancelled, ply, plies, preset, error?}
//	                 {t:"queue", running: {id, ply, plies, preset} | null, queuedCount: n, auto, left: n, eta?: seconds}
//
// left is the games still to do (the running one and the queued ones); eta is about how many seconds they take, left
// out until the engine's speed is known.

var (
	errStale        = msg.New("server.analysis.stale", "This game's analysis is out of date: analyse it again.")
	errWantAnalyse  = errExpected.With("example", `{"preset": "standard"}`)
	errWantAll      = errExpected.With("example", `{"ids": ["game-id"], "preset": "standard"}`)
	errAllParameter = msg.New("server.analysis.parameter", "{name} must be a word or a number.")
	errAllIDs       = msg.New("server.analysis.ids", "The ticked games must be a list of game ids.")
	errTooMany      = msg.New("server.analysis.tooMany", "Analyse at most {max} games at a time.")
)

// maxAnalyseIDs is how many ticked games one request may name (the Library's limit for Analyse all selected).
const maxAnalyseIDs = 100

// newQueue makes the server's analysis queue.
func (s *Server) newQueue() *analysis.Queue {
	return analysis.NewQueue(analysis.QueueOptions{
		Engine:  workEngine{m: s.engine, bot: &s.bot},
		Ready:   s.analysisReady,
		Load:    s.loadForAnalysis,
		Save:    s.saveAnalysis,
		Gate:    s.bot.wait,
		OnEvent: s.analysisEvent,
		OnQueue: s.queueEvent,
		Plies:   s.pliesOf,
	})
}

// pliesOf is a game's half-moves from the index, 0 when it isn't there. The queue calls it with its lock held: the
// index never calls the queue (its callbacks run without its lock).
func (s *Server) pliesOf(id string) int {
	if row, ok := s.index.Get(id); ok {
		return row.Plies
	}
	return 0
}

// workEngine is the engine's work process as the analysis package sees it. Each search gives way to the bot and to a
// Lichess game in progress: one that comes in during it stops it, and it's searched again once the gate is free
// (gate.search).
type workEngine struct {
	m   *engine.Manager
	bot *gate
}

func (w workEngine) Search(ctx context.Context, req analysis.Request) (analysis.Result, error) {
	var res engine.Result
	err := w.bot.search(ctx, func(ctx context.Context) error {
		var err error
		res, err = w.m.Search(ctx, engine.Request{
			FEN: req.Start, Moves: req.Moves, Limits: engine.Limits{Nodes: req.Nodes}, MultiPV: req.MultiPV, NewGame: req.NewGame,
		})
		return err
	})
	if err != nil {
		return analysis.Result{}, err
	}
	out := analysis.Result{Lines: make([]analysis.EngineLine, 0, len(res.Info.Lines))}
	for _, l := range res.Info.Lines {
		out.Lines = append(out.Lines, analysis.EngineLine{MultiPV: l.MultiPV, Depth: l.Depth, PV: l.PV, CP: l.CP, Mate: l.Mate})
	}
	return out, nil
}

// analysisReady is the engine's name when it can analyse now, else why not.
func (s *Server) analysisReady() (string, error) {
	switch st := s.engine.Status(); st.State {
	case "ready":
		return s.engineName(), nil
	case "installing":
		return "", engine.ErrBusy
	case "broken":
		if st.Err != nil {
			return "", st.Err
		}
		return "", errCantStart.With()
	}
	return "", engine.ErrNotInstalled
}

// loadForAnalysis is a game's start and mainline, checked as the engine's positions are (rule 34). A file that
// can't be read as a game to analyse (its moves or its start refused) is marked in the index, so auto-analyse and
// Analyse all selected leave it alone until it changes.
func (s *Server) loadForAnalysis(id string) (analysis.Game, error) {
	gone := func(err error) error {
		if errors.Is(err, store.ErrNotFound) {
			return errors.Join(analysis.ErrGone, err)
		}
		return err
	}
	f, err := s.store.StatGame(id)
	if err != nil {
		return analysis.Game{}, gone(err)
	}
	b, err := s.store.ReadGame(id)
	if err != nil {
		return analysis.Game{}, gone(err)
	}
	g, err := parseFirst(b)
	if err == nil && g.Start != pgn.StartFEN {
		if _, ferr := pgn.CheckFEN(g.Start); ferr != nil {
			err = errStart.With("why", ferr)
		}
	}
	if err != nil {
		s.index.MarkUnanalysable(id, f)
		return analysis.Game{}, err
	}
	return analysis.FromPGN(g), nil
}

func (s *Server) saveAnalysis(id string, a *analysis.Analysis) error {
	if err := s.store.WriteAnalysis(id, a); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return errors.Join(analysis.ErrGone, err)
		}
		return err
	}
	s.index.Refresh(id)
	return nil
}

// parseGame reads and parses game id (its first game).
func (s *Server) parseGame(id string) (*pgn.Game, error) {
	b, err := s.store.ReadGame(id)
	if err != nil {
		return nil, err
	}
	return parseFirst(b)
}

// parseFirst parses a game file's text (its first game).
func parseFirst(b []byte) (*pgn.Game, error) {
	games, errs := pgn.Parse(string(b))
	if len(games) == 0 {
		if len(errs) > 0 {
			return nil, errUnreadable.With("why", errs[0])
		}
		return nil, errNoGameInFile.With()
	}
	return games[0], nil
}

// analysisEvent tells every window about one game's analysis (called with the queue's lock held: only the hub).
func (s *Server) analysisEvent(e analysis.Event) {
	m := map[string]any{"t": "analysis", "id": e.ID, "state": e.State, "ply": e.Ply, "plies": e.Plies, "preset": e.Preset}
	if e.State == analysis.StateRunning {
		m["points"] = e.Points
	}
	if e.Err != nil {
		m["error"] = s.say(e.Err)
	}
	s.hub.broadcastJSON(m)
}

func (s *Server) queueEvent(st analysis.State) {
	m := map[string]any{"t": "queue", "running": st.Running, "queuedCount": len(st.Queued), "auto": st.Auto, "left": st.Left}
	if st.ETA > 0 {
		m["eta"] = st.ETA
	}
	if st.Paused != "" {
		m["paused"] = st.Paused // why the queue waits (fairplay: a Lichess game in progress)
	}
	s.hub.broadcastQueue(m)
}

// gate lets the bot's move and the fair-play lock go first. While one is being searched, or a Lichess game is in
// progress, the analysis queue waits before its next search, and a search that comes in during an analysis search
// stops it (UCI stop): what goes first waits only for the engine's stop → bestmove round trip, not for the rest of a
// search that may be millions of nodes long (Deep). The stopped position is searched again from the start once the
// gate is free; what the stopped search found is dropped.
type gate struct {
	mu       sync.Mutex
	n        int
	free     chan struct{} // closed when n is back to 0
	searches map[int]context.CancelCauseFunc
	next     int
}

// errGiveWay is the cause an analysis search is stopped with when the bot's move or a Lichess game in progress needs
// the engine first.
var errGiveWay = errors.New("server: the analysis search gave way to the bot's move or a Lichess game")

func (g *gate) enter() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.n == 0 {
		g.free = make(chan struct{})
	}
	g.n++
	for _, stop := range g.searches {
		stop(errGiveWay)
	}
}

// search runs fn, one analysis search, when nothing goes first. A bot move or a Lichess game that comes in while fn
// runs cancels fn's ctx (which stops the engine's search); fn is then run again from the start once the gate is free.
// It returns fn's error, or ctx's when ctx ends while waiting.
func (g *gate) search(ctx context.Context, fn func(ctx context.Context) error) error {
	for {
		if err := g.wait(ctx); err != nil {
			return err
		}
		g.mu.Lock()
		if g.n > 0 { // the bot's move or a Lichess game came in since wait returned
			g.mu.Unlock()
			continue
		}
		sctx, cancel := context.WithCancelCause(ctx)
		if g.searches == nil {
			g.searches = map[int]context.CancelCauseFunc{}
		}
		g.next++
		key := g.next
		g.searches[key] = cancel
		g.mu.Unlock()

		err := fn(sctx)

		g.mu.Lock()
		delete(g.searches, key)
		g.mu.Unlock()
		gaveWay := err != nil && ctx.Err() == nil && errors.Is(context.Cause(sctx), errGiveWay)
		cancel(nil)
		if !gaveWay {
			return err
		}
	}
}

func (g *gate) exit() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.n--
	if g.n == 0 {
		close(g.free)
	}
}

func (g *gate) wait(ctx context.Context) error {
	g.mu.Lock()
	if g.n == 0 {
		g.mu.Unlock()
		return nil
	}
	free := g.free
	g.mu.Unlock()
	select {
	case <-free:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// preset is a request's preset, or the settings' when it names none.
func (s *Server) preset(p string) (string, bool) {
	if p == "" {
		return s.store.Settings().AnalysisPreset, true
	}
	_, ok := analysis.Presets[p]
	return p, ok
}

// apiAnalyse starts one game now (Analyse game, Analyse now): the game being analysed goes back in the queue, behind
// it. 202 {queued, position}.
func (s *Server) apiAnalyse(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Preset string `json:"preset"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errWantAnalyse)
		return
	}
	preset, ok := s.preset(body.Preset)
	if !ok {
		s.fail(w, http.StatusBadRequest, analysis.ErrPreset)
		return
	}
	if _, err := s.store.StatGame(id); err != nil {
		s.storeError(w, err)
		return
	}
	if !s.engineReady(w) {
		return
	}
	pos, _ := s.queue.Now(id, preset)
	writeJSON(w, http.StatusAccepted, map[string]any{"queued": true, "position": pos})
}

func (s *Server) apiCancelAnalyse(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := store.CheckID(id); err != nil {
		s.storeError(w, err)
		return
	}
	s.queue.Cancel(id)
	w.WriteHeader(http.StatusNoContent)
}

// analyseAllKeys are the fields POST /api/analyse-all accepts: the library's filters (the names index.ParseQuery
// reads), preset and ids. Keep them in step with index/query.go.
var analyseAllKeys = map[string]bool{
	"q": true, "player": true, "colour": true, "result": true, "speed": true, "eco": true,
	"source": true, "owner": true, "opening": true, "from": true, "to": true, "sort": true,
	"analysed": true, "label": true, "favourite": true, "limit": true, "offset": true,
	"preset": true, "ids": true,
}

// apiAnalyseAll queues the games ticked in the table (ids: a list of game ids, at least one and at most
// maxAnalyseIDs) that match the library's filters (the body's, as GET /api/library takes them) and have no analysis,
// or a stale one, in the table's order, leaving out games that can't be analysed: {queued: n}. The ids are required:
// nothing queues a whole filter in one go.
func (s *Server) apiAnalyseAll(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errWantAll)
		return
	}
	v := url.Values{}
	preset := ""
	var only map[string]bool // the ticked games
	for k, val := range body {
		if !analyseAllKeys[k] {
			s.fail(w, http.StatusBadRequest, errAllParameter.With("name", k))
			return
		}
		if k == "ids" {
			list, ok := val.([]any)
			if !ok {
				s.fail(w, http.StatusBadRequest, errAllIDs.With())
				return
			}
			if len(list) > maxAnalyseIDs {
				s.fail(w, http.StatusBadRequest, errTooMany.With("max", maxAnalyseIDs))
				return
			}
			only = make(map[string]bool, len(list))
			for _, x := range list {
				id, ok := x.(string)
				if !ok {
					s.fail(w, http.StatusBadRequest, errAllIDs.With())
					return
				}
				only[id] = true
			}
			continue
		}
		var str string
		switch x := val.(type) {
		case string:
			str = x
		case float64:
			str = strconv.FormatFloat(x, 'f', -1, 64)
		case nil:
			continue
		default:
			s.fail(w, http.StatusBadRequest, errAllParameter.With("name", k))
			return
		}
		if k == "preset" {
			preset = str
			continue
		}
		v.Set(k, str)
	}
	preset, ok := s.preset(preset)
	if !ok {
		s.fail(w, http.StatusBadRequest, analysis.ErrPreset)
		return
	}
	q, err := index.ParseQuery(v)
	if err != nil {
		s.fail(w, http.StatusBadRequest, err)
		return
	}
	if len(only) == 0 {
		s.fail(w, http.StatusBadRequest, errAllIDs.With())
		return
	}
	if !s.engineReady(w) {
		return
	}
	q.Names = s.store.Settings().Names
	var ids []string
	for _, row := range s.index.Match(q) {
		if !row.Analysed && !row.Unanalysable && only[row.ID] {
			ids = append(ids, row.ID)
		}
	}
	writeJSON(w, http.StatusOK, map[string]int{"queued": s.queue.AddMany(ids, preset, false)})
}

func (s *Server) apiQueue(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.queue.State())
}

func (s *Server) apiCancelQueue(w http.ResponseWriter, r *http.Request) {
	s.queue.CancelAll()
	w.WriteHeader(http.StatusNoContent)
}

// apiGamePGN is the game's file as saved, or with ?annotated=1 the mainline annotated from its analysis, as a
// download.
func (s *Server) apiGamePGN(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	b, err := s.store.ReadGame(id)
	if err != nil {
		s.storeError(w, err)
		return
	}
	text := string(b)
	if v := r.URL.Query().Get("annotated"); v != "" && v != "0" && v != "false" {
		g, err := s.parseGame(id)
		if err != nil {
			s.fail(w, http.StatusUnprocessableEntity, err)
			return
		}
		a, err := s.store.ReadAnalysis(id)
		if err != nil {
			s.storeError(w, err)
			return
		}
		if !a.Fresh(analysis.FromPGN(g)) {
			s.fail(w, http.StatusConflict, errStale.With())
			return
		}
		if text, err = analysis.Annotate(g, a, s.words()); err != nil {
			s.fail(w, http.StatusUnprocessableEntity, errUnreadable.With("why", err))
			return
		}
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s.pgn"`, id)) // ids are [A-Za-z0-9_-]
	w.Header().Set("Cache-Control", "no-store")
	w.Write([]byte(text))
}

// autoReady reports whether auto-analyse may queue games now: it's on, and the engine is ready (it never installs
// one), and gives the preset.
func (s *Server) autoReady() (string, bool) {
	set := s.store.Settings()
	if !set.AutoAnalyse || s.engine.Status().State != "ready" {
		return "", false
	}
	return set.AnalysisPreset, true
}

// autoAnalyse queues the games among ids that have no (fresh) analysis, at the back, as auto jobs, and says how many
// it queued.
func (s *Server) autoAnalyse(ids []string) int {
	preset, ok := s.autoReady()
	if !ok {
		return 0
	}
	var todo []string
	for _, id := range ids {
		if row, ok := s.index.Get(id); ok && !row.Analysed && !row.Unanalysable {
			todo = append(todo, id)
		}
	}
	return s.queue.AddMany(todo, preset, true)
}

// AutoAnalyseAll queues every game without a (fresh) analysis that can be analysed (Analysed "no" leaves out the
// unanalysable), newest first, when auto-analyse is on and the engine
// is ready: at start-up, when the engine becomes ready and when auto-analyse is turned on. Synced games are left
// out: a synced account can bring 10k+ games, days of work for the engine. A sync queues its own newest few, and
// Analyse all selected (with the Source filter, 100 at a time) does the rest when asked.
func (s *Server) AutoAnalyseAll() {
	preset, ok := s.autoReady()
	if !ok {
		return
	}
	var ids []string
	for _, r := range s.index.Match(index.Query{Analysed: "no", Sort: "-date"}) {
		if !synced(r.Source) {
			ids = append(ids, r.ID)
		}
	}
	s.queue.AddMany(ids, preset, true)
}

// autoAnalyseFound is autoAnalyse for the games the index watcher finds: those dropped in by hand. A synced game it
// catches between being saved and indexed is the sync's to queue (or not).
func (s *Server) autoAnalyseFound(ids []string) {
	var mine []string
	for _, id := range ids {
		if row, ok := s.index.Get(id); ok && !synced(row.Source) {
			mine = append(mine, id)
		}
	}
	s.autoAnalyse(mine)
}

func synced(source string) bool { return source == "lichess" || source == "chesscom" }

// gameAnalysis is the game payload's analysis: the saved one when it is of this mainline, else null (stale when
// there is one of another mainline).
func (s *Server) gameAnalysis(id string, g *pgn.Game) (*analysis.Analysis, bool) {
	a, err := s.store.ReadAnalysis(id)
	if err != nil {
		return nil, false
	}
	if !a.Fresh(analysis.FromPGN(g)) {
		return nil, true
	}
	return a, false
}
