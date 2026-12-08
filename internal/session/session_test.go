package session

import (
	"testing"
	"time"
)

func TestIssueConsume(t *testing.T) {
	m, _ := NewManager(nil, time.Hour)
	tok, c, err := m.Issue("normal", 3)
	if err != nil {
		t.Fatal(err)
	}
	got, err := m.Consume(tok)
	if err != nil || got != c {
		t.Fatalf("consume: %v %+v", err, got)
	}
	if _, err := m.Consume(tok); err != ErrUsed {
		t.Fatalf("replay should fail, got %v", err)
	}
	if _, err := m.Verify(tok[:len(tok)-2] + "AA"); err != ErrInvalid {
		t.Fatalf("tampered token accepted: %v", err)
	}
	other, _ := NewManager(nil, time.Hour)
	if _, err := other.Verify(tok); err != ErrInvalid {
		t.Fatal("token from another key accepted")
	}
}

func TestExpiry(t *testing.T) {
	m, _ := NewManager([]byte("0123456789abcdef0123"), time.Minute)
	tok, _, _ := m.Issue("normal", 1)
	m.now = func() time.Time { return time.Now().Add(2 * time.Minute) }
	if _, err := m.Verify(tok); err != ErrExpired {
		t.Fatalf("want expired, got %v", err)
	}
}
