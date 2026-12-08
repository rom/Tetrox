// Package harden applies in-process sandboxing on Linux after the server has
// opened its listening sockets:
//
//   - optional switch to an unprivileged user/group (when started as root)
//   - PR_SET_NO_NEW_PRIVS and PR_SET_DUMPABLE=0
//   - dropping every Linux capability (bounding, ambient, effective,
//     permitted, inheritable)
//   - Landlock: read-only access to configuration/TLS paths, read-write
//     access to the data directory, nothing else; on kernels with Landlock
//     ABI >= 4 all further TCP bind() and connect() calls are denied too
//   - a seccomp-BPF filter denying syscalls a game server never needs
//     (exec, ptrace, mount, module loading, bpf, namespaces, ...)
//
// Every step is applied to all OS threads of the Go process using
// syscall.AllThreadsSyscall, which requires a binary built with
// CGO_ENABLED=0. On other platforms Apply is a no-op.
package harden

import "log/slog"

// Options selects which protections to apply.
type Options struct {
	NoNewPrivs       bool
	DropCapabilities bool
	Landlock         bool
	Seccomp          bool

	User  string // switch to this user if running as root ("" = don't)
	Group string // optional group, defaults to the user's primary group

	ReadOnlyPaths  []string // files or directories that may be read
	ReadWritePaths []string // directories that may be read and written
}

// Report describes what was actually applied.
type Report struct {
	User         string
	NoNewPrivs   bool
	CapsDropped  bool
	LandlockABI  int  // 0 = not applied
	LandlockNet  bool // TCP bind/connect restricted
	SeccompRules int  // number of denied syscalls, 0 = not applied
}

// LogValue implements slog.LogValuer.
func (r Report) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("user", r.User),
		slog.Bool("no_new_privs", r.NoNewPrivs),
		slog.Bool("caps_dropped", r.CapsDropped),
		slog.Int("landlock_abi", r.LandlockABI),
		slog.Bool("landlock_net", r.LandlockNet),
		slog.Int("seccomp_denied_syscalls", r.SeccompRules),
	)
}
