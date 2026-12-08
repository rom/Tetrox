//go:build linux

package harden

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/user"
	"runtime"
	"strconv"
	"syscall"
	"time"
	"unsafe"
)

// prctl options (linux/prctl.h).
const (
	prSetDumpable         = 4
	prCapBSetDrop         = 24
	prSetNoNewPrivs       = 38
	prCapAmbient          = 47
	prCapAmbientClearAll  = 4
	linuxCapabilityV3     = 0x20080522
	sysLandlockCreate     = 444 // identical on all architectures
	sysLandlockAddRule    = 445
	sysLandlockRestrict   = 446
	landlockCreateVersion = 1 << 0
	landlockRulePathBelow = 1
	oPath                 = 0x200000 // O_PATH (generic value; amd64, arm64)
)

// Landlock filesystem access rights (linux/landlock.h).
const (
	llExecute    = 1 << 0
	llWriteFile  = 1 << 1
	llReadFile   = 1 << 2
	llReadDir    = 1 << 3
	llRemoveDir  = 1 << 4
	llRemoveFile = 1 << 5
	llMakeChar   = 1 << 6
	llMakeDir    = 1 << 7
	llMakeReg    = 1 << 8
	llMakeSock   = 1 << 9
	llMakeFifo   = 1 << 10
	llMakeBlock  = 1 << 11
	llMakeSym    = 1 << 12
	llRefer      = 1 << 13 // ABI 2
	llTruncate   = 1 << 14 // ABI 3
	llIoctlDev   = 1 << 15 // ABI 5

	llNetBindTCP    = 1 << 0 // ABI 4
	llNetConnectTCP = 1 << 1

	llScopeAbstractUnix = 1 << 0 // ABI 6
	llScopeSignal       = 1 << 1
)

type landlockRulesetAttr struct {
	handledAccessFS  uint64
	handledAccessNet uint64
	scoped           uint64
}

// landlock_path_beneath_attr is packed: u64 + s32 = 12 bytes.
type landlockPathBeneathAttr [12]byte

func pathBeneath(access uint64, fd int) landlockPathBeneathAttr {
	var a landlockPathBeneathAttr
	*(*uint64)(unsafe.Pointer(&a[0])) = access
	*(*int32)(unsafe.Pointer(&a[8])) = int32(fd)
	return a
}

func allThreadsPrctl(option, arg2 uintptr) error {
	_, _, e := syscall.AllThreadsSyscall6(syscall.SYS_PRCTL, option, arg2, 0, 0, 0, 0)
	if e != 0 {
		return e
	}
	return nil
}

// Apply applies the requested protections to the whole process.
func Apply(o Options, log *slog.Logger) (Report, error) {
	var rep Report
	// Make sure lazily loaded runtime state that reads files (the local
	// time zone) is initialised before file access is restricted.
	time.Now().Zone()

	if runtime.GOOS != "linux" {
		return rep, nil
	}
	if (o.Landlock || o.Seccomp) && !o.NoNewPrivs {
		log.Warn("no_new_privs is required by landlock/seccomp; enabling it")
		o.NoNewPrivs = true
	}

	isRoot := os.Geteuid() == 0
	if o.DropCapabilities && isRoot {
		// Shrinking the bounding set needs CAP_SETPCAP, so do it while
		// still root.
		if err := dropBoundingSet(); err != nil {
			return rep, fmt.Errorf("drop capability bounding set: %w", err)
		}
	}
	if o.User != "" && isRoot {
		if err := switchUser(o.User, o.Group); err != nil {
			return rep, fmt.Errorf("switch to user %q: %w", o.User, err)
		}
	} else if o.User != "" {
		log.Debug("not running as root, ignoring user switch", "user", o.User)
	}
	if u, err := user.LookupId(strconv.Itoa(os.Geteuid())); err == nil {
		rep.User = u.Username
	} else {
		rep.User = strconv.Itoa(os.Geteuid())
	}
	if isRoot && os.Geteuid() == 0 {
		log.Warn("running as root; set security.user (-user) to drop privileges")
	}

	if o.NoNewPrivs {
		if err := allThreadsPrctl(prSetNoNewPrivs, 1); err != nil {
			return rep, notSupported("PR_SET_NO_NEW_PRIVS", err)
		}
		rep.NoNewPrivs = true
	}
	// Disallow ptrace attach by same-uid processes and core dumps.
	_ = allThreadsPrctl(prSetDumpable, 0)

	if o.DropCapabilities {
		if err := dropAllCaps(); err != nil {
			return rep, fmt.Errorf("drop capabilities: %w", err)
		}
		rep.CapsDropped = true
	}

	if o.Landlock {
		abi, net, err := applyLandlock(o, log)
		switch {
		case errors.Is(err, syscall.ENOSYS), errors.Is(err, syscall.EOPNOTSUPP):
			log.Warn("landlock not available on this kernel; continuing without it")
		case err != nil:
			return rep, fmt.Errorf("landlock: %w", err)
		default:
			rep.LandlockABI, rep.LandlockNet = abi, net
		}
	}

	if o.Seccomp {
		n, err := installSeccomp()
		if err != nil {
			return rep, fmt.Errorf("seccomp: %w", err)
		}
		rep.SeccompRules = n
	}
	return rep, nil
}

