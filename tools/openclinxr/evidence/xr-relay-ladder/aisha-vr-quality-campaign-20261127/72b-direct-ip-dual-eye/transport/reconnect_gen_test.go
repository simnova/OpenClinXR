package wt72b

import (
	"context"
	"errors"
	"testing"
	"time"
)

// TestGenerationIsAtomicNoSort pins the capture fence input: Generation()
// is a single atomic load that bumps per accepted viewer session, without
// going through the Stats sort path.
func TestGenerationIsAtomicNoSort(t *testing.T) {
	s, ci := testServer(t, nil)
	if got := s.Generation(); got != 0 {
		t.Fatalf("pre-session generation = %d, want 0", got)
	}
	c1 := testDial(t, s, ci)
	gen1 := s.Generation()
	if gen1 == 0 || gen1 == UnknownGen {
		t.Fatalf("session generation = %d, want nonzero live", gen1)
	}
	c1.Close()
	deadline := time.Now().Add(5 * time.Second)
	for s.Stats().HasSession && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if s.Stats().HasSession {
		t.Fatal("old session did not clear")
	}
	// Generation does not move on disconnect, only on the next accept.
	if got := s.Generation(); got != gen1 {
		t.Fatalf("disconnect moved generation %d -> %d", gen1, got)
	}
	c2 := testDial(t, s, ci)
	defer c2.Close()
	gen2 := s.Generation()
	if gen2 != gen1+1 {
		t.Fatalf("reconnect generations = %d -> %d, want +1", gen1, gen2)
	}
}

// TestSendPairGenFencesCaptureGeneration pins the render-to-offer fence: a
// pair bound to the old capture generation is dropped (counted, rekey armed)
// after a viewer rotation and never reaches the new viewer, while the same
// seq reused under the new generation is accepted as a fresh stream.
func TestSendPairGenFencesCaptureGeneration(t *testing.T) {
	s, ci := testServer(t, nil)
	c1 := testDial(t, s, ci)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	gen1 := s.Generation()
	l, r := makePair(t, 1, 0, 1, true)
	if err := s.SendPairGen(gen1, l, r); err != nil {
		t.Fatalf("gen1 pair: %v", err)
	}
	for i := 0; i < 2; i++ {
		if _, err := c1.ReceiveEye(ctx); err != nil {
			t.Fatal(err)
		}
	}

	c1.Close()
	deadline := time.Now().Add(5 * time.Second)
	for s.Stats().HasSession && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if s.Stats().HasSession {
		t.Fatal("old session did not clear")
	}
	c2 := testDial(t, s, ci)
	defer c2.Close()
	gen2 := s.Generation()
	if gen2 == gen1 || gen2 == UnknownGen {
		t.Fatalf("rotation gens = %d -> %d", gen1, gen2)
	}

	// Late old-gen completion: newer seq, valid shape, but bound to the dead
	// viewer. Must fail closed with no wire.
	lo, ro := makePair(t, 2, 1, 1, false)
	if err := s.SendPairGen(gen1, lo, ro); !errors.Is(err, ErrStaleGen) {
		t.Fatalf("stale capture gen: %v, want ErrStaleGen", err)
	}
	if !s.NeedsRekey() {
		t.Fatal("stale capture did not arm rekey")
	}
	rctx, rcancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer rcancel()
	if _, err := c2.ReceiveEye(rctx); err == nil {
		t.Fatal("stale-generation pair reached the new viewer")
	}

	// Unknown generation fails closed too.
	lu, ru := makePair(t, 2, 1, 1, false)
	if err := s.SendPairGen(UnknownGen, lu, ru); !errors.Is(err, ErrNoSession) {
		t.Fatalf("unknown gen: %v, want ErrNoSession", err)
	}

	// Reconnected browser reusing seq 1 starts a fresh stream: source
	// history cleared on rotation, so keys at seq 1 are admitted.
	lk, rk := makePair(t, 1, 0, 1, true)
	if err := s.SendPairGen(gen2, lk, rk); err != nil {
		t.Fatalf("reconnected seq1: %v", err)
	}
	for i := 0; i < 2; i++ {
		f, err := c2.ReceiveEye(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if f.Header.PoseSeq != 1 || !f.Header.IsKey() {
			t.Fatalf("reconnected frame: %+v", f.Header)
		}
	}
	st := s.Stats()
	if st.PairSent != 2 {
		t.Fatalf("PairSent=%d, want 2 (pre-rotation + reconnected)", st.PairSent)
	}
	if st.Generation != gen2 {
		t.Fatalf("stats generation=%d, want %d", st.Generation, gen2)
	}
}
