// Package update is how Eric's Castle updates itself (docs/UPDATES.md): it asks GitHub for the latest release, and
// when the person presses the button downloads the file for this computer, checks it against the release key's
// signature, puts it in place of the running program and says it's time to restart. It starts nothing by itself:
// Check runs once after the app starts (if the setting is on) and when asked, Install only when asked. The standard
// library only.
//
// The release holds the six programs, SHA256SUMS and SHA256SUMS.sig (the base64 Ed25519 signature of SHA256SUMS by the
// release key). An update is the file for this computer whose SHA-256 is in a SHA256SUMS the key signed.
package update

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"ericscastle/internal/msg"
	"ericscastle/internal/useragent"
)

// Where the releases are asked for.
const (
	DefaultAPI = "https://api.github.com"
	repo       = "xy-zak/EricsCastle"
)

// EnvUpdated is the environment variable the restarted program starts with: the version it was updated from.
const EnvUpdated = "ERICSCASTLE_UPDATED"

// Limits; variables so tests can shorten them.
var (
	checkTimeout  = 15 * time.Second
	stallTimeout  = 60 * time.Second // a download that receives nothing for this long fails
	progressEvery = 250 * time.Millisecond
	maxProgram    = int64(200 << 20) // the biggest program a release may bring
	maxSmall      = int64(64 << 10)  // SHA256SUMS and its signature
	maxAnswer     = int64(4 << 20)   // the release's description from GitHub
)

// The sentences a person reads.
var (
	errBadKey       = msg.New("server.update.badKey", "The update key isn't a valid Ed25519 key.")
	errCheck        = msg.New("server.update.check", "Couldn't look for a new version. Check your internet connection and try again.")
	errCheckStatus  = msg.New("server.update.checkStatus", "Couldn't look for a new version: GitHub answered {status}.")
	errCheckRate    = msg.New("server.update.checkRate", "GitHub says too many requests were made from this address. Try again in a while.")
	errCheckRead    = msg.New("server.update.checkRead", "GitHub's answer about the latest version couldn't be read.")
	errNoUpdate     = msg.New("server.update.none", "There is no update to install.")
	errDevBuild     = msg.New("server.update.devBuild", "This is a development build, which isn't updated from here.")
	errPackaged     = msg.New("server.update.packaged", "This program was installed from a package, which isn't updated from here. Download the new package from the release page and install it the same way.")
	errBusy         = msg.New("server.update.busy", "An update is already being installed.")
	errCantWrite    = msg.New("server.update.cantWrite", "This program's folder can't be written to, so it can't be updated from here. Download the new version from its release page.")
	errNoExe        = msg.New("server.update.noExe", "The place this program runs from couldn't be found.")
	errDownload     = msg.New("server.update.download", "The update couldn't be downloaded. Check your internet connection and try again.")
	errHTTPStatus   = msg.New("server.update.httpStatus", "The update couldn't be downloaded: the server answered {status}.")
	errStalled      = msg.New("server.update.stalled", "The download stopped receiving data. Check your internet connection and try again.")
	errTooLarge     = msg.New("server.update.tooLarge", "The download is much larger than expected, so it was stopped.")
	errDiskFull     = msg.New("server.update.diskFull", "The update couldn't be saved next to the program; is the disk full?")
	errBadURL       = msg.New("server.update.badURL", "The download address isn't valid.")
	errBadSignature = msg.New("server.update.badSignature", "The update's signature isn't valid, so it wasn't installed.")
	errNotListed    = msg.New("server.update.notListed", "The update isn't in the release's list of checksums, so it wasn't installed.")
	errChecksum     = msg.New("server.update.checksum", "The download was damaged (its checksum doesn't match), so it was deleted. Try again.")
	errSwap         = msg.New("server.update.swap", "The new version couldn't be put in place of this program. Close anything using it and try again.")
	errSwapStuck    = msg.New("server.update.swapStuck", "The new version couldn't be put in place, and the old one couldn't be put back: it is the file {path}. Rename it to the program's name.")
)

