package scores

import (
	"path/filepath"
	"testing"
	"time"
)

func TestTopNAndPersistence(t *testing.T) {
	p := filepath.Join(t.TempDir(), "s.json")
	s, err := Open(p, 3)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	for i, sc := range []int64{100, 500, 300, 50, 400} {
		rank, err := s.Add(Entry{Name: "p", Score: sc, Difficulty: "normal", Date: now.Add(time.Duration(i) * time.Second)})
		if err != nil {
			t.Fatal(err)
		}
		if sc == 50 && rank != 0 {
			t.Errorf("50 should not qualify, got rank %d", rank)
		}
		if sc == 400 && rank != 2 {
			t.Errorf("400 should be rank 2, got %d", rank)
		}
	}
	l := s.List("normal")
	if len(l) != 3 || l[0].Score != 500 || l[2].Score != 300 {
		t.Fatalf("unexpected list %+v", l)
	}
	s2, err := Open(p, 3)
	if err != nil {
		t.Fatal(err)
	}
	if got := s2.List("normal"); len(got) != 3 || got[0].Score != 500 {
		t.Fatalf("reload mismatch %+v", got)
	}
	if !s2.Qualifies("normal", 301) || s2.Qualifies("normal", 299) || !s2.Qualifies("easy", 1) {
		t.Error("Qualifies wrong")
	}
	s2.Add(Entry{Name: "e", Score: 9999, Difficulty: "easy", Date: now})
	if all := s2.List("all"); all[0].Score != 9999 || len(all) != 3 {
		t.Errorf("all list wrong: %+v", all)
	}
}
