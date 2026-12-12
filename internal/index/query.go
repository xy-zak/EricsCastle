package index

import (
	"cmp"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"ericscastle/internal/analysis"
	"ericscastle/internal/msg"
	"ericscastle/internal/openings"
)

// Query is a page of the library: filters, a sort and a window.
type Query struct {
	Q      string // every word must appear in the players, opening, ECO, event or site
	Player string // white or black, any case
	Colour string // "", white or black: the colour Player had
	Result string // "", win, loss, draw (win and loss are Player's), 1-0, 0-1 or 1/2-1/2
	Speed  string
	ECO    string // a prefix: "B9" finds B90 to B99
	// Opening is an ECO prefix ("B9") or words in the opening's name, any case: "sicilian najdorf",
	// "Queen's Gambit" (Accepted and Declined too)
	Opening string
	Source  string
	Owner   string // "", mine or others: games you play in (Mine), or the rest
	// Analysed is "", yes or no (a stale analysis counts as none; a game that can't be analysed, Row.Unanalysable, is
	// neither). Label is "" or a notable label the game has at least once, on the player's side when Player is set,
	// else on your side in your games, else on either side.
	Analysed  string
	Label     string
	Favourite string   // "" or yes: only the favourites
	Names     []string // your names, from the settings (the server fills it in, not the address)
	From      string   // YYYY-MM-DD, inclusive
	To        string   // YYYY-MM-DD, inclusive
	Sort      string   // a sort key, "-" first for descending; default -date
	Offset    int
	Limit     int // default 100, at most MaxLimit
}

// Facet is how many games (matching the other filters) have a value.
type Facet struct {
	Value string `json:"value"`
	Count int    `json:"count"`
}

// Page is the answer to a query.
type Page struct {
	Rows   []Row              `json:"rows"`
	Total  int                `json:"total"`
	Facets map[string][]Facet `json:"facets"`
}

const (
	DefaultLimit = 100
	MaxLimit     = 1000
	topFacets    = 50 // the player and ECO facets send only the most common this many
)

var (
	sortKeys = []string{"date", "white", "whiteElo", "black", "blackElo", "result", "opening", "speed", "plies", "accuracy"}
	results  = []string{"win", "loss", "draw", "1-0", "0-1", "1/2-1/2"}
	owners   = []string{"mine", "others"}
	isoDate  = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
)

// Why a query is refused (the server capitalises them).
var (
	errColour = msg.New("server.index.colour", "colour must be white or black")
	errResult = msg.New("server.index.result", "result must be win, loss, draw, 1-0, 0-1 or 1/2-1/2")
	errSpeed  = msg.New("server.index.speed", "speed must be one of {list}")
	errSource = msg.New("server.index.source", "source must be local, import, lichess or chesscom")
	errOwner  = msg.New("server.index.owner", "owner must be mine or others")
	errDate   = msg.New("server.index.date", "dates must look like 2026-12-03")
	errSort   = msg.New("server.index.sort", "sort must be one of {list}, with - in front for descending")
	errCount  = msg.New("server.index.count", "{name} must be a whole number, 0 or more")
	errYesNo  = msg.New("server.index.analysed", "analysed must be yes or no")
	errLabel  = msg.New("server.index.label", "label must be one of {list}")
	errFav    = msg.New("server.index.favourite", "favourite must be yes")
)

// queryKeys are the parameters ParseQuery reads, and nothing else. The server checks a POST body against them
// (POST /api/analyse-all, through QueryKeys), so a filter added here is accepted there at once.
var queryKeys = []string{
	"q", "player", "colour", "result", "speed", "eco", "source", "owner", "opening", "from", "to", "sort",
	"analysed", "label", "favourite", "limit", "offset",
}

// QueryKeys returns the names of the parameters ParseQuery reads.
func QueryKeys() []string { return slices.Clone(queryKeys) }

