package study

import (
	"encoding/json"
	"maps"
	"slices"
	"strconv"
)

// Chapters are numbered by their order in the file, and a refresh from Lichess can insert, delete or reorder them,
// while the side file (notes, place.chapter, read: side.go) is keyed by those numbers. So a refresh
// moves the side file along with the chapters, by each chapter's own Lichess id (the ref, from its ChapterURL tag),
// which doesn't change when the chapter moves:
//
//   - a note, the place and the read mark of a chapter that is still there follow it to its new number;
//   - the notes of a chapter that is gone are not lost: they move to "orphans", {"<ref>|<key>|<uci>": text}, kept
//     under the chapter's Lichess id so that they come back (under the new number) if a later refresh brings the
//     chapter back; the place in a chapter that is gone is dropped (the reader then starts at the first chapter),
//     and so is its read mark;
//   - nothing is remapped when some old chapter has no ref (or two share one): the study isn't one whose chapters
//     can be told apart, so its numbers stay as they are, as before.
//
// The place's path is kept when its chapter is: the position it names may have been edited away, which the reader
// already copes with (the chapter opens at its start).

// chapterMap is where each old chapter number goes in the new study (by ref), and the refs of the old chapters
// by number. It is nil when the old chapters can't be told apart.
type chapterMap struct {
	to      map[int]int    // old number → new number, for the chapters still in the study
	oldRef  map[int]string // old number → ref
	newByRf map[string]int // ref → new number
	same    bool           // every old chapter keeps its number and nothing was deleted: nothing to do
}

// mapChapters is the map from the old chapters to the new ones, or nil when the old ones have no distinct refs.
func mapChapters(old, now []ChapterInfo) *chapterMap {
	m := &chapterMap{to: map[int]int{}, oldRef: map[int]string{}, newByRf: map[string]int{}, same: true}
	for _, c := range now {
		if c.ref != "" {
			if _, dup := m.newByRf[c.ref]; !dup {
				m.newByRf[c.ref] = c.Number
			}
		}
	}
	for _, c := range old {
		if c.ref == "" {
			return nil
		}
		for _, r := range m.oldRef {
			if r == c.ref {
				return nil
			}
		}
		m.oldRef[c.Number] = c.ref
		if n, ok := m.newByRf[c.ref]; ok {
			m.to[c.Number] = n
			if n != c.Number {
				m.same = false
			}
		} else {
			m.same = false
		}
	}
	return m
}

// remapSide moves the chapter numbers in side from the old chapters to the new ones. It changes side in place and
// does nothing for a nil map or one where the numbers all stay.
func (m *chapterMap) remapSide(side map[string]json.RawMessage) {
	if m == nil || (m.same && len(side[orphansKey]) == 0) {
		return
	}
	notes, orphans := textMap(side, notesKey), textMap(side, orphansKey)
	moved := map[string]string{}
	for id, text := range notes {
		n := noteChapter(id)
		_, key, uci, _ := parseNoteID(id)
		if n == 0 {
			moved[id] = text // not a note this code wrote: left as it is
			continue
		}
		if to, ok := m.to[n]; ok {
			moved[noteID(to, key, uci)] = text
			continue
		}
		ref, known := m.oldRef[n]
		if !known {
			ref = "?" + strconv.Itoa(n) // a number the old study didn't have
		}
		orphans[orphanID(ref, key, uci)] = text
	}
	for id, text := range orphans { // chapters that came back
		ref, key, uci, ok := parseNoteID(id)
		if n, back := m.newByRf[ref]; ok && back {
			if now := noteID(n, key, uci); moved[now] == "" {
				moved[now] = text
				delete(orphans, id)
			}
		}
	}
	setMap(side, notesKey, moved)
	setMap(side, orphansKey, orphans)

	if raw, ok := side[placeKey]; ok {
		var p map[string]json.RawMessage
		var n int
		if json.Unmarshal(raw, &p) == nil && json.Unmarshal(p["chapter"], &n) == nil {
			if to, ok := m.to[n]; ok {
				p["chapter"], _ = json.Marshal(to)
				side[placeKey], _ = json.Marshal(p)
			} else {
				delete(side, placeKey)
			}
		}
	}
	if raw, ok := side[readKey]; ok {
		var done []int
		if json.Unmarshal(raw, &done) == nil {
			var out []int
			for _, n := range done {
				if to, ok := m.to[n]; ok {
					out = append(out, to)
				}
			}
			slices.Sort(out)
			out = slices.Compact(out)
			if len(out) == 0 {
				delete(side, readKey)
			} else {
				side[readKey], _ = json.Marshal(out)
			}
		}
	}
}

// Orphan is one of Eric's notes on a chapter that Lichess no longer has.
type Orphan struct {
	Text string `json:"text"`
}

// orphansOf are the orphaned notes in a side file, in the order of their ids (a chapter's Lichess id, the position,
// the move) so that the list is the same every time; none for a side that has none or can't be read.
func orphansOf(side json.RawMessage) []Orphan {
	var f map[string]json.RawMessage
	if len(side) == 0 || json.Unmarshal(side, &f) != nil {
		return nil
	}
	texts := textMap(f, orphansKey)
	var out []Orphan
	for _, id := range slices.Sorted(maps.Keys(texts)) {
		if texts[id] != "" {
			out = append(out, Orphan{Text: texts[id]})
		}
	}
	return out
}

// ClearOrphans removes every orphaned note of study id, which is the only way they go: a refresh that brings their
// chapter back moves them to it. Nothing else in the side file changes. It wraps store.ErrNotFound for a study that
// isn't there and store.ErrInvalid for a bad id.
func (s *Shelf) ClearOrphans(id string) error {
	defer s.lockStudy(id)() // like every write to a study's side file, one after another with a Refresh or a Delete
	return s.st.UpdateStudySide(id, func(side map[string]json.RawMessage) error {
		delete(side, orphansKey)
		return nil
	})
}
