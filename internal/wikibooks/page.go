package wikibooks

import (
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/corentings/chess/v2"

	"ericscastle/internal/pgn"
)

// Page is one Wikibooks page as the app uses it: the prose as plain paragraphs, the moves it offers next, the
// header's name and ECO, and the theory table when it could be read. It is what the cache keeps (JSON), so it
// holds no HTML and nothing that depends on the index.
type Page struct {
	Title      string     `json:"title"`    // "Chess Opening Theory/1. e4/1...e5"
	URL        string     `json:"url"`      // https://en.wikibooks.org/wiki/Chess_Opening_Theory/1._e4/1...e5
	Revision   int64      `json:"revision"` // the revision the text was read from
	Name       string     `json:"name,omitempty"`
	ECO        string     `json:"eco,omitempty"` // as the page writes it: "C60—99", "B00–B99, C00–99", "B90"
	Paragraphs []string   `json:"paragraphs"`
	Responses  []Response `json:"responses"`
	Table      []Row      `json:"table"` // the theory table's lines, if the page has one that could be read
	Fetched    time.Time  `json:"fetched"`
}

// Response is a move the page offers next, from its header's list or, when it has none, from the links to its
// subpages. When the page's position is known the move is checked: SAN is the library's spelling and UCI is set.
type Response struct {
	SAN  string `json:"san"`
	UCI  string `json:"uci,omitempty"`
	Name string `json:"name,omitempty"` // "Morphy's defence"
}

// Row is a line of the theory table: moves from the page's position, with the name and the evaluation the table
// gives.
type Row struct {
	Name string   `json:"name,omitempty"`
	Line []string `json:"line"`           // SAN, from the page's position; at least one move
	Eval string   `json:"eval,omitempty"` // "=", "+=", "∞" …
}

// ECOCode is the first ECO code in the page's ECO text ("B00–B99, C00–99" → "B00"), or "".
func (p *Page) ECOCode() string {
	if m := reECO.FindString(p.ECO); m != "" {
		return m
	}
	return ""
}

var reECO = regexp.MustCompile(`[A-E]\d\d`)

// Attribution is the line that goes with the page's text wherever it is shown or saved.
func (p *Page) Attribution() string {
	return `Wikibooks, "` + p.Title + `" (` + p.URL + `), by ` + Authors + `, ` + Licence + ` (` + LicenceURL + `).`
}

// ParsePage reads a page from its wikitext. base is the site's address ("" is English Wikibooks), for the page's
// URL. It never fails: a page whose header or table can't be read is a page without them.
func ParsePage(base, title string, revision int64, wikitext string) *Page {
	p := &Page{Title: title, URL: URL(base, title), Revision: revision, Paragraphs: []string{}, Responses: []Response{}, Table: []Row{}}
	text := reComment.ReplaceAllString(strings.ReplaceAll(wikitext, "\r\n", "\n"), "")

	// the page's own position, to check the moves it mentions against
	var pos *chess.Position
	plies := 0
	if sans, err := Moves(title); err == nil {
		if ps, _, err := Replay(title); err == nil {
			pos, plies = ps, len(sans)
		}
	}

	header := templateArgs(text, "Chess Opening Theory/Position")
	for _, a := range header {
		switch a.key {
		case "name":
			p.Name = clean(a.value)
		case "eco":
			p.ECO = clean(a.value)
		}
	}
	if p.Name == "" {
		for _, a := range header {
			if a.key == "" && strings.Trim(strings.TrimSpace(a.value), "=") != "" {
				p.Name = clean(a.value)
				break
			}
		}
	}

	p.Paragraphs = PlainText(text)
	p.Responses = checkResponses(responses(title, text, header), pos)
	p.Table = checkRows(readTable(text, plies), pos)
	return p
}

// ---- the header template --------------------------------------------------------------------------------------

type arg struct{ key, value string } // key "" for a positional argument

// templateArgs finds the first {{name …}} in text and splits its arguments at the top level.
func templateArgs(text, name string) []arg {
	i := indexFold(text, "{{"+name)
	if i < 0 {
		return nil
	}
	end := matchEnd(text, i, "{{", "}}")
	if end < 0 {
		return nil
	}
	body := text[i+2+len(name) : end-2]
	var args []arg
	for _, part := range splitTop(body) {
		k, v, ok := strings.Cut(part, "=")
		if ok && !strings.ContainsAny(k, "[{<") && strings.TrimSpace(k) != "" {
			args = append(args, arg{strings.ToLower(strings.TrimSpace(k)), strings.TrimSpace(v)})
		} else if strings.TrimSpace(part) != "" {
			args = append(args, arg{"", strings.TrimSpace(part)})
		}
	}
	return args
}

