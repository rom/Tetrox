// Package config defines Tetrox's runtime configuration.
//
// Configuration is layered, lowest precedence first:
//
//  1. Built-in defaults (Default()).
//  2. A JSON configuration file (-config flag or TETROX_CONFIG env var).
//  3. Command line flags.
//
// Flags are registered with the values from layers 1+2 as their defaults, so
// `tetrox -help` always shows the effective value a flag would override.
package config

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// MinLevels is the minimum number of levels the game must have.
const MinLevels = 25

// Duration is a time.Duration that (un)marshals as a Go duration string
// ("15s", "2m") in JSON. Plain numbers are interpreted as seconds.
type Duration struct{ time.Duration }

// MarshalJSON implements json.Marshaler.
func (d Duration) MarshalJSON() ([]byte, error) { return json.Marshal(d.String()) }

// UnmarshalJSON implements json.Unmarshaler.
func (d *Duration) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err == nil {
		v, err := time.ParseDuration(s)
		if err != nil {
			return err
		}
		d.Duration = v
		return nil
	}
	var n float64
	if err := json.Unmarshal(b, &n); err != nil {
		return fmt.Errorf("duration must be a string like \"10s\" or a number of seconds")
	}
	d.Duration = time.Duration(n * float64(time.Second))
	return nil
}

// Config is the complete server configuration.
type Config struct {
	Server   ServerConfig   `json:"server"`
	TLS      TLSConfig      `json:"tls"`
	Storage  StorageConfig  `json:"storage"`
	Game     GameConfig     `json:"game"`
	Security SecurityConfig `json:"security"`
	Log      LogConfig      `json:"log"`
}

// ServerConfig controls the HTTP listener.
type ServerConfig struct {
	Listen            string   `json:"listen"`             // address to bind, "" = all interfaces
	Port              int      `json:"port"`               // main port (HTTP or HTTPS)
	HTTPRedirectPort  int      `json:"http_redirect_port"` // >0 with TLS: plain HTTP listener redirecting to HTTPS
	ReadHeaderTimeout Duration `json:"read_header_timeout"`
	ReadTimeout       Duration `json:"read_timeout"`
	WriteTimeout      Duration `json:"write_timeout"`
	IdleTimeout       Duration `json:"idle_timeout"`
	ShutdownTimeout   Duration `json:"shutdown_timeout"`
	MaxHeaderBytes    int      `json:"max_header_bytes"`
	MaxBodyBytes      int64    `json:"max_body_bytes"`
	TrustProxyHeaders bool     `json:"trust_proxy_headers"` // use X-Forwarded-For / X-Real-IP for client IP
	CacheMaxAge       Duration `json:"cache_max_age"`       // Cache-Control max-age for static assets
}

// TLSConfig enables HTTPS when both Cert and Key are set.
type TLSConfig struct {
	Cert       string `json:"cert"`
	Key        string `json:"key"`
	MinVersion string `json:"min_version"` // "1.2" or "1.3"
	HSTS       bool   `json:"hsts"`
	HSTSMaxAge int    `json:"hsts_max_age"` // seconds
	// ACMEWebroot, when set, serves /.well-known/acme-challenge/ from
	// <dir>/.well-known/acme-challenge/ on all listeners (certbot --webroot).
	ACMEWebroot string `json:"acme_webroot"`
}

// Enabled reports whether TLS is configured.
func (t TLSConfig) Enabled() bool { return t.Cert != "" && t.Key != "" }

// StorageConfig controls where persistent state lives.
type StorageConfig struct {
	DataDir    string `json:"data_dir"`
	ScoresFile string `json:"scores_file"` // relative names are resolved inside DataDir
}

// ScoresPath returns the absolute path of the scores file.
func (s StorageConfig) ScoresPath() string {
	if filepath.IsAbs(s.ScoresFile) {
		return s.ScoresFile
	}
	return filepath.Join(s.DataDir, s.ScoresFile)
}

// Difficulty describes one difficulty setting. These values are sent to the
// browser client, which implements the game rules.
type Difficulty struct {
	ID                 string  `json:"id"`
	Name               string  `json:"name"`
	Description        string  `json:"description"`
	GravityMultiplier  float64 `json:"gravity_multiplier"`   // >1 = faster falling
	LinesPerLevel      int     `json:"lines_per_level"`      // lines needed to advance a level
	LockDelayMs        int     `json:"lock_delay_ms"`        // time a landed piece may still move
	PreviewCount       int     `json:"preview_count"`        // number of "next" pieces shown (0-6)
	GhostAllowed       bool    `json:"ghost_allowed"`        // landing shadow may be shown
	HoldAllowed        bool    `json:"hold_allowed"`         // hold slot available
	StartGarbageRows   int     `json:"start_garbage_rows"`   // pre-filled rows at start
	GarbageIntervalSec int     `json:"garbage_interval_sec"` // >0: a garbage row rises every N seconds
	ScoreMultiplier    float64 `json:"score_multiplier"`
	Color              string  `json:"color"` // accent colour used in menus
}

