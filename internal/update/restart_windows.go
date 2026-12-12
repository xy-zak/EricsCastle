package update

import (
	"os"
	"os/exec"
)

// startProcess runs exe as a new process in the same console, with this one's input and output, and returns: the caller
// then exits, and the new program carries on in the window.
func startProcess(exe string, args, env []string) error {
	cmd := exec.Command(exe, args[1:]...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	cmd.Env = env
	return cmd.Start()
}
