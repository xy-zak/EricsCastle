package store

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ericscastle/internal/useragent"
)

func TestPlayersAddUpdateRemove(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	if ps, err := s.Players(); err != nil || len(ps) != 0 {
		t.Fatalf("no library.json: %v %v", ps, err)
	}
	if err := s.AddPlayer(Player{Site: Lichess, Name: "Z_sl"}); err != nil {
		t.Fatal(err)
	}
	if err := s.AddPlayer(Player{Site: ChessCom, Name: "z_sl"}); err != nil { // another site: another player
		t.Fatal(err)
	}
	err := s.AddPlayer(Player{Site: Lichess, Name: "z_SL"})
	if !errors.Is(err, ErrExists) || err.Error() != "Lichess player Z_sl is already on your list." {
		t.Fatalf("same player again: %v", err)
	}
	p, err := s.UpdatePlayer(Lichess, "z_sl", func(p *Player) {
		p.Cursor = 1700000000000
		p.Games += 3
		p.Name = "renamed" // the key stays
	})
	if err != nil || p.Name != "Z_sl" || p.Cursor != 1700000000000 || p.Games != 3 || p.Added.IsZero() {
		t.Fatalf("update: %+v %v", p, err)
	}
	again, _ := Open(dir) // it's on disk
	ps, _ := again.Players()
	if len(ps) != 2 || ps[0].Name != "Z_sl" || ps[0].Cursor != 1700000000000 || ps[1].Site != ChessCom {
		t.Fatalf("reloaded: %+v", ps)
	}
	if got, err := again.Player(Lichess, "Z_SL"); err != nil || got.Games != 3 {
		t.Fatalf("Player: %+v %v", got, err)
	}
	if err := s.RemovePlayer(Lichess, "Z_SL"); err != nil {
		t.Fatal(err)
	}
	if err := s.RemovePlayer(Lichess, "Z_sl"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("removed twice: %v", err)
	}
	if _, err := s.UpdatePlayer(Lichess, "Z_sl", func(*Player) {}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("update a removed player: %v", err)
	}
	if ps, _ := s.Players(); len(ps) != 1 || ps[0].Site != ChessCom {
		t.Fatalf("after remove: %+v", ps)
	}
}

func TestAddPlayerRefuses(t *testing.T) {
	s, _ := Open(t.TempDir())
	for _, p := range []Player{{Site: "fics", Name: "x"}, {Site: Lichess, Name: ""}, {Site: Lichess, Name: "a b"}, {Site: ChessCom, Name: "../x"}} {
		if err := s.AddPlayer(p); !errors.Is(err, ErrInvalid) {
			t.Errorf("add %+v: %v", p, err)
		}
		if err := s.CheckNewPlayer(p.Site, p.Name); !errors.Is(err, ErrInvalid) {
			t.Errorf("check %+v: %v", p, err)
		}
	}
	s.AddPlayer(Player{Site: Lichess, Name: "Z_sl"})
	if err := s.CheckNewPlayer(Lichess, "z_SL"); !errors.Is(err, ErrExists) {
		t.Errorf("check a listed player: %v", err)
	}
	if err := s.CheckNewPlayer(ChessCom, "z_sl"); err != nil {
		t.Errorf("check a new one: %v", err)
	}
}

func TestPlayerJSON(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	s.AddPlayer(Player{Site: Lichess, Name: "Z_sl", Added: time.Date(2026, 12, 4, 15, 0, 0, 0, time.UTC)})
	b, _ := os.ReadFile(filepath.Join(dir, libraryFile))
	want := `{
  "players": [
    {
      "site": "lichess",
      "name": "Z_sl",
      "added": "2026-12-04T15:00:00Z",
      "games": 0,
      "auto": false
    }
  ]
}
`
	if string(b) != want {
		t.Fatalf("library.json:\n%s\nwant\n%s", b, want)
	}
}

func TestBrokenLibraryIsSetAside(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, libraryFile), []byte(`{"players": [{"site": 3}`), 0o644)
	s, _ := Open(dir)
	if ps, err := s.Players(); err != nil || len(ps) != 0 {
		t.Fatalf("broken library.json: %v %v", ps, err)
	}
	if err := s.AddPlayer(Player{Site: Lichess, Name: "Z_sl"}); err != nil {
		t.Fatal(err)
	}
	entries, _ := os.ReadDir(dir)
	found := false
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), libraryFile+".broken-") {
			found = true
		}
	}
	if !found {
		t.Fatal("broken library.json wasn't kept aside")
	}
	if ps, _ := s.Players(); len(ps) != 1 {
		t.Fatalf("after adding: %+v", ps)
	}
}

