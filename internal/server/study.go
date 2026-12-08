package server

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"

	"ericscastle/internal/lichess"
	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
	"ericscastle/internal/study"
)

// The Study tab's routes (docs/STUDY.md), all JSON but the file download:
//
//	GET    /api/studies?q=&language=&topic=&source=   {studies: [{id, title, …, local}]}
//	GET    /api/studies/{id}                          the study with chapters: [{number, name, orientation, start, plies, eco, opening}]
//	GET    /api/studies/{id}/chapters/{n}             one chapter as a tree (study.ChapterView)
//	POST   /api/studies/import                        {pgn, name?, title?, author?, language?, topics?} → {study, existing, errors}
//	POST   /api/studies/lichess                       {url} → {study, existing, errors, chapter?}
//	PATCH  /api/studies/{id}                          {title?, language?, topics?} → the study
//	DELETE /api/studies/{id}                          {key}: the trash key, for restore
//	POST   /api/studies/restore                       {key} → the study
//	GET    /api/studies/{id}/pgn                      the file, as a download
//	PUT    /api/studies/{id}/place                    {chapter, path}: where the reader stands → 204
//	GET    /api/studies/at?fen=                       {studies: [{id, title, chapter, name, path}]}

var (
	errWantStudyImport = errExpected.With("example", `{"pgn": "<one or more games>", "title": "My study", "language": "en", "topics": ["opening"]}`)
	errWantStudyLink   = errExpected.With("example", `{"url": "https://lichess.org/study/ABCDEFGH"}`)
	errWantStudyPatch  = errExpected.With("example", `{"title": "My study", "language": "de", "topics": ["endgame"]}`)
	errWantStudyPlace  = errExpected.With("example", `{"chapter": 3, "path": "12.v1.4"}`)
	errWantStudyKey    = errExpected.With("example", `{"key": "<the key a delete gave>"}`)
	errStudyLink       = msg.New("server.study.link", "That isn't a link to a Lichess study: give an address like https://lichess.org/study/ABCDEFGH, or the study's 8 letters and digits.").With()
	errNoLichessStudy  = msg.New("server.study.noLichessStudy", "Lichess has no such study, or it isn't public: only public studies can be added.").With()
)

// studyLimit is how long asking Lichess for a study may take, the wait for its turn included: a big one takes a
// while to send.
const studyLimit = 60 * time.Second

func (s *Server) apiStudies(w http.ResponseWriter, r *http.Request) {
	v := r.URL.Query()
	list, err := s.shelf.List(study.Filter{
		Q: strings.TrimSpace(v.Get("q")), Language: v.Get("language"), Topic: v.Get("topic"), Source: v.Get("source"),
	})
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"studies": list})
}

func (s *Server) apiStudy(w http.ResponseWriter, r *http.Request) {
	d, err := s.shelf.Get(r.PathValue("id"))
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, d)
}

func (s *Server) apiStudyChapter(w http.ResponseWriter, r *http.Request) {
	n, err := strconv.Atoi(r.PathValue("n")) // not a number is no chapter: 0 is refused as out of range
	if err != nil {
		n = 0
	}
	c, err := s.shelf.Chapter(r.PathValue("id"), n, s.words())
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

// studyAnswer is POST /api/studies/import's and /lichess's answer.
type studyAnswer struct {
	Study    study.Info      `json:"study"`
	Existing bool            `json:"existing"`
	Errors   []study.Problem `json:"errors"`
	Chapter  int             `json:"chapter,omitempty"` // the chapter a Lichess link named, when it is one of the study's
}

func (s *Server) apiStudyImport(w http.ResponseWriter, r *http.Request) {
	var body struct {
		PGN      string   `json:"pgn"`
		Name     string   `json:"name"`
		Title    string   `json:"title"`
		Author   string   `json:"author"`
		Language string   `json:"language"`
		Topics   []string `json:"topics"`
	}
	if err := decodeBodyLimit(w, r, &body, maxImport); err != nil {
		s.bodyError(w, err, errWantStudyImport)
		return
	}
	res, err := s.shelf.Import(study.ImportRequest{
		PGN: body.PGN, Name: body.Name, Title: body.Title, Author: body.Author, Language: body.Language, Topics: body.Topics,
	}, s.words())
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, studyAnswer{Study: res.Study, Existing: res.Existing, Errors: res.Problems})
}

