package server

import (
	"net/http"
	"strings"
	"testing"
)

// the chapter route's part that notes are written against: the start key and, for each node, the key after its move
type noteChapter struct {
	StartKey string `json:"startKey"`
	Notes    []struct{ Key, UCI, Text string }
	Moves    []noteNode
}

type noteNode struct {
	UCI      string     `json:"uci"`
	Key      string     `json:"key"`
	Children []noteNode `json:"children"`
}

func TestStudyNotes(t *testing.T) {
	s := newTestServer(t)
	id := importStudy(t, s, `,"name":"book.pgn"`).Study.ID
	put := func(body string) (int, string) {
		w := do(s, "PUT", "/api/studies/"+id+"/notes", body, jsonHdr)
		return w.Code, w.Body.String()
	}
	chapter := func(n string) noteChapter {
		return decode[noteChapter](t, do(s, "GET", "/api/studies/"+id+"/chapters/"+n, "", nil).Body)
	}
	pgnText := func() string { return do(s, "GET", "/api/studies/"+id+"/pgn", "", nil).Body.String() }
	before := pgnText()
	c := chapter("1")
	if len(c.Notes) != 0 || c.StartKey == "" || len(c.Moves) != 1 || c.Moves[0].Key == "" || len(c.Moves[0].Children) != 2 {
		t.Fatalf("chapter = %+v", c)
	}
	if body := do(s, "GET", "/api/studies/"+id+"/chapters/1", "", nil).Body.String(); !strings.Contains(body, `"notes":[]`) {
		t.Errorf("a chapter with no notes lists none: %.200s", body)
	}
	e4Key := c.Moves[0].Key // the position 1... e5 is played from

	// a note on 1... e5: the answer is what was kept, trailing white space trimmed
	w := do(s, "PUT", "/api/studies/"+id+"/notes", `{"chapter":1,"key":`+jsonString(t, e4Key)+`,"uci":"e7e5","text":"Black answers in kind.  \n"}`, jsonHdr)
	if w.Code != http.StatusOK {
		t.Fatalf("PUT = %d %s", w.Code, w.Body)
	}
	if got := decode[map[string]any](t, w.Body); got["chapter"] != 1.0 || got["key"] != e4Key || got["uci"] != "e7e5" || got["text"] != "Black answers in kind." {
		t.Errorf("answer = %v", got)
	}
	// and one on the start position, with no move
	if code, out := put(`{"chapter":1,"key":` + jsonString(t, c.StartKey) + `,"uci":"","text":"About the whole chapter."}`); code != http.StatusOK {
		t.Fatalf("start note: %d %s", code, out)
	}
	c = chapter("1")
	if len(c.Notes) != 2 {
		t.Fatalf("notes = %+v", c.Notes)
	}
	for _, n := range c.Notes {
		switch n.UCI {
		case "e7e5":
			if n.Key != e4Key || n.Text != "Black answers in kind." {
				t.Errorf("e5 note = %+v", n)
			}
		case "":
			if n.Key != c.StartKey || n.Text != "About the whole chapter." {
				t.Errorf("start note = %+v", n)
			}
		default:
			t.Errorf("a note nobody wrote: %+v", n)
		}
	}
	if other := chapter("2"); len(other.Notes) != 0 {
		t.Errorf("chapter 2 has %+v", other.Notes)
	}
	// the export carries them as comments of their own; Eric's text is in the study's file
	merged := pgnText()
	if merged == before || !strings.Contains(merged, "{ Black answers in kind. }") || !strings.Contains(merged, "{ About the whole chapter. }") ||
		!strings.Contains(merged, "Take the centre.") || !strings.Contains(merged, "The Sicilian.") || !strings.Contains(merged, "[ChapterName \"Endgame\"]") {
		t.Errorf("export:\n%s", merged)
	}
	// a place doesn't disturb them, nor they a place
	if w := do(s, "PUT", "/api/studies/"+id+"/place", `{"chapter":1,"path":"1"}`, jsonHdr); w.Code != http.StatusNoContent {
		t.Fatalf("place: %d", w.Code)
	}
	if code, out := put(`{"chapter":1,"key":` + jsonString(t, c.StartKey) + `,"uci":"","text":"Edited."}`); code != http.StatusOK {
		t.Fatalf("edit: %d %s", code, out)
	}
	if body := do(s, "GET", "/api/studies/"+id+"/chapters/1", "", nil).Body.String(); !strings.Contains(body, `"place":{"chapter":1`) || !strings.Contains(body, "Edited.") || strings.Contains(body, "About the whole") {
		t.Errorf("chapter: %s", body)
	}
	// "" removes: with nothing left the export is the file as stored
	for _, key := range []struct{ key, uci string }{{e4Key, "e7e5"}, {c.StartKey, ""}} {
		if code, out := put(`{"chapter":1,"key":` + jsonString(t, key.key) + `,"uci":"` + key.uci + `","text":""}`); code != http.StatusOK || !strings.Contains(out, `"text":""`) {
			t.Fatalf("remove: %d %s", code, out)
		}
	}
	if c = chapter("1"); len(c.Notes) != 0 {
		t.Errorf("notes after removing them: %+v", c.Notes)
	}
	if got := pgnText(); got != before {
		t.Errorf("export without notes differs from the file:\n%s", got)
	}
}

