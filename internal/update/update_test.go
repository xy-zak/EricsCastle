package update

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"ericscastle/internal/useragent"
)

func TestParseVersion(t *testing.T) {
	for in, want := range map[string]Version{
		"1.0.0_2026.12.12":   {1, 0, 0, 2026, 12, 12, 0},
		"v1.2.30_2027.01.05": {1, 2, 30, 2027, 1, 5, 0},
		"10.0.1_2026.1.2":    {10, 0, 1, 2026, 1, 2, 0},
		// the first release's bare dates: number 0.0.0
		"2026.12.05":   {0, 0, 0, 2026, 12, 5, 0},
		"v2026.12.20":  {0, 0, 0, 2026, 12, 20, 0},
		"2026.12.20.2": {0, 0, 0, 2026, 12, 20, 2},
	} {
		if got, ok := ParseVersion(in); !ok || got != want {
			t.Errorf("ParseVersion(%q) = %v, %v; want %v", in, got, ok, want)
		}
	}
	for _, bad := range []string{"", "dev", "2026", "2026.12", "2026.13.01", "2026.12.00", "2026.12.05-rc1", "2026.12.05.", "1.2.3.4.5", "latest",
		"1.0.0", "1.0_2026.12.12", "1.0.0-2026.12.12", "1.0.0_2026.12", "1.0.0_2026.13.01", "1.0.0_2026.12.12.2", "1.0.0_", "v1.0.0 _2026.12.12"} {
		if _, ok := ParseVersion(bad); ok {
			t.Errorf("ParseVersion(%q) is a release version", bad)
		}
	}
	if _, ok := ParseVersion(" 1.0.0_2026.12.12 "); !ok { // surrounding space is trimmed
		t.Error("ParseVersion with spaces")
	}
	if IsRelease("dev") || !IsRelease("2026.01.02") || !IsRelease("1.0.0_2026.01.02") {
		t.Error("IsRelease")
	}
}

func TestNewer(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want bool
	}{
		{"1.0.1_2026.12.20", "1.0.0_2026.12.12", true},
		{"1.0.0_2026.12.12", "1.0.1_2026.12.20", false},
		{"1.0.0_2026.12.12", "1.0.0_2026.12.12", false},
		{"1.1.0_2026.12.12", "1.0.9_2026.12.30", true}, // the number decides, not the date
		{"2.0.0_2026.01.01", "1.9.9_2027.01.01", true},
		{"1.0.10_2026.12.12", "1.0.9_2026.12.12", true}, // number by number, not as text
		{"1.0.0_2026.12.13", "1.0.0_2026.12.12", true},  // one number built twice: the later date
		{"1.0.0_2026.12.12", "2026.12.12", true},        // every numbered release is newer than a bare date
		{"2026.12.31", "1.0.0_2026.12.12", false},
		{"2026.12.20", "2026.12.05", true},
		{"2026.12.05.2", "2026.12.05", true},
		{"1.0.0_2026.12.12", "dev", false},
		{"dev", "1.0.0_2026.12.12", false},
	} {
		if got := Newer(c.a, c.b); got != c.want {
			t.Errorf("Newer(%q, %q) = %v, want %v", c.a, c.b, got, c.want)
		}
	}
}

func TestSumFor(t *testing.T) {
	a, b := strings.Repeat("ab", 32), strings.Repeat("cd", 32)
	sums := []byte(a + "  ericscastle-linux-amd64\n" + b + " *ericscastle-windows-amd64.exe\r\nnot a line\n" + strings.Repeat("e", 63) + "  short\n")
	if got, ok := sumFor(sums, "ericscastle-linux-amd64"); !ok || hex.EncodeToString(got) != a {
		t.Errorf("linux: %x, %v", got, ok)
	}
	if got, ok := sumFor(sums, "ericscastle-windows-amd64.exe"); !ok || hex.EncodeToString(got) != b { // binary mode, CRLF
		t.Errorf("windows: %x, %v", got, ok)
	}
	for _, name := range []string{"ericscastle-darwin-arm64", "short", "ericscastle-linux-amd6", ""} {
		if _, ok := sumFor(sums, name); ok {
			t.Errorf("sumFor(%q) found a line", name)
		}
	}
}

