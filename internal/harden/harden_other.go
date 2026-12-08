//go:build !linux

package harden

import "log/slog"

// Apply is a no-op on non-Linux platforms.
func Apply(o Options, log *slog.Logger) (Report, error) {
	log.Warn("process hardening (landlock, seccomp, capabilities) is only available on Linux")
	return Report{}, nil
}

// LandlockABI always returns 0 on non-Linux platforms.
func LandlockABI() int { return 0 }
