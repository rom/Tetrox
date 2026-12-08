// Command tetrox serves the Tetrox falling-block puzzle game.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"github.com/rom/tetrox/internal/config"
	"github.com/rom/tetrox/internal/harden"
	"github.com/rom/tetrox/internal/scores"
	"github.com/rom/tetrox/internal/server"
	"github.com/rom/tetrox/internal/session"
	"github.com/rom/tetrox/web"
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "tetrox:", err)
		os.Exit(1)
	}
}

func newLogger(c config.LogConfig) *slog.Logger {
	var lvl slog.Level
	_ = lvl.UnmarshalText([]byte(c.Level))
	opts := &slog.HandlerOptions{Level: lvl}
	if c.Format == "json" {
		return slog.New(slog.NewJSONHandler(os.Stderr, opts))
	}
	return slog.New(slog.NewTextHandler(os.Stderr, opts))
}

func run(args []string) error {
	cfg, opts, err := config.Parse("tetrox", args, os.Stderr)
	if errors.Is(err, flag.ErrHelp) {
		return nil
	}
	if err != nil {
		return err
	}
	if opts.Version {
		fmt.Println("tetrox", version)
		return nil
	}
	if err := cfg.Validate(); err != nil {
		return fmt.Errorf("invalid configuration:\n%w", err)
	}
	if opts.DumpConfig {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(cfg)
	}
	if opts.CheckConfig {
		fmt.Println("configuration OK")
		return nil
	}

	log := newLogger(cfg.Log)
	log.Info("starting tetrox", "version", version, "config", opts.ConfigPath)

	if err := os.MkdirAll(cfg.Storage.DataDir, 0o750); err != nil {
		return fmt.Errorf("data dir: %w", err)
	}
	store, err := scores.Open(cfg.Storage.ScoresPath(), cfg.Game.TopN)
	if err != nil {
		return fmt.Errorf("open scores: %w", err)
	}

	var secret []byte
	if f := cfg.Security.SessionSecretFile; f != "" {
		b, err := os.ReadFile(f)
		if err != nil {
			return fmt.Errorf("session secret: %w", err)
		}
		secret = []byte(strings.TrimSpace(string(b)))
		if len(secret) < 16 {
			return errors.New("session secret must be at least 16 bytes")
		}
	}
	sessions, err := session.NewManager(secret, cfg.Game.SessionMaxAge.Duration)
	if err != nil {
		return err
	}

	srv, err := server.New(cfg, log, store, sessions, web.FS, version)
	if err != nil {
		return err
	}

	var certs *server.CertReloader
	if cfg.TLS.Enabled() {
		if certs, err = server.NewCertReloader(cfg.TLS.Cert, cfg.TLS.Key); err != nil {
			return fmt.Errorf("load TLS certificate: %w", err)
		}
	}

	// Bind all sockets before dropping privileges, so that ports < 1024
	// work and no further bind() is needed later.
	mainAddr := net.JoinHostPort(cfg.Server.Listen, strconv.Itoa(cfg.Server.Port))
	mainLn, err := net.Listen("tcp", mainAddr)
	if err != nil {
		return err
	}
	var redirLn net.Listener
	if certs != nil && cfg.Server.HTTPRedirectPort > 0 {
		addr := net.JoinHostPort(cfg.Server.Listen, strconv.Itoa(cfg.Server.HTTPRedirectPort))
		if redirLn, err = net.Listen("tcp", addr); err != nil {
			return err
		}
	}

	rep, err := harden.Apply(hardenOptions(cfg), log)
	if err != nil {
		return fmt.Errorf("hardening failed (disable individual protections with -landlock=false, -seccomp=false, -drop-caps=false): %w", err)
	}
	log.Info("sandbox applied", "sandbox", rep)

	mainSrv := server.HTTPServer(cfg, srv.Handler(), log)
	servers := []*http.Server{mainSrv}
	errc := make(chan error, 2)
	scheme := "http"
	if certs != nil {
		scheme = "https"
		mainSrv.TLSConfig = server.TLSConfig(cfg.TLS, certs)
		go func() { errc <- mainSrv.ServeTLS(mainLn, "", "") }()
	} else {
		go func() { errc <- mainSrv.Serve(mainLn) }()
	}
	log.Info("listening", "addr", mainLn.Addr().String(), "scheme", scheme)
	if redirLn != nil {
		rs := server.HTTPServer(cfg, server.RedirectHandler(cfg, log), log)
		servers = append(servers, rs)
		go func() { errc <- rs.Serve(redirLn) }()
		log.Info("redirecting HTTP to HTTPS", "addr", redirLn.Addr().String())
	}

	sigs := make(chan os.Signal, 4)
	signal.Notify(sigs, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	for {
		select {
		case err := <-errc:
			if errors.Is(err, http.ErrServerClosed) {
				return nil
			}
			return err
		case sig := <-sigs:
			if sig == syscall.SIGHUP {
				if certs == nil {
					log.Info("SIGHUP received; nothing to reload (TLS disabled)")
					continue
				}
				if err := certs.Reload(); err != nil {
					log.Error("TLS certificate reload failed; keeping the old certificate", "err", err)
				} else {
					log.Info("TLS certificate reloaded")
				}
				continue
			}
			log.Info("shutting down", "signal", sig.String())
			ctx, cancel := context.WithTimeout(context.Background(), cfg.Server.ShutdownTimeout.Duration)
			for _, s := range servers {
				_ = s.Shutdown(ctx)
			}
			cancel()
			return nil
		}
	}
}

// hardenOptions derives the sandbox policy from the configuration: read-only
// access to TLS material and the ACME webroot, read-write access to the data
// directory, nothing else.
func hardenOptions(cfg *config.Config) harden.Options {
	sec := cfg.Security
	o := harden.Options{
		NoNewPrivs:       sec.NoNewPrivs,
		DropCapabilities: sec.DropCapabilities,
		Landlock:         sec.Landlock,
		Seccomp:          sec.Seccomp,
		User:             sec.User,
		Group:            sec.Group,
	}
	ro := map[string]bool{}
	addDir := func(p string) {
		if p == "" {
			return
		}
		if abs, err := filepath.Abs(p); err == nil {
			ro[filepath.Dir(abs)] = true
		}
		// Let's Encrypt "live" files are symlinks into "archive"; renewals
		// create new files there, so grant the directory, not the file.
		if real, err := filepath.EvalSymlinks(p); err == nil {
			ro[filepath.Dir(real)] = true
		}
	}
	if cfg.TLS.Enabled() {
		addDir(cfg.TLS.Cert)
		addDir(cfg.TLS.Key)
	}
	for p := range ro {
		o.ReadOnlyPaths = append(o.ReadOnlyPaths, p)
	}
	if cfg.TLS.ACMEWebroot != "" {
		o.ReadOnlyPaths = append(o.ReadOnlyPaths, cfg.TLS.ACMEWebroot)
	}
	// Newer Go runtimes periodically re-read the cgroup CPU limit to adjust
	// GOMAXPROCS. Missing paths are skipped.
	o.ReadOnlyPaths = append(o.ReadOnlyPaths, "/sys/fs/cgroup", "/proc/self/cgroup", "/proc/self/mountinfo")
	o.ReadWritePaths = append(o.ReadWritePaths, cfg.Storage.DataDir)
	if d := filepath.Dir(cfg.Storage.ScoresPath()); d != filepath.Clean(cfg.Storage.DataDir) {
		o.ReadWritePaths = append(o.ReadWritePaths, d)
	}
	return o
}
