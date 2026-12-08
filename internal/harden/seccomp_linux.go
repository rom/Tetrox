//go:build linux

package harden

import (
	"errors"
	"runtime"
	"syscall"
	"unsafe"
)

// Classic BPF opcodes and seccomp constants.
const (
	bpfLdWAbs  = 0x20 // BPF_LD | BPF_W | BPF_ABS
	bpfJeqK    = 0x15 // BPF_JMP | BPF_JEQ | BPF_K
	bpfJsetK   = 0x45 // BPF_JMP | BPF_JSET | BPF_K
	bpfRetK    = 0x06 // BPF_RET | BPF_K
	offNr      = 0
	offArch    = 4
	offArg0Low = 16 // little-endian low 32 bits of args[0]

	seccompRetKillProcess = 0x80000000
	seccompRetErrno       = 0x00050000
	seccompRetAllow       = 0x7fff0000

	seccompSetModeFilter = 1
	seccompFlagTsync     = 1
	x32SyscallBit        = 0x40000000
	cloneNamespaceFlags  = 0x7E020000 // CLONE_NEWNS|NEWCGROUP|NEWUTS|NEWIPC|NEWUSER|NEWPID|NEWNET
)

// denied is one syscall the filter rejects, with the errno returned.
type denied struct {
	nr    uint32
	errno syscall.Errno
}

func stmt(code uint16, k uint32) syscall.SockFilter {
	return syscall.SockFilter{Code: code, K: k}
}

func jump(code uint16, k uint32, jt, jf uint8) syscall.SockFilter {
	return syscall.SockFilter{Code: code, Jt: jt, Jf: jf, K: k}
}

// buildFilter returns a seccomp program that:
//   - kills the process on a foreign architecture (defeats ABI confusion),
//   - rejects x32 syscalls on amd64,
//   - returns an errno for every syscall in deny,
//   - rejects clone() calls that create namespaces,
//   - allows everything else.
func buildFilter(arch uint32, deny []denied, cloneNr uint32, blockX32 bool) []syscall.SockFilter {
	p := []syscall.SockFilter{
		stmt(bpfLdWAbs, offArch),
		jump(bpfJeqK, arch, 1, 0),
		stmt(bpfRetK, seccompRetKillProcess),
		stmt(bpfLdWAbs, offNr),
	}
	if blockX32 {
		p = append(p,
			jump(bpfJsetK, x32SyscallBit, 0, 1),
			stmt(bpfRetK, seccompRetErrno|uint32(syscall.ENOSYS)),
		)
	}
	for _, d := range deny {
		p = append(p,
			jump(bpfJeqK, d.nr, 0, 1),
			stmt(bpfRetK, seccompRetErrno|uint32(d.errno)),
		)
	}
	p = append(p,
		jump(bpfJeqK, cloneNr, 0, 3),
		stmt(bpfLdWAbs, offArg0Low),
		jump(bpfJsetK, cloneNamespaceFlags, 0, 1),
		stmt(bpfRetK, seccompRetErrno|uint32(syscall.EPERM)),
		stmt(bpfRetK, seccompRetAllow),
	)
	return p
}

func installSeccomp() (int, error) {
	if auditArch == 0 {
		return 0, errors.New("seccomp filter not available for " + runtime.GOARCH)
	}
	prog := buildFilter(auditArch, deniedSyscalls, sysClone, blockX32)
	fprog := syscall.SockFprog{Len: uint16(len(prog)), Filter: &prog[0]}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	// TSYNC applies the filter to every thread of the process atomically.
	r, _, e := syscall.RawSyscall(sysSeccomp, seccompSetModeFilter, seccompFlagTsync, uintptr(unsafe.Pointer(&fprog)))
	runtime.KeepAlive(prog)
	if e != 0 {
		return 0, e
	}
	if r != 0 {
		return 0, errors.New("seccomp TSYNC failed: a thread has an incompatible filter")
	}
	return len(deniedSyscalls), nil
}
