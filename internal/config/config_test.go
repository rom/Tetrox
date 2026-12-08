package config

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDefaultsValid(t *testing.T) {
	if err := Default().Validate(); err != nil {
		t.Fatal(err)
	}
	if n := len(DefaultDifficulties()); n != 6 {
		t.Fatalf("want 6 difficulties, got %d", n)
	}
}

func TestFileThenFlagsPrecedence(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "c.json")
	os.WriteFile(p, []byte(`{"server":{"port":9000,"read_timeout":"3s"},"game":{"levels":40}}`), 0o600)
	cfg, opts, err := Parse("t", []string{"-config", p, "-port", "9100"}, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if opts.ConfigPath != p {
		t.Errorf("config path %q", opts.ConfigPath)
	}
	if cfg.Server.Port != 9100 {
		t.Errorf("flag should override file: port %d", cfg.Server.Port)
	}
	if cfg.Game.Levels != 40 || cfg.Server.ReadTimeout.Seconds() != 3 {
		t.Errorf("file values not applied: %+v", cfg.Game.Levels)
	}
	if cfg.Game.TopN != 10 {
		t.Errorf("defaults lost: topN %d", cfg.Game.TopN)
	}
}

func TestUnknownKeyRejected(t *testing.T) {
	c := Default()
	if err := c.Load(strings.NewReader(`{"server":{"prot":1}}`)); err == nil {
		t.Fatal("expected error for unknown key")
	}
}

func TestValidation(t *testing.T) {
	cases := map[string]func(*Config){
		"few levels":  func(c *Config) { c.Game.Levels = 10 },
		"bad port":    func(c *Config) { c.Server.Port = 70000 },
		"tls half":    func(c *Config) { c.TLS.Cert = "x" },
		"bad default": func(c *Config) { c.Game.DefaultDifficulty = "nope" },
		"dup diff":    func(c *Config) { c.Game.Difficulties = append(c.Game.Difficulties, c.Game.Difficulties[0]) },
		"same ports":  func(c *Config) { c.Server.HTTPRedirectPort = c.Server.Port },
	}
	for name, mut := range cases {
		c := Default()
		mut(c)
		if c.Validate() == nil {
			t.Errorf("%s: expected validation error", name)
		}
	}
}