func indexFold(s, sub string) int {
	return strings.Index(strings.ToLower(s), strings.ToLower(sub))
}

// splitTop splits s at the "|" that aren't inside [[ ]] or {{ }}.
func splitTop(s string) []string {
	var parts []string
	depth, start := 0, 0
	for i := 0; i < len(s); i++ {
		switch {
		case strings.HasPrefix(s[i:], "[[") || strings.HasPrefix(s[i:], "{{"):
			depth++
			i++
		case strings.HasPrefix(s[i:], "]]") || strings.HasPrefix(s[i:], "}}"):
			depth--
			i++
		case s[i] == '|' && depth == 0:
			parts = append(parts, s[start:i])
			start = i + 1
		}
	}
	return append(parts, s[start:])
}

// ---- responses ------------------------------------------------------------------------------------------------

var (
	reWikiLink = regexp.MustCompile(`\[\[([^\[\]|]+)(?:\|([^\[\]]*))?\]\]`)
	reLead     = regexp.MustCompile(`^\s*(\d{1,3})\.{1,4}\s*(\S+)\s*(.*)$`)
)

// resolveLink is the page a link on page `cur` points to: "/3...a6" is a subpage, "../" the parent, anything else
// a full title.
func resolveLink(cur, target string) string {
	t := strings.TrimSpace(target)
	if i := strings.IndexByte(t, '#'); i >= 0 {
		t = t[:i]
	}
	t = strings.ReplaceAll(t, "_", " ")
	switch {
	case strings.HasPrefix(t, "/"):
		t = cur + t
	case strings.HasPrefix(t, "../"), t == "..":
		base := cur
		for strings.HasPrefix(t, "../") || t == ".." {
			if i := strings.LastIndexByte(base, '/'); i >= 0 {
				base = base[:i]
			}
			t = strings.TrimPrefix(strings.TrimPrefix(t, ".."), "/")
		}
		if t != "" {
			t = base + "/" + t
		} else {
			t = base
		}
	}
	return strings.TrimRight(t, "/")
}

// childSAN is the move a page's direct subpage is named for ("…/3...a6" under "…/3. Bb5" → "a6"), or "".
func childSAN(cur, title string) string {
	rest, ok := strings.CutPrefix(title, cur+"/")
	if !ok || rest == "" || strings.Contains(rest, "/") {
		return ""
	}
	if m := moveSeg.FindStringSubmatch(rest); m != nil {
		return strings.TrimSpace(m[3])
	}
	if bareSeg.MatchString(rest) {
		return rest
	}
	return ""
}

// responses are the moves the page offers: the header's list when it has one (as "* [[/3...a6|3...a6 · Morphy's
// defence]]"), else the page's links to its direct subpages in the order they appear.
func responses(title, text string, header []arg) []Response {
	var out []Response
	seen := map[string]bool{}
	add := func(san, name string) {
		san = strings.TrimRight(strings.TrimSpace(san), ",;:.")
		if san == "" || seen[san] {
			return
		}
		seen[san] = true
		out = append(out, Response{SAN: san, Name: name})
	}
	for _, a := range header {
		if a.key != "responses" && a.key != "openings" {
			continue
		}
		for _, line := range strings.Split(a.value, "\n") {
			line = strings.TrimSpace(line)
			if !strings.HasPrefix(line, "*") {
				continue
			}
			line = strings.TrimSpace(strings.TrimLeft(line, "*"))
			san, label := "", ""
			if m := reWikiLink.FindStringSubmatch(line); m != nil {
				san = childSAN(title, resolveLink(title, m[1]))
				label = clean(firstNonEmpty(m[2], m[1]))
			}
			if label == "" {
				label = clean(line)
			}
			name := label
			if m := reLead.FindStringSubmatch(label); m != nil {
				if san == "" {
					san = m[2]
				}
				name = m[3]
			} else if san == "" {
				if f := strings.Fields(label); len(f) > 0 && bareSeg.MatchString(f[0]) {
					san, name = f[0], strings.Join(f[1:], " ")
				}
			}
			add(san, strings.TrimSpace(strings.TrimLeft(name, " ·-–—:")))
		}
	}
	if len(out) > 0 {
		return out
	}
	body := stripNested(text, "{{", "}}")
	for _, m := range reWikiLink.FindAllStringSubmatch(body, -1) {
		if san := childSAN(title, resolveLink(title, m[1])); san != "" {
			add(san, "")
		}
	}
	return out
}

func firstNonEmpty(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return a
	}
	return b
}