func TestVerifySig(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	other, _, _ := ed25519.GenerateKey(rand.Reader)
	sums := []byte("0000  file\n")
	good := base64.StdEncoding.EncodeToString(ed25519.Sign(priv, sums))
	if err := verifySig(pub, sums, []byte(good+"\n")); err != nil {
		t.Errorf("a good signature: %v", err)
	}
	for name, c := range map[string]struct {
		key       ed25519.PublicKey
		sums, sig []byte
	}{
		"changed sums": {pub, []byte("0001  file\n"), []byte(good)},
		"wrong key":    {other, sums, []byte(good)},
		"no signature": {pub, sums, nil},
		"not base64":   {pub, sums, []byte("!!!")},
		"too short":    {pub, sums, []byte(base64.StdEncoding.EncodeToString([]byte("short")))},
		"no key":       {nil, sums, []byte(good)},
	} {
		if err := verifySig(c.key, c.sums, c.sig); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := ParseKey(PublicKey); err != nil {
		t.Errorf("the compiled-in key doesn't parse: %v", err)
	}
	if _, err := ParseKey("nope"); err == nil {
		t.Error("ParseKey accepted rubbish")
	}
}

// ── a fake GitHub ──

// fakeRelease is a GitHub with a latest release: the files it serves, what it signs with, and what it counts.
type fakeRelease struct {
	t        *testing.T
	srv      *httptest.Server
	pub      ed25519.PublicKey
	priv     ed25519.PrivateKey
	tag      string
	html     string
	program  []byte            // the file for linux/amd64
	files    map[string][]byte // asset name → body, as served (sums and sig are made in rebuild)
	hide     map[string]bool   // an asset left out of the release's list
	status   int               // the API's answer when not 0
	headers  map[string]string
	hits     atomic.Int32
	lastUA   atomic.Value
	lastAcc  atomic.Value
	mu       sync.Mutex
	slowFile func(w http.ResponseWriter, r *http.Request) bool // takes over serving the program, when it returns true
	badSums  bool                                              // SHA256SUMS lists a hash the program doesn't have
}

func newFake(t *testing.T, tag string) *fakeRelease {
	t.Helper()
	f := &fakeRelease{t: t, tag: tag, html: "https://github.com/xy-zak/EricsCastle/releases/tag/v" + tag, program: []byte("#!new program " + tag + "\n"), hide: map[string]bool{}}
	f.pub, f.priv, _ = ed25519.GenerateKey(rand.Reader)
	f.srv = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.srv.Close)
	return f
}

// files makes SHA256SUMS and its signature from the programs.
func (f *fakeRelease) assets() map[string][]byte {
	sum := sha256.Sum256(f.program)
	h := hex.EncodeToString(sum[:])
	if f.badSums {
		h = strings.Repeat("0", 64)
	}
	sums := []byte(h + "  ericscastle-linux-amd64\n" + strings.Repeat("1", 64) + "  ericscastle-windows-amd64.exe\n")
	sig := []byte(base64.StdEncoding.EncodeToString(ed25519.Sign(f.priv, sums)) + "\n")
	out := map[string][]byte{"ericscastle-linux-amd64": f.program, "ericscastle-windows-amd64.exe": []byte("MZ"), "SHA256SUMS": sums, "SHA256SUMS.sig": sig}
	for k, v := range f.files {
		out[k] = v
	}
	return out
}

func (f *fakeRelease) serve(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/repos/xy-zak/EricsCastle/releases/latest" {
		f.hits.Add(1)
		f.lastUA.Store(r.Header.Get("User-Agent"))
		f.lastAcc.Store(r.Header.Get("Accept"))
		for k, v := range f.headers {
			w.Header().Set(k, v)
		}
		if f.status != 0 {
			w.WriteHeader(f.status)
			return
		}
		var assets []map[string]string
		for name := range f.assets() {
			if !f.hide[name] {
				assets = append(assets, map[string]string{"name": name, "browser_download_url": f.srv.URL + "/dl/" + name})
			}
		}
		json.NewEncoder(w).Encode(map[string]any{"tag_name": "v" + strings.TrimPrefix(f.tag, "v"), "html_url": f.html, "assets": assets})
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/dl/")
	if f.slowFile != nil && name == "ericscastle-linux-amd64" && f.slowFile(w, r) {
		return
	}
	body, ok := f.assets()[name]
	if !ok || f.hide[name] {
		http.NotFound(w, r)
		return
	}
	w.Write(body)
}

// install is a program in a temp folder standing in for the running one, and an Updater for it.
type install struct {
	dir, exe string
	u        *Updater
	changes  atomic.Int32
}

