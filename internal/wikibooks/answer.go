package wikibooks

import (
	"regexp"
	"strings"
	"time"

	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
)

var (
	errBadMoves = msg.New("server.wikibooks.badMoves", `"{move}" isn't a legal move there.`)
	errNoPage   = msg.New("server.wikibooks.noPage", "Chess Opening Theory has no page for that position.")
)

// Answer is a page as the reader's pane gets it (GET /api/wikibooks): the Page with its moves linked to the
// pages that exist, the theory table's lines written out, and the licence the text goes with.
type Answer struct {
	Title      string           `json:"title"`
	URL        string           `json:"url"`
	Name       string           `json:"name,omitempty"`
	ECO        string           `json:"eco,omitempty"`
	Paragraphs []string         `json:"paragraphs"`
	Responses  []AnswerResponse `json:"responses"`
	Table      []AnswerRow      `json:"table"`
	Revision   int64            `json:"revision"`
	Authors    string           `json:"authors"` // "Wikibooks contributors": the shelf and the pane say it in the user's language
	Licence    string           `json:"licence"`
	LicenceURL string           `json:"licenceUrl"`
	Fetched    time.Time        `json:"fetched"`
	Also       []string         `json:"also,omitempty"` // the other pages for this position (transpositions)
}

// AnswerResponse is a move the page offers; Title is the page for the position after it, when the book has one.
type AnswerResponse struct {
	SAN   string `json:"san"`
	UCI   string `json:"uci"`
	Name  string `json:"name,omitempty"`
	Title string `json:"title,omitempty"`
}

// AnswerRow is a theory-table line: Text is "3...a6 4. Ba4 Nf6", UCI the same moves for the board.
type AnswerRow struct {
	Name string   `json:"name,omitempty"`
	Text string   `json:"text"`
	SAN  []string `json:"san"`
	UCI  []string `json:"uci"`
	Eval string   `json:"eval,omitempty"`
}

// BuildAnswer is p as the pane gets it. idx links each response to its page (nil is the embedded index); also
// is the other titles for the position.
func BuildAnswer(p *Page, idx *Index, also []string) *Answer {
	if idx == nil {
		idx = Default()
	}
	a := &Answer{
		Title: p.Title, URL: p.URL, Name: p.Name, ECO: p.ECO, Paragraphs: p.Paragraphs, Revision: p.Revision,
		Authors: Authors, Licence: Licence, LicenceURL: LicenceURL, Fetched: p.Fetched, Also: also,
		Responses: []AnswerResponse{}, Table: []AnswerRow{},
	}
	if a.Paragraphs == nil {
		a.Paragraphs = []string{}
	}
	pos, _, err := Replay(p.Title)
	sans, _ := Moves(p.Title)
	for _, r := range p.Responses {
		ar := AnswerResponse{SAN: r.SAN, UCI: r.UCI, Name: r.Name}
		if err == nil && r.UCI != "" {
			if m, e := pgn.DecodeUCI(pos, r.UCI); e == nil {
				titles := idx.Lookup(pgn.Key(pos.Update(m)))
				for _, t := range titles { // the page below this one, if there is one, else the shortest
					if strings.HasPrefix(t, p.Title+"/") {
						ar.Title = t
						break
					}
				}
				if ar.Title == "" && len(titles) > 0 {
					ar.Title = titles[0]
				}
			}
		}
		a.Responses = append(a.Responses, ar)
	}
	if err != nil {
		return a
	}
	for _, row := range p.Table {
		ar := AnswerRow{Name: row.Name, Text: FormatLine(len(sans), row.Line), SAN: row.Line, UCI: []string{}, Eval: row.Eval}
		cur := pos
		for _, s := range row.Line {
			m, e := pgn.DecodeSAN(cur, s)
			if e != nil {
				break
			}
			ar.UCI = append(ar.UCI, pgn.UCI(m))
			cur = cur.Update(m)
		}
		if len(ar.UCI) == len(ar.SAN) {
			a.Table = append(a.Table, ar)
		}
	}
	return a
}

var (
	reMoveNumber = regexp.MustCompile(`^\d{1,3}(?:\.{1,4}|…)`)
	reResult     = regexp.MustCompile(`^(?:1-0|0-1|1/2-1/2|\*)$`)
)

// FindMoves is the page for moves typed as text ("1. e4 e5 2. Nf3", "e4 e5 Nf3"): the page whose title spells them
// when there is one, else the shortest page for the same position. "" is the root. It says which move is wrong, or
// that the book has no page there (ErrMissing).
func (x *Index) FindMoves(text string) (string, error) {
	sans, keys, err := readMoves(text)
	if err != nil {
		return "", err
	}
	if t, ok := x.pageAt(sans, keys, len(sans)); ok {
		return t, nil
	}
	return "", errNoPage.Wrap(ErrMissing)
}

// FindNearest is FindMoves for a line that is only a pointer to the book (an opening's name, not moves somebody wants
// exactly): the page for the whole line when there is one, else the page for the longest start of it that has one
// (the book's first page at worst). exact says which. It is the moves' own errors otherwise.
func (x *Index) FindNearest(text string) (title string, exact bool, err error) {
	sans, keys, err := readMoves(text)
	if err != nil {
		return "", false, err
	}
	for n := len(sans); n >= 0; n-- {
		if t, ok := x.pageAt(sans, keys, n); ok {
			return t, n == len(sans), nil
		}
	}
	return "", false, errNoPage.Wrap(ErrMissing)
}

// readMoves is the SAN moves in text, move numbers and results dropped, and the position key before the first and
// after each (so one more than there are moves). The first move that isn't legal is the error.
func readMoves(text string) (sans, keys []string, err error) {
	pos, err := pgn.Position("")
	if err != nil {
		return nil, nil, err
	}
	keys = []string{pgn.Key(pos)}
	for _, tok := range strings.Fields(strings.ReplaceAll(text, " ", " ")) {
		tok = strings.TrimSpace(reMoveNumber.ReplaceAllString(tok, ""))
		if tok == "" || reResult.MatchString(tok) {
			continue
		}
		m, err := pgn.DecodeSAN(pos, tok)
		if err != nil {
			return nil, nil, errBadMoves.Wrap(ErrNotPosition, "move", tok)
		}
		sans = append(sans, pgn.SAN(pos, m))
		pos = pos.Update(m)
		keys = append(keys, pgn.Key(pos))
	}
	return sans, keys, nil
}

// pageAt is the page for the first n of the moves: the one whose title spells them, else the shortest for the same position.
func (x *Index) pageAt(sans, keys []string, n int) (string, bool) {
	if t := Title(sans[:n]); x.Has(t) {
		return t, true
	}
	if titles := x.Lookup(keys[n]); len(titles) > 0 {
		return titles[0], true
	}
	return "", false
}

// Counts is how many chapters the study of title makes at each depth 0 to MaxDepth: the page and the pages under
// it, at most MaxChapters.
func (x *Index) Counts(title string) []int {
	out := make([]int, MaxDepth+1)
	for d := range out {
		out[d] = min(1+len(x.Under(title, d)), MaxChapters)
	}
	return out
}

// NotAPage is the error for a title that isn't a page in the index.
func NotAPage(title string) error { return errNotTitle.Wrap(ErrNotPosition, "title", title) }
