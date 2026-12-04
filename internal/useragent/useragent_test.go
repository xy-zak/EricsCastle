package useragent

import "testing"

func TestString(t *testing.T) {
	for _, c := range []struct{ version, contact, want string }{
		{"2026.12.04", "", "EricsCastle/2026.12.04 (+https://github.com/xy-zak/EricsCastle)"},
		{"2026.12.04", "eric@example.com", "EricsCastle/2026.12.04 (+https://github.com/xy-zak/EricsCastle; contact: eric@example.com)"},
		{"", " eric@example.com ", "EricsCastle/dev (+https://github.com/xy-zak/EricsCastle; contact: eric@example.com)"},
		// a contact that would break the header is left out, never sent half-way
		{"dev", "eric@example.com\r\nX-Evil: 1", "EricsCastle/dev (+https://github.com/xy-zak/EricsCastle)"},
		{"dev", "a@b.c) (x", "EricsCastle/dev (+https://github.com/xy-zak/EricsCastle)"},
	} {
		if got := String(c.version, c.contact); got != c.want {
			t.Errorf("String(%q, %q) = %q, want %q", c.version, c.contact, got, c.want)
		}
	}
}
