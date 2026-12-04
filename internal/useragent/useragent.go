// Package useragent is the User-Agent Eric's Castle sends to Lichess and Chess.com. Both ask apps to name
// themselves, and Chess.com says it tries to reach an app's owner before blocking it, so the header carries the
// app, its version and where it lives, plus a contact email if the user typed one in Settings. Nothing else about
// the person (no username, no other detail) ever goes into a header.
package useragent

import (
	"strings"
	"unicode"
)

// Repo is the app's address, sent with every request.
const Repo = "https://github.com/xy-zak/EricsCastle"

// String is the User-Agent for every request to Lichess and Chess.com:
//
//	"EricsCastle/<version> (+https://github.com/xy-zak/EricsCastle)"
//	"EricsCastle/<version> (+https://github.com/xy-zak/EricsCastle; contact: <email>)"  when contact != ""
//
// Settings checks the contact; one that would break the header anyway (spaces, control characters, the comment's
// own "()" or ";") is left out here rather than failing every request.
func String(version, contact string) string {
	if version == "" {
		version = "dev"
	}
	contact = strings.TrimSpace(contact)
	bad := strings.ContainsAny(contact, `()<>;,\"`) || strings.ContainsFunc(contact, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) })
	if contact == "" || bad {
		return "EricsCastle/" + version + " (+" + Repo + ")"
	}
	return "EricsCastle/" + version + " (+" + Repo + "; contact: " + contact + ")"
}
