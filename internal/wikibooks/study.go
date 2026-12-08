package wikibooks

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/corentings/chess/v2"

	"ericscastle/internal/pgn"
)

// MaxChapters is the most chapters a study from Wikibooks has: Lichess's limit for a study (and so the shelf's).
const MaxChapters = 64

// MaxDepth is the most extra moves under the chosen page that "Add as a study" goes down.
const MaxDepth = 3

// StudyID is the shelf's id for the study of title's page: "st-wb-" and 12 hex digits of the hash of the title,
// so adding the same opening twice is the same study.
func StudyID(title string) string {
	sum := sha256.Sum256([]byte(title))
	return "st-wb-" + hex.EncodeToString(sum[:])[:12]
}

// PageSource gives pages; Source (a Cache and its Client) is the real one, a map in the tests.
type PageSource interface {
	Page(ctx context.Context, title string) (*Page, error)
}

// Builder makes studies from pages. Index nil is the embedded one.
type Builder struct {
	Pages PageSource
	Index *Index
}

// Result is a study ready to import: its PGN and what the import needs to describe it.
type Result struct {
	Name     string   // the study's name: "Chess Opening Theory: Ruy López / Spanish game"
	URL      string   // the first page's address
	ECO      string   // the first page's ECO code, or ""
	PGN      string   // the multi-game PGN, one game per chapter
	Chapters int      // the games in it
	Left     int      // pages under the first one that didn't fit in max chapters
	Failed   []string // titles of pages that couldn't be fetched (the study has no chapter for them)
}

// Study builds the study of title's page and the pages under it down to depth more moves (0 to MaxDepth), at most
// max chapters (0 or more than MaxChapters is MaxChapters), the first page first and the others fewest moves first.
// Pages come from the index: titles that extend title. A page that can't be fetched is left out and named in Failed;
// the first page failing, the site being busy, or ctx ending is an error.
//
// Each chapter is a game that starts at the start position:
//   - tags: Event, Site and Source (the page's address), StudyName, ChapterName (its moves, and the page's name),
//     Orientation, ECO and Opening when the page says them, Annotator "Wikibooks contributors", License;
//   - the mainline is the page's own moves, ending at the position the page is about, where the page's
//     paragraphs are the comment, ending with the attribution line;
//   - then the moves it offers next: the first as the mainline's last move, the others as variations, each
//     commented with the response's name. A theory-table line that starts with a response goes on as that
//     response's line (its evaluation as the glyph on its last move), and one that starts with another move is a
//     variation of its own.
//
// Orientation is the side that made the first page's last move (the side that chose the opening, studied from
// its side: the Najdorf from Black's, the Evans gambit from White's); White for the start position. It is the same
// in every chapter, so the board doesn't turn from one to the next.
func (b *Builder) Study(ctx context.Context, title string, depth, max int) (*Result, error) {
	idx := b.Index
	if idx == nil {
		idx = Default()
	}
	if !idx.Has(title) {
		return nil, errNotTitle.Wrap(ErrNotPosition, "title", title)
	}
	if max <= 0 || max > MaxChapters {
		max = MaxChapters
	}
	depth = max0(min(depth, MaxDepth))
	titles := append([]string{title}, idx.Under(title, depth)...)
	res := &Result{}
	if len(titles) > max {
		res.Left = len(titles) - max
		titles = titles[:max]
	}

	sans, err := Moves(title)
	if err != nil {
		return nil, err
	}
	orientation := "white"
	if len(sans) > 0 && len(sans)%2 == 0 {
		orientation = "black"
	}

	var games []string
	for i, t := range titles {
		// a page being fetched finishes for the cache (Cache.Get), but no next one is asked once the request has ended
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		p, err := b.Pages.Page(ctx, t)
		if err != nil {
			if i > 0 && !errors.Is(err, ErrBusy) && ctx.Err() == nil {
				res.Failed = append(res.Failed, t)
				continue
			}
			return nil, err
		}
		if i == 0 {
			res.URL, res.ECO = p.URL, p.ECOCode()
			res.Name = Root + ": " + firstNonEmpty(p.Name, nameOfMoves(sans))
		}
		game, err := chapter(p, t, res.Name, orientation)
		if err != nil {
			if i == 0 {
				return nil, err
			}
			res.Failed = append(res.Failed, t)
			continue
		}
		games = append(games, game)
	}
	res.Chapters = len(games)
	res.PGN = strings.Join(games, "\n")
	return res, nil
}

func max0(n int) int {
	if n < 0 {
		return 0
	}
	return n
}

func nameOfMoves(sans []string) string {
	if len(sans) == 0 {
		return "Starting position"
	}
	return FormatLine(0, sans)
}

