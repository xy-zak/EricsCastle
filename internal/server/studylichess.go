package server

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"

	"ericscastle/internal/lichess"
	"ericscastle/internal/msg"
	"ericscastle/internal/store"
	"ericscastle/internal/study"
)

// The Study tab's ways to find a study (docs/STUDY.md, step 9), besides POST /api/studies/lichess:
//
//	POST /api/studies/catalogue/{entry}      fetch a catalogue entry: {study, existing, errors}, source.kind "catalogue"
//	GET  /api/studies/lichess/by/{user}      {user, studies: [{study, name, createdAt, updatedAt, topics, local}]}
//	GET  /api/studies/{id}/source            {modified, fetched, changed}: HEAD to Lichess; changed is null when unknown
//	POST /api/studies/{id}/refresh           fetch a study from Lichess again: {study, changed}
//
// None of them is an aid in a game (a library, not a position), so the fair-play lock leaves them open.
// POST /api/studies/{id}/refresh and /catalogue/{entry} have the same shape, so one handler (apiStudyPost2) tells
// them apart: a mux can't hold both patterns.

var errNoCatalogueEntry = msg.New("server.study.noCatalogueEntry", "The catalogue has no entry {entry}.")

// studyToken is the sign-in's token for asking about studies: "" (anonymous) unless the account is signed in, Lichess
// hasn't refused the token, and the sign-in has the study:read scope. A token without that scope is refused even
// for a public study, so it is never sent; a sign-in made before the scope was added works anonymously as before.
func (s *Server) studyToken() string {
	a, ok, err := s.store.Auth()
	if err != nil || !ok || a.Invalid || !slices.Contains(a.Scopes, lichess.StudyScope) {
		return ""
	}
	return a.Token
}

// askStudy runs fn, one question to Lichess about studies, with the site held and studyLimit to answer, through a
// client that answers a 429 "busy" at once. The client has the study token when there is one; if Lichess refuses it
// (401) the sign-in is marked invalid, as everywhere, and the question is asked again anonymously, which a public
// study doesn't mind.
func (s *Server) askStudy(ctx context.Context, fn func(ctx context.Context, c *lichess.Client) error) error {
	token := s.studyToken()
	err := s.askLichessFor(ctx, studyLimit, func(ctx context.Context) error { return fn(ctx, s.cardClient(token)) })
	if token != "" && errors.Is(err, lichess.ErrUnauthorized) {
		s.markAuthInvalid(token)
		err = s.askLichessFor(ctx, studyLimit, func(ctx context.Context) error { return fn(ctx, s.cardClient("")) })
	}
	return err
}

// studyFailed answers an error from asking Lichess about a study or a player's studies; noPlayer names the player for
// ErrNoPlayer.
func (s *Server) studyFailed(w http.ResponseWriter, err error, noPlayer string) {
	switch {
	case errors.Is(err, lichess.ErrNoStudy):
		s.fail(w, http.StatusNotFound, errNoLichessStudy)
	case errors.Is(err, lichess.ErrNoPlayer):
		s.fail(w, http.StatusNotFound, errCardNoPlayer.With("name", noPlayer))
	case errors.Is(err, lichess.ErrBusy), errors.Is(err, context.DeadlineExceeded):
		s.fail(w, http.StatusTooManyRequests, errLichessBusy)
	case errors.Is(err, lichess.ErrUnauthorized):
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
	default:
		s.fail(w, http.StatusBadGateway, errLichessFailed.With("why", err))
	}
}

// fetchStudy asks Lichess for a study's PGN and answers any failure itself: ok is false then.
func (s *Server) fetchStudy(w http.ResponseWriter, r *http.Request, id string) (text string, modified time.Time, ok bool) {
	err := s.askStudy(r.Context(), func(ctx context.Context, c *lichess.Client) (err error) {
		text, modified, err = c.StudyPGN(ctx, id)
		return err
	})
	if err != nil {
		s.studyFailed(w, err, "")
		return "", time.Time{}, false
	}
	return text, modified, true
}

