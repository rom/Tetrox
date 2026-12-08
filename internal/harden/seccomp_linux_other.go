//go:build linux && !amd64 && !arm64

package harden

const (
	auditArch  = 0
	sysSeccomp = 0
	sysClone   = 0
	blockX32   = false
)

var deniedSyscalls []denied
