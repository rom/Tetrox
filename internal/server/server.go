// Package server implements Tetrox's HTTP layer: the embedded web client,
// the JSON API and the optional HTTP->HTTPS redirector.
package server

import (
	"crypto/tls"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"sync"

	"github.com/rom/tetrox/internal/config"
	"github.com/rom/tetrox/internal/scores"
	"github.com/rom/tetrox/internal/session"
)

// Server holds the dependencies of the HTTP handlers.
type Server struct {
	cfg      *config.Config
	log      *slog.Logger
	store    *scores.Store
	sessions *session.Manager
	static   *staticHandler
	version  string
}

// New creates a Server serving the web client from webFS.
func New(cfg *config.Config, log *slog.Logger, store *scores.Store, sessions *session.Manager, webFS fs.FS, version string) (*Server, error) {
	st, err := newStaticHandler(webFS)
	if err != nil {
		return nil, fmt.Errorf("load web assets: %w", err)
	}
	if _, ok := st.assets["/index.html"]; !ok {
		return nil, fmt.Errorf("web assets do not contain index.html")
	}
	return &Server{cfg: cfg, log: log, store: store, sessions: sessions, static: st, version: version}, nil
}

// Handler returns the main application handler with all middleware applied.
func (s *Server) Handler() http.Handler {
	ip := clientIP(s.cfg.Server.TrustProxyHeaders)
	limiter := newRateLimiter(s.cfg.Security.RateLimitPerSec, s.cfg.Security.RateLimitBurst)

	api := http.NewServeMux()
	api.HandleFunc("GET /api/config", s.handleConfig)
	api.HandleFunc("GET /api/scores", s.handleListScores)
	api.HandleFunc("POST /api/scores", s.handleSubmitScore)
	api.HandleFunc("POST /api/session", s.handleNewSession)
	api.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		apiError(w, http.StatusNotFound, "not found")
	})

	mux := http.NewServeMux()
	mux.Handle("/api/", limiter.middleware(ip, api))
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Write([]byte("ok\n"))
	})
	if s.cfg.TLS.ACMEWebroot != "" {
		mux.Handle("GET /.well-known/acme-challenge/", acmeHandler(s.cfg.TLS.ACMEWebroot))
	}
	mux.Handle("/", s.static)

	hsts := ""
	if s.cfg.TLS.HSTS {
		hsts = "max-age=" + strconv.Itoa(s.cfg.TLS.HSTSMaxAge)
	}
	var h http.Handler = mux
	h = securityHeaders(s.cfg.TLS.Enabled(), hsts, h)
	h = logging(s.log, s.cfg.Log.AccessLog, ip, h)
	return h
}

// RedirectHandler redirects plain HTTP requests to HTTPS on httpsPort and
// answers ACME challenges if configured.
func RedirectHandler(cfg *config.Config, log *slog.Logger) http.Handler {
	httpsPort := cfg.Server.Port
	mux := http.NewServeMux()
	if cfg.TLS.ACMEWebroot != "" {
		mux.Handle("GET /.well-known/acme-challenge/", acmeHandler(cfg.TLS.ACMEWebroot))
	}
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if host == "" || len(host) > 253 {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		if net.ParseIP(host) != nil && net.ParseIP(host).To4() == nil {
			host = "[" + host + "]"
		}
		if httpsPort != 443 {
			host += ":" + strconv.Itoa(httpsPort)
		}
		w.Header().Set("Connection", "close")
		http.Redirect(w, r, "https://"+host+r.URL.RequestURI(), http.StatusMovedPermanently)
	})
	return logging(log, cfg.Log.AccessLog, clientIP(cfg.Server.TrustProxyHeaders), mux)
}

var acmeToken = regexp.MustCompile(`^[A-Za-z0-9_-]{1,256}$`)

// acmeHandler serves ACME HTTP-01 challenge files written by certbot/acme.sh.
func acmeHandler(webroot string) http.Handler {
	dir := filepath.Join(webroot, ".well-known", "acme-challenge")
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tok := r.URL.Path[len("/.well-known/acme-challenge/"):]
		if !acmeToken.MatchString(tok) {
			http.NotFound(w, r)
			return
		}
		b, err := os.ReadFile(filepath.Join(dir, tok))
		if err != nil || len(b) > 4096 {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/plain")
		w.Header().Set("Cache-Control", "no-store")
		w.Write(b)
	})
}

// CertReloader holds the current TLS certificate and can reload it from disk
// (on SIGHUP) without restarting the server.
type CertReloader struct {
	certFile, keyFile string
	mu                sync.RWMutex
	cert              *tls.Certificate
}

// NewCertReloader loads the certificate pair.
func NewCertReloader(certFile, keyFile string) (*CertReloader, error) {
	c := &CertReloader{certFile: certFile, keyFile: keyFile}
	return c, c.Reload()
}

// Reload re-reads the certificate pair. On error the old one is kept.
func (c *CertReloader) Reload() error {
	cert, err := tls.LoadX509KeyPair(c.certFile, c.keyFile)
	if err != nil {
		return err
	}
	c.mu.Lock()
	c.cert = &cert
	c.mu.Unlock()
	return nil
}

// GetCertificate implements tls.Config.GetCertificate.
func (c *CertReloader) GetCertificate(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.cert, nil
}

// TLSConfig returns a hardened TLS configuration.
func TLSConfig(cfg config.TLSConfig, certs *CertReloader) *tls.Config {
	min := uint16(tls.VersionTLS12)
	if cfg.MinVersion == "1.3" {
		min = tls.VersionTLS13
	}
	return &tls.Config{
		MinVersion:     min,
		GetCertificate: certs.GetCertificate,
		NextProtos:     []string{"h2", "http/1.1"},
		CurvePreferences: []tls.CurveID{
			tls.X25519MLKEM768, tls.X25519, tls.CurveP256, tls.CurveP384,
		},
		// Only AEAD suites with forward secrecy (TLS 1.2; 1.3 suites are fixed).
		CipherSuites: []uint16{
			tls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256,
			tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256,
			tls.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384,
			tls.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384,
			tls.TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256,
			tls.TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256,
		},
	}
}

// HTTPServer builds an http.Server with the configured timeouts.
func HTTPServer(cfg *config.Config, h http.Handler, log *slog.Logger) *http.Server {
	s := cfg.Server
	return &http.Server{
		Handler:           h,
		ReadHeaderTimeout: s.ReadHeaderTimeout.Duration,
		ReadTimeout:       s.ReadTimeout.Duration,
		WriteTimeout:      s.WriteTimeout.Duration,
		IdleTimeout:       s.IdleTimeout.Duration,
		MaxHeaderBytes:    s.MaxHeaderBytes,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelWarn),
	}
}
