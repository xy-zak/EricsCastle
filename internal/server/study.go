package server

import (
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
//	GET    /api/studies/{id}                          the study with chapters: [{number, name, orientation, start, plies, eco, opening}], and orphans: [{text}] (notes on chapters Lichess dropped) when it has any
//	GET    /api/studies/{id}/chapters/{n}             one chapter as a tree (study.ChapterView)
//	POST   /api/studies/import                        {pgn, name?, title?, author?, language?, topics?} → {study, existing, errors}
//	POST   /api/studies/lichess                       {url} → {study, existing, errors, chapter?}
//	PATCH  /api/studies/{id}                          {title?, language?, topics?} → the study
//	DELETE /api/studies/{id}                          {key}: the trash key, for restore
//	POST   /api/studies/restore                       {key} → the study
//	GET    /api/studies/{id}/pgn                      the file, as a download, Eric's notes merged into its comments
//	PUT    /api/studies/{id}/place                    {chapter, path}: where the reader stands → 204
//	PUT    /api/studies/{id}/notes                    {chapter, key, uci, text}: Eric's note ("" removes it) → {chapter, key, uci, text}
//	DELETE /api/studies/{id}/orphans                  removes the notes on chapters Lichess dropped → 204
//	GET    /api/studies/at?fen=                       {studies: [{id, title, chapter, name, path}]}
//
// and, in studylichess.go, the ways to find one: POST /api/studies/catalogue, GET /api/studies/lichess/by/{user},
// GET /api/studies/{id}/source and POST /api/studies/{id}/refresh.

var (
	errWantStudyImport = errExpected.With("example", `{"pgn": "<one or more games>", "title": "My study", "language": "en", "topics": ["opening"]}`)
	errWantStudyLink   = errExpected.With("example", `{"url": "https://lichess.org/study/ABCDEFGH"}`)
	errWantStudyPatch  = errExpected.With("example", `{"title": "My study", "language": "de", "topics": ["endgame"]}`)
	errWantStudyPlace  = errExpected.With("example", `{"chapter": 3, "path": "12.v1.4"}`)
	errWantStudyNote   = errExpected.With("example", `{"chapter": 3, "key": "<the position the move is played from>", "uci": "e2e4", "text": "My note"}`)
	errWantStudyKey    = errExpected.With("example", `{"key": "<the key a delete gave>"}`)
	errStudyLink       = msg.New("server.study.link", "That isn't a link to a Lichess study: give an address like https://lichess.org/study/ABCDEFGH, or the study's 8 letters and digits.").With()
	errNoLichessStudy  = msg.New("server.study.noLichessStudy", "Lichess has no such study, or it isn't public: anyone's public studies can be added, and so can your own private ones once you have signed in with Lichess.").With()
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
	s.answerAdded(w, res, "")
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
	// a study that is here already is not asked for again: POST /api/studies/{id}/refresh fetches it again
	sid := study.LichessID(id)
	if s.answerExisting(w, sid, chapter) {
		return
	}
	text, modified, ok := s.fetchStudy(w, r, id)
	if !ok {
		return
	}
	res, err := s.shelf.AddLichess(id, text, modified, s.words())
	if err != nil {
		s.storeError(w, err)
		return
	}
	s.answerAdded(w, res, chapter)
}

// answerExisting answers a request to add study id when it is on the shelf already (Existing, the study unchanged,
// and the chapter a link named, if any) and says so with true; a study that isn't there is false, and another error is
// answered as usual (true).
func (s *Server) answerExisting(w http.ResponseWriter, id, chapter string) bool {
	have, err := s.shelf.Info(id)
	switch {
	case err == nil:
		s.answerAdded(w, study.Result{Study: have, Existing: true, Problems: []study.Problem{}}, chapter)
		return true
	case !errors.Is(err, store.ErrNotFound):
		s.storeError(w, err)
		return true
	}
	return false
}

// answerAdded is the answer to a request that added a study (or found it there): chapter is the Lichess id of the
// chapter a link named, "" for none.
func (s *Server) answerAdded(w http.ResponseWriter, res study.Result, chapter string) {
	writeJSON(w, http.StatusOK, studyAnswer{
		Study: res.Study, Existing: res.Existing, Errors: res.Problems, Chapter: s.shelf.ChapterNumber(res.Study.ID, chapter),
	})
}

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

// apiStudyNote keeps Eric's note on a node of a chapter (study.Shelf.SetNote) and answers what was kept: the chapter,
// key and uci as given, and the text without its trailing white space. Like the place it is Eric's own writing, not an
// aid, so the fair-play lock leaves it open (the chapter that shows it is locked).
func (s *Server) apiStudyNote(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Chapter int    `json:"chapter"`
		Key     string `json:"key"`
		UCI     string `json:"uci"`
		Text    string `json:"text"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errWantStudyNote)
		return
	}
	n, err := s.shelf.SetNote(r.PathValue("id"), body.Chapter, body.Key, body.UCI, body.Text)
	if err != nil {
		s.storeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"chapter": body.Chapter, "key": n.Key, "uci": n.UCI, "text": n.Text})
}

// apiStudyOrphans removes the notes of chapters Lichess dropped (study.Shelf.ClearOrphans). Like the notes it is Eric's
// own, not an aid, so the fair-play lock leaves it open.
func (s *Server) apiStudyOrphans(w http.ResponseWriter, r *http.Request) {
	if err := s.shelf.ClearOrphans(r.PathValue("id")); err != nil {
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
