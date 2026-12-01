package wt72b

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

// makePair builds one atomic L+R pair sharing seq/epoch/raster/keyness.
func makePair(t *testing.T, seq, prev, epoch uint32, key bool) (lrec, rrec []byte) {
	t.Helper()
	mk := func(eye uint8) []byte {
		h := &FrameHeader{PoseSeq: seq, PrevEncodedSeq: prev, Eye: eye,
			SampleMs: 7.5, CodedW: 1792, CodedH: 1792, Epoch: epoch}
		var hvcc []byte
		if key {
			h.Flags = FrameFlagsBitKey
			hvcc = []byte{0xAB, 0xCD}
		}
		rec, err := MarshalFrame(h, hvcc, []byte{0x01, 0x02, 0x03, 0x04})
		if err != nil {
			t.Fatal(err)
		}
		return rec
	}
	return mk(EyeLeft), mk(EyeRight)
}

func mustSendPair(t *testing.T, s *Server, lrec, rrec []byte) {
	t.Helper()
	if err := s.SendPair(lrec, rrec); err != nil {
		t.Fatalf("SendPair: %v", err)
	}
}

// TestSendPairValidation pins the atomic admission gate: mismatched
// seq/epoch/raster/keyness and stale seq are rejected before touching the
// wire, and nothing is delivered for them.
func TestSendPairValidation(t *testing.T) {
	s, ci := testServer(t, nil)
	c := testDial(t, s, ci)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	l, r := makePair(t, 1, 0, 1, true)
	mustSendPair(t, s, l, r)
	for i := 0; i < 2; i++ {
		if _, err := c.ReceiveEye(ctx); err != nil {
			t.Fatal(err)
		}
	}

	// Mismatched seq.
	l2, _ := makePair(t, 2, 1, 1, false)
	_, r3 := makePair(t, 3, 1, 1, false)
	if err := s.SendPair(l2, r3); !errors.Is(err, ErrPairMismatch) {
		t.Fatalf("seq mismatch: %v", err)
	}
	// Mismatched epoch.
	le, _ := makePair(t, 2, 1, 1, false)
	_, re := makePair(t, 2, 1, 2, false)
	if err := s.SendPair(le, re); !errors.Is(err, ErrPairMismatch) {
		t.Fatalf("epoch mismatch: %v", err)
	}
	// Mixed key/delta.
	lk, _ := makePair(t, 2, 1, 1, true)
	_, rd := makePair(t, 2, 1, 1, false)
	if err := s.SendPair(lk, rd); !errors.Is(err, ErrPairMismatch) {
		t.Fatalf("key mix: %v", err)
	}
	// Raster mismatch (patch R width).
	lr, rr := makePair(t, 2, 1, 1, false)
	rr[24] = 0x00
	rr[25] = 0x04 // 1024 != 1792
	if err := s.SendPair(lr, rr); !errors.Is(err, ErrPairMismatch) {
		t.Fatalf("raster mismatch: %v", err)
	}
	// Stale seq replay.
	lo, ro := makePair(t, 1, 0, 1, true)
	if err := s.SendPair(lo, ro); !errors.Is(err, ErrStalePair) {
		t.Fatalf("stale replay: %v", err)
	}
	// Nothing beyond the first pair may have reached the wire.
	rctx, rcancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer rcancel()
	if _, err := c.ReceiveEye(rctx); err == nil {
		t.Fatal("rejected pair reached the wire")
	}
	st := s.Stats()
	if st.PairSent != 1 {
		t.Fatalf("PairSent=%d, want 1", st.PairSent)
	}
	if st.PairOffered < 1 || st.PairDrops < 4 {
		t.Fatalf("pair accounting: %+v", st)
	}
}