func (s *Server) apiStudyLichess(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL string `json:"url"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errWantStudyLink)
		return
	}
	id, chapter, ok := lichess.ParseStudyRef(body.URL)
	if !ok {
		s.fail(w, http.StatusBadRequest, errStudyLink)
		return
	}
	answer := func(res study.Result) {
		writeJSON(w, http.StatusOK, studyAnswer{
			Study: res.Study, Existing: res.Existing, Errors: res.Problems, Chapter: s.shelf.ChapterNumber(res.Study.ID, chapter),
		})
	}
	// a study that is here already is not asked for again: refreshing it is a later step
	switch have, err := s.shelf.Info("st-li-" + id); {
	case err == nil:
		answer(study.Result{Study: have, Existing: true, Problems: []study.Problem{}})
		return
	case !errors.Is(err, store.ErrNotFound):
		s.storeError(w, err)
		return
	}
	var text string
	var modified time.Time
	err := s.askLichessFor(r.Context(), studyLimit, func(ctx context.Context) (err error) {
		text, modified, err = s.studyClient().StudyPGN(ctx, id)
		return err
	})
	switch {
	case errors.Is(err, lichess.ErrNoStudy):
		s.fail(w, http.StatusNotFound, errNoLichessStudy)
		return
	case errors.Is(err, lichess.ErrBusy), errors.Is(err, context.DeadlineExceeded):
		s.fail(w, http.StatusTooManyRequests, errLichessBusy)
		return
	case err != nil:
		s.fail(w, http.StatusBadGateway, errLichessFailed.With("why", err))
		return
	}
	res, err := s.shelf.AddLichess(id, text, modified, s.words())
	if err != nil {
		s.storeError(w, err)
		return
	}
	answer(res)
}

// studyClient asks Lichess for a study anonymously (a token without study:read may be refused, and the scope comes
// in a later step), and answers a 429 "busy" at once instead of waiting a minute.
func (s *Server) studyClient() *lichess.Client { return s.cardClient("") }

func (s *Server) apiStudyPatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Title    *string   `json:"title"`
		Language *string   `json:"language"`
		Topics   *[]string `json:"topics"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errWantStudyPatch)
		return
	}
	got, err := s.shelf.Patch(r.PathValue("id"), body.Title, body.Language, body.Topics)
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, got)
}

func (s *Server) apiStudyDelete(w http.ResponseWriter, r *http.Request) {
	key, err := s.shelf.Delete(r.PathValue("id"))
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"key": key})
}

func (s *Server) apiStudyRestore(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Key string `json:"key"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errWantStudyKey)
		return
	}
	got, err := s.shelf.Restore(body.Key)
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, got)
}

// apiStudyPlace keeps where the reader stands (study.Shelf.SetPlace). It is not an aid, so the fair-play lock leaves it open.
func (s *Server) apiStudyPlace(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Chapter int    `json:"chapter"`
		Path    string `json:"path"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errWantStudyPlace)
		return
	}
	if _, err := s.shelf.SetPlace(r.PathValue("id"), body.Chapter, body.Path); err != nil {
		s.storeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) apiStudyPGN(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	have, err := s.shelf.Info(id)
	if err != nil {
		s.storeError(w, err)
		return
	}
	b, err := s.shelf.PGN(id)
	if err != nil {
		s.storeError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/x-chess-pgn")
	w.Header().Set("Content-Disposition", `attachment; filename="`+studyFileName(have.Title, false)+`.pgn"; filename*=UTF-8''`+
		url.PathEscape(studyFileName(have.Title, true))+".pgn")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(b)
}

// studyFileName is a title made safe for a file name: letters, digits, spaces, - and _ stay (ASCII ones only,
// unless unicode), anything else is _.
func studyFileName(title string, unicodeOK bool) string {
	var b strings.Builder
	for _, r := range title {
		switch {
		case r < unicode.MaxASCII && (r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == ' ' || r == '-' || r == '_'):
			b.WriteRune(r)
		case unicodeOK && r >= unicode.MaxASCII && (unicode.IsLetter(r) || unicode.IsDigit(r)):
			b.WriteRune(r)
		default:
			b.WriteByte('_')
		}
	}
	name := strings.Trim(strings.Join(strings.Fields(b.String()), " "), " _")
	if r := []rune(name); len(r) > 80 {
		name = strings.TrimRight(string(r[:80]), " _")
	}
	if name == "" {
		return "study"
	}
	return name
}

func (s *Server) apiStudiesAt(w http.ResponseWriter, r *http.Request) {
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
	hits, err := s.shelf.At(key)
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"studies": hits})
}
