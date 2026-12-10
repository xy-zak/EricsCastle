package server

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
	"ericscastle/internal/study"
	"ericscastle/internal/wikibooks"
)

// Wikibooks' Chess Opening Theory (docs/STUDY.md, step 10): a page for a position, and "Add as a study".
//
//	GET  /api/wikibooks?fen=<FEN>
//	→ {page: null}                                         the book has no page for this position
//	→ {page: {title, url, name?, eco?, paragraphs, responses: [{san, uci, name?, title?}],
//	          table: [{name?, text, san, uci, eval?}], revision, authors, licence, licenceUrl, fetched, also?}}
//	GET  /api/studies/wikibooks/preview?moves=<text>|title=<title>[&nearest=1]
//	→ {title, plies, exact, counts: [n0, n1, n2, n3]}      the page for the moves typed (or the title), and how
//	                                                         many chapters a study of it makes at each depth.
//	                                                         With nearest=1 (the moves are an opening's line, picked by
//	                                                         its name) a line with no page of its own gets the deepest
//	                                                         page on it, and exact is false; without it such moves are
//	                                                         404, as typed moves are exact
//	POST /api/studies/wikibooks {moves | title, depth}
//	→ {study, existing, errors}                            as POST /api/studies/lichess
//
// The index of pages by position is embedded (wikibooks.Default); a page's text is fetched from en.wikibooks.org
// when asked for and kept 30 days in cache/wikibooks. Nothing of the person but the User-Agent goes to the site.
// The page for a position is an aid, so GET /api/wikibooks is behind the fair-play lock (403 while a Lichess game is
// in progress); the shelf's routes (preview, add) are a library and stay open. Errors: no or bad FEN: 400; the
// site's 429 or maxlag: 503 with Retry-After (the cache then leaves it alone); unreachable: 502.
//
// A study's id is study.WikibooksID of the first page's title: the same opening again is the study already there, whatever
// the depth. Making one fetches up to 64 pages, one at a time, a few a second, so POST waits up to studyWikiTimeout;
// pages already cached cost nothing. The site is Wikibooks' own, so none of the Lichess or tablebase request
// limits is held or touched.

var (
	errWantWikibooks = errExpected.With("example", `{"moves": "1. e4 e5 2. Nf3", "depth": 1}`)
	errWikibooksPage = msg.New("server.wikibooks.pageFailed", `The page "{title}" couldn't be fetched, so it has no chapter.`)
	errWikibooksLeft = msg.New("server.wikibooks.chaptersLeft", "{n} more pages under it didn't fit in the 64 chapters a study can have.")
)

// studyWikiTimeout bounds one POST /api/studies/wikibooks (64 uncached pages, 400 ms apart, take about half a minute).
const studyWikiTimeout = 5 * time.Minute

// wikiSource is the page source for this server: its cache and a client with the app's User-Agent.
func (s *Server) wikiSource() wikibooks.Source {
	return wikibooks.Source{Cache: s.wikibooks, Client: &wikibooks.Client{Base: s.sites.Wikibooks, UserAgent: s.userAgent()}}
}

// wikiFailed answers an error from the cache or the client.
func (s *Server) wikiFailed(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, wikibooks.ErrBusy):
		s.failBusy(w, err, s.wikibooks.RetryAfter())
	case errors.Is(err, wikibooks.ErrMissing):
		s.fail(w, http.StatusNotFound, err)
	case errors.Is(err, wikibooks.ErrNotPosition):
		s.fail(w, http.StatusBadRequest, err)
	case errors.Is(err, wikibooks.ErrBadAnswer):
		s.fail(w, http.StatusBadGateway, err)
	default: // unreachable, or the time ran out
		s.fail(w, http.StatusBadGateway, wikibooks.Unreachable())
	}
}

func (s *Server) apiWikibooks(w http.ResponseWriter, r *http.Request) {
	fen := r.URL.Query().Get("fen")
	if fen == "" {
		s.fail(w, http.StatusBadRequest, errNoFEN.With())
		return
	}
	key, err := pgn.KeyFromFEN(fen)
	if err != nil {
		s.fail(w, http.StatusBadRequest, errBadFEN.With())
		return
	}
	titles := wikibooks.Lookup(key)
	if len(titles) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"page": nil})
		return
	}
	p, err := s.wikiSource().Page(r.Context(), titles[0])
	if errors.Is(err, wikibooks.ErrMissing) { // the index is older than the wiki: no page after all
		writeJSON(w, http.StatusOK, map[string]any{"page": nil})
		return
	}
	if err != nil {
		s.wikiFailed(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"page": wikibooks.BuildAnswer(p, nil, titles[1:])})
}

// wikiTitle is the page a request names: its "title" when it is in the index, else the page for its "moves". With
// nearest a line the book has no page for gets the deepest page on it, and exact is false.
func (s *Server) wikiTitle(title, moves string, nearest bool) (page string, exact bool, err error) {
	idx := wikibooks.Default()
	if title != "" {
		if !idx.Has(title) {
			return "", false, wikibooks.NotAPage(title)
		}
		return title, true, nil
	}
	if nearest {
		return idx.FindNearest(moves)
	}
	page, err = idx.FindMoves(moves)
	return page, err == nil, err
}

func (s *Server) apiWikibooksPreview(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	title, exact, err := s.wikiTitle(q.Get("title"), q.Get("moves"), q.Get("nearest") == "1")
	if err != nil {
		s.wikiFailed(w, err)
		return
	}
	sans, _ := wikibooks.Moves(title)
	writeJSON(w, http.StatusOK, map[string]any{"title": title, "plies": len(sans), "exact": exact, "counts": wikibooks.Default().Counts(title)})
}

func (s *Server) apiStudyWikibooks(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Title string `json:"title"`
		Moves string `json:"moves"`
		Depth int    `json:"depth"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errWantWikibooks)
		return
	}
	title, _, err := s.wikiTitle(body.Title, body.Moves, false)
	if err != nil {
		s.wikiFailed(w, err)
		return
	}
	// a study of this opening that is here already is not made again
	id := study.WikibooksID(title)
	if s.answerExisting(w, id, "") {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), studyWikiTimeout)
	defer cancel()
	b := &wikibooks.Builder{Pages: s.wikiSource()}
	res, err := b.Study(ctx, title, body.Depth, wikibooks.MaxChapters)
	if err != nil {
		s.wikiFailed(w, err)
		return
	}
	added, err := s.shelf.AddWikibooks(study.WikibooksStudy{
		ID: id, URL: res.URL, PGN: res.PGN, Licence: wikibooks.Licence, Authors: wikibooks.Authors,
	}, s.words())
	if err != nil {
		s.storeError(w, err)
		return
	}
	problems := added.Problems
	for _, t := range res.Failed {
		problems = append(problems, study.Problem{Error: msg.Say(errWikibooksPage.With("title", t), s.words())})
	}
	if res.Left > 0 {
		problems = append(problems, study.Problem{Error: msg.Say(errWikibooksLeft.With("n", strconv.Itoa(res.Left)), s.words())})
	}
	added.Problems = problems
	s.answerAdded(w, added, "")
}
