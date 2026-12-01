package wt72b

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

func testServer(t *testing.T, extra func(*Config)) (*Server, *CertInfo) {
	t.Helper()
	dir := t.TempDir()
	ci, err := GenerateCert(CertOptions{
		CertFile: filepath.Join(dir, "leaf.pem"),
		KeyFile:  filepath.Join(dir, "leaf-key.pem"),
		Days:     7,
	})
	if err != nil {
		t.Fatal(err)
	}
	cfg := Config{Bind: "127.0.0.1:0", CertFile: ci.CertFile, KeyFile: ci.KeyFile}
	if extra != nil {
		extra(&cfg)
	}
	s, err := NewServer(cfg)
	if err != nil {
		t.Fatal(err)
	}
	addr, err := s.Start(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("bound %v", addr)
	t.Cleanup(s.Stop)
	return s, ci
}

func testDial(t *testing.T, s *Server, ci *CertInfo) *Client {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	url := fmt.Sprintf("https://%s%s", s.Addr().String(), DefaultPath)
	c, err := Dial(ctx, url, ci.FprintDER, "127.0.0.1", "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	return c
}

func TestRejectNonIPBind(t *testing.T) {
	if _, err := NewServer(Config{Bind: "localhost:4433", CertFile: "c", KeyFile: "k"}); err == nil {
		t.Fatal("hostname bind accepted; explicit IP required")
	}
}

func TestLoopbackPoseAndPing(t *testing.T) {
	s, ci := testServer(t, nil)
	c := testDial(t, s, ci)

	if err := c.SendRawPose(MarshalPose(testPose(3))); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	var n int
	out := make([]byte, PoseLen)
	for time.Now().Before(deadline) {
		if n = s.LatestPose(out); n == PoseLen {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if n != PoseLen {
		t.Fatal("pose never arrived")
	}
	p, err := ParsePose(out)
	if err != nil {
		t.Fatal(err)
	}
	if p.Seq != 3 {
		t.Fatalf("seq = %d", p.Seq)
	}
	// New session must signal one synchronized IDR via flags bit0.
	if p.Flags&PoseFlagsBitIDR == 0 {
		t.Fatal("fresh session did not signal IDR through pose flags")
	}
	// Signal clears after first read.
	out2 := make([]byte, PoseLen)
	if s.LatestPose(out2) != PoseLen {
		t.Fatal("second read failed")
	}
	p2, _ := ParsePose(out2)
	if p2.Flags&PoseFlagsBitIDR != 0 {
		t.Fatal("IDR signal did not clear after first read")
	}

	// Malformed datagrams are rejected without clobbering the pose.
	if err := c.Sess.SendDatagram([]byte("Q72P short")); err != nil {
		t.Fatal(err)
	}
	time.Sleep(200 * time.Millisecond)
	if got := s.Stats().Malformed; got == 0 {
		t.Fatal("malformed datagram not counted")
	}
	out3 := make([]byte, PoseLen)
	s.LatestPose(out3)
	p3, _ := ParsePose(out3)
	if p3.Seq != 3 {
		t.Fatalf("malformed datagram clobbered pose: %d", p3.Seq)
	}

	// Ingress RTT via verbatim Q72T echo.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	rtt, err := c.Ping(ctx, 0xA11CE)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("loopback Q72T ingress RTT = %v", rtt)
	if rtt <= 0 || rtt > 2*time.Second {
		t.Fatalf("implausible RTT %v", rtt)
	}
}

func TestLoopbackDualEyeStreams(t *testing.T) {
	s, ci := testServer(t, nil)
	c := testDial(t, s, ci)

	keyL := synthFrame(t, 0, true, 1, 0, 1024)
	keyR := synthFrame(t, 1, true, 1, 0, 1024)
	if _, err := s.SendEye(keyL); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SendEye(keyR); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	seen := map[uint8]bool{}
	for i := 0; i < 2; i++ {
		f, err := c.ReceiveEye(ctx)
		if err != nil {
			t.Fatal(err)
		}
		seen[f.Header.Eye] = true
		if !f.Header.IsKey() || f.Header.PoseSeq != 1 || f.Header.Epoch != 1 {
			t.Fatalf("bad frame: %+v", f.Header)
		}
		if f.Header.CodedW != 1792 || f.Header.CodedH != 1792 {
			t.Fatalf("coded dims: %dx%d", f.Header.CodedW, f.Header.CodedH)
		}
		t.Logf("eye %d transit(open->FIN) = %v len=%d", f.Header.Eye, f.Transit, len(f.Record))
	}
	if !seen[0] || !seen[1] {
		t.Fatalf("missing eye lane: %v", seen)
	}
	st := s.Stats()
	if st.SentL != 1 || st.SentR != 1 {
		t.Fatalf("sent counters: %+v", st)
	}
	if st.DropsL != 0 || st.DropsR != 0 {
		t.Fatalf("unexpected drops: %+v", st)
	}
	// Delta referencing the key dependency is accepted.
	if _, err := s.SendEye(synthFrame(t, 0, false, 2, 1, 512)); err != nil {
		t.Fatal(err)
	}
	f, err := c.ReceiveEye(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if f.Header.PrevEncodedSeq != 1 || f.Header.IsKey() {
		t.Fatalf("delta dependency: %+v", f.Header)
	}
	// Invalid records are rejected before enqueue, never streamed.
	if _, err := s.SendEye([]byte("Q72F junk")); err == nil {
		t.Fatal("invalid record accepted")
	}
}

func TestSingleSessionReject(t *testing.T) {
	s, ci := testServer(t, nil)
	c1 := testDial(t, s, ci)
	_ = c1
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	url := fmt.Sprintf("https://%s%s", s.Addr().String(), DefaultPath)
	_, err := Dial(ctx, url, ci.FprintDER, "127.0.0.1", "")
	if err == nil {
		t.Fatal("second concurrent session accepted; must reject")
	}
	t.Logf("second dial rejected as required: %v", err)
	if got := s.Stats().Rejected; got == 0 {
		t.Fatal("rejection not counted")
	}
}

func TestBoundedDropsNoSession(t *testing.T) {
	s, _ := testServer(t, func(c *Config) { c.QueuePerEye = 4 })
	// No viewer connected: offered frames drop (counted) instead of queueing stale.
	for i := 1; i <= 10; i++ {
		if _, err := s.SendEye(synthFrame(t, uint8(i%2), true, uint32(i), 0, 64)); err != nil {
			t.Fatal(err)
		}
	}
	// Sender loops drain asynchronously; poll for the counted total.
	deadline := time.Now().Add(5 * time.Second)
	for {
		st := s.Stats()
		if st.DropsL+st.DropsR == 10 {
			t.Logf("drops L=%d R=%d (no session, bounded, counted)", st.DropsL, st.DropsR)
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("drops not fully counted: %+v", st)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestPinnedDialFailsClosed(t *testing.T) {
	s, _ := testServer(t, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	url := fmt.Sprintf("https://%s%s", s.Addr().String(), DefaultPath)
	wrong := "00" + string(make([]byte, 0))
	_ = wrong
	bad := "deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef"
	if _, err := Dial(ctx, url, bad, "127.0.0.1", ""); err == nil {
		t.Fatal("wrong pin dialed; must fail closed")
	} else {
		t.Logf("wrong pin rejected: %v", err)
	}
}

func TestOriginAndCIDRControls(t *testing.T) {
	s, ci := testServer(t, func(c *Config) {
		c.AllowedOrigins = []string{"https://trusted.local"}
		c.AllowCIDR = []string{"127.0.0.1/32"}
	})
	c := testDial(t, s, ci) // no Origin header: non-browser, allowed
	_ = c
	if got := s.Stats().HasSession; !got {
		t.Fatal("expected session without Origin header")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	url := fmt.Sprintf("https://%s%s", s.Addr().String(), DefaultPath)
	// New session while one is live is rejected regardless; close first client.
	c.Close()
	deadline := time.Now().Add(5 * time.Second)
	for s.Stats().HasSession && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if s.Stats().HasSession {
		t.Fatal("old session did not clear")
	}
	if _, err := Dial(ctx, url, ci.FprintDER, "127.0.0.1", "https://evil.example"); err == nil {
		t.Fatal("unlisted Origin accepted")
	} else {
		t.Logf("unlisted origin rejected: %v", err)
	}
	// Allowlisted origin dials cleanly (positive control).
	c2, err := Dial(ctx, url, ci.FprintDER, "127.0.0.1", "https://trusted.local")
	if err != nil {
		t.Fatalf("allowlisted origin rejected: %v", err)
	}
	c2.Close()
}
