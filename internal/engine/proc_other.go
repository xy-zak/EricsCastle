//go:build !windows

package engine

import (
	"os"
	"os/exec"
)

func hideWindow(cmd *exec.Cmd) {}

func isExecutable(fi os.FileInfo) bool { return fi.Mode()&0o111 != 0 }
