package server

import (
	"context"
	"errors"
	"io"
	"log"
	"math/rand/v2"
	"net/http"
	"time"

	"ericscastle/internal/lichess"
)

// The lobby's routes: the /api/lichess challenge and seek handlers, and the helpers that start them.

// apiLichessChallenges is GET /api/lichess/challenges: the lobby (empty when signed out).
func (s *Server) apiLichessChallenges(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.challenges.state())
}

// apiLichessSeek is POST /api/lichess/seek: a seek in the lobby.
func (s *Server) apiLichessSeek(w http.ResponseWriter, r *http.Request) {
	token := s.lichessToken()
	if token == "" {
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	var body struct {
		Limit       int    `json:"limit"`
		Increment   int    `json:"increment"`
		Days        int    `json:"days"`
		Rated       bool   `json:"rated"`
		Color       string `json:"color"`
		RatingRange string `json:"ratingRange"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errExpected.With("example", `{"limit": 600, "increment": 0, "rated": true}`))
		return
	}
	if err := seekProblem(body.Limit, body.Increment, body.Days, body.Color, body.RatingRange); err != nil {
		s.fail(w, http.StatusBadRequest, err)
		return
	}
	s.challenges.startSeek(w, r, token, lichess.SeekOptions{
		Limit: body.Limit, Increment: body.Increment, Days: body.Days, Rated: body.Rated,
		Color: body.Color, RatingRange: body.RatingRange,
	})
}

// startSeek posts a seek: a real-time one held open (the answer's stream is the seek) with its game followed, a
// correspondence one answered at once.
func (c *challenges) startSeek(w http.ResponseWriter, r *http.Request, token string, o lichess.SeekOptions) {
	c.mu.Lock()
	if c.seek != nil || c.seeking {
		c.mu.Unlock()
		c.srv.fail(w, http.StatusConflict, errSeekOpen)
		return
	}
	gen := c.gen
	c.seeking = true
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		c.seeking = false
		c.mu.Unlock()
	}()

	client := c.srv.lichessClient(token)
	if o.Days > 0 {
		_, id, err := client.Seek(r.Context(), o)
		if err != nil {
			c.srv.lichessError(w, token, err, errNoChallenge)
			return
		}
		writeJSON(w, http.StatusCreated, map[string]any{"seek": nil, "posted": id})
		return
	}

	inProgress := c.srv.live.ids()
	ctx, cancel := context.WithCancel(c.ctx)
	hold, _, err := client.Seek(ctx, o)
	if err != nil {
		cancel()
		c.srv.lichessError(w, token, err, errNoChallenge)
		return
	}
	hs := &heldSeek{
		view: seekView{
			Limit: o.Limit, Increment: o.Increment, Rated: o.Rated, Color: o.Color, RatingRange: o.RatingRange,
			Speed: lichess.Speed(o.Limit, o.Increment, 0), Since: c.now().UnixMilli(),
		},
		hold: hold, cancel: cancel, inProgress: inProgress, found: make(chan struct{}), gen: gen,
	}
	c.mu.Lock()
	if c.closed || c.gen != gen {
		c.mu.Unlock()
		hold.Close()
		cancel()
		c.srv.fail(w, http.StatusUnauthorized, errSignInAgain) // signed out meanwhile: the seek is cancelled
		return
	}
	c.seek = hs
	c.wg.Add(1) // under mu, before close can wait
	c.mu.Unlock()
	go func() {
		defer c.wg.Done()
		c.waitSeek(gen, hs)
	}()
	c.send(map[string]any{"t": "seek", "seek": hs.view})
	writeJSON(w, http.StatusAccepted, map[string]any{"seek": hs.view})
}

// apiLichessSeekCancel is DELETE /api/lichess/seek: cancel the held seek (204, also when there is none).
func (s *Server) apiLichessSeekCancel(w http.ResponseWriter, r *http.Request) {
	if s.lichessToken() == "" {
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	s.challenges.cancelSeek()
	w.WriteHeader(http.StatusNoContent)
}

// apiLichessChallenge is POST /api/lichess/challenge: challenge a player.
func (s *Server) apiLichessChallenge(w http.ResponseWriter, r *http.Request) {
	token := s.lichessToken()
	if token == "" {
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	var body struct {
		Username  string `json:"username"`
		Limit     int    `json:"limit"`
		Increment int    `json:"increment"`
		Days      int    `json:"days"`
		Rated     bool   `json:"rated"`
		Color     string `json:"color"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errExpected.With("example", `{"username": "Rival", "limit": 600, "increment": 0}`))
		return
	}
	if !validName(body.Username) {
		s.fail(w, http.StatusBadRequest, errBadName)
		return
	}
	if err := challengeProblem(body.Limit, body.Increment, body.Days); err != nil {
		s.fail(w, http.StatusBadRequest, err)
		return
	}
	if !validColor(body.Color) {
		s.fail(w, http.StatusBadRequest, errBadColor)
		return
	}
	s.challenges.startChallenge(w, r, token, body.Username, lichess.ChallengeOptions{
		Limit: body.Limit, Increment: body.Increment, Days: body.Days, Rated: body.Rated, Color: body.Color,
	})
}

