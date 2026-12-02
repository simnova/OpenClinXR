// Offline fault-injection test for the timeout-recovery overlay (no Quest,
// no GPU). Verifies the opt-in one-shot replay fires exactly once on the
// /frame (experiment) route, goes through the REAL SendPairGen admission
// gate with a stale generation (production rekey marking), and leaves the
// default path byte-identical when the overlay is unconfigured (covered by
// the stock offline tests, which post to /ready only).
package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

func waitGen(t *testing.T, h http.Handler, base string, wantSeq uint32) string {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		code, v := getPose(t, h, base)
		if code == 200 {
			seq := uint32(v["seq"].(float64))
			if seq == wantSeq {
				genStr, _ := v["generation"].(string)
				return genStr
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("pose %d never arrived via gateway", wantSeq)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// TestFaultInjectOnce drives the overlay through HTTP on the experiment
// route: admit a key pair, then a delta at the trigger ordinal; the trigger
// offer is held and forced into the real stale-generation gate (409 +
// recover, server rekey armed). The next delta on the old epoch must then
// demand rekey, and a fresh-epoch key must be admitted. A further offer
// proves the one-shot fired only once.
func TestFaultInjectOnce(t *testing.T) {
	s, ci := testLaneServer(t)
	c := testViewer(t, s, ci)
	g := newTestGateway(s)
	g.faultAfter = 1
	g.faultHold = 130 * time.Millisecond
	h := http.HandlerFunc(g.root)
	base := "/tcap"

	if err := c.SendPose(testPose(11)); err != nil {
		t.Fatal(err)
	}
	genStr := waitGen(t, h, base, 11)
	oct := map[string]string{"Origin": testOrigin, "Content-Type": "application/octet-stream",
		"X-Capture-Generation": genStr}

	// First offer on the experiment route: epoch-1 key, admitted.
	l := testFrame(t, 0, 11, 1, 0, true)
	r := testFrame(t, 1, 11, 1, 0, true)
	if code, b := doReq(t, h, "POST", base+"/frame", oct, pairBody(l, r)); code != 200 {
		t.Fatalf("first admit = %d %s, want 200", code, b)
	}
	if g.faultFired {
		t.Fatal("fault must not fire before the trigger ordinal")
	}

	// Second offer (admitted==1 == trigger): held ~130ms then forced into
	// the real stale-generation gate.
	if err := c.SendPose(testPose(12)); err != nil {
		t.Fatal(err)
	}
	_ = waitGen(t, h, base, 12)
	l2 := testFrame(t, 0, 12, 1, 11, false)
	r2 := testFrame(t, 1, 12, 1, 11, false)
	t0 := time.Now()
	code, b := doReq(t, h, "POST", base+"/frame", oct, pairBody(l2, r2))
	dt := time.Since(t0)
	if code != 409 || !strings.Contains(string(b), "stale-generation") {
		t.Fatalf("fault offer = %d %s, want 409 stale-generation", code, b)
	}
	if dt < 125*time.Millisecond {
		t.Fatalf("fault hold = %v, want >= 125ms", dt)
	}
	var fv map[string]any
	_ = json.Unmarshal(b, &fv)
	if fv["recover"] != true {
		t.Fatal("fault return must demand recovery")
	}
	if !s.NeedsRekey() {
		t.Fatal("server must arm rekey after the forced stale-generation failure")
	}

	// Next delta on the old epoch is refused (recovery preserved, not
	// bypassed): dependency invalidation intact.
	if err := c.SendPose(testPose(13)); err != nil {
		t.Fatal(err)
	}
	_ = waitGen(t, h, base, 13)
	l3 := testFrame(t, 0, 13, 1, 11, false)
	r3 := testFrame(t, 1, 13, 1, 11, false)
	if code, b := doReq(t, h, "POST", base+"/frame", oct, pairBody(l3, r3)); code != 409 {
		t.Fatalf("post-fault delta = %d %s, want 409 rekey-required", code, b)
	}

	// Fresh-epoch key pair clears recovery and is admitted.
	if err := c.SendPose(testPose(14)); err != nil {
		t.Fatal(err)
	}
	_ = waitGen(t, h, base, 14)
	l4 := testFrame(t, 0, 14, 2, 0, true)
	r4 := testFrame(t, 1, 14, 2, 0, true)
	if code, b := doReq(t, h, "POST", base+"/frame", oct, pairBody(l4, r4)); code != 200 {
		t.Fatalf("recovery key = %d %s, want 200", code, b)
	}
	if s.NeedsRekey() {
		t.Fatal("fresh paired key must clear rekey")
	}

	// One-shot: a later offer is NOT held (fast path, delta on epoch 2).
	if err := c.SendPose(testPose(15)); err != nil {
		t.Fatal(err)
	}
	_ = waitGen(t, h, base, 15)
	l5 := testFrame(t, 0, 15, 2, 14, false)
	r5 := testFrame(t, 1, 15, 2, 14, false)
	t0 = time.Now()
	code, _ = doReq(t, h, "POST", base+"/frame", oct, pairBody(l5, r5))
	if dt := time.Since(t0); dt > 100*time.Millisecond {
		t.Fatalf("post one-shot offer held %v, want fast path", dt)
	}
	if code != 200 {
		t.Fatalf("post one-shot offer = %d, want 200", code)
	}
}

// TestFaultDisabledLeavesStockPath verifies the overlay is inert without
// configuration: a pair on the experiment route is admitted normally.
func TestFaultDisabledLeavesStockPath(t *testing.T) {
	s, ci := testLaneServer(t)
	c := testViewer(t, s, ci)
	g := newTestGateway(s) // faultAfter stays 0 = disabled
	h := http.HandlerFunc(g.root)
	base := "/tcap"

	if err := c.SendPose(testPose(21)); err != nil {
		t.Fatal(err)
	}
	genStr := waitGen(t, h, base, 21)
	oct := map[string]string{"Origin": testOrigin, "Content-Type": "application/octet-stream",
		"X-Capture-Generation": genStr}
	l := testFrame(t, 0, 21, 1, 0, true)
	r := testFrame(t, 1, 21, 1, 0, true)
	if code, b := doReq(t, h, "POST", base+"/frame", oct, pairBody(l, r)); code != 200 {
		t.Fatalf("stock admit = %d %s, want 200", code, b)
	}
	if g.faultFired {
		t.Fatal("fault must never fire when disabled")
	}
}
