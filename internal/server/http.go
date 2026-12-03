// HTTP plumbing shared by every handler: JSON in and out, error pages, and
// turning store errors into status codes.
package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"mime"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"ericscastle/internal/store"
)

const statusHTML = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Eric's Castle</title><link rel="stylesheet" href="/static/tokens.css"><link rel="stylesheet" href="/static/theme.css">
<body class="status-page"><main><p class="label faint">%d · %s</p><h1>%s</h1><p><a class="bk" href="/">Back to the library</a></p></main></body>`

// statusPage answers with a JSON error for API calls, and a readable page
// for anything shown in a browser tab.
func statusPage(w http.ResponseWriter, r *http.Request, status int, eyebrow, msg string) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		jsonError(w, status, msg)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	fmt.Fprintf(w, statusHTML, status, html.EscapeString(eyebrow), html.EscapeString(msg))
}

func notFound(w http.ResponseWriter, r *http.Request) {
	statusPage(w, r, http.StatusNotFound, "Not here", "There's nothing at this address.")
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func jsonError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func storeError(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	switch {
	case errors.Is(err, store.ErrNotFound):
		status = http.StatusNotFound
	case errors.Is(err, store.ErrInvalid):
		status = http.StatusBadRequest
	case errors.Is(err, store.ErrExists):
		status = http.StatusConflict
	}
	msg := err.Error()
	if i := strings.Index(msg, ": "); i >= 0 && status != http.StatusInternalServerError {
		msg = msg[i+2:] // "invalid: the theme must be…" reads as the sentence alone
	}
	jsonError(w, status, sentence(msg))
}

var errNotJSON = errors.New("expected Content-Type: application/json")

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
	return dec.Decode(v)
}

func bodyError(w http.ResponseWriter, err error, want string) {
	var tooBig *http.MaxBytesError
	switch {
	case errors.Is(err, errNotJSON):
		jsonError(w, http.StatusUnsupportedMediaType, err.Error())
	case errors.As(err, &tooBig):
		jsonError(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("That's too much to send at once: the limit is %d MiB.", tooBig.Limit>>20))
	default:
		jsonError(w, http.StatusBadRequest, "expected "+want)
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