// TestSendEyeNeverBlocks is the regression for the legacy blocking send:
// concurrent offers must always return promptly, never wait on a full queue.
func TestSendEyeNeverBlocks(t *testing.T) {
	// Deterministic core: unstarted server (no consumer, no session). The old
	// blocking second-send would wedge here once producers outnumber slots.
	s, _ := func() (*Server, *CertInfo) {
		t.Helper()
		dir := t.TempDir()
		ci, err := GenerateCert(CertOptions{
			CertFile: dir + "/leaf.pem", KeyFile: dir + "/key.pem", Days: 7,
		})
		if err != nil {
			t.Fatal(err)
		}
		srv, err := NewServer(Config{Bind: "127.0.0.1:0", CertFile: ci.CertFile,
			KeyFile: ci.KeyFile, QueuePerEye: 1})
		if err != nil {
			t.Fatal(err)
		}
		return srv, ci
	}()
	const n = 16
	var wg sync.WaitGroup
	done := make(chan struct{})
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			rec := synthFrame(t, uint8(i%2), true, uint32(i+1), 0, 32)
			_ = rec
			// Build directly to avoid t.Helper in goroutine races; reuse.
			if _, err := s.SendEye(rec); err != nil {
				t.Errorf("SendEye: %v", err)
			}
		}(i)
	}
	go func() {
		wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("SendEye blocked under concurrent flood (regression)")
	}
	st := s.Stats()
	if st.DropsL+st.DropsR != n {
		t.Fatalf("no-session flood drops=%d, want %d", st.DropsL+st.DropsR, n)
	}

	// Live variant: with a draining session, a 50-way flood still returns.
	s2, ci2 := testServer(t, func(c *Config) { c.QueuePerEye = 1 })
	c2 := testDial(t, s2, ci2)
	_ = c2
	var wg2 sync.WaitGroup
	done2 := make(chan struct{})
	for i := 0; i < 50; i++ {
		wg2.Add(1)
		go func(i int) {
			defer wg2.Done()
			rec := synthFrame(t, uint8(i%2), true, uint32(100+i), 0, 32)
			if _, err := s2.SendEye(rec); err != nil {
				t.Errorf("live SendEye: %v", err)
			}
		}(i)
	}
	go func() {
		wg2.Wait()
		close(done2)
	}()
	select {
	case <-done2:
	case <-time.After(10 * time.Second):
		t.Fatal("live SendEye blocked under flood")
	}
}

// TestPoseMonotonicIngress pins the mailbox against reordered datagrams: a
// newer sample must never be replaced by an older sequence.
func TestPoseMonotonicIngress(t *testing.T) {
	s, ci := testServer(t, nil)
	c := testDial(t, s, ci)

	if err := c.SendPose(testPose(5)); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	out := make([]byte, PoseLen)
	for {
		if n := s.LatestPose(out); n == PoseLen {
			if p, _ := ParsePose(out); p.Seq == 5 {
				break
			}
		}
		if time.Now().After(deadline) {
			t.Fatal("seq 5 never arrived")
		}
		time.Sleep(5 * time.Millisecond)
	}
	// Reordered older sample arrives late: mailbox must keep seq 5.
	if err := c.SendPose(testPose(3)); err != nil {
		t.Fatal(err)
	}
	time.Sleep(400 * time.Millisecond)
	s.LatestPose(out)
	if p, _ := ParsePose(out); p.Seq != 5 {
		t.Fatalf("reordered seq overwrote mailbox: got %d want 5", p.Seq)
	}
	st := s.Stats()
	if st.PosesReceived < 1 || st.PosesStale < 1 {
		t.Fatalf("pose accounting: %+v", st)
	}
	// Duplicate of the current seq is stale too.
	if err := c.SendPose(testPose(5)); err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	st2 := s.Stats()
	if st2.PosesStale < st.PosesStale+1 {
		t.Fatalf("duplicate not counted stale: %+v", st2)
	}
}

