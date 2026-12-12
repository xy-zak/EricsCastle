// Package server is Eric's Castle's HTTP side: the embedded UI, the JSON API
// and the checks every request goes through.
package server

import (
	"context"
	"net/http"
	"runtime"
	"sync"
	"time"

	"ericscastle/internal/analysis"
	"ericscastle/internal/engine"
	"ericscastle/internal/explorer"
	"ericscastle/internal/index"
	"ericscastle/internal/msg"
	"ericscastle/internal/search"
	"ericscastle/internal/store"
	"ericscastle/internal/study"
	"ericscastle/internal/syncer"
	"ericscastle/internal/tablebase"
	"ericscastle/internal/update"
	"ericscastle/internal/wikibooks"
	"ericscastle/web"
)

// Server serves the app. It asks the store for anything on disk, the index
// for the library list and the engine manager for anything Stockfish does;
// game analysis runs in its queue (analysis.Queue) on the engine's work process.
type Server struct {
	store       *store.Store
	index       *index.Index
	engine      *engine.Manager
	queue       *analysis.Queue // game analysis on the work engine
	bot         gate            // a bot move being searched: the queue waits
	hub         *hub
	engineMu    sync.Mutex
	engineState string // the engine's last state seen by EngineStatus
	version     string
	handler     http.Handler
	allowed     map[string]bool // extra Host names guard accepts (AllowHosts), normalised by hostName

	sync        *syncer.Syncer // Lichess and Chess.com syncs (sync.go)
	syncSends   *throttle      // the sync messages, at most syncRate a second per player
	sites       Sites
	autoEvery   time.Duration // the poll's interval (sync.go); tests shorten it
	pollStop    chan struct{} // closed by Close: the poll ends
	pollOnce    sync.Once
	pollClose   sync.Once
	pollWG      sync.WaitGroup
	newLichess  func(onWait func(time.Duration)) syncer.Lichess
	newChessCom func(onWait func(time.Duration)) syncer.ChessCom

	pending *pendingAuths // Lichess sign-ins waiting for their callback (auth.go)
	authMu  sync.Mutex    // serialises marking the sign-in invalid

	search      *search.Searcher // the game search (search.go)
	searchSends *throttle        // its messages, at most syncRate a second

	explorer *explorer.Cache // the opening explorer's answers, in memory and on disk (explorer.go)

	live *live // the Lichess event stream and the games in progress it locks the aids for (live.go)

	boards *boards // the live games: their streams, states and actions (board.go)

	challenges *challenges // the challenge lobby: challenges, the seek, open challenges (challenge.go)

	cards *cardCache // what the player cards were told, for a while (playercard.go)

	shelf *study.Shelf // the Study tab's shelf, loaded on its first use (study.go)

	tablebase *tablebase.Cache // the endgame tablebase's answers, in memory and on disk for good (tablebase.go)

	wikibooks *wikibooks.Cache // Wikibooks' Chess Opening Theory pages, in memory and on disk for 30 days (wikibooks.go)

	updater      *update.Updater // the update check and install (update.go)
	updateCtx    context.Context // ends with Close: a check or a download stops
	updateCancel context.CancelFunc
	restart      chan struct{} // closed once an update is in place: the program should restart (Restarting)
	restartOnce  sync.Once
}

// New makes the server for st, its index idx and the engine eng. version is
// shown in the app and the banner. The engine's status changes should be
// passed to EngineStatus, which tells every open window.
func New(st *store.Store, idx *index.Index, eng *engine.Manager, version string) *Server {
	s := &Server{store: st, index: idx, engine: eng, version: version, engineState: eng.Status().State,
		pending:   &pendingAuths{byState: map[string]pendingAuth{}},
		autoEvery: autoInterval(), pollStop: make(chan struct{}), restart: make(chan struct{})}
	s.updateCtx, s.updateCancel = context.WithCancel(context.Background())
	s.updater = s.newUpdater()
	s.hub = newHub(eng, s.words)
	s.queue = s.newQueue()
	s.sync = s.newSyncer()
	s.search = s.newSearcher()
	s.boards = newBoards(s)
	s.live = newLive(s)
	s.challenges = newChallenges(s)
	s.cards = newCardCache()
	s.shelf = study.New(st)
	s.shelf.Catalogue = study.Catalogue()
	s.explorer = explorer.NewCache(st)
	s.tablebase = tablebase.NewCache(st)
	s.wikibooks = wikibooks.NewCache(st)
	go func() { // old answers are misses anyway; the folders would grow for ever
		_, _ = st.PruneCache("explorer", explorer.MaxAge, "pgn-") // a masters game's PGN never goes stale
		_, _ = st.PruneCache("tablebase", tablebase.PruneAge)
		_, _ = st.PruneCache("wikibooks", wikibooks.PruneAge)
	}()
	idx.OnAdded(s.autoAnalyseFound) // games the watcher finds
	s.handler = s.guard(s.routes())
	return s
}

