package wt72b

import (
	"context"
	"fmt"
	"testing"
	"time"
)

// BenchmarkLoopbackDualEye measures one stereo pair (offer L+R via SendEye,
// receive both) over an ephemeral loopback session. Bounded: run with
// -benchtime=200x (≈2–3 s + handshake). The 60 Mbps sustained receipt is
// owned by `wt72b bench`, not this microbenchmark.
func BenchmarkLoopbackDualEye(b *testing.B) {
	dir := b.TempDir()
	ci, err := GenerateCert(CertOptions{
		CertFile: dir + "/leaf.pem", KeyFile: dir + "/key.pem", Days: 7,
	})
	if err != nil {
		b.Fatal(err)
	}
	s, err := NewServer(Config{Bind: "127.0.0.1:0", CertFile: ci.CertFile, KeyFile: ci.KeyFile})
	if err != nil {
		b.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	addr, err := s.Start(ctx)
	if err != nil {
		b.Fatal(err)
	}
	defer s.Stop()
	url := fmt.Sprintf("https://%s%s", addr.String(), DefaultPath)
	dctx, dcancel := context.WithTimeout(ctx, 15*time.Second)
	defer dcancel()
	c, err := Dial(dctx, url, ci.FprintDER, "127.0.0.1", "")
	if err != nil {
		b.Fatal(err)
	}
	defer c.Close()

	const auLen = 16 << 10
	b.SetBytes(2 * (FrameHeaderLen + auLen))
	rctx := context.Background()
	var prev [2]uint32
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		seq := uint32(i + 1)
		for eye := uint8(0); eye < 2; eye++ {
			h := &FrameHeader{PoseSeq: seq, PrevEncodedSeq: prev[eye], Eye: eye,
				CodedW: 1792, CodedH: 1792, Epoch: 1}
			au := make([]byte, auLen)
			rec, err := MarshalFrame(h, nil, au)
			if err != nil {
				b.Fatal(err)
			}
			if _, err := s.SendEye(rec); err != nil {
				b.Fatal(err)
			}
			prev[eye] = seq
		}
		for k := 0; k < 2; k++ {
			if _, err := c.ReceiveEye(rctx); err != nil {
				b.Fatal(err)
			}
		}
	}
}