// TestBusyDemandsRekey pins the one-live-pair rule: a busy second offer fails
// fast (no wait) and arms rekey, after which only a synchronized key pair
// with a bumped epoch is admitted.
func TestBusyDemandsRekey(t *testing.T) {
	s, ci := testServer(t, nil)
	c := testDial(t, s, ci)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	l, r := makePair(t, 1, 0, 1, true)
	mustSendPair(t, s, l, r)
	for i := 0; i < 2; i++ {
		if _, err := c.ReceiveEye(ctx); err != nil {
			t.Fatal(err)
		}
	}

	// Simulate a live in-flight pair held by another producer.
	s.pairInFlight.Store(true)
	l2, r2 := makePair(t, 2, 1, 1, false)
	t0 := time.Now()
	err := s.SendPair(l2, r2)
	dt := time.Since(t0)
	s.pairInFlight.Store(false)
	if !errors.Is(err, ErrBusy) {
		t.Fatalf("busy: %v", err)
	}
	if dt > 2*time.Second {
		t.Fatalf("busy offer waited %v (must not wait)", dt)
	}
	if !s.NeedsRekey() {
		t.Fatal("busy drop did not arm rekey")
	}

	// Dependent delta with the old epoch is rejected, never forwarded.
	l3, r3 := makePair(t, 2, 1, 1, false)
	if err := s.SendPair(l3, r3); !errors.Is(err, ErrRekeyRequired) {
		t.Fatalf("post-busy delta: %v", err)
	}
	// Same-epoch key is not new: still rejected.
	lk, rk := makePair(t, 2, 1, 1, true)
	if err := s.SendPair(lk, rk); !errors.Is(err, ErrRekeyRequired) {
		t.Fatalf("same-epoch key: %v", err)
	}
	// New synchronized key epoch is admitted and clears rekey.
	ln, rn := makePair(t, 2, 1, 2, true)
	mustSendPair(t, s, ln, rn)
	// The IDR signal stays surfaced until the host consumes it through a
	// pose read; consume it here before asserting the gate is clear.
	if err := c.SendPose(testPose(50)); err != nil {
		t.Fatal(err)
	}
	out := make([]byte, PoseLen)
	dl := time.Now().Add(5 * time.Second)
	for {
		if n := s.LatestPose(out); n == PoseLen {
			if p, _ := ParsePose(out); p.Seq == 50 {
				break
			}
		}
		if time.Now().After(dl) {
			t.Fatal("pose never arrived to consume IDR")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if s.NeedsRekey() {
		t.Fatal("rekey not cleared by synchronized key epoch")
	}
	for i := 0; i < 2; i++ {
		f, err := c.ReceiveEye(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if f.Header.Epoch != 2 || !f.Header.IsKey() {
			t.Fatalf("recovery frame: %+v", f.Header)
		}
	}
	rctx, rcancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer rcancel()
	if _, err := c.ReceiveEye(rctx); err == nil {
		t.Fatal("rejected dependent delta reached the wire")
	}
}

// TestSessionFenceDrainsStale pins the generation fence: media admitted under
// an old viewer session never reaches the new viewer, and the new session
// starts from a demanded key pair.
func TestSessionFenceDrainsStale(t *testing.T) {
	s, ci := testServer(t, nil)
	c1 := testDial(t, s, ci)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	l, r := makePair(t, 1, 0, 1, true)
	mustSendPair(t, s, l, r)
	for i := 0; i < 2; i++ {
		if _, err := c1.ReceiveEye(ctx); err != nil {
			t.Fatal(err)
		}
	}
	// Queue legacy diagnostics, then rotate the viewer session.
	for i := 0; i < 4; i++ {
		if _, err := s.SendEye(synthFrame(t, uint8(i%2), false, 40, 39, 16)); err != nil {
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
	// No stale media may greet the new viewer.
	rctx, rcancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
	defer rcancel()
	if _, err := c2.ReceiveEye(rctx); err == nil {
		t.Fatal("stale session media reached new viewer")
	}
	// Fresh session surfaces IDR through the pose mailbox.
	if err := c2.SendPose(testPose(7)); err != nil {
		t.Fatal(err)
	}
	out := make([]byte, PoseLen)
	dl := time.Now().Add(5 * time.Second)
	for {
		if n := s.LatestPose(out); n == PoseLen {
			if p, _ := ParsePose(out); p.Seq == 7 {
				break
			}
		}
		if time.Now().After(dl) {
			t.Fatal("pose never arrived on new session")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if p, _ := ParsePose(out); p.Flags&PoseFlagsBitIDR == 0 {
		t.Fatal("fresh session did not signal IDR through pose flags")
	}
	// First media on the new generation must be a key pair with reset
	// dependencies (fresh stream: prev=0, strictly newer epoch).
	ld, rd := makePair(t, 8, 7, 1, false)
	if err := s.SendPair(ld, rd); !errors.Is(err, ErrRekeyRequired) {
		t.Fatalf("new-session delta: %v", err)
	}
	lk, rk := makePair(t, 8, 0, 2, true)
	mustSendPair(t, s, lk, rk)
	for i := 0; i < 2; i++ {
		f, err := c2.ReceiveEye(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if f.Header.PoseSeq != 8 || f.Header.Epoch != 2 || !f.Header.IsKey() {
			t.Fatalf("new-session frame: %+v", f.Header)
		}
	}
}

// TestSingleEyeStallDemandsStereoRekey deliberately forces a one-pair failure
// (expired offer deadline) and proves the transport never forwards the
// orphaned dependent delta: only a new synchronized key epoch crosses.
func TestSingleEyeStallDemandsStereoRekey(t *testing.T) {
	s, ci := testServer(t, nil)
	c := testDial(t, s, ci)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	l, r := makePair(t, 1, 0, 1, true)
	mustSendPair(t, s, l, r)
	for i := 0; i < 2; i++ {
		if _, err := c.ReceiveEye(ctx); err != nil {
			t.Fatal(err)
		}
	}

	// Force the next pair to miss its offer deadline (one-eye stall model:
	// the pair cannot enter the wire in time).
	oldTimeout := s.cfg.PairTimeout
	s.cfg.PairTimeout = time.Nanosecond
	ld, rd := makePair(t, 2, 1, 1, false)
	t0 := time.Now()
	ferr := s.SendPair(ld, rd)
	fdt := time.Since(t0)
	s.cfg.PairTimeout = oldTimeout
	if ferr == nil {
		t.Fatal("expired deadline pair unexpectedly sent")
	}
	if fdt > 5*time.Second {
		t.Fatalf("stale stream not aborted promptly: %v", fdt)
	}
	if !s.NeedsRekey() {
		t.Fatal("failed pair did not arm rekey/IDR")
	}
	// IDR is surfaced through the pose mailbox for the native consumer.
	if err := c.SendPose(testPose(11)); err != nil {
		t.Fatal(err)
	}
	out := make([]byte, PoseLen)
	dl := time.Now().Add(5 * time.Second)
	for {
		if n := s.LatestPose(out); n == PoseLen {
			if p, _ := ParsePose(out); p.Seq == 11 {
				break
			}
		}
		if time.Now().After(dl) {
			t.Fatal("pose never arrived after failure")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if p, _ := ParsePose(out); p.Flags&PoseFlagsBitIDR == 0 {
		t.Fatal("failure did not surface IDR through pose flags")
	}
	// The orphaned delta epoch is dead: rejected even with a live deadline.
	if err := s.SendPair(ld, rd); !errors.Is(err, ErrRekeyRequired) {
		t.Fatalf("stale-epoch delta: %v", err)
	}
	// Only the new synchronized key epoch crosses; the wire never saw the
	// epoch-1 seq-2 delta.
	ln, rn := makePair(t, 2, 1, 2, true)
	mustSendPair(t, s, ln, rn)
	seen := map[uint8]uint32{}
	for i := 0; i < 2; i++ {
		f, err := c.ReceiveEye(ctx)
		if err != nil {
			t.Fatal(err)
		}
		seen[f.Header.Eye] = f.Header.Epoch
		if f.Header.PoseSeq != 2 || !f.Header.IsKey() {
			t.Fatalf("recovery frame: %+v", f.Header)
		}
	}
	if seen[0] != 2 || seen[1] != 2 {
		t.Fatalf("cross-epoch send: %v", seen)
	}
	rctx, rcancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer rcancel()
	if _, err := c.ReceiveEye(rctx); err == nil {
		t.Fatal("extra stale frame on wire after recovery")
	}
	st := s.Stats()
	if st.PairSent != 2 {
		t.Fatalf("PairSent=%d, want 2 (seq1 key + seq2 recovery key)", st.PairSent)
	}
}

// makeAsymPair builds one L+R pair sharing seq/epoch/raster where exactly one
// eye is a small key (prev=0) and the other is a delta with intact dependency
// (prev=deltaPrev). leftIsKey selects which eye carries the key.
func makeAsymPair(t *testing.T, seq, keyPrev, deltaPrev, epoch uint32, leftIsKey bool) (lrec, rrec []byte) {
	t.Helper()
	mkKey := func(eye uint8) []byte {
		h := &FrameHeader{PoseSeq: seq, PrevEncodedSeq: keyPrev, Eye: eye,
			SampleMs: 7.5, CodedW: 1792, CodedH: 1792, Epoch: epoch}
		h.Flags = FrameFlagsBitKey
		rec, err := MarshalFrame(h, []byte{0xAB, 0xCD}, []byte{0x01, 0x02, 0x03, 0x04})
		if err != nil {
			t.Fatal(err)
		}
		return rec
	}
	mkDelta := func(eye uint8) []byte {
		h := &FrameHeader{PoseSeq: seq, PrevEncodedSeq: deltaPrev, Eye: eye,
			SampleMs: 7.5, CodedW: 1792, CodedH: 1792, Epoch: epoch}
		rec, err := MarshalFrame(h, nil, []byte{0x01, 0x02, 0x03, 0x04})
		if err != nil {
			t.Fatal(err)
		}
		return rec
	}
	if leftIsKey {
		return mkKey(EyeLeft), mkDelta(EyeRight)
	}
	return mkDelta(EyeLeft), mkKey(EyeRight)
}

// TestSingleEyeContinuityAcceptsSmallKey pins the bounded exception: in an
// existing epoch, one small key (prev=0) plus an intact delta (prev==last)
// is admitted and advances continuity without demanding a new epoch.
func TestSingleEyeContinuityAcceptsSmallKey(t *testing.T) {
	s, ci := testServer(t, nil)
	c := testDial(t, s, ci)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	l, r := makePair(t, 1, 0, 1, true)
	mustSendPair(t, s, l, r)
	for i := 0; i < 2; i++ {
		if _, err := c.ReceiveEye(ctx); err != nil {
			t.Fatal(err)
		}
	}
	// Consume the fresh-session IDR signal so continuity starts clean.
	if err := c.SendPose(testPose(50)); err != nil {
		t.Fatal(err)
	}
	out := make([]byte, PoseLen)
	dl := time.Now().Add(5 * time.Second)
	for {
		if n := s.LatestPose(out); n == PoseLen {
			if p, _ := ParsePose(out); p.Seq == 50 {
				break
			}
		}
		if time.Now().After(dl) {
			t.Fatal("pose never arrived to consume IDR")
		}
		time.Sleep(5 * time.Millisecond)
	}

	// Left-only small IDR at slot 2: left key prev=0, right delta prev=1.
	la, ra := makeAsymPair(t, 2, 0, 1, 1, true)
	mustSendPair(t, s, la, ra)
	for i := 0; i < 2; i++ {
		f, err := c.ReceiveEye(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if f.Header.PoseSeq != 2 || f.Header.Epoch != 1 {
			t.Fatalf("asym frame identity: %+v", f.Header)
		}
	}
	// Key eye reset implicit; delta eye intact. Next delta continues from 2.
	l3, r3 := makePair(t, 3, 2, 1, false)
	mustSendPair(t, s, l3, r3)
	for i := 0; i < 2; i++ {
		if _, err := c.ReceiveEye(ctx); err != nil {
			t.Fatal(err)
		}
	}
	// Right-only variant also admitted.
	la2, ra2 := makeAsymPair(t, 4, 0, 3, 1, false)
	mustSendPair(t, s, la2, ra2)
	for i := 0; i < 2; i++ {
		f, err := c.ReceiveEye(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if f.Header.PoseSeq != 4 {
			t.Fatalf("right-key asym: %+v", f.Header)
		}
	}
	if s.NeedsRekey() {
		t.Fatal("continuity single-eye key must not arm rekey")
	}
	st := s.Stats()
	if st.PairSent != 4 {
		t.Fatalf("PairSent=%d, want 4", st.PairSent)
	}
}

// TestSingleEyeBounds pins the guardrails: oversize single keys, wrong prev
// references, and single keys during rekey are all rejected; paired recovery
// still works and the wire never sees the rejected pair.
func TestSingleEyeBounds(t *testing.T) {
	s, ci := testServer(t, nil)
	c := testDial(t, s, ci)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	l, r := makePair(t, 1, 0, 1, true)
	mustSendPair(t, s, l, r)
	for i := 0; i < 2; i++ {
		if _, err := c.ReceiveEye(ctx); err != nil {
			t.Fatal(err)
		}
	}

	// Oversize single key (>500000 B AU) rejected as mismatch.
	bigAU := make([]byte, SingleEyeKeyMaxAU+1)
	for i := range bigAU {
		bigAU[i] = 0xAB
	}
	hk := &FrameHeader{PoseSeq: 2, PrevEncodedSeq: 0, Eye: EyeLeft,
		SampleMs: 7.5, CodedW: 1792, CodedH: 1792, Epoch: 1, Flags: FrameFlagsBitKey}
	bigL, err := MarshalFrame(hk, []byte{0xAB, 0xCD}, bigAU)
	if err != nil {
		t.Fatal(err)
	}
	hd := &FrameHeader{PoseSeq: 2, PrevEncodedSeq: 1, Eye: EyeRight,
		SampleMs: 7.5, CodedW: 1792, CodedH: 1792, Epoch: 1}
	bigR, err := MarshalFrame(hd, nil, []byte{0x01, 0x02})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SendPair(bigL, bigR); !errors.Is(err, ErrPairMismatch) {
		t.Fatalf("oversize single key: %v", err)
	}

	// Key prev must be 0.
	lk, rk := makeAsymPair(t, 2, 1, 1, 1, true)
	if err := s.SendPair(lk, rk); !errors.Is(err, ErrPairMismatch) {
		t.Fatalf("key prev!=0: %v", err)
	}
	// Delta dependency must be intact (prev==last==1).
	ld, rd := makeAsymPair(t, 2, 0, 99, 1, true)
	_ = ld
	_ = rd
	// Build delta with wrong prev explicitly.
	hdbad := &FrameHeader{PoseSeq: 2, PrevEncodedSeq: 99, Eye: EyeRight,
		SampleMs: 7.5, CodedW: 1792, CodedH: 1792, Epoch: 1}
	rBad, err := MarshalFrame(hdbad, nil, []byte{0x01})
	if err != nil {
		t.Fatal(err)
	}
	hk2 := &FrameHeader{PoseSeq: 2, PrevEncodedSeq: 0, Eye: EyeLeft,
		SampleMs: 7.5, CodedW: 1792, CodedH: 1792, Epoch: 1, Flags: FrameFlagsBitKey}
	lOk, err := MarshalFrame(hk2, []byte{0xAB}, []byte{0x01})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SendPair(lOk, rBad); !errors.Is(err, ErrPairMismatch) {
		t.Fatalf("delta prev!=last: %v", err)
	}

	// New-epoch single key while in continuity (epoch != last) rejected.
	le, re := makeAsymPair(t, 2, 0, 1, 2, true)
	if err := s.SendPair(le, re); !errors.Is(err, ErrPairMismatch) {
		t.Fatalf("new-epoch single key: %v", err)
	}

	// Force rekey via busy, then single-eye small must demand paired keys.
	s.pairInFlight.Store(true)
	lb, rb := makePair(t, 2, 1, 1, false)
	if err := s.SendPair(lb, rb); !errors.Is(err, ErrBusy) {
		t.Fatalf("busy: %v", err)
	}
	s.pairInFlight.Store(false)
	if !s.NeedsRekey() {
		t.Fatal("busy must arm rekey")
	}
	ls, rs := makeAsymPair(t, 2, 0, 1, 1, true)
	if err := s.SendPair(ls, rs); err == nil {
		t.Fatal("single-eye during rekey must be rejected")
	}
	// Paired-key recovery with ordered refs still clears rekey.
	ln, rn := makePair(t, 2, 1, 2, true)
	mustSendPair(t, s, ln, rn)
	if err := c.SendPose(testPose(50)); err != nil {
		t.Fatal(err)
	}
	out := make([]byte, PoseLen)
	dl := time.Now().Add(5 * time.Second)
	for {
		if n := s.LatestPose(out); n == PoseLen {
			if p, _ := ParsePose(out); p.Seq == 50 {
				break
			}
		}
		if time.Now().After(dl) {
			t.Fatal("pose never arrived to consume IDR")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if s.NeedsRekey() {
		t.Fatal("paired recovery must clear rekey")
	}
	for i := 0; i < 2; i++ {
		if _, err := c.ReceiveEye(ctx); err != nil {
			t.Fatal(err)
		}
	}
	rctx, rcancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer rcancel()
	// Drain check: only the 2 admitted pairs (seq1 + recovery seq2) reached wire.
	// seq1 (2 frames) + recovery (2 frames) = 4 reads total; we consumed 2+2
	// already, so nothing extra may remain.
	if _, err := c.ReceiveEye(rctx); err == nil {
		t.Fatal("rejected single-eye pair reached the wire")
	}
}
