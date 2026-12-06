package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"ericscastle/internal/lichess"
)

// The challenge lobby (M6 Step 5a) against fakeLive: the seek, challenges both ways, open challenges, the resync
// and the sign-out.

// fakeLobbyAction is one lobby request the fake took: its method, path, query and form.
type fakeLobbyAction struct {
	method, path, query string
	form                url.Values
}

// seek is the fake's POST /api/board/seek: a real-time seek's stream held open (the form kept; the test pushes its
// lines), or a correspondence seek's id at once.
func (f *fakeLive) seek(w http.ResponseWriter, r *http.Request) {
	r.ParseForm()
	f.mu.Lock()
	f.auth = append(f.auth, r.Header.Get("Authorization"))
	f.paths = append(f.paths, r.URL.Path)
	f.seekForms = append(f.seekForms, r.PostForm)
	var answer fakeAnswer
	if len(f.seekAnswers) > 0 {
		answer, f.seekAnswers = f.seekAnswers[0], f.seekAnswers[1:]
	}
	if f.seekLines == nil {
		f.seekLines = make(chan string, 100)
	}
	lines := f.seekLines
	f.mu.Unlock()
	if answer.code != 0 {
		w.WriteHeader(answer.code)
		w.Write([]byte(answer.body))
		return
	}
	if r.PostForm.Get("days") != "" {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"id":"seek1234"}`))
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.WriteHeader(http.StatusOK)
	w.(http.Flusher).Flush()
	defer func() {
		f.mu.Lock()
		f.heldCloses++
		f.mu.Unlock()
	}()
	for {
		select {
		case line := <-lines:
			if line == "__close__" {
				return
			}
			w.Write([]byte(line + "\n"))
			w.(http.Flusher).Flush()
		case <-r.Context().Done():
			return
		}
	}
}

// lobby is the fake's /api/challenge…: the lists, a challenge to a player (held with keepAliveStream), the AI,
// open challenges, and the accept/decline/cancel actions.
func (f *fakeLive) lobby(w http.ResponseWriter, r *http.Request) {
	r.ParseForm()
	f.mu.Lock()
	f.auth = append(f.auth, r.Header.Get("Authorization"))
	f.paths = append(f.paths, r.URL.Path)
	f.lobbyActions = append(f.lobbyActions, fakeLobbyAction{method: r.Method, path: r.URL.Path, query: r.URL.RawQuery, form: r.PostForm})
	in, out := slices.Clone(f.challengesIn), slices.Clone(f.challengesOut)
	f.mu.Unlock()
	path := r.URL.Path

	if path == "/api/challenge" && r.Method == http.MethodGet {
		f.mu.Lock()
		var code int
		if len(f.challengesCodes) > 0 {
			code, f.challengesCodes = f.challengesCodes[0], f.challengesCodes[1:]
		}
		f.mu.Unlock()
		if code != 0 {
			w.WriteHeader(code)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"in": in, "out": out})
		return
	}
	if path == "/api/challenge/open" {
		f.mu.Lock()
		var open fakeAnswer
		if len(f.openAns) > 0 {
			open, f.openAns = f.openAns[0], f.openAns[1:]
		}
		f.mu.Unlock()
		if open.code >= 300 {
			w.WriteHeader(open.code)
			w.Write([]byte(open.body))
			return
		}
		body := open.body
		if body == "" {
			body = openJSON("open1234", "black")
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(body))
		return
	}
	if path == "/api/challenge/ai" {
		w.WriteHeader(http.StatusCreated)
		w.Write([]byte(`{"id":"ai123456","speed":"rapid"}`))
		return
	}
	parts := strings.Split(strings.TrimPrefix(path, "/api/challenge/"), "/")
	if len(parts) == 1 && parts[0] != "" {
		f.challengeTo(w, r, parts[0])
		return
	}
	if len(parts) == 2 {
		f.mu.Lock()
		var answer fakeAnswer
		if len(f.lobbyAnswers) > 0 {
			answer, f.lobbyAnswers = f.lobbyAnswers[0], f.lobbyAnswers[1:]
		}
		f.mu.Unlock()
		if answer.code == 0 {
			answer = fakeAnswer{code: http.StatusOK, body: `{"ok":true}`}
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(answer.code)
		w.Write([]byte(answer.body))
		return
	}
	w.WriteHeader(http.StatusNotFound)
}

// challengeTo holds a real-time challenge's answer open (its first line the challenge, then the test's lines), or
// answers a correspondence one at once.
func (f *fakeLive) challengeTo(w http.ResponseWriter, r *http.Request, name string) {
	f.mu.Lock()
	id := fmt.Sprintf("chal%04d", len(f.madeChallenges)+1)
	f.madeChallenges = append(f.madeChallenges, id)
	if f.challengeLines == nil {
		f.challengeLines = map[string]chan string{}
	}
	lines := f.challengeLines[id]
	if lines == nil {
		lines = make(chan string, 100)
		f.challengeLines[id] = lines
	}
	f.mu.Unlock()
	b, _ := json.Marshal(challengeJSON(id, name, r.PostForm))
	if r.PostForm.Get("keepAliveStream") != "true" {
		w.Header().Set("Content-Type", "application/json")
		w.Write(b)
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.WriteHeader(http.StatusOK)
	w.Write(append(b, '\n'))
	w.(http.Flusher).Flush()
	defer func() {
		f.mu.Lock()
		f.heldCloses++
		f.mu.Unlock()
	}()
	for {
		select {
		case line := <-lines:
			if line == "__close__" {
				return
			}
			w.Write([]byte(line + "\n"))
			w.(http.Flusher).Flush()
		case <-r.Context().Done():
			return
		}
	}
}

// challengeJSON is a ChallengeJson as Lichess writes it for a challenge we made: its variant an object, the
// time control from the form.
func challengeJSON(id, name string, form url.Values) map[string]any {
	limit, _ := strconv.Atoi(form.Get("clock.limit"))
	inc, _ := strconv.Atoi(form.Get("clock.increment"))
	days, _ := strconv.Atoi(form.Get("days"))
	tc := map[string]any{"type": "clock", "limit": limit, "increment": inc, "show": fmt.Sprintf("%d+%d", limit/60, inc)}
	if days > 0 {
		tc = map[string]any{"type": "correspondence", "daysPerTurn": days}
	}
	color := form.Get("color")
	if color == "" {
		color = "random"
	}
	return map[string]any{
		"id": id, "url": "https://lichess.org/" + id, "status": "created",
		"challenger": map[string]any{"id": "z_sl", "name": "Z_sl", "title": "FM", "rating": 1900},
		"destUser":   map[string]any{"id": strings.ToLower(name), "name": name, "rating": 1800},
		"variant":    map[string]any{"key": "standard", "name": "Standard", "short": "Std"},
		"rated":      form.Get("rated") == "true", "speed": lichess.Speed(limit, inc, days),
		"timeControl": tc, "color": color, "finalColor": "white", "direction": "out",
	}
}

// openJSON is a ChallengeOpenJson: an open challenge with finalColor as the challenger's colour.
func openJSON(id, finalColor string) string {
	url := "https://lichess.org/game/" + id
	return fmt.Sprintf(`{"id":%q,"url":%q,"status":"created","challenger":null,"destUser":null,`+
		`"variant":{"key":"standard","name":"Standard","short":"Std"},"rated":false,"speed":"rapid",`+
		`"timeControl":{"type":"clock","limit":600,"increment":0,"show":"10+0"},"color":"random","finalColor":%q,`+
		`"open":{},"urlWhite":%q,"urlBlack":%q}`, id, url, finalColor, url+"?color=white", url+"?color=black")
}

// challengeWire is a Challenge as Lichess's event stream writes it.
func challengeWire(ch lichess.Challenge) map[string]any {
	m := map[string]any{
		"id": ch.ID, "url": ch.URL, "status": ch.Status, "direction": ch.Direction,
		"variant": map[string]any{"key": string(ch.Variant), "name": "Standard", "short": "Std"},
		"rated":   ch.Rated, "speed": ch.Speed, "color": ch.Color, "finalColor": ch.FinalColor,
		"timeControl": map[string]any{"type": ch.TimeControl.Type, "limit": ch.TimeControl.Limit,
			"increment": ch.TimeControl.Increment, "daysPerTurn": ch.TimeControl.DaysPerTurn},
	}
	if ch.Challenger.Name != "" {
		m["challenger"] = map[string]any{"id": ch.Challenger.ID, "name": ch.Challenger.Name, "rating": ch.Challenger.Rating}
	}
	if ch.DestUser != nil {
		m["destUser"] = map[string]any{"id": ch.DestUser.ID, "name": ch.DestUser.Name, "rating": ch.DestUser.Rating}
	}
	if ch.Open {
		m["open"] = map[string]any{}
	}
	if ch.DeclineReason != "" {
		m["declineReason"] = ch.DeclineReason
	}
	if ch.DeclineReasonKey != "" {
		m["declineReasonKey"] = ch.DeclineReasonKey
	}
	return m
}

// challengeEvent is one challenge line of the event stream.
func challengeEvent(t *testing.T, typ string, ch lichess.Challenge, compat lichess.EventCompat) string {
	t.Helper()
	m := map[string]any{"type": typ, "challenge": challengeWire(ch)}
	if typ == "challenge" {
		m["compat"] = compat
	}
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// incoming is a challenge from another player: rapid, standard, White for us.
func incoming(id string) lichess.Challenge {
	return lichess.Challenge{
		ID: id, URL: "https://lichess.org/" + id, Status: "created", Direction: "in",
		Challenger: lichess.ChallengeUser{ID: "rival", Name: "Rival", Rating: 1800},
		DestUser:   &lichess.ChallengeUser{ID: "z_sl", Name: "Z_sl", Rating: 1900},
		Variant:    "standard", Speed: "rapid", TimeControl: lichess.ChallengeTime{Type: "clock", Limit: 600},
	}
}

func (f *fakeLive) pushSeek(t *testing.T, line string) {
	t.Helper()
	f.mu.Lock()
	if f.seekLines == nil {
		f.seekLines = make(chan string, 100)
	}
	lines := f.seekLines
	f.mu.Unlock()
	select {
	case lines <- line:
	case <-time.After(5 * time.Second):
		t.Fatal("the fake seek took no line")
	}
}

func (f *fakeLive) pushChallengeStream(t *testing.T, id, line string) {
	t.Helper()
	f.mu.Lock()
	if f.challengeLines == nil {
		f.challengeLines = map[string]chan string{}
	}
	lines := f.challengeLines[id]
	if lines == nil {
		lines = make(chan string, 100)
		f.challengeLines[id] = lines
	}
	f.mu.Unlock()
	select {
	case lines <- line:
	case <-time.After(5 * time.Second):
		t.Fatal("the fake challenge stream took no line")
	}
}

func (f *fakeLive) lastChallenge(t *testing.T) string {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.madeChallenges) == 0 {
		t.Fatal("no challenge was made")
	}
	return f.madeChallenges[len(f.madeChallenges)-1]
}

func (f *fakeLive) lobbyTook() []fakeLobbyAction {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.lobbyActions)
}

func (f *fakeLive) heldClosed() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.heldCloses
}

// lobbySignedIn is a server signed in to a fake Lichess whose stream is connected, its waits immediate.
func lobbySignedIn(t *testing.T) (*Server, *fakeLive) {
	t.Helper()
	f := &fakeLive{events: make(chan string)}
	s, _ := signedIn(t, f)
	s.challenges.wait = func(ctx context.Context, d time.Duration) error { return nil }
	until(t, "the event stream", func() bool { return s.live.view().Stream == "connected" })
	return s, f
}

// A real-time seek is held, its form Lichess's, and the game that starts during it ends it as accepted.
func TestSeekHeldAccepted(t *testing.T) {
	s, f := lobbySignedIn(t)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	read(t, c, "challenges")

	w := do(s, "POST", "/api/lichess/seek", `{"limit":600,"increment":0,"rated":true}`, jsonHdr)
	if w.Code != http.StatusAccepted {
		t.Fatalf("seek: %d %s", w.Code, w.Body)
	}
	var got struct{ Seek *seekView }
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || got.Seek == nil || got.Seek.Speed != "rapid" || got.Seek.Limit != 600 {
		t.Fatalf("seek answer: %s %v", w.Body, err)
	}
	if m := read(t, c, "seek"); m.Seek == nil || m.Seek.Speed != "rapid" {
		t.Errorf("seek message = %+v", m)
	}
	f.mu.Lock()
	form := f.seekForms[0]
	f.mu.Unlock()
	want := url.Values{"rated": {"true"}, "time": {"10"}, "increment": {"0"}}
	if form.Encode() != want.Encode() {
		t.Errorf("seek form = %v, want %v", form, want)
	}
	f.send(t, gameLine(t, "gameStart", eventGame("seekGame1")))
	until(t, "the seek's game", func() bool { return s.boards.playing("seekGame1") })
	f.pushSeek(t, "__close__")
	if m := read(t, c, "seek"); m.Seek != nil || m.Ended != "accepted" || m.GameID != "seekGame1" {
		t.Errorf("seek end = %+v", m)
	}
}

// A seek whose stream closes before its gameStart arrives ends as soon as the game does, not after the whole grace
// (here a grace that never ends by itself).
func TestSeekClosedBeforeGameStart(t *testing.T) {
	s, f := lobbySignedIn(t)
	s.challenges.wait = func(ctx context.Context, d time.Duration) error { <-ctx.Done(); return ctx.Err() }
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	read(t, c, "challenges")
	if w := do(s, "POST", "/api/lichess/seek", `{"limit":600}`, jsonHdr); w.Code != http.StatusAccepted {
		t.Fatalf("seek: %d %s", w.Code, w.Body)
	}
	read(t, c, "seek")
	f.pushSeek(t, "__close__")
	time.Sleep(50 * time.Millisecond) // the stream's end read first
	f.send(t, gameLine(t, "gameStart", eventGame("seekGame2")))
	if m := read(t, c, "seek"); m.Seek != nil || m.Ended != "accepted" || m.GameID != "seekGame2" {
		t.Errorf("seek end = %+v", m)
	}
}

// A seek whose stream closes with no game expired.
func TestSeekExpired(t *testing.T) {
	s, f := lobbySignedIn(t)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	read(t, c, "challenges")
	if w := do(s, "POST", "/api/lichess/seek", `{"limit":600}`, jsonHdr); w.Code != http.StatusAccepted {
		t.Fatalf("seek: %d %s", w.Code, w.Body)
	}
	read(t, c, "seek")
	f.pushSeek(t, "__close__")
	if m := read(t, c, "seek"); m.Seek != nil || m.Ended != "expired" {
		t.Errorf("seek end = %+v", m)
	}
}

// DELETE cancels the held seek: every window hears it, and the fake's connection closes.
func TestSeekCancel(t *testing.T) {
	s, f := lobbySignedIn(t)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	read(t, c, "challenges")
	if w := do(s, "POST", "/api/lichess/seek", `{"limit":600}`, jsonHdr); w.Code != http.StatusAccepted {
		t.Fatalf("seek: %d %s", w.Code, w.Body)
	}
	read(t, c, "seek")
	if w := do(s, "DELETE", "/api/lichess/seek", "", nil); w.Code != http.StatusNoContent {
		t.Fatalf("cancel: %d %s", w.Code, w.Body)
	}
	if m := read(t, c, "seek"); m.Seek != nil || m.Ended != "canceled" {
		t.Errorf("seek end = %+v", m)
	}
	until(t, "the seek's connection closed", func() bool { return f.heldClosed() > 0 })
	// nothing held: still 204
	if w := do(s, "DELETE", "/api/lichess/seek", "", nil); w.Code != http.StatusNoContent {
		t.Errorf("a second cancel: %d", w.Code)
	}
}

// A second seek while one is held is a 409.
func TestSeekSecond409(t *testing.T) {
	s, _ := lobbySignedIn(t)
	if w := do(s, "POST", "/api/lichess/seek", `{"limit":600}`, jsonHdr); w.Code != http.StatusAccepted {
		t.Fatalf("seek: %d %s", w.Code, w.Body)
	}
	w := do(s, "POST", "/api/lichess/seek", `{"limit":600}`, jsonHdr)
	if w.Code != http.StatusConflict || !strings.Contains(errorOf(t, w.Body), "A seek is already open") {
		t.Errorf("a second seek: %d %s", w.Code, w.Body)
	}
}

// A correspondence seek is answered at once with the id Lichess posted.
func TestSeekCorrespondence(t *testing.T) {
	s, f := lobbySignedIn(t)
	w := do(s, "POST", "/api/lichess/seek", `{"limit":0,"days":3,"rated":false}`, jsonHdr)
	if w.Code != http.StatusCreated {
		t.Fatalf("seek: %d %s", w.Code, w.Body)
	}
	var got struct {
		Seek   *seekView
		Posted string
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || got.Seek != nil || got.Posted != "seek1234" {
		t.Errorf("answer = %s %v", w.Body, err)
	}
	f.mu.Lock()
	form := f.seekForms[0]
	f.mu.Unlock()
	if form.Get("days") != "3" || form.Get("rated") != "false" {
		t.Errorf("form = %v", form)
	}
}

// The routes refuse a time control Lichess (or the Board API) can't take, a bad level, a bad name, before asking
// Lichess anything.
func TestLobbyRouteRefusals(t *testing.T) {
	s, f := lobbySignedIn(t)
	before := len(f.lobbyTook())
	for _, c := range []struct{ url, body, want string }{
		{"/api/lichess/seek", `{"limit":300,"increment":0}`, "The lobby takes rapid games and slower: 5+0 is blitz."},
		{"/api/lichess/seek", `{"limit":600,"increment":200}`, "That isn't a clock Lichess has"},
		{"/api/lichess/seek", `{"limit":0,"days":4}`, "Days per turn must be"},
		{"/api/lichess/seek", `{"limit":600,"ratingRange":"1800-1500"}`, "The rating range is two ratings"},
		{"/api/lichess/seek", `{"limit":600,"color":"green"}`, "The colour must be"},
		{"/api/lichess/challenge", `{"username":"Rival","limit":120,"increment":1}`, "Challenges take blitz games and slower: 2+1 is bullet."},
		{"/api/lichess/challenge", `{"username":"a","limit":600}`, "That isn't a Lichess name"},
		{"/api/lichess/challenge/ai", `{"level":9,"limit":600}`, "The AI's level must be 1 to 8."},
	} {
		w := do(s, "POST", c.url, c.body, jsonHdr)
		if w.Code != http.StatusBadRequest || !strings.Contains(errorOf(t, w.Body), c.want) {
			t.Errorf("%s %s: %d %s, want 400 %q", c.url, c.body, w.Code, w.Body, c.want)
		}
	}
	if after := len(f.lobbyTook()); after != before {
		t.Errorf("refused bodies asked Lichess %d times", after-before)
	}
}

// A real-time challenge is held, and its done line ends it.
func TestChallengeHeldAccepted(t *testing.T) {
	s, f := lobbySignedIn(t)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	read(t, c, "challenges")
	w := do(s, "POST", "/api/lichess/challenge", `{"username":"Rival","limit":600,"increment":0}`, jsonHdr)
	if w.Code != http.StatusCreated {
		t.Fatalf("challenge: %d %s", w.Code, w.Body)
	}
	var got struct{ Challenge *challengeView }
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || got.Challenge == nil || got.Challenge.Direction != "out" ||
		!got.Challenge.Board || got.Challenge.DestUser == nil || got.Challenge.DestUser.Name != "Rival" {
		t.Fatalf("answer = %s %v", w.Body, err)
	}
	id := f.lastChallenge(t)
	read(t, c, "challenge")
	f.pushChallengeStream(t, id, `{"done":"accepted"}`)
	if m := read(t, c, "challenge.gone"); m.ID != id || m.Why != "accepted" {
		t.Errorf("gone = %+v", m)
	}
	// the form kept the challenge alive
	f.mu.Lock()
	var made *fakeLobbyAction
	for i := range f.lobbyActions {
		if strings.HasPrefix(f.lobbyActions[i].path, "/api/challenge/") && f.lobbyActions[i].method == http.MethodPost {
			made = &f.lobbyActions[i]
		}
	}
	f.mu.Unlock()
	if made == nil || made.form.Get("keepAliveStream") != "true" || made.form.Get("clock.limit") != "600" {
		t.Errorf("form = %+v", made)
	}
}

// A declined challenge is told with the event's reason.
func TestChallengeDeclinedReason(t *testing.T) {
	s, f := lobbySignedIn(t)
	s.challenges.grace = 2 * time.Second // the real timer: the event comes during the grace
	s.challenges.wait = nil
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	read(t, c, "challenges")
	if w := do(s, "POST", "/api/lichess/challenge", `{"username":"Rival","limit":600}`, jsonHdr); w.Code != http.StatusCreated {
		t.Fatalf("challenge: %d %s", w.Code, w.Body)
	}
	id := f.lastChallenge(t)
	read(t, c, "challenge")
	f.pushChallengeStream(t, id, `{"done":"declined"}`)
	declined := incoming(id)
	declined.Direction = "out"
	declined.DeclineReason, declined.DeclineReasonKey = "I'm not accepting challenges at the moment.", "generic"
	f.send(t, challengeEvent(t, "challengeDeclined", declined, lichess.EventCompat{}))
	if m := read(t, c, "challenge.gone"); m.ID != id || m.Why != "declined" || m.Reason != "I'm not accepting challenges at the moment." || m.ReasonKey != "generic" {
		t.Errorf("gone = %+v", m)
	}
}

// Cancelling an outgoing challenge ends its held stream and tells every window.
func TestChallengeCancelRoute(t *testing.T) {
	s, f := lobbySignedIn(t)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	read(t, c, "challenges")
	if w := do(s, "POST", "/api/lichess/challenge", `{"username":"Rival","limit":600}`, jsonHdr); w.Code != http.StatusCreated {
		t.Fatalf("challenge: %d %s", w.Code, w.Body)
	}
	id := f.lastChallenge(t)
	read(t, c, "challenge")
	if w := do(s, "POST", "/api/lichess/challenges/"+id+"/cancel", "", jsonHdr); w.Code != http.StatusNoContent {
		t.Fatalf("cancel: %d %s", w.Code, w.Body)
	}
	if m := read(t, c, "challenge.gone"); m.ID != id || m.Why != "canceled" {
		t.Errorf("gone = %+v", m)
	}
	acts := f.lobbyTook()
	if last := acts[len(acts)-1]; last.path != "/api/challenge/"+id+"/cancel" {
		t.Errorf("asked %s", last.path)
	}
}

// An incoming challenge is broadcast, and declining it sends the reason and tells every window.
func TestIncomingChallengeDecline(t *testing.T) {
	s, f := lobbySignedIn(t)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	read(t, c, "challenges")
	ch := incoming("incoming1")
	f.send(t, challengeEvent(t, "challenge", ch, lichess.EventCompat{Board: true}))
	m := read(t, c, "challenge")
	if m.Challenge == nil || m.Challenge.ID != "incoming1" || m.Challenge.Direction != "in" || !m.Challenge.Board {
		t.Fatalf("challenge = %+v", m.Challenge)
	}
	if w := do(s, "POST", "/api/lichess/challenges/incoming1/decline", `{"reason":"later"}`, jsonHdr); w.Code != http.StatusNoContent {
		t.Fatalf("decline: %d %s", w.Code, w.Body)
	}
	if m := read(t, c, "challenge.gone"); m.ID != "incoming1" || m.Why != "declined" {
		t.Errorf("gone = %+v", m)
	}
	acts := f.lobbyTook()
	if last := acts[len(acts)-1]; last.path != "/api/challenge/incoming1/decline" || last.form.Get("reason") != "later" {
		t.Errorf("decline asked %s %v", last.path, last.form)
	}
}

// A challenge the Board API can't play is refused for accepting here, with where to accept it.
func TestAcceptNotBoard(t *testing.T) {
	s, f := lobbySignedIn(t)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	read(t, c, "challenges")
	ch := incoming("bulletIn")
	ch.Speed = "bullet"
	f.send(t, challengeEvent(t, "challenge", ch, lichess.EventCompat{Board: false}))
	read(t, c, "challenge")
	before := len(f.lobbyTook())
	w := do(s, "POST", "/api/lichess/challenges/bulletIn/accept", "", jsonHdr)
	if w.Code != http.StatusConflict || !strings.Contains(errorOf(t, w.Body), "accept it on lichess.org") {
		t.Errorf("accept: %d %s", w.Code, w.Body)
	}
	if after := len(f.lobbyTook()); after != before {
		t.Errorf("a refused accept asked Lichess %d times", after-before)
	}
}

// A variant's challenge is one to accept on lichess.org, though Lichess marks it board-compatible.
func TestAcceptVariant(t *testing.T) {
	s, f := lobbySignedIn(t)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	read(t, c, "challenges")
	ch := incoming("ch960In")
	ch.Variant = "chess960"
	f.send(t, challengeEvent(t, "challenge", ch, lichess.EventCompat{Board: true}))
	if m := read(t, c, "challenge"); m.Challenge == nil || m.Challenge.Board || m.Challenge.Variant != "chess960" {
		t.Fatalf("challenge = %+v", m.Challenge)
	}
	before := len(f.lobbyTook())
	w := do(s, "POST", "/api/lichess/challenges/ch960In/accept", "", jsonHdr)
	if w.Code != http.StatusConflict || !strings.Contains(errorOf(t, w.Body), "accept it on lichess.org") {
		t.Errorf("accept: %d %s", w.Code, w.Body)
	}
	if after := len(f.lobbyTook()); after != before {
		t.Errorf("a refused accept asked Lichess %d times", after-before)
	}
}

// A new event stream connection resynchronises the lobby from GET /api/challenge.
func TestLobbyResync(t *testing.T) {
	s, f := lobbySignedIn(t)
	c, _ := dialWS(t, s)
	read(t, c, "hello")
	read(t, c, "fairplay")
	read(t, c, "challenges")
	f.mu.Lock()
	f.challengesIn = []lichess.Challenge{incoming("in1")}
	f.challengesOut = []lichess.Challenge{{ID: "out1", Direction: "out", Speed: "blitz", Variant: "standard"}}
	f.mu.Unlock()
	f.send(t, "__close__") // the stream reconnects and resyncs
	deadline := time.Now().Add(10 * time.Second)
	for {
		st := s.challenges.state()
		if len(st.Challenges) == 2 {
			if st.Challenges[0].ID != "in1" || st.Challenges[1].ID != "out1" {
				t.Errorf("set = %+v", st.Challenges)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the lobby wasn't resynced: %+v", st.Challenges)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// Signing out empties the lobby and closes the held streams.
func TestLobbySignOut(t *testing.T) {
	s, f := lobbySignedIn(t)
	if w := do(s, "POST", "/api/lichess/challenge", `{"username":"Rival","limit":600}`, jsonHdr); w.Code != http.StatusCreated {
		t.Fatalf("challenge: %d %s", w.Code, w.Body)
	}
	if len(s.challenges.state().Challenges) != 1 {
		t.Fatalf("the challenge isn't in the lobby: %+v", s.challenges.state())
	}
	if w := do(s, "DELETE", "/api/lichess/account", "", nil); w.Code != http.StatusNoContent {
		t.Fatalf("sign out: %d %s", w.Code, w.Body)
	}
	if st := s.challenges.state(); len(st.Challenges) != 0 || st.Seek != nil {
		t.Errorf("after signing out: %+v", st)
	}
	until(t, "the challenge's connection closed", func() bool { return f.heldClosed() > 0 })
}

// A token Lichess refuses marks the sign-in invalid, as the board's actions do.
func TestLobby401MarksInvalid(t *testing.T) {
	s, f := lobbySignedIn(t)
	f.mu.Lock()
	f.seekAnswers = []fakeAnswer{{code: http.StatusUnauthorized}}
	f.mu.Unlock()
	w := do(s, "POST", "/api/lichess/seek", `{"limit":600}`, jsonHdr)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("seek: %d %s", w.Code, w.Body)
	}
	until(t, "the sign-in invalid", func() bool { a, ok, _ := s.store.Auth(); return ok && a.Invalid })
}

// GET /api/lichess/challenges gives the lobby's shape, and is empty when signed out.
func TestLobbySnapshot(t *testing.T) {
	f := &fakeLive{events: make(chan string)}
	f.challengesIn = []lichess.Challenge{incoming("in1")}
	s, _ := signedIn(t, f)
	until(t, "the lobby", func() bool { return len(s.challenges.state().Challenges) == 1 })
	w := do(s, "GET", "/api/lichess/challenges", "", nil)
	var st struct {
		Challenges []map[string]any `json:"challenges"`
		Seek       map[string]any   `json:"seek"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &st); err != nil || len(st.Challenges) != 1 || st.Seek != nil {
		t.Fatalf("GET: %s %v", w.Body, err)
	}
	ch := st.Challenges[0]
	if ch["id"] != "in1" || ch["direction"] != "in" || ch["variant"] != "standard" || ch["board"] != true ||
		ch["timeControl"].(map[string]any)["limit"] != float64(600) {
		t.Errorf("challenge = %v", ch)
	}
	if _, ok := ch["since"]; !ok {
		t.Error("no since")
	}

	out := newTestServer(t)
	w = do(out, "GET", "/api/lichess/challenges", "", nil)
	if body := w.Body.String(); !strings.Contains(body, `"challenges":[]`) || !strings.Contains(body, `"seek":null`) {
		t.Errorf("signed out: %s", body)
	}
}

