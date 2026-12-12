package server

import (
	"context"
	"log"
	"sort"
	"sync"
	"time"

	"ericscastle/internal/lichess"
)

// The challenge lobby's state: the challenges, the held seek and challenge streams, and the views sent to the browser.

const (
	seekGrace    = 2 * time.Second  // how long a seek or a challenge waits for its game's gameStart
	challengeCap = 10 * time.Minute // an unanswered held challenge is cancelled after this
)

// challengeUser is a player in a challenge, as the browser sees them.
type challengeUser struct {
	Name        string `json:"name"`
	Title       string `json:"title"`
	Rating      int    `json:"rating"`
	Provisional bool   `json:"provisional"`
	Online      bool   `json:"online"`
}

// challengeTime is a challenge's time control as the browser sees it: seconds, or days per turn.
type challengeTime struct {
	Type        string `json:"type"`
	Limit       int    `json:"limit"`
	Increment   int    `json:"increment"`
	DaysPerTurn int    `json:"daysPerTurn"`
}

// challengeView is a challenge as the API and the WebSocket give it. Open is an open challenge ("Copy link"), and
// Link is the other colour's link for one we made. Since is unix ms when the app first saw it.
type challengeView struct {
	ID          string         `json:"id"`
	URL         string         `json:"url"`
	Direction   string         `json:"direction"`
	Challenger  challengeUser  `json:"challenger"`
	DestUser    *challengeUser `json:"destUser"`
	Rated       bool           `json:"rated"`
	Speed       string         `json:"speed"`
	Variant     string         `json:"variant"`
	TimeControl challengeTime  `json:"timeControl"`
	Color       string         `json:"color"`
	FinalColor  string         `json:"finalColor"`
	Board       bool           `json:"board"`
	Open        bool           `json:"open"`
	Link        string         `json:"link"`
	RematchOf   string         `json:"rematchOf"`
	Since       int64          `json:"since"`
}

// seekView is a seek as the API and the WebSocket give it. Since is unix ms when it was posted.
type seekView struct {
	Limit       int    `json:"limit"`
	Increment   int    `json:"increment"`
	Rated       bool   `json:"rated"`
	Color       string `json:"color"`
	RatingRange string `json:"ratingRange"`
	Speed       string `json:"speed"`
	Since       int64  `json:"since"`
}

// lobbyState is the whole lobby: the challenges and the seek.
type lobbyState struct {
	Challenges []challengeView `json:"challenges"`
	Seek       *seekView       `json:"seek"`
}

// challengeEntry is one challenge in the lobby: Lichess's challenge, whether the Board API can play it, when the app
// first saw it, whether we made it, whether it is open, and its link to the other colour.
type challengeEntry struct {
	ch    lichess.Challenge
	board bool
	since int64
	ours  bool
	open  bool
	link  string
}

// heldSeek is a seek kept alive by its stream: the view, the request's context, the games in progress when it began
// (so a game not among them is the seek's), and the game it got. gen is the lobby's generation it belongs to.
type heldSeek struct {
	view       seekView
	hold       *lichess.Hold
	cancel     context.CancelFunc
	inProgress map[string]bool
	gameID     string
	found      chan struct{} // closed when gameID is set: a grace waiting for it ends at once
	gen        int
}

// heldChallenge is a challenge kept alive by its stream, with its request's context.
type heldChallenge struct {
	hold   *lichess.Hold
	cancel context.CancelFunc
}

// challenges is the lobby: the set of challenges, the held seek and the held challenge streams. mu guards them
// all, and a generation number makes a stopped lobby's late goroutines harmless.
type challenges struct {
	srv *Server

	ctx    context.Context
	cancel context.CancelFunc

	mu      sync.Mutex
	closed  bool
	gen     int
	token   string
	set     map[string]*challengeEntry
	seek    *heldSeek
	seeking bool // a seek is being posted: a second one waits for it
	held    map[string]*heldChallenge

	wg sync.WaitGroup

	// for tests: a fake clock and wait, and shorter graces
	now     func() time.Time
	wait    func(ctx context.Context, d time.Duration) error
	grace   time.Duration
	holdCap time.Duration
}

