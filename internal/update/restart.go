package update

import (
	"os"
	"strings"
)

// start is how a program is started (restart_other.go, restart_windows.go); a variable so a test can stand in.
var start = startProcess

// Restart starts the program that Install put in place, with the same arguments as this one, and the environment
// variable EnvUpdated set to the version this one is. On Linux and the Mac it replaces this process (it returns only
// when that fails); on Windows it starts a new process in the same console and returns, and the caller then exits.
// If the new file can't be started the old one is put back and started the same way; an error is returned only
// when neither could be.
func (u *Updater) Restart(args []string) error {
	u.mu.Lock()
	sw := u.swapped
	u.mu.Unlock()
	if sw == nil {
		return errNoUpdate.With()
	}
	env := restartEnv(u.opts.Version)
	if err := start(sw.exe, args, env); err == nil {
		return nil
	}
	// the new file won't start: back to the old one
	if err := os.Remove(sw.exe); err != nil {
		return errSwap.With()
	}
	if err := renameRetry(sw.old, sw.exe); err != nil {
		return errSwapStuck.With("path", sw.old)
	}
	u.mu.Lock()
	u.swapped = nil
	u.mu.Unlock()
	if err := start(sw.exe, args, env); err != nil {
		return errSwap.With()
	}
	return nil
}

// restartEnv is this process's environment with EnvUpdated set to the version it is leaving.
func restartEnv(from string) []string {
	var env []string
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, EnvUpdated+"=") {
			env = append(env, kv)
		}
	}
	return append(env, EnvUpdated+"="+from)
}
