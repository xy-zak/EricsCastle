package study

import (
	"encoding/json"
	"strconv"
	"strings"
)

// The side file (studies/<id>.json) is Eric's side of a study: one JSON object whose fields are written by different
// code (notes.go, place.go, remap.go), each touching only its own. These are the fields, and the two ways its text
// maps are read and written.
const (
	notesKey   = "notes"   // {"<chapter>|<position key>|<uci>": text}
	placeKey   = "place"   // where the reader stands (Place)
	readKey    = "read"    // the numbers of the chapters read
	orphansKey = "orphans" // the notes of chapters Lichess dropped: {"<Lichess chapter id>|<position key>|<uci>": text}
)

// textMap is the field key of side as a map of text, never nil: a field that isn't there, or isn't a map of text,
// is an empty one (and is replaced by the next write).
func textMap(side map[string]json.RawMessage, key string) map[string]string {
	var m map[string]string
	if raw, ok := side[key]; ok {
		_ = json.Unmarshal(raw, &m)
	}
	if m == nil {
		m = map[string]string{}
	}
	return m
}

// setMap puts a text map in side under key, or removes the field when it is empty.
func setMap(side map[string]json.RawMessage, key string, v map[string]string) {
	if len(v) == 0 {
		delete(side, key)
		return
	}
	side[key], _ = json.Marshal(v)
}

// noteID is the id a note is kept under, in "notes" and (with the chapter's Lichess id in place of its number, see
// orphanID) in "orphans": "<chapter>|<position key>|<uci>".
func noteID(chapter int, key, uci string) string { return joinNoteID(strconv.Itoa(chapter), key, uci) }

// orphanID is the id of a note whose chapter is gone: the chapter's Lichess id for its number.
func orphanID(ref, key, uci string) string { return joinNoteID(ref, key, uci) }

func joinNoteID(head, key, uci string) string { return head + "|" + key + "|" + uci }

// parseNoteID splits a note's id into the chapter part (a number, or a Lichess id in "orphans"), the position key and
// the move. ok is false for an id that isn't in that form: it isn't a note this code wrote.
func parseNoteID(id string) (head, key, uci string, ok bool) {
	head, rest, ok := strings.Cut(id, "|")
	if !ok {
		return "", "", "", false
	}
	i := strings.LastIndexByte(rest, '|')
	if i < 0 {
		return "", "", "", false
	}
	return head, rest[:i], rest[i+1:], true
}

// noteChapter is the chapter number a note's id names, or 0 when it isn't an id with a number in it.
func noteChapter(id string) int {
	head, _, _, ok := parseNoteID(id)
	if !ok {
		return 0
	}
	n, err := strconv.Atoi(head)
	if err != nil {
		return 0
	}
	return n
}