func newChallenges(s *Server) *challenges {
	ctx, cancel := context.WithCancel(context.Background())
	return &challenges{
		srv: s, ctx: ctx, cancel: cancel, gen: 1,
		set: map[string]*challengeEntry{}, held: map[string]*heldChallenge{},
		now: time.Now, grace: seekGrace, holdCap: challengeCap,
	}
}

// close ends every held stream and waits for the lobby's goroutines (the app stopping).
func (c *challenges) close() {
	c.mu.Lock()
	c.closed = true
	c.mu.Unlock()
	c.stopAll()
	c.cancel()
	c.wg.Wait()
}

// stopAll ends every held seek and challenge stream and forgets the lobby: signing out, or another sign-in.
// Closing a stream cancels it on Lichess. Every window is told the lobby is empty.
func (c *challenges) stopAll() {
	c.mu.Lock()
	c.gen++
	seek := c.seek
	c.seek, c.seeking, c.token = nil, false, ""
	held := make([]*heldChallenge, 0, len(c.held))
	for _, h := range c.held {
		held = append(held, h)
	}
	clear(c.held)
	clear(c.set)
	c.mu.Unlock()
	if seek != nil {
		seek.hold.Close()
		seek.cancel()
	}
	for _, h := range held {
		h.hold.Close()
		h.cancel()
	}
	c.broadcast()
}

// resync replaces the lobby from Lichess's authoritative list (GET /api/challenge) on a new event stream
// connection, and tells every window. It returns the generation the connection's challenge events then belong to
// (0 when the lobby isn't following this sign-in). A failure is logged and leaves the set as it was: the event
// stream's own challenge events go on.
func (c *challenges) resync(ctx context.Context, client *lichess.Client, token string) int {
	c.mu.Lock()
	if c.closed || token == "" || token != c.srv.lichessToken() {
		c.mu.Unlock()
		return 0
	}
	c.token = token
	gen := c.gen
	c.mu.Unlock()
	in, out, err := client.Challenges(ctx)
	if err != nil {
		log.Printf("lichess challenges: %v", err) // never the token: the errors don't carry it
		return gen
	}
	c.mu.Lock()
	if gen != c.gen {
		c.mu.Unlock()
		return 0
	}
	c.setFrom(in, out)
	c.mu.Unlock()
	c.broadcast()
	return gen
}

// setFrom makes the set exactly Lichess's lists, keeping what the app knew of a challenge it still has (its since,
// its link, that we made it). mu is held.
func (c *challenges) setFrom(in, out []lichess.Challenge) {
	now := c.now().UnixMilli()
	next := make(map[string]*challengeEntry, len(in)+len(out))
	add := func(ch lichess.Challenge, direction string) {
		if ch.Direction == "" {
			ch.Direction = direction
		}
		e := &challengeEntry{ch: ch, board: canPlay(ch), since: now, open: ch.Open}
		if old := c.set[ch.ID]; old != nil {
			e.since, e.ours, e.open, e.link = old.since, old.ours, old.open || e.open, old.link
			if old.ours {
				e.board = true
			}
		}
		next[ch.ID] = e
	}
	for _, ch := range in {
		add(ch, "in")
	}
	for _, ch := range out {
		add(ch, "out")
	}
	c.set = next
}

// canPlay is whether the Board API can play a challenge: standard chess, blitz or slower (a challenge is a friend's
// game, which the Board API plays at blitz too).
func canPlay(ch lichess.Challenge) bool {
	if v := string(ch.Variant); v != "" && v != "standard" {
		return false
	}
	speed := ch.Speed
	if speed == "" {
		speed = lichess.Speed(ch.TimeControl.Limit, ch.TimeControl.Increment, ch.TimeControl.DaysPerTurn)
	}
	return speed != "bullet" && speed != "ultraBullet"
}