func notSupported(what string, err error) error {
	if errors.Is(err, syscall.ENOTSUP) {
		return fmt.Errorf("%s: %w (binary must be built with CGO_ENABLED=0)", what, err)
	}
	return fmt.Errorf("%s: %w", what, err)
}

func switchUser(name, group string) error {
	u, err := user.Lookup(name)
	if err != nil {
		return err
	}
	uid, err := strconv.Atoi(u.Uid)
	if err != nil {
		return err
	}
	gid, err := strconv.Atoi(u.Gid)
	if err != nil {
		return err
	}
	if group != "" {
		g, err := user.LookupGroup(group)
		if err != nil {
			return err
		}
		if gid, err = strconv.Atoi(g.Gid); err != nil {
			return err
		}
	}
	if uid == 0 {
		return errors.New("refusing to 'switch' to uid 0")
	}
	// The syscall package applies these to all threads (Go >= 1.16).
	if err := syscall.Setgroups(nil); err != nil {
		return err
	}
	if err := syscall.Setgid(gid); err != nil {
		return err
	}
	if err := syscall.Setuid(uid); err != nil {
		return err
	}
	if syscall.Setuid(0) == nil {
		return errors.New("could regain root after dropping privileges")
	}
	return nil
}

func dropBoundingSet() error {
	for c := uintptr(0); c < 64; c++ {
		if err := allThreadsPrctl(prCapBSetDrop, c); err != nil {
			if errors.Is(err, syscall.EINVAL) { // past the last capability
				return nil
			}
			return notSupported("PR_CAPBSET_DROP", err)
		}
	}
	return nil
}

type capHeader struct {
	version uint32
	pid     int32
}

type capData struct {
	effective, permitted, inheritable uint32
}

// dropAllCaps clears ambient, effective, permitted and inheritable
// capabilities on every thread. Clearing the bounding set requires
// CAP_SETPCAP, so it is attempted but EPERM is tolerated (systemd's
// CapabilityBoundingSet= already limits it).
func dropAllCaps() error {
	if err := allThreadsPrctl(prCapAmbient, prCapAmbientClearAll); err != nil && !errors.Is(err, syscall.EINVAL) {
		return notSupported("PR_CAP_AMBIENT_CLEAR_ALL", err)
	}
	if err := dropBoundingSet(); err != nil && !errors.Is(err, syscall.EPERM) {
		return err
	}
	hdr := capHeader{version: linuxCapabilityV3}
	data := [2]capData{}
	_, _, e := syscall.AllThreadsSyscall(syscall.SYS_CAPSET,
		uintptr(unsafe.Pointer(&hdr)), uintptr(unsafe.Pointer(&data[0])), 0)
	runtime.KeepAlive(&hdr)
	runtime.KeepAlive(&data)
	if e != 0 {
		return notSupported("capset", e)
	}
	return nil
}

// CurrentCaps returns the effective and permitted capability masks of the
// calling thread (for tests and diagnostics).
func CurrentCaps() (effective, permitted uint64, err error) {
	hdr := capHeader{version: linuxCapabilityV3}
	data := [2]capData{}
	_, _, e := syscall.RawSyscall(syscall.SYS_CAPGET, uintptr(unsafe.Pointer(&hdr)), uintptr(unsafe.Pointer(&data[0])), 0)
	if e != 0 {
		return 0, 0, e
	}
	effective = uint64(data[0].effective) | uint64(data[1].effective)<<32
	permitted = uint64(data[0].permitted) | uint64(data[1].permitted)<<32
	return effective, permitted, nil
}

