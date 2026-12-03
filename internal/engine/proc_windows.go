package engine

import (
	"os"
	"os/exec"
	"syscall"
)

// createNoWindow is CREATE_NO_WINDOW: the engine, a console program, gets no console window of its own.
const createNoWindow = 0x08000000

func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
}

// isExecutable: Windows has no executable bit; starting the program is the test.
func isExecutable(fi os.FileInfo) bool { return true }