func TestContactSetting(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	if s.Settings().Contact != "" {
		t.Fatal("a contact by default")
	}
	for _, bad := range []string{"a@b; evil", "no-at", "a@b@c", "@b", "a@", "a b@c", "a@b\r\nX-Evil: 1", "(a)@b", "<a@b>", "a,b@c", `a\@b`,
		"a@" + strings.Repeat("b", useragent.MaxContact)} {
		if _, err := s.UpdateSettings(SettingsPatch{Contact: ptr(bad)}); !errors.Is(err, ErrInvalid) {
			t.Errorf("%q: %v", bad, err)
		}
	}
	got, err := s.UpdateSettings(SettingsPatch{Contact: ptr(" zak@example.com ")})
	if err != nil || got.Contact != "zak@example.com" {
		t.Fatalf("a plain address: %+v %v", got, err)
	}
	if got, err := s.UpdateSettings(SettingsPatch{Contact: ptr("")}); err != nil || got.Contact != "" {
		t.Fatalf("none: %+v %v", got, err)
	}
	// edited by hand into something that can't go in a header: none
	os.WriteFile(filepath.Join(dir, configFile), []byte(`{"contact":"a@b; evil"}`), 0o644)
	if again, _ := Open(dir); again.Settings().Contact != "" {
		t.Fatalf("hand-edited contact kept: %q", again.Settings().Contact)
	}
}

func TestPlayerAutoReadsAsFalse(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, libraryFile), []byte(`{"players":[{"site":"lichess","name":"Z_sl","added":"2026-11-01T00:00:00Z","games":0}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	s, _ := Open(dir)
	p, err := s.Player(Lichess, "z_sl")
	if err != nil || p.Auto {
		t.Fatalf("an old file: %+v %v", p, err)
	}
	if _, err := s.UpdatePlayer(Lichess, "z_sl", func(p *Player) { p.Auto = true }); err != nil {
		t.Fatal(err)
	}
	if p, _ := s.Player(Lichess, "z_sl"); !p.Auto {
		t.Fatalf("auto on: %+v", p)
	}
}

func TestFavourites(t *testing.T) {
	dir := t.TempDir()
	s, _ := Open(dir)
	if err := s.SetFavourite([]string{"a", "b", "li-x"}, true); err != nil {
		t.Fatal(err)
	}
	if err := s.SetFavourite([]string{"b"}, false); err != nil {
		t.Fatal(err)
	}
	// Asking for what is already there doesn't rewrite the file.
	before, err := os.Stat(filepath.Join(dir, libraryFile))
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetFavourite([]string{"a"}, true); err != nil {
		t.Fatal(err)
	}
	after, err := os.Stat(filepath.Join(dir, libraryFile))
	if err != nil {
		t.Fatal(err)
	}
	if !after.ModTime().Equal(before.ModTime()) {
		t.Error("SetFavourite rewrote library.json with nothing to change")
	}
	if f, err := s.Favourites(); err != nil || len(f) != 2 || !f["a"] || !f["li-x"] {
		t.Fatalf("favourites: %v %v", f, err)
	}
	if err := s.GamesDeleted([]string{"a", "zz"}); err != nil {
		t.Fatal(err)
	}
	again, _ := Open(dir)
	if f, _ := again.Favourites(); len(f) != 1 || !f["li-x"] {
		t.Errorf("a deleted game's metadata stayed: %v", f)
	}
	b, _ := os.ReadFile(filepath.Join(dir, libraryFile))
	if !strings.Contains(string(b), `"games": {
    "li-x": {
      "favourite": true
    }
  }`) {
		t.Errorf("library.json: %s", b)
	}
	os.Remove(filepath.Join(dir, libraryFile))
	if err := s.GamesDeleted([]string{"zz"}); err != nil { // no metadata to drop: nothing written
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, libraryFile)); err == nil {
		t.Errorf("dropping nothing wrote the file")
	}
}
