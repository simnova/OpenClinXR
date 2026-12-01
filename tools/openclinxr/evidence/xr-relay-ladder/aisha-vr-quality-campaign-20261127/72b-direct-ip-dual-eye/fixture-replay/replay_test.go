package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	wt72b "lane72b"
)

// synthRec builds one minimal valid Q72F record via the real wire helper.
func synthRec(t *testing.T, eye uint8, key bool, seq, prev uint32) []byte {
	t.Helper()
	h := &wt72b.FrameHeader{PoseSeq: seq, PrevEncodedSeq: prev, Eye: eye,
		CodedW: 1792, CodedH: 1792, Epoch: 1}
	var hvcc []byte
	if key {
		h.Flags = wt72b.FrameFlagsBitKey
		hvcc = bytes.Repeat([]byte{0xAB}, 32)
	}
	au := bytes.Repeat([]byte{0xCD}, 64)
	rec, err := wt72b.MarshalFrame(h, hvcc, au)
	if err != nil {
		t.Fatal(err)
	}
	return rec
}

func writeEye(t *testing.T, dir, name string, recs ...[]byte) string {
	t.Helper()
	p := filepath.Join(dir, name)
	var buf []byte
	for _, r := range recs {
		buf = append(buf, r...)
	}
	if err := os.WriteFile(p, buf, 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestValidPairLoad(t *testing.T) {
	dir := t.TempDir()
	lp := writeEye(t, dir, "s.L.q72f", synthRec(t, 0, true, 1, 0), synthRec(t, 0, false, 2, 1))
	rp := writeEye(t, dir, "s.R.q72f", synthRec(t, 1, true, 1, 0), synthRec(t, 1, false, 2, 1))
	l, err := loadEyeFile(lp, 0)
	if err != nil {
		t.Fatal(err)
	}
	r, err := loadEyeFile(rp, 1)
	if err != nil {
		t.Fatal(err)
	}
	v, err := validatePairing(l, r, 1792, 1792, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(v.seqs) != 2 || v.firstSeq != 1 || v.epoch != 1 {
		t.Fatalf("bad summary: %+v", v)
	}
}

func TestRejects(t *testing.T) {
	dir := t.TempDir()
	// Eye mismatch: L file holding eye 1.
	bad := writeEye(t, dir, "eye.L.q72f", synthRec(t, 1, true, 1, 0))
	if _, err := loadEyeFile(bad, 0); err == nil {
		t.Fatal("eye mismatch accepted")
	}
	// L/R set inequality: R missing seq 2.
	lp := writeEye(t, dir, "m.L.q72f", synthRec(t, 0, true, 1, 0), synthRec(t, 0, false, 2, 1))
	rp := writeEye(t, dir, "m.R.q72f", synthRec(t, 1, true, 1, 0))
	l, _ := loadEyeFile(lp, 0)
	r, _ := loadEyeFile(rp, 1)
	if _, err := validatePairing(l, r, 0, 0, true); err == nil {
		t.Fatal("L/R inequality accepted")
	}
	// Later key rejected.
	lp2 := writeEye(t, dir, "k.L.q72f", synthRec(t, 0, true, 1, 0), synthRec(t, 0, true, 2, 1))
	rp2 := writeEye(t, dir, "k.R.q72f", synthRec(t, 1, true, 1, 0), synthRec(t, 1, false, 2, 1))
	l2, _ := loadEyeFile(lp2, 0)
	r2, _ := loadEyeFile(rp2, 1)
	if _, err := validatePairing(l2, r2, 0, 0, true); err == nil {
		t.Fatal("later key accepted")
	}
	// Wrong size rejected.
	h := &wt72b.FrameHeader{PoseSeq: 1, PrevEncodedSeq: 0, Eye: 0, Flags: wt72b.FrameFlagsBitKey, CodedW: 640, CodedH: 480, Epoch: 1}
	rec, err := wt72b.MarshalFrame(h, bytes.Repeat([]byte{1}, 16), bytes.Repeat([]byte{2}, 16))
	if err != nil {
		t.Fatal(err)
	}
	wp := writeEye(t, dir, "w.L.q72f", rec)
	wl, err := loadEyeFile(wp, 0)
	if err != nil {
		t.Fatal(err)
	}
	h2 := &wt72b.FrameHeader{PoseSeq: 1, PrevEncodedSeq: 0, Eye: 1, Flags: wt72b.FrameFlagsBitKey, CodedW: 640, CodedH: 480, Epoch: 1}
	rec2, _ := wt72b.MarshalFrame(h2, bytes.Repeat([]byte{1}, 16), bytes.Repeat([]byte{2}, 16))
	wp2 := writeEye(t, dir, "w.R.q72f", rec2)
	wr, _ := loadEyeFile(wp2, 1)
	if _, err := validatePairing(wl, wr, 1792, 1792, true); err == nil {
		t.Fatal("wrong size accepted")
	}
	// Broken continuity rejected: seq 3 claims prev 2, but 2 is absent.
	lp3 := writeEye(t, dir, "c.L.q72f", synthRec(t, 0, true, 1, 0), synthRec(t, 0, false, 3, 2))
	rp3 := writeEye(t, dir, "c.R.q72f", synthRec(t, 1, true, 1, 0), synthRec(t, 1, false, 3, 2))
	l3, _ := loadEyeFile(lp3, 0)
	r3, _ := loadEyeFile(rp3, 1)
	if _, err := validatePairing(l3, r3, 0, 0, true); err == nil {
		t.Fatal("broken prev chain accepted")
	}
	// Truncation rejected.
	full, _ := os.ReadFile(lp)
	if err := os.WriteFile(filepath.Join(dir, "t.L.q72f"), full[:len(full)-10], 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadEyeFile(filepath.Join(dir, "t.L.q72f"), 0); err == nil {
		t.Fatal("truncation accepted")
	}
}
