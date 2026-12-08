package study

import (
	"encoding/json"
	"slices"
	"time"

	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// Studies from Lichess (kind lichess or catalogue) keep where they came from: source.study (Lichess's id),
// source.fetched (when this copy was made) and source.modified (the Last-Modified Lichess gave then, when it gave
// one). Refresh fetches the study again and replaces the copy.

var errNotFromLichess = msg.New("server.study.notFromLichess", "Study {id} didn't come from Lichess, so there is nothing to fetch again.")

// FromLichess says whether a study can be refreshed: its source is Lichess (a link, an author's list or the
// catalogue) and names the Lichess study.
func FromLichess(m store.StudyMeta) bool {
	return (m.Source.Kind == store.SourceLichess || m.Source.Kind == store.SourceCatalogue) && m.Source.Study != ""
}

// SourceOf is the Lichess study a shelf study came from. It wraps store.ErrNotFound for a study that isn't on the
// shelf and store.ErrInvalid (a 400) for one that didn't come from Lichess.
func (s *Shelf) SourceOf(id string) (store.StudySource, error) {
	m, err := s.st.Study(id)
	if err != nil {
		return store.StudySource{}, err
	}
	if !FromLichess(m) {
		return store.StudySource{}, errNotFromLichess.Wrap(store.ErrInvalid, "id", id)
	}
	return m.Source, nil
}

// Changed is whether Lichess's Last-Modified says the study changed after the copy was made: after the time the
// source gave then (modified) or, when it gave none, after the copy was fetched. remote is the zero time when
// Lichess gave none now, and then nothing is known: nil.
func Changed(src store.StudySource, remote time.Time) *bool {
	if remote.IsZero() {
		return nil
	}
	base := src.Modified
	if base.IsZero() {
		base = src.Fetched
	}
	if base.IsZero() { // neither was kept: it can't be told, so it says it may have
		yes := true
		return &yes
	}
	changed := remote.After(base)
	return &changed
}

// AddCatalogue makes a study of a catalogue entry's Lichess study, as AddLichess does, but with the entry's title,
// author, language and topics, its ECO codes joined to the chapters', and source.kind "catalogue". The same study
// again is the one already here.
func (s *Shelf) AddCatalogue(e Entry, text string, modified time.Time, words msg.Words) (Result, error) {
	text, p, err := s.prepare(text)
	if err != nil {
		return Result{}, err
	}
	meta := s.newMeta(p, e.Title, e.Author, store.StudySource{
		Kind: store.SourceCatalogue, URL: "https://lichess.org/study/" + e.Study, Study: e.Study, Catalogue: e.ID,
		Fetched: s.Now().UTC(), Modified: modified,
	})
	meta.Language, meta.Topics = e.Language, slices.Clone(e.Topics)
	meta.ECO = joinECO(meta.ECO, e.ECO)
	return s.add(LichessID(e.Study), meta, p, text, words)
}

// joinECO is the distinct codes of a and b, sorted.
func joinECO(a, b []string) []string {
	out := slices.Concat(a, b)
	slices.Sort(out)
	return slices.Compact(out)
}

// Refresh puts a fresh copy of a Lichess study in place of the one on the shelf: text is the study's PGN as Lichess
// gave it just now, modified its Last-Modified (zero when it gave none). The file is replaced, and the chapters, the
// ECO codes, source.fetched and source.modified are made anew; what Eric edited (title, language, topics) stays,
// and so does his side file (his place, the chapters read, his notes), but its chapter numbers follow the chapters
// to their new places (remap.go): by each chapter's Lichess id, so an inserted, deleted or reordered chapter doesn't
// hand his notes to another chapter, and the notes of a chapter that is gone are kept as orphans. changed says
// whether the text differs from the copy. A text with no chapter is an error and leaves the copy as it is. It wraps
// store.ErrNotFound for a study that isn't there and store.ErrInvalid for one that didn't come from Lichess.
//
// Locking: the whole refresh runs under the study's own lock (lockStudy), and the shelf-wide lock is taken twice and
// briefly, to look the entry up and to swap the new entry in. Everything slow (reading the old file, parsing the new
// text, mapping the chapters, the store's writes of the file, the metadata and the remapped side file, reading the
// side file back) happens between, so reading any other study never waits for it, and reading this one sees the old
// entry until the swap. Because every change to a study takes its lock (a note, the place, the orphans, Patch, Delete,
// another Refresh), the entry's chapters read first are still the study's chapters when the side file is remapped
// against them, a note written before the refresh is remapped by it and one written after it is checked against the
// new chapters, and a Delete finds the study either before the refresh (which then waits and answers not found) or
// after its swap (which then removes it): nothing of a refresh is put in memory for a study that is gone.
func (s *Shelf) Refresh(id, text string, modified time.Time, words msg.Words) (in Info, changed bool, err error) {
	if err := s.load(); err != nil {
		return Info{}, false, err
	}
	defer s.lockStudy(id)()
	s.mu.RLock()
	e, err := s.find(id)
	var meta store.StudyMeta
	var chapters []ChapterInfo
	if err == nil {
		meta, chapters = e.meta, e.chapters // chapters are never changed once an entry is made
	}
	s.mu.RUnlock()
	if err != nil {
		return Info{}, false, err
	}
	if !FromLichess(meta) {
		return Info{}, false, errNotFromLichess.Wrap(store.ErrInvalid, "id", id)
	}
	text = stored(pgn.Normalised(text))
	old, err := s.st.ReadStudyPGN(id)
	if err != nil {
		return Info{}, false, err
	}
	changed = string(old) != text
	now := s.Now().UTC()
	if !changed { // the same text: only when it was fetched, and what Lichess said, are new
		m, err := s.st.UpdateStudyMeta(id, func(m *store.StudyMeta) { m.Source.Fetched, m.Source.Modified = now, modified })
		if err != nil {
			return Info{}, false, err
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		e.meta = m
		return info(e), false, nil
	}
	p := s.read(text)
	if err := noChapters(p); err != nil {
		return Info{}, false, err
	}
	var extra []string // the catalogue entry's own ECO codes stay with the study
	if meta.Source.Kind == store.SourceCatalogue {
		if ce, ok := CatalogueEntry(s.Catalogue, meta.Source.Catalogue); ok {
			extra = ce.ECO
		}
	}
	cm := mapChapters(chapters, p.chapters)
	m, err := s.st.ReplaceStudy(id, []byte(text), func(m *store.StudyMeta) {
		m.Chapters, m.ECO = len(p.chapters), joinECO(p.ecos(), extra)
		m.Source.Fetched, m.Source.Modified = now, modified
		if m.Author == "" {
			m.Author = lichessAuthor(p.annotator)
		}
	}, func(side map[string]json.RawMessage) error {
		cm.remapSide(side)
		return nil
	})
	if err != nil {
		return Info{}, false, err
	}
	st, haveStat := s.statOf(id)
	ne, hits := newEntry(id, m, p, st)
	ne.hasStat = haveStat
	s.readSide(ne) // after the store remapped the side file
	s.mu.Lock()
	s.swap(ne, hits)
	in = info(ne)
	s.mu.Unlock()
	s.writeCache()
	return in, true, nil
}
