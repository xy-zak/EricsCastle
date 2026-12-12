package main

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestAllowedHost(t *testing.T) {
	for in, want := range map[string]string{
		"zak-pi.example.ts.net":               "zak-pi.example.ts.net",
		" zak-pi.example.ts.net:8484 ":        "zak-pi.example.ts.net:8484",
		"https://zak-pi.example.ts.net:8484/": "zak-pi.example.ts.net:8484",
		"100.82.249.64":                       "100.82.249.64",
		"":                                    "",
	} {
		got, err := allowedHost(in)
		if err != nil || got != want {
			t.Errorf("allowedHost(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"zak-pi/app", "two names", "https://"} {
		if _, err := allowedHost(bad); err == nil {
			t.Errorf("allowedHost(%q): want an error", bad)
		}
	}
}

func TestDataDirFor(t *testing.T) {
	sep := string(filepath.Separator)
	p := func(parts ...string) string { return filepath.Join(append([]string{sep}, parts...)...) }
	home, exeDir := p("home", "eric"), p("usr", "bin")
	for _, c := range []struct {
		name         string
		packaged     bool
		xdg, home, d string
		want         string
	}{
		{"packaged, XDG_DATA_HOME set", true, p("data", "xdg"), home, exeDir, p("data", "xdg", "ericscastle")},
		{"packaged, XDG_DATA_HOME unset", true, "", home, exeDir, p("home", "eric", ".local", "share", "ericscastle")},
		{"packaged, XDG_DATA_HOME relative (ignored)", true, "xdg", home, exeDir, p("home", "eric", ".local", "share", "ericscastle")},
		{"packaged, no home folder", true, "", "", exeDir, p("usr", "bin", "data")},
		{"plain, XDG_DATA_HOME set (not used)", false, p("data", "xdg"), home, p("opt", "chess"), p("opt", "chess", "data")},
		{"plain, XDG_DATA_HOME unset", false, "", home, p("opt", "chess"), p("opt", "chess", "data")},
		{"plain, go run", false, "", home, p("tmp", "go-build123", "b001"), "data"},
		{"plain, program's place unknown", false, "", home, "", "data"},
	} {
		if got := dataDirFor(c.packaged, c.xdg, c.home, c.d); got != c.want {
			t.Errorf("%s: dataDirFor = %q, want %q", c.name, got, c.want)
		}
	}
}

func TestDataHelp(t *testing.T) {
	if h := dataHelp(true); !strings.Contains(h, ".local/share") || strings.Contains(h, "next to the program") {
		t.Errorf("packaged help = %q", h)
	}
	if h := dataHelp(false); !strings.Contains(h, "next to the program") || strings.Contains(h, ".local") {
		t.Errorf("plain help = %q", h)
	}
}
