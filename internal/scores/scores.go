// Package scores implements a small, persistent top-N leaderboard.
//
// Each difficulty has its own list. The store is kept in memory and written
// atomically (temp file + fsync + rename) to a JSON file after every change,
// which is plenty for a leaderboard that changes a few times per hour and
// avoids any database dependency.
package scores

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

// Entry is one leaderboard row.
type Entry struct {
	Name       string    `json:"name"`
	Score      int64     `json:"score"`
	Lines      int       `json:"lines"`
	Level      int       `json:"level"`
	Difficulty string    `json:"difficulty"`
	DurationMs int64     `json:"duration_ms"`
	Date       time.Time `json:"date"`
}

type fileFormat struct {
	Version int                `json:"version"`
	Lists   map[string][]Entry `json:"lists"`
}

// Store is a concurrency-safe leaderboard persisted to a file.
type Store struct {
	mu    sync.RWMutex
	path  string
	topN  int
	lists map[string][]Entry
}

// Open loads the store from path, creating an empty one if the file does not
// exist. The directory must exist.
func Open(path string, topN int) (*Store, error) {
	s := &Store{path: path, topN: topN, lists: map[string][]Entry{}}
	b, err := os.ReadFile(path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		return s, nil
	case err != nil:
		return nil, err
	}
	var ff fileFormat
	if err := json.Unmarshal(b, &ff); err != nil {
		return nil, fmt.Errorf("parse %s: %w", path, err)
	}
	for k, v := range ff.Lists {
		sortEntries(v)
		if len(v) > topN {
			v = v[:topN]
		}
		s.lists[k] = v
	}
	return s, nil
}

func sortEntries(e []Entry) {
	sort.SliceStable(e, func(i, j int) bool {
		if e[i].Score != e[j].Score {
			return e[i].Score > e[j].Score
		}
		if e[i].Lines != e[j].Lines {
			return e[i].Lines > e[j].Lines
		}
		return e[i].Date.Before(e[j].Date) // earlier achievement wins ties
	})
}

// List returns a copy of the list for difficulty. The special id "all"
// merges every difficulty.
func (s *Store) List(difficulty string) []Entry {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if difficulty == "all" {
		var all []Entry
		for _, l := range s.lists {
			all = append(all, l...)
		}
		sortEntries(all)
		if len(all) > s.topN {
			all = all[:s.topN]
		}
		return all
	}
	return append([]Entry(nil), s.lists[difficulty]...)
}

// Qualifies reports whether score would enter the list for difficulty.
func (s *Store) Qualifies(difficulty string, score int64) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	l := s.lists[difficulty]
	return score > 0 && (len(l) < s.topN || score > l[len(l)-1].Score)
}

// Add inserts e and persists the store. It returns the 1-based rank of the
// new entry, or 0 if it did not make the list (in which case nothing is
// written).
func (s *Store) Add(e Entry) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	old := s.lists[e.Difficulty]
	l := append(append([]Entry(nil), old...), e)
	sortEntries(l)
	rank := 0
	for i := range l {
		if l[i] == e {
			rank = i + 1
			break
		}
	}
	if rank == 0 || rank > s.topN {
		return 0, nil
	}
	if len(l) > s.topN {
		l = l[:s.topN]
	}
	s.lists[e.Difficulty] = l
	if err := s.saveLocked(); err != nil {
		s.lists[e.Difficulty] = old
		return 0, err
	}
	return rank, nil
}

func (s *Store) saveLocked() error {
	b, err := json.MarshalIndent(fileFormat{Version: 1, Lists: s.lists}, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(s.path)
	tmp, err := os.CreateTemp(dir, ".scores-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName) // no-op after successful rename
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(append(b, '\n')); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpName, s.path)
}