// apiStudyPost2 is POST /api/studies/{head}/{tail}: /catalogue/{entry} or /{id}/refresh.
func (s *Server) apiStudyPost2(w http.ResponseWriter, r *http.Request) {
	head, tail := r.PathValue("head"), r.PathValue("tail")
	switch {
	case head == "catalogue":
		s.apiStudyCatalogue(w, r, tail)
	case tail == "refresh":
		s.apiStudyRefresh(w, r, head)
	default:
		http.NotFound(w, r)
	}
}

func (s *Server) apiStudyCatalogue(w http.ResponseWriter, r *http.Request, slug string) {
	entry, ok := study.CatalogueEntry(s.shelf.Catalogue, slug)
	if !ok {
		s.fail(w, http.StatusNotFound, errNoCatalogueEntry.With("entry", slug))
		return
	}
	// a study that is on the shelf already, however it got there, is not asked for again
	switch have, err := s.shelf.Info("st-li-" + entry.Study); {
	case err == nil:
		writeJSON(w, http.StatusOK, studyAnswer{Study: have, Existing: true, Errors: []study.Problem{}})
		return
	case !errors.Is(err, store.ErrNotFound):
		s.storeError(w, err)
		return
	}
	text, modified, ok := s.fetchStudy(w, r, entry.Study)
	if !ok {
		return
	}
	res, err := s.shelf.AddCatalogue(entry, text, modified, s.words())
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, studyAnswer{Study: res.Study, Existing: res.Existing, Errors: res.Problems})
}

// byUserStudy is one study in a player's list, with whether it is on the shelf.
type byUserStudy struct {
	Study     string   `json:"study"`
	Name      string   `json:"name"`
	CreatedAt int64    `json:"createdAt"`
	UpdatedAt int64    `json:"updatedAt"`
	Topics    []string `json:"topics"`
	Local     bool     `json:"local"`
}

func (s *Server) apiStudiesByUser(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("user")
	var list []lichess.UserStudy
	err := s.askStudy(r.Context(), func(ctx context.Context, c *lichess.Client) (err error) {
		if list, err = c.UserStudies(ctx, name); err == nil && len(list) == 0 {
			_, err = c.User(ctx, name) // Lichess says [] for a name nobody has: a 404 here tells that from a player with none
		}
		return err
	})
	if err != nil {
		s.studyFailed(w, err, name)
		return
	}
	have, err := s.store.Studies() // one read of studies.json, not one per study in the list
	if err != nil {
		s.storeError(w, err)
		return
	}
	out := make([]byUserStudy, len(list))
	for i, u := range list {
		_, local := have["st-li-"+u.ID]
		out[i] = byUserStudy{Study: u.ID, Name: u.Name, CreatedAt: u.CreatedAt, UpdatedAt: u.UpdatedAt, Topics: u.Topics, Local: local}
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": name, "studies": out})
}

// apiStudySource says whether the Lichess study a study came from has changed since it was fetched: a HEAD to Lichess
// and its Last-Modified against the one kept (or, with none kept, the time of the fetch). changed is null when
// Lichess gave no Last-Modified.
func (s *Server) apiStudySource(w http.ResponseWriter, r *http.Request) {
	src, err := s.shelf.SourceOf(r.PathValue("id"))
	if err != nil {
		s.storeError(w, err)
		return
	}
	var remote time.Time
	err = s.askStudy(r.Context(), func(ctx context.Context, c *lichess.Client) (err error) {
		remote, err = c.StudyModified(ctx, src.Study)
		return err
	})
	if err != nil {
		s.studyFailed(w, err, "")
		return
	}
	var modified any // null when Lichess gave none
	if !remote.IsZero() {
		modified = remote
	}
	var changed any
	if c := study.Changed(src, remote); c != nil {
		changed = *c
	}
	writeJSON(w, http.StatusOK, map[string]any{"modified": modified, "fetched": src.Fetched, "changed": changed})
}

func (s *Server) apiStudyRefresh(w http.ResponseWriter, r *http.Request, id string) {
	src, err := s.shelf.SourceOf(id)
	if err != nil {
		s.storeError(w, err)
		return
	}
	text, modified, ok := s.fetchStudy(w, r, src.Study)
	if !ok {
		return
	}
	got, changed, err := s.shelf.Refresh(id, text, modified, s.words())
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"study": got, "changed": changed})
}
