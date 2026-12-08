package wikibooks

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"ericscastle/internal/msg"
)

// The sentences a person reads when Wikibooks can't be asked. Each wraps one of the sentinels below.
var (
	errBusy      = msg.New("server.wikibooks.busy", "Wikibooks is busy: try again in a minute.")
	errFailed    = msg.New("server.wikibooks.failed", "Wikibooks couldn't be reached.")
	errMissing   = msg.New("server.wikibooks.missing", `Wikibooks has no page "{title}".`)
	errBadAnswer = msg.New("server.wikibooks.badAnswer", "Wikibooks sent an answer the app can't read.")
)

// The errors Page gives, for errors.Is. All but ErrNoUA are msg errors.
var (
	ErrBusy        = errors.New("wikibooks: too many requests, or the servers are lagging")
	ErrUnreachable = errors.New("wikibooks: couldn't be reached")
	ErrMissing     = errors.New("wikibooks: no such page")
	ErrBadAnswer   = errors.New("wikibooks: an answer that isn't a page")
	ErrNoUA        = errors.New("wikibooks: a request needs a User-Agent")
)

// timeout is how long one request may take; maxBody bounds an answer (a page is 5–25 KB).
const (
	timeout = 20 * time.Second
	maxBody = 4 << 20
)

var defaultHTTP = &http.Client{Timeout: timeout}

// Client asks the MediaWiki API of Wikibooks. Base "" is https://en.wikibooks.org (tests and the e2e fake set it);
// UserAgent is required (useragent.String: the app's own, with nothing personal). Wikimedia's rules for the API are
// kept: maxlag=5 on every request, a 429 or a maxlag answer is ErrBusy (the Cache then leaves the site alone), and
// the Cache asks for one page at a time with a pause between.
type Client struct {
	Base      string
	HTTP      *http.Client
	UserAgent string
}

// busyError is a busy answer and how long the site asked to be left alone (0: the caller's own wait).
type busyError struct {
	err   *msg.Error
	After time.Duration
}

func (e *busyError) Error() string { return e.err.Error() }
func (e *busyError) Unwrap() error { return e.err }

// Page fetches title's current wikitext (action=parse, prop=wikitext|revid, redirects followed) and reads it. Only
// pages of the book are asked for: Root and everything under "Root/".
func (c *Client) Page(ctx context.Context, title string) (*Page, error) {
	if c.UserAgent == "" {
		return nil, ErrNoUA
	}
	if title != Root && !strings.HasPrefix(title, Root+"/") {
		return nil, errNotTitle.Wrap(ErrNotPosition, "title", title)
	}
	base := c.Base
	if base == "" {
		base = DefaultSite
	}
	base = strings.TrimSuffix(base, "/")
	q := url.Values{
		"action": {"parse"}, "page": {title}, "prop": {"wikitext|revid"}, "format": {"json"}, "formatversion": {"2"},
		"maxlag": {"5"}, "redirects": {"1"}, "disablelimitreport": {"1"},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/w/api.php?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", c.UserAgent)
	req.Header.Set("Accept", "application/json")
	h := c.HTTP
	if h == nil {
		h = defaultHTTP
	}
	res, err := h.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errFailed.Wrap(ErrUnreachable)
	}
	defer res.Body.Close()
	switch {
	case res.StatusCode == http.StatusTooManyRequests:
		return nil, busy(res)
	case res.StatusCode != http.StatusOK:
		return nil, errFailed.Wrap(ErrUnreachable)
	}
	var raw struct {
		Parse *struct {
			Title    string `json:"title"`
			RevID    int64  `json:"revid"`
			Wikitext string `json:"wikitext"`
		} `json:"parse"`
		Error *struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, maxBody)).Decode(&raw); err != nil {
		return nil, errBadAnswer.Wrap(ErrBadAnswer)
	}
	switch {
	case raw.Error != nil && raw.Error.Code == "maxlag":
		return nil, busy(res)
	case raw.Error != nil && (raw.Error.Code == "missingtitle" || raw.Error.Code == "invalidtitle"):
		return nil, errMissing.Wrap(ErrMissing, "title", title)
	case raw.Error != nil || raw.Parse == nil || raw.Parse.Title == "":
		return nil, errBadAnswer.Wrap(ErrBadAnswer)
	}
	return ParsePage(base, raw.Parse.Title, raw.Parse.RevID, raw.Parse.Wikitext), nil
}

// busy is the error for a 429 or a maxlag answer, with the site's Retry-After (seconds) if it gave one.
func busy(res *http.Response) error {
	e := &busyError{err: errBusy.Wrap(ErrBusy)}
	if n, err := strconv.Atoi(strings.TrimSpace(res.Header.Get("Retry-After"))); err == nil && n > 0 {
		e.After = time.Duration(n) * time.Second
	}
	return e
}

// Unreachable is the error for a site that can't be asked, for the server's answer when the cause isn't one of
// ours (the time ran out).
func Unreachable() error { return errFailed.Wrap(ErrUnreachable) }
