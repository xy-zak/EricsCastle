package study

import (
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// ChapterInfo is what the shelf knows of a chapter without opening its tree: enough for the chapter list.
type ChapterInfo struct {
	Number      int    `json:"number"`      // 1-based among the games that could be read, in file order
	Name        string `json:"name"`        // "" when the file gives none: the UI says "Chapter n"
	Orientation string `json:"orientation"` // "white" or "black": the side at the bottom of the board
	Start       string `json:"start"`       // the start position's FEN
	Plies       int    `json:"plies"`       // moves on the mainline, counted in half-moves
	ECO         string `json:"eco"`         // "" when unknown
	Opening     string `json:"opening"`     // "" when unknown

	ref  string // the chapter's own Lichess id, from its ChapterURL tag
	game int    // its game's place in the file, from 1 (pgn.Game.Number): a game that isn't read as a tree has no chapter
}

// Problem is a game that couldn't be read, or a warning about one that could, said in the user's language: the
// import report's line.
type Problem struct {
	Game  int    `json:"game"`  // 1-based in the text
	Line  int    `json:"line"`  // 1-based in the text
	Error string `json:"error"` // a fragment, shown beside the game and line
}

// hit is one chapter reaching one position: the first node there (by its path) in that chapter.
type hit struct {
	e       *entry
	chapter uint32 // the chapter's number
	path    string
}

type rawHit struct {
	key     uint64 // the position key, hashed
	chapter uint32
	path    string
}

// parsed is a study's text as read: its chapters, the positions they reach, and what its tags say about the study.
type parsed struct {
	chapters  []ChapterInfo
	hits      []rawHit
	problems  []*pgn.Error
	studyName string // the first StudyName tag
	event     string // the first game's Event tag
	annotator string // the first Annotator tag
}

var (
	errNoChapters = msg.New("server.study.noChapters", "There is no game in that text to make chapters of.")
	errNoneRead   = msg.New("server.study.noneRead", "None of the games in that text could be read: {why}.")
	errNoChapter  = msg.New("server.study.noChapter", "That study has no chapter {n}.")
)

// read parses text: every game that can be read is a chapter, in file order, and its positions are hashed into
// hits. No tree is kept; Chapter builds the one it needs again.
func (s *Shelf) read(text string) *parsed {
	s.parses.Add(1)
	trees, errs := pgn.ParseTree(text)
	p := &parsed{problems: errs, chapters: make([]ChapterInfo, 0, len(trees))}
	for i, t := range trees {
		if i == 0 {
			p.event = usable(t.Tags.Get("Event"))
		}
		if p.studyName == "" {
			p.studyName = usable(t.Tags.Get("StudyName"))
		}
		if p.annotator == "" {
			p.annotator = usable(t.Tags.Get("Annotator"))
		}
		p.problems = append(p.problems, t.Warnings...)
		p.chapters = append(p.chapters, s.summarise(i+1, t, p))
	}
	return p
}

// summarise is chapter number n's summary, and adds the positions its tree reaches to p's hits.
func (s *Shelf) summarise(n int, t *pgn.Tree, p *parsed) ChapterInfo {
	info := ChapterInfo{
		Number: n, game: t.Number, Name: chapterName(t, usable(t.Tags.Get("StudyName"))), Orientation: "white", Start: t.Start,
		ECO: usable(t.Tags.Get("ECO")), Opening: usable(t.Tags.Get("Opening")),
	}
	if strings.EqualFold(strings.TrimSpace(t.Tags.Get("Orientation")), "black") {
		info.Orientation = "black"
	}
	if i := strings.LastIndexByte(t.Tags.Get("ChapterURL"), '/'); i >= 0 {
		info.ref = strings.TrimSpace(t.Tags.Get("ChapterURL")[i+1:])
	}
	for ms := t.Moves; len(ms) > 0; ms = ms[0].Children {
		info.Plies++
	}
	seen := map[uint64]bool{}
	add := func(key, path string) {
		h := hashKey(key)
		if !seen[h] {
			seen[h] = true
			p.hits = append(p.hits, rawHit{key: h, chapter: uint32(n), path: path})
		}
	}
	if t.Start != pgn.StartFEN { // a set-up position is a position the chapter covers; the usual start is every chapter's
		if key, err := pgn.KeyFromFEN(t.Start); err == nil {
			add(key, "")
		}
	}
	t.Walk(func(path string, node *pgn.Node, _ *pgn.Node) { add(node.Key, path) })
	return info
}

// usable is a tag's value, or "" when it is blank or "?" (PGN's unknown).
func usable(v string) string {
	if v = strings.TrimSpace(v); v == "?" {
		return ""
	}
	return v
}

// chapterName is what a chapter is called: its ChapterName; else its Event, when that starts with "<StudyName>: "
// (the form Lichess writes) or when the game has no two named players; else "White – Black"; else "".
func chapterName(t *pgn.Tree, studyName string) string {
	if n := usable(t.Tags.Get("ChapterName")); n != "" {
		return n
	}
	white, black := usable(t.Tags.Get("White")), usable(t.Tags.Get("Black"))
	players := ""
	if white != "" && black != "" {
		players = white + " – " + black
	}
	if ev := usable(t.Tags.Get("Event")); ev != "" {
		// "<study>: <chapter>"; an Event tag trimmed to "<study>:" names no chapter, and falls through to the players
		if rest, ok := strings.CutPrefix(ev, studyName+":"); ok && studyName != "" {
			if rest = strings.TrimSpace(rest); rest != "" {
				return rest
			}
		} else if players == "" {
			return ev
		}
	}
	return players
}

var lichessProfile = regexp.MustCompile(`^(?i:https?://)(?i:www\.)?(?i:lichess\.org)/@/([A-Za-z0-9_-]+)/?$`)

// lichessAuthor is the name in an Annotator tag that is a Lichess profile address, or "".
func lichessAuthor(annotator string) string {
	if m := lichessProfile.FindStringSubmatch(strings.TrimSpace(annotator)); m != nil {
		return m[1]
	}
	return ""
}

// importAuthor is an import's author: the one given, else the Annotator tag when it isn't an address.
func importAuthor(given, annotator string) string {
	if given = strings.TrimSpace(given); given != "" {
		return given
	}
	if strings.Contains(annotator, "://") {
		return ""
	}
	return annotator
}

// fileTitle is a file name without its folders and extension: the title of last resort.
func fileTitle(name string) string {
	if i := strings.LastIndexAny(name, `/\`); i >= 0 {
		name = name[i+1:]
	}
	if i := strings.LastIndexByte(name, '.'); i > 0 {
		name = name[:i]
	}
	return strings.TrimSpace(name)
}

var errUntitled = msg.New("server.study.untitled", "Imported study")

// title is a study's title: the one given, else the StudyName tag, else the first game's Event (before ": "), else
// the file's name, else "Imported study", kept to the length a title can have.
func (p *parsed) title(given, fileName string, words msg.Words) string {
	title := strings.TrimSpace(given)
	if title == "" {
		title = p.studyName
	}
	if title == "" {
		title, _, _ = strings.Cut(p.event, ": ")
	}
	if title == "" {
		title = fileTitle(fileName)
	}
	if title == "" {
		title = errUntitled.In(words)
	}
	if utf8.RuneCountInString(title) > store.MaxStudyTitle {
		title = string([]rune(title)[:store.MaxStudyTitle])
	}
	return strings.TrimSpace(title)
}

// ecos are the distinct ECO codes of the chapters, sorted.
func (p *parsed) ecos() []string {
	out := []string{}
	for _, c := range p.chapters {
		if c.ECO != "" && !slices.Contains(out, c.ECO) {
			out = append(out, c.ECO)
		}
	}
	slices.Sort(out)
	return out
}

// report is the problems said in words, by game and line.
func report(problems []*pgn.Error, words msg.Words) []Problem {
	out := make([]Problem, 0, len(problems))
	for _, e := range problems {
		why := e.Err
		if why == nil {
			why = errPlain(e.Message)
		}
		out = append(out, Problem{Game: e.Game, Line: e.Line, Error: msg.Say(why, words)})
	}
	slices.SortStableFunc(out, func(a, b Problem) int {
		if a.Game != b.Game {
			return a.Game - b.Game
		}
		return a.Line - b.Line
	})
	return out
}

type errPlain string

func (e errPlain) Error() string { return string(e) }

// fold is s lowercased with the common accents taken off, so a search for "muller" finds "Müller" and "Eröffnung".
func fold(s string) string {
	s = strings.ToLower(s)
	var b strings.Builder
	for _, r := range s {
		if f, ok := folds[r]; ok {
			b.WriteString(f)
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}

var folds = func() map[rune]string {
	m := map[rune]string{'ß': "ss", 'æ': "ae", 'œ': "oe", 'ø': "o", 'đ': "d", 'ł': "l", 'ı': "i"}
	for plain, accented := range map[string]string{
		"a": "àáâãäåāăą", "c": "çćĉċč", "d": "ď", "e": "èéêëēĕėęě", "g": "ĝğġģ", "h": "ĥ", "i": "ìíîïĩīĭįİ",
		"j": "ĵ", "k": "ķ", "l": "ĺļľ", "n": "ñńņň", "o": "òóôõöōŏő", "r": "ŕŗř", "s": "śŝşš", "t": "ţť",
		"u": "ùúûüũūŭůűų", "w": "ŵ", "y": "ýÿŷ", "z": "źżž",
	} {
		for _, r := range accented {
			m[r] = plain
		}
	}
	return m
}()