// ParseQuery reads a query from URL parameters. Its errors are sentences (msg)
// for the server to say.
func ParseQuery(v url.Values) (Query, error) {
	q := Query{
		Q:         strings.TrimSpace(v.Get("q")),
		Player:    strings.TrimSpace(v.Get("player")),
		Colour:    v.Get("colour"),
		Result:    v.Get("result"),
		Speed:     v.Get("speed"),
		ECO:       strings.ToUpper(strings.TrimSpace(v.Get("eco"))),
		Source:    v.Get("source"),
		Owner:     v.Get("owner"),
		Opening:   strings.TrimSpace(v.Get("opening")),
		From:      v.Get("from"),
		To:        v.Get("to"),
		Sort:      v.Get("sort"),
		Analysed:  v.Get("analysed"),
		Label:     v.Get("label"),
		Favourite: v.Get("favourite"),
		Limit:     DefaultLimit,
	}
	if q.Sort == "" {
		q.Sort = "-date"
	}
	switch {
	case q.Colour != "" && q.Colour != "white" && q.Colour != "black":
		return q, errColour.With()
	case q.Result != "" && !slices.Contains(results, q.Result):
		return q, errResult.With()
	case q.Speed != "" && !slices.Contains(Speeds, q.Speed):
		return q, errSpeed.With("list", strings.Join(Speeds, ", "))
	case q.Source != "" && !slices.Contains(Sources, q.Source):
		return q, errSource.With()
	case q.Owner != "" && !slices.Contains(owners, q.Owner):
		return q, errOwner.With()
	case q.From != "" && !isoDate.MatchString(q.From), q.To != "" && !isoDate.MatchString(q.To):
		return q, errDate.With()
	case q.Analysed != "" && q.Analysed != "yes" && q.Analysed != "no":
		return q, errYesNo.With()
	case q.Label != "" && !slices.Contains(analysis.Notable, q.Label):
		return q, errLabel.With("list", strings.Join(analysis.Notable, ", "))
	case q.Favourite != "" && q.Favourite != "yes":
		return q, errFav.With()
	case !slices.Contains(sortKeys, strings.TrimPrefix(q.Sort, "-")):
		return q, errSort.With("list", strings.Join(sortKeys, ", "))
	}
	for name, dst := range map[string]*int{"offset": &q.Offset, "limit": &q.Limit} {
		s := v.Get(name)
		if s == "" {
			continue
		}
		n, err := strconv.Atoi(s)
		if err != nil || n < 0 {
			return q, errCount.With("name", name)
		}
		*dst = n
	}
	if q.Limit == 0 || q.Limit > MaxLimit {
		q.Limit = min(max(q.Limit, DefaultLimit), MaxLimit)
	}
	return q, nil
}

// The facet dimensions; each filter belongs to one.
const (
	dimText = iota
	dimPlayer
	dimResult
	dimSpeed
	dimECO
	dimSource
	dimDate
	dimOwner
	dimAnalysed
	dimLabel
	dimFavourite
	dims
)

var facetDims = map[string]int{"player": dimPlayer, "result": dimResult, "speed": dimSpeed, "source": dimSource, "eco": dimECO,
	"owner": dimOwner, "analysed": dimAnalysed, "label": dimLabel, "favourite": dimFavourite}

// Query returns one page of matching rows, the number that match, and
// facet counts. Each facet counts the games that match every filter except
// its own, so the choices on offer don't vanish once one is picked. Win and
// loss with no player, and a colour with no player, match everything.
//
// Win and loss are part of the player filter (they say who won), so the
// player facet ignores them too: picking Won doesn't hide the other players.
func (x *Index) Query(q Query) Page {
	m := newMatcher(q)
	counts := map[string]map[string]int{}
	ignore := map[string][]int{}
	for name, d := range facetDims {
		counts[name] = map[string]int{}
		ignore[name] = []int{d}
	}
	if q.Result == "win" || q.Result == "loss" {
		ignore["player"] = append(ignore["player"], dimResult)
	}
	var hits []hit
	x.eachHit(m, func(e *entry, h hit, failed []int, ok bool) {
		if ok {
			hits = append(hits, h)
		}
		for name, ign := range ignore {
			if allIn(failed, ign) {
				countFacet(counts[name], name, e.Row, m)
			}
		}
	})

	sortHits(hits, q.Sort)
	page := Page{Total: len(hits), Facets: map[string][]Facet{}, Rows: []Row{}}
	if q.Offset < len(hits) {
		for _, h := range hits[q.Offset:min(len(hits), q.Offset+q.Limit)] {
			page.Rows = append(page.Rows, h.Row)
		}
	}
	for name, c := range counts {
		page.Facets[name] = topOf(c, name == "player" || name == "eco")
	}
	return page
}

