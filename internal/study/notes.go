package study

import (
	"encoding/json"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"ericscastle/internal/msg"
	"ericscastle/internal/pgn"
	"ericscastle/internal/store"
)

// Eric's notes. A note belongs to a node of a chapter by position and move, not by path: (chapter, key, uci), where
// key is the position the move is played from (pgn.Key, the EPD) and uci the move; a note on the chapter's start
// position is (chapter, the start's key, ""). They live in the side file (studies/<id>.json) as
// "notes": {"<chapter>|<key>|<uci>": text}, beside "place" and "read", which a note write never
// touches. Going by position and move, a note shows wherever that move from that position occurs in the chapter (a
// transposition in a side line), and it survives fetching the study from Lichess again, which rewrites the .pgn and
// never the side file. The notes are merged into the study's export (PGN).

// Note is one note, as the chapter route lists them.
type Note struct {
	Key  string `json:"key"`
	UCI  string `json:"uci"`
	Text string `json:"text"`
}

// MaxNote is the longest a note can be, in characters.
const MaxNote = 20000

var (
	errNoteKey  = msg.New("server.study.noteKey", "\"{key}\" isn't a position.")
	errNoteMove = msg.New("server.study.noteMove", "\"{uci}\" isn't a move.")
	errNoteLong = msg.New("server.study.noteLong", "A note can have at most {max} characters.")

	uciMove = regexp.MustCompile(`^[a-h][1-8][a-h][1-8][qrbn]?$`)
)

// noteID is the key a note is kept under in the side file.
func noteID(chapter int, key, uci string) string {
	return strconv.Itoa(chapter) + "|" + key + "|" + uci
}

// sideNotes are the notes in a side file, by noteID. A side that can't be read, or whose "notes" isn't a map of
// text, has none.
func sideNotes(side json.RawMessage) map[string]string {
	var f struct {
		Notes map[string]string `json:"notes"`
	}
	if len(side) == 0 || json.Unmarshal(side, &f) != nil {
		return nil
	}
	return f.Notes
}

// chapterNotes are the notes of chapter n, sorted by position and move, never nil.
func chapterNotes(side json.RawMessage, n int) []Note {
	out := []Note{}
	prefix := strconv.Itoa(n) + "|"
	for id, text := range sideNotes(side) {
		rest, ok := strings.CutPrefix(id, prefix)
		if !ok || text == "" {
			continue
		}
		if i := strings.LastIndexByte(rest, '|'); i >= 0 {
			out = append(out, Note{Key: rest[:i], UCI: rest[i+1:], Text: text})
		}
	}
	slices.SortFunc(out, func(a, b Note) int {
		if c := strings.Compare(a.Key, b.Key); c != 0 {
			return c
		}
		return strings.Compare(a.UCI, b.UCI)
	})
	return out
}

// withoutNotes is side without its "notes" (the chapter route sends those as a list of its own) and its "orphans"
// (the notes of chapters Lichess dropped, kept for the file, not for the reader).
func withoutNotes(side json.RawMessage) json.RawMessage {
	var m map[string]json.RawMessage
	if len(side) == 0 || json.Unmarshal(side, &m) != nil {
		return side
	}
	_, hasNotes := m["notes"]
	_, hasOrphans := m[orphansKey]
	if !hasNotes && !hasOrphans {
		return side
	}
	delete(m, "notes")
	delete(m, orphansKey)
	b, err := json.Marshal(m)
	if err != nil {
		return side
	}
	return b
}

// validKey reports whether key is a position key as pgn.Key writes it.
func validKey(key string) bool {
	if len(key) > 100 {
		return false
	}
	k, err := pgn.KeyFromFEN(key)
	return err == nil && k == key
}

