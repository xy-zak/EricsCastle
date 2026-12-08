package study

import (
	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// WikibooksStudy is a study made from Wikibooks' Chess Opening Theory, as wikibooks.Builder.Study gave it. The shelf
// doesn't import that package: it only keeps what it is told.
type WikibooksStudy struct {
	ID      string // st-wb-<hash of the first page's title>
	URL     string // the first page's address
	PGN     string
	Licence string // "CC BY-SA 4.0"
	Authors string // "Wikibooks contributors"
}

// AddWikibooks puts a Wikibooks study on the shelf: language en, topic "opening", the licence and the first page's
// address as its source. The same opening again is the one already here (Result.Existing): its chapters were chosen
// when it was made, and Delete and add it again to choose differently.
func (s *Shelf) AddWikibooks(w WikibooksStudy, words msg.Words) (Result, error) {
	text := pgn.Normalised(w.PGN)
	p := s.read(text)
	if err := noChapters(p); err != nil {
		return Result{}, err
	}
	meta := s.newMeta(p, p.title("", "", words), w.Authors, store.StudySource{
		Kind: store.SourceWikibooks, URL: w.URL, Fetched: s.Now().UTC(),
	})
	meta.Language, meta.Topics, meta.Licence = "en", []string{"opening"}, w.Licence
	return s.add(w.ID, meta, p, text, words)
}
