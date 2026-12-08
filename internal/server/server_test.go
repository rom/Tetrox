package server

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/rom/tetrox/internal/config"
	"github.com/rom/tetrox/internal/scores"
	"github.com/rom/tetrox/internal/session"
)

func newTestServer(t *testing.T) (*httptest.Server, *session.Manager) {
	t.Helper()
	cfg := config.Default()
	cfg.Log.AccessLog = false
	cfg.Security.RateLimitBurst = 1000
	store, err := scores.Open(filepath.Join(t.TempDir(), "s.json"), cfg.Game.TopN)
	if err != nil {
		t.Fatal(err)
	}
	sm, _ := session.NewManager(nil, time.Hour)
	fsys := fstest.MapFS{
		"index.html": {Data: []byte("<!doctype html><title>t</title>" + strings.Repeat(" ", 2000))},
		"js/app.js":  {Data: []byte("console.log(1)")},
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	s, err := New(cfg, log, store, sm, fsys, "test")
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(s.Handler())
	t.Cleanup(ts.Close)
	return ts, sm
}

func post(t *testing.T, url string, body any) (*http.Response, map[string]any) {
	b, _ := json.Marshal(body)
	resp, err := http.Post(url, "application/json", strings.NewReader(string(b)))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var m map[string]any
	json.NewDecoder(resp.Body).Decode(&m)
	return resp, m
}

func TestStaticAndHeaders(t *testing.T) {
	ts, _ := newTestServer(t)
	req, _ := http.NewRequest("GET", ts.URL+"/", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	resp, err := http.DefaultTransport.RoundTrip(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.Header.Get("Content-Encoding") != "gzip" {
		t.Error("expected gzip")
	}
	for _, h := range []string{"Content-Security-Policy", "X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy"} {
		if resp.Header.Get(h) == "" {
			t.Errorf("missing %s", h)
		}
	}
	etag := resp.Header.Get("ETag")
	req.Header.Set("If-None-Match", etag)
	resp, _ = http.DefaultTransport.RoundTrip(req)
	if resp.StatusCode != http.StatusNotModified {
		t.Errorf("want 304, got %d", resp.StatusCode)
	}
	resp, _ = http.Get(ts.URL + "/js/app.js")
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/javascript") {
		t.Errorf("js content type %q", ct)
	}
	resp, _ = http.Get(ts.URL + "/../../etc/passwd")
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("traversal: %d", resp.StatusCode)
	}
}

func TestSubmitFlow(t *testing.T) {
	ts, _ := newTestServer(t)
	resp, m := post(t, ts.URL+"/api/session", map[string]any{"difficulty": "normal", "start_level": 1})
	if resp.StatusCode != 200 {
		t.Fatalf("session: %d %v", resp.StatusCode, m)
	}
	tok := m["token"].(string)

	bad := map[string]any{"token": tok, "name": "<script>", "score": 100, "lines": 1, "level": 1, "duration_ms": 1}
	if resp, _ := post(t, ts.URL+"/api/scores", bad); resp.StatusCode != 400 {
		t.Errorf("bad name accepted: %d", resp.StatusCode)
	}
	cheat := map[string]any{"token": tok, "name": "Eve", "score": 99999999, "lines": 1, "level": 1, "duration_ms": 1}
	if resp, _ := post(t, ts.URL+"/api/scores", cheat); resp.StatusCode != 400 {
		t.Errorf("implausible score accepted: %d", resp.StatusCode)
	}

	// The cheat attempt consumed the token; get a new one.
	_, m = post(t, ts.URL+"/api/session", map[string]any{"difficulty": "normal", "start_level": 1})
	tok = m["token"].(string)
	good := map[string]any{"token": tok, "name": "  Ann   Lee ", "score": 1200, "lines": 4, "level": 1, "duration_ms": 1}
	resp, m = post(t, ts.URL+"/api/scores", good)
	if resp.StatusCode != 200 || m["rank"].(float64) != 1 {
		t.Fatalf("submit: %d %v", resp.StatusCode, m)
	}
	if name := m["scores"].([]any)[0].(map[string]any)["name"]; name != "Ann Lee" {
		t.Errorf("name not normalised: %q", name)
	}
	if resp, _ := post(t, ts.URL+"/api/scores", good); resp.StatusCode != 403 {
		t.Errorf("replay accepted: %d", resp.StatusCode)
	}

	r, _ := http.Get(ts.URL + "/api/scores?difficulty=normal")
	var list scoresResponse
	json.NewDecoder(r.Body).Decode(&list)
	if len(list.Scores) != 1 || list.Scores[0].Score != 1200 {
		t.Errorf("list: %+v", list)
	}
	if r, _ := http.Get(ts.URL + "/api/scores?difficulty=bogus"); r.StatusCode != 400 {
		t.Errorf("bogus difficulty: %d", r.StatusCode)
	}
}

func TestRejectsUnknownFieldsAndLargeBodies(t *testing.T) {
	ts, _ := newTestServer(t)
	if resp, _ := post(t, ts.URL+"/api/session", map[string]any{"difficulty": "normal", "start_level": 1, "x": 1}); resp.StatusCode != 400 {
		t.Errorf("unknown field: %d", resp.StatusCode)
	}
	big := map[string]any{"difficulty": strings.Repeat("a", 20000), "start_level": 1}
	if resp, _ := post(t, ts.URL+"/api/session", big); resp.StatusCode != 413 {
		t.Errorf("large body: %d", resp.StatusCode)
	}
}

func TestRateLimiter(t *testing.T) {
	l := newRateLimiter(1, 2)
	now := time.Unix(0, 0)
	l.now = func() time.Time { return now }
	if ok, _ := l.allow("a"); !ok {
		t.Fatal("1st")
	}
	if ok, _ := l.allow("a"); !ok {
		t.Fatal("2nd")
	}
	if ok, _ := l.allow("a"); ok {
		t.Fatal("3rd should be limited")
	}
	if ok, _ := l.allow("b"); !ok {
		t.Fatal("other key limited")
	}
	now = now.Add(1100 * time.Millisecond)
	if ok, _ := l.allow("a"); !ok {
		t.Fatal("refill")
	}
}

func TestCleanName(t *testing.T) {
	ok := []string{"Ann", "Ågot Öberg", "x_y-z!", "李雷"}
	bad := []string{"", "   ", "a\x00b", "<b>", strings.Repeat("a", 17), "a\nb"}
	for _, n := range ok {
		if _, valid := CleanName(n, 16); !valid {
			t.Errorf("%q rejected", n)
		}
	}
	for _, n := range bad {
		if _, valid := CleanName(n, 16); valid {
			t.Errorf("%q accepted", n)
		}
	}
}

func TestRedirect(t *testing.T) {
	cfg := config.Default()
	cfg.Server.Port = 8443
	h := RedirectHandler(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)))
	req := httptest.NewRequest("GET", "http://game.example:80/x?y=1", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if loc := rec.Header().Get("Location"); loc != "https://game.example:8443/x?y=1" {
		t.Errorf("location %q", loc)
	}
}
