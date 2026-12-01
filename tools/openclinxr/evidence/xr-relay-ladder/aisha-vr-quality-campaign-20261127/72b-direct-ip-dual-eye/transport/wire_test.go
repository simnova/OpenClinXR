package wt72b

import (
	"bytes"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func testPose(seq uint32) *Pose {
	p := &Pose{Seq: seq, SampleMs: 1234.5, Flags: 0}
	for i := range p.LeftCW {
		p.LeftCW[i] = float32(i)
		p.LeftProj[i] = float32(100 + i)
		p.RightCW[i] = float32(200 + i)
		p.RightPrj[i] = float32(300 + i)
	}
	return p
}

func TestPoseRoundTrip(t *testing.T) {
	p := testPose(7)
	p.Flags = PoseFlagsBitIDR
	got, err := ParsePose(MarshalPose(p))
	if err != nil {
		t.Fatal(err)
	}
	if got.Seq != 7 || got.SampleMs != p.SampleMs || got.Flags != PoseFlagsBitIDR {
		t.Fatalf("mismatch: %+v", got)
	}
	if got.RightPrj[15] != 315 {
		t.Fatalf("matrix mismatch: %v", got.RightPrj[15])
	}
}

func TestPoseRejects(t *testing.T) {
	bad := MarshalPose(testPose(1))
	bad[0] = 'X'
	if _, err := ParsePose(bad); err == nil {
		t.Fatal("bad magic accepted")
	}
	ok := MarshalPose(testPose(1))
	ok[20] = 1
	if _, err := ParsePose(ok); err != ErrReserved {
		t.Fatalf("reserved nonzero: %v", err)
	}
	if _, err := ParsePose(ok[:100]); err == nil {
		t.Fatal("short pose accepted")
	}
}

func TestPingRoundTrip(t *testing.T) {
	b := MarshalPing(42, 99.25)
	n, ts, err := ParsePing(b)
	if err != nil || n != 42 || ts != 99.25 {
		t.Fatalf("ping mismatch: %v %v %v", n, ts, err)
	}
	if _, _, err := ParsePing(b[:8]); err == nil {
		t.Fatal("short ping accepted")
	}
}

func synthFrame(t *testing.T, eye uint8, key bool, seq, prev uint32, auLen int) []byte {
	t.Helper()
	h := &FrameHeader{PoseSeq: seq, PrevEncodedSeq: prev, Eye: eye, SampleMs: 1.5,
		CodedW: 1792, CodedH: 1792, Epoch: 1}
	var hvcc, au []byte
	if key {
		h.Flags = FrameFlagsBitKey
		hvcc = bytes.Repeat([]byte{0xAB}, 64)
	} else {
		hvcc = nil
	}
	au = bytes.Repeat([]byte{0xCD}, auLen)
	rec, err := MarshalFrame(h, hvcc, au)
	if err != nil {
		t.Fatal(err)
	}
	return rec
}

func TestFrameRoundTrip(t *testing.T) {
	for _, eye := range []uint8{0, 1} {
		rec := synthFrame(t, eye, true, 9, 0, 100)
		h, err := ParseFrameHeader(rec)
		if err != nil {
			t.Fatal(err)
		}
		if h.Eye != eye || !h.IsKey() || h.AULen != 100 || h.HvccLen != 64 {
			t.Fatalf("header mismatch: %+v", h)
		}
		d := synthFrame(t, eye, false, 10, 9, 50)
		hd, err := ParseFrameHeader(d)
		if err != nil {
			t.Fatal(err)
		}
		if hd.IsKey() || hd.HvccLen != 0 || hd.PrevEncodedSeq != 9 {
			t.Fatalf("delta mismatch: %+v", hd)
		}
	}
}

func TestFrameRejects(t *testing.T) {
	key := synthFrame(t, 0, true, 1, 0, 10)
	// Key without hvcC.
	h, _ := ParseFrameHeader(key)
	h.HvccLen = 0
	raw := MarshalFrameHeader(&h)
	raw = append(raw, make([]byte, h.AULen)...)
	if _, err := ParseFrameHeader(raw); err != ErrKeyNoHvcc {
		t.Fatalf("key-without-hvcc: %v", err)
	}
	// Delta with hvcC.
	d := synthFrame(t, 1, false, 2, 1, 10)
	hd, _ := ParseFrameHeader(d)
	hd.HvccLen = 4
	raw = MarshalFrameHeader(&hd)
	raw = append(raw, []byte{1, 2, 3, 4}...)
	raw = append(raw, make([]byte, hd.AULen)...)
	if _, err := ParseFrameHeader(raw); err != ErrDeltaHasHvcc {
		t.Fatalf("delta-with-hvcc: %v", err)
	}
	// Bad eye, bad codec, reserved, trailing, caps.
	mut := func(f func([]byte)) []byte {
		r := append([]byte(nil), key...)
		f(r)
		return r
	}
	if _, err := ParseFrameHeader(mut(func(r []byte) { r[12] = 2 })); err != ErrEye {
		t.Fatalf("eye: %v", err)
	}
	if _, err := ParseFrameHeader(mut(func(r []byte) { copy(r[40:44], "avc1") })); err != ErrCodec {
		t.Fatalf("codec: %v", err)
	}
	if _, err := ParseFrameHeader(mut(func(r []byte) { r[14] = 1 })); err != ErrReserved {
		t.Fatalf("reserved: %v", err)
	}
	if _, err := ParseFrameHeader(append(append([]byte(nil), key...), 0x00)); err == nil {
		t.Fatal("trailing byte accepted")
	}
	over := &FrameHeader{PoseSeq: 3, Eye: 0, Flags: FrameFlagsBitKey,
		CodedW: 1792, CodedH: 1792, Epoch: 1, HvccLen: 64, AULen: MaxAU + 1}
	big := append(MarshalFrameHeader(over), make([]byte, 64+MaxAU+1)...)
	if _, err := ParseFrameHeader(big); err != ErrAUCap {
		t.Fatalf("au cap: %v", err)
	}
	overH := &FrameHeader{PoseSeq: 4, Eye: 1, Flags: FrameFlagsBitKey,
		CodedW: 1792, CodedH: 1792, Epoch: 1, HvccLen: MaxHvcc + 1, AULen: 8}
	bigH := append(MarshalFrameHeader(overH), make([]byte, MaxHvcc+1+8)...)
	if _, err := ParseFrameHeader(bigH); err != ErrHvccCap {
		t.Fatalf("hvcc cap: %v", err)
	}
}

func TestCertGenerator(t *testing.T) {
	dir := t.TempDir()
	ci, err := GenerateCert(CertOptions{
		CertFile: filepath.Join(dir, "leaf.pem"),
		KeyFile:  filepath.Join(dir, "leaf-key.pem"),
		Days:     7,
	})
	if err != nil {
		t.Fatal(err)
	}
	if time.Until(ci.NotAfter) > 8*24*time.Hour {
		t.Fatalf("lifetime too long: %v", ci.NotAfter)
	}
	pemB, _ := os.ReadFile(ci.CertFile)
	blk, _ := pem.Decode(pemB)
	leaf, err := x509.ParseCertificate(blk.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	if leaf.PublicKeyAlgorithm != x509.ECDSA {
		t.Fatalf("not ECDSA: %v", leaf.PublicKeyAlgorithm)
	}
	found := false
	for _, ip := range leaf.IPAddresses {
		if ip.Equal(net.ParseIP("127.0.0.1")) {
			found = true
		}
	}
	if !found {
		t.Fatalf("missing 127.0.0.1 SAN: %v", leaf.IPAddresses)
	}
	if len(ci.FprintDER) != 64 {
		t.Fatalf("bad DER fingerprint: %q", ci.FprintDER)
	}
	if _, err := hex.DecodeString(ci.FprintSPKI); err != nil {
		t.Fatalf("bad SPKI fingerprint: %v", err)
	}
	if _, err := GenerateCert(CertOptions{CertFile: "x", KeyFile: "y", Days: 14}); err == nil {
		t.Fatal("14-day cert accepted, must be <= 13")
	}
}