// eachHit walks the index's entries and calls fn for each one that isn't broken, with its hit (ok) and the
// dimensions it failed (for the facets). Query and Match share the one loop.
func (x *Index) eachHit(m *matcher, fn func(e *entry, h hit, failed []int, ok bool)) {
	entries, meta := x.snapshot()
	m.fav = meta.favs
	for _, e := range entries {
		if e.Broken {
			continue
		}
		var failed []int
		for d := range dims {
			if !m.match(d, e) {
				failed = append(failed, d)
			}
		}
		h := hit{}
		ok := len(failed) == 0
		if ok {
			h = hit{Row: meta.with(e.Row), time: e.Time}
			m.mark(&h.Row)
			h.acc, h.hasAcc = m.accuracy(&e.Row)
		}
		fn(e, h, failed, ok)
	}
}

// allIn reports whether every dimension in failed is one of ign.
func allIn(failed, ign []int) bool {
	for _, d := range failed {
		if !slices.Contains(ign, d) {
			return false
		}
	}
	return true
}

func countFacet(c map[string]int, name string, r Row, m *matcher) {
	switch name {
	case "owner":
		if m.mine(&r) {
			c["mine"]++
		} else {
			c["others"]++
		}
	case "player":
		c[r.White]++
		if r.Black != r.White {
			c[r.Black]++
		}
	case "result":
		c[r.Result]++
	case "speed":
		c[r.Speed]++
	case "source":
		c[r.Source]++
	case "eco":
		if r.ECO != "" {
			c[r.ECO]++
		}
	case "analysed":
		if r.Analysed {
			c["yes"]++
		} else if !r.Unanalysable {
			c["no"]++
		}
	case "label":
		for _, l := range analysis.Notable {
			if m.hasLabel(&r, l) {
				c[l]++
			}
		}
	case "favourite":
		if m.fav[r.ID] {
			c["yes"]++
		}
	}
}

// sides are the sides of r that the label filter and the accuracy sort look at: the player's when the player
// filter is set, else yours in your games, else both.
func (m *matcher) sides(r *Row) (white, black bool) {
	if p := m.q.Player; p != "" {
		white, black = strings.EqualFold(r.White, p), strings.EqualFold(r.Black, p)
		if m.q.Colour == "white" {
			black = false
		} else if m.q.Colour == "black" {
			white = false
		}
		if white || black {
			return
		}
	}
	if m.mine(r) {
		white, black = m.mySide(r)
		if white || black {
			return
		}
	}
	return true, true
}

// mySide is which sides of r you play: the sides one of your names plays, if no engine plays them; in a game played
// here where neither name is yours, every side no engine plays (the person against the bot, both people in a game
// for two). It is the one rule for "your side": the label filter, the accuracy sort, the accuracy chart, Progress
// and the library's Accuracy column (through Row.You) all use it.
func (m *matcher) mySide(r *Row) (white, black bool) {
	white, black = !r.WhiteBot && m.names[strings.ToLower(r.White)], !r.BlackBot && m.names[strings.ToLower(r.Black)]
	if r.Source == "local" && !white && !black {
		return !r.WhiteBot, !r.BlackBot
	}
	return white, black
}

// mark sets h's Mine and You for your names.
func (m *matcher) mark(h *Row) {
	h.Mine, h.You = m.mine(h), ""
	if !h.Mine {
		return
	}
	switch w, b := m.mySide(h); {
	case w && b:
		h.You = "both"
	case w:
		h.You = "white"
	case b:
		h.You = "black"
	}
}

