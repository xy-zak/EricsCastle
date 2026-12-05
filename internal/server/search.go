package server

import (
	"errors"
	"net/http"
	"strconv"
	"time"

	"ericscastle/internal/index"
	"ericscastle/internal/msg"
	"ericscastle/internal/search"
	"ericscastle/internal/store"
	"ericscastle/internal/syncer"
)

// The game search (the Explorer's Other games): its routes and the WebSocket's search message.
//
//	server → client  {t:"search", id, params, state, scanned, matched, reached?, months?, capped?, paused?,
//	                  waitUntil?, error?, started?, finished?}   (search.State) at most syncRate a second, the final
//	                  one always; the browser fetches new results with GET /api/search?offset=<how many it has>

var (
	errWantSearch   = errExpected.With("example", `{"site": "lichess", "user": "DrNykterstein"}`)
	errNotFound     = msg.New("server.search.notFound", "That game isn't among the search's results.")
	errSearchOffset = msg.New("server.search.offset", "offset must be a whole number, 0 or more.")
)

// newSearcher makes the server's searcher: the sync's clients, holding the sync's sites.
func (s *Server) newSearcher() *search.Searcher {
	s.searchSends = newThrottle(time.Second/syncRate, s.sendSearch)
	return search.New(search.Options{
		Store: s.store,
		Clients: syncer.Clients{
			Lichess:  func(w func(time.Duration)) syncer.Lichess { return s.newLichess(w) },
			ChessCom: func(w func(time.Duration)) syncer.ChessCom { return s.newChessCom(w) },
		},
		Hold:       s.sync.Hold,
		Paused:     s.sync.Paused,
		Explorer:   s.searchExplorer,
		MastersPGN: s.searchMastersPGN,
		OnState:    func(st search.State) { s.searchSends.put("search", st, st.Final()) },
	})
}

// searchView is a search state as the API and the WebSocket give it: the error said in the app's language now.
type searchView struct {
	search.State
	Error string `json:"error,omitempty"`
}

func (s *Server) searchView(st search.State) *searchView {
	v := &searchView{State: st}
	if st.Err != nil {
		v.Error = s.say(st.Err)
	}
	return v
}

func (s *Server) sendSearch(v any) {
	s.hub.broadcastJSON(struct {
		T string `json:"t"`
		*searchView
	}{"search", s.searchView(v.(search.State))})
}

func (s *Server) apiStartSearch(w http.ResponseWriter, r *http.Request) {
	var p search.Params
	if err := decodeBody(w, r, &p); err != nil {
		s.bodyError(w, err, errWantSearch)
		return
	}
	st, err := s.search.Start(p)
	switch {
	case errors.Is(err, store.ErrInvalid):
		s.fail(w, http.StatusBadRequest, err)
		return
	case err != nil: // shutting down
		s.fail(w, http.StatusServiceUnavailable, err)
		return
	}
	writeJSON(w, http.StatusAccepted, s.searchView(st))
}

// apiGetSearch is the newest search (null before the first) and its results from ?offset= on, newest first.
func (s *Server) apiGetSearch(w http.ResponseWriter, r *http.Request) {
	offset := 0
	if v := r.URL.Query().Get("offset"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			s.fail(w, http.StatusBadRequest, errSearchOffset.With())
			return
		}
		offset = n
	}
	st, results, ok := s.search.Get(offset)
	// a result's row is marked as the library's rows are: whose game it is, and your side
	names := s.store.Settings().Names
	for i := range results {
		index.Mark(&results[i].Row, names)
	}
	var view *searchView
	if ok {
		view = s.searchView(st)
	}
	writeJSON(w, http.StatusOK, map[string]any{"search": view, "results": results})
}

func (s *Server) apiStopSearch(w http.ResponseWriter, r *http.Request) {
	s.search.Stop()
	w.WriteHeader(http.StatusNoContent)
}

// apiSearchGame is a game the search found, as GET /api/games/{id} gives a library game.
func (s *Server) apiSearchGame(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	text, res, ok := s.search.Game(id)
	if !ok {
		s.fail(w, http.StatusNotFound, errNotFound.With())
		return
	}
	g, ok := s.parseGameFile(w, []byte(text))
	if !ok {
		return
	}
	row := res.Row
	if lib, ok := s.index.Get(id); ok { // in the library: its favourite and the rest, as the library has them
		row = lib
	}
	writeJSON(w, http.StatusOK, s.gamePayload(id, g, row))
}

// apiSearchAdd saves games the search found to the library (one already there is seen), and hands those added to
// auto-analyse: all of them, as they were picked by hand.
func (s *Server) apiSearchAdd(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDs []string `json:"ids"`
	}
	if !s.readIDs(w, r, &body, func() []string { return body.IDs }, errWantIDs) {
		return
	}
	var added, in []string
	seen := map[string]bool{}
	var failed error
	for _, id := range body.IDs {
		text, _, ok := s.search.Game(id)
		if !ok || seen[id] {
			continue // not among the results (a new search since), or twice: passed over
		}
		err := s.store.AddGame(id, []byte(text))
		if errors.Is(err, store.ErrExists) {
			seen[id] = true
			in = append(in, id)
			continue
		} else if err != nil {
			failed = err
			break
		}
		// the text is in hand: put it in the index from that, without reading it back
		if g, err := parseFirst([]byte(text)); err == nil {
			s.index.RefreshGame(id, g)
		} else {
			s.index.Refresh(id)
		}
		added = append(added, id)
		seen[id] = true
		in = append(in, id)
	}
	s.search.MarkInLibrary(in)
	s.autoAnalyse(added)
	if failed != nil {
		s.storeError(w, failed)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"added": len(added), "seen": len(in) - len(added)})
}