// added takes one challenge event (a new or changed challenge, in or out), if gen is still the lobby's.
func (c *challenges) added(gen int, ch lichess.Challenge, compat lichess.EventCompat) {
	c.mu.Lock()
	if c.closed || gen == 0 || gen != c.gen {
		c.mu.Unlock()
		return
	}
	// Lichess marks a variant's challenge board-compatible too (the Board API plays Chess960, Atomic…), but the app
	// plays standard chess only: such a challenge is accepted on lichess.org.
	e := &challengeEntry{ch: ch, board: compat.Board && canPlay(ch), since: c.now().UnixMilli(), open: ch.Open}
	if old := c.set[ch.ID]; old != nil {
		e.since, e.ours, e.open, e.link = old.since, old.ours, old.open || e.open, old.link
		if old.ours {
			e.board = true
		}
	}
	c.set[ch.ID] = e
	v := e.view()
	c.mu.Unlock()
	c.sendChallenge(v)
}

// gone takes a challenge out from the event stream (canceled, or declined with Lichess's reason), if gen is still
// the lobby's.
func (c *challenges) gone(gen int, id, why, reason, reasonKey string) {
	c.mu.Lock()
	if c.closed || gen == 0 || gen != c.gen {
		c.mu.Unlock()
		return
	}
	c.mu.Unlock()
	c.remove(id, why, reason, reasonKey)
}

// started takes a game that began: a challenge with its id is over (accepted), and a held seek got it when the game
// wasn't in progress as the seek began.
func (c *challenges) started(gen int, id string) {
	c.mu.Lock()
	if c.closed || gen == 0 || gen != c.gen {
		c.mu.Unlock()
		return
	}
	_, inSet := c.set[id]
	if inSet {
		delete(c.set, id)
	}
	held := c.held[id]
	if held != nil {
		delete(c.held, id)
	}
	if hs := c.seek; hs != nil && !hs.inProgress[id] && hs.gameID == "" {
		hs.gameID = id
		close(hs.found)
	}
	c.mu.Unlock()
	if held != nil {
		held.hold.Close()
		held.cancel()
	}
	if inSet {
		c.send(map[string]any{"t": "challenge.gone", "id": id, "why": "accepted"})
	}
}

// remove takes id out of the lobby (if it is there), ends its held stream, and tells every window why.
func (c *challenges) remove(id, why, reason, reasonKey string) {
	c.mu.Lock()
	if _, ok := c.set[id]; !ok {
		c.mu.Unlock()
		return
	}
	delete(c.set, id)
	held := c.held[id]
	delete(c.held, id)
	c.mu.Unlock()
	if held != nil {
		held.hold.Close()
		held.cancel()
	}
	m := map[string]any{"t": "challenge.gone", "id": id, "why": why}
	if reason != "" {
		m["reason"] = reason
	}
	if reasonKey != "" {
		m["reasonKey"] = reasonKey
	}
	c.send(m)
}

// addMade puts a challenge we made into the lobby and returns its view. A held one gets its stream kept and its
// waiter started; a correspondence one is just there. mu is held inside.
func (c *challenges) addMade(ch lichess.Challenge, link string, hc *heldChallenge, gen int) (challengeView, bool) {
	c.mu.Lock()
	if c.closed || (hc != nil && c.gen != gen) {
		c.mu.Unlock()
		return challengeView{}, false
	}
	if ch.Direction == "" {
		ch.Direction = "out"
	}
	e := &challengeEntry{ch: ch, board: true, since: c.now().UnixMilli(), ours: true, open: ch.Open, link: link}
	if old := c.set[ch.ID]; old != nil {
		e.since = old.since
	}
	c.set[ch.ID] = e
	if hc != nil {
		c.held[ch.ID] = hc
		c.wg.Add(1) // under mu, before close can wait
	}
	v := e.view()
	c.mu.Unlock()
	if hc != nil {
		go func() {
			defer c.wg.Done()
			c.waitChallenge(gen, ch.ID, hc)
		}()
	}
	return v, true
}

