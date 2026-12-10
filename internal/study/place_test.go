package study

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"ericscastle/internal/store"
)

func TestSetPlaceRoundTrip(t *testing.T) {
	s, st := newShelf(t)
	id := mustImport(t, s, ImportRequest{PGN: fixture(t, "study.pgn")}).Study.ID
	if d, _ := s.Get(id); d.Place != nil || d.Read != 0 || d.ReadChapters == nil || len(d.ReadChapters) != 0 {
		t.Fatalf("before: %+v %d %v", d.Place, d.Read, d.ReadChapters)
	}
	in, err := s.SetPlace(id, 2, "3.v1.2")
	if err != nil {
		t.Fatal(err)
	}
	want := Place{Chapter: 2, Path: "3.v1.2", At: time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)}
	if in.Place == nil || *in.Place != want || in.Read != 1 {
		t.Errorf("SetPlace = %+v read %d", in.Place, in.Read)
	}
	// the shelf's list and the detail say it
	if list, _ := s.List(Filter{}); len(list) != 1 || list[0].Place == nil || *list[0].Place != want || list[0].Read != 1 {
		t.Errorf("list = %+v", list)
	}
	if d, _ := s.Get(id); d.Place == nil || *d.Place != want || d.Read != 1 {
		t.Errorf("detail = %+v %d", d.Place, d.Read)
	}
	// later places move the place and add to the chapters read: distinct, sorted
	for _, c := range []int{3, 1, 3, 2} {
		if _, err := s.SetPlace(id, c, ""); err != nil {
			t.Fatal(err)
		}
	}
	d, _ := s.Get(id)
	if d.Place.Chapter != 2 || d.Place.Path != "" || d.Read != 3 || !slices.Equal(d.ReadChapters, []int{1, 2, 3}) {
		t.Errorf("after: %+v %d %v", d.Place, d.Read, d.ReadChapters)
	}
	var side struct {
		Place Place `json:"place"`
		Read  []int `json:"read"`
	}
	raw, _ := st.StudySide(id)
	if err := json.Unmarshal(raw, &side); err != nil || !slices.Equal(side.Read, []int{1, 2, 3}) || side.Place.Chapter != 2 {
		t.Errorf("side file = %s, %v", raw, err)
	}
	// a shelf loaded afresh reads them from the side file
	fresh := New(st)
	if d, _ := fresh.Get(id); d.Place == nil || d.Place.Chapter != 2 || d.Read != 3 {
		t.Errorf("fresh shelf: %+v %d", d.Place, d.Read)
	}
	// the chapter route's side carries them too
	c, err := fresh.Chapter(id, 1, nil)
	if err != nil || !json.Valid(c.Side) || !strings.Contains(string(c.Side), `"place"`) || !strings.Contains(string(c.Side), `"read"`) {
		t.Errorf("chapter side = %s, %v", c.Side, err)
	}
}

func TestSetPlaceKeepsTheOtherFields(t *testing.T) {
	s, st := newShelf(t)
	id := mustImport(t, s, ImportRequest{PGN: fixture(t, "study.pgn")}).Study.ID
	file := filepath.Join(st.Root(), "studies", id+".json")
	if err := os.WriteFile(file, []byte(`{"notes":{"1|k|":"mine"},"drill":{"lines":{}},"future":[1,2]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	fresh := New(st) // it reads the side on load: no place yet
	if d, _ := fresh.Get(id); d.Place != nil || d.Read != 0 {
		t.Fatalf("place of a side with none: %+v", d.Place)
	}
	if _, err := fresh.SetPlace(id, 1, "1"); err != nil {
		t.Fatal(err)
	}
	raw, _ := st.StudySide(id)
	var got map[string]json.RawMessage
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]string{"notes": `{"1|k|":"mine"}`, "drill": `{"lines":{}}`, "future": `[1,2]`} {
		var a, b any
		json.Unmarshal(got[k], &a)
		json.Unmarshal([]byte(v), &b)
		if !jsonEqual(a, b) {
			t.Errorf("%s = %s, want %s", k, got[k], v)
		}
	}
	if got["place"] == nil || got["read"] == nil {
		t.Errorf("side = %s", raw)
	}
}

func jsonEqual(a, b any) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return string(x) == string(y)
}

func TestSetPlaceErrors(t *testing.T) {
	s, st := newShelf(t)
	id := mustImport(t, s, ImportRequest{PGN: fixture(t, "study.pgn")}).Study.ID // 3 chapters
	for name, c := range map[string]struct {
		chapter int
		path    string
		want    error
	}{
		"chapter 0":      {0, "", store.ErrInvalid},
		"too high":       {4, "", store.ErrInvalid},
		"negative":       {-1, "1", store.ErrInvalid},
		"no steps":       {1, "v0", store.ErrInvalid},
		"letters":        {1, "e4", store.ErrInvalid},
		"empty token":    {1, "1..2", store.ErrInvalid},
		"trailing dot":   {1, "1.", store.ErrInvalid},
		"signed":         {1, "-1", store.ErrInvalid},
		"too long":       {1, string(make([]byte, 5000)), store.ErrInvalid},
		"a long variant": {1, "v1.v2.v3.12.v1", nil},
	} {
		if _, err := s.SetPlace(id, c.chapter, c.path); !errors.Is(err, c.want) && (c.want != nil || err != nil) {
			t.Errorf("%s: %v, want %v", name, err, c.want)
		}
	}
	if _, err := s.SetPlace("st-li-zzzzzzzz", 1, ""); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("no study: %v", err)
	}
	if _, err := s.SetPlace("nope", 1, ""); !errors.Is(err, store.ErrInvalid) {
		t.Errorf("bad id: %v", err)
	}
	// the refusals wrote nothing: only the one good place is there
	d, _ := s.Get(id)
	if d.Place == nil || d.Place.Path != "v1.v2.v3.12.v1" || d.Read != 1 {
		t.Errorf("place = %+v read %d", d.Place, d.Read)
	}
	_ = st
}

func TestPlaceSurvivesDeleteAndRestore(t *testing.T) {
	s, _ := newShelf(t)
	id := mustImport(t, s, ImportRequest{PGN: fixture(t, "study.pgn")}).Study.ID
	if _, err := s.SetPlace(id, 3, "2"); err != nil {
		t.Fatal(err)
	}
	key, err := s.Delete(id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetPlace(id, 1, ""); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("a deleted study: %v", err)
	}
	back, err := s.Restore(key)
	if err != nil || back.Place == nil || back.Place.Chapter != 3 || back.Read != 1 {
		t.Errorf("Restore = %+v, %v", back, err)
	}
}