// Options are what an Updater needs. Zero values are the real thing: GitHub, the compiled-in key, this computer's
// program and platform.
type Options struct {
	Version  string            // the running version: "2026.12.05", or "dev" for a development build
	API      string            // the GitHub API's address (tests: a fake); "" is DefaultAPI
	Key      ed25519.PublicKey // the release key (tests: their own); nil is PublicKey
	Exe      string            // the file that is running (tests: a plain file); "" asks the operating system
	GOOS     string            // the platform the file is for (tests); "" is this one
	GOARCH   string
	Packaged bool   // installed from a Linux package: updates are looked for but never installed (a new package is)
	OnChange func() // called when the state changed (never with the Updater's lock held)
}

// Stage names where an install is.
const (
	StageDownload = "download" // the file, with Done and Total bytes
	StageVerify   = "verify"   // the signature and the checksum
	StageInstall  = "install"  // the swap
	StageRestart  = "restart"  // in place: the program should restart now
)

// State is everything the app knows about updates, kept in memory.
type State struct {
	Current   string    // the running version
	Release   bool      // Current is a release version, so an update can be offered
	Latest    string    // the newest release's version; "" before a check has found one
	URL       string    // its page on GitHub (https only)
	Available bool      // Latest is newer than Current and its file for this computer is in the release
	NoFile    bool      // Latest is newer, but the release has no signed file for this computer
	CheckedAt time.Time // when the last check ended; zero before the first
	Checking  bool
	Err       error // why the last check failed
	CanWrite  bool  // the program's folder can be written to, so the update can be put there
	Packaged  bool  // installed from a package: an update is shown, but a new package brings it, not the app

	Stage       string // the install's stage, "" when none is under way
	Done, Total int64  // the download's progress
	Failed      error  // why the last install failed
	UpdatedFrom string // the version this program was updated from: set when it was started by an update
}

// Updater checks for and installs updates. Its methods are safe for concurrent use.
type Updater struct {
	opts Options
	key  ed25519.PublicKey

	mu       sync.Mutex
	st       State
	rel      *release      // what the last check found, for Install
	inflight chan struct{} // closed when the check under way ends
	lastNote time.Time
	swapped  *swapped // the swap Install made, until the restart
}

// New makes an Updater. It reads the environment's ERICSCASTLE_UPDATED (the version this program was updated from).
func New(o Options) *Updater {
	u := &Updater{opts: o, key: o.Key}
	if u.key == nil {
		u.key, _ = ParseKey(PublicKey)
	}
	if o.GOOS == "" {
		u.opts.GOOS = runtime.GOOS
	}
	if o.GOARCH == "" {
		u.opts.GOARCH = runtime.GOARCH
	}
	u.st = State{Current: o.Version, Release: IsRelease(o.Version), Packaged: o.Packaged, UpdatedFrom: os.Getenv(EnvUpdated)}
	u.st.CanWrite = u.writable()
	return u
}

// State is what is known now.
func (u *Updater) State() State {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.st
}

func (u *Updater) changed() {
	if u.opts.OnChange != nil {
		u.opts.OnChange()
	}
}

// release is what a check keeps of GitHub's answer.
type release struct {
	version string
	file    asset // this computer's program
	sums    asset
	sig     asset
}

type asset struct{ Name, URL string }

// fileName is the program for this computer as scripts/build.sh names it: ericscastle-<os>-<arch>, with .exe on Windows.
func (u *Updater) fileName() string {
	n := "ericscastle-" + u.opts.GOOS + "-" + u.opts.GOARCH
	if u.opts.GOOS == "windows" {
		n += ".exe"
	}
	return n
}