// chapter writes page p (asked for as title) as one game.
func chapter(p *Page, title, studyName, orientation string) (string, error) {
	sans, err := Moves(title)
	if err != nil {
		return "", err
	}
	pos, err := pgn.Position("")
	if err != nil {
		return "", err
	}
	tree := &pgn.Tree{Result: "*"}
	var line []*pgn.Node // the mainline's nodes so far
	played := make([]string, 0, len(sans))
	for i, s := range sans {
		m, err := pgn.DecodeSAN(pos, s)
		if err != nil {
			return "", errMove.Wrap(ErrNotPosition, "title", title, "move", s)
		}
		n := &pgn.Node{SAN: pgn.SAN(pos, m), UCI: pgn.UCI(m), Number: i/2 + 1, Black: i%2 == 1}
		pos = pos.Update(m)
		if len(line) == 0 {
			tree.Moves = []*pgn.Node{n}
		} else {
			line[len(line)-1].Children = []*pgn.Node{n}
		}
		line = append(line, n)
		played = append(played, n.SAN)
	}

	text := strings.Join(append(append([]string{}, p.Paragraphs...), p.Attribution()), "\n\n")
	var offers *[]*pgn.Node // where the next moves go
	if len(line) == 0 {
		tree.Comment = text
		offers = &tree.Moves
	} else {
		line[len(line)-1].Comment = text
		offers = &line[len(line)-1].Children
	}
	*offers = nextMoves(p, pos, len(sans))

	name := firstNonEmpty(p.Name, "")
	chapterName := nameOfMoves(played)
	if name != "" && len(played) > 0 {
		chapterName += " · " + name
	} else if name != "" {
		chapterName = name
	}
	chapterName = truncate(chapterName, 100)

	tags := pgn.Tags{
		{Name: "Event", Value: studyName + ": " + chapterName},
		{Name: "Site", Value: p.URL},
		{Name: "Source", Value: p.URL},
		{Name: "StudyName", Value: studyName},
		{Name: "ChapterName", Value: chapterName},
		{Name: "Orientation", Value: orientation},
	}
	if eco := p.ECOCode(); eco != "" {
		tags = append(tags, pgn.Tag{Name: "ECO", Value: eco})
	}
	if name != "" {
		tags = append(tags, pgn.Tag{Name: "Opening", Value: name})
	}
	tags = append(tags,
		pgn.Tag{Name: "Annotator", Value: Authors},
		pgn.Tag{Name: "License", Value: Licence},
		pgn.Tag{Name: "Result", Value: "*"},
	)
	tree.Tags = tags
	return tree.PGN(nil), nil
}

// nextMoves are the nodes for the moves the page offers from pos (plies half-moves in): the responses, then the
// theory table's lines as described on Study. The first node is the mainline.
func nextMoves(p *Page, pos *chess.Position, plies int) []*pgn.Node {
	var out []*pgn.Node
	byUCI := map[string]*pgn.Node{}
	add := func(san, name string) *pgn.Node {
		m, err := pgn.DecodeSAN(pos, san)
		if err != nil {
			return nil
		}
		n := &pgn.Node{SAN: pgn.SAN(pos, m), UCI: pgn.UCI(m), Number: plies/2 + 1, Black: plies%2 == 1, Comment: name}
		if byUCI[n.UCI] != nil {
			return nil
		}
		byUCI[n.UCI] = n
		out = append(out, n)
		return n
	}
	for _, r := range p.Responses {
		add(r.SAN, r.Name)
	}
	for _, row := range p.Table {
		if len(row.Line) == 0 {
			continue
		}
		m, err := pgn.DecodeSAN(pos, row.Line[0])
		if err != nil {
			continue
		}
		first := byUCI[pgn.UCI(m)]
		switch {
		case first == nil:
			first = add(row.Line[0], row.Name)
		case len(first.Children) > 0:
			continue // another row went on from this response already
		}
		if first == nil {
			continue
		}
		// the rest of the line, from the position after its first move
		cur, p2 := first, pos.Update(m)
		last := first
		for i, s := range row.Line[1:] {
			m2, err := pgn.DecodeSAN(p2, s)
			if err != nil {
				break
			}
			n := &pgn.Node{SAN: pgn.SAN(p2, m2), UCI: pgn.UCI(m2), Number: (plies+i+1)/2 + 1, Black: (plies+i+1)%2 == 1}
			cur.Children = []*pgn.Node{n}
			cur, last = n, n
			p2 = p2.Update(m2)
		}
		if nag := evalNAGs[row.Eval]; nag != 0 {
			last.NAGs = []int{nag}
		}
	}
	return out
}

// evalNAGs are the table's evaluation marks as PGN's numeric annotation glyphs.
var evalNAGs = map[string]int{
	"=": 10, "∞": 13, "+=": 14, "+/=": 14, "⩲": 14, "=+": 15, "=/+": 15, "⩱": 15,
	"+/-": 16, "±": 16, "-/+": 17, "∓": 17, "+-": 18, "-+": 19,
}

// truncate cuts s to n runes, with an ellipsis.
func truncate(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return strings.TrimSpace(string(r[:n-1])) + "…"
}