func newInstall(t *testing.T, f *fakeRelease, version string) *install {
	t.Helper()
	in := &install{dir: t.TempDir()}
	in.exe = filepath.Join(in.dir, "ericscastle")
	if err := os.WriteFile(in.exe, []byte("old program"), 0o644); err != nil {
		t.Fatal(err)
	}
	in.u = New(Options{Version: version, API: f.srv.URL, Key: f.pub, Exe: in.exe, GOOS: "linux", GOARCH: "amd64", OnChange: func() { in.changes.Add(1) }})
	return in
}

func (in *install) leftovers() []string {
	var out []string
	es, _ := os.ReadDir(in.dir)
	for _, e := range es {
		if e.Name() != "ericscastle" {
			out = append(out, e.Name())
		}
	}
	return out
}

func (in *install) program() string {
	b, _ := os.ReadFile(in.exe)
	return string(b)
}

func TestCheck(t *testing.T) {
	f := newFake(t, "1.0.1_2026.12.20")
	in := newInstall(t, f, "1.0.0_2026.12.05")
	st := in.u.Check(t.Context())
	if st.Err != nil || !st.Available || st.NoFile || st.Latest != "1.0.1_2026.12.20" || st.URL != f.html || st.CheckedAt.IsZero() || st.Checking {
		t.Fatalf("state = %+v", st)
	}
	if ua, want := f.lastUA.Load(), useragent.String("1.0.0_2026.12.05", ""); ua != want {
		t.Errorf("User-Agent = %q, want %q (the app, its version and the repo, nothing personal)", ua, want)
	}
	if f.lastAcc.Load() != "application/vnd.github+json" {
		t.Errorf("Accept = %q", f.lastAcc.Load())
	}
	if in.changes.Load() < 2 {
		t.Errorf("OnChange was told %d times; want the start and the end of the check", in.changes.Load())
	}
}

func TestCheckVersions(t *testing.T) {
	for _, c := range []struct {
		current, latest string
		available       bool
		release         bool
	}{
		{"1.0.0_2026.12.05", "1.0.1_2026.12.20", true, true},
		{"1.0.1_2026.12.20", "1.0.1_2026.12.20", false, true}, // the latest
		{"1.2.0_2026.12.25", "1.0.1_2026.12.20", false, true}, // newer than the latest: nothing to offer
		{"2026.12.12", "1.0.0_2026.12.12", true, true},        // the first release, a bare date: every numbered one is newer
		{"1.0.0_2026.12.12", "2026.12.31", false, true},       // and never the other way
		{"dev", "1.0.1_2026.12.20", false, false},             // a development build is never offered an update, only told the latest
		{"", "1.0.1_2026.12.20", false, false},
	} {
		f := newFake(t, c.latest)
		in := newInstall(t, f, c.current)
		st := in.u.Check(t.Context())
		if st.Available != c.available || st.Release != c.release || st.Latest != c.latest || st.Err != nil {
			t.Errorf("%q against %q: %+v", c.current, c.latest, st)
		}
		if !c.release {
			if err := in.u.Install(t.Context(), nil); err == nil || in.program() != "old program" {
				t.Errorf("%q: Install didn't refuse (%v)", c.current, err)
			}
		}
	}
}

func TestCheckNoFileForThisComputer(t *testing.T) {
	for name, hide := range map[string]string{"no program": "ericscastle-linux-amd64", "no sums": "SHA256SUMS", "no signature": "SHA256SUMS.sig"} {
		f := newFake(t, "1.0.1_2026.12.20")
		f.hide[hide] = true
		st := newInstall(t, f, "1.0.0_2026.12.05").u.Check(t.Context())
		if st.Available || !st.NoFile || st.Latest != "1.0.1_2026.12.20" || st.Err != nil {
			t.Errorf("%s: %+v", name, st)
		}
	}
	// a release that's no newer, without the file, says nothing about it
	f := newFake(t, "1.0.0_2026.12.05")
	f.hide["ericscastle-linux-amd64"] = true
	if st := newInstall(t, f, "1.0.0_2026.12.05").u.Check(t.Context()); st.NoFile || st.Available {
		t.Errorf("same version: %+v", st)
	}
}

func TestPicksThisComputersFile(t *testing.T) {
	for goos, want := range map[string]string{"windows": "ericscastle-windows-amd64.exe", "linux": "ericscastle-linux-amd64", "darwin": "ericscastle-darwin-amd64"} {
		u := New(Options{GOOS: goos, GOARCH: "amd64"})
		if got := u.fileName(); got != want {
			t.Errorf("%s: %s, want %s", goos, got, want)
		}
	}
}