// AllowHosts adds names (or addresses) that guard accepts in the Host header besides loopback ones: for reaching
// the server through a proxy on this computer that keeps the name it was asked for, such as Tailscale serve
// (`--allow-host zak-pi.example.ts.net`). A port in a name is ignored. Call it before serving.
func (s *Server) AllowHosts(names ...string) {
	if s.allowed == nil {
		s.allowed = map[string]bool{}
	}
	for _, n := range names {
		if h := hostName(n); h != "" {
			s.allowed[h] = true
		}
	}
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) { s.handler.ServeHTTP(w, r) }

// EngineStatus tells every open window the engine's new status (engine.Options.OnStatus). An engine that has just
// become ready starts auto-analyse.
func (s *Server) EngineStatus(st engine.Status) {
	s.hub.broadcast(st)
	s.engineMu.Lock()
	became := st.State == "ready" && s.engineState != "ready"
	s.engineState = st.State
	s.engineMu.Unlock()
	if became {
		go s.AutoAnalyseAll()
	}
}

// Close ends the search and the syncs (each saves where it got to), the analysis queue and the WebSocket connections and their live
// analyses. http.Server.Shutdown doesn't know about them (they've left HTTP behind), so the program calls this when
// it stops, before closing the engine.
func (s *Server) Close() {
	s.updateCancel() // a check or a download in progress stops (an install that has put its file in place stays done)
	s.stopPoll()     // before the syncer, so no tick queues a sync meanwhile
	s.search.Close() // first: it holds a site, which a sync may be waiting on
	s.sync.Close()
	s.queue.Close()
	s.boards.close()
	s.live.close()
	s.challenges.close()
	s.hub.close()
}