// An open challenge is made and the account seated in it (the colour asked for), and its link is the other
// colour's.
func TestOpenChallenge(t *testing.T) {
	s, f := lobbySignedIn(t)
	w := do(s, "POST", "/api/lichess/challenge/open", `{"limit":600,"color":"white"}`, jsonHdr)
	if w.Code != http.StatusCreated {
		t.Fatalf("open: %d %s", w.Code, w.Body)
	}
	var got struct {
		Challenge *challengeView `json:"challenge"`
		Link      string         `json:"link"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || got.Challenge == nil {
		t.Fatalf("answer: %s %v", w.Body, err)
	}
	if !got.Challenge.Open || got.Link != "https://lichess.org/game/open1234?color=black" || got.Challenge.Link != got.Link {
		t.Errorf("open challenge = %+v, link %q", got.Challenge, got.Link)
	}
	acts := f.lobbyTook()
	var seat *fakeLobbyAction
	for i := range acts {
		if acts[i].path == "/api/challenge/open1234/accept" {
			seat = &acts[i]
		}
	}
	if seat == nil || !strings.Contains(seat.query, "color=white") {
		t.Errorf("seat = %+v (actions %+v)", seat, acts)
	}
}

// "random" takes the colour Lichess gives the open challenge.
func TestOpenChallengeRandomSeat(t *testing.T) {
	s, f := lobbySignedIn(t)
	f.mu.Lock()
	f.openAns = []fakeAnswer{{body: openJSON("open1234", "black")}}
	f.mu.Unlock()
	if w := do(s, "POST", "/api/lichess/challenge/open", `{"limit":600,"color":"random"}`, jsonHdr); w.Code != http.StatusCreated {
		t.Fatalf("open: %d %s", w.Code, w.Body)
	}
	acts := f.lobbyTook()
	last := acts[len(acts)-1]
	if last.path != "/api/challenge/open1234/accept" || !strings.Contains(last.query, "color=black") {
		t.Errorf("seat = %+v", last)
	}
}

// A seat that fails cancels the open challenge again.
func TestOpenChallengeSeatFails(t *testing.T) {
	s, f := lobbySignedIn(t)
	f.mu.Lock()
	f.lobbyAnswers = []fakeAnswer{{code: http.StatusBadRequest, body: `{"error":"Nope"}`}}
	f.mu.Unlock()
	w := do(s, "POST", "/api/lichess/challenge/open", `{"limit":600,"color":"white"}`, jsonHdr)
	if w.Code != http.StatusConflict || !strings.Contains(errorOf(t, w.Body), "Nope") {
		t.Fatalf("open: %d %s", w.Code, w.Body)
	}
	acts := f.lobbyTook()
	var cancel bool
	for _, a := range acts {
		if a.path == "/api/challenge/open1234/cancel" {
			cancel = true
		}
	}
	if !cancel {
		t.Errorf("no cancel after a failed seat: %+v", acts)
	}
}

// The resync keeps an open challenge's link, which GET /api/challenge doesn't carry.
func TestResyncKeepsOpenLink(t *testing.T) {
	s, f := lobbySignedIn(t)
	if w := do(s, "POST", "/api/lichess/challenge/open", `{"limit":600,"color":"white"}`, jsonHdr); w.Code != http.StatusCreated {
		t.Fatalf("open: %d %s", w.Code, w.Body)
	}
	f.mu.Lock()
	f.challengesOut = []lichess.Challenge{{
		ID: "open1234", URL: "https://lichess.org/game/open1234", Direction: "out", Open: true,
		FinalColor: "white", Speed: "rapid", Variant: "standard",
	}}
	f.mu.Unlock()
	f.send(t, "__close__") // reconnect: the lobby is replaced
	until(t, "the open challenge back", func() bool {
		st := s.challenges.state()
		return len(st.Challenges) == 1 && st.Challenges[0].Link != ""
	})
	st := s.challenges.state()
	if got := st.Challenges[0].Link; got != "https://lichess.org/game/open1234?color=black" {
		t.Errorf("link = %q", got)
	}
}

// The AI game's id is answered.
func TestChallengeAI(t *testing.T) {
	s, _ := lobbySignedIn(t)
	w := do(s, "POST", "/api/lichess/challenge/ai", `{"level":3,"limit":600,"increment":0}`, jsonHdr)
	if w.Code != http.StatusCreated || !strings.Contains(w.Body.String(), `"gameId":"ai123456"`) {
		t.Errorf("AI: %d %s", w.Code, w.Body)
	}
}