func TestCheckFailures(t *testing.T) {
	for name, c := range map[string]struct {
		status  int
		headers map[string]string
		word    string
	}{
		"server error": {status: 500, word: "500"},
		"rate limited": {status: 403, headers: map[string]string{"X-RateLimit-Remaining": "0"}, word: "too many requests"},
		"429":          {status: 429, word: "too many requests"},
		"not found":    {status: 404, word: "404"},
	} {
		f := newFake(t, "1.0.1_2026.12.20")
		f.status, f.headers = c.status, c.headers
		in := newInstall(t, f, "1.0.0_2026.12.05")
		st := in.u.Check(t.Context())
		if st.Err == nil || !strings.Contains(st.Err.Error(), c.word) || st.Available || st.CheckedAt.IsZero() {
			t.Errorf("%s: %+v", name, st)
		}
	}
	// unreadable answers, and a tag that isn't a version
	for name, body := range map[string]string{"not json": "<html>", "no tag": `{"assets":[]}`, "odd tag": `{"tag_name":"nightly"}`} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, body) }))
		u := New(Options{Version: "1.0.0_2026.12.05", API: srv.URL})
		if st := u.Check(t.Context()); st.Err == nil || st.Available || st.Latest != "" {
			t.Errorf("%s: %+v", name, st)
		}
		srv.Close()
	}
	// nobody there at all
	dead := httptest.NewServer(http.NotFoundHandler())
	url := dead.URL
	dead.Close()
	if st := New(Options{Version: "1.0.0_2026.12.05", API: url}).Check(t.Context()); st.Err == nil {
		t.Errorf("an unreachable GitHub: %+v", st)
	}
}

// A failed check keeps what an earlier one found.
func TestFailedCheckKeepsTheLastAnswer(t *testing.T) {
	f := newFake(t, "1.0.1_2026.12.20")
	in := newInstall(t, f, "1.0.0_2026.12.05")
	in.u.Check(t.Context())
	f.status = 500
	st := in.u.Check(t.Context())
	if st.Err == nil || !st.Available || st.Latest != "1.0.1_2026.12.20" {
		t.Errorf("%+v", st)
	}
	f.status = 0
	if st := in.u.Check(t.Context()); st.Err != nil || !st.Available {
		t.Errorf("after it came back: %+v", st)
	}
}

// Only a web address is kept as the release's page: Settings links to it.
func TestReleasePageMustBeHTTPS(t *testing.T) {
	f := newFake(t, "1.0.1_2026.12.20")
	f.html = "javascript:alert(1)"
	if st := newInstall(t, f, "1.0.0_2026.12.05").u.Check(t.Context()); st.URL != "" || !st.Available {
		t.Errorf("%+v", st)
	}
}

func TestCheckTimesOut(t *testing.T) {
	block := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { <-block }))
	defer srv.Close()
	defer close(block)
	old := checkTimeout
	checkTimeout = 150 * time.Millisecond
	defer func() { checkTimeout = old }()
	start := time.Now()
	if st := New(Options{Version: "1.0.0_2026.12.05", API: srv.URL}).Check(t.Context()); st.Err == nil || time.Since(start) > 3*time.Second {
		t.Errorf("a check that hangs: %+v after %v", st, time.Since(start))
	}
}

// Two checks at once ask GitHub once.
func TestChecksAreCoalesced(t *testing.T) {
	f := newFake(t, "1.0.1_2026.12.20")
	in := newInstall(t, f, "1.0.0_2026.12.05")
	var wg sync.WaitGroup
	for range 5 {
		wg.Add(1)
		go func() { defer wg.Done(); in.u.Check(t.Context()) }()
	}
	wg.Wait()
	if n := f.hits.Load(); n < 1 || n > 2 {
		t.Errorf("GitHub was asked %d times by 5 checks at once", n)
	}
}