// GameConfig controls game rules and the leaderboard.
type GameConfig struct {
	Title             string       `json:"title"`
	Levels            int          `json:"levels"`
	MaxStartLevel     int          `json:"max_start_level"`
	TopN              int          `json:"top_n"`
	MaxNameLength     int          `json:"max_name_length"`
	DefaultDifficulty string       `json:"default_difficulty"`
	Difficulties      []Difficulty `json:"difficulties"`
	SessionMaxAge     Duration     `json:"session_max_age"` // longest accepted game duration
	Motd              string       `json:"motd"`            // optional message shown on the title screen
}

// SecurityConfig controls runtime hardening and abuse limits.
type SecurityConfig struct {
	Landlock          bool    `json:"landlock"`
	Seccomp           bool    `json:"seccomp"`
	DropCapabilities  bool    `json:"drop_capabilities"`
	NoNewPrivs        bool    `json:"no_new_privs"`
	User              string  `json:"user"`  // drop to this user after binding (when started as root)
	Group             string  `json:"group"` // defaults to the user's primary group
	RateLimitPerSec   float64 `json:"rate_limit_per_sec"`
	RateLimitBurst    int     `json:"rate_limit_burst"`
	SessionSecretFile string  `json:"session_secret_file"` // optional; random per start when empty
	StrictRequireTLS  bool    `json:"strict_require_tls"`  // refuse to start without TLS
}

// LogConfig controls logging.
type LogConfig struct {
	Level     string `json:"level"`  // debug, info, warn, error
	Format    string `json:"format"` // text or json
	AccessLog bool   `json:"access_log"`
}

// DefaultDifficulties returns the six built-in difficulties.
func DefaultDifficulties() []Difficulty {
	return []Difficulty{
		{ID: "super-easy", Name: "Super Easy", Description: "Slow and forgiving. Perfect for learning.",
			GravityMultiplier: 0.35, LinesPerLevel: 12, LockDelayMs: 1000, PreviewCount: 5,
			GhostAllowed: true, HoldAllowed: true, ScoreMultiplier: 0.5, Color: "#7CFFB2"},
		{ID: "easy", Name: "Easy", Description: "Relaxed pace with generous lock delay.",
			GravityMultiplier: 0.6, LinesPerLevel: 10, LockDelayMs: 750, PreviewCount: 5,
			GhostAllowed: true, HoldAllowed: true, ScoreMultiplier: 0.75, Color: "#5CE1E6"},
		{ID: "normal", Name: "Normal", Description: "The classic experience.",
			GravityMultiplier: 1.0, LinesPerLevel: 10, LockDelayMs: 500, PreviewCount: 4,
			GhostAllowed: true, HoldAllowed: true, ScoreMultiplier: 1.0, Color: "#6C8CFF"},
		{ID: "hard", Name: "Hard", Description: "Faster gravity, fewer previews, a messy start.",
			GravityMultiplier: 1.5, LinesPerLevel: 8, LockDelayMs: 400, PreviewCount: 3,
			GhostAllowed: true, HoldAllowed: true, StartGarbageRows: 2, ScoreMultiplier: 1.5, Color: "#FFB547"},
		{ID: "super-hard", Name: "Super Hard", Description: "No ghost, short lock delay, rising garbage.",
			GravityMultiplier: 2.2, LinesPerLevel: 8, LockDelayMs: 300, PreviewCount: 2,
			GhostAllowed: false, HoldAllowed: true, StartGarbageRows: 4, GarbageIntervalSec: 45,
			ScoreMultiplier: 2.0, Color: "#FF6B6B"},
		{ID: "insane", Name: "Insane", Description: "One preview, no hold, no ghost. Garbage everywhere.",
			GravityMultiplier: 3.5, LinesPerLevel: 6, LockDelayMs: 200, PreviewCount: 1,
			GhostAllowed: false, HoldAllowed: false, StartGarbageRows: 6, GarbageIntervalSec: 20,
			ScoreMultiplier: 3.0, Color: "#FF3CAC"},
	}
}