// httpClient times out connecting and waiting for headers, but not the whole download, which can be slow.
var httpClient = &http.Client{Transport: &http.Transport{
	Proxy:                 http.ProxyFromEnvironment,
	DialContext:           (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
	TLSHandshakeTimeout:   30 * time.Second,
	ResponseHeaderTimeout: 30 * time.Second,
	ForceAttemptHTTP2:     true,
}}

func (u *Updater) api() string {
	if u.opts.API != "" {
		return strings.TrimRight(u.opts.API, "/")
	}
	return DefaultAPI
}

// Check asks GitHub for the latest release and keeps the answer. A check already under way is waited for rather
// than repeated. It returns the state when it ends (a failure is State.Err).
func (u *Updater) Check(ctx context.Context) State {
	u.mu.Lock()
	if wait := u.inflight; wait != nil {
		u.mu.Unlock()
		select {
		case <-wait:
		case <-ctx.Done():
		}
		return u.State()
	}
	if u.st.Stage != "" { // an install is under way: the answer would change nothing it uses
		defer u.mu.Unlock()
		return u.st
	}
	u.inflight = make(chan struct{})
	u.st.Checking = true
	u.mu.Unlock()
	u.changed()

	rel, latest, page, err := u.fetch(ctx)

	u.mu.Lock()
	u.st.Checking = false
	u.st.CheckedAt = time.Now()
	u.st.Err = err
	if err == nil {
		u.st.Latest, u.st.URL = latest, page
		u.rel = rel
		newer := u.st.Release && Newer(latest, u.st.Current)
		u.st.Available = newer && rel != nil
		u.st.NoFile = newer && rel == nil
	} // a failed check keeps what an earlier one found
	u.st.CanWrite = u.writable()
	close(u.inflight)
	u.inflight = nil
	st := u.st
	u.mu.Unlock()
	u.changed()
	return st
}

// fetch asks the API. rel is nil when the release has no complete, signed file for this computer.
func (u *Updater) fetch(ctx context.Context) (rel *release, latest, page string, err error) {
	ctx, cancel := context.WithTimeout(ctx, checkTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.api()+"/repos/"+repo+"/releases/latest", nil)
	if err != nil {
		return nil, "", "", errCheck.With()
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", useragent.String(u.opts.Version, "")) // never the contact address: this asks about the app, not about the person
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, "", "", errCheck.With()
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusForbidden && resp.Header.Get("X-RateLimit-Remaining") == "0":
		return nil, "", "", errCheckRate.With()
	case resp.StatusCode != http.StatusOK:
		return nil, "", "", errCheckStatus.With("status", resp.Status)
	}
	var body struct {
		Tag    string `json:"tag_name"`
		URL    string `json:"html_url"`
		Assets []struct {
			Name string `json:"name"`
			URL  string `json:"browser_download_url"`
		} `json:"assets"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxAnswer)).Decode(&body); err != nil {
		return nil, "", "", errCheckRead.With()
	}
	latest = Tag(body.Tag)
	if !IsRelease(latest) {
		return nil, "", "", errCheckRead.With()
	}
	if strings.HasPrefix(body.URL, "https://") { // it's linked from Settings: nothing but a web address
		page = body.URL
	}
	var r release
	r.version = latest
	have := map[string]string{}
	for _, a := range body.Assets {
		have[a.Name] = a.URL
	}
	r.file = asset{u.fileName(), have[u.fileName()]}
	r.sums = asset{"SHA256SUMS", have["SHA256SUMS"]}
	r.sig = asset{"SHA256SUMS.sig", have["SHA256SUMS.sig"]}
	if r.file.URL == "" || r.sums.URL == "" || r.sig.URL == "" {
		return nil, latest, page, nil
	}
	return &r, latest, page, nil
}

// writable is whether a file can be made in the folder of the program that runs: the update is put there.
func (u *Updater) writable() bool {
	exe, err := u.exePath()
	if err != nil {
		return false
	}
	f, err := os.CreateTemp(filepath.Dir(exe), ".ericscastle-write-*")
	if err != nil {
		return false
	}
	f.Close()
	os.Remove(f.Name())
	return true
}

// exePath is where the running program is, with symbolic links resolved: the file the update replaces.
func (u *Updater) exePath() (string, error) {
	exe := u.opts.Exe
	if exe == "" {
		var err error
		if exe, err = os.Executable(); err != nil {
			return "", errNoExe.With()
		}
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	return exe, nil
}
