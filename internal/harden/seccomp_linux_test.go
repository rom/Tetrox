//go:build linux

package harden

import (
	"syscall"
	"testing"
)

// run interprets the subset of classic BPF used by buildFilter.
func run(prog []syscall.SockFilter, arch, nr, arg0 uint32) uint32 {
	var acc uint32
	for pc := 0; pc < len(prog); pc++ {
		in := prog[pc]
		switch in.Code {
		case bpfLdWAbs:
			switch in.K {
			case offNr:
				acc = nr
			case offArch:
				acc = arch
			case offArg0Low:
				acc = arg0
			}
		case bpfJeqK:
			if acc == in.K {
				pc += int(in.Jt)
			} else {
				pc += int(in.Jf)
			}
		case bpfJsetK:
			if acc&in.K != 0 {
				pc += int(in.Jt)
			} else {
				pc += int(in.Jf)
			}
		case bpfRetK:
			return in.K
		}
	}
	panic("fell off program")
}

func TestFilter(t *testing.T) {
	deny := []denied{{59, syscall.EPERM}, {435, syscall.ENOSYS}}
	p := buildFilter(0xC000003E, deny, 56, true)
	if len(p) > 4096 {
		t.Fatal("program too long")
	}
	cases := []struct {
		arch, nr, arg uint32
		want          uint32
	}{
		{0xC000003E, 0, 0, seccompRetAllow},                                   // read
		{0xC000003E, 59, 0, seccompRetErrno | uint32(syscall.EPERM)},          // execve
		{0xC000003E, 435, 0, seccompRetErrno | uint32(syscall.ENOSYS)},        // clone3
		{0xC000003E, 56, 0x003d0f00, seccompRetAllow},                         // thread clone
		{0xC000003E, 56, 0x10000000, seccompRetErrno | uint32(syscall.EPERM)}, // CLONE_NEWUSER
		{0xC000003E, 0x40000000 | 59, 0, seccompRetErrno | uint32(syscall.ENOSYS)},
		{0x40000003, 1, 0, seccompRetKillProcess}, // i386 ABI
	}
	for _, c := range cases {
		if got := run(p, c.arch, c.nr, c.arg); got != c.want {
			t.Errorf("arch %#x nr %d arg %#x: got %#x want %#x", c.arch, c.nr, c.arg, got, c.want)
		}
	}
}

func TestDenyListSane(t *testing.T) {
	seen := map[uint32]bool{}
	for _, d := range deniedSyscalls {
		if seen[d.nr] {
			t.Errorf("duplicate syscall %d", d.nr)
		}
		seen[d.nr] = true
		if d.nr == sysClone {
			t.Error("clone must not be denied outright")
		}
	}
}
