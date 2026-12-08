package study

import (
	"encoding/json"
	"slices"
	"strings"
	"time"

	"ericscastle/internal/msg"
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

// HasLichess says whether the Lichess study is on the shelf, however it got there.
func (s *Shelf) HasLichess(study string) bool {
	_, err := s.st.Study(lichessID(study))
	return err == nil
}

// AddCatalogue makes a study of a catalogue entry's Lichess study, as AddLichess does, but with the entry's title,
// author, language and topics, its ECO codes joined to the chapters', and source.kind "catalogue". The same study
// again is the one already here.
func (s *Shelf) AddCatalogue(e Entry, text string, modified time.Time, words msg.Words) (Result, error) {
	text = plain(text)
	p := s.read(text)
	if err := noChapters(p); err != nil {
		return Result{}, err
	}
	meta := s.newMeta(p, e.Title, e.Author, store.StudySource{
		Kind: store.SourceCatalogue, URL: "https://lichess.org/study/" + e.Study, Study: e.Study, Catalogue: e.ID,
		Fetched: s.Now().UTC(), Modified: modified,
	})
	meta.Language, meta.Topics = e.Language, slices.Clone(e.Topics)
	meta.ECO = joinECO(meta.ECO, e.ECO)
	return s.add(lichessID(e.Study), meta, p, strings.TrimRight(text, "\n")+"\n", words)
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
func (s *Shelf) Refresh(id, text string, modified time.Time, words msg.Words) (in Info, changed bool, err error) {
	if err := s.load(); err != nil {
		return Info{}, false, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	e, err := s.find(id)
	if err != nil {
		return Info{}, false, err
	}
	if !FromLichess(e.meta) {
		return Info{}, false, errNotFromLichess.Wrap(store.ErrInvalid, "id", id)
	}
	text = plain(text)
	text = strings.TrimRight(text, "\n") + "\n"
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
		e.meta = m
		return info(e), false, nil
	}
	p := s.read(text)
	if err := noChapters(p); err != nil {
		return Info{}, false, err
	}
	var extra []string // the catalogue entry's own ECO codes stay with the study
	if e.meta.Source.Kind == store.SourceCatalogue {
		if ce, ok := CatalogueEntry(s.Catalogue, e.meta.Source.Catalogue); ok {
			extra = ce.ECO
		}
	}
	cm := mapChapters(e.chapters, p.chapters)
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
	ne := s.insert(id, m, p, st)
	ne.hasStat = haveStat
	s.readSide(ne)
	s.writeCache()
	return info(ne), true, nil
}
