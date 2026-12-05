// The trash: the deleted games the store keeps in trash/, each by its key (the
// folder's name). GET /api/trash lists them with their headers, POST
// /api/trash/restore puts some back, and DELETE /api/trash (all) or
// /api/trash/{key} (one) removes them for good. Deleting a game
// (DELETE /api/games/{id}, POST /api/games/delete) answers with its key, so
// the UI can offer Undo.
package server

import (
	"net/http"
	"time"

	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
)

// trashItem is one deleted game as GET /api/trash gives it: its key and id,
// when it was deleted (RFC 3339), and its headers as the library reads them.
type trashItem struct {
	Key      string `json:"key"`
	ID       string `json:"id"`
	Deleted  string `json:"deleted"`
	White    string `json:"white"`
	Black    string `json:"black"`
	Date     string `json:"date"`
	Result   string `json:"result"`
	Analysed bool   `json:"analysed"`
}

var (
	errWantTrashKeys = errExpected.With("example", `{"keys": ["20261205-101500-li-abcd"]}`)
	errTrashKeys     = msg.New("server.trash.keys", "Give from 1 to {max} trash keys.").With("max", maxIDs)
)

func (s *Server) apiTrash(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListTrash()
	if err != nil {
		s.storeError(w, err)
		return
	}
	items := make([]trashItem, 0, len(list))
	for _, e := range list {
		it := trashItem{Key: e.Key, ID: e.ID, Deleted: e.Deleted.UTC().Format(time.RFC3339), Analysed: e.Analysed}
		if b, err := s.store.ReadTrash(e.Key); err == nil {
			if games, _ := pgn.ParseHeaders(string(b)); len(games) > 0 {
				h := games[0].Tags
				it.White, it.Black, it.Date = h.Get("White"), h.Get("Black"), h.Get("Date")
				it.Result = games[0].Result
				if it.Result == "" {
					it.Result = h.Get("Result")
				}
			}
		}
		items = append(items, it)
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

// apiRestoreTrash puts the games in {"keys": [...]} back. Each is answered in
// restored (its id) or failed (its key and why), and a restored game is in the
// index again at once.
func (s *Server) apiRestoreTrash(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Keys []string `json:"keys"`
	}
	if err := decodeBodyLimit(w, r, &body, maxIDsBody); err != nil {
		s.bodyError(w, err, errWantTrashKeys)
		return
	}
	if n := len(body.Keys); n == 0 || n > maxIDs {
		s.fail(w, http.StatusBadRequest, errTrashKeys)
		return
	}
	type failure struct {
		Key     string `json:"key"`
		Message string `json:"message"`
	}
	restored := []string{}
	failed := []failure{}
	for _, key := range body.Keys {
		id, err := s.store.RestoreTrash(key)
		if id != "" {
			restored = append(restored, id)
			_ = s.index.Refresh(id)
		}
		if err != nil {
			failed = append(failed, failure{Key: key, Message: s.say(err)})
		}
	}
	if len(restored) > 0 {
		if err := s.index.LoadMeta(); err != nil { // a favourite came back with its game
			s.storeError(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"restored": restored, "failed": failed})
}

func (s *Server) apiEmptyTrash(w http.ResponseWriter, r *http.Request) {
	if _, err := s.store.EmptyTrash(); err != nil {
		s.storeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) apiDeleteTrash(w http.ResponseWriter, r *http.Request) {
	if err := s.store.DeleteTrash(r.PathValue("key")); err != nil {
		s.storeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
