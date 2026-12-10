package server

import (
	"errors"
	"net/http"
	"os"
	"sync"
	"time"

	"ericscastle/internal/chesscom"
	"ericscastle/internal/lichess"
	"ericscastle/internal/store"
	"ericscastle/internal/syncer"
	"ericscastle/internal/useragent"
)

// Lichess and Chess.com sync (M5): the players' routes, the syncer's clients and the WebSocket's sync message.
//
//	server → client  {t:"sync", site, name, state, added, seen, skipped, latest?, month?, months?, waitUntil?, error?,
//	                  started?, finished?, auto?}   (syncer.State) at most syncRate a second per player, the final one
//	                  always; auto is set on a sync the poll started (see below), which the page keeps quiet about
//
// A player's Auto ("Auto-sync" for Lichess, "Sync when the app starts" for Chess.com) syncs them when the app starts
// (StartAutoSync) and, for Lichess only, polls them while it runs: every autoEvery (a minute) a tick queues the
// sync of each Auto Lichess player, unless a Lichess sync is queued, running (a 429's wait included) or held
// already (syncer.Poll). A Lichess sync from the cursor is one cheap request when nothing is new. Chess.com's public
// API changes a month's archive now and then and isn't to be asked every minute, so its players aren't polled.

// syncRate is how many sync messages a second a player's sync sends at most.
const syncRate = 4

// autoEvery is how often the poll looks for new games of the Lichess players with Auto on (Server.autoEvery; the
// e2e tests shorten it with ERICSCASTLE_AUTOSYNC_EVERY, a Go duration).
const autoEvery = time.Minute

// Sites are where the clients go: "" for Lichess's and Chess.com's own addresses. The e2e tests point them at a
// fake (ERICSCASTLE_LICHESS_URL, ERICSCASTLE_CHESSCOM_URL, ERICSCASTLE_EXPLORER_URL, ERICSCASTLE_TABLEBASE_URL, ERICSCASTLE_WIKIBOOKS_URL).
type Sites struct {
	Lichess   string // lichess.Client.BaseURL, like https://lichess.org
	ChessCom  string // chesscom.Client.Base, like https://api.chess.com/pub
	Explorer  string // explorer.Client.Base, like https://explorer.lichess.ovh
	Tablebase string // tablebase.Client.Base, like https://tablebase.lichess.ovh
	Wikibooks string // wikibooks.Client.Base, like https://en.wikibooks.org
}

// UseSites sets where the syncs go. Call it before serving.
func (s *Server) UseSites(sites Sites) { s.sites = sites }

var (
	errWantPlayer = errExpected.With("example", `{"site": "lichess", "name": "DrNykterstein"}`)
	errWantAuto   = errExpected.With("example", `{"auto": true}`)
)

// newSyncer makes the server's syncer. Its clients are made per sync, so each request carries the contact address
// as it is in the settings at the time.
func (s *Server) newSyncer() *syncer.Syncer {
	s.newLichess = func(onWait func(time.Duration)) syncer.Lichess {
		tok := s.lichessToken()
		return authLichess{s: s, token: tok, inner: &lichess.Client{BaseURL: s.sites.Lichess, UserAgent: s.userAgent(), Token: tok, OnWait: onWait}}
	}
	// Chess.com's client waits out its 429s itself (a few seconds) and doesn't say so.
	s.newChessCom = func(func(time.Duration)) syncer.ChessCom {
		return &chesscom.Client{Base: s.sites.ChessCom, UserAgent: s.userAgent()}
	}
	s.syncSends = newThrottle(time.Second/syncRate, s.sendSync)
	return syncer.New(syncer.Options{
		Store: s.store,
		Clients: syncer.Clients{ // looked up as they're called, so tests can swap in fakes
			Lichess:  func(w func(time.Duration)) syncer.Lichess { return s.newLichess(w) },
			ChessCom: func(w func(time.Duration)) syncer.ChessCom { return s.newChessCom(w) },
		},
		Added:   func(id, text string) { s.addedGame(id, text) },
		Analyse: func(ids []string) { s.autoAnalyse(ids) },
		OnState: func(st syncer.State) {
			s.syncSends.put(st.Site+"/"+st.Name, st, st.Final())
			if st.Final() && st.Site == store.Lichess && st.Added > 0 {
				s.live.syncAdded(st.Name) // a website game the event stream didn't report
			}
		},
	})
}

func (s *Server) userAgent() string { return useragent.String(s.version, s.store.Settings().Contact) }

