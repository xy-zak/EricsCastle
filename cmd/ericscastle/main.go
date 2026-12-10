// Command ericscastle runs Eric's Castle: a local server for the chess
// library, opened in the default browser.
package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
	_ "time/tzdata" // the browser's time zone for Progress, also where the OS has no zone files (Windows)

	"ericscastle/internal/engine"
	"ericscastle/internal/index"
	"ericscastle/internal/openings"
	"ericscastle/internal/server"
	"ericscastle/internal/store"
)

var version = "dev"

func main() {
	port := flag.Int("port", 8484, "port to listen on (tries the next few if busy)")
	dataDir := flag.String("data", "", "data folder (default: \"data\" next to the program)")
	noBrowser := flag.Bool("no-browser", false, "don't open the app in a browser on start")
	var allow []string
	flag.Func("allow-host", "also answer to this `name` or address, for a proxy such as Tailscale serve (repeatable, or comma-separated)", func(v string) error {
		for _, n := range strings.Split(v, ",") {
			h, err := allowedHost(n)
			if err != nil {
				return err
			}
			if h != "" {
				allow = append(allow, h)
			}
		}
		return nil
	})
	flag.Parse()

	if err := run(*port, *dataDir, !*noBrowser, allow); err != nil {
		fmt.Fprintln(os.Stderr, "\nericscastle:", err)
		if runtime.GOOS == "windows" {
			// Keep a double-clicked console window open long enough to read.
			fmt.Fprintln(os.Stderr, "Press Enter to close.")
			bufio.NewReader(os.Stdin).ReadString('\n')
		}
		os.Exit(1)
	}
}

// defaultDataDir puts data next to the executable so double-clicking works
// regardless of the working directory. `go run` builds into a temp folder,
// so in that case the current directory is used instead.
func defaultDataDir() string {
	exe, err := os.Executable()
	if err == nil {
		if real, err := filepath.EvalSymlinks(exe); err == nil {
			exe = real
		}
		dir := filepath.Dir(exe)
		if !strings.Contains(dir, string(filepath.Separator)+"go-build") {
			return filepath.Join(dir, "data")
		}
	}
	return "data"
}

// allowedHost reads one --allow-host value: a name or address, with or without a port; a pasted URL gives its host.
func allowedHost(v string) (string, error) {
	v = strings.TrimSpace(v)
	if strings.Contains(v, "://") {
		u, err := url.Parse(v)
		if err != nil || u.Host == "" {
			return "", fmt.Errorf("--allow-host %q: not a name, an address or a URL", v)
		}
		v = u.Host
	}
	if strings.ContainsAny(v, "/ ") {
		return "", fmt.Errorf("--allow-host %q: give just the name, such as zak-pi.example.ts.net", v)
	}
	return v, nil
}

// listen binds to the loopback address only: Eric's Castle has one user, on
// this computer, and nothing on the network needs to reach it.
func listen(port int) (net.Listener, int, error) {
	var lastErr error
	for p := port; p < port+10; p++ {
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", p))
		if err == nil {
			return ln, p, nil
		}
		lastErr = err
	}
	return nil, 0, fmt.Errorf("no free port between %d and %d: %w", port, port+9, lastErr)
}