// SetNote keeps Eric's note for chapter (1-based), the position key the move is played from and the move uci ("" for
// the chapter's start position), and answers what was kept: the text without trailing white space. An empty text
// removes the note. It wraps store.ErrNotFound for a study that isn't there and store.ErrInvalid for a chapter out of
// range, a key that isn't a position key, a uci that isn't a move, or a text over MaxNote characters. Whether the move
// is in the chapter would mean reading it, so only the syntax is checked, as SetPlace does.
func (s *Shelf) SetNote(id string, chapter int, key, uci, text string) (Note, error) {
	if err := s.load(); err != nil {
		return Note{}, err
	}
	s.mu.RLock()
	e, err := s.find(id)
	if err == nil && (chapter < 1 || chapter > len(e.chapters)) {
		err = errNoChapter.Wrap(store.ErrInvalid, "n", chapter)
	}
	s.mu.RUnlock()
	if err != nil {
		return Note{}, err
	}
	if !validKey(key) {
		return Note{}, errNoteKey.Wrap(store.ErrInvalid, "key", clip(key))
	}
	if uci != "" && !uciMove.MatchString(uci) {
		return Note{}, errNoteMove.Wrap(store.ErrInvalid, "uci", clip(uci))
	}
	text = strings.TrimRight(strings.ReplaceAll(text, "\r\n", "\n"), " \t\r\n")
	if utf8.RuneCountInString(text) > MaxNote {
		return Note{}, errNoteLong.Wrap(store.ErrInvalid, "max", MaxNote)
	}
	err = s.st.UpdateStudySide(id, func(side map[string]json.RawMessage) error {
		notes := map[string]string{}
		if raw, ok := side["notes"]; ok {
			_ = json.Unmarshal(raw, &notes) // notes that aren't a map of text start again
			if notes == nil {
				notes = map[string]string{}
			}
		}
		if text == "" {
			delete(notes, noteID(chapter, key, uci))
		} else {
			notes[noteID(chapter, key, uci)] = text
		}
		if len(notes) == 0 {
			delete(side, "notes")
			return nil
		}
		b, err := json.Marshal(notes)
		if err != nil {
			return err
		}
		side["notes"] = b
		return nil
	})
	if err != nil {
		return Note{}, err
	}
	return Note{Key: key, UCI: uci, Text: text}, nil
}

// clip is a value from a request cut short enough to put in a sentence.
func clip(s string) string {
	if r := []rune(s); len(r) > 40 {
		return string(r[:40]) + "…"
	}
	return s
}

// PGN is a study's file as it was imported or fetched, with Eric's notes in it: each note is a comment of its own after
// the move it belongs to (after every move it matches), and a note on a chapter's start position a comment before the
// first move. A chapter with notes is written again from its tree (pgn.Tree.PGN); everything else, the chapters
// without notes and any game that couldn't be read, stays as it was in the file. With no notes the file is returned
// exactly as stored.
func (s *Shelf) PGN(id string) ([]byte, error) {
	text, err := s.st.ReadStudyPGN(id)
	if err != nil {
		return nil, err
	}
	side, err := s.st.StudySide(id)
	if err != nil {
		return nil, err
	}
	notes := sideNotes(side)
	if len(notes) == 0 {
		return text, nil
	}
	// each chapter's game, as the shelf read them (a game that isn't read as a tree has no chapter)
	chapterOf := map[int]int{}
	if err := s.load(); err != nil {
		return nil, err
	}
	s.mu.RLock()
	if e, ok := s.byID[id]; ok {
		for _, c := range e.chapters {
			chapterOf[c.game] = c.Number
		}
	}
	s.mu.RUnlock()
	norm := pgn.Normalised(string(text))
	games, _ := pgn.ParseHeaders(norm) // split only: just the chapters with notes are read in full
	var b strings.Builder
	at := 0 // how much of norm is written
	for _, h := range games {
		n := chapterOf[h.Number]
		if n == 0 || !hasNotes(notes, n) {
			continue
		}
		from := strings.Index(norm[at:], h.Raw)
		if from < 0 {
			continue // not expected: a game's text is a piece of the file
		}
		from += at
		trees, _ := pgn.ParseTree(h.Raw)
		if len(trees) == 0 {
			continue
		}
		b.WriteString(norm[at:from])
		b.WriteString(strings.TrimRight(trees[0].PGN(exportNotes(notes, n, trees[0].Start)), "\n"))
		at = from + len(h.Raw)
	}
	b.WriteString(norm[at:])
	return []byte(b.String()), nil
}

func hasNotes(notes map[string]string, chapter int) bool {
	prefix := strconv.Itoa(chapter) + "|"
	for id, text := range notes {
		if text != "" && strings.HasPrefix(id, prefix) {
			return true
		}
	}
	return false
}

// exportNotes are chapter n's notes as the tree writer wants them.
func exportNotes(notes map[string]string, n int, start string) *pgn.Extras {
	x := &pgn.Extras{After: func(key, uci string) string { return notes[noteID(n, key, uci)] }}
	if key, err := pgn.KeyFromFEN(start); err == nil {
		x.Start = notes[noteID(n, key, "")]
	}
	return x
}