// addedGame puts a just-saved game in the index: the parsed game when its text parses, else just its id (the
// watcher will find the file either way).
func (s *Server) addedGame(id, text string) {
	if g, err := parseFirst([]byte(text)); err == nil {
		s.index.RefreshGame(id, g)
	} else {
		s.index.Refresh(id)
	}
}

// syncView is a sync state as the API and the WebSocket give it: the error said in the app's language now.
type syncView struct {
	syncer.State
	Error string `json:"error,omitempty"`
}

func (s *Server) syncView(st syncer.State) *syncView {
	v := &syncView{State: st}
	if st.Err != nil {
		v.Error = s.say(st.Err)
	}
	return v
}

func (s *Server) sendSync(v any) {
	st := v.(syncer.State)
	s.hub.broadcastJSON(struct {
		T string `json:"t"`
		*syncView
	}{"sync", s.syncView(st)})
}

// playerView is a listed player with their sync (null when there's been none since the app started).
type playerView struct {
	store.Player
	Sync *syncView `json:"sync"`
}

func (s *Server) playerView(p store.Player) playerView {
	v := playerView{Player: p}
	if st, ok := s.sync.State(p.Site, p.Name); ok {
		v.Sync = s.syncView(st)
	}
	return v
}

func (s *Server) playerViews() ([]playerView, error) {
	players, err := s.store.Players()
	if err != nil {
		return nil, err
	}
	out := make([]playerView, len(players))
	for i, p := range players {
		out[i] = s.playerView(p)
	}
	return out, nil
}

func (s *Server) apiPlayers(w http.ResponseWriter, r *http.Request) {
	views, err := s.playerViews()
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"players": views})
}

