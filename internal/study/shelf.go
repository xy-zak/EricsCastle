// Package study is the Study tab's shelf in memory: each study's metadata, each chapter's summary and an index of
// every position the chapters reach, plus reading a chapter as a tree, importing a PGN and adding a fetched one.
// It knows the store through the small Store interface, never HTTP (docs/STUDY.md).
//
// The shelf is loaded on the first call that needs it, so starting the server stays fast and a test that never
// touches studies pays nothing. Loading reads every study's PGN once, to count its chapters and to find the
// positions they reach (pgn.ParseTree); no tree is kept, Chapter builds the one it is asked for.
package study

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// Store is the part of the data folder the shelf uses; *store.Store is one.
type Store interface {
	Studies() (map[string]store.StudyMeta, error)
	Study(id string) (store.StudyMeta, error)
	ReadStudyPGN(id string) ([]byte, error)
	StudyFileStat(id string) (int64, time.Time, error)
	ReadCache(name string, v any) (bool, error)
	WriteCache(name string, v any) error
	AddStudy(id string, meta store.StudyMeta, pgn []byte) error
	UpdateStudyMeta(id string, fn func(*store.StudyMeta)) (store.StudyMeta, error)
	ReplaceStudy(id string, pgn []byte, fn func(*store.StudyMeta), side func(map[string]json.RawMessage) error) (store.StudyMeta, error)
	DeleteStudy(id string) (string, error)
	RestoreStudy(key string) (string, error)
	StudySide(id string) (json.RawMessage, error)
	UpdateStudySide(id string, fn func(side map[string]json.RawMessage) error) error
}

// Info is a study as the shelf lists it: its id and metadata. Local is true for a study on this computer (the
// catalogue's, not fetched yet, come with the catalogue).
type Info struct {
	ID string `json:"id"`
	store.StudyMeta
	Local bool   `json:"local"`
	Place *Place `json:"place"` // where the reader stood last (SetPlace), null when it never has
	Read  int    `json:"read"`  // how many chapters have been read

	// Only a catalogue entry that isn't on the shelf yet (Local is false) has these: its slug, its level and the line
	// about it. Its ID is the one it will have once fetched (LichessID), and its Chapters is 0 (not known).
	Catalogue   string `json:"catalogue,omitempty"`
	Level       string `json:"level,omitempty"`
	Description string `json:"description,omitempty"`
}

// Detail is a study with its chapters. Its chapters list replaces the chapter count the metadata has.
type Detail struct {
	ID string `json:"id"`
	store.StudyMeta
	Local bool   `json:"local"`
	Place *Place `json:"place"`
	Read  int    `json:"read"`
	// ReadChapters are the numbers of the chapters read, sorted: the page marks them (Read is their count)
	ReadChapters []int         `json:"readChapters"`
	Chapters     []ChapterInfo `json:"chapters"`
	// Orphans are Eric's notes on chapters that Lichess has dropped (remap.go), in a stable order; none when there are none
	Orphans []Orphan `json:"orphans,omitempty"`
}

// Hit is a study's chapter that reaches a position.
type Hit struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Chapter int    `json:"chapter"` // the chapter's number
	Name    string `json:"name"`    // the chapter's name, "" when it has none
	Path    string `json:"path"`    // the first node there, as pgn.Tree.At reads it ("" is the start position)
}

// Filter narrows List. Language "" is every language and "none" the studies whose language is unknown; the other
// fields match everything when they are blank.
type Filter struct {
	Q        string // words, each found (ignoring case and accents) in the title, the author or a chapter's name
	Language string
	Topic    string
	Source   string // a source kind: import, lichess…
}