// waitChallenge follows a held challenge's answer: its done line says how it ended, and the set says whether the
// event stream got there first.
func (c *challenges) waitChallenge(gen int, id string, hc *heldChallenge) {
	defer hc.cancel()
	defer hc.hold.Close() // the answer is over (or given up on): let it go
	expiring := time.AfterFunc(c.holdCap, func() { c.expire(gen, id, hc) })
	defer expiring.Stop()
	done, _ := hc.hold.Wait()
	if done == "declined" { // the challengeDeclined event carries the reason: give it a moment
		c.mu.Lock()
		inSet := c.set[id] != nil
		c.mu.Unlock()
		if inSet && c.sleep(c.grace) != nil {
			return
		}
	}
	c.mu.Lock()
	if c.closed || c.gen != gen || c.set[id] == nil {
		c.mu.Unlock()
		return
	}
	delete(c.set, id)
	delete(c.held, id)
	c.mu.Unlock()
	why := "expired"
	switch done {
	case "accepted":
		why = "accepted"
	case "declined":
		why = "declined"
	case "canceled":
		why = "canceled"
	}
	c.send(map[string]any{"t": "challenge.gone", "id": id, "why": why})
}

// expire cancels a held challenge that went unanswered for holdCap, on Lichess and here, and tells every window it
// expired.
func (c *challenges) expire(gen int, id string, hc *heldChallenge) {
	c.mu.Lock()
	if c.closed || c.gen != gen || c.held[id] != hc {
		c.mu.Unlock()
		return
	}
	delete(c.set, id)
	delete(c.held, id)
	c.mu.Unlock()
	if token := c.srv.lichessToken(); token != "" {
		ctx, cancel := context.WithTimeout(c.ctx, 5*time.Second)
		if err := c.srv.lichessClient(token).CancelChallenge(ctx, id); err != nil {
			log.Printf("lichess challenge %s: cancelling: %v", id, err)
		}
		cancel()
	}
	hc.hold.Close()
	hc.cancel()
	c.send(map[string]any{"t": "challenge.gone", "id": id, "why": "expired"})
}

// waitSeek follows a held seek's stream: when it ends, the seek is over (Lichess closes it as a game takes it, or
// as it expires).
func (c *challenges) waitSeek(gen int, hs *heldSeek) {
	_, err := hs.hold.Wait()
	defer hs.cancel()
	defer hs.hold.Close() // the stream is over: let it go
	c.mu.Lock()
	current, gameID := c.seek == hs && c.gen == gen, hs.gameID
	c.mu.Unlock()
	if !current {
		return
	}
	// The stream closes as the game starts: its gameStart may come a moment later (the grace ends when it does).
	if gameID == "" && err == nil {
		if c.sleepUntil(c.grace, hs.found) == nil {
			c.mu.Lock()
			current, gameID = c.seek == hs && c.gen == gen, hs.gameID
			c.mu.Unlock()
		}
	}
	c.mu.Lock()
	if c.seek != hs || c.gen != gen {
		c.mu.Unlock()
		return
	}
	c.seek = nil
	c.mu.Unlock()
	m := map[string]any{"t": "seek", "seek": nil}
	switch {
	case gameID != "":
		m["ended"], m["gameId"] = "accepted", gameID
	case err != nil:
		m["ended"], m["error"] = "failed", c.srv.say(errLichessFailed.With("why", err))
	default:
		m["ended"] = "expired"
	}
	c.send(m)
}

// cancelSeek ends the held seek, if there is one: its stream closed (Lichess cancels it) and every window told.
func (c *challenges) cancelSeek() {
	c.mu.Lock()
	hs := c.seek
	c.seek = nil
	c.mu.Unlock()
	if hs == nil {
		return
	}
	hs.hold.Close()
	hs.cancel()
	c.send(map[string]any{"t": "seek", "seek": nil, "ended": "canceled"})
}