func TestStudyNotesErrors(t *testing.T) {
	s := newTestServer(t)
	id := importStudy(t, s, `,"name":"book.pgn"`).Study.ID
	c := decode[noteChapter](t, do(s, "GET", "/api/studies/"+id+"/chapters/1", "", nil).Body)
	key := jsonString(t, c.StartKey)
	for name, tc := range map[string]struct {
		id, body string
		want     int
		says     string
	}{
		"no such study":  {"st-im-000000000000", `{"chapter":1,"key":` + key + `,"uci":"","text":"x"}`, 404, "There's no study"},
		"a bad id":       {"nope", `{"chapter":1,"key":` + key + `,"uci":"","text":"x"}`, 400, ""},
		"chapter 0":      {id, `{"key":` + key + `,"text":"x"}`, 400, "no chapter 0"},
		"chapter 3":      {id, `{"chapter":3,"key":` + key + `,"uci":"","text":"x"}`, 400, "no chapter 3"},
		"not a position": {id, `{"chapter":1,"key":"1.e4","uci":"","text":"x"}`, 400, "\"1.e4\" isn't a position."},
		"no key":         {id, `{"chapter":1,"uci":"","text":"x"}`, 400, "isn't a position"},
		"not a move":     {id, `{"chapter":1,"key":` + key + `,"uci":"Nf3","text":"x"}`, 400, "\"Nf3\" isn't a move."},
		"too long":       {id, `{"chapter":1,"key":` + key + `,"uci":"","text":"` + strings.Repeat("x", 20001) + `"}`, 400, "at most 20000 characters"},
		"unknown field":  {id, `{"chapter":1,"key":` + key + `,"uci":"","text":"x","path":"1"}`, 400, ""},
		"not json":       {id, `nope`, 400, ""},
	} {
		w := do(s, "PUT", "/api/studies/"+tc.id+"/notes", tc.body, jsonHdr)
		if w.Code != tc.want || tc.says != "" && !strings.Contains(errorOf(t, w.Body), tc.says) {
			t.Errorf("%s: %d %s, want %d %q", name, w.Code, w.Body, tc.want, tc.says)
		}
	}
	if w := do(s, "PUT", "/api/studies/"+id+"/notes", `{"chapter":1,"key":`+key+`,"uci":"","text":"x"}`, map[string]string{"Sec-Fetch-Site": "same-origin"}); w.Code != http.StatusUnsupportedMediaType {
		t.Errorf("no content type: %d", w.Code)
	}
	// the longest allowed note is kept
	if w := do(s, "PUT", "/api/studies/"+id+"/notes", `{"chapter":1,"key":`+key+`,"uci":"","text":"`+strings.Repeat("é", 20000)+`"}`, jsonHdr); w.Code != http.StatusOK {
		t.Errorf("20000 characters: %d", w.Code)
	}
	// the refused ones left nothing behind but that one
	if c = decode[noteChapter](t, do(s, "GET", "/api/studies/"+id+"/chapters/1", "", nil).Body); len(c.Notes) != 1 {
		t.Errorf("notes = %d", len(c.Notes))
	}
}

func TestStudyNotesInGerman(t *testing.T) {
	s := german(t, newTestServer(t))
	id := importStudy(t, s, `,"name":"book.pgn"`).Study.ID
	for name, tc := range map[string]struct{ body, says string }{
		"chapter":  {`{"chapter":9,"key":"8/8/8/8/8/8/8/8 w - -","uci":"","text":"x"}`, "Diese Studie hat kein Kapitel 9."},
		"position": {`{"chapter":1,"key":"1.e4","uci":"","text":"x"}`, "„1.e4“ ist keine Stellung."},
		"move":     {`{"chapter":1,"key":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -","uci":"Nf3","text":"x"}`, "„Nf3“ ist kein Zug."},
		"long":     {`{"chapter":1,"key":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -","uci":"","text":"` + strings.Repeat("x", 20001) + `"}`, "Eine Notiz kann höchstens 20000 Zeichen haben."},
	} {
		w := do(s, "PUT", "/api/studies/"+id+"/notes", tc.body, jsonHdr)
		if w.Code != 400 || errorOf(t, w.Body) != tc.says {
			t.Errorf("%s: %d %s, want %q", name, w.Code, w.Body, tc.says)
		}
	}
}

// Notes are Eric's own writing: while a Lichess game is in progress they can still be written (like the place), while
// the chapter that shows them and the export that carries them are locked.
func TestStudyNotesAndTheFairPlayLock(t *testing.T) {
	f := &fakeStudies{studies: map[string]string{}}
	s := studyServer(t, f)
	id := importStudy(t, s, `,"name":"book.pgn"`).Study.ID
	c := decode[noteChapter](t, do(s, "GET", "/api/studies/"+id+"/chapters/1", "", nil).Body)
	lockWith(t, s, eventGame("qf9BRm9Q"))
	if w := do(s, "PUT", "/api/studies/"+id+"/notes", `{"chapter":1,"key":`+jsonString(t, c.StartKey)+`,"uci":"","text":"Written during a game."}`, jsonHdr); w.Code != http.StatusOK {
		t.Errorf("PUT while locked: %d %s", w.Code, w.Body)
	}
	for _, u := range []string{"/api/studies/" + id + "/chapters/1", "/api/studies/" + id + "/pgn"} {
		if w := do(s, "GET", u, "", nil); w.Code != http.StatusForbidden {
			t.Errorf("GET %s while locked: %d", u, w.Code)
		}
	}
	lockWith(t, s)
	if c = decode[noteChapter](t, do(s, "GET", "/api/studies/"+id+"/chapters/1", "", nil).Body); len(c.Notes) != 1 || c.Notes[0].Text != "Written during a game." {
		t.Errorf("notes after the game = %+v", c.Notes)
	}
}
