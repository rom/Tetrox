package server

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/rom/tetrox/internal/config"
	"github.com/rom/tetrox/internal/scores"
)

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(true)
	enc.Encode(v)
}

func apiError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// decodeJSON reads a size-limited JSON body into v, rejecting unknown fields.
func (s *Server) decodeJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		apiError(w, http.StatusUnsupportedMediaType, "content type must be application/json")
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, s.cfg.Server.MaxBodyBytes))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			apiError(w, http.StatusRequestEntityTooLarge, "request too large")
		} else {
			apiError(w, http.StatusBadRequest, "invalid JSON body")
		}
		return false
	}
	if _, err := dec.Token(); err != io.EOF {
		apiError(w, http.StatusBadRequest, "trailing data after JSON body")
		return false
	}
	return true
}

// publicConfig is the subset of the configuration sent to browsers.
type publicConfig struct {
	Title             string              `json:"title"`
	Version           string              `json:"version"`
	Levels            int                 `json:"levels"`
	MaxStartLevel     int                 `json:"max_start_level"`
	TopN              int                 `json:"top_n"`
	MaxNameLength     int                 `json:"max_name_length"`
	DefaultDifficulty string              `json:"default_difficulty"`
	Difficulties      []config.Difficulty `json:"difficulties"`
	Motd              string              `json:"motd,omitempty"`
}

func (s *Server) handleConfig(w http.ResponseWriter, r *http.Request) {
	g := s.cfg.Game
	writeJSON(w, http.StatusOK, publicConfig{
		Title: g.Title, Version: s.version, Levels: g.Levels, MaxStartLevel: g.MaxStartLevel,
		TopN: g.TopN, MaxNameLength: g.MaxNameLength, DefaultDifficulty: g.DefaultDifficulty,
		Difficulties: g.Difficulties, Motd: g.Motd,
	})
}

type scoreRow struct {
	Rank int `json:"rank"`
	scores.Entry
}

type scoresResponse struct {
	Difficulty string     `json:"difficulty"`
	Scores     []scoreRow `json:"scores"`
	Rank       int        `json:"rank,omitempty"` // only for submissions
}

func rows(list []scores.Entry) []scoreRow {
	out := make([]scoreRow, len(list))
	for i, e := range list {
		out[i] = scoreRow{Rank: i + 1, Entry: e}
	}
	return out
}

func (s *Server) handleListScores(w http.ResponseWriter, r *http.Request) {
	d := r.URL.Query().Get("difficulty")
	if d == "" {
		d = s.cfg.Game.DefaultDifficulty
	}
	if _, ok := s.cfg.Game.Difficulty(d); !ok && d != "all" {
		apiError(w, http.StatusBadRequest, "unknown difficulty")
		return
	}
	writeJSON(w, http.StatusOK, scoresResponse{Difficulty: d, Scores: rows(s.store.List(d))})
}

type sessionRequest struct {
	Difficulty string `json:"difficulty"`
	StartLevel int    `json:"start_level"`
}

func (s *Server) handleNewSession(w http.ResponseWriter, r *http.Request) {
	var req sessionRequest
	if !s.decodeJSON(w, r, &req) {
		return
	}
	if _, ok := s.cfg.Game.Difficulty(req.Difficulty); !ok {
		apiError(w, http.StatusBadRequest, "unknown difficulty")
		return
	}
	if req.StartLevel < 1 || req.StartLevel > s.cfg.Game.MaxStartLevel {
		apiError(w, http.StatusBadRequest, "invalid start level")
		return
	}
	tok, _, err := s.sessions.Issue(req.Difficulty, req.StartLevel)
	if err != nil {
		s.log.Error("issue session", "err", err)
		apiError(w, http.StatusInternalServerError, "could not create session")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"token": tok})
}

type submitRequest struct {
	Token      string `json:"token"`
	Name       string `json:"name"`
	Score      int64  `json:"score"`
	Lines      int    `json:"lines"`
	Level      int    `json:"level"`
	DurationMs int64  `json:"duration_ms"`
}

// CleanName normalises a player name: trims and collapses whitespace and
// rejects anything outside letters, digits, spaces and a little punctuation.
func CleanName(name string, max int) (string, bool) {
	if !utf8.ValidString(name) || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return "", false
	}
	name = strings.Join(strings.Fields(name), " ")
	n := utf8.RuneCountInString(name)
	if n == 0 || n > max {
		return "", false
	}
	for _, r := range name {
		switch {
		case unicode.IsLetter(r), unicode.IsDigit(r), r == ' ':
		case strings.ContainsRune("-_.!?'#*+@&()", r):
		default:
			return "", false
		}
	}
	return name, true
}

// maxPlausibleScore is a generous upper bound on the score attainable with
// the given number of lines at the given level, mirroring the client's
// scoring rules (line clears, T-spins, back-to-back, combos, drop points).
func maxPlausibleScore(lines, level int, mult float64) int64 {
	l := float64(lines)
	pieces := l*2.5 + 60
	perLevel := l*2500 + 25*l*(l+1) + pieces*400
	return int64(mult*(float64(level)*perLevel+pieces*44)) + 100
}

func (s *Server) handleSubmitScore(w http.ResponseWriter, r *http.Request) {
	var req submitRequest
	if !s.decodeJSON(w, r, &req) {
		return
	}
	g := s.cfg.Game
	name, ok := CleanName(req.Name, g.MaxNameLength)
	if !ok {
		apiError(w, http.StatusBadRequest, "invalid name")
		return
	}
	claims, err := s.sessions.Consume(req.Token)
	if err != nil {
		apiError(w, http.StatusForbidden, err.Error())
		return
	}
	diff, ok := g.Difficulty(claims.Difficulty)
	if !ok {
		apiError(w, http.StatusBadRequest, "difficulty no longer available")
		return
	}
	elapsed := time.Since(claims.StartTime())
	switch {
	case req.Score < 0 || req.Lines < 0 || req.Lines > 1_000_000 || req.DurationMs <= 0:
		apiError(w, http.StatusBadRequest, "invalid result")
		return
	case req.Level < claims.StartLevel || req.Level > g.Levels:
		apiError(w, http.StatusBadRequest, "invalid level")
		return
	case req.Level > claims.StartLevel+req.Lines/diff.LinesPerLevel+1:
		apiError(w, http.StatusBadRequest, "level inconsistent with lines")
		return
	case time.Duration(req.DurationMs)*time.Millisecond > elapsed+5*time.Second:
		apiError(w, http.StatusBadRequest, "duration longer than session")
		return
	case req.Score > maxPlausibleScore(req.Lines, req.Level, diff.ScoreMultiplier):
		apiError(w, http.StatusBadRequest, "implausible score")
		return
	}
	entry := scores.Entry{
		Name: name, Score: req.Score, Lines: req.Lines, Level: req.Level,
		Difficulty: diff.ID, DurationMs: req.DurationMs, Date: time.Now().UTC().Truncate(time.Second),
	}
	rank, err := s.store.Add(entry)
	if err != nil {
		s.log.Error("save score", "err", err)
		apiError(w, http.StatusInternalServerError, "could not save score")
		return
	}
	if rank > 0 {
		s.log.Info("new highscore", "name", name, "score", req.Score, "difficulty", diff.ID, "rank", rank)
	}
	writeJSON(w, http.StatusOK, scoresResponse{Difficulty: diff.ID, Scores: rows(s.store.List(diff.ID)), Rank: rank})
}
