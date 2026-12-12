package server

import (
	"errors"
	"net/http"
	"strings"

	"ericscastle/internal/index"
	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

var (
	errNoGameInFile = msg.New("server.games.empty", "This game's file has no game in it.")
	errUnreadable   = msg.New("server.games.unreadable", "This game's file can't be read: {why}.")
)

func (s *Server) apiDeleteGame(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := store.CheckID(id); err != nil {
		s.storeError(w, err)
		return
	}
	accounts, err := s.liveAccounts()
	if err != nil {
		s.storeError(w, err)
		return
	}
	if p, ok := accounts[s.accountOf(id)]; ok {
		s.fail(w, http.StatusConflict, errSyncedGame.With("name", p.Name, "site", store.SiteName(p.Site)))
		return
	}
	trash, err := s.deleteGame(id)
	if err != nil {
		s.storeError(w, err)
		return
	}
	if err := s.store.GamesDeleted([]string{id}); err != nil {
		s.storeError(w, err)
		return
	}
	if err := s.index.LoadMeta(); err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"trash": trash})
}

// deleteGame moves game id to the trash (its trash key is returned), and stops its analysis and drops it from the
// index. Its metadata in library.json is the caller's (store.GamesDeleted, once for many games).
func (s *Server) deleteGame(id string) (string, error) {
	key, err := s.store.DeleteGame(id)
	if err != nil {
		return "", err
	}
	s.queue.Cancel(id) // a pass that ends anyway can't save: the store refuses an analysis without its game
	s.index.Forget(id)
	return key, nil
}

var errSyncedGame = msg.New("server.games.synced",
	"{name}'s games are synced from {site}: remove {name} from Live sync on the Explorer tab first, then their games can be deleted.")

// liveAccounts are the players in Live sync, by their games' account (index.Row.Account: "lichess:z_sl"). Their
// games can't be deleted: the next sync would bring them back.
func (s *Server) liveAccounts() (map[string]store.Player, error) {
	players, err := s.store.Players()
	if err != nil {
		return nil, err
	}
	out := make(map[string]store.Player, len(players))
	for _, p := range players {
		out[p.Site+":"+strings.ToLower(p.Name)] = p
	}
	return out, nil
}

// accountOf is game id's account (index.Row.Account), from the index, or from its file when the index hasn't got
// it yet; "" for none, or no such game.
func (s *Server) accountOf(id string) string {
	if row, ok := s.index.Get(id); ok {
		return row.Account
	}
	b, err := s.store.ReadGame(id)
	if err != nil {
		return ""
	}
	if games, _ := pgn.ParseHeaders(string(b)); len(games) > 0 {
		return index.BuildRow(id, games[0]).Account
	}
	return ""
}

// maxIDs is how many game ids one call of the routes that take many accepts; maxIDsBody is room for them.
const (
	maxIDs     = 100000
	maxIDsBody = 8 << 20
)

var (
	errIDs        = msg.New("server.games.ids", "Give from 1 to {max} game ids.").With("max", maxIDs)
	errWantIDs    = errExpected.With("example", `{"ids": ["li-abcdEFGH"]}`)
	errWantFavour = errExpected.With("example", `{"ids": ["li-abcdEFGH"], "favourite": true}`)
)

// readIDs reads a body with a list of game ids into v, whose ids are got with ids, or answers why it can't (false).
func (s *Server) readIDs(w http.ResponseWriter, r *http.Request, v any, ids func() []string, want error) bool {
	if err := decodeBodyLimit(w, r, v, maxIDsBody); err != nil {
		s.bodyError(w, err, want)
		return false
	}
	if n := len(ids()); n == 0 || n > maxIDs {
		s.fail(w, http.StatusBadRequest, errIDs)
		return false
	}
	return true
}

// apiDeleteGames deletes many games at once (the library's selection), as DELETE /api/games/{id} does each, but
// keeps the games of accounts in Live sync, and says whose they are. Unknown ids are passed over.
func (s *Server) apiDeleteGames(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDs []string `json:"ids"`
	}
	if !s.readIDs(w, r, &body, func() []string { return body.IDs }, errWantIDs) {
		return
	}
	accounts, err := s.liveAccounts()
	if err != nil {
		s.storeError(w, err)
		return
	}
	type account struct {
		Site string `json:"site"`
		Name string `json:"name"`
	}
	keeping := map[string]bool{}
	deleted, trash := []string{}, []string{}
	kept := 0
	var failed error
	for _, id := range s.known(body.IDs) {
		if a := s.accountOf(id); accounts[a].Name != "" {
			keeping[a] = true
			kept++
			continue
		}
		key, err := s.deleteGame(id)
		if errors.Is(err, store.ErrNotFound) {
			continue // gone meanwhile
		} else if err != nil {
			failed = err
			break
		}
		deleted = append(deleted, id)
		trash = append(trash, key)
	}
	if err := s.store.GamesDeleted(deleted); err != nil && failed == nil {
		failed = err
	}
	if err := s.index.LoadMeta(); err != nil && failed == nil {
		failed = err
	}
	if failed != nil {
		s.storeError(w, failed)
		return
	}
	out := []account{}
	players, err := s.store.Players()
	if err != nil {
		s.storeError(w, err)
		return
	}
	for _, p := range players { // in the list's order and spelling
		if keeping[p.Site+":"+strings.ToLower(p.Name)] {
			out = append(out, account{p.Site, p.Name})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": len(deleted), "kept": kept, "accounts": out, "trash": trash})
}

// apiFavourite marks games favourite, or not. Unknown ids are passed over; changed counts the games whose mark
// changed.
func (s *Server) apiFavourite(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDs       []string `json:"ids"`
		Favourite *bool    `json:"favourite"`
	}
	if !s.readIDs(w, r, &body, func() []string { return body.IDs }, errWantFavour) {
		return
	}
	if body.Favourite == nil {
		s.fail(w, http.StatusBadRequest, errWantFavour)
		return
	}
	on := *body.Favourite
	favs, err := s.store.Favourites()
	if err != nil {
		s.storeError(w, err)
		return
	}
	var change []string
	for _, id := range s.known(body.IDs) {
		if favs[id] != on {
			change = append(change, id)
		}
	}
	if len(change) > 0 {
		if err := s.store.SetFavourite(change, on); err != nil {
			s.storeError(w, err)
			return
		}
		if err := s.index.LoadMeta(); err != nil {
			s.storeError(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]int{"changed": len(change)})
}
