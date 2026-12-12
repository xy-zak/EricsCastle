package server

import (
	"regexp"
	"strconv"

	"ericscastle/internal/lichess"
	"ericscastle/internal/msg"
)

// The Lichess form rules: what a time control, a rating range, a colour or a name may be.

// timeProblem is what's wrong with a time control (nil when it's fine): its days or limit is one of Lichess's, its
// increment is in range, and its speed is at least minEstimate. tooFast is the route's sentence.
func timeProblem(limit, increment, days, maxIncrement, minEstimate int, tooFast msg.Msg) error {
	if days != 0 {
		if !lichess.DaysPerTurn(days) {
			return errBadDays
		}
		return nil
	}
	if !lichess.ClockLimit(limit) || increment < 0 || increment > maxIncrement {
		return errBadClock
	}
	if lichess.Estimate(limit, increment) < minEstimate {
		return tooFast.With("tc", clockName(limit, increment), "speed", speedWord(lichess.Speed(limit, increment, 0)))
	}
	return nil
}

// speedWords say a speed's name: English keeps Lichess's key, and a language can translate it.
var speedWords = map[string]msg.Msg{
	"ultraBullet":    msg.New("server.lichess.speed.ultraBullet", "ultraBullet"),
	"bullet":         msg.New("server.lichess.speed.bullet", "bullet"),
	"blitz":          msg.New("server.lichess.speed.blitz", "blitz"),
	"rapid":          msg.New("server.lichess.speed.rapid", "rapid"),
	"classical":      msg.New("server.lichess.speed.classical", "classical"),
	"correspondence": msg.New("server.lichess.speed.correspondence", "correspondence"),
}

// speedWord is a speed's name as a sentence's value, so it is said in the reader's language.
func speedWord(speed string) any {
	if m, ok := speedWords[speed]; ok {
		return m.With()
	}
	return speed
}

// validColor is whether color is one the routes take: "" (random), white, black or random.
func validColor(color string) bool {
	switch color {
	case "", "white", "black", "random":
		return true
	}
	return false
}

var rangeRE = regexp.MustCompile(`^(\d+)-(\d+)$`)

// validName is whether name is a Lichess name (lichess.ValidName, which owns the site's rule).
func validName(name string) bool { return lichess.ValidName(name) }

// validRange is whether rr is a rating range like 1500-1800: two ratings from 600 to 3500, the lower first.
func validRange(rr string) bool {
	m := rangeRE.FindStringSubmatch(rr)
	if m == nil {
		return false
	}
	lo, err1 := strconv.Atoi(m[1])
	hi, err2 := strconv.Atoi(m[2])
	return err1 == nil && err2 == nil && lo >= 600 && hi <= 3500 && lo <= hi
}

// declineReasons are Lichess's reasons for declining a challenge; anything else is generic.
var declineReasons = map[string]bool{
	"generic": true, "later": true, "tooFast": true, "tooSlow": true, "timeControl": true, "rated": true,
	"casual": true, "standard": true, "variant": true, "noBot": true, "onlyBot": true,
}

// seekProblem is what's wrong with a seek's body (nil when it's fine).
func seekProblem(limit, increment, days int, color, ratingRange string) error {
	if err := timeProblem(limit, increment, days, 180, 480, errSeekTooFast); err != nil {
		return err
	}
	if !validColor(color) {
		return errBadColor
	}
	if ratingRange != "" && !validRange(ratingRange) {
		return errBadRange
	}
	return nil
}

// challengeProblem is what's wrong with a challenge's or the AI's time control (nil when it's fine).
func challengeProblem(limit, increment, days int) error {
	return timeProblem(limit, increment, days, 60, 180, errChallengeTooFast)
}
