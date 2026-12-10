// HTTP plumbing shared by every handler: JSON in and out, error pages, and
// turning store errors into status codes. Every sentence goes out through
// s.fail or s.statusPage, which say it in the user's language.
package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"math"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"ericscastle/internal/msg"
	"ericscastle/internal/store"
)

const statusHTML = `<!doctype html><html lang="%s"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Eric's Castle</title><link rel="stylesheet" href="/static/tokens.css"><link rel="stylesheet" href="/static/theme.css">
<body class="status-page"><main><p class="label faint">%d · %s</p><h1>%s</h1><p><a class="bk" href="/">%s</a></p></main></body></html>`

var (
	pageBack    = msg.New("server.page.back", "Back to the library")
	pageNotHere = msg.New("server.page.notHere", "Not here")
	errNothing  = msg.New("server.page.nothing", "There's nothing at this address.")
	errNotJSON  = msg.New("server.body.notJSON", "expected Content-Type: application/json").With()
	errTooBig   = msg.New("server.body.tooBig", "That's too much to send at once: the limit is {mib} MiB.")
	errExpected = msg.New("server.body.expected", "expected {example}") // a JSON body, as in the API
)

// statusPage answers with a JSON error for API calls, and a readable page
// for anything shown in a browser tab, in the user's language.
func (s *Server) statusPage(w http.ResponseWriter, r *http.Request, status int, eyebrow msg.Msg, err error) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		s.fail(w, status, err)
		return
	}
	words := s.words()
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	fmt.Fprintf(w, statusHTML, s.lang(), status, html.EscapeString(eyebrow.In(words)), html.EscapeString(s.say(err)), html.EscapeString(pageBack.In(words)))
}

func (s *Server) notFound(w http.ResponseWriter, r *http.Request) {
	s.statusPage(w, r, http.StatusNotFound, pageNotHere, errNothing.With())
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

// fail answers {"error": <err as a sentence in the user's language>}. A msg.Error is translated (web/i18n/*/server.js);
// any other error keeps its own words.
func (s *Server) fail(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]string{"error": s.say(err)})
}

// failBusy answers 503 Service Unavailable for a public site (the explorer, the tablebase, Wikibooks) that is being
// left alone after a busy answer, with Retry-After the seconds of the wait that are left (rounded up, at least 1).
func (s *Server) failBusy(w http.ResponseWriter, err error, left time.Duration) {
	w.Header().Set("Retry-After", strconv.Itoa(max(1, int(math.Ceil(left.Seconds())))))
	s.fail(w, http.StatusServiceUnavailable, err)
}

// storeError answers with a store error's sentence: 404, 400 or 409 for the store's sentinels, 500 for anything
// else (a disk error, said in the operating system's words).
func (s *Server) storeError(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	switch {
	case errors.Is(err, store.ErrNotFound):
		status = http.StatusNotFound
	case errors.Is(err, store.ErrInvalid):
		status = http.StatusBadRequest
	case errors.Is(err, store.ErrExists):
		status = http.StatusConflict
	}
	s.fail(w, status, err)
}

// maxBody is the largest JSON body most routes accept. Importing PGN allows
// more (maxImport).
const maxBody = 1 << 20

// decodeBody reads a JSON request body of at most maxBody bytes. Requiring
// the JSON content type is a second line of defence against cross-site
// requests: browsers can only send it from another site after a CORS
// preflight, which this server never grants. Unknown fields are refused.
func decodeBody(w http.ResponseWriter, r *http.Request, v any) error {
	return decodeBodyLimit(w, r, v, maxBody)
}

// decodeBodyLimit is decodeBody with its own size limit.
func decodeBodyLimit(w http.ResponseWriter, r *http.Request, v any, limit int64) error {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		return errNotJSON
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return err
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		if err == nil {
			return errors.New("server: more than one JSON value in the body")
		}
		return err
	}
	return nil
}

// bodyError answers a body decodeBody refused: 415 without the JSON content type, 413 over the limit, and 400
// with want (expected …, an example of the body) for anything else.
func (s *Server) bodyError(w http.ResponseWriter, err error, want error) {
	var tooBig *http.MaxBytesError
	switch {
	case errors.Is(err, errNotJSON):
		s.fail(w, http.StatusUnsupportedMediaType, errNotJSON)
	case errors.As(err, &tooBig):
		s.fail(w, http.StatusRequestEntityTooLarge, errTooBig.With("mib", tooBig.Limit>>20))
	default:
		s.fail(w, http.StatusBadRequest, want)
	}
}

// sentence starts msg with a capital letter, as the UI shows it on its own.
func sentence(msg string) string {
	if msg == "" {
		return msg
	}
	r, n := utf8.DecodeRuneInString(msg)
	return string(unicode.ToUpper(r)) + msg[n:]
}