func TestInstall(t *testing.T) {
	f := newFake(t, "1.0.1_2026.12.20")
	in := newInstall(t, f, "1.0.0_2026.12.05")
	in.u.Check(t.Context())
	var stages []string
	var mu sync.Mutex
	in.u.opts.OnChange = func() {
		mu.Lock()
		defer mu.Unlock()
		if s := in.u.State().Stage; len(stages) == 0 || stages[len(stages)-1] != s {
			stages = append(stages, s)
		}
	}
	if err := in.u.Install(t.Context(), nil); err != nil {
		t.Fatal(err)
	}
	if got := in.program(); got != string(f.program) {
		t.Errorf("the program is %q, want the new one", got)
	}
	if fi, _ := os.Stat(in.exe); fi.Mode()&0o111 == 0 {
		t.Errorf("the new program isn't executable: %v", fi.Mode())
	}
	if b, _ := os.ReadFile(in.exe + ".old"); string(b) != "old program" {
		t.Errorf("the old program is %q beside it", b)
	}
	if left := in.leftovers(); len(left) != 1 || left[0] != "ericscastle.old" {
		t.Errorf("the folder holds %v; want only the .old file besides the program", left)
	}
	st := in.u.State()
	if st.Stage != StageRestart || st.Failed != nil || st.Done != 0 {
		t.Errorf("state = %+v", st)
	}
	want := []string{StageDownload, StageVerify, StageDownload, StageVerify, StageInstall, StageRestart}
	mu.Lock()
	defer mu.Unlock()
	if strings.Join(stages, ",") != strings.Join(want, ",") && strings.Join(stages, ",") != strings.Join(append([]string{""}, want...), ",") {
		t.Errorf("stages = %v, want %v", stages, want)
	}
	// the update is done: a second install has nothing to do
	if err := in.u.Install(t.Context(), nil); err == nil {
		t.Error("a second install ran")
	}
}

// Whatever goes wrong, the program is as it was and no download is left beside it.
func TestInstallFailuresChangeNothing(t *testing.T) {
	for name, c := range map[string]struct {
		arrange func(f *fakeRelease, in *install)
		ready   func() error
		word    string
	}{
		"signed by another key": {arrange: func(f *fakeRelease, in *install) {
			f.priv, _, _ = nil, 0, 0
			_, f.priv, _ = ed25519.GenerateKey(rand.Reader)
		}, word: "signature"},
		"no signature file": {arrange: func(f *fakeRelease, in *install) { f.files = map[string][]byte{"SHA256SUMS.sig": nil} }, word: "signature"},
		"garbage signature": {arrange: func(f *fakeRelease, in *install) {
			f.files = map[string][]byte{"SHA256SUMS.sig": []byte("not base64!")}
		}, word: "signature"},
		"altered program": {arrange: func(f *fakeRelease, in *install) { f.badSums = true }, word: "checksum"},
		"program not in sums": {arrange: func(f *fakeRelease, in *install) {
			f.files = map[string][]byte{"SHA256SUMS": []byte(strings.Repeat("1", 64) + "  other-file\n")}
		}, word: ""},
		"game began meanwhile": {ready: func() error { return fmt.Errorf("a game is on") }, word: "a game is on"},
		"program missing": {arrange: func(f *fakeRelease, in *install) {
			f.slowFile = func(w http.ResponseWriter, r *http.Request) bool { http.NotFound(w, r); return true }
		}, word: "404"},
	} {
		f := newFake(t, "1.0.1_2026.12.20")
		in := newInstall(t, f, "1.0.0_2026.12.05")
		in.u.Check(t.Context())
		if c.arrange != nil {
			c.arrange(f, in)
		}
		err := in.u.Install(t.Context(), c.ready)
		if err == nil {
			t.Errorf("%s: installed", name)
			continue
		}
		if c.word != "" && !strings.Contains(err.Error(), c.word) {
			t.Errorf("%s: error %q doesn't say %q", name, err, c.word)
		}
		if in.program() != "old program" || len(in.leftovers()) != 0 {
			t.Errorf("%s: program %q, folder %v", name, in.program(), in.leftovers())
		}
		if st := in.u.State(); st.Stage != "" || st.Failed == nil || !st.Available {
			t.Errorf("%s: state %+v (the update stays on offer, with why it failed)", name, st)
		}
	}
}

