//go:build !windows

package update

import "syscall"

// startProcess replaces this process with exe: the same process, in the same terminal window. It returns only on failure.
func startProcess(exe string, args, env []string) error {
	return syscall.Exec(exe, args, env)
}