// Default returns the built-in default configuration.
func Default() *Config {
	return &Config{
		Server: ServerConfig{
			Listen:            "",
			Port:              8080,
			ReadHeaderTimeout: Duration{5 * time.Second},
			ReadTimeout:       Duration{15 * time.Second},
			WriteTimeout:      Duration{30 * time.Second},
			IdleTimeout:       Duration{120 * time.Second},
			ShutdownTimeout:   Duration{10 * time.Second},
			MaxHeaderBytes:    16 << 10,
			MaxBodyBytes:      8 << 10,
			CacheMaxAge:       Duration{time.Hour},
		},
		TLS: TLSConfig{MinVersion: "1.2", HSTS: true, HSTSMaxAge: 31536000},
		Storage: StorageConfig{
			DataDir:    "./data",
			ScoresFile: "scores.json",
		},
		Game: GameConfig{
			Title:             "Tetrox",
			Levels:            30,
			MaxStartLevel:     15,
			TopN:              10,
			MaxNameLength:     16,
			DefaultDifficulty: "normal",
			Difficulties:      DefaultDifficulties(),
			SessionMaxAge:     Duration{12 * time.Hour},
		},
		Security: SecurityConfig{
			Landlock:         true,
			Seccomp:          true,
			DropCapabilities: true,
			NoNewPrivs:       true,
			RateLimitPerSec:  5,
			RateLimitBurst:   20,
		},
		Log: LogConfig{Level: "info", Format: "text", AccessLog: true},
	}
}

// LoadFile merges the JSON file at path into c. Unknown keys are rejected so
// that typos do not silently fall back to defaults.
func (c *Config) LoadFile(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return c.Load(f)
}

