package lichess

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// ErrNoStudy is Lichess's 404 or 403 for a study: there is none with that id, or it isn't public (a private or
// unlisted study needs its member's token, and the Study tab asks anonymously).
var ErrNoStudy = errors.New("lichess: no such study, or it isn't public")

// maxStudyBytes is the most of a study's PGN that is read: a study has at most 64 chapters, and one of 8 MiB is
// far larger than any real one.
const maxStudyBytes = 8 << 20

var errStudyTooBig = errors.New("lichess: the study's PGN is larger than 8 MiB")

// StudyPGN fetches a study with all its chapters: GET /api/study/{id}.pgn, Accept: application/x-chess-pgn.
// modified is the Last-Modified Lichess gave (zero when it gave none). 404 and 403 are ErrNoStudy. A 429 is waited
// out once through Wait, as a person is waiting on this; one that still comes is ErrBusy. At most 8 MiB is read.
//
// It is anonymous unless the Client has a Token, which must then have the study:read scope (a token without it is
// refused even for a public study): the caller sends one only when the sign-in has the scope.
func (c *Client) StudyPGN(ctx context.Context, id string) (text string, modified time.Time, err error) {
	if !studyIDPattern.MatchString(id) {
		return "", time.Time{}, ErrNoStudy
	}
	path := "/api/study/" + url.PathEscape(id) + ".pgn"
	for try := 1; ; try++ {
		res, err := c.get(ctx, path, "application/x-chess-pgn")
		if err != nil {
			return "", time.Time{}, err
		}
		if res.StatusCode == http.StatusTooManyRequests && try < 2 {
			res.Body.Close()
			if err := c.waitOut(ctx, res); err != nil {
				return "", time.Time{}, err
			}
			continue
		}
		defer res.Body.Close()
		switch res.StatusCode {
		case http.StatusNotFound, http.StatusForbidden:
			return "", time.Time{}, ErrNoStudy
		}
		if err := c.status(res, path); err != nil {
			return "", time.Time{}, err
		}
		b, err := io.ReadAll(io.LimitReader(res.Body, maxStudyBytes+1))
		if err != nil {
			return "", time.Time{}, fmt.Errorf("lichess: %s: %w", path, err)
		}
		if len(b) > maxStudyBytes {
			return "", time.Time{}, errStudyTooBig
		}
		if t, err := http.ParseTime(res.Header.Get("Last-Modified")); err == nil {
			modified = t.UTC()
		}
		return string(b), modified, nil
	}
}

// StudyModified asks when a study last changed: HEAD /api/study/{id}.pgn and its Last-Modified (checked against the
// real site on 2026-12-08: it sends one, in the usual HTTP date form). The zero time is no answer: Lichess gave
// none. Errors are StudyPGN's (404 and 403 are ErrNoStudy; a 429 is ErrBusy at once, as this is only a look).
func (c *Client) StudyModified(ctx context.Context, id string) (time.Time, error) {
	if !studyIDPattern.MatchString(id) {
		return time.Time{}, ErrNoStudy
	}
	path := "/api/study/" + url.PathEscape(id) + ".pgn"
	res, err := c.do(ctx, http.MethodHead, path, nil, "", "application/x-chess-pgn")
	if err != nil {
		return time.Time{}, err
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusNotFound, http.StatusForbidden:
		return time.Time{}, ErrNoStudy
	}
	if err := c.status(res, path); err != nil {
		return time.Time{}, err
	}
	if t, err := http.ParseTime(res.Header.Get("Last-Modified")); err == nil {
		return t.UTC(), nil
	}
	return time.Time{}, nil
}

// UserStudy is one entry of a player's list of studies.
type UserStudy struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	CreatedAt int64    `json:"createdAt"` // ms since the epoch
	UpdatedAt int64    `json:"updatedAt"` // ms
	Topics    []string `json:"topics"`    // never nil
}

// The most of a player's list that is read: 1000 studies, or 4 MiB, whichever comes first (one of the most-read
// accounts has some 460, about 60 KB).
const (
	maxUserStudies = 1000
	maxUserBytes   = 4 << 20
)

// UserStudies lists the studies a player has made, newest change first as Lichess sends them: GET
// /api/study/by/{user}?topics=true, Accept: application/x-ndjson. Anonymous it is their public studies; with the
// Client's Token (which must have study:read) it is every study the signed-in account may see, private ones
// included. Lichess answers an empty list for a name that no player has, so the caller tells that from a player
// with no studies (User). A 429 is waited out once through Wait; one that still comes is ErrBusy. At most 1000
// studies are read.
func (c *Client) UserStudies(ctx context.Context, name string) ([]UserStudy, error) {
	if !userNamePattern.MatchString(name) {
		return nil, ErrNoPlayer
	}
	path := "/api/study/by/" + url.PathEscape(name) + "?topics=true"
	for try := 1; ; try++ {
		res, err := c.get(ctx, path, "application/x-ndjson")
		if err != nil {
			return nil, err
		}
		if res.StatusCode == http.StatusTooManyRequests && try < 2 {
			res.Body.Close()
			if err := c.waitOut(ctx, res); err != nil {
				return nil, err
			}
			continue
		}
		defer res.Body.Close()
		if err := c.status(res, path); err != nil {
			return nil, err
		}
		out := []UserStudy{}
		sc := bufio.NewScanner(io.LimitReader(res.Body, maxUserBytes))
		sc.Buffer(make([]byte, 0, 64<<10), 1<<20)
		for sc.Scan() && len(out) < maxUserStudies {
			line := strings.TrimSpace(sc.Text())
			if line == "" {
				continue
			}
			var s UserStudy
			if err := json.Unmarshal([]byte(line), &s); err != nil || !studyIDPattern.MatchString(s.ID) {
				continue // a line that isn't a study is passed over, not the whole list lost
			}
			if s.Topics == nil {
				s.Topics = []string{}
			}
			out = append(out, s)
		}
		if err := sc.Err(); err != nil && len(out) == 0 {
			return nil, fmt.Errorf("lichess: %s: %w", path, err)
		}
		return out, nil
	}
}

var (
	// userNamePattern is what a Lichess name can be: letters, digits, _ and -, 2 to 30 long (the address is built
	// from it, so nothing else goes in).
	userNamePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{2,30}$`)
	studyIDPattern  = regexp.MustCompile(`^[A-Za-z0-9]{8}$`)
	// lichess.org/study/<id>[/<chapter>][.pgn], with or without the scheme and www. Anything after the id or the
	// chapter that is a ? or # is dropped before this is matched.
	studyLink = regexp.MustCompile(`^(?i:https?://)?(?i:www\.)?(?i:lichess\.org)/study/([A-Za-z0-9]{8})(?:/([A-Za-z0-9]{8}))?(?:\.pgn)?/?$`)
)

// ParseStudyRef reads what a person gives to name a Lichess study: its address
// (https://lichess.org/study/ABCDEFGH, with or without the scheme and www., a /CHAPTER1 after it, a .pgn, a ?… or
// #…) or the bare 8-character id. chapter is "" unless the address names one. Another site, another path (a game's
// address, lichess.org/abcdEFGH, is not a study) or any other text is not ok.
func ParseStudyRef(s string) (study, chapter string, ok bool) {
	s = strings.TrimSpace(s)
	if studyIDPattern.MatchString(s) {
		return s, "", true
	}
	if i := strings.IndexAny(s, "?#"); i >= 0 {
		s = s[:i]
	}
	m := studyLink.FindStringSubmatch(s)
	if m == nil {
		return "", "", false
	}
	return m[1], m[2], true
}