func TestInstallTooBig(t *testing.T) {
	for name, big := range map[string]func(){
		"length known": func() { maxProgram = 10 },
		"length not known": func() {
			maxProgram = 10
		},
	} {
		f := newFake(t, "1.0.1_2026.12.20")
		if name == "length not known" {
			f.slowFile = func(w http.ResponseWriter, r *http.Request) bool { // chunked: no Content-Length
				w.Write([]byte("0123456789"))
				w.(http.Flusher).Flush()
				w.Write([]byte("0123456789"))
				return true
			}
		}
		in := newInstall(t, f, "1.0.0_2026.12.05")
		in.u.Check(t.Context())
		old := maxProgram
		big()
		err := in.u.Install(t.Context(), nil)
		maxProgram = old
		if err == nil || !strings.Contains(err.Error(), "larger than expected") || in.program() != "old program" || len(in.leftovers()) != 0 {
			t.Errorf("%s: %v, program %q, folder %v", name, err, in.program(), in.leftovers())
		}
	}
}

func TestInstallStalls(t *testing.T) {
	f := newFake(t, "1.0.1_2026.12.20")
	release := make(chan struct{})
	defer close(release)
	f.slowFile = func(w http.ResponseWriter, r *http.Request) bool {
		w.Header().Set("Content-Length", "1000")
		w.Write([]byte("part"))
		w.(http.Flusher).Flush()
		select {
		case <-release:
		case <-r.Context().Done():
		}
		return true
	}
	in := newInstall(t, f, "1.0.0_2026.12.05")
	in.u.Check(t.Context())
	old := stallTimeout
	stallTimeout = 200 * time.Millisecond
	defer func() { stallTimeout = old }()
	err := in.u.Install(t.Context(), nil)
	if err == nil || !strings.Contains(err.Error(), "stopped receiving data") || in.program() != "old program" || len(in.leftovers()) != 0 {
		t.Errorf("%v, program %q, folder %v", err, in.program(), in.leftovers())
	}
}

func TestInstallCancelled(t *testing.T) {
	f := newFake(t, "1.0.1_2026.12.20")
	started := make(chan struct{})
	f.slowFile = func(w http.ResponseWriter, r *http.Request) bool {
		w.Header().Set("Content-Length", "1000")
		w.Write([]byte("part"))
		w.(http.Flusher).Flush()
		close(started)
		<-r.Context().Done()
		return true
	}
	in := newInstall(t, f, "1.0.0_2026.12.05")
	in.u.Check(t.Context())
	ctx, cancel := context.WithCancel(t.Context())
	go func() { <-started; cancel() }()
	if err := in.u.Install(ctx, nil); err == nil || in.program() != "old program" || len(in.leftovers()) != 0 {
		t.Errorf("%v, program %q, folder %v", err, in.program(), in.leftovers())
	}
}

func TestInstallReportsProgress(t *testing.T) {
	f := newFake(t, "1.0.1_2026.12.20")
	f.program = make([]byte, 3<<20)
	for i := range f.program {
		f.program[i] = byte(i)
	}
	in := newInstall(t, f, "1.0.0_2026.12.05")
	in.u.Check(t.Context())
	var seen []int64
	var total int64
	in.u.opts.OnChange = func() {
		if st := in.u.State(); st.Stage == StageDownload && st.Total > 0 {
			seen, total = append(seen, st.Done), st.Total
		}
	}
	old := progressEvery
	progressEvery = 0
	defer func() { progressEvery = old }()
	if err := in.u.Install(t.Context(), nil); err != nil {
		t.Fatal(err)
	}
	if total != int64(len(f.program)) || len(seen) < 2 || seen[len(seen)-1] != total {
		t.Errorf("progress %v of %d", seen, total)
	}
	for i := 1; i < len(seen); i++ {
		if seen[i] < seen[i-1] {
			t.Errorf("progress went back: %v", seen)
		}
	}
}

// A folder the program can't write to is said before anything is downloaded.
func TestInstallNeedsAWritableFolder(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root can write anywhere")
	}
	f := newFake(t, "1.0.1_2026.12.20")
	in := newInstall(t, f, "1.0.0_2026.12.05")
	in.u.Check(t.Context())
	if !in.u.State().CanWrite {
		t.Fatal("a temp folder can't be written to?")
	}
	os.Chmod(in.dir, 0o555)
	defer os.Chmod(in.dir, 0o755)
	if st := in.u.Check(t.Context()); st.CanWrite || !st.Available {
		t.Errorf("state = %+v: it should say it can't write here and still know the update", st)
	}
	err := in.u.Install(t.Context(), nil)
	if err == nil || !strings.Contains(err.Error(), "can't be written to") {
		t.Errorf("err = %v", err)
	}
}

