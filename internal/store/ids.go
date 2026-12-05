package store

import (
	"crypto/rand"
	"regexp"
	"strings"
	"time"

	"ericscastle/internal/msg"
)

// Game ids are file names (games/<id>.pgn), so they are checked before
// anything touches the disk. The app makes these kinds:
//
//	pl-20261203-k3x9q2   a game played here (date, then 6 random letters/digits)
//	im-3fa94c0d12ab      an import (from the game's moves, players and date)
//	li-abcdEFGH          a Lichess game (its Lichess id)
//	cc-live-123 / cc-daily-123   a Chess.com game (its Chess.com id)
//
// A file added to games/ by hand may have any name that fits idPattern.
var idPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

// Windows can't use these as file names, whatever the extension.
var reservedNames = map[string]bool{
	"con": true, "prn": true, "aux": true, "nul": true,
	"com1": true, "com2": true, "com3": true, "com4": true, "com5": true, "com6": true, "com7": true, "com8": true, "com9": true,
	"lpt1": true, "lpt2": true, "lpt3": true, "lpt4": true, "lpt5": true, "lpt6": true, "lpt7": true, "lpt8": true, "lpt9": true,
}

// ValidID reports whether id is safe to use as a game's file name: letters,
// digits, - and _, starting with a letter or digit, at most 64 long. It
// can't contain a path separator or "..".
func ValidID(id string) bool {
	return idPattern.MatchString(id) && !reservedNames[strings.ToLower(id)]
}

var errBadID = msg.New("server.store.badID", `"{id}" isn't a valid game id.`)

// CheckID is nil for a valid id, else the sentence saying it isn't one (wrapping ErrInvalid).
func CheckID(id string) error { return checkID(id) }

func checkID(id string) error {
	if !ValidID(id) {
		return invalid(errBadID, "id", id)
	}
	return nil
}

// NewLocalID makes an id for a game played here on day t:
// pl-<yyyymmdd>-<6 random lowercase letters and digits>.
func NewLocalID(t time.Time) string {
	// rand.Text is cryptographically random, unbiased and never fails; its base32 letters are a-z and 2-7.
	s := strings.ToLower(rand.Text())
	return "pl-" + t.UTC().Format("20060102") + "-" + s[:6]
}
