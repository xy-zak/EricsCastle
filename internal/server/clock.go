package server

import "strconv"

// clockName is a clock as a sentence says it: minutes and increment, like "5+3" or "0.5+0".
func clockName(limit, increment int) string {
	return strconv.FormatFloat(float64(limit)/60, 'f', -1, 64) + "+" + strconv.Itoa(increment)
}
