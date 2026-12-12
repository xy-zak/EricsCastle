package server

import (
	"strconv"

	"ericscastle/internal/lichess"
)

// clockName is a clock as a sentence says it: minutes and increment, like "5+3" or "0.5+0".
func clockName(limit, increment int) string {
	return lichess.Minutes(limit) + "+" + strconv.Itoa(increment)
}
