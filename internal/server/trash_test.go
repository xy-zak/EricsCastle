package server

import (
	"encoding/json"
	"net/http"
	"testing"
)

type trashAnswer struct {
	Items []struct {
		Key      string `json:"key"`
		ID       string `json:"id"`
		Deleted  string `json:"deleted"`
		White    string `json:"white"`
		Black    string `json:"black"`
		Date     string `json:"date"`
		Result   string `json:"result"`
		Analysed bool   `json:"analysed"`
	} `json:"items"`
}

func getTrash(t *testing.T, s *Server) trashAnswer {
	t.Helper()
	w := do(s, "GET", "/api/trash", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("GET /api/trash: %d %s", w.Code, w.Body)
	}
	var a trashAnswer
	json.NewDecoder(w.Body).Decode(&a)
	return a
}

func TestTrashRoutes(t *testing.T) {
	s := newTestServer(t)
	importPGN(t, s, fixture(t, "lichess.pgn"))
	const id = "li-QwErTy12"
	if w := do(s, "POST", "/api/games/favourite", `{"ids":["`+id+`"],"favourite":true}`, jsonHdr); w.Code != http.StatusOK {
		t.Fatalf("favourite: %d %s", w.Code, w.Body)
	}
	w := do(s, "DELETE", "/api/games/"+id, "", map[string]string{"Sec-Fetch-Site": "same-origin"})
	if w.Code != http.StatusOK {
		t.Fatalf("delete: %d %s", w.Code, w.Body)
	}
	var del struct {
		Trash string `json:"trash"`
	}
	json.NewDecoder(w.Body).Decode(&del)
	if del.Trash == "" {
		t.Fatal("delete answered no trash key")
	}

	tr := getTrash(t, s)
	if len(tr.Items) != 1 {
		t.Fatalf("trash = %+v", tr.Items)
	}
	it := tr.Items[0]
	if it.Key != del.Trash || it.ID != id || it.Deleted == "" || it.White == "" || it.Black == "" || it.Date == "" || it.Result == "" {
		t.Errorf("item = %+v", it)
	}

	// restoring puts the game and its favourite back
	w = do(s, "POST", "/api/trash/restore", `{"keys":["`+del.Trash+`"]}`, jsonHdr)
	var res struct {
		Restored []string `json:"restored"`
		Failed   []struct {
			Key     string `json:"key"`
			Message string `json:"message"`
		} `json:"failed"`
	}
	json.NewDecoder(w.Body).Decode(&res)
	if w.Code != http.StatusOK || len(res.Restored) != 1 || res.Restored[0] != id || len(res.Failed) != 0 {
		t.Fatalf("restore: %d %+v", w.Code, res)
	}
	if w := do(s, "GET", "/api/games/"+id, "", nil); w.Code != http.StatusOK {
		t.Errorf("after restore: %d", w.Code)
	}
	if favs, _ := s.store.Favourites(); !favs[id] {
		t.Error("the favourite did not come back")
	}
	if tr := getTrash(t, s); len(tr.Items) != 0 {
		t.Errorf("trash after restore = %+v", tr.Items)
	}
}

func TestTrashDeleteAndEmpty(t *testing.T) {
	s := newTestServer(t)
	importPGN(t, s, fixture(t, "lichess.pgn"))
	w := do(s, "POST", "/api/games/delete", `{"ids":["li-QwErTy12","li-abcdEFGH"]}`, jsonHdr)
	if w.Code != http.StatusOK {
		t.Fatalf("bulk delete: %d %s", w.Code, w.Body)
	}
	var del struct {
		Deleted int      `json:"deleted"`
		Trash   []string `json:"trash"`
	}
	json.NewDecoder(w.Body).Decode(&del)
	if del.Deleted != 2 || len(del.Trash) != 2 {
		t.Fatalf("bulk delete answered %+v", del)
	}
	if tr := getTrash(t, s); len(tr.Items) != 2 {
		t.Fatalf("trash = %+v", tr.Items)
	}
	if w := do(s, "DELETE", "/api/trash/"+del.Trash[0], "", map[string]string{"Sec-Fetch-Site": "same-origin"}); w.Code != http.StatusNoContent {
		t.Errorf("delete one: %d %s", w.Code, w.Body)
	}
	if tr := getTrash(t, s); len(tr.Items) != 1 {
		t.Errorf("after deleting one: %+v", tr.Items)
	}
	if w := do(s, "DELETE", "/api/trash", "", map[string]string{"Sec-Fetch-Site": "same-origin"}); w.Code != http.StatusNoContent {
		t.Errorf("empty: %d %s", w.Code, w.Body)
	}
	if tr := getTrash(t, s); len(tr.Items) != 0 {
		t.Errorf("after emptying: %+v", tr.Items)
	}
}

func TestTrashRestoreConflict(t *testing.T) {
	s := newTestServer(t)
	importPGN(t, s, fixture(t, "lichess.pgn"))
	const id = "li-QwErTy12"
	w := do(s, "DELETE", "/api/games/"+id, "", map[string]string{"Sec-Fetch-Site": "same-origin"})
	var del struct {
		Trash string `json:"trash"`
	}
	json.NewDecoder(w.Body).Decode(&del)
	importPGN(t, s, fixture(t, "lichess.pgn")) // the same id is back in the library
	w = do(s, "POST", "/api/trash/restore", `{"keys":["`+del.Trash+`"]}`, jsonHdr)
	var res struct {
		Restored []string `json:"restored"`
		Failed   []struct {
			Key     string `json:"key"`
			Message string `json:"message"`
		} `json:"failed"`
	}
	json.NewDecoder(w.Body).Decode(&res)
	if w.Code != http.StatusOK || len(res.Restored) != 0 || len(res.Failed) != 1 || res.Failed[0].Key != del.Trash || res.Failed[0].Message == "" {
		t.Errorf("restore over a game: %d %+v", w.Code, res)
	}
	if w := do(s, "DELETE", "/api/trash/20990101-000000-li-abcd", "", map[string]string{"Sec-Fetch-Site": "same-origin"}); w.Code != http.StatusNotFound {
		t.Errorf("deleting a missing key: %d", w.Code)
	}
}
