package wikibooks

import (
	"context"
	"errors"
	"testing"
	"time"

	"ericscastle/internal/msg"
)

const testUA = "EricsCastle/test (+https://github.com/xy-zak/EricsCastle)"

func TestClientPage(t *testing.T) {
	w := newFakeWiki(t)
	cl := &Client{Base: w.URL, UserAgent: testUA}
	title := "Chess Opening Theory/1. e4/1...e5/2. Nf3/2...Nc6/3. Bb5"
	p, err := cl.Page(context.Background(), title)
	if err != nil {
		t.Fatal(err)
	}
	if p.Title != title || p.Revision != 4671585 || p.Name != "Ruy López / Spanish game" || len(p.Responses) != 9 {
		t.Errorf("page: %q rev %d name %q, %d responses", p.Title, p.Revision, p.Name, len(p.Responses))
	}
	// the page's address is on the configured site
	if want := w.URL + "/wiki/Chess_Opening_Theory/1._e4/1...e5/2._Nf3/2...Nc6/3._Bb5"; p.URL != want {
		t.Errorf("URL %q, want %q", p.URL, want)
	}
	// the request is Wikimedia-polite: the app's User-Agent, maxlag, JSON, the one page
	if n := w.count(); n != 1 {
		t.Fatalf("%d requests", n)
	}
	r := w.requests[0]
	q := r.URL.Query()
	if r.Header.Get("User-Agent") != testUA {
		t.Errorf("User-Agent %q", r.Header.Get("User-Agent"))
	}
	for k, want := range map[string]string{"action": "parse", "page": title, "prop": "wikitext|revid", "format": "json", "formatversion": "2", "maxlag": "5", "redirects": "1"} {
		if q.Get(k) != want {
			t.Errorf("%s = %q, want %q", k, q.Get(k), want)
		}
	}
	if r.URL.Path != "/w/api.php" {
		t.Errorf("path %q", r.URL.Path)
	}
}

func TestClientErrors(t *testing.T) {
	ctx := context.Background()
	w := newFakeWiki(t)
	cl := &Client{Base: w.URL, UserAgent: testUA}

	if _, err := (&Client{Base: w.URL}).Page(ctx, Root); !errors.Is(err, ErrNoUA) {
		t.Errorf("no User-Agent: %v", err)
	}
	// only the book's pages are ever asked for
	n := w.count()
	for _, title := range []string{"Main Page", "Chess Opening Theoryx", "Chess Strategy/1. e4", ""} {
		if _, err := cl.Page(ctx, title); !errors.Is(err, ErrNotPosition) {
			t.Errorf("%q: %v", title, err)
		}
	}
	if w.count() != n {
		t.Error("a request went out for a page that isn't the book's")
	}
	// a page the wiki doesn't have
	_, err := cl.Page(ctx, "Chess Opening Theory/1. h4")
	if !errors.Is(err, ErrMissing) || msg.Say(err, nil) != `Wikibooks has no page "Chess Opening Theory/1. h4".` {
		t.Errorf("missing: %v", err)
	}
	// 429, with Retry-After
	w.status = 429
	_, err = cl.Page(ctx, Root)
	var b *busyError
	if !errors.Is(err, ErrBusy) || !errors.As(err, &b) || b.After != 7*time.Second || msg.Say(err, nil) != "Wikibooks is busy: try again in a minute." {
		t.Errorf("429: %v", err)
	}
	// a server error
	w.status = 503
	if _, err = cl.Page(ctx, Root); !errors.Is(err, ErrUnreachable) {
		t.Errorf("503: %v", err)
	}
	// maxlag is an error in a 200 answer
	w.status, w.errCode = 0, "maxlag"
	if _, err = cl.Page(ctx, Root); !errors.Is(err, ErrBusy) {
		t.Errorf("maxlag: %v", err)
	}
	// some other API error
	w.errCode = "internal_api_error"
	if _, err = cl.Page(ctx, Root); !errors.Is(err, ErrBadAnswer) {
		t.Errorf("other error: %v", err)
	}
	// nothing listening
	w.Close()
	if _, err = cl.Page(ctx, Root); !errors.Is(err, ErrUnreachable) || msg.Say(err, nil) != "Wikibooks couldn't be reached." {
		t.Errorf("closed: %v", err)
	}
	// a cancelled context is its own error
	cctx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err = cl.Page(cctx, Root); !errors.Is(err, context.Canceled) {
		t.Errorf("cancelled: %v", err)
	}
}