// A packaged program is told about the new version, as any release is, but never installs it: the new package does.
func TestPackagedNeverInstalls(t *testing.T) {
	f := newFake(t, "1.0.1_2026.12.20")
	var gets atomic.Int32
	f.slowFile = func(http.ResponseWriter, *http.Request) bool { gets.Add(1); return false }
	in := newInstall(t, f, "1.0.0_2026.12.05")
	in.u.opts.Packaged, in.u.st.Packaged = true, true
	st := in.u.Check(t.Context())
	if !st.Packaged || !st.Available || st.Latest != "1.0.1_2026.12.20" {
		t.Fatalf("state = %+v: a packaged build still finds the update", st)
	}
	err := in.u.CanInstall()
	if err == nil || !strings.Contains(err.Error(), "installed from a package") {
		t.Errorf("CanInstall = %v", err)
	}
	if err := in.u.Install(t.Context(), nil); err == nil || !strings.Contains(err.Error(), "installed from a package") {
		t.Errorf("Install = %v", err)
	}
	if st := in.u.State(); st.Stage != "" || in.program() != "old program" || len(in.leftovers()) != 0 || gets.Load() != 0 {
		t.Errorf("state %+v, program %q, folder %v, downloads %d: nothing should have been touched", st, in.program(), in.leftovers(), gets.Load())
	}
}

func TestPackagedIsOffByDefault(t *testing.T) {
	in := newInstall(t, newFake(t, "1.0.1_2026.12.20"), "1.0.0_2026.12.05")
	if in.u.State().Packaged {
		t.Error("an Updater without the option says it is packaged")
	}
	if p := New(Options{Version: "1.0.0_2026.12.05", Packaged: true}); !p.State().Packaged {
		t.Error("Options.Packaged isn't in the state")
	}
}

func TestSwap(t *testing.T) {
	dir := t.TempDir()
	exe, fresh := filepath.Join(dir, "app"), filepath.Join(dir, ".ericscastle-update-1")
	os.WriteFile(exe, []byte("old"), 0o755)
	os.WriteFile(fresh, []byte("new"), 0o600)
	os.WriteFile(exe+".old", []byte("an earlier one"), 0o755)
	old, err := swap(exe, fresh)
	if err != nil || old != exe+".old" {
		t.Fatalf("swap = %q, %v", old, err)
	}
	if b, _ := os.ReadFile(exe); string(b) != "new" {
		t.Errorf("app = %q", b)
	}
	if b, _ := os.ReadFile(old); string(b) != "old" {
		t.Errorf(".old = %q", b)
	}
	if fi, _ := os.Stat(exe); fi.Mode().Perm() != 0o755 {
		t.Errorf("mode %v, want 0755", fi.Mode())
	}
	if _, err := os.Stat(fresh); !os.IsNotExist(err) {
		t.Error("the download is still there")
	}
}

// If the new file can't be put in place, the running program's file is put back.
func TestSwapUndoesTheFirstRename(t *testing.T) {
	dir := t.TempDir()
	exe, fresh := filepath.Join(dir, "app"), filepath.Join(dir, "new")
	os.WriteFile(exe, []byte("old"), 0o755)
	os.WriteFile(fresh, []byte("new"), 0o644)
	was := rename
	defer func() { rename = was }()
	rename = func(from, to string) error {
		if from == fresh {
			return fmt.Errorf("an antivirus holds it")
		}
		return os.Rename(from, to)
	}
	if _, err := swap(exe, fresh); err == nil {
		t.Fatal("swap succeeded")
	}
	if b, _ := os.ReadFile(exe); string(b) != "old" {
		t.Errorf("app = %q: the old program wasn't put back", b)
	}
	if es, _ := os.ReadDir(dir); len(es) != 2 { // the program and the download, which Install removes
		t.Errorf("the folder holds %d files, want 2", len(es))
	}

	// and when even the undo fails, the sentence says where the old program is
	rename = func(from, to string) error {
		if from == exe {
			return os.Rename(from, to)
		}
		return fmt.Errorf("no")
	}
	_, err := swap(exe, fresh)
	if err == nil || !strings.Contains(err.Error(), exe+".old") {
		t.Errorf("err = %v, want it to name %s.old", err, exe)
	}
}