func run(port int, dataDir string, openBrowser bool, allow []string) error {
	if dataDir == "" {
		dataDir = defaultDataDir()
	}
	st, err := store.Open(dataDir)
	if err != nil {
		return fmt.Errorf("opening data folder: %w", err)
	}
	// deleted games are kept 30 days; older ones go at start
	trashN := 0
	if n, err := st.PurgeTrash(time.Now().Add(-store.TrashKeep)); err != nil {
		fmt.Fprintf(os.Stderr, "  Couldn't empty old trash: %v\n", err)
	} else {
		trashN = n
	}
	if _, err := st.PurgeStudyTrash(time.Now().Add(-store.TrashKeep)); err != nil {
		fmt.Fprintf(os.Stderr, "  Couldn't empty old deleted studies: %v\n", err)
	}
	go openings.Warm() // ~0.2 s on a Raspberry Pi; the first game opened shouldn't wait for it
	idx := index.New(st)
	if err := idx.Load(); err != nil {
		return fmt.Errorf("reading the games folder: %w", err)
	}
	ln, port, err := listen(port)
	if err != nil {
		return err
	}
	// The engine tells every open window when its status changes. It may do so from its first moment, before the
	// server exists, so the server is looked up as it is called.
	var srvp atomic.Pointer[server.Server]
	set := st.Settings()
	eng := engine.New(st.EngineDir(), engine.Options{
		Threads:      set.EngineThreads,
		HashMB:       set.EngineHash,
		DownloadBase: os.Getenv("ERICSCASTLE_DOWNLOAD_BASE"), // development and tests: a local copy of the release
		OnStatus: func(es engine.Status) {
			if s := srvp.Load(); s != nil {
				s.EngineStatus(es)
			}
		},
	})
	defer eng.Close() // quit the engine processes (and a download) before the program ends
	srv := server.New(st, idx, eng, version)
	srv.AllowHosts(allow...)
	srv.UseSites(server.Sites{ // tests: fakes of Lichess, Chess.com, the explorer, the tablebase and Wikibooks; "" is the real sites
		Lichess:   os.Getenv("ERICSCASTLE_LICHESS_URL"),
		ChessCom:  os.Getenv("ERICSCASTLE_CHESSCOM_URL"),
		Explorer:  os.Getenv("ERICSCASTLE_EXPLORER_URL"),
		Tablebase: os.Getenv("ERICSCASTLE_TABLEBASE_URL"),
		Wikibooks: os.Getenv("ERICSCASTLE_WIKIBOOKS_URL"),
	})
	srv.StartLive() // the Lichess event stream, if signed in: it keeps the fair-play lock current
	srvp.Store(srv)
	srv.AutoAnalyseAll() // every game without an analysis, newest first, if auto-analyse is on and the engine is ready
	httpSrv := &http.Server{Handler: srv, ReadHeaderTimeout: 10 * time.Second}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// The index watches games/ until the server has stopped, then saves.
	idxCtx, stopIndex := context.WithCancel(context.Background())
	idxDone := make(chan struct{})
	go func() {
		defer close(idxDone)
		idx.Run(idxCtx, 2*time.Second, func(format string, a ...any) {
			fmt.Fprintf(os.Stderr, "  "+format+"\n", a...)
		})
	}()
	defer func() {
		stopIndex()
		<-idxDone
	}()

	url := fmt.Sprintf("http://localhost:%d/", port)
	fmt.Printf("\n  ERIC'S CASTLE %s\n\n", version)
	fmt.Printf("  Open           %s\n", url)
	if len(allow) > 0 {
		fmt.Printf("  Also answers   %s (through a proxy on this computer)\n", strings.Join(allow, ", "))
	}
	fmt.Printf("  Data folder    %s\n", st.Root())
	fmt.Printf("  Games          %d\n", idx.Len())
	if trashN > 0 {
		fmt.Printf("  Trash          %d old deleted games removed\n", trashN)
	}
	fmt.Printf("  Engine         %s\n\n", engineLine(eng.Status()))
	fmt.Printf("  Press Ctrl+C or close this window to stop.\n\n")

	errc := make(chan error, 1)
	go func() { errc <- httpSrv.Serve(ln) }()
	if err := srv.StartAutoSync(); err != nil { // the players synced when the app starts, now the index is loaded
		fmt.Fprintf(os.Stderr, "  Couldn't start the syncs: %v\n", err)
	}
	if openBrowser {
		go func() {
			time.Sleep(300 * time.Millisecond)
			if err := server.OpenInOS(url); err != nil {
				fmt.Printf("  Couldn't open a browser (%v): open %s yourself.\n", err, url)
			}
		}()
	}

	select {
	case err := <-errc:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
	}
	fmt.Println("  Shutting down...")
	srv.Close() // a sync (saving where it got to), the analysis queue and the WebSockets first: Shutdown doesn't wait for them
	shutCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(shutCtx)
	return nil
}

// engineLine is the banner's word on the engine.
func engineLine(es engine.Status) string {
	switch es.State {
	case "ready":
		if es.Custom {
			return es.Name + " (your own: " + es.Path + ")"
		}
		return es.Name
	case "broken":
		return "can't be used: " + es.Error
	}
	return "not installed — the app will offer to download it"
}