func (s *Server) routes() *http.ServeMux {
	m := http.NewServeMux()
	m.HandleFunc("GET /{$}", s.serveIndex)
	m.Handle("GET /static/", http.StripPrefix("/static/", s.staticHandler()))

	m.HandleFunc("GET /api/update", s.apiUpdate)
	m.HandleFunc("POST /api/update/check", s.apiUpdateCheck)
	m.HandleFunc("POST /api/update/install", s.apiUpdateInstall)
	m.HandleFunc("GET /api/info", s.apiInfo)
	m.HandleFunc("GET /api/settings", s.apiGetSettings)
	m.HandleFunc("PATCH /api/settings", s.apiPatchSettings)
	m.HandleFunc("POST /api/data/reveal", s.apiRevealData)

	m.HandleFunc("GET /api/library", s.apiLibrary)
	m.HandleFunc("GET /api/library/suggest", s.apiSuggest)
	m.HandleFunc("GET /api/library/ids", s.apiLibraryIDs)
	m.HandleFunc("POST /api/games/import", s.apiImport)
	m.HandleFunc("POST /api/games/favourite", s.apiFavourite)
	m.HandleFunc("POST /api/games/delete", s.apiDeleteGames)
	m.HandleFunc("GET /api/trash", s.apiTrash)
	m.HandleFunc("POST /api/trash/restore", s.apiRestoreTrash)
	m.HandleFunc("DELETE /api/trash", s.apiEmptyTrash)
	m.HandleFunc("DELETE /api/trash/{key}", s.apiDeleteTrash)
	m.HandleFunc("GET /api/games/{id}", s.apiGetGame)
	m.HandleFunc("DELETE /api/games/{id}", s.apiDeleteGame)
	m.HandleFunc("GET /api/games/{id}/pgn", s.apiGamePGN)
	m.HandleFunc("POST /api/games/{id}/variations", s.apiAddVariation)
	m.HandleFunc("DELETE /api/games/{id}/variations/{n}", s.apiRemoveVariation)
	m.HandleFunc("POST /api/games/{id}/analyse", s.apiAnalyse)
	m.HandleFunc("DELETE /api/games/{id}/analyse", s.apiCancelAnalyse)
	m.HandleFunc("POST /api/analyse-all", s.apiAnalyseAll)
	m.HandleFunc("GET /api/analysis/queue", s.apiQueue)
	m.HandleFunc("DELETE /api/analysis/queue", s.apiCancelQueue)

	m.HandleFunc("GET /api/studies", s.apiStudies)
	m.HandleFunc("GET /api/studies/at", s.unlessLocked(s.apiStudiesAt))
	m.HandleFunc("POST /api/studies/import", s.apiStudyImport)
	m.HandleFunc("POST /api/studies/lichess", s.apiStudyLichess)
	m.HandleFunc("POST /api/studies/wikibooks", s.unlessLocked(s.apiStudyWikibooks))          // looks the position up by its moves
	m.HandleFunc("GET /api/studies/wikibooks/preview", s.unlessLocked(s.apiWikibooksPreview)) // says whether a position is theory
	m.HandleFunc("POST /api/studies/restore", s.apiStudyRestore)
	m.HandleFunc("POST /api/studies/catalogue", s.apiStudyCatalogue)
	m.HandleFunc("POST /api/studies/{id}/refresh", s.apiStudyRefresh)
	m.HandleFunc("GET /api/studies/lichess/by/{user}", s.apiStudiesByUser)
	m.HandleFunc("GET /api/studies/{id}/source", s.apiStudySource)
	m.HandleFunc("GET /api/studies/{id}", s.apiStudy)
	m.HandleFunc("PATCH /api/studies/{id}", s.apiStudyPatch)
	m.HandleFunc("DELETE /api/studies/{id}", s.apiStudyDelete)
	m.HandleFunc("GET /api/studies/{id}/chapters/{n}", s.unlessLocked(s.apiStudyChapter))
	m.HandleFunc("GET /api/studies/{id}/pgn", s.unlessLocked(s.apiStudyPGN))
	m.HandleFunc("PUT /api/studies/{id}/place", s.apiStudyPlace)
	m.HandleFunc("PUT /api/studies/{id}/notes", s.apiStudyNote)
	m.HandleFunc("DELETE /api/studies/{id}/orphans", s.apiStudyOrphans)

	m.HandleFunc("GET /api/stats/progress", s.apiProgress)
	m.HandleFunc("GET /api/openings", s.apiOpenings)
	m.HandleFunc("GET /api/openings/suggest", s.apiOpeningsSuggest)
	m.HandleFunc("GET /api/explorer", s.apiExplorer)
	m.HandleFunc("GET /api/tablebase", s.unlessLocked(s.apiTablebase))
	m.HandleFunc("GET /api/wikibooks", s.unlessLocked(s.apiWikibooks))
	m.HandleFunc("GET /api/fairplay", s.apiFairplay)
	m.HandleFunc("POST /api/lichess/handoff", s.apiLichessHandoff)
	m.HandleFunc("DELETE /api/lichess/handoff", s.apiLichessHandoffOff)
	m.HandleFunc("POST /api/lichess/handoff/sync", s.apiLichessHandoffSync)

	m.HandleFunc("POST /api/lichess/login", s.apiLichessLogin)
	m.HandleFunc("GET /auth/lichess/callback", s.authCallback)
	m.HandleFunc("GET /api/lichess/account", s.apiLichessAccount)
	m.HandleFunc("DELETE /api/lichess/account", s.apiLichessSignOut)
	m.HandleFunc("GET /api/lichess/games", s.apiLichessGames)
	m.HandleFunc("POST /api/lichess/games/{id}/{action}", s.apiLichessGameAction)
	m.HandleFunc("GET /api/lichess/challenges", s.apiLichessChallenges)
	m.HandleFunc("POST /api/lichess/seek", s.apiLichessSeek)
	m.HandleFunc("DELETE /api/lichess/seek", s.apiLichessSeekCancel)
	m.HandleFunc("POST /api/lichess/challenge", s.apiLichessChallenge)
	m.HandleFunc("POST /api/lichess/challenge/ai", s.apiLichessChallengeAI)
	m.HandleFunc("POST /api/lichess/challenge/open", s.apiLichessChallengeOpen)
	m.HandleFunc("POST /api/lichess/challenges/{id}/accept", s.apiLichessChallengeAccept)
	m.HandleFunc("POST /api/lichess/challenges/{id}/decline", s.apiLichessChallengeDecline)
	m.HandleFunc("POST /api/lichess/challenges/{id}/cancel", s.apiLichessChallengeCancel)
	m.HandleFunc("GET /api/lichess/players/{name}", s.apiLichessPlayer)
	m.HandleFunc("GET /api/lichess/players/{name}/record", s.apiLichessRecord)

	m.HandleFunc("GET /api/players", s.apiPlayers)
	m.HandleFunc("POST /api/players", s.apiAddPlayer)
	m.HandleFunc("PATCH /api/players/{site}/{name}", s.apiPatchPlayer)
	m.HandleFunc("DELETE /api/players/{site}/{name}", s.apiRemovePlayer)
	m.HandleFunc("POST /api/players/{site}/{name}/sync", s.apiSyncPlayer)
	m.HandleFunc("DELETE /api/players/{site}/{name}/sync", s.apiCancelSync)
	m.HandleFunc("POST /api/sync", s.apiSyncAll)

	m.HandleFunc("POST /api/search", s.apiStartSearch)
	m.HandleFunc("GET /api/search", s.apiGetSearch)
	m.HandleFunc("DELETE /api/search", s.apiStopSearch)
	m.HandleFunc("GET /api/search/games/{id}", s.apiSearchGame)
	m.HandleFunc("POST /api/search/add", s.apiSearchAdd)

	m.HandleFunc("GET /api/play/current", s.apiGetPlay)
	m.HandleFunc("PUT /api/play/current", s.apiPutPlay)
	m.HandleFunc("DELETE /api/play/current", s.apiDeletePlay)
	m.HandleFunc("POST /api/play/finish", s.apiFinishPlay)
	m.HandleFunc("POST /api/play/bot-move", s.apiBotMove)
	m.HandleFunc("POST /api/play/hint", s.apiHint)

	m.HandleFunc("GET /api/engine", s.apiEngine)
	m.HandleFunc("POST /api/engine/install", s.apiEngineInstall)
	m.HandleFunc("POST /api/engine/custom", s.apiEngineCustom)
	m.HandleFunc("DELETE /api/engine/custom", s.apiEngineReset)

	m.HandleFunc("GET /ws", s.serveWS)

	m.HandleFunc("/", s.notFound)
	return m
}