func TestOldName(t *testing.T) {
	for in, want := range map[string]string{
		"/opt/ericscastle":                "/opt/ericscastle.old",
		"/opt/ericscastle-linux-arm64":    "/opt/ericscastle-linux-arm64.old",
		`C:\apps\ericscastle.exe`:         `C:\apps\ericscastle.old.exe`,
		`C:\apps\ericscastle-windows.EXE`: `C:\apps\ericscastle-windows.old.exe`,
	} {
		if got := OldName(in); got != want {
			t.Errorf("OldName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestCleanLeftoversAndRemoveOld(t *testing.T) {
	f := newFake(t, "1.0.1_2026.12.20")
	in := newInstall(t, f, "1.0.0_2026.12.05")
	for _, n := range []string{".ericscastle-update-123", ".ericscastle-update-abc", "ericscastle.old", "data.txt"} {
		os.WriteFile(filepath.Join(in.dir, n), []byte("x"), 0o644)
	}
	in.u.CleanLeftovers()
	if left := in.leftovers(); strings.Join(left, ",") != "data.txt,ericscastle.old" {
		t.Errorf("after CleanLeftovers: %v (the half-downloaded files go; the .old file waits for RemoveOld)", left)
	}
	in.u.RemoveOld()
	if left := in.leftovers(); strings.Join(left, ",") != "data.txt" || in.program() != "old program" {
		t.Errorf("after RemoveOld: %v, program %q", left, in.program())
	}
	in.u.RemoveOld() // nothing there: no harm
}

// A restart that can't start the new file puts the old one back and starts that.
func TestRestartRollsBack(t *testing.T) {
	f := newFake(t, "1.0.1_2026.12.20")
	in := newInstall(t, f, "1.0.0_2026.12.05")
	in.u.Check(t.Context())
	if err := in.u.Install(t.Context(), nil); err != nil {
		t.Fatal(err)
	}
	var started [][]string
	old := start
	defer func() { start = old }()
	start = func(exe string, args, env []string) error {
		b, _ := os.ReadFile(exe)
		started = append(started, []string{exe, string(b), strings.Join(args, " "), envValue(env, EnvUpdated)})
		if strings.HasPrefix(string(b), "#!new") {
			return fmt.Errorf("exec format error")
		}
		return nil
	}
	if err := in.u.Restart([]string{"ericscastle", "--port", "8484"}); err != nil {
		t.Fatal(err)
	}
	if len(started) != 2 || started[0][1] != string(f.program) || started[1][1] != "old program" {
		t.Fatalf("started %v: want the new file, then the old one", started)
	}
	for _, s := range started {
		if s[2] != "ericscastle --port 8484" || s[3] != "1.0.0_2026.12.05" {
			t.Errorf("started with args %q and %s=%q", s[2], EnvUpdated, s[3])
		}
	}
	if in.program() != "old program" || len(in.leftovers()) != 0 {
		t.Errorf("program %q, folder %v: the old version should be back with nothing beside it", in.program(), in.leftovers())
	}
}

func TestRestartStartsTheNewFile(t *testing.T) {
	f := newFake(t, "1.0.1_2026.12.20")
	in := newInstall(t, f, "1.0.0_2026.12.05")
	in.u.Check(t.Context())
	in.u.Install(t.Context(), nil)
	old := start
	defer func() { start = old }()
	n := 0
	start = func(exe string, args, env []string) error { n++; return nil }
	if err := in.u.Restart([]string{"x"}); err != nil || n != 1 || in.program() != string(f.program) {
		t.Errorf("err %v, started %d times, program %q", err, n, in.program())
	}
	if err := New(Options{}).Restart(nil); err == nil {
		t.Error("a restart with no update in place")
	}
}

func envValue(env []string, k string) string {
	for _, kv := range env {
		if v, ok := strings.CutPrefix(kv, k+"="); ok {
			return v
		}
	}
	return ""
}

func TestUpdatedFromComesFromTheEnvironment(t *testing.T) {
	t.Setenv(EnvUpdated, "1.0.0_2026.12.05")
	if got := New(Options{Version: "1.0.1_2026.12.20"}).State().UpdatedFrom; got != "1.0.0_2026.12.05" {
		t.Errorf("UpdatedFrom = %q", got)
	}
	if env := restartEnv("1.0.1_2026.12.20"); envValue(env, EnvUpdated) != "1.0.1_2026.12.20" || countKey(env, EnvUpdated) != 1 {
		t.Errorf("restartEnv left %d values, %q", countKey(env, EnvUpdated), envValue(env, EnvUpdated))
	}
}

func countKey(env []string, k string) (n int) {
	for _, kv := range env {
		if strings.HasPrefix(kv, k+"=") {
			n++
		}
	}
	return n
}