// Shelf is the studies in memory. Loading it reads cache/studies.json (cache.go) so that only a study whose file has
// changed is parsed.
type Shelf struct {
	// Now is the clock; tests set it.
	Now func() time.Time

	st Store

	// Catalogue is the curated list List adds to the shelf, the entries not fetched yet. New leaves it empty (a shelf
	// in a test is only its studies); the server sets the embedded one, Catalogue().
	Catalogue []Entry

	// parses counts the texts read with pgn.ParseTree (a test hook: a shelf started from the cache parses none)
	parses atomic.Int64

	mu     sync.RWMutex
	loaded bool
	byID   map[string]*entry
	index  map[uint64][]hit // position key (hashed) → the chapters that reach it
}

type entry struct {
	id       string
	meta     store.StudyMeta
	chapters []ChapterInfo
	hay      string // title, author and chapter names, folded, for List's Q
	place    *Place // from the side file: where the reader stands
	done     []int  // from the side file: the numbers of the chapters read, sorted

	stat    fileStat // the study's file as it was read: what the cache is checked against
	hasStat bool     // stat is set, and the study is in the cache file
}

// New is a shelf over st.
func New(st Store) *Shelf {
	return &Shelf{Now: time.Now, st: st, byID: map[string]*entry{}, index: map[uint64][]hit{}}
}