// Load merges JSON from r into c.
func (c *Config) Load(r io.Reader) error {
	dec := json.NewDecoder(io.LimitReader(r, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(c); err != nil {
		return fmt.Errorf("parse config: %w", err)
	}
	return nil
}

var difficultyID = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)

// Validate checks the configuration for errors.
func (c *Config) Validate() error {
	var errs []error
	add := func(format string, a ...any) { errs = append(errs, fmt.Errorf(format, a...)) }

	if c.Server.Port < 1 || c.Server.Port > 65535 {
		add("server.port %d out of range 1-65535", c.Server.Port)
	}
	if c.Server.HTTPRedirectPort < 0 || c.Server.HTTPRedirectPort > 65535 {
		add("server.http_redirect_port %d out of range 0-65535", c.Server.HTTPRedirectPort)
	}
	if c.Server.HTTPRedirectPort != 0 && c.Server.HTTPRedirectPort == c.Server.Port {
		add("server.http_redirect_port must differ from server.port")
	}
	if c.Server.MaxBodyBytes < 512 {
		add("server.max_body_bytes must be at least 512")
	}
	if (c.TLS.Cert == "") != (c.TLS.Key == "") {
		add("tls.cert and tls.key must both be set or both be empty")
	}
	if c.TLS.MinVersion != "1.2" && c.TLS.MinVersion != "1.3" {
		add("tls.min_version must be \"1.2\" or \"1.3\"")
	}
	if c.Security.StrictRequireTLS && !c.TLS.Enabled() {
		add("security.strict_require_tls is set but TLS is not configured")
	}
	if c.Storage.DataDir == "" {
		add("storage.data_dir must not be empty")
	}
	if c.Storage.ScoresFile == "" {
		add("storage.scores_file must not be empty")
	}
	g := c.Game
	if g.Levels < MinLevels || g.Levels > 99 {
		add("game.levels must be between %d and 99", MinLevels)
	}
	if g.MaxStartLevel < 1 || g.MaxStartLevel > g.Levels {
		add("game.max_start_level must be between 1 and game.levels")
	}
	if g.TopN < 1 || g.TopN > 100 {
		add("game.top_n must be between 1 and 100")
	}
	if g.MaxNameLength < 3 || g.MaxNameLength > 32 {
		add("game.max_name_length must be between 3 and 32")
	}
	if len(g.Difficulties) == 0 {
		add("game.difficulties must not be empty")
	}
	seen := map[string]bool{}
	for i, d := range g.Difficulties {
		if !difficultyID.MatchString(d.ID) {
			add("game.difficulties[%d].id %q invalid (lowercase letters, digits, '-')", i, d.ID)
		}
		if seen[d.ID] {
			add("game.difficulties[%d].id %q duplicated", i, d.ID)
		}
		seen[d.ID] = true
		if d.Name == "" {
			add("game.difficulties[%d].name must not be empty", i)
		}
		if d.GravityMultiplier <= 0 || d.GravityMultiplier > 20 {
			add("difficulty %q: gravity_multiplier must be in (0, 20]", d.ID)
		}
		if d.LinesPerLevel < 1 || d.LinesPerLevel > 100 {
			add("difficulty %q: lines_per_level must be 1-100", d.ID)
		}
		if d.LockDelayMs < 0 || d.LockDelayMs > 5000 {
			add("difficulty %q: lock_delay_ms must be 0-5000", d.ID)
		}
		if d.PreviewCount < 0 || d.PreviewCount > 6 {
			add("difficulty %q: preview_count must be 0-6", d.ID)
		}
		if d.StartGarbageRows < 0 || d.StartGarbageRows > 12 {
			add("difficulty %q: start_garbage_rows must be 0-12", d.ID)
		}
		if d.GarbageIntervalSec < 0 {
			add("difficulty %q: garbage_interval_sec must be >= 0", d.ID)
		}
		if d.ScoreMultiplier <= 0 || d.ScoreMultiplier > 10 {
			add("difficulty %q: score_multiplier must be in (0, 10]", d.ID)
		}
	}
	if !seen[g.DefaultDifficulty] {
		add("game.default_difficulty %q is not a configured difficulty", g.DefaultDifficulty)
	}
	if c.Security.RateLimitPerSec <= 0 || c.Security.RateLimitBurst < 1 {
		add("security.rate_limit_per_sec must be > 0 and rate_limit_burst >= 1")
	}
	switch strings.ToLower(c.Log.Level) {
	case "debug", "info", "warn", "error":
	default:
		add("log.level must be debug, info, warn or error")
	}
	switch c.Log.Format {
	case "text", "json":
	default:
		add("log.format must be text or json")
	}
	return errors.Join(errs...)
}

// Difficulty returns the difficulty with the given id.
func (g GameConfig) Difficulty(id string) (Difficulty, bool) {
	for _, d := range g.Difficulties {
		if d.ID == id {
			return d, true
		}
	}
	return Difficulty{}, false
}

// Options are command line switches that are not part of Config.
type Options struct {
	ConfigPath  string
	CheckConfig bool
	DumpConfig  bool
	Version     bool
}

// configPathFromArgs finds -config/--config in args without a full parse, so
// the file can be loaded before flags are registered with its values.
func configPathFromArgs(args []string) string {
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			break
		}
		for _, p := range []string{"-config", "--config"} {
			if a == p && i+1 < len(args) {
				return args[i+1]
			}
			if strings.HasPrefix(a, p+"=") {
				return strings.TrimPrefix(a, p+"=")
			}
		}
	}
	return ""
}

