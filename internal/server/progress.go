package server

import (
	"net/http"

	"ericscastle/internal/index"
)

// apiProgress is the Progress tab's numbers: GET /api/stats/progress?account=&speed=&rated=&colour=&from=&to=&tz=.
func (s *Server) apiProgress(w http.ResponseWriter, r *http.Request) {
	q, err := index.ParseProgressQuery(r.URL.Query())
	if err != nil {
		s.fail(w, http.StatusBadRequest, err)
		return
	}
	q.Names = s.store.Settings().Names
	writeJSON(w, http.StatusOK, s.index.Progress(q))
}