// load reads every study into memory, once; a failure is tried again by the next call.
func (s *Shelf) load() error {
	s.mu.RLock()
	done := s.loaded
	s.mu.RUnlock()
	if done {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loaded {
		return nil
	}
	all, err := s.st.Studies()
	if err != nil {
		return err
	}
	cached := s.readCache()
	changed := false
	for id, meta := range all {
		// the file is stat-ed before it is read: if it changes in between, the cache holds the old time with the new
		// content, which the next load finds out and parses again (the other order would trust stale content for ever)
		st, haveStat := s.statOf(id)
		var p *parsed
		if haveStat {
			if cs := cached.Studies[id]; cs != nil {
				p = cs.parsed(st)
			}
		}
		if p == nil {
			if text, err := s.st.ReadStudyPGN(id); err == nil {
				p = s.read(string(text))
				changed = true
			}
		}
		e := s.insert(id, meta, p, st)
		e.hasStat = p != nil && haveStat
		s.readSide(e)
	}
	s.loaded = true
	// written once, when anything differs: a study parsed, or one in the file that isn't on the shelf any more
	if changed || s.persisted() != len(cached.Studies) {
		s.writeCache()
	}
	return nil
}

// persisted is how many studies the cache file should hold.
func (s *Shelf) persisted() int {
	n := 0
	for _, e := range s.byID {
		if e.hasStat {
			n++
		}
	}
	return n
}

// insert puts a study (read as p, nil when its file couldn't be read; st is the file's stat from before it was read)
// into memory, replacing any of that id. The caller holds the write lock.
func (s *Shelf) insert(id string, meta store.StudyMeta, p *parsed, st fileStat) *entry {
	s.remove(id)
	e := &entry{id: id, meta: meta, stat: st}
	if p != nil {
		e.chapters = p.chapters
		for _, h := range p.hits {
			s.index[h.key] = append(s.index[h.key], hit{e: e, chapter: h.chapter, path: h.path})
		}
	}
	e.hay = haystack(meta, e.chapters)
	s.byID[id] = e
	return e
}

// remove forgets a study and the positions it reached. The caller holds the write lock.
func (s *Shelf) remove(id string) {
	e, ok := s.byID[id]
	if !ok {
		return
	}
	delete(s.byID, id)
	for k, hits := range s.index {
		hits = slices.DeleteFunc(hits, func(h hit) bool { return h.e == e })
		if len(hits) == 0 {
			delete(s.index, k)
		} else {
			s.index[k] = hits
		}
	}
}

func haystack(meta store.StudyMeta, chapters []ChapterInfo) string {
	parts := []string{meta.Title, meta.Author}
	for _, c := range chapters {
		parts = append(parts, c.Name)
	}
	return fold(strings.Join(parts, "\n"))
}

func info(e *entry) Info {
	return Info{ID: e.id, StudyMeta: e.meta, Local: true, Place: e.place, Read: len(e.done)}
}

// List is the studies that pass f, sorted by title.
func (s *Shelf) List(f Filter) ([]Info, error) {
	if err := s.load(); err != nil {
		return nil, err
	}
	terms := strings.Fields(fold(f.Q))
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []Info{}
	for _, e := range s.byID {
		m := e.meta
		switch {
		case f.Language == "none" && m.Language != "", f.Language != "" && f.Language != "none" && m.Language != f.Language:
			continue
		case f.Topic != "" && !slices.Contains(m.Topics, f.Topic):
			continue
		case f.Source != "" && m.Source.Kind != f.Source:
			continue
		}
		if !slices.ContainsFunc(terms, func(t string) bool { return !strings.Contains(e.hay, t) }) {
			out = append(out, info(e))
		}
	}
	slices.SortFunc(out, func(a, b Info) int {
		if c := strings.Compare(fold(a.Title), fold(b.Title)); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	})
	return append(out, s.listCatalogue(f, terms)...), nil
}

// Get is a study with its chapters. It wraps store.ErrNotFound when there is no such study.
func (s *Shelf) Get(id string) (Detail, error) {
	if err := s.load(); err != nil {
		return Detail{}, err
	}
	s.mu.RLock()
	e, err := s.find(id)
	var d Detail
	if err == nil {
		d = Detail{ID: id, StudyMeta: e.meta, Local: true, Place: e.place, Read: len(e.done), ReadChapters: append([]int{}, e.done...), Chapters: slices.Clone(e.chapters)}
	}
	s.mu.RUnlock()
	if err != nil {
		return Detail{}, err
	}
	side, err := s.st.StudySide(id)
	if err != nil {
		return Detail{}, err
	}
	d.Orphans = orphansOf(side)
	return d, nil
}

// Have says which of ids are on the shelf, with one read of the list of studies.
func (s *Shelf) Have(ids []string) (map[string]bool, error) {
	all, err := s.st.Studies()
	if err != nil {
		return nil, err
	}
	out := make(map[string]bool, len(ids))
	for _, id := range ids {
		_, out[id] = all[id]
	}
	return out, nil
}

// find is study id, or the sentence saying why there is none. The caller holds a lock.
func (s *Shelf) find(id string) (*entry, error) {
	if err := store.CheckStudyID(id); err != nil {
		return nil, err
	}
	if e, ok := s.byID[id]; ok {
		return e, nil
	}
	return nil, store.NoStudy(id)
}

// Info is study id as the store has it, without loading the shelf: what Import and a fetch answer with.
func (s *Shelf) Info(id string) (Info, error) {
	m, err := s.st.Study(id)
	return Info{ID: id, StudyMeta: m, Local: true}, err
}

// ChapterNumber is the number of study id's chapter whose own Lichess id is ref (from its ChapterURL tag), or 0.
func (s *Shelf) ChapterNumber(id, ref string) int {
	if ref == "" || s.load() != nil {
		return 0
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if e, ok := s.byID[id]; ok {
		for _, c := range e.chapters {
			if c.ref == ref {
				return c.Number
			}
		}
	}
	return 0
}

// At is the chapters of every study that reach the position key (pgn.Key's form), by study title and chapter.
func (s *Shelf) At(key string) ([]Hit, error) {
	if err := s.load(); err != nil {
		return nil, err
	}
	h := hashKey(key)
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []Hit{}
	for _, x := range s.index[h] {
		name := ""
		if i := int(x.chapter) - 1; i >= 0 && i < len(x.e.chapters) {
			name = x.e.chapters[i].Name
		}
		out = append(out, Hit{ID: x.e.id, Title: x.e.meta.Title, Chapter: int(x.chapter), Name: name, Path: x.path})
	}
	slices.SortFunc(out, func(a, b Hit) int {
		if c := strings.Compare(fold(a.Title), fold(b.Title)); c != 0 {
			return c
		}
		if c := strings.Compare(a.ID, b.ID); c != 0 {
			return c
		}
		return a.Chapter - b.Chapter
	})
	return out, nil
}

// Patch changes a study's title, language or topics (nil leaves one as it is); the store checks them. It returns
// the study as saved.
func (s *Shelf) Patch(id string, title, language *string, topics *[]string) (Info, error) {
	if err := s.load(); err != nil {
		return Info{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.st.UpdateStudyMeta(id, func(m *store.StudyMeta) {
		if title != nil {
			m.Title = *title
		}
		if language != nil {
			m.Language = *language
		}
		if topics != nil {
			m.Topics = slices.Clone(*topics)
		}
	})
	if err != nil {
		return Info{}, err
	}
	e, ok := s.byID[id]
	if !ok { // on the shelf, but loaded without it: put it in
		e = &entry{id: id}
		s.byID[id] = e
	}
	e.meta = m
	e.hay = haystack(m, e.chapters)
	return info(e), nil
}

// Delete moves a study to the trash and takes it off the shelf; the key is for Restore.
func (s *Shelf) Delete(id string) (string, error) {
	if err := s.load(); err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	key, err := s.st.DeleteStudy(id)
	if err != nil {
		return "", err
	}
	s.remove(id)
	s.writeCache()
	return key, nil
}

// Restore puts a deleted study back, by the key Delete gave, and on the shelf again. It wraps store.ErrExists when
// a study with that id is there again.
func (s *Shelf) Restore(key string) (Info, error) {
	if err := s.load(); err != nil {
		return Info{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	id, err := s.st.RestoreStudy(key)
	if err != nil {
		return Info{}, err
	}
	meta, err := s.st.Study(id)
	if err != nil {
		return Info{}, err
	}
	st, haveStat := s.statOf(id)
	var p *parsed
	if text, err := s.st.ReadStudyPGN(id); err == nil {
		p = s.read(string(text))
	}
	e := s.insert(id, meta, p, st)
	e.hasStat = p != nil && haveStat
	s.readSide(e)
	s.writeCache()
	return info(e), nil
}

// Result is what Import and AddLichess answer.
type Result struct {
	Study    Info
	Existing bool      // the study was on the shelf already, and is unchanged
	Problems []Problem // games that couldn't be read, and warnings about ones that could
}

// ImportRequest is a PGN to make a study of.
type ImportRequest struct {
	PGN      string
	Name     string // the file's name, a last resort for the title
	Title    string
	Author   string
	Language string
	Topics   []string
}

// Import makes a study of a PGN: each game it can read is a chapter. The same text again is the study it already
// is (Result.Existing). A text with no readable game is an error. Problems are said in words.
func (s *Shelf) Import(req ImportRequest, words msg.Words) (Result, error) {
	text, p, err := s.prepare(req.PGN)
	if err != nil {
		return Result{}, err
	}
	meta := s.newMeta(p, p.title(req.Title, req.Name, words), importAuthor(req.Author, p.annotator),
		store.StudySource{Kind: store.SourceImport})
	meta.Language, meta.Topics = req.Language, req.Topics
	return s.add(importID(text), meta, p, text, words)
}

// AddLichess makes a study of a Lichess study's PGN, as GET /api/study/{id}.pgn gave it with the time it said the
// study last changed. The same study again is the one already here.
func (s *Shelf) AddLichess(study, text string, modified time.Time, words msg.Words) (Result, error) {
	text, p, err := s.prepare(text)
	if err != nil {
		return Result{}, err
	}
	meta := s.newMeta(p, p.title("", "", words), lichessAuthor(p.annotator), store.StudySource{
		Kind: store.SourceLichess, URL: "https://lichess.org/study/" + study, Study: study, Fetched: s.Now().UTC(), Modified: modified,
	})
	return s.add(LichessID(study), meta, p, text, words)
}

// prepare is the first step of every way to add a study: text with plain line endings (pgn.Normalised), read, and
// refused with the sentence saying why when it has no chapter. The text is what add stores.
func (s *Shelf) prepare(text string) (string, *parsed, error) {
	text = pgn.Normalised(text)
	p := s.read(text)
	return text, p, noChapters(p)
}

// stored is how a study's text is kept in its file: one newline at the end, however many it had.
func stored(text string) string { return strings.TrimRight(text, "\n") + "\n" }

// noChapters is nil when p has a chapter, else the sentence saying why it has none.
func noChapters(p *parsed) error {
	switch {
	case len(p.chapters) > 0:
		return nil
	case len(p.problems) > 0:
		return errNoneRead.Wrap(store.ErrInvalid, "why", p.problems[0])
	}
	return errNoChapters.Wrap(store.ErrInvalid)
}

func (s *Shelf) newMeta(p *parsed, title, author string, source store.StudySource) store.StudyMeta {
	return store.StudyMeta{
		Title: title, Author: author, Topics: []string{}, ECO: p.ecos(), Source: source,
		Added: s.Now().UTC(), Chapters: len(p.chapters),
	}
}

// add puts a new study in the store (text as stored) and, when the shelf is loaded, in memory. A study that is
// there already is answered as it is.
func (s *Shelf) add(id string, meta store.StudyMeta, p *parsed, text string, words msg.Words) (Result, error) {
	if err := store.CheckStudyMeta(&meta); err != nil {
		return Result{}, err
	}
	res := Result{Problems: report(p.problems, words)}
	s.mu.Lock()
	defer s.mu.Unlock()
	switch err := s.st.AddStudy(id, meta, []byte(stored(text))); {
	case errors.Is(err, store.ErrExists):
		res.Existing = true
		in, err := s.Info(id)
		if err != nil {
			return Result{}, err
		}
		res.Study = in
	case err != nil:
		return Result{}, err
	default:
		res.Study = Info{ID: id, StudyMeta: meta, Local: true}
		if s.loaded { // an unloaded shelf finds the study, and parses it, when it loads
			st, haveStat := s.statOf(id)
			s.insert(id, meta, p, st).hasStat = haveStat
			s.writeCache()
		}
	}
	return res, nil
}

// Chapter is chapter n of study id as the reader shows it: its tree of moves, comments and shapes, with the
// study's side file (Eric's notes and place; {} when there is none). Only that game is turned into a tree.
// Problems in it are said in words. n out of range, and a study that isn't there, wrap store.ErrNotFound.
func (s *Shelf) Chapter(id string, n int, words msg.Words) (ChapterView, error) {
	if err := s.load(); err != nil {
		return ChapterView{}, err
	}
	s.mu.RLock()
	e, err := s.find(id)
	var info ChapterInfo
	if err == nil && (n < 1 || n > len(e.chapters)) {
		err = errNoChapter.Wrap(store.ErrNotFound, "n", n)
	} else if err == nil {
		info = e.chapters[n-1]
	}
	s.mu.RUnlock()
	if err != nil {
		return ChapterView{}, err
	}
	text, err := s.st.ReadStudyPGN(id)
	if err != nil {
		return ChapterView{}, err
	}
	// the chapter's game by its place in the file (a game that isn't read as a tree has no chapter, so the numbers
	// can differ); only that game's tree is built
	g := pgn.GameAt(string(text), info.game)
	if g == nil {
		return ChapterView{}, errNoChapter.Wrap(store.ErrNotFound, "n", n) // the file changed since it was read
	}
	tree, err := pgn.TreeOf(g)
	if err != nil {
		return ChapterView{}, errNoChapter.Wrap(store.ErrNotFound, "n", n)
	}
	side, err := s.st.StudySide(id)
	if err != nil {
		return ChapterView{}, err
	}
	return chapterView(info, tree, g, side, words), nil
}