// apiAddPlayer lists a player after asking their site about them (they exist; their spelling and ratings), and
// starts their first sync. auto (synced when the app starts, a Lichess player's every minute too) is true unless the body says otherwise.
func (s *Server) apiAddPlayer(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Site string `json:"site"`
		Name string `json:"name"`
		Auto *bool  `json:"auto"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errWantPlayer)
		return
	}
	if err := s.store.CheckNewPlayer(body.Site, body.Name); err != nil {
		s.storeError(w, err)
		return
	}
	p, err := s.sync.Lookup(r.Context(), body.Site, body.Name)
	switch {
	case errors.Is(err, syncer.ErrNoPlayer):
		s.fail(w, http.StatusNotFound, err)
		return
	case err != nil:
		s.fail(w, http.StatusBadGateway, err)
		return
	}
	p.Auto = body.Auto == nil || *body.Auto
	if err := s.addPlayer(p); err != nil {
		s.storeError(w, err)
		return
	}
	p, err = s.store.Player(p.Site, p.Name)
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, s.playerView(p))
}

// pathPlayer is the listed player the path names ({site}/{name}, the name in any case).
func (s *Server) pathPlayer(w http.ResponseWriter, r *http.Request) (store.Player, bool) {
	p, err := s.store.Player(r.PathValue("site"), r.PathValue("name"))
	if err != nil {
		s.storeError(w, err)
		return p, false
	}
	return p, true
}

// apiRemovePlayer takes a player off the list and cancels their sync; the games stay.
func (s *Server) apiRemovePlayer(w http.ResponseWriter, r *http.Request) {
	p, ok := s.pathPlayer(w, r)
	if !ok {
		return
	}
	s.sync.Forget(p.Site, p.Name)
	if err := s.store.RemovePlayer(p.Site, p.Name); err != nil {
		s.storeError(w, err)
		return
	}
	if err := s.index.LoadMeta(); err != nil { // their games can be deleted now
		s.storeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// apiPatchPlayer turns a player's Auto (sync when the app starts; and every minute, for Lichess's) on or off: {"auto": bool}.
func (s *Server) apiPatchPlayer(w http.ResponseWriter, r *http.Request) {
	p, ok := s.pathPlayer(w, r)
	if !ok {
		return
	}
	var body struct {
		Auto *bool `json:"auto"`
	}
	if err := decodeBody(w, r, &body); err != nil || body.Auto == nil {
		s.bodyError(w, err, errWantAuto)
		return
	}
	p, err := s.store.UpdatePlayer(p.Site, p.Name, func(p *store.Player) { p.Auto = *body.Auto })
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s.playerView(p))
}

// StartAutoSync queues the sync of every player whose games are synced when the app starts (Auto), in the list's
// order, and starts the poll of the Lichess ones (pollAuto). The program calls it once the index is loaded and the
// server is serving; Close stops the poll.
func (s *Server) StartAutoSync() error {
	players, err := s.store.Players()
	if err != nil {
		return err
	}
	for _, p := range players {
		if p.Auto {
			if _, err := s.sync.Start(p.Site, p.Name); err != nil && !errors.Is(err, store.ErrNotFound) {
				return err
			}
		}
	}
	s.pollOnce.Do(func() {
		s.pollWG.Add(1)
		go s.pollAuto()
	})
	return nil
}

// pollAuto ticks every autoEvery until Close: each tick asks the syncer to queue the Lichess players with Auto on
// (quietly: their syncs say Auto). A tick that fails (the store) is skipped.
func (s *Server) pollAuto() {
	defer s.pollWG.Done()
	tk := time.NewTicker(s.autoEvery)
	defer tk.Stop()
	for {
		select {
		case <-s.pollStop:
			return
		case <-tk.C:
			_, _ = s.sync.Poll(store.Lichess)
		}
	}
}

// stopPoll ends the poll and waits for it. Close calls it first, before the syncer stops taking syncs.
func (s *Server) stopPoll() {
	s.pollClose.Do(func() { close(s.pollStop) })
	s.pollWG.Wait()
}

// autoInterval is the poll's interval: the ERICSCASTLE_AUTOSYNC_EVERY the e2e tests set, else autoEvery.
func autoInterval() time.Duration {
	if d, err := time.ParseDuration(os.Getenv("ERICSCASTLE_AUTOSYNC_EVERY")); err == nil && d > 0 {
		return d
	}
	return autoEvery
}

func (s *Server) apiSyncPlayer(w http.ResponseWriter, r *http.Request) {
	p, ok := s.pathPlayer(w, r)
	if !ok {
		return
	}
	st, err := s.sync.Start(p.Site, p.Name)
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusAccepted, s.syncView(st))
}

func (s *Server) apiCancelSync(w http.ResponseWriter, r *http.Request) {
	p, ok := s.pathPlayer(w, r)
	if !ok {
		return
	}
	s.sync.Cancel(p.Site, p.Name)
	w.WriteHeader(http.StatusNoContent)
}

// apiSyncAll queues every player's sync, in the list's order (one already queued or running keeps its place).
func (s *Server) apiSyncAll(w http.ResponseWriter, r *http.Request) {
	players, err := s.store.Players()
	if err != nil {
		s.storeError(w, err)
		return
	}
	for _, p := range players {
		if _, err := s.sync.Start(p.Site, p.Name); err != nil && !errors.Is(err, store.ErrNotFound) { // removed meanwhile
			s.storeError(w, err)
			return
		}
	}
	views, err := s.playerViews()
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"players": views})
}

// throttle passes on each key's newest value at most once every gap. A final value goes at once, and drops any
// still waiting for that key, so the last one sent is always the last one put.
type throttle struct {
	gap  time.Duration
	send func(v any)

	// send runs with mu held (and, for a put, the syncer's lock): sync states and the search's words go out in the
	// order they happened, which the UI and the tests rely on. send must not call back into the syncer.
	mu   sync.Mutex
	keys map[string]*throttled
}

type throttled struct {
	last    time.Time
	pending any
	timer   *time.Timer
}

func newThrottle(gap time.Duration, send func(v any)) *throttle {
	return &throttle{gap: gap, send: send, keys: map[string]*throttled{}}
}

// put hands over key's newest value v (final: the last there will be for a while).
func (t *throttle) put(key string, v any, final bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	k := t.keys[key]
	if k == nil {
		k = &throttled{}
		t.keys[key] = k
	}
	wait := t.gap - time.Since(k.last)
	if final || wait <= 0 {
		if k.timer != nil {
			k.timer.Stop()
			k.timer = nil
		}
		k.pending = nil
		k.last = time.Now()
		t.send(v)
		if final {
			delete(t.keys, key)
		}
		return
	}
	k.pending = v
	if k.timer == nil {
		k.timer = time.AfterFunc(wait, func() { t.flush(key, k) })
	}
}

// flush sends k's waiting value, unless a final one has gone since (or a newer timer took over).
func (t *throttle) flush(key string, k *throttled) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.keys[key] != k || k.pending == nil {
		return
	}
	v := k.pending
	k.pending, k.timer, k.last = nil, nil, time.Now()
	t.send(v)
}