// hasLabel reports whether r has at least one move labelled label on the sides the filter looks at.
func (m *matcher) hasLabel(r *Row, label string) bool {
	if !r.Analysed || r.Counts == nil {
		return false
	}
	white, black := m.sides(r)
	return white && r.Counts.White.Get(label) > 0 || black && r.Counts.Black.Get(label) > 0
}

// accuracy is what the accuracy sort orders r by: the accuracy of the sides the filter looks at (their mean when
// both); ok is false for a game that isn't analysed.
func (m *matcher) accuracy(r *Row) (float64, bool) {
	if !r.Analysed || r.Accuracy == nil {
		return 0, false
	}
	white, black := m.sides(r)
	sum, n := 0.0, 0
	if white && r.Accuracy.White != nil {
		sum, n = sum+*r.Accuracy.White, n+1
	}
	if black && r.Accuracy.Black != nil {
		sum, n = sum+*r.Accuracy.Black, n+1
	}
	if n == 0 {
		return 0, false
	}
	return sum / float64(n), true
}

func topOf(c map[string]int, limit bool) []Facet {
	out := make([]Facet, 0, len(c))
	for v, n := range c {
		out = append(out, Facet{v, n})
	}
	slices.SortFunc(out, func(a, b Facet) int {
		return cmp.Or(cmp.Compare(b.Count, a.Count), cmp.Compare(a.Value, b.Value))
	})
	if limit && len(out) > topFacets {
		out = out[:topFacets]
	}
	return out
}

type matcher struct {
	q        Query
	words    []string
	from, to string // as PGN dates, 2026.12.03
	eco      string // the Opening filter as an ECO prefix
	opening  string // or as words in the opening's name
	names    map[string]bool
	fav      map[string]bool // the favourites (Index.meta), for the favourite filter
}

func newMatcher(q Query) *matcher {
	m := &matcher{
		q:     q,
		words: strings.Fields(strings.ToLower(q.Q)),
		from:  strings.ReplaceAll(q.From, "-", "."),
		to:    strings.ReplaceAll(q.To, "-", "."),
		names: map[string]bool{},
	}
	if openings.ECOLike(q.Opening) {
		m.eco = strings.ToUpper(q.Opening)
	} else {
		m.opening = q.Opening
	}
	for _, n := range q.Names {
		m.names[strings.ToLower(strings.TrimSpace(n))] = true
	}
	return m
}

// mine reports whether r is one of your games: played here, or with one of your names on a side an engine
// doesn't play.
func (m *matcher) mine(r *Row) bool {
	return r.Source == "local" || !r.WhiteBot && m.names[strings.ToLower(r.White)] || !r.BlackBot && m.names[strings.ToLower(r.Black)]
}

// Mark sets r's Mine and You for your names, as Query does.
func Mark(r *Row, names []string) {
	newMatcher(Query{Names: names}).mark(r)
}

// OpeningFilter is the Opening filter (Query.Opening: an ECO prefix, or words in the name) as a test of one row,
// for rows that aren't in the index (the game search).
func OpeningFilter(opening string) func(Row) bool {
	m := newMatcher(Query{Opening: strings.TrimSpace(opening)})
	return func(r Row) bool { return m.match(dimECO, &entry{Row: r}) }
}