func (s *Server) apiInfo(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"version":   s.version,
		"data":      s.store.Root(),
		"os":        runtime.GOOS,
		"arch":      runtime.GOARCH,
		"languages": web.Languages(),
		// what Play's setup and its bot wait need, so the browser doesn't copy the range or the timing
		"bot": map[string]any{
			"minElo": store.MinElo, "maxElo": store.MaxElo,
			"waitMin": botWaitMin.Milliseconds(), "waitMax": botWaitMax.Milliseconds(), "clockShare": botClockShare,
		},
	})
}

// settings are the store's, with a language the UI has no words for (config.json edited by hand, or a language
// taken out) shown as the source language, which is what the app then speaks.
func (s *Server) settings() store.Settings {
	set := s.store.Settings()
	if !web.HasLanguage(set.Lang) {
		set.Lang = web.Source
	}
	return set
}

// lang is the language the app speaks now, and words its catalog for the server's sentences.
func (s *Server) lang() string         { return s.settings().Lang }
func (s *Server) words() msg.Words     { return web.Words(s.lang()) }
func (s *Server) say(err error) string { return sentence(msg.Say(err, s.words())) }

func (s *Server) apiGetSettings(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.settings())
}

var (
	errNoLanguage   = msg.New("server.settings.noLanguage", "There are no words for the language {lang}.")
	errWantSettings = msg.New("server.body.settings", "expected settings, e.g. {example}").With("example", `{"theme": "dark"}`)
	errDataOpen     = msg.New("server.data.open", "Couldn't open the data folder: {why}")
)

func (s *Server) apiPatchSettings(w http.ResponseWriter, r *http.Request) {
	var p store.SettingsPatch
	if err := decodeBody(w, r, &p); err != nil {
		s.bodyError(w, err, errWantSettings)
		return
	}
	if p.Lang != nil && !web.HasLanguage(*p.Lang) {
		s.fail(w, http.StatusBadRequest, errNoLanguage.With("lang", *p.Lang))
		return
	}
	set, err := s.store.UpdateSettings(p)
	if err != nil {
		s.storeError(w, err)
		return
	}
	if p.EngineThreads != nil || p.EngineHash != nil {
		s.engine.Configure(set.EngineThreads, set.EngineHash) // its OnStatus tells every window the threads and hash in use
	}
	if p.AnalysisPreset != nil {
		s.queue.SetAutoPreset(set.AnalysisPreset) // auto jobs waiting take the new depth; games asked for keep theirs
	}
	if p.AutoAnalyse != nil {
		if set.AutoAnalyse {
			s.AutoAnalyseAll()
		} else {
			s.queue.DropAuto()
		}
	}
	writeJSON(w, http.StatusOK, s.settings())
}

// apiRevealData opens the data folder in the computer's file manager.
func (s *Server) apiRevealData(w http.ResponseWriter, r *http.Request) {
	if err := OpenInOS(s.store.Root()); err != nil {
		s.fail(w, http.StatusInternalServerError, errDataOpen.With("why", err))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
