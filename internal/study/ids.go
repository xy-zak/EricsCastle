package study

import (
	"crypto/sha256"
	"encoding/hex"
)

// The ids a study has on the shelf. Each says where the study came from, and the same source is the same id, so
// adding it twice is the study already there.

// LichessID is the id a Lichess study has on the shelf, however it got there (a link, an author's list or the
// catalogue): "st-li-" and Lichess's own id.
func LichessID(study string) string { return "st-li-" + study }

// WikibooksID is the id of the study made from the Wikibooks page title and the pages under it: "st-wb-" and 12 hex
// digits of the hash of the title.
func WikibooksID(title string) string {
	sum := sha256.Sum256([]byte(title))
	return "st-wb-" + hex.EncodeToString(sum[:])[:12]
}

// importID is an import's id: st-im- and 12 hex digits of the hash of its text with plain line endings.
func importID(text string) string {
	sum := sha256.Sum256([]byte(text))
	return "st-im-" + hex.EncodeToString(sum[:])[:12]
}
