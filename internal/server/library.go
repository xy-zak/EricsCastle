package server

import (
	"net/http"
	"strings"

	"ericscastle/internal/index"
	"ericscastle/internal/msg"
	"ericscastle/internal/store"
)

// The library's list routes: its query, its suggestions and the ids of everything it matches.

func (s *Server) apiLibrary(w http.ResponseWriter, r *http.Request) {
	q, err := index.ParseQuery(r.URL.Query())
	if err != nil {
		s.fail(w, http.StatusBadRequest, err)
		return
	}
	q.Names = s.store.Settings().Names
	writeJSON(w, http.StatusOK, s.index.Query(q))
}

var errSuggestField = msg.New("server.games.suggestField", "Ask for players or openings, e.g. /api/library/suggest?field=player&q=eric.")

// apiSuggest is what the library's Player and Opening fields offer as you type: ?field=player|opening&q=…
func (s *Server) apiSuggest(w http.ResponseWriter, r *http.Request) {
	v := r.URL.Query()
	q := strings.TrimSpace(v.Get("q"))
	switch v.Get("field") {
	case "player":
		writeJSON(w, http.StatusOK, s.index.SuggestPlayers(q, s.store.Settings().Names, index.MaxSuggestions))
	case "opening":
		writeJSON(w, http.StatusOK, s.index.SuggestOpenings(q, index.MaxSuggestions))
	default:
		s.fail(w, http.StatusBadRequest, errSuggestField.With())
	}
}

// known are the ids among ids that are games in the library, each once.
func (s *Server) known(ids []string) []string {
	var out []string
	seen := map[string]bool{}
	for _, id := range ids {
		if seen[id] || !store.ValidID(id) {
			continue
		}
		seen[id] = true
		if _, ok := s.index.Get(id); ok {
			out = append(out, id)
		} else if _, err := s.store.StatGame(id); err == nil {
			out = append(out, id)
		}
	}
	return out
}

// apiLibraryIDs is every game matching the library's filters, in its sort, for "select all"; synced is how many
// of them can't be deleted (their account is in Live sync).
func (s *Server) apiLibraryIDs(w http.ResponseWriter, r *http.Request) {
	q, err := index.ParseQuery(r.URL.Query())
	if err != nil {
		s.fail(w, http.StatusBadRequest, err)
		return
	}
	q.Names = s.store.Settings().Names
	rows := s.index.Match(q)
	ids := make([]string, len(rows))
	synced := 0
	for i, row := range rows {
		ids[i] = row.ID
		if row.Synced {
			synced++
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ids": ids, "synced": synced})
}
