// Package wikibooks is Eric's Castle's side of Wikibooks' *Chess Opening Theory* (https://en.wikibooks.org/wiki/Chess_Opening_Theory,
// CC BY-SA 4.0): about 2,700 pages, one per position, titled by the moves that reach it
// ("Chess Opening Theory/1. e4/1...e5/2. Nf3"). docs/STUDY.md, step 10.
//
//   - index.go: which page is for which position. The list of titles is embedded (index.txt.gz, made by
//     `go run ./scripts/wikibooks-index`); a title is its moves, so replaying them gives the position and
//     transpositions find the same page. Titles are a fact, not text: the index may ship with the app.
//   - client.go, wikitext.go: a page's text, fetched from the MediaWiki API when asked for, turned into plain
//     paragraphs and the moves it offers next. Never shipped, never HTML.
//   - cache.go: those pages, kept in the data folder for 30 days.
//   - study.go: a page and the pages under it as a multi-game PGN, one chapter each, for the Study shelf.
//
// Everywhere the text is shown or saved it carries its attribution: the page's title and link, "Wikibooks
// contributors", and the licence (Attribution below).
package wikibooks

import (
	"errors"
	"regexp"
	"strconv"
	"strings"

	"github.com/corentings/chess/v2"

	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
)

// Root is the book's first page, the start position; every other page's title begins with Root + "/".
const Root = "Chess Opening Theory"

// The licence and who wrote the text: shown with every page and saved in every study made from one.
const (
	Authors     = "Wikibooks contributors"
	Licence     = "CC BY-SA 4.0"
	LicenceURL  = "https://creativecommons.org/licenses/by-sa/4.0/"
	DefaultSite = "https://en.wikibooks.org"
)

// Errors in titles. They are fragments the server puts into its sentences.
var (
	errNotTitle = msg.New("server.wikibooks.notTitle", `"{title}" isn't a Chess Opening Theory page`)
	errMove     = msg.New("server.wikibooks.badMove", `"{title}": "{move}" isn't a legal move there`)
)

// ErrNotPosition is a title that isn't a position's moves (a subpage, a typo, an odd notation).
var ErrNotPosition = errors.New("wikibooks: not a position's title")

// moveSeg is "3. Bb5" (white), "3...Bb5" (black; the wiki also has "3....Bb5"), and the same with no space after
// the dots ("5.c3"). bareSeg is a segment with no number at all ("Qh4+"), which a few pages have.
var (
	moveSeg = regexp.MustCompile(`^(\d{1,3})(\.{1,4}|\.?…)\s*(\S.*)$`)
	bareSeg = regexp.MustCompile(`^(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=?[QRBN])?|O-O(?:-O)?|0-0(?:-0)?)[+#!?]*$`)
)

// blackDots is whether the dots after a move number mean Black's move ("...", four dots, or the ellipsis character),
// and not White's single ".".
func blackDots(d string) bool { return strings.Contains(d, "…") || len(d) >= 2 }

// Moves is the SAN moves a page's title spells ("Chess Opening Theory/1. e4/1...e5" → e4, e5): every segment after
// the root is one half-move, "n." for White's and "n..." for Black's, in step with the ply it stands at. The wiki's
// own slips are forgiven: a wrong move number, no space after the dots, four dots, a segment with no number. The
// moves aren't played here (Replay does that, and refuses what isn't legal). The root is no moves.
func Moves(title string) ([]string, error) {
	if title == Root {
		return nil, nil
	}
	rest, ok := strings.CutPrefix(title, Root+"/")
	if !ok || rest == "" {
		return nil, errNotTitle.Wrap(ErrNotPosition, "title", title)
	}
	segs := strings.Split(rest, "/")
	sans := make([]string, 0, len(segs))
	for i, seg := range segs {
		if m := moveSeg.FindStringSubmatch(seg); m != nil {
			black := blackDots(m[2])
			if black != (i%2 == 1) {
				return nil, errNotTitle.Wrap(ErrNotPosition, "title", title)
			}
			sans = append(sans, strings.TrimSpace(m[3]))
		} else if bareSeg.MatchString(seg) {
			sans = append(sans, seg)
		} else {
			return nil, errNotTitle.Wrap(ErrNotPosition, "title", title)
		}
	}
	return sans, nil
}

// Title is the page title for the moves from the start position, as the wiki writes it: Title(["e4","e5"]) is
// "Chess Opening Theory/1. e4/1...e5". No moves is Root.
func Title(sans []string) string {
	var b strings.Builder
	b.WriteString(Root)
	for i, s := range sans {
		b.WriteByte('/')
		b.WriteString(strconv.Itoa(i/2 + 1))
		if i%2 == 0 {
			b.WriteString(". ")
		} else {
			b.WriteString("...")
		}
		b.WriteString(s)
	}
	return b.String()
}

// URL is the page's address on the site (base "" is English Wikibooks): https://en.wikibooks.org/wiki/Chess_Opening_Theory/1._e4
func URL(base, title string) string {
	if base == "" {
		base = DefaultSite
	}
	return strings.TrimSuffix(base, "/") + "/wiki/" + strings.ReplaceAll(escapePath(title), "%20", "_")
}

// escapePath percent-encodes a title for a URL path, keeping "/" , ":" and the characters a wiki leaves as they are.
func escapePath(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', strings.IndexByte("/-_.~:!*'()+,;=@", c) >= 0:
			b.WriteByte(c)
		case c == ' ':
			b.WriteString("_")
		default:
			b.WriteString("%" + strings.ToUpper(strconv.FormatInt(int64(c)+256, 16)[1:]))
		}
	}
	return b.String()
}

// Replay plays a title's moves from the start and returns the position it reaches and its key (pgn.Key).
// It is ErrNotPosition for a title that doesn't spell legal moves.
func Replay(title string) (*chess.Position, string, error) {
	sans, err := Moves(title)
	if err != nil {
		return nil, "", err
	}
	pos, err := pgn.Position("")
	if err != nil {
		return nil, "", err
	}
	for _, s := range sans {
		m, err := pgn.DecodeSAN(pos, s)
		if err != nil {
			return nil, "", errMove.Wrap(ErrNotPosition, "title", title, "move", s)
		}
		pos = pos.Update(m)
	}
	return pos, pgn.Key(pos), nil
}
