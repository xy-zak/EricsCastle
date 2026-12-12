package update

import (
	"regexp"
	"strconv"
	"strings"
)

// A release version is a date, yyyy.mm.dd, with an optional .n for a second release the same day. Anything else
// ("dev", a hand-made build) isn't one: it is never offered an update.
var versionRe = regexp.MustCompile(`^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:\.(\d{1,3}))?$`)

// Version is a parsed release version: year, month, day and the number of the day's release (0 for the first).
type Version [4]int

// ParseVersion reads a release version, with or without the tag's leading "v". ok is false for anything else.
func ParseVersion(s string) (v Version, ok bool) {
	m := versionRe.FindStringSubmatch(strings.TrimPrefix(strings.TrimSpace(s), "v"))
	if m == nil {
		return v, false
	}
	for i := range v {
		if m[i+1] != "" {
			v[i], _ = strconv.Atoi(m[i+1])
		}
	}
	if v[1] < 1 || v[1] > 12 || v[2] < 1 || v[2] > 31 {
		return Version{}, false
	}
	return v, true
}

// Compare is -1, 0 or 1 as v is older than, the same as or newer than w, number by number.
func (v Version) Compare(w Version) int {
	for i := range v {
		switch {
		case v[i] < w[i]:
			return -1
		case v[i] > w[i]:
			return 1
		}
	}
	return 0
}

// IsRelease is whether s is a release version.
func IsRelease(s string) bool {
	_, ok := ParseVersion(s)
	return ok
}

// Newer is whether version a is a release newer than version b. Both must be release versions.
func Newer(a, b string) bool {
	va, ok := ParseVersion(a)
	vb, ok2 := ParseVersion(b)
	return ok && ok2 && va.Compare(vb) > 0
}

// Tag is a version as the release's tag writes it without its "v": "v2026.12.20" → "2026.12.20".
func Tag(tag string) string { return strings.TrimPrefix(strings.TrimSpace(tag), "v") }