// checkResponses keeps the responses that are legal moves in pos, with the library's SAN and the UCI. With no
// position (a title that isn't a position) they stay as they are.
func checkResponses(rs []Response, pos *chess.Position) []Response {
	if rs == nil {
		return []Response{}
	}
	if pos == nil {
		return rs
	}
	out := []Response{}
	for _, r := range rs {
		m, err := pgn.DecodeSAN(pos, r.SAN)
		if err != nil {
			continue
		}
		r.SAN, r.UCI = pgn.SAN(pos, m), pgn.UCI(m)
		out = append(out, r)
	}
	return out
}

// ---- the theory table -----------------------------------------------------------------------------------------

var (
	reTR         = regexp.MustCompile(`(?is)<tr\b[^>]*>(.*?)</tr\s*>`)
	reTH         = regexp.MustCompile(`(?is)<th\b[^>]*>(.*?)</th\s*>`)
	reTD         = regexp.MustCompile(`(?is)<td\b[^>]*>(.*?)</td\s*>`)
	reHTMLTbl    = regexp.MustCompile(`(?is)<table\b[^>]*>.*?</table\s*>`)
	reTheoryHead = regexp.MustCompile(`(?im)^=+\s*Theory table\s*=+\s*$`)
	reNumTok     = regexp.MustCompile(`^(\d{1,3})(\.{1,4}|\.?…)(\S*)$`)
	reEval       = regexp.MustCompile(`^[=+\-±∓∞⩲⩱/?!]{1,5}$`)
)

// readTable reads the theory table, in either form the book uses: the {{Chess/theory table |line1=… |name1=…
// |eval1=…}} template (lines with their move numbers) or an HTML <table> whose cells each hold a move or two. plies is
// the number of moves behind the page. Rows come back unchecked (checkRows checks them against the position).
func readTable(text string, plies int) []Row {
	var rows []Row
	if args := templateArgs(text, "Chess/theory table"); args != nil {
		lines, names, evals := map[string]string{}, map[string]string{}, map[string]string{}
		var order []string
		for _, a := range args {
			switch {
			case strings.HasPrefix(a.key, "line"):
				n := strings.TrimPrefix(a.key, "line")
				if _, err := strconv.Atoi(n); err == nil {
					lines[n] = a.value
					order = append(order, n)
				}
			case strings.HasPrefix(a.key, "name"):
				names[strings.TrimPrefix(a.key, "name")] = a.value
			case strings.HasPrefix(a.key, "eval"):
				evals[strings.TrimPrefix(a.key, "eval")] = a.value
			}
		}
		for _, n := range order {
			line := parseLine(plainTokens(lines[n]), plies, false)
			if len(line) == 0 {
				continue
			}
			rows = append(rows, Row{Name: clean(names[n]), Line: line, Eval: evalOf(evals[n])})
		}
		if len(rows) > 0 {
			return rows
		}
	}
	// a table of cells: HTML (<table>, rows <tr>, a <th> for the name and a <td> for each move or two) or a wikitable
	// ({| … |}, rows between |-, "! name" and "| cell || cell"), the first one after the heading that has lines
	sect := text
	if loc := reTheoryHead.FindStringIndex(text); loc != nil {
		sect = text[loc[1]:]
	}
	var tables [][][2]any // each table's rows: name, cells
	for _, tbl := range reHTMLTbl.FindAllString(sect, 3) {
		var rs [][2]any
		for _, tr := range reTR.FindAllStringSubmatch(tbl, -1) {
			tds := reTD.FindAllStringSubmatch(tr[1], -1)
			if len(tds) == 0 {
				continue // the header row
			}
			name := ""
			if ths := reTH.FindAllStringSubmatch(tr[1], -1); len(ths) > 0 {
				name = ths[0][1]
			}
			cells := make([]string, len(tds))
			for i, td := range tds {
				cells[i] = td[1]
			}
			rs = append(rs, [2]any{name, cells})
		}
		tables = append(tables, rs)
	}
	for _, tbl := range reWikitable.FindAllString(sect, 3) {
		var rs [][2]any
		for _, row := range strings.Split(tbl, "\n|-") {
			name := ""
			var cells []string
			for _, ln := range strings.Split(row, "\n") {
				ln = strings.TrimSpace(ln)
				switch {
				case strings.HasPrefix(ln, "!"):
					if cs := strings.Split(strings.TrimPrefix(ln, "!"), "!!"); len(cs) == 1 {
						name = cs[0]
					}
				case strings.HasPrefix(ln, "|}"), strings.HasPrefix(ln, "{|"):
				case strings.HasPrefix(ln, "|"):
					for _, c := range strings.Split(strings.TrimPrefix(ln, "|"), "||") {
						cells = append(cells, c)
					}
				}
			}
			if len(cells) > 0 {
				rs = append(rs, [2]any{name, cells})
			}
		}
		tables = append(tables, rs)
	}
	for _, rs := range tables {
		for _, r := range rs {
			var row Row
			row.Name = clean(stripNested(r[0].(string), "{{", "}}"))
			var toks []string
			for _, td := range r[1].([]string) {
				cell := plainTokens(td)
				switch {
				case len(cell) == 0:
				case allMoveTokens(cell):
					toks = append(toks, cell...)
				case row.Eval == "":
					row.Eval = evalOf(td)
				}
			}
			if row.Line = parseLine(toks, plies, true); len(row.Line) > 0 {
				rows = append(rows, row)
			}
		}
		if len(rows) > 0 {
			break
		}
	}
	return rows
}

