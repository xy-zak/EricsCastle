// Command wikibooks-index makes internal/wikibooks/index.txt.gz: the titles of Wikibooks' *Chess Opening Theory*
// pages, which is all the app needs to know which page is for which position (a title is its moves).
//
// Run it again when you want newer pages (the book grows slowly; once a year is plenty):
//
//	go run ./scripts/wikibooks-index                 # writes internal/wikibooks/index.txt.gz
//	go run ./scripts/wikibooks-index -v              # also lists every title it skipped
//	go run ./scripts/wikibooks-index -out /tmp/x.gz  # somewhere else
//
// It lists the pages with the MediaWiki API (action=query&list=allpages, about twelve requests), as politely as
// Wikimedia asks: the app's User-Agent (no personal detail), maxlag=5, one request at a time with a pause, and a wait
// and retry on 429 or a maxlag answer. Each title is replayed from the start position; one that isn't a position's
// moves (a subpage, a typo, an odd notation) is skipped and counted. The text of the pages is not fetched: the app
// fetches a page when Eric opens it (internal/wikibooks).
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"time"

	"ericscastle/internal/useragent"
	"ericscastle/internal/wikibooks"
)

const pause = time.Second

func main() {
	out := flag.String("out", "internal/wikibooks/index.txt.gz", "the file to write")
	base := flag.String("site", wikibooks.DefaultSite, "the wiki's address")
	verbose := flag.Bool("v", false, "list every skipped title")
	flag.Parse()
	if err := run(*base, *out, *verbose); err != nil {
		fmt.Fprintln(os.Stderr, "wikibooks-index:", err)
		os.Exit(1)
	}
}

func run(base, out string, verbose bool) error {
	// Redirects ("1. e4/1...e5/2. d4/2...exd4" → another page) are left out of the index: the position a redirect's
	// title spells isn't always the position its target is for, and the target is in the index anyway.
	titles, err := listPages(base, "nonredirects")
	if err != nil {
		return err
	}
	redirects, err := listPages(base, "redirects")
	if err != nil {
		return err
	}
	var keep, skipped []string
	for _, t := range titles {
		if _, _, err := wikibooks.Replay(t); err != nil {
			skipped = append(skipped, t)
			continue
		}
		keep = append(keep, t)
	}
	idx := wikibooks.NewIndex(keep)
	f, err := os.Create(out)
	if err != nil {
		return err
	}
	if err := wikibooks.WriteIndex(f, keep); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	st, _ := os.Stat(out)

	fmt.Printf("pages listed:   %d (and %d redirects, left out)\n", len(titles), len(redirects))
	fmt.Printf("kept:           %d (plus the root page)\n", len(keep))
	fmt.Printf("positions:      %d (%d pages are transpositions of another's position)\n", idx.Keys(), idx.Len()-idx.Keys())
	fmt.Printf("skipped:        %d\n", len(skipped))
	sort.Strings(skipped)
	for i, t := range skipped {
		if !verbose && i >= 15 {
			fmt.Printf("  … and %d more (-v lists them)\n", len(skipped)-i)
			break
		}
		fmt.Println("  ", t)
	}
	if st != nil {
		fmt.Printf("%s: %d bytes\n", out, st.Size())
	}
	return nil
}

// listPages is every title under "Chess Opening Theory/" in the main namespace: redirects is "nonredirects" or
// "redirects".
func listPages(base, redirects string) ([]string, error) {
	ua := useragent.String("dev", "")
	var titles []string
	cont := ""
	for {
		q := url.Values{
			"action": {"query"}, "list": {"allpages"}, "apprefix": {wikibooks.Root + "/"}, "apnamespace": {"0"},
			"aplimit": {"max"}, "apfilterredir": {redirects}, "format": {"json"}, "formatversion": {"2"}, "maxlag": {"5"},
		}
		if cont != "" {
			q.Set("apcontinue", cont)
		}
		var res struct {
			Error    *struct{ Code, Info string } `json:"error"`
			Continue struct {
				APContinue string `json:"apcontinue"`
			} `json:"continue"`
			Query struct {
				AllPages []struct {
					Title string `json:"title"`
				} `json:"allpages"`
			} `json:"query"`
		}
		if err := get(strings.TrimSuffix(base, "/")+"/w/api.php?"+q.Encode(), ua, &res); err != nil {
			return nil, err
		}
		for _, p := range res.Query.AllPages {
			titles = append(titles, p.Title)
		}
		if res.Continue.APContinue == "" {
			return titles, nil
		}
		cont = res.Continue.APContinue
		time.Sleep(pause)
	}
}

// get fetches u as JSON, waiting and trying again (up to 6 times) on a 429, a 5xx, or a maxlag answer.
func get(u, ua string, v any) error {
	wait := 5 * time.Second
	for try := 0; try < 6; try++ {
		req, err := http.NewRequest(http.MethodGet, u, nil)
		if err != nil {
			return err
		}
		req.Header.Set("User-Agent", ua)
		req.Header.Set("Accept", "application/json")
		res, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
		if err != nil {
			return err
		}
		body, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
		res.Body.Close()
		if err != nil {
			return err
		}
		busy := res.StatusCode == http.StatusTooManyRequests || res.StatusCode >= 500
		if res.StatusCode == http.StatusOK {
			var e struct{ Error *struct{ Code string } }
			if json.Unmarshal(body, &e) == nil && e.Error != nil && e.Error.Code == "maxlag" {
				busy = true
			} else {
				return json.Unmarshal(body, v)
			}
		}
		if !busy {
			return fmt.Errorf("%s", res.Status)
		}
		fmt.Fprintf(os.Stderr, "the wiki is busy (%s): waiting %s\n", res.Status, wait)
		time.Sleep(wait)
		wait *= 2
	}
	return fmt.Errorf("the wiki stayed busy")
}
