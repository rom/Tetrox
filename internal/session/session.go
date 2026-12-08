// Package session issues and verifies signed, single-use game session tokens.
//
// When a game starts the browser asks for a token. The token records the
// difficulty, start level and start time and is signed with HMAC-SHA256.
// When a score is submitted the token must be presented; the server checks
// the signature, that the token has not been used before and that the
// claimed play time is consistent with the real elapsed time.
//
// This is not cheat-proof (the game runs in the browser, so a determined
// player can always forge a game) but it stops trivial replay and scripted
// leaderboard spam.
package session

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"
)

// Claims is the signed content of a token.
type Claims struct {
	ID         string `json:"id"`
	Difficulty string `json:"d"`
	StartLevel int    `json:"l"`
	Started    int64  `json:"t"` // unix milliseconds
}

// StartTime returns the start time of the session.
func (c Claims) StartTime() time.Time { return time.UnixMilli(c.Started) }

// Errors returned by Verify / Consume.
var (
	ErrInvalid = errors.New("invalid session token")
	ErrExpired = errors.New("session expired")
	ErrUsed    = errors.New("session already used")
)

// Manager signs and tracks tokens.
type Manager struct {
	key    []byte
	maxAge time.Duration
	now    func() time.Time

	mu   sync.Mutex
	used map[string]time.Time // id -> expiry
}

// NewManager creates a Manager. If key is empty a random key is generated,
// which invalidates outstanding tokens on restart.
func NewManager(key []byte, maxAge time.Duration) (*Manager, error) {
	if len(key) == 0 {
		key = make([]byte, 32)
		if _, err := rand.Read(key); err != nil {
			return nil, err
		}
	}
	return &Manager{key: key, maxAge: maxAge, now: time.Now, used: map[string]time.Time{}}, nil
}

func (m *Manager) sign(b []byte) []byte {
	h := hmac.New(sha256.New, m.key)
	h.Write(b)
	return h.Sum(nil)
}

// Issue creates a new token.
func (m *Manager) Issue(difficulty string, startLevel int) (string, Claims, error) {
	id := make([]byte, 16)
	if _, err := rand.Read(id); err != nil {
		return "", Claims{}, err
	}
	c := Claims{ID: hex.EncodeToString(id), Difficulty: difficulty, StartLevel: startLevel, Started: m.now().UnixMilli()}
	payload, _ := json.Marshal(c)
	enc := base64.RawURLEncoding
	return enc.EncodeToString(payload) + "." + enc.EncodeToString(m.sign(payload)), c, nil
}

// Verify checks a token's signature and age without consuming it.
func (m *Manager) Verify(token string) (Claims, error) {
	var c Claims
	p, s, ok := strings.Cut(token, ".")
	if !ok || len(token) > 512 {
		return c, ErrInvalid
	}
	enc := base64.RawURLEncoding
	payload, err1 := enc.DecodeString(p)
	sig, err2 := enc.DecodeString(s)
	if err1 != nil || err2 != nil || !hmac.Equal(sig, m.sign(payload)) {
		return c, ErrInvalid
	}
	if err := json.Unmarshal(payload, &c); err != nil || c.ID == "" {
		return c, ErrInvalid
	}
	age := m.now().Sub(c.StartTime())
	if age < 0 || age > m.maxAge {
		return c, ErrExpired
	}
	return c, nil
}

// Consume verifies the token and marks it as used. A token can be consumed
// only once.
func (m *Manager) Consume(token string) (Claims, error) {
	c, err := m.Verify(token)
	if err != nil {
		return c, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now()
	if len(m.used) > 4096 {
		for id, exp := range m.used {
			if now.After(exp) {
				delete(m.used, id)
			}
		}
	}
	if _, dup := m.used[c.ID]; dup {
		return c, ErrUsed
	}
	m.used[c.ID] = c.StartTime().Add(m.maxAge)
	return c, nil
}