// Parse builds the effective configuration from defaults, the config file and
// command line flags. args excludes the program name.
func Parse(name string, args []string, stderr io.Writer) (*Config, *Options, error) {
	cfg := Default()
	opts := &Options{ConfigPath: configPathFromArgs(args)}
	if opts.ConfigPath == "" {
		opts.ConfigPath = os.Getenv("TETROX_CONFIG")
	}
	if opts.ConfigPath != "" {
		if err := cfg.LoadFile(opts.ConfigPath); err != nil {
			return nil, nil, fmt.Errorf("config file %s: %w", opts.ConfigPath, err)
		}
	}

	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() {
		fmt.Fprintf(stderr, "Usage: %s [flags]\n\nTetrox - a falling-block puzzle game server.\n"+
			"Flags override values from the JSON config file (-config or $TETROX_CONFIG).\n\nFlags:\n", name)
		fs.PrintDefaults()
	}
	fs.StringVar(&opts.ConfigPath, "config", opts.ConfigPath, "path to JSON config file (env TETROX_CONFIG)")
	fs.BoolVar(&opts.CheckConfig, "check-config", false, "validate configuration and exit")
	fs.BoolVar(&opts.DumpConfig, "dump-config", false, "print the effective configuration as JSON and exit")
	fs.BoolVar(&opts.Version, "version", false, "print version and exit")

	s := &cfg.Server
	fs.StringVar(&s.Listen, "listen", s.Listen, "address to listen on (empty = all interfaces)")
	fs.IntVar(&s.Port, "port", s.Port, "TCP port to serve the game on")
	fs.IntVar(&s.HTTPRedirectPort, "http-redirect-port", s.HTTPRedirectPort, "with TLS: also listen on this port and redirect HTTP to HTTPS (0 = off)")
	fs.DurationVar(&s.ReadTimeout.Duration, "read-timeout", s.ReadTimeout.Duration, "HTTP read timeout")
	fs.DurationVar(&s.WriteTimeout.Duration, "write-timeout", s.WriteTimeout.Duration, "HTTP write timeout")
	fs.DurationVar(&s.IdleTimeout.Duration, "idle-timeout", s.IdleTimeout.Duration, "HTTP keep-alive idle timeout")
	fs.BoolVar(&s.TrustProxyHeaders, "trust-proxy", s.TrustProxyHeaders, "trust X-Forwarded-For/X-Real-IP (only behind a reverse proxy)")

	t := &cfg.TLS
	fs.StringVar(&t.Cert, "tls-cert", t.Cert, "TLS certificate chain (PEM); enables HTTPS together with -tls-key")
	fs.StringVar(&t.Key, "tls-key", t.Key, "TLS private key (PEM)")
	fs.StringVar(&t.MinVersion, "tls-min-version", t.MinVersion, "minimum TLS version: 1.2 or 1.3")
	fs.BoolVar(&t.HSTS, "hsts", t.HSTS, "send Strict-Transport-Security when serving HTTPS")
	fs.StringVar(&t.ACMEWebroot, "acme-webroot", t.ACMEWebroot, "serve ACME HTTP-01 challenges from this directory (certbot --webroot)")

	st := &cfg.Storage
	fs.StringVar(&st.DataDir, "data-dir", st.DataDir, "directory for persistent data (highscores)")
	fs.StringVar(&st.ScoresFile, "scores-file", st.ScoresFile, "highscore file (relative to -data-dir unless absolute)")

	g := &cfg.Game
	fs.StringVar(&g.Title, "title", g.Title, "game title shown in the browser")
	fs.IntVar(&g.Levels, "levels", g.Levels, fmt.Sprintf("number of levels (%d-99)", MinLevels))
	fs.IntVar(&g.MaxStartLevel, "max-start-level", g.MaxStartLevel, "highest level a player may start on")
	fs.IntVar(&g.TopN, "top", g.TopN, "number of entries in each highscore list")
	fs.IntVar(&g.MaxNameLength, "max-name-length", g.MaxNameLength, "maximum player name length")
	fs.StringVar(&g.DefaultDifficulty, "difficulty", g.DefaultDifficulty, "default difficulty id")
	fs.StringVar(&g.Motd, "motd", g.Motd, "message of the day shown on the title screen")

	sec := &cfg.Security
	fs.BoolVar(&sec.Landlock, "landlock", sec.Landlock, "restrict filesystem and network access with Landlock (Linux)")
	fs.BoolVar(&sec.Seccomp, "seccomp", sec.Seccomp, "install a seccomp filter denying dangerous syscalls (Linux)")
	fs.BoolVar(&sec.DropCapabilities, "drop-caps", sec.DropCapabilities, "drop all Linux capabilities after binding")
	fs.BoolVar(&sec.NoNewPrivs, "no-new-privs", sec.NoNewPrivs, "set PR_SET_NO_NEW_PRIVS")
	fs.StringVar(&sec.User, "user", sec.User, "when started as root, switch to this user after binding")
	fs.StringVar(&sec.Group, "group", sec.Group, "group for -user (default: user's primary group)")
	fs.Float64Var(&sec.RateLimitPerSec, "rate-limit", sec.RateLimitPerSec, "API requests per second per client IP")
	fs.IntVar(&sec.RateLimitBurst, "rate-burst", sec.RateLimitBurst, "API request burst per client IP")
	fs.StringVar(&sec.SessionSecretFile, "session-secret-file", sec.SessionSecretFile, "file with secret for signing game sessions (default: random per start)")

	l := &cfg.Log
	fs.StringVar(&l.Level, "log-level", l.Level, "log level: debug, info, warn, error")
	fs.StringVar(&l.Format, "log-format", l.Format, "log format: text or json")
	fs.BoolVar(&l.AccessLog, "access-log", l.AccessLog, "log every HTTP request")

	if err := fs.Parse(args); err != nil {
		return nil, nil, err
	}
	if fs.NArg() > 0 {
		return nil, nil, fmt.Errorf("unexpected arguments: %v", fs.Args())
	}
	cfg.Log.Level = strings.ToLower(cfg.Log.Level)
	return cfg, opts, nil
}