// LandlockABI returns the kernel's Landlock ABI version (0 if unsupported).
func LandlockABI() int {
	v, _, e := syscall.Syscall(sysLandlockCreate, 0, 0, landlockCreateVersion)
	if e != 0 {
		return 0
	}
	return int(v)
}

func applyLandlock(o Options, log *slog.Logger) (abi int, netRestricted bool, err error) {
	v, _, e := syscall.Syscall(sysLandlockCreate, 0, 0, landlockCreateVersion)
	if e != 0 {
		return 0, false, e
	}
	abi = int(v)

	var handled uint64 = llExecute | llWriteFile | llReadFile | llReadDir | llRemoveDir | llRemoveFile |
		llMakeChar | llMakeDir | llMakeReg | llMakeSock | llMakeFifo | llMakeBlock | llMakeSym
	if abi >= 2 {
		handled |= llRefer
	}
	if abi >= 3 {
		handled |= llTruncate
	}
	if abi >= 5 {
		handled |= llIoctlDev
	}
	attr := landlockRulesetAttr{handledAccessFS: handled}
	size := uintptr(8)
	if abi >= 4 {
		// Handle TCP bind/connect without adding any rule: after this
		// point the process can neither open new listeners nor make
		// outbound connections. Existing listeners keep working.
		attr.handledAccessNet = llNetBindTCP | llNetConnectTCP
		size = 16
		netRestricted = true
	}
	if abi >= 6 {
		attr.scoped = llScopeAbstractUnix | llScopeSignal
		size = 24
	}
	rfd, _, e := syscall.Syscall(sysLandlockCreate, uintptr(unsafe.Pointer(&attr)), size, 0)
	runtime.KeepAlive(&attr)
	if e != 0 {
		return abi, false, fmt.Errorf("landlock_create_ruleset: %w", e)
	}
	defer syscall.Close(int(rfd))

	readFile := uint64(llReadFile)
	readDir := uint64(llReadFile | llReadDir)
	rwDir := uint64(llReadFile|llReadDir|llWriteFile|llMakeReg|llRemoveFile) | (handled & llTruncate)

	add := func(path string, dirAccess, fileAccess uint64) error {
		fd, err := syscall.Open(path, oPath|syscall.O_CLOEXEC, 0)
		if err != nil {
			if errors.Is(err, syscall.ENOENT) {
				log.Debug("landlock: path does not exist, skipping", "path", path)
				return nil
			}
			if errors.Is(err, syscall.EACCES) {
				log.Warn("landlock: path not accessible, access will be denied", "path", path, "err", err)
				return nil
			}
			return fmt.Errorf("open %s: %w", path, err)
		}
		defer syscall.Close(fd)
		var st syscall.Stat_t
		if err := syscall.Fstat(fd, &st); err != nil {
			return err
		}
		access := fileAccess
		if st.Mode&syscall.S_IFMT == syscall.S_IFDIR {
			access = dirAccess
		}
		rule := pathBeneath(access&handled, fd)
		_, _, e := syscall.Syscall6(sysLandlockAddRule, rfd, landlockRulePathBelow, uintptr(unsafe.Pointer(&rule)), 0, 0, 0)
		runtime.KeepAlive(&rule)
		if e != 0 {
			return fmt.Errorf("landlock_add_rule %s: %w", path, e)
		}
		return nil
	}
	for _, p := range o.ReadOnlyPaths {
		if p == "" {
			continue
		}
		if err := add(p, readDir, readFile); err != nil {
			return abi, false, err
		}
	}
	for _, p := range o.ReadWritePaths {
		if p == "" {
			continue
		}
		if err := add(p, rwDir, readFile|llWriteFile|(handled&llTruncate)); err != nil {
			return abi, false, err
		}
	}
	if _, _, e := syscall.AllThreadsSyscall(sysLandlockRestrict, rfd, 0, 0); e != 0 {
		return abi, false, notSupported("landlock_restrict_self", e)
	}
	return abi, netRestricted, nil
}
