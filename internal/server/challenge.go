package server

import (
	"ericscastle/internal/msg"
)

// The challenge lobby (M6 Step 5a): the challenges coming in and going out, the seek in the lobby, and the open
// challenges ("Copy link"), for the signed-in account. The games they start arrive on the event stream
// (live.go) as gameStart and are played in the live games part (board.go).
//
//	GET    /api/lichess/challenges                {challenges: [challengeView…] (sorted by since), seek: seekView|null}
//	POST   /api/lichess/seek                     {limit, increment, days, rated, color, ratingRange}
//	                                               real-time → 202 {seek}; correspondence → 201 {seek: null, posted}
//	DELETE /api/lichess/seek                     204 (cancels the held seek; 204 when there is none)
//	POST   /api/lichess/challenge                {username, limit, increment, days, rated, color} → 201 {challenge}
//	POST   /api/lichess/challenge/ai             {level, limit, increment, days, color} → 201 {gameId}
//	POST   /api/lichess/challenge/open           {limit, increment, days, rated, color} → 201 {challenge, link}
//	POST   /api/lichess/challenges/{id}/accept   → 204
//	POST   /api/lichess/challenges/{id}/decline  {reason?} → 204 (a Lichess reason; empty or unknown: generic)
//	POST   /api/lichess/challenges/{id}/cancel   → 204
//
//	server → client  {t:"challenges", challenges, seek}   the whole lobby, on a reset
//	                 {t:"challenge", challenge}            one added or changed
//	                 {t:"challenge.gone", id, why, reason?, reasonKey?}   why: accepted, declined, canceled, expired
//	                 {t:"seek", seek, ended?, gameId?, error?}           a seek posted, or ended
//
// A real-time seek and a real-time challenge are kept alive by their answer's stream: the server holds it, and
// closing it cancels them on Lichess. The seek's game, and a challenge's, arrive as gameStart. The set is
// resynchronised from GET /api/challenge on every event stream connection. Signing out (or another sign-in)
// closes every held stream and empties the lobby.

var (
	errSeekTooFast      = msg.New("server.lichess.seekTooFast", "The lobby takes rapid games and slower: {tc} is {speed}.")
	errChallengeTooFast = msg.New("server.lichess.challengeTooFast", "Challenges take blitz games and slower: {tc} is {speed}.")
	errBadDays          = msg.New("server.lichess.badDays", "Days per turn must be 1, 2, 3, 5, 7, 10 or 14.").With()
	errBadClock         = msg.New("server.lichess.badClock", "That isn't a clock Lichess has: its limit is 0, 15, 30, 45 or 90 seconds, or minutes up to 180, and its increment is in range.").With()
	errBadRange         = msg.New("server.lichess.badRange", "The rating range is two ratings from 600 to 3500, the lower first, like 1500-1800.").With()
	errBadColor         = msg.New("server.lichess.badColor", "The colour must be white, black or random.").With()
	errBadLevel         = msg.New("server.lichess.badLevel", "The AI's level must be 1 to 8.").With()
	errBadName          = msg.New("server.lichess.badName", "That isn't a Lichess name: 2 to 30 letters, digits, _ or -.").With()
	errSeekOpen         = msg.New("server.lichess.seekOpen", "A seek is already open: cancel it first.").With()
	errNotBoard         = msg.New("server.lichess.notBoard", "Lichess can't play that game here: accept it on lichess.org.").With()
	errNoChallenge      = msg.New("server.lichess.noChallenge", "That challenge isn't there any more.").With()
)
