package update

import (
	"regexp"
	"strconv"
	"strings"
)

// A release version is a version number and the day it was built, joined by "_": "1.0.0_2026.12.12" (the git tag adds
// a "v"). The number decides which release is newer; the date only says when it was made (and orders two builds of one
// number, which scripts/release.sh never makes). The app's first release went out as a bare date, "2026.12.12" (an
// optional ".n" for a second that day): such a version still reads, as number 0.0.0, so it is older than every numbered
// one. Anything else ("dev", a hand-made build) isn't a release version and is never offered an update.
var (
	versionRe = regexp.MustCompile(`^(\d{1,4})\.(\d{1,4})\.(\d{1,4})_(\d{4})\.(\d{1,2})\.(\d{1,2})$`)
	datedRe   = regexp.MustCompile(`^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:\.(\d{1,3}))?$`)
)

// Version is a parsed release version: major, minor, patch, then the build's year, month, day and the day's release
// number (only a bare-date version has one).
type Version [7]int

// ParseVersion reads a release version, with or without the tag's leading "v". ok is false for anything else.
func ParseVersion(s string) (v Version, ok bool) {
	s = strings.TrimPrefix(strings.TrimSpace(s), "v")
	var nums []string
	if m := versionRe.FindStringSubmatch(s); m != nil {
		nums = m[1:]
	} else if m := datedRe.FindStringSubmatch(s); m != nil {
		nums = append([]string{"0", "0", "0"}, m[1:]...)
	} else {
		return v, false
	}
	for i, n := range nums {
		if n != "" {
			v[i], _ = strconv.Atoi(n)
		}
	}
	if v[4] < 1 || v[4] > 12 || v[5] < 1 || v[5] > 31 {
		return Version{}, false
	}
	return v, true
}

// Compare is -1, 0 or 1 as v is older than, the same as or newer than w: the number first, then the date.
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

// Tag is a version as the release's tag writes it without its "v": "v1.0.1_2026.12.20" → "1.0.1_2026.12.20".
func Tag(tag string) string { return strings.TrimPrefix(strings.TrimSpace(tag), "v") }