// match reports whether e passes the filters of dimension d.
func (m *matcher) match(d int, e *entry) bool {
	r, q := &e.Row, &m.q
	isWhite := q.Player != "" && strings.EqualFold(r.White, q.Player)
	isBlack := q.Player != "" && strings.EqualFold(r.Black, q.Player)
	switch d {
	case dimText:
		for _, w := range m.words {
			if !strings.Contains(e.text, w) {
				return false
			}
		}
	case dimPlayer:
		switch {
		case q.Player == "":
		case q.Colour == "white":
			return isWhite
		case q.Colour == "black":
			return isBlack
		default:
			return isWhite || isBlack
		}
	case dimResult:
		switch q.Result {
		case "":
		case "draw":
			return r.Result == "1/2-1/2"
		case "win", "loss":
			if q.Player == "" {
				return true
			}
			won := q.Result == "win"
			white, black := "1-0", "0-1"
			if !won {
				white, black = black, white
			}
			return isWhite && r.Result == white || isBlack && r.Result == black
		default:
			return r.Result == q.Result
		}
	case dimSpeed:
		return q.Speed == "" || r.Speed == q.Speed
	case dimECO:
		if !strings.HasPrefix(r.ECO, q.ECO) || !strings.HasPrefix(r.ECO, m.eco) {
			return false
		}
		if m.opening != "" && !openings.Match(r.Opening, m.opening) {
			return false
		}
	case dimSource:
		return q.Source == "" || r.Source == q.Source
	case dimOwner:
		return q.Owner == "" || (q.Owner == "mine") == m.mine(r)
	case dimAnalysed:
		return q.Analysed == "" || (q.Analysed == "yes") == r.Analysed && !r.Unanalysable
	case dimLabel:
		return q.Label == "" || m.hasLabel(r, q.Label)
	case dimFavourite:
		return q.Favourite == "" || m.fav[r.ID]
	case dimDate:
		if m.from != "" && (r.Date == "" || r.Date < m.from) {
			return false
		}
		if m.to != "" && (r.Date == "" || r.Date > m.to) {
			return false
		}
	}
	return true
}

// cmpRating orders two ratings, with unknown ones (0) last either way round.
func cmpRating(a, b int, desc bool) int {
	switch {
	case a == b:
		return 0
	case a == 0, b == 0:
		c := cmp.Compare(b, a) // the known one first…
		if desc {
			c = -c // …and undone by the flip to descending
		}
		return c
	}
	return cmp.Compare(a, b)
}

var resultOrder = map[string]int{"1-0": 0, "1/2-1/2": 1, "0-1": 2, "*": 3}

// hit is a matching row, its UTCTime, which orders games on one day, and what the accuracy sort orders it by.
type hit struct {
	Row
	time   string
	acc    float64
	hasAcc bool
}

// sortHits sorts by key ("-" first for descending). Ties go newest first,
// then by id, so the order is always the same.
func sortHits(hits []hit, key string) {
	desc := strings.HasPrefix(key, "-")
	key = strings.TrimPrefix(key, "-")
	speed := func(s string) int { return slices.Index(Speeds, s) }
	slices.SortFunc(hits, func(a, b hit) int {
		var c int
		switch key {
		case "date":
			c = cmp.Or(cmp.Compare(a.Date, b.Date), cmp.Compare(a.time, b.time))
		case "white":
			c = cmp.Compare(strings.ToLower(a.White), strings.ToLower(b.White))
		case "black":
			c = cmp.Compare(strings.ToLower(a.Black), strings.ToLower(b.Black))
		case "whiteElo":
			c = cmpRating(a.WhiteElo, b.WhiteElo, desc)
		case "blackElo":
			c = cmpRating(a.BlackElo, b.BlackElo, desc)
		case "result":
			c = cmp.Compare(resultOrder[a.Result], resultOrder[b.Result])
		case "opening":
			c = cmp.Or(cmp.Compare(a.Opening, b.Opening), cmp.Compare(a.ECO, b.ECO))
		case "speed":
			c = cmp.Compare(speed(a.Speed), speed(b.Speed))
		case "plies":
			c = cmp.Compare(a.Plies, b.Plies)
		case "accuracy":
			switch {
			case a.hasAcc != b.hasAcc:
				c = 1 // the unanalysed one last…
				if a.hasAcc {
					c = -1
				}
				if desc {
					c = -c // …also when flipped below
				}
			default:
				c = cmp.Compare(a.acc, b.acc)
			}
		}
		if desc {
			c = -c
		}
		newest := cmp.Or(cmp.Compare(b.Date, a.Date), cmp.Compare(b.time, a.time))
		return cmp.Or(c, newest, cmp.Compare(a.ID, b.ID))
	})
}
