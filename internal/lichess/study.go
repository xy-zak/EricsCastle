package lichess

import (
	"context"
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

// StudyPGN fetches a public study with all its chapters: GET /api/study/{id}.pgn, Accept: application/x-chess-pgn.
// modified is the Last-Modified Lichess gave (zero when it gave none). 404 and 403 are ErrNoStudy. A 429 is waited
// out once through Wait, as a person is waiting on this; one that still comes is ErrBusy. At most 8 MiB is read.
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

var (
	studyIDPattern = regexp.MustCompile(`^[A-Za-z0-9]{8}$`)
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
