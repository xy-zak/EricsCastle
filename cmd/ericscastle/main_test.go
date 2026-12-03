package main

import "testing"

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