func stripComments(s string) string { return reComment.ReplaceAllString(s, "") }

// plainTokens is a table cell or line as its words: templates, tags and links made plain, <br> as a space.
func plainTokens(s string) []string {
	s = stripNested(s, "{{", "}}")
	s = reBR.ReplaceAllString(s, " ")
	s = reTag.ReplaceAllString(s, " ")
	s = linksToText(s)
	s = reBold.ReplaceAllString(s, "")
	return strings.Fields(strings.ReplaceAll(s, " ", " "))
}

func isPlaceholder(t string) bool { return strings.Trim(t, ".…") == "" && t != "" }

func allMoveTokens(toks []string) bool {
	n := 0
	for _, t := range toks {
		switch {
		case isPlaceholder(t):
		case reNumTok.MatchString(t) && (reNumTok.FindStringSubmatch(t)[3] == "" || bareSeg.MatchString(reNumTok.FindStringSubmatch(t)[3])):
		case bareSeg.MatchString(t):
			n++
		default:
			return false
		}
	}
	return n > 0
}

func evalOf(s string) string {
	t := strings.TrimSpace(strings.Join(plainTokens(s), ""))
	if reEval.MatchString(t) {
		return t
	}
	return ""
}

// parseLine reads a line of moves as the SAN that follow the page's position (plies half-moves in). In the numbered
// form ("1. e4 e5 2. Nf3", "1. ... c5 2. Nf3": relative=false) a move's place comes from its number and "..." stands for
// a move already played, so a line can begin at the start of the game or after the page's own move. In the plain
// form (a table's cells: relative=true) the moves just follow the page's position and "..." is dropped. It stops at
// anything that isn't a move, or at a gap. nil if no move comes at the page's position.
func parseLine(toks []string, plies int, relative bool) []string {
	var out []string
	ply := plies
	for _, t := range toks {
		if isPlaceholder(t) {
			if !relative {
				ply++
			}
			continue
		}
		if m := reNumTok.FindStringSubmatch(t); m != nil {
			if !relative {
				ply = 2 * (atoi(m[1]) - 1)
				if blackDots(m[2]) {
					ply++
				}
			}
			if t = m[3]; t == "" {
				continue
			}
		}
		if !bareSeg.MatchString(t) {
			break
		}
		if relative || ply >= plies {
			if len(out) == 0 && ply != plies {
				return nil
			}
			out = append(out, t)
		}
		ply++
	}
	return out
}

func atoi(s string) int { n, _ := strconv.Atoi(s); return n }

// checkRows replays each row's line from pos, keeping the moves up to the first illegal one and dropping rows with
// none; SAN comes back in the library's spelling. With no position the rows stay as they are.
func checkRows(rows []Row, pos *chess.Position) []Row {
	if rows == nil {
		return []Row{}
	}
	if pos == nil {
		return rows
	}
	out := []Row{}
	for _, r := range rows {
		p := pos
		var line []string
		for _, s := range r.Line {
			m, err := pgn.DecodeSAN(p, s)
			if err != nil {
				break
			}
			line = append(line, pgn.SAN(p, m))
			p = p.Update(m)
		}
		if len(line) > 0 {
			r.Line = line
			out = append(out, r)
		}
	}
	return out
}

// FormatLine writes SAN moves played from ply (half-moves since the start) as text with move numbers: from ply 4,
// "3. Bb5 a6 4. Ba4"; from ply 5, "3...a6 4. Ba4".
func FormatLine(ply int, sans []string) string {
	var b strings.Builder
	for i, s := range sans {
		p := ply + i
		if i > 0 {
			b.WriteByte(' ')
		}
		switch {
		case p%2 == 0:
			b.WriteString(strconv.Itoa(p/2+1) + ". ")
		case i == 0:
			b.WriteString(strconv.Itoa(p/2+1) + "...")
		}
		b.WriteString(s)
	}
	return b.String()
}