// startChallenge challenges a player: a real-time challenge is held open (its stream keeps it alive), a
// correspondence one is answered once.
func (c *challenges) startChallenge(w http.ResponseWriter, r *http.Request, token, name string, o lichess.ChallengeOptions) {
	c.mu.Lock()
	gen := c.gen
	c.mu.Unlock()
	ctx, cancel := context.WithCancel(c.ctx)
	ch, hold, err := c.srv.lichessClient(token).Challenge(ctx, name, o)
	if err != nil {
		cancel()
		c.srv.lichessError(w, token, err, errNoChallenge)
		return
	}
	if hold == nil {
		cancel()
		v, ok := c.addMade(ch, "", nil, gen)
		if !ok {
			c.srv.fail(w, http.StatusUnauthorized, errSignInAgain)
			return
		}
		c.sendChallenge(v)
		writeJSON(w, http.StatusCreated, map[string]any{"challenge": v})
		return
	}
	hc := &heldChallenge{hold: hold, cancel: cancel}
	v, ok := c.addMade(ch, "", hc, gen)
	if !ok {
		hold.Close()
		cancel()
		c.srv.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	c.sendChallenge(v)
	writeJSON(w, http.StatusCreated, map[string]any{"challenge": v})
}

// apiLichessChallengeAI is POST /api/lichess/challenge/ai: a game against the computer.
func (s *Server) apiLichessChallengeAI(w http.ResponseWriter, r *http.Request) {
	token := s.lichessToken()
	if token == "" {
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	var body struct {
		Level     int    `json:"level"`
		Limit     int    `json:"limit"`
		Increment int    `json:"increment"`
		Days      int    `json:"days"`
		Color     string `json:"color"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errExpected.With("example", `{"level": 3, "limit": 600, "increment": 0}`))
		return
	}
	if body.Level < 1 || body.Level > 8 {
		s.fail(w, http.StatusBadRequest, errBadLevel)
		return
	}
	if err := challengeProblem(body.Limit, body.Increment, body.Days); err != nil {
		s.fail(w, http.StatusBadRequest, err)
		return
	}
	if !validColor(body.Color) {
		s.fail(w, http.StatusBadRequest, errBadColor)
		return
	}
	// AI games are never rated
	id, err := s.lichessClient(token).ChallengeAI(r.Context(), body.Level, lichess.ChallengeOptions{
		Limit: body.Limit, Increment: body.Increment, Days: body.Days, Color: body.Color,
	})
	if err != nil {
		s.lichessError(w, token, err, errNoChallenge)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"gameId": id})
}

// apiLichessChallengeOpen is POST /api/lichess/challenge/open: an open challenge ("Copy link"), with the account
// seated in it. Its link is the other colour's.
func (s *Server) apiLichessChallengeOpen(w http.ResponseWriter, r *http.Request) {
	token := s.lichessToken()
	if token == "" {
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	var body struct {
		Limit     int    `json:"limit"`
		Increment int    `json:"increment"`
		Days      int    `json:"days"`
		Rated     bool   `json:"rated"`
		Color     string `json:"color"`
	}
	if err := decodeBody(w, r, &body); err != nil {
		s.bodyError(w, err, errExpected.With("example", `{"limit": 600, "increment": 0}`))
		return
	}
	if err := challengeProblem(body.Limit, body.Increment, body.Days); err != nil {
		s.fail(w, http.StatusBadRequest, err)
		return
	}
	if !validColor(body.Color) {
		s.fail(w, http.StatusBadRequest, errBadColor)
		return
	}
	s.challenges.startOpen(w, r, token, lichess.ChallengeOptions{
		Limit: body.Limit, Increment: body.Increment, Days: body.Days, Rated: body.Rated,
	}, body.Color)
}

// startOpen makes an open challenge and takes the account's seat in it (in color, or the colour Lichess gives it
// when random). If the seat fails, the open challenge is cancelled again, as well as can be.
func (c *challenges) startOpen(w http.ResponseWriter, r *http.Request, token string, o lichess.ChallengeOptions, color string) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	client := c.srv.lichessClient(token)
	ch, err := client.CreateOpen(ctx, o)
	if err != nil {
		c.srv.lichessError(w, token, err, errNoChallenge)
		return
	}
	seat := color
	if seat == "" || seat == "random" {
		seat = ch.FinalColor
	}
	if seat != "white" && seat != "black" {
		seat = []string{"white", "black"}[rand.IntN(2)]
	}
	if err := client.AcceptChallengeAs(ctx, ch.ID, seat); err != nil {
		if cerr := client.CancelChallenge(ctx, ch.ID); cerr != nil {
			log.Printf("lichess open challenge %s: cancelling after a failed seat: %v", ch.ID, cerr)
		}
		c.srv.lichessError(w, token, err, errNoChallenge)
		return
	}
	ch.FinalColor = seat
	if ch.Direction == "" {
		ch.Direction = "out"
	}
	if ch.Challenger.Name == "" {
		if a, ok, aerr := c.srv.store.Auth(); aerr == nil && ok {
			ch.Challenger = lichess.ChallengeUser{ID: a.ID, Name: a.Username, Title: a.Title}
		}
	}
	link := ch.URLWhite
	if seat == "white" {
		link = ch.URLBlack
	}
	if link == "" {
		link = openLink(first(ch.URL, "https://lichess.org/game/"+ch.ID), seat)
	}
	v, ok := c.addMade(ch, link, nil, 0)
	if !ok {
		c.srv.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	c.sendChallenge(v)
	writeJSON(w, http.StatusCreated, map[string]any{"challenge": v, "link": v.Link})
}

// apiLichessChallengeAccept is POST /api/lichess/challenges/{id}/accept: accept an incoming challenge (a Board API
// one: anything else is refused with where to accept it).
func (s *Server) apiLichessChallengeAccept(w http.ResponseWriter, r *http.Request) {
	token := s.lichessToken()
	if token == "" {
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	id := r.PathValue("id")
	s.challenges.mu.Lock()
	e := s.challenges.set[id]
	s.challenges.mu.Unlock()
	if e != nil && !e.board {
		s.fail(w, http.StatusConflict, errNotBoard)
		return
	}
	if err := s.lichessClient(token).AcceptChallenge(r.Context(), id); err != nil {
		s.lichessError(w, token, err, errNoChallenge)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// apiLichessChallengeDecline is POST /api/lichess/challenges/{id}/decline: decline an incoming challenge.
func (s *Server) apiLichessChallengeDecline(w http.ResponseWriter, r *http.Request) {
	token := s.lichessToken()
	if token == "" {
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	var body struct {
		Reason string `json:"reason"`
	}
	if err := decodeBody(w, r, &body); err != nil && !errors.Is(err, io.EOF) {
		s.bodyError(w, err, errExpected.With("example", `{"reason": "later"}`))
		return
	}
	reason := body.Reason
	if !declineReasons[reason] {
		reason = "generic"
	}
	id := r.PathValue("id")
	if err := s.lichessClient(token).DeclineChallenge(r.Context(), id, reason); err != nil {
		if errors.Is(err, lichess.ErrNoChallenge) {
			s.challenges.remove(id, "declined", "", "")
		}
		s.lichessError(w, token, err, errNoChallenge)
		return
	}
	s.challenges.remove(id, "declined", "", "")
	w.WriteHeader(http.StatusNoContent)
}

// apiLichessChallengeCancel is POST /api/lichess/challenges/{id}/cancel: withdraw an outgoing challenge (an open
// one too).
func (s *Server) apiLichessChallengeCancel(w http.ResponseWriter, r *http.Request) {
	token := s.lichessToken()
	if token == "" {
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
		return
	}
	id := r.PathValue("id")
	if err := s.lichessClient(token).CancelChallenge(r.Context(), id); err != nil {
		if errors.Is(err, lichess.ErrNoChallenge) {
			s.challenges.remove(id, "canceled", "", "")
		}
		s.lichessError(w, token, err, errNoChallenge)
		return
	}
	s.challenges.remove(id, "canceled", "", "")
	w.WriteHeader(http.StatusNoContent)
}

// lichessError answers an error from a Lichess call the way boardAction does: a refusal is a 409 with Lichess's
// words, a refused token a 401 (marked invalid), busy a 429, a missing thing a 404 with notFound, anything else a
// 502.
func (s *Server) lichessError(w http.ResponseWriter, token string, err error, notFound error) {
	var refused *lichess.RefusedError
	switch {
	case errors.As(err, &refused):
		s.fail(w, http.StatusConflict, errLichessRefused.With("why", refused.Why))
	case errors.Is(err, lichess.ErrUnauthorized):
		s.markAuthInvalid(token)
		s.fail(w, http.StatusUnauthorized, errSignInAgain)
	case errors.Is(err, lichess.ErrBusy):
		s.fail(w, http.StatusTooManyRequests, errLichessBusy)
	case errors.Is(err, lichess.ErrNoChallenge), errors.Is(err, lichess.ErrNoGame):
		s.fail(w, http.StatusNotFound, notFound)
	default:
		s.fail(w, http.StatusBadGateway, errLichessFailed.With("why", err))
	}
}
