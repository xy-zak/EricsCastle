package server

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"ericscastle/internal/explorer"
	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
)

// The opening explorer (M6 Step 2a): Lichess's masters and Lichess databases,
// proxied so the browser never holds the token, with the answers cached.
//
//	GET /api/explorer?db=masters|lichess&fen=<FEN>&speeds=<csv>&ratings=<csv>
//
// The server fixes the list sizes (12 moves; 15 top games for masters, 4 top
// and 4 recent games for Lichess). The token is the sign-in's, read per
// request; the Lichess database is refused while signed out, and a 401 marks
// that token invalid. A 429 is a minute's back-off (the Cache does it).
//
// Explorer's answers are public data; nothing of the person but the
// User-Agent goes to the site.

var (
	errExplorerDB     = msg.New("server.explorer.db", "The explorer's database must be masters or lichess.")
	errExplorerFEN    = msg.New("server.explorer.fen", "That isn't a valid FEN.")
	errExplorerSpeed  = msg.New("server.explorer.speed", "The speed {speed} isn't one of Lichess's.")
	errExplorerRating = msg.New("server.explorer.rating", "The rating {rating} isn't one of the explorer's bands.")
	errExplorerSignIn = msg.New("server.explorer.signIn", "Sign in to Lichess to see its games' statistics.")
	errExplorerBusy   = msg.New("server.explorer.busy", "The explorer is busy: try again in a minute.")
	errExplorerFailed = msg.New("server.explorer.failed", "The opening explorer couldn't be reached.")
)

// explorerAllowed is where the fair-play lock goes (M6 Step 3): while a Lichess
// game is in progress, the explorer is refused in every window. Nothing is
// refused now.
func (s *Server) explorerAllowed() error { return nil }

func (s *Server) apiExplorer(w http.ResponseWriter, r *http.Request) {
	if err := s.explorerAllowed(); err != nil {
		s.fail(w, http.StatusForbidden, err)
		return
	}
	v := r.URL.Query()
	db := v.Get("db")
	if db != "masters" && db != "lichess" {
		s.fail(w, http.StatusBadRequest, errExplorerDB.With())
		return
	}
	fen := v.Get("fen")
	if fen == "" {
		s.fail(w, http.StatusBadRequest, errExplorerFEN.With())
		return
	}
	if _, err := pgn.CheckFEN(fen); err != nil {
		s.fail(w, http.StatusBadRequest, errExplorerFEN.With())
		return
	}
	speeds, err := parseSpeeds(v.Get("speeds"))
	if err != nil {
		s.fail(w, http.StatusBadRequest, err)
		return
	}
	ratings, err := parseRatings(v.Get("ratings"))
	if err != nil {
		s.fail(w, http.StatusBadRequest, err)
		return
	}
	token := s.lichessToken()
	if db == "lichess" && token == "" {
		s.fail(w, http.StatusForbidden, errExplorerSignIn.With())
		return
	}
	q := explorer.Query{DB: db, FEN: fen, Moves: 12}
	if db == "masters" {
		q.TopGames = 15
	} else {
		q.Speeds, q.Ratings = speeds, ratings
		q.TopGames, q.RecentGames = 4, 4
	}
	cl := &explorer.Client{Base: s.sites.Explorer, UserAgent: s.userAgent(), Token: token}
	res, err := s.explorer.Get(r.Context(), q, cl)
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, res)
	case errors.Is(err, explorer.ErrUnauthorized):
		s.markAuthInvalid(token) // only that token: a new sign-in mustn't be marked
		s.fail(w, http.StatusForbidden, errExplorerSignIn.With())
	case errors.Is(err, explorer.ErrSignIn):
		s.fail(w, http.StatusForbidden, errExplorerSignIn.With())
	case errors.Is(err, explorer.ErrBusy):
		s.fail(w, http.StatusServiceUnavailable, errExplorerBusy.With())
	default:
		s.fail(w, http.StatusBadGateway, errExplorerFailed.With())
	}
}

// searchExplorer is the search's way to the explorer (a top search): the
// fair-play lock, the sign-in's token (Lichess refused while signed out), the
// same cache as /api/explorer and the same sentences. A refused token is marked
// invalid, as there.
func (s *Server) searchExplorer(ctx context.Context, q explorer.Query) (explorer.Result, error) {
	if err := s.explorerAllowed(); err != nil {
		return explorer.Result{}, err
	}
	token := s.lichessToken()
	if q.DB == "lichess" && token == "" {
		return explorer.Result{}, errExplorerSignIn.With()
	}
	cl := &explorer.Client{Base: s.sites.Explorer, UserAgent: s.userAgent(), Token: token}
	res, err := s.explorer.Get(ctx, q, cl)
	switch {
	case err == nil:
		return res, nil
	case errors.Is(err, explorer.ErrUnauthorized):
		s.markAuthInvalid(token) // only that token: a new sign-in mustn't be marked
		return explorer.Result{}, errExplorerSignIn.With()
	case errors.Is(err, explorer.ErrSignIn):
		return explorer.Result{}, errExplorerSignIn.With()
	case errors.Is(err, explorer.ErrBusy):
		return explorer.Result{}, errExplorerBusy.With()
	default:
		return explorer.Result{}, errExplorerFailed.With()
	}
}

// searchMastersPGN is a masters game's PGN for the search, through the
// explorer's cache (kept on disk: a past game never changes). Masters needs no
// token.
func (s *Server) searchMastersPGN(ctx context.Context, id string) (string, error) {
	if err := s.explorerAllowed(); err != nil {
		return "", err
	}
	cl := &explorer.Client{Base: s.sites.Explorer, UserAgent: s.userAgent()}
	text, err := s.explorer.MastersPGN(ctx, id, cl)
	switch {
	case err == nil:
		return text, nil
	case errors.Is(err, explorer.ErrBusy):
		return "", errExplorerBusy.With()
	default:
		return "", errExplorerFailed.With()
	}
}

// parseSpeeds reads a comma list of Lichess's speed names, dropping repeats
// and blanks; empty is all of them.
func parseSpeeds(csv string) ([]string, error) {
	var out []string
	for _, p := range strings.Split(csv, ",") {
		p = strings.TrimSpace(p)
		if p == "" || slices.Contains(out, p) {
			continue
		}
		if !slices.Contains(explorer.Speeds, p) {
			return nil, errExplorerSpeed.With("speed", p)
		}
		out = append(out, p)
	}
	return out, nil
}

// parseRatings reads a comma list of the explorer's rating bands, dropping
// repeats and blanks; empty is all of them.
func parseRatings(csv string) ([]int, error) {
	var out []int
	for _, p := range strings.Split(csv, ",") {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		n, err := strconv.Atoi(p)
		if err != nil || !slices.Contains(explorer.Ratings, n) {
			return nil, errExplorerRating.With("rating", p)
		}
		if !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	return out, nil
}
