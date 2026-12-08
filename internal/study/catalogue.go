package study

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"sync"

	"ericscastle/internal/store"
)

// The catalogue: a curated list of good public Lichess studies, embedded as catalogue.json. It holds pointers and
// metadata only (the Lichess id, a title, an author, a language, topics, ECO codes, a level and a line about it),
// never a study's content: a study is fetched when Eric asks for it (POST /api/studies/catalogue/{entry}) and is then
// his own local copy. Every id was checked to exist, and the title and author against the study, on the date in the
// file; a study can still be deleted or made private by its author later, which a fetch then says.

//go:embed catalogue.json
var catalogueJSON []byte

// Levels are the levels an entry can have, easiest first.
var Levels = []string{"beginner", "intermediate", "advanced"}

// Entry is one catalogue entry.
type Entry struct {
	ID          string   `json:"id"`    // our slug: the entry's name in POST /api/studies/catalogue/{entry}
	Study       string   `json:"study"` // the Lichess study's own id
	Title       string   `json:"title"`
	Author      string   `json:"author"`
	Language    string   `json:"language"`
	Topics      []string `json:"topics"`
	ECO         []string `json:"eco"`
	Level       string   `json:"level"`
	Description string   `json:"description,omitempty"`
}

type catalogueFile struct {
	Checked string  `json:"checked"` // the day the ids were last checked against Lichess
	Entries []Entry `json:"entries"`
}

var (
	slugPattern = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)
	ecoPattern  = regexp.MustCompile(`^[A-E][0-9]{2}$`)
	studyPat    = regexp.MustCompile(`^[A-Za-z0-9]{8}$`)
	langPattern = regexp.MustCompile(`^[a-z]{2,3}$`)
)

// ParseCatalogue reads a catalogue file and checks it: every entry has a slug (lower-case words joined by -), an
// 8-character Lichess id, a title, a language code, topics from the store's six, ECO codes that are A00 to E99 and a
// level from Levels; slugs and Lichess ids are each unique. Topics and ECO are never nil in what it returns.
func ParseCatalogue(b []byte) ([]Entry, error) {
	var f catalogueFile
	if err := json.Unmarshal(b, &f); err != nil {
		return nil, fmt.Errorf("catalogue: %w", err)
	}
	slugs, studies := map[string]bool{}, map[string]bool{}
	for i, e := range f.Entries {
		at := fmt.Sprintf("catalogue entry %d (%q)", i+1, e.ID)
		switch {
		case !slugPattern.MatchString(e.ID):
			return nil, fmt.Errorf("%s: the slug isn't lower-case words joined by -", at)
		case slugs[e.ID]:
			return nil, fmt.Errorf("%s: the slug is used twice", at)
		case !studyPat.MatchString(e.Study):
			return nil, fmt.Errorf("%s: %q isn't a Lichess study id", at, e.Study)
		case studies[e.Study]:
			return nil, fmt.Errorf("%s: the Lichess study %s is listed twice", at, e.Study)
		case strings.TrimSpace(e.Title) == "" || strings.TrimSpace(e.Author) == "":
			return nil, fmt.Errorf("%s: a title and an author are needed", at)
		case !langPattern.MatchString(e.Language):
			return nil, fmt.Errorf("%s: %q isn't a language code", at, e.Language)
		case !slices.Contains(Levels, e.Level):
			return nil, fmt.Errorf("%s: %q isn't a level", at, e.Level)
		case len(e.Topics) == 0:
			return nil, fmt.Errorf("%s: no topic", at)
		}
		for _, t := range e.Topics {
			if !slices.Contains(store.StudyTopics, t) {
				return nil, fmt.Errorf("%s: %q isn't a topic", at, t)
			}
		}
		for _, c := range e.ECO {
			if !ecoPattern.MatchString(c) {
				return nil, fmt.Errorf("%s: %q isn't an ECO code", at, c)
			}
		}
		slugs[e.ID], studies[e.Study] = true, true
		if f.Entries[i].Topics == nil {
			f.Entries[i].Topics = []string{}
		}
		if f.Entries[i].ECO == nil {
			f.Entries[i].ECO = []string{}
		}
	}
	return f.Entries, nil
}

var (
	embeddedOnce sync.Once
	embedded     []Entry
	embeddedErr  error
)

// Catalogue is the embedded catalogue. A broken file would be a mistake made at build time (a test parses it), so
// an error here gives an empty catalogue rather than stopping the Study tab.
func Catalogue() []Entry {
	embeddedOnce.Do(func() { embedded, embeddedErr = ParseCatalogue(catalogueJSON) })
	if embeddedErr != nil {
		return nil
	}
	return embedded
}

// CatalogueEntry finds an entry by its slug.
func CatalogueEntry(entries []Entry, slug string) (Entry, bool) {
	for _, e := range entries {
		if e.ID == slug {
			return e, true
		}
	}
	return Entry{}, false
}

// lichessID is the id a Lichess study has on the shelf, however it got there.
func lichessID(study string) string { return "st-li-" + study }

// info is the entry as the shelf lists it before it is fetched: not local, with the id it will have once it is.
func (e Entry) info() Info {
	return Info{
		ID: lichessID(e.Study), Local: false, Catalogue: e.ID, Level: e.Level, Description: e.Description,
		StudyMeta: store.StudyMeta{
			Title: e.Title, Author: e.Author, Language: e.Language, Topics: slices.Clone(e.Topics), ECO: slices.Clone(e.ECO),
			Source: store.StudySource{Kind: store.SourceCatalogue, Catalogue: e.ID, Study: e.Study, URL: "https://lichess.org/study/" + e.Study},
		},
	}
}

// listCatalogue is the catalogue entries that pass f and aren't on the shelf yet, sorted by title, as List adds
// them after the local studies. An entry whose Lichess study is on the shelf already (st-li-<id>, whether it came
// from the catalogue, a link or an author's list) is not listed twice. terms are f.Q's words, folded. The caller
// holds the read lock.
func (s *Shelf) listCatalogue(f Filter, terms []string) []Info {
	out := []Info{}
	for _, e := range s.Catalogue {
		if _, there := s.byID[lichessID(e.Study)]; there {
			continue
		}
		in := e.info()
		switch {
		case f.Language == "none" && in.Language != "", f.Language != "" && f.Language != "none" && in.Language != f.Language:
			continue
		case f.Topic != "" && !slices.Contains(in.Topics, f.Topic):
			continue
		case f.Source != "" && in.Source.Kind != f.Source:
			continue
		}
		hay := fold(e.Title + "\n" + e.Author + "\n" + e.Description)
		if slices.ContainsFunc(terms, func(t string) bool { return !strings.Contains(hay, t) }) {
			continue
		}
		out = append(out, in)
	}
	slices.SortFunc(out, func(a, b Info) int {
		if c := strings.Compare(fold(a.Title), fold(b.Title)); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	})
	return out
}
