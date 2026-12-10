package server

import (
	"bytes"
	"net/http"
	"strings"
	"testing"
)

func TestStudyPlace(t *testing.T) {
	s := newTestServer(t)
	id := importStudy(t, s, `,"name":"book.pgn"`).Study.ID
	put := func(id, body string) (int, string) {
		w := do(s, "PUT", "/api/studies/"+id+"/place", body, jsonHdr)
		return w.Code, w.Body.String()
	}
	get := func(path string) *bytes.Buffer { return do(s, "GET", path, "", nil).Body }
	if code, body := put(id, `{"chapter":2,"path":"1.v1"}`); code != http.StatusNoContent || body != "" {
		t.Fatalf("PUT = %d %q", code, body)
	}
	// the list and the study say where, and how many chapters are read
	type placed struct {
		Place *struct {
			Chapter int
			Path    string
			At      string
		}
		Read         int
		ReadChapters []int
	}
	list := decode[struct{ Studies []placed }](t, get("/api/studies"))
	if len(list.Studies) != 1 || list.Studies[0].Place == nil || list.Studies[0].Place.Chapter != 2 || list.Studies[0].Place.Path != "1.v1" ||
		!strings.HasPrefix(list.Studies[0].Place.At, "20") || list.Studies[0].Read != 1 {
		t.Errorf("list = %+v", list)
	}
	if got := decode[placed](t, get("/api/studies/"+id)); got.Place == nil || got.Place.Chapter != 2 || got.Read != 1 || len(got.ReadChapters) != 1 || got.ReadChapters[0] != 2 {
		t.Errorf("study = %+v", got)
	}
	if code, _ := put(id, `{"chapter":1,"path":""}`); code != http.StatusNoContent {
		t.Fatalf("second PUT = %d", code)
	}
	if got := decode[placed](t, get("/api/studies/"+id)); got.Place.Chapter != 1 || got.Place.Path != "" || got.Read != 2 {
		t.Errorf("study = %+v", got)
	}
	// the chapter's side carries them
	if body := get("/api/studies/" + id + "/chapters/1").String(); !strings.Contains(body, `"place":{"chapter":1`) || !strings.Contains(body, `"read":[1,2]`) {
		t.Errorf("chapter side: %s", body)
	}
	// errors
	for name, c := range map[string]struct {
		id, body string
		want     int
	}{
		"chapter out of range": {id, `{"chapter":3,"path":""}`, 400},
		"chapter 0":            {id, `{"path":"1"}`, 400},
		"bad path":             {id, `{"chapter":1,"path":"e4"}`, 400},
		"unknown field":        {id, `{"chapter":1,"path":"","x":1}`, 400},
		"not json":             {id, `nope`, 400},
		"missing study":        {"st-im-000000000000", `{"chapter":1,"path":""}`, 404},
		"bad id":               {"nope", `{"chapter":1,"path":""}`, 400},
	} {
		if code, body := put(c.id, c.body); code != c.want {
			t.Errorf("%s: %d %s, want %d", name, code, body, c.want)
		}
	}
	if code, body := put(id, `{"chapter":3,"path":""}`); !strings.Contains(body, "no chapter 3") {
		t.Errorf("sentence: %d %s", code, body)
	}
	if code, body := put(id, `{"chapter":1,"path":"1..2"}`); !strings.Contains(body, "isn't a place") {
		t.Errorf("sentence: %d %s", code, body)
	}
	if w := do(s, "PUT", "/api/studies/"+id+"/place", `{"chapter":1,"path":""}`, map[string]string{"Sec-Fetch-Site": "same-origin"}); w.Code != http.StatusUnsupportedMediaType {
		t.Errorf("no content type: %d", w.Code)
	}
	// the refused ones changed nothing
	if got := decode[placed](t, get("/api/studies/"+id)); got.Place.Chapter != 1 || got.Read != 2 {
		t.Errorf("study = %+v", got)
	}
}

func TestStudyPlaceInGerman(t *testing.T) {
	s := german(t, newTestServer(t))
	id := importStudy(t, s, `,"name":"book.pgn"`).Study.ID
	w := do(s, "PUT", "/api/studies/"+id+"/place", `{"chapter":9,"path":""}`, jsonHdr)
	if w.Code != 400 || errorOf(t, w.Body) != "Diese Studie hat kein Kapitel 9." {
		t.Errorf("chapter: %d %s", w.Code, w.Body)
	}
	w = do(s, "PUT", "/api/studies/"+id+"/place", `{"chapter":1,"path":"x"}`, jsonHdr)
	if w.Code != 400 || errorOf(t, w.Body) != "„x“ ist keine Stelle in einem Kapitel." {
		t.Errorf("path: %d %s", w.Code, w.Body)
	}
}