// state is the lobby now.
func (c *challenges) state() lobbyState {
	c.mu.Lock()
	defer c.mu.Unlock()
	views := make([]challengeView, 0, len(c.set))
	for _, e := range c.set {
		views = append(views, e.view())
	}
	sort.Slice(views, func(i, j int) bool {
		if views[i].Since != views[j].Since {
			return views[i].Since < views[j].Since
		}
		return views[i].ID < views[j].ID
	})
	var seek *seekView
	if c.seek != nil {
		v := c.seek.view
		seek = &v
	}
	return lobbyState{Challenges: views, Seek: seek}
}

// message is the lobby as the WebSocket sends it.
func (c *challenges) message() map[string]any {
	st := c.state()
	return map[string]any{"t": "challenges", "challenges": st.Challenges, "seek": st.Seek}
}

// broadcast tells every window the whole lobby.
func (c *challenges) broadcast() { c.srv.hub.broadcastJSON(c.message()) }

// sendChallenge tells every window of one challenge.
func (c *challenges) sendChallenge(v challengeView) {
	c.srv.hub.broadcastJSON(map[string]any{"t": "challenge", "challenge": v})
}

// send tells every window one lobby message.
func (c *challenges) send(m map[string]any) { c.srv.hub.broadcastJSON(m) }

// sleepUntil is sleep cut short when done closes; it fails only when the lobby's context ends.
func (c *challenges) sleepUntil(d time.Duration, done <-chan struct{}) error {
	ctx, cancel := context.WithCancel(c.ctx)
	defer cancel()
	go func() {
		select {
		case <-done:
			cancel()
		case <-ctx.Done():
		}
	}()
	if c.wait != nil {
		_ = c.wait(ctx, d)
	} else {
		t := time.NewTimer(d)
		defer t.Stop()
		select {
		case <-ctx.Done():
		case <-t.C:
		}
	}
	return c.ctx.Err()
}

// sleep waits d (the test's wait, when set), giving up when the lobby's context ends.
func (c *challenges) sleep(d time.Duration) error {
	if c.wait != nil {
		return c.wait(c.ctx, d)
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-c.ctx.Done():
		return c.ctx.Err()
	case <-t.C:
		return nil
	}
}

// view is e as the browser sees it.
func (e *challengeEntry) view() challengeView {
	ch := e.ch
	v := challengeView{
		ID: ch.ID, URL: ch.URL, Direction: ch.Direction, Challenger: userView(ch.Challenger),
		Rated: ch.Rated, Speed: ch.Speed, Variant: string(ch.Variant),
		TimeControl: challengeTime{Type: ch.TimeControl.Type, Limit: ch.TimeControl.Limit, Increment: ch.TimeControl.Increment, DaysPerTurn: ch.TimeControl.DaysPerTurn},
		Color:       ch.Color, FinalColor: ch.FinalColor, Board: e.board, Open: e.open, Link: e.link, RematchOf: ch.RematchOf, Since: e.since,
	}
	if ch.DestUser != nil {
		u := userView(*ch.DestUser)
		v.DestUser = &u
	}
	if v.URL == "" {
		v.URL = "https://lichess.org/" + ch.ID
	}
	if v.Direction == "" {
		v.Direction = "in"
	}
	if v.Speed == "" {
		v.Speed = lichess.Speed(ch.TimeControl.Limit, ch.TimeControl.Increment, ch.TimeControl.DaysPerTurn)
	}
	if v.Open && v.Link == "" {
		v.Link = openLink(v.URL, first(ch.FinalColor, ch.Color))
	}
	return v
}

// openLink is an open challenge's link to the colour other than ours.
func openLink(url, ours string) string {
	other := ""
	switch ours {
	case "white":
		other = "black"
	case "black":
		other = "white"
	}
	if other == "" {
		return url
	}
	return url + "?color=" + other
}

// userView is a Lichess challenge user as the browser sees them.
func userView(u lichess.ChallengeUser) challengeUser {
	return challengeUser{Name: u.Name, Title: u.Title, Rating: u.Rating, Provisional: u.Provisional, Online: u.Online}
}
